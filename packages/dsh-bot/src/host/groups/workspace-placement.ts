import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace';
import { z } from 'zod';
import { GROUP_ROOT_PRESET, type GroupRecord } from '../../shared/groups.js';
import { idleSession, preparePrivateSession, type PrivateSession } from '../registry/private-environment.js';
import { workspaceDirectory } from '../registry/private-workspace.js';
import { environmentRegistry, privateSource, transferSessions, uniqueDirectory } from '../registry/workspace-transfer.js';
import type { GroupState } from './state.js';

// Keep the group format backwards compatible and independent of Bot placement.
const placementDomain = defineDomain({
  name: 'dsh_bot_group_workspace_placement', version: 1, tables: {
    moves: domainTable(z.strictObject({
      groupId: z.string(), createdAt: z.number(), source: z.string(), target: z.string(),
      environment: z.string(), members: z.array(z.string()).min(1), moving: z.string(),
    })),
  },
});

// A retained group can have hundreds of old setup turns. Only the original
// successful creation with the same operation and group generation counts.
function completedCreation(events: readonly SessionEvent[], group: GroupRecord) {
  let setup = false;
  let start: { turn: number; time: number } | undefined;
  for (const event of events) {
    if (event.type === 'agent/inbox/spliced' && event.data.inserted.length) {
      const source = event.data.inserted[0]?.source;
      if (setup || event.data.inserted.length !== 1 || source?.kind !== 'dsh-bot-group-setup' ||
        source.operation !== 'create' || source.operationId !== group.operationId ||
        source.group.groupId !== group.id || source.group.groupCreatedAt !== group.createdAt) return;
      setup = true;
    }
    if (event.type === 'turn/start') {
      if (!setup || start) return;
      start = { turn: event.data.turn, time: event.time };
    }
    if (event.type === 'turn/end') {
      if (start && event.data.turn === start.turn && event.data.reason.kind === 'completed')
        return { from: start.time, to: event.time };
      return;
    }
  }
}

/** A custom cwd is not proof of owning a project workspace. Only the native
 * registration created inside this root's original setup turn is disposable.
 * A later restore, a matching title and an identical directory are not proof. */
function createdWithRoot(events: readonly SessionEvent[], group: GroupRecord, createdAt: string) {
  const at = Date.parse(createdAt);
  if (!(at >= group.createdAt)) return false;
  const span = completedCreation(events, group);
  return !!span && span.from <= at && at <= span.to;
}

export class GroupWorkspacePlacement {
  private store?: Domain<typeof placementDomain>;
  constructor(private readonly state: GroupState) {}

  supported() { return !!environmentRegistry(this.state.ctx); }

  async start() {
    if (!this.supported()) return;
    try {
      this.store = await this.state.ctx.storageDomain.open(placementDomain);
    } catch {
      this.state.ctx.logger.warn('[dsh-bot] group workspace placement unavailable');
    }
  }

  async close() { await this.store?.close(); }

  /** A native owner wins, even if the person moved this chat elsewhere.
   * In particular don't recreate the cwd registration on each reopen. */
  owner(g: GroupRecord) {
    return environmentRegistry(this.state.ctx)?.resolveBySession(SessionId(g.rootSessionId));
  }

  /** A shared sidebar row already has a separate execution directory. */
  alreadyGrouped(g: GroupRecord, events: readonly SessionEvent[]) {
    if (!this.store || this.pending(g)) return false;
    const registry = environmentRegistry(this.state.ctx);
    const row = this.owner(g);
    if (!registry || !row?.sessionIds.includes(SessionId(g.rootSessionId))) return false;
    const path = workspaceDirectory(registry, row);
    if (!path || path === g.cwd) return false;
    const last = events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end');
    return last?.type === 'turn/end' && last.data.reason.kind === 'completed' && !!completedCreation(events, g);
  }

  pending(g: GroupRecord) {
    return !!this.store?.table('moves').get(g.rootSessionId);
  }

  async forget(id: string) {
    const moves = this.store?.table('moves');
    if (moves?.get(id)) await moves.delete(id);
  }

  /** Capture the actual owner *before* native deletion detaches the root.
   * A directory lookup afterwards could find a new, unrelated registration. */
  async prepareUnregister(group: GroupRecord) {
    try {
      const { ctx } = this.state;
      const registry = ctx.get('workspaceRegistry');
      if (!registry?.delete || !await this.state.registry.isManagedGroupDirectory?.(group.cwd)) return;
      const source = await registry.resolveByPath?.(group.cwd);
      if (!source || workspaceDirectory(registry, source) !== group.cwd ||
        source.sessionIds.length !== 1 || source.sessionIds[0] !== group.rootSessionId) return;
      const title = source.title;
      const environment = 'defaultEnvironmentId' in source ? source.defaultEnvironmentId : undefined;
      const current = environmentRegistry(ctx);
      if ('defaultEnvironmentId' in source) {
        const session = this.state.roots.get(group.id)?.agent.session;
        if (!current || !session || session.id !== group.rootSessionId ||
          !privateSource(current, source, group.cwd, group.name) ||
          !createdWithRoot(session.snapshotEvents(), group, source.createdAt)) return;
      }
      return async () => {
        if (ctx.get('workspaceRegistry') !== registry ||
          await registry.resolveByPath(group.cwd) !== source || source.title !== title ||
          workspaceDirectory(registry, source) !== group.cwd ||
          source.sessionIds.some(id => id !== group.rootSessionId)) return;
        if (current && (source.sessionIds.length || !privateSource(current, source, group.cwd, group.name) ||
          source.defaultEnvironmentId !== environment || !uniqueDirectory(current, source, group.cwd))) return;
        await registry.delete(source.id);
      };
    } catch {
      // Unavailable registrations must never block native session deletion.
      return;
    }
  }

