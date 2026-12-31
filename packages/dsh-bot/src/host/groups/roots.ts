import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { GroupWorkspacePlacement } from './workspace-placement.js';
import { workspaceDirectory } from '../registry/private-workspace.js';
import { engines } from './engines.js';
import { refreshPlan } from './task-plan.js';
import { recoverRelayDecisions } from './relay-recovery.js';
import { recoverGroupRelay } from './relay-receipts.js';
import { runRootSetup, discardRootDirectoryNotices } from './root-guard.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import type { SessionId } from '@deepseek-ai/dsh-session';
import { GROUP_ROOT_PRESET, type GroupRecord, type GroupKey } from '../../shared/groups.js';
import { OperationError, need, redactedErrorMetadata } from '../common/operations.js';

import { terminal } from './model.js';
import type { GroupState, GroupRoot } from './state.js';

const rootGuardModule = 'dsh-botgroup/group-root-guard';

/** The native header shows this name verbatim. A desktop Host process may report an English
 * locale while the person works in Chinese, so the built-in team's own names, when present,
 * decide the language; the process locale is only the fallback. */
const groupRootLocale = (locale: string, teamNames: readonly string[]) =>
  (teamNames.length ? teamNames.some(name => /\p{Script=Han}/u.test(name)) : /^zh\b/i.test(locale)) ? zh : en;
export function groupRootPresetName(locale = Intl.DateTimeFormat().resolvedOptions().locale, teamNames: readonly string[] = []): string {
  return groupRootLocale(locale, teamNames).ui['groups.presetName'];
}
/** The native mode picker also lists this preset; say it only serves Bots-page groups. */
export function groupRootPresetDescription(locale = Intl.DateTimeFormat().resolvedOptions().locale, teamNames: readonly string[] = []): string {
  return groupRootLocale(locale, teamNames).ui['groups.presetDescription'];
}

/** The native header may request its preset list only once on cold start. Register
 * the guarded mode before storage recovery, then use the persisted team locale
 * for subsequent reads without replacing any live preset scopes. */
export function prepareGroupRoot(ctx: Context, teamNames: readonly string[] = []) {
  const fiber = ctx.plugin({
    inject: ['agentPresets'],
    async apply(owner: Context) {
      await owner.effect(
        () => owner.agentPresets.register({
          id: GROUP_ROOT_PRESET,
          get name() { return groupRootPresetName(undefined, teamNames); },
          get description() { return groupRootPresetDescription(undefined, teamNames); },
          plugins: [{ id: 'group-root-guard', name: rootGuardModule }],
        }),
        'dsh-bot: group root preset',
      );
    },
  });
  return {
    ready(names: readonly string[]) { teamNames = names; return fiber.await(); },
    dispose: () => fiber.dispose(),
  };
}

