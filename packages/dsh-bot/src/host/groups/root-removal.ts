import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { SessionId, type SessionHeader } from '@deepseek-ai/dsh-session';
import { GROUP_ROOT_PRESET, type GroupRecord } from '../../shared/groups.js';
import { OperationError } from '../common/operations.js';
import { inspectSessionFile, moveSessionFile, wasSessionMoved } from '../registry/native-session-files.js';
import type { GroupDeletion } from './model.js';
import type { GroupState } from './state.js';

type Native = NonNullable<GroupDeletion['native']>;
function verified(value: unknown): asserts value {
  if (!value) throw new OperationError('recovery-needed');
}

/** All calls are serialized by the Groups queue. Native ownership must
 * additionally be established before disposal and again under the log lease. */
export class GroupRootRemoval {
  private readonly home = resolveDshHome();
  constructor(private readonly state: GroupState) {}

  private exclusive(groupId: string, id: SessionId) {
    verified(!this.state.registry.mainSessions?.boundSessionIds().includes(id));
    for (const table of ['groups', 'deletions'] as const) {
      for (const [other, row] of this.state.table(table).entries())
        if (other !== groupId && row.rootSessionId === id) throw new OperationError('recovery-needed');
    }
  }
  private header(h: SessionHeader, id: SessionId, createdAt: number, cwd: string) {
    verified(h.id === id && h.createdAt >= createdAt && h.agentPreset === GROUP_ROOT_PRESET &&
      h.cwd === cwd && !h.parentSession && h.origin !== 'subagent' && !h.isSeeded && !h.delegationDepth);
  }
  async idle(id: SessionId) {
    // Ask the same public activity providers as WorkspaceRegistry, without
    // invoking archiveSession (which also schedules worktree reclamation).
    const busy = await this.state.ctx.waterfall('workspace/session-activity', { sessionId: id }, async () => []);
    if (busy.length) throw new OperationError('busy');
    this.checkAgent(id);
  }
  checkAgent(id: SessionId) {
    const agent = this.state.ctx.agents.get(id);
    if (agent && (agent.status !== 'idle' || agent.inbox.nextStep.length || agent.inbox.nextTurn.length))
      throw new OperationError('busy');
  }
  async prepare(group: GroupRecord, present: boolean): Promise<Native> {
    const id = SessionId(group.rootSessionId);
    const { ctx } = this.state;
    this.exclusive(group.id, id);
    const store = ctx.get('sessionPersistence');
    verified(store);
    const snapshot = await store.stat(id);
    if (!present) {
      verified(!snapshot && !ctx.sessions.get(id) && !ctx.agents.get(id));
      return { state: 'absent' };
    }
    verified(snapshot);
    this.header(snapshot.header, id, group.createdAt, group.cwd);
    const live = ctx.sessions.get(id);
    verified(!live || live.header.createdAt === snapshot.header.createdAt);
    const fingerprint = await inspectSessionFile(this.home, id, snapshot);
    return { state: 'pending', fingerprint, sessionCreatedAt: snapshot.header.createdAt, cwd: group.cwd };
  }
  async verifyBeforeRelease(receipt: GroupDeletion) {
    const { ctx } = this.state;
    const id = SessionId(receipt.rootSessionId), native = receipt.native;
    this.exclusive(receipt.group.groupId, id);
    await this.idle(id);
    if (native?.state !== 'pending') return;
    const root = this.state.roots.get(receipt.group.groupId);
    if (!root) return;
    const { agent } = root;
    verified(agent.id === id && ctx.agents.get(id) === agent && ctx.sessions.get(id) === agent.session);
    const seq = agent.session.seq;
    // Disposal waits for maintenance to end, so it must be performed by the
    // caller after this callback returns. Do not drain or cancel a busy inbox.
    await agent.runMaintenance(async signal => {
      signal.throwIfAborted();
      verified(await ctx.sessions.flush(agent.session));
      const snapshot = await ctx.sessionPersistence.stat(id);
      verified(snapshot && await inspectSessionFile(this.home, id, snapshot) === native.fingerprint);
      signal.throwIfAborted();
    });
    // Check again in the caller's synchronous release step. A queued inbox
    // update can run between fulfilling this promise and resuming the caller.
    return () => {
      verified(agent.session.seq === seq && ctx.agents.get(id) === agent && ctx.sessions.get(id) === agent.session);
      this.checkAgent(id);
    };
  }
  /** Only a verified, persisted delete request permits a move. A borrowed
   * Agent belongs to the controller and must finish releasing its own log. */
  async move(receipt: GroupDeletion): Promise<GroupDeletion> {
    const { ctx } = this.state;
    const id = SessionId(receipt.rootSessionId), native = receipt.native;
    verified(native);
    const live = () => ctx.sessions.get(id) || ctx.agents.get(id);
    const confirm = () => {
      this.exclusive(receipt.group.groupId, id);
      const current = this.state.table('deletions').get(receipt.group.groupId);
      verified(current && !current.complete && current.rootSessionId === id &&
        current.group.groupCreatedAt === receipt.group.groupCreatedAt && current.revision === receipt.revision &&
        current.native?.state === native.state);
      if (native.state !== 'absent')
        verified(current.native.state !== 'absent' && current.native.fingerprint === native.fingerprint);
    };
    confirm();
    const store = ctx.sessionPersistence;
    const before = await store.stat(id);
    if (native.state === 'absent') {
      verified(!live() && !before);
    } else if (!before) {
      verified(!live() && await wasSessionMoved(this.home, id, native.fingerprint));
    } else {
      verified(native.state === 'pending' && before.header.createdAt === native.sessionCreatedAt);
      this.header(before.header, id, receipt.group.groupCreatedAt, native.cwd);
      verified(await inspectSessionFile(this.home, id, before) === native.fingerprint);
      if (live()) return receipt;
      await this.idle(id);
      const lease = await store.open(id, 'write');
      try {
        const current = await store.stat(id);
        verified(current && current.header.createdAt === native.sessionCreatedAt && !live());
        this.header(current.header, id, receipt.group.groupCreatedAt, native.cwd);
        confirm();
        await moveSessionFile(this.home, id, current, native.fingerprint);
      } finally { await lease.close(); }
    }
    verified(!live() && !(await store.stat(id)));
    const ws = ctx.workspaceRegistry;
    for (const workspace of ws.list()) {
      if (workspace.sessionIds.includes(id)) await workspace.detachSession(id);
    }
    if (ws.pinnedSessionIds.includes(id)) await ws.unpinSession(id);
    if (ws.archivedSessionIds.includes(id)) await ws.unarchiveSession(id);
    return native.state === 'absent' ? receipt : { ...receipt, native: { ...native, state: 'removed' } };
  }
}