  private current(g: GroupRecord, members: readonly string[]) {
    const { ctx, registry } = this.state;
    const root = this.state.roots.get(g.id);
    const latest = this.state.table('groups').get(g.id);
    if (this.state.stopped || !root || !latest || latest.state !== 'ready' || latest.archived ||
      latest.createdAt !== g.createdAt || latest.name !== g.name || latest.cwd !== g.cwd ||
      latest.rootSessionId !== g.rootSessionId || latest.rootPresetId !== GROUP_ROOT_PRESET ||
      this.state.table('deletions').get(g.id) || this.state.table('pending_renames').get(g.id) ||
      ctx.agents.get(SessionId(g.rootSessionId)) !== root.agent ||
      ctx.sessions.get(root.agent.id) !== root.agent.session) return false;
    if (registry.mainSessions?.boundSessionIds().some(id => members.includes(id))) return false;
    for (const table of ['groups', 'deletions'] as const) {
      for (const [key, row] of this.state.table(table).entries())
        if (key !== g.id && members.includes(row.rootSessionId)) return false;
    }
    return true;
  }

  /** Serialized by the group queue and called only after the native turn ends.
   * Failing to arrange the sidebar must not interrupt group creation or work. */
  async place(g: GroupRecord, purpose: 'create' | 'existing' = 'existing') {
    if (!this.store || g.archived || g.state !== 'ready') return;
    try {
      const { ctx } = this.state;
      const registry = environmentRegistry(ctx);
      if (!registry) return;
      const moves = this.store.table('moves');
      const main = g.rootSessionId, pending = moves.get(main);
      if (pending && (pending.groupId !== g.id || pending.createdAt !== g.createdAt ||
        !pending.members.includes(pending.moving))) return;
      const source = pending ? registry.get(pending.source as WorkspaceId) : this.owner(g);
      if (!source) {
        if (pending?.members.every(id => registry.resolveBySession(SessionId(id))?.id === pending.target))
          await moves.delete(main);
        return;
      }
      if (!privateSource(registry, source, g.cwd, g.name)) return;
      const members = pending?.members ?? [...source.sessionIds];
      if (!members.includes(main) || new Set(members).size !== members.length || !this.current(g, members)) return;
      const paths = await this.state.registry.existingGroupDirectories(g.id, g.cwd);
      if (!paths || paths.home !== g.cwd) return;
      const root = this.state.roots.get(g.id);
      if (!root || !createdWithRoot(root.agent.session.snapshotEvents(), g, source.createdAt)) return;
      const environment = source.defaultEnvironmentId;
      if (pending && (source.id !== pending.source || environment !== pending.environment)) return;
      let target = registry.list().find(row => workspaceDirectory(registry, row) === paths.root);
      // A new group can be the first item after a workspace was removed.
      // Never recreate an entry on the strength of a historical receipt.
      if (!target && !pending && purpose === 'create') {
        const shared = await this.state.registry.ensureBotsWorkspace();
        if (shared.path !== paths.root) return;
        target = registry.get(shared.workspaceId as WorkspaceId);
      }
      if (!target || target.id === source.id || (pending && pending.target !== target.id)) return;
      const sessions: PrivateSession[] = [];
      for (const member of members) {
        const blank = member !== main;
        const preset = blank ? ctx.agentPresets.defaultId : GROUP_ROOT_PRESET;
        if (!preset || (blank && (!paths.managed || preset === GROUP_ROOT_PRESET))) return;
        sessions.push({ id: SessionId(member), botCreatedAt: g.createdAt, home: paths.home,
          environmentId: environment, blank, preset });
      }
      const validSource = () => this.current(g, members) && registry.get(source.id) === source &&
        privateSource(registry, source, paths.home, g.name) && source.defaultEnvironmentId === environment &&
        uniqueDirectory(registry, source, paths.home) && source.sessionIds.every(id => members.includes(id)) &&
        sessions.every(({ id, blank }) => !registry.archivedSessionIds.includes(id) &&
          (!blank || !registry.pinnedSessionIds.includes(id)) && idleSession(ctx, id));
      if (!validSource() || !uniqueDirectory(registry, target, paths.root)) return;
      // Inspect every sibling before recording even one environment choice.
      if (sessions.length > 1) {
        for (const entry of sessions) {
          const owned = () => validSource() && registry.resolveBySession(entry.id)?.id === source.id;
          if (!(await preparePrivateSession(ctx, entry, owned, true))) return;
        }
      }
      const done = await transferSessions(ctx, {
        registry, source, target, root: paths.root, sessions, validSource, interrupted: pending?.moving,
        async record(moving) {
          await moves.put(main, { groupId: g.id, createdAt: g.createdAt, source: source.id,
            target: target.id, environment, members, moving });
        },
      });
      if (done) await moves.delete(main);
    } catch {
      this.state.ctx.logger.warn('[dsh-bot] group sidebar placement deferred; original data retained');
    }
  }
}