export class GroupRoots {
  readonly placement: GroupWorkspacePlacement;
  constructor(private state: GroupState) { this.placement = new GroupWorkspacePlacement(state); }
  async start(preset = prepareGroupRoot(this.state.ctx)) {
    this.state.unregister = preset.dispose;
    const teamNames = (this.state.registry.directorySnapshot?.() ?? []).filter(bot => bot.aliases).map(bot => bot.name);
    await preset.ready(teamNames);
    await this.placement.start();
    for (const [, record] of this.state.table('groups').entries()) {
      let g = record;
      if (this.state.table('deletions').get(g.id)) continue;
      for (const t of this.state.turns(g)) {
        const unresolved = this.state
          .deliveries(t.id)
          .filter((d) => ['pending', 'starting', 'running'].includes(d.state));
        for (const d of unresolved)
          await this.state.putDelivery({
            ...d,
            state: d.state === 'pending' ? 'cancelled' : 'unknown',
            reasonCode: 'host-restarted',
          });
        if (!terminal(t) || t.state === 'paused' || unresolved.some((d) => d.state !== 'pending'))
          await this.state.putTurn({ ...t, state: 'recovery_needed' });
        if (this.state.taskRecords && (!terminal(t) || unresolved.length) && t.leaderMemberId) {
          await refreshPlan(this.state,t);
        }
        if (t.guestQuestion?.via) await recoverGroupRelay(this.state, g, t).catch(() => {
          this.state.ctx.logger.warn('[dsh-bot] Could not reconcile group handoff receipts');
        });
      }
      if (g.state === 'creating') {
        g = { ...g, state: 'recovery_needed' };
        await this.state.putGroup(g);
        this.state.reasons.set(g.id, 'recovery-needed');
      }
      if (!g.archived) {
        const root = await this.restore(g).catch(() => undefined);
        if (root) {
          const current = await this.reconcilePendingRename(g);
          for (const turn of this.state.turns(current).filter(t => t.guestQuestion?.via)) {
            await recoverRelayDecisions(this.state, current, turn, root).catch(() => {
              this.state.ctx.logger.warn('[dsh-bot] Could not reconcile group handoff decision');
            });
          }
        } else if (g.state === 'ready') {
          await this.reconcilePendingRename(g);
        }
      } else {
        await this.reconcilePendingRename(g);
      }
    }
    for (const [id] of [...this.state.table('pending_renames').entries()]) {
      if (!this.state.table('groups').get(id)) {
        await this.state.table('pending_renames').delete(id).catch((error) => {
          this.state.ctx.logger?.warn?.('[dsh-bot] Group stale pending rename cleanup failed', {
            groupId: id,
            ...redactedErrorMetadata(error),
          });
        });
      }
    }
    this.state.offTitle = this.state.ctx.effect(
      () =>
        this.state.ctx.on('session/event', (session, event) => {
          if (
            event.type !== 'session/title' ||
            this.state.stopped ||
            this.state.repairing.has(session.id) ||
            this.state.naming.has(session.id)
          )
            return;
          const g = [...this.state.table('groups').entries()]
            .map(([, value]) => value)
            .find((g) => g.rootSessionId === session.id);
          if (!g || this.state.table('deletions').get(g.id) || !this.state.roots.has(g.id) ||
              event.data.title === this.state.titles.get(session.id)) return;
          this.state.repairing.add(session.id);
          void this.state.queue
            .run(async () => {
              const current = this.state.table('groups').get(g.id);
              if (current && !this.state.stopped && !this.state.table('deletions').get(g.id)) await this.rename(current);
            })
            .catch(() => {
              this.state.reasons.set(g.id, 'root-unavailable');
            })
            .finally(() => this.state.repairing.delete(session.id));
        }),
      'dsh-bot: group title invariant',
    );
  }
  async setup(ctx: Context) {
    await this.state.ctx.agentPresets.mount(ctx, GROUP_ROOT_PRESET);
  }
  own(handle: AgentHandle): GroupRoot { return { ownership: 'owned', agent: handle.agent, handle }; }
  async release(root: GroupRoot) { if (root.ownership === 'owned') await root.handle.dispose(); }
  async flush(handle: Pick<GroupRoot, 'agent'>) {
    if (!(await this.state.ctx.sessions.flush(handle.agent.session))) throw new OperationError('recovery-needed');
  }
  async rename(g: GroupRecord, check: () => void = () => {}) {
    const h = need(this.state.roots.get(g.id));
    this.state.naming.add(h.agent.id);
    try {
      const result = await this.state.ctx.sessionController.rename({ sessionId: h.agent.id, title: g.name });
      check();
      if ('error' in result) throw new OperationError('unavailable');
      const previousTitle = this.state.titles.get(h.agent.id);
      this.state.titles.set(h.agent.id, result.title);
      await this.flush(h);
      if (await this.state.registry.isManagedGroupDirectory?.(g.cwd).catch(() => false)) {
        try {
          const registry = this.state.ctx.get('workspaceRegistry');
          const ws = await registry?.resolveByPath?.(g.cwd);
          // A legacy path-only host can open a managed group before it
          // publishes a previous session title. Never rename a shared
          // registration, or infer ownership from a saved environment.
          if (registry && ws && workspaceDirectory(registry, ws) === g.cwd &&
            ws.sessionIds.length === 1 && ws.sessionIds[0] === h.agent.id) {
            const legacyFirstTitle = !('defaultEnvironmentId' in ws) && previousTitle === undefined;
            if ((legacyFirstTitle || ws.title === previousTitle || ws.title === g.name) &&
              typeof ws.setTitle === 'function' && ws.title !== result.title) await ws.setTitle(result.title);
          }
        } catch {
          /* Managed group workspace title sync is best-effort and never blocks group rename. */
        }
      }
      return result.title;
    } finally {
      this.state.naming.delete(h.agent.id);
    }
  }
  private valid(g: GroupRecord, agent: Agent) {
    const header = agent.session.header;
    const selected = this.state.ctx.get('sessionProjections')?.stateOf(agent.session, 'agentPreset');
    return agent.id === g.rootSessionId && agent.session.id === g.rootSessionId && header.cwd === g.cwd &&
      header.agentPreset === GROUP_ROOT_PRESET && !header.parentSession && header.origin !== 'subagent' &&
      !header.isSeeded && (header.delegationDepth ?? 0) === 0 &&
      (selected === undefined || selected === GROUP_ROOT_PRESET);
  }
  /** Register/attach through the public canonical-cwd workspace registry; never move a legacy cwd. */
  async workspace(g: GroupRecord, check: () => void = () => {}) {
    const existing = this.placement.owner(g);
    if (existing) return existing;
    if (this.placement.pending(g)) throw new OperationError('recovery-needed');
    const workspace = await this.state.ctx.workspaceRegistry.create(g.cwd, g.name);
    check();
    await workspace.attachSession(g.rootSessionId as SessionId);
    check();
    if (!workspace.sessionIds.includes(g.rootSessionId as SessionId)) throw new OperationError('recovery-needed');
    return workspace;
  }
  // Existing group roots should not become the most recent conversation on
  // every reload. This is read-only and cannot replace a setup/repair turn.
  private canReuseSetup(g: GroupRecord, { agent }: GroupRoot) {
    if (g.state !== 'ready' || g.archived || this.state.reasons.has(g.id) || this.state.table('deletions').get(g.id) ||
        this.state.table('pending_renames').get(g.id) || this.state.table('groups').get(g.id)?.revision !== g.revision ||
        agent.status !== 'idle' || agent.inbox.nextTurn.length || agent.inbox.nextStep.length ||
        agent.ctx.get('dshBotGroupSetupPermit', false)) return false;
    const title = this.state.ctx.get('sessionTitle')?.get(agent.session);
    if (title?.source.kind !== 'user' || title.title !== g.name) return false;
    // Inspect the live revision, not just the requested preset or its name.
    try {
      const joined = this.state.ctx.agentPresets.inspectCompositions?.(agent.ctx);
      const active = joined?.[0];
      if (joined?.length !== 1 || active?.id !== GROUP_ROOT_PRESET ||
          active.modules.length !== 1 || active.modules[0]?.moduleName !== rootGuardModule) return false;
    } catch {
      // Missing diagnostics fall back to the native one-use setup permit.
      return false;
    }
    return this.placement.alreadyGrouped(g, agent.session.snapshotEvents());
  }
  async initialize(g: GroupRecord, root: GroupRoot, operation: 'create' | 'restore' | 'open') {
    const message = createUserMessage({ source: { kind: 'dsh-bot-group-setup', group: { groupId: g.id, groupCreatedAt: g.createdAt }, operation, operationId: g.operationId },
      content: [{ type: 'text', text: `Initialize group workspace: ${operation}` }] });
    const valid = () => {
      const current = this.state.table('groups').get(g.id);
      return !this.state.stopped && current?.createdAt === g.createdAt && this.state.roots.get(g.id) === root &&
        this.state.ctx.agents.get(g.rootSessionId as SessionId) === root.agent && this.valid(current, root.agent);
    };
    const check = () => { if (!valid()) throw new OperationError('recovery-needed'); };
    if (operation === 'restore' && this.placement.supported()) {
      await root.agent.whenIdle();
      check();
      if (this.canReuseSetup(g, root)) {
        const { session } = root.agent;
        const seq = session.seq;
        await this.flush(root);
        check();
        if (session.seq !== seq || !this.canReuseSetup(g, root)) throw new OperationError('recovery-needed');
        this.state.titles.set(session.id, g.name);
        return;
      }
    }
    await runRootSetup(root.agent, message, valid, async () => {
      check(); await this.rename(g, check);
      // Never turn a recoverable detach or a native user removal into a
      // fresh workspace on startup. Explicit open can restore membership.
      check();
      if (operation !== 'restore' || !this.placement.supported()) await this.workspace(g, check);
      check(); await this.flush(root); check();
    });
    // The callback's flush precedes turn/end. Persist the actual completed native lifecycle too.
    check(); await this.flush(root); check();
  }
  /** Complete a committed group edit whose only remaining step was syncing the native root title or finalizing its edit receipt. */
  async reconcilePendingRename(g: GroupRecord): Promise<GroupRecord> {
    const pending = this.state.table('pending_renames').get(g.id);
    if (!pending) return g;
    const deletePending = async (message: string) => {
      try {
        await this.state.table('pending_renames').delete(g.id);
        return true;
      } catch (error) {
        this.state.ctx.logger?.warn?.(message, {
          groupId: g.id,
          ...redactedErrorMetadata(error),
        });
        return false;
      }
    };
    if (
      pending.group.groupId !== g.id ||
      pending.group.groupCreatedAt !== g.createdAt ||
      pending.revision > g.revision
    ) {
      await deletePending('[dsh-bot] Group stale pending rename cleanup failed');
      return g;
    }
    if (g.state !== 'recovery_needed' && g.state !== 'ready') return g;
    const receipt = pending.operationKey ? this.state.table('member_edits').get(pending.operationKey) : undefined;
    const matchingReceipt =
      receipt && receipt.group.groupId === g.id && receipt.group.groupCreatedAt === g.createdAt ? receipt : undefined;
    let current: GroupRecord = g;
    let receiptResult: GroupRecord =
      pending.result &&
      pending.result.id === g.id &&
      pending.result.createdAt === g.createdAt &&
      pending.result.revision === pending.revision &&
      pending.result.state === 'ready'
        ? pending.result
        : g;
    if (g.state === 'recovery_needed') {
      const sameEdit =
        pending.revision === g.revision ||
        (g.name === pending.name &&
          (pending.membershipRevision === undefined || pending.membershipRevision === g.membershipRevision) &&
          (!pending.operationKey || matchingReceipt?.status === 'unknown'));
      if (!sameEdit) {
        await deletePending('[dsh-bot] Group stale pending rename cleanup failed');
        return g;
      }
      let title: string;
      try {
        if (!this.state.roots.has(g.id) && !g.archived) await this.restore(g);
        title = g.archived ? pending.name : await this.rename({ ...g, name: pending.name });
      } catch (error) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group root rename recovery failed', {
          groupId: g.id,
          ...redactedErrorMetadata(error),
        });
        this.state.reasons.set(g.id, 'recovery-needed');
        return g;
      }
      const ready: GroupRecord = { ...g, name: title, state: 'ready' };
      if (pending.operationKey) {
        try {
          await this.state.table('pending_renames').put(g.id, {
            ...pending,
            revision: ready.revision,
            membershipRevision: ready.membershipRevision,
            result: ready,
          });
        } catch (error) {
          this.state.ctx.logger?.warn?.('[dsh-bot] Group root rename recovery failed', {
            groupId: g.id,
            phase: 'persist',
            ...redactedErrorMetadata(error),
          });
          this.state.reasons.set(g.id, 'recovery-needed');
          return g;
        }
      }
      try {
        await this.state.putGroup(ready);
      } catch (error) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group root rename recovery failed', {
          groupId: g.id,
          phase: 'persist',
          ...redactedErrorMetadata(error),
        });
        this.state.reasons.set(g.id, 'recovery-needed');
        return g;
      }
      current = ready;
      receiptResult = ready;
    }
    if (pending.operationKey) {
      if (!matchingReceipt) {
        if (pending.revision < current.revision) {
          await deletePending('[dsh-bot] Group stale pending rename cleanup failed');
        } else {
          this.state.reasons.set(g.id, 'recovery-needed');
        }
        return current;
      }
      if (matchingReceipt.status === 'unknown') {
        try {
          await this.state.table('member_edits').put(pending.operationKey, {
            ...matchingReceipt,
            status: 'saved',
            result: receiptResult,
          });
        } catch (error) {
          this.state.ctx.logger?.warn?.('[dsh-bot] Group edit receipt recovery failed', {
            groupId: g.id,
            ...redactedErrorMetadata(error),
          });
          this.state.reasons.set(g.id, 'recovery-needed');
          return current;
        }
      }
    }
    if (!(await deletePending('[dsh-bot] Group pending rename cleanup failed'))) {
      this.state.reasons.set(g.id, 'recovery-needed');
      return current;
    }
    if (this.state.reasons.get(g.id) === 'recovery-needed') this.state.reasons.delete(g.id);
    return current;
  }
  private async isAllowedGroupDirectory(group: GroupRecord, candidate: string, canonical?: string): Promise<boolean> {
    if (typeof this.state.registry.isManagedWorkspacePath !== 'function') return true;
    if (!isAbsolute(candidate) || candidate.includes('\0') || candidate.split(/[\\/]/u).includes('..')) return false;
    if (candidate === group.cwd) return true;
    const canonicalGroupCwd = await realpath(group.cwd).catch(() => group.cwd);
    const resolved = canonical ?? await realpath(candidate).catch(() => undefined);
    if (!resolved || resolved !== candidate) return false;
    if (resolved === canonicalGroupCwd) return true;
    if (!(await stat(resolved).catch(() => undefined))?.isDirectory()) return false;
    return !(await this.state.registry.isManagedWorkspacePath(resolved).catch(() => true));
  }
  private async detachDivergedRoot(groupId: string, root: GroupRoot, reason: 'recovery-needed' | 'root-unavailable' = 'root-unavailable') {
    if (reason === 'recovery-needed' || this.state.reasons.get(groupId) !== 'recovery-needed') {
      this.state.reasons.set(groupId, reason);
    }
    const current = this.state.roots.get(groupId);
    if (current && current !== root) return;
    let released = root.ownership === 'borrowed';
    if (root.ownership === 'owned') {
      try {
        await this.release(root);
        released = true;
      } catch {
        /* Retain owned handle until next retry or coordinated shutdown so it is not leaked. */
        if (!current) this.state.roots.set(groupId, root);
      }
    }
    if (released && this.state.roots.get(groupId) === root) this.state.roots.delete(groupId);
  }
  /** Reset any unsafe or non-canonical historical/tampered workingDirectory back to the group's own cwd on restore; fail closed if reset/flush fails. */
  private async sanitizeRestoredWorkingDirectory(group: GroupRecord, root: GroupRoot): Promise<void> {
    if (typeof this.state.registry.isManagedWorkspacePath !== 'function') return;
    const working = root.agent.ctx.get('workingDirectory');
    if (!working) return;
    const currentCwd = working.get(root.agent.session);
    if (!currentCwd || await this.isAllowedGroupDirectory(group, currentCwd)) return;
    const canonicalGroupCwd = await realpath(group.cwd).catch(() => group.cwd);
    const isOwn = (value: string | undefined) => value === group.cwd || value === canonicalGroupCwd;
    const reset = async (signal: AbortSignal) => {
      signal.throwIfAborted();
      const next = await working.set(root.agent, group.cwd, signal);
      if (root.agent.inbox?.nextStep) discardRootDirectoryNotices(root.agent);
      if (!isOwn(next) || !isOwn(working.get(root.agent.session))) {
        throw new OperationError('recovery-needed');
      }
      await this.flush(root);
    };
    if (typeof root.agent.runMaintenance === 'function') {
      await root.agent.runMaintenance(maintenance => reset(AbortSignal.any([this.state.startup.signal, maintenance])));
    } else {
      await reset(this.state.startup.signal);
    }
    void engines.get(this.state.registry)?.invalidate();
  }
  setWorkingDirectory(key: GroupKey, expectedCwd: string, path: string, signal?: AbortSignal) {
    return this.state.queue.run(async () => {
      const group = this.state.record(key);
      if (group.archived || group.supergroup || group.state !== 'ready') throw new OperationError('conflict');
      if (this.state.turns(group).some(turn => this.state.chains.has(turn.id) || !terminal(turn) || turn.state === 'paused')) {
        throw new OperationError('busy');
      }
      const root = need(this.state.roots.get(group.id)), agent = root.agent;
      const working = need(agent.ctx.get('workingDirectory'));
      if (this.state.ctx.agents.get(agent.id) !== agent || !this.valid(group, agent)) throw new OperationError('conflict');
      return agent.runMaintenance(async maintenance => {
        const control = signal ? AbortSignal.any([signal, maintenance]) : maintenance;
        control.throwIfAborted();
        if (working.get(agent.session) !== expectedCwd) throw new OperationError('conflict');
        const hasManagedGuard = typeof this.state.registry.isManagedWorkspacePath === 'function';
        const canonicalGroupCwd = hasManagedGuard
          ? await realpath(group.cwd).catch(() => group.cwd)
          : undefined;
        const isWellFormedAbsolute = (target: string) =>
          isAbsolute(target) && !target.includes('\0') && !target.split(/[\\/]/u).includes('..');
        const isOwnGroupCwd = (target: string, canonical?: string) =>
          target === group.cwd || (canonical !== undefined && canonicalGroupCwd !== undefined && canonical === canonicalGroupCwd);
        const isProtectedDirectoryTarget = async (target: string, canonical?: string) => {
          if (!hasManagedGuard) return false;
          if (!isWellFormedAbsolute(target)) return true;
          const resolvedTarget = canonical ?? await realpath(target).catch(() => undefined);
          if (isOwnGroupCwd(target, resolvedTarget)) return false;
          if (!resolvedTarget) return true;
          return this.state.registry.isManagedWorkspacePath(resolvedTarget).catch(() => true);
        };
        let nextPath = path;
        if (hasManagedGuard) {
          if (!isWellFormedAbsolute(path)) throw new OperationError('invalid');
          const canonicalRequest = await realpath(path).catch(() => undefined);
          if (!canonicalRequest || !(await stat(canonicalRequest).catch(() => undefined))?.isDirectory()) {
            throw new OperationError('invalid');
          }
          if (await isProtectedDirectoryTarget(path, canonicalRequest)) {
            throw new OperationError('invalid');
          }
          nextPath = isOwnGroupCwd(path, canonicalRequest) && path === group.cwd ? group.cwd : canonicalRequest;
        }
        const rollbackCwd = async (observedCwd?: string): Promise<boolean> => {
          const live = working.get(agent.session);
          if (live === expectedCwd) {
            if (agent.inbox?.nextStep) discardRootDirectoryNotices(agent);
            return true;
          }
          if (observedCwd !== undefined && (observedCwd === expectedCwd || live !== observedCwd)) {
            return live === expectedCwd;
          }
          try {
            await working.set(agent, expectedCwd, new AbortController().signal);
            if (agent.inbox?.nextStep) discardRootDirectoryNotices(agent);
            return working.get(agent.session) === expectedCwd;
          } catch {
            return false;
          }
        };
        const handleFailedTransition = async (observedCwd?: string) => {
          const rolledBack = await rollbackCwd(observedCwd);
          void engines.get(this.state.registry)?.invalidate();
          if (!rolledBack) {
            await this.detachDivergedRoot(group.id, root, 'root-unavailable');
          }
        };
        let cwd: string;
        try {
          cwd = await working.set(agent, nextPath, control);
        } catch (error) {
          if (working.get(agent.session) !== expectedCwd || (agent.inbox?.nextStep?.length ?? 0) > 0) {
            await handleFailedTransition();
          }
          throw error;
        }
        if (control.aborted) {
          await handleFailedTransition(cwd);
          control.throwIfAborted();
        }
        if (this.state.ctx.agents.get(agent.id) !== agent || !this.valid(group, agent) || working.get(agent.session) !== cwd) {
          throw new OperationError('conflict');
        }
        if (hasManagedGuard) {
          const canonicalCwd = await realpath(cwd).catch(() => undefined);
          const isDir = canonicalCwd ? (await stat(canonicalCwd).catch(() => undefined))?.isDirectory() : false;
          if (
            !canonicalCwd ||
            !isDir ||
            (canonicalCwd !== cwd && !isOwnGroupCwd(cwd, canonicalCwd)) ||
            await isProtectedDirectoryTarget(cwd, canonicalCwd)
          ) {
            await handleFailedTransition(cwd);
            throw new OperationError('invalid');
          }
        }
        if (agent.inbox?.nextStep) discardRootDirectoryNotices(agent);
        try {
          await this.flush(root);
        } catch (error) {
          await handleFailedTransition(cwd);
          throw error;
        }
        void engines.get(this.state.registry)?.invalidate();
        return { sessionId: agent.id, cwd };
      });
    });
  }
  async open(key: GroupKey) {
    return this.state.queue.run(async () => {
      const g = await this.reconcilePendingRename(this.state.record(key));
      if (g.state !== 'ready') throw new OperationError('recovery-needed');
      await this.restore(g);
      await this.placement.place(g);
      const workspace = await this.workspace(g);
      return { sessionId: g.rootSessionId, workspaceId: String(workspace.id) };
    });
  }
  /** Publish only after title persistence succeeds; a borrowed Agent is never ours to dispose. */
  private async publish(g: GroupRecord, root: GroupRoot): Promise<GroupRoot> {
    try {
      await this.sanitizeRestoredWorkingDirectory(g, root);
      this.state.roots.set(g.id, root);
      await this.initialize(g, root, 'restore');
      await this.placement.place(g);
      if (this.state.reasons.get(g.id) !== 'recovery-needed') this.state.reasons.delete(g.id);
      return root;
    } catch {
      await this.detachDivergedRoot(g.id, root, 'root-unavailable');
      throw new OperationError('recovery-needed');
    }
  }
  async restore(g: GroupRecord): Promise<GroupRoot> {
    const previous = this.state.roots.get(g.id), live = this.state.ctx.agents.get(g.rootSessionId as SessionId);
    if (previous && previous.agent === live && live) {
      if (!this.valid(g, live)) { this.state.reasons.set(g.id, 'root-owned-elsewhere'); throw new OperationError('recovery-needed'); }
      try {
        await this.sanitizeRestoredWorkingDirectory(g, previous);
      } catch {
        await this.detachDivergedRoot(g.id, previous, 'root-unavailable');
        throw new OperationError('recovery-needed');
      }
      // A failed release can leave an owned handle. Do not erase its failed persistence state.
      return this.state.reasons.has(g.id) && this.state.reasons.get(g.id) !== 'recovery-needed' ? this.publish(g, previous) : previous;
    }
    if (previous) {
      try { await this.release(previous); }
      catch { this.state.reasons.set(g.id, 'root-unavailable'); throw new OperationError('recovery-needed'); }
      if (this.state.roots.get(g.id) === previous) this.state.roots.delete(g.id);
    }
    if (live) {
      if (!this.valid(g, live)) {
        this.state.reasons.set(g.id, 'root-owned-elsewhere');
        throw new OperationError('recovery-needed');
      }
      return this.publish(g, { ownership: 'borrowed', agent: live });
    }
    let handle: AgentHandle;
    try {
      handle = await this.state.ctx.agents.resume({
        resumeSessionId: g.rootSessionId as SessionId,
        agentOptions: this.state.route(),
        setup: (ctx) => this.setup(ctx),
        signal: this.state.startup.signal,
      });
    } catch {
      const raced = this.state.ctx.agents.get(g.rootSessionId as SessionId);
      if (raced && this.valid(g, raced)) return this.publish(g, { ownership: 'borrowed', agent: raced });
      this.state.reasons.set(g.id, raced ? 'root-owned-elsewhere' : 'root-unavailable');
      throw new OperationError('recovery-needed');
    }
    if (!this.valid(g, handle.agent)) {
      await handle.dispose();
      this.state.reasons.set(g.id, 'root-unavailable');
      throw new OperationError('recovery-needed');
    }
    return this.publish(g, this.own(handle));
  }
}
