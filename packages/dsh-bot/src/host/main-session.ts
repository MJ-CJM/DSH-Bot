import { workspaceDirectory } from './registry/private-workspace.js';
import { randomUUID } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller';
import type {} from '@deepseek-ai/dsh-session-persistence';
import { SessionId, type SessionHeader } from '@deepseek-ai/dsh-session';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import { sameBot, type BotKey } from '../shared/identity.js';
import { directoryAccess, writableRootPolicy, directoryRevision } from './common/workspace-write-root.js';
import { isDirectoryChange } from './common/working-directory-notice.js';
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace';
import { z } from 'zod';
import type { BotRecord } from '../shared/schema.js';
import type { WorkspaceBlank } from '../shared/remote-contract.js';
import type { DshBotRegistry } from './registry.js';
import { OperationError } from './common/operations.js';
import { DshBotError } from './errors.js';
import { blankBotPreparation, getBotBinding } from './bot-context.js';
import { ensureMainVisible } from './main-presence.js';
import { assertBotRoute } from './common/model-routes.js';
import { NativeSessionRemoval } from './registry/native-session-removal.js';
import { BotWorkspacePlacement } from './registry/bot-workspace.js';

const bindingSchema = z.strictObject({ botId: z.string(), botCreatedAt: z.number(), sessionId: z.string(),
  writableDirectory: z.object({ path: z.string(), sessionCreatedAt: z.number(), directorySeq: z.number() }).optional(),
});
export const mainSessionDomain = defineDomain({
  name: 'dsh_bot_main_session',
  version: 1,
  tables: { bindings: domainTable(bindingSchema) },
});
export interface MainSession {
  sessionId: string;
}
// Owned by one directory request. Only the legacy candidate list is shared.
// Binding, generation, current preset and title checks always run for each Bot.
type DirectoryRead = { roots?: SessionSummary[] };
const keyOf = (bot: BotRecord) => JSON.stringify([bot.id, bot.createdAt]);

/** Normal resolution only selects by identity. Destructive actions require
 * the separate, owner-authorized registry removal path. */
export class MainSessions {
  readonly removals: NativeSessionRemoval;
  private readonly placement: BotWorkspacePlacement;
  private domain!: Domain<typeof mainSessionDomain>;
  private tail: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private closing?: Promise<void>;
  private readonly writableRoots = new Map<Agent['session'], { dispose: () => void; children: Set<() => void> }>();
  private readonly pinned = new Map<string, { botId: string; name: string; title: string }>();
  private readonly naming = new Set<string>();
  private off?: () => void;
  private readonly repairs = new Set<string>();
  private readonly joinChecked = new Set<string>();
  private readonly recoveryGuards = new WeakMap<Agent, () => void>();
  private readonly retainedAtStart = new WeakSet<Agent>();
  private readonly workspaceBlanks = new Map<string, Promise<MainSession>>();
  /** Host-only immutable IDs, including retired Bot generations. No resolve or title writes during forget CAS. */
  boundSessionIds(): string[] {
    return this.domain ? [...this.domain.table('bindings').entries()].map(([, row]) => row.sessionId) : [];
  }
  /** Exact persisted pointer for explicit recovery CAS, including an unavailable former main. */
  boundSessionId(botId: string, botCreatedAt: number): string | undefined {
    return this.domain?.table('bindings').get(JSON.stringify([botId, botCreatedAt]))?.sessionId;
  }
  /** Committed synchronous check for a live main Agent without entering registry or MainSessions queues. */
  isBoundLiveMain(botId: string, botCreatedAt: number, agent: Agent): boolean {
    if (this.stopped || !this.domain) return false;
    if (this.boundSessionId(botId, botCreatedAt) !== agent.session.id) return false;
    const live = this.ctx.agents.get(agent.session.id);
    if (live !== agent || this.recoveryGuards.has(live)) return false;
    const meta = agent.session.header;
    if (
      !meta ||
      !(meta.createdAt >= botCreatedAt) ||
      meta.parentSession ||
      meta.origin === 'subagent' ||
      meta.isSeeded ||
      (meta.delegationDepth ?? 0) > 0
    )
      return false;
    const session = this.ctx.sessions?.get(agent.session.id) ?? agent.session;
    const selected = this.ctx.get?.('sessionProjections')?.snapshot(session).values.agentPreset;
    if ((selected ?? meta.agentPreset) !== `${this.bots.config.presetIdPrefix}${botId}`) return false;
    const binding = getBotBinding(live);
    if (binding) return binding.botId === botId && binding.botCreatedAt === botCreatedAt;
    return true;
  }
  /** A cold main has no Agent. A newly constructed Agent may still be
   * preparing its Bot context. Only warn about the exact instance which
   * was already retained when this plugin started and still lacks a binding. */
  isDetachedMain(botId: string, botCreatedAt: number, sessionId: string): boolean {
    const agent = this.ctx.agents.get(SessionId(sessionId));
    return !!agent && agent.session.id === sessionId && this.retainedAtStart.has(agent) &&
      !getBotBinding(agent) && this.isBoundLiveMain(botId, botCreatedAt, agent);
  }
  releaseWritableDirectory(session: Agent['session']): void {
    const active = this.writableRoots.get(session);
    this.writableRoots.delete(session);
    if (!active) return;
    for (const release of active.children) release();
    active.dispose();
  }
  private selectedDirectory(agent: Agent, owner: BotKey) {
    const { session } = agent;
    const grant = this.domain?.table('bindings').get(JSON.stringify([owner.botId, owner.botCreatedAt]))?.writableDirectory;
    if (grant && grant.sessionCreatedAt === session.header.createdAt && this.isBoundLiveMain(owner.botId, owner.botCreatedAt, agent) &&
        grant.path === agent.ctx.get('workingDirectory')?.get(session) && grant.directorySeq === directoryRevision(session)) return grant.path;
  }
  /** Restore only a folder chosen by the owner for this incarnation and this exact native cd.
   * When managed-path checks are wired (production Host), fail closed on unnormalized symlinks,
   * vanished targets, or managed DSH/Bot directories. */
  restoreWritableDirectory(agent: Agent, owner: BotKey): void {
    const { session } = agent;
    if (this.writableRoots.has(session)) return;
    const path = this.selectedDirectory(agent, owner), policy = writableRootPolicy(agent);
    if (!path || !policy) return;
    if (typeof this.bots.isManagedWorkspacePathSync === 'function') {
      try {
        const info = lstatSync(path);
        if (!info.isDirectory() || info.isSymbolicLink()) return;
        const canonical = realpathSync(path);
        if (canonical !== path) return;
        const headerCwd = session.header.cwd;
        const canonicalHeader = headerCwd ? (() => { try { return realpathSync(headerCwd); } catch { return headerCwd; } })() : undefined;
        if (canonical !== headerCwd && canonical !== canonicalHeader && this.bots.isManagedWorkspacePathSync(canonical)) return;
      } catch {
        return;
      }
    }
    this.writableRoots.set(session, { dispose: policy.registerWritableRoot(session, path), children: new Set() });
  }
  /** DSH registers additional roots per Session. Forward only this owner's explicit
   * project selection, never the sandbox's aggregate roots or one-shot approvals. */
  captureWritableDirectory(agent: Agent, owner: BotKey) {
    const { session } = agent, active = this.writableRoots.get(session);
    if (!active) return;
    const path = this.selectedDirectory(agent, owner);
    if (!path) return;
    const authorized = () => {
      const binding = getBotBinding(agent);
      return !!binding && sameBot(binding, owner) && agent.ctx.get('sandboxPolicy')?.resolve({ session }).mode === 'workspace-write';
    };
    if (!authorized()) return;
    const current = () => this.writableRoots.get(session) === active && authorized() && this.selectedDirectory(agent, owner) === path;
    return { current, attach(child: Agent) {
      if (!current() || child.session.header.parentSession !== session.id ||
          child.ctx.get('workingDirectory')?.get(child.session) !== path) throw new OperationError('conflict');
      if (directoryAccess(child, path) !== 'needsGrant') return () => {};
      const dispose = writableRootPolicy(child)?.registerWritableRoot(child.session, path);
      if (!dispose) throw new OperationError('unavailable');
      const release = () => { if (active.children.delete(release)) dispose(); };
      active.children.add(release);
      return release;
    } };
  }
  workingDirectoryAccess(agent: Agent, owner: BotKey, expectedCwd: string) {
    return this.serialize(async () => {
      if (!this.isBoundLiveMain(owner.botId, owner.botCreatedAt, agent) ||
          agent.ctx.get('workingDirectory')?.get(agent.session) !== expectedCwd ||
          this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(agent.session.id)) throw new OperationError('conflict');
      this.restoreWritableDirectory(agent, owner);
      return directoryAccess(agent, expectedCwd);
    });
  }
  changeWorkingDirectory(agent: Agent, owner: BotKey, expectedCwd: string, path: string, allowWrite: boolean, signal?: AbortSignal): Promise<string> {
    // Use the same lock order as main recovery: binding queue, then native maintenance.
    return this.serialize(() => agent.runMaintenance(async maintenance => {
      const control = signal ? AbortSignal.any([signal, maintenance]) : maintenance;
      const { session } = agent, key = JSON.stringify([owner.botId, owner.botCreatedAt]);
      const working = agent.ctx.get('workingDirectory');
      if (!working) throw new OperationError('unavailable');
      const current = () => {
        const binding = getBotBinding(agent);
        return binding && binding.botId === owner.botId && binding.botCreatedAt === owner.botCreatedAt &&
          this.bots.botSnapshot(owner.botId, owner.botCreatedAt) && this.isBoundLiveMain(owner.botId, owner.botCreatedAt, agent) &&
          !this.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(session.id);
      };
      control.throwIfAborted();
      if (!current() || working.get(session) !== expectedCwd) throw new OperationError('conflict');
      const hasManagedGuard = typeof this.bots.isManagedWorkspacePath === 'function';
      const canonicalHeaderCwd = session.header.cwd
        ? await realpath(session.header.cwd).catch(() => session.header.cwd)
        : undefined;
      const isOwnHeaderCwd = (target: string, canonical?: string) =>
        (session.header.cwd !== undefined && target === session.header.cwd) ||
        (canonical !== undefined && canonicalHeaderCwd !== undefined && canonical === canonicalHeaderCwd);
      const isWellFormedAbsolute = (target: string) =>
        isAbsolute(target) && !target.includes('\0') && !target.split(/[\\/]/u).includes('..');
      const isProtectedDirectoryTarget = async (target: string, canonical?: string) => {
        if (!hasManagedGuard) return false;
        if (!isWellFormedAbsolute(target)) return true;
        const resolvedTarget = canonical ?? await realpath(target).catch(() => undefined);
        if (isOwnHeaderCwd(target, resolvedTarget)) return false;
        if (!resolvedTarget) return true;
        return this.bots.isManagedWorkspacePath(resolvedTarget).catch(() => true);
      };
      let nextPath = path;
      if (hasManagedGuard) {
        if (!isWellFormedAbsolute(path)) throw new OperationError('approval-denied');
        const canonicalRequest = await realpath(path).catch(() => undefined);
        const requestIsDir = canonicalRequest
          ? (await stat(canonicalRequest).catch(() => undefined))?.isDirectory()
          : false;
        if (!canonicalRequest || !requestIsDir || await isProtectedDirectoryTarget(path, canonicalRequest)) {
          throw new OperationError('approval-denied');
        }
        nextPath = canonicalRequest;
      }
      const initialRevision = directoryRevision(session);
      const rollbackCwd = async (observedCwd?: string) => {
        const live = working.get(session);
        const revChanged = directoryRevision(session) !== initialRevision;
        if (live === expectedCwd && !revChanged) return;
        this.releaseWritableDirectory(session);
        if (live === expectedCwd || !current()) return;
        if (observedCwd !== undefined && (observedCwd === expectedCwd || live !== observedCwd)) return;
        try {
          await working.set(agent, expectedCwd, new AbortController().signal);
        } catch {
          /* Best-effort rollback when post-set validation, abort, or flush fails. */
        }
      };
      let cwd: string;
      try {
        cwd = await working.set(agent, nextPath, control);
      } catch (error) {
        await rollbackCwd();
        throw error;
      }
      if (control.aborted) {
        await rollbackCwd(cwd);
        control.throwIfAborted();
      }
      if (!current() || working.get(session) !== cwd) throw new OperationError('conflict');
      let canonicalCwd: string | undefined;
      if (hasManagedGuard) {
        canonicalCwd = await realpath(cwd).catch(() => undefined);
        const cwdIsDir = canonicalCwd
          ? (await stat(canonicalCwd).catch(() => undefined))?.isDirectory()
          : false;
        if (
          !canonicalCwd ||
          !cwdIsDir ||
          (canonicalCwd !== cwd && !isOwnHeaderCwd(cwd, canonicalCwd)) ||
          await isProtectedDirectoryTarget(cwd, canonicalCwd)
        ) {
          await rollbackCwd(cwd);
          throw new OperationError('approval-denied');
        }
      }
      let flushed = false;
      try {
        flushed = await this.ctx.sessions.flush(session);
      } catch (error) {
        await rollbackCwd(cwd);
        throw error;
      }
      if (!flushed) {
        await rollbackCwd(cwd);
        throw new OperationError('unavailable');
      }
      if (!allowWrite) {
        if (cwd !== expectedCwd || directoryRevision(session) !== initialRevision) {
          this.releaseWritableDirectory(session);
        }
        return cwd;
      }
      const table = this.domain.table('bindings'), row = table.get(key);
      if (row?.sessionId !== session.id) throw new OperationError('conflict');
      this.releaseWritableDirectory(session);
      const policy = writableRootPolicy(agent);
      const grant = policy && !isOwnHeaderCwd(cwd, canonicalCwd ?? cwd)
        ? { path: cwd, sessionCreatedAt: session.header.createdAt, directorySeq: directoryRevision(session) } : undefined;
      if (!grant && !row.writableDirectory) return cwd;
      // While maintenance excludes new model operations, stage the grant and commit the owner selection.
      // A failed store write must not leave the newly selected path writable.
      if (grant && policy) this.writableRoots.set(session, { dispose: policy.registerWritableRoot(session, cwd), children: new Set() });
      try { await table.put(key, { ...row, writableDirectory: grant }); }
      catch (error) { this.releaseWritableDirectory(session); throw error; }
      return cwd;
    }));
  }
  /** Committed synchronous lookup of a Bot incarnation's persisted main session without entering queues. */
  boundMainSnapshot(botId: string, botCreatedAt: number): MainSession | undefined {
    if (this.stopped || !this.domain) return undefined;
    const sessionId = this.boundSessionId(botId, botCreatedAt);
    if (!sessionId) return undefined;
    const live = this.ctx.agents.get(sessionId as SessionId);
    if (live) return this.isBoundLiveMain(botId, botCreatedAt, live) ? { sessionId } : undefined;
    const session = this.ctx.sessions?.get(sessionId as SessionId);
    if (session) {
      const meta = session.header;
      if (
        !meta ||
        !(meta.createdAt >= botCreatedAt) ||
        meta.parentSession ||
        meta.origin === 'subagent' ||
        meta.isSeeded ||
        (meta.delegationDepth ?? 0) > 0
      )
        return undefined;
      const selected = this.ctx.get?.('sessionProjections')?.snapshot(session).values.agentPreset;
      if ((selected ?? meta.agentPreset) !== `${this.bots.config.presetIdPrefix}${botId}`) return undefined;
    }
    return { sessionId };
  }
  constructor(
    private readonly ctx: Context,
    private readonly bots: DshBotRegistry,
  ) {
    this.placement = new BotWorkspacePlacement(ctx, bots,
      () => [...this.domain.table('bindings').entries()].map(([, row]) => row),
      (id, bot) => this.eligible(id, bot, true));
    this.removals = new NativeSessionRemoval(ctx, bots, owner => {
      const table = this.domain.table('bindings');
      const key = JSON.stringify([owner.botId, owner.botCreatedAt]);
      const row = table.get(key);
      if (!row) return;
      if (!sameBot(row, owner) || [...table.entries()].some(([k, r]) => k !== key && r.sessionId === row.sessionId))
        throw new Error('Ambiguous Bot session binding');
      return row.sessionId;
    }, (id, bot) => this.eligible(id, bot, true));
  }
  serializeRemoval<T>(work: () => Promise<T>) { return this.serialize(work); }
  async start() {
    await this.ctx.effect(async () => {
      this.domain = await this.ctx.storageDomain.open(mainSessionDomain);
      try {
        const agents = this.ctx.get('agents');
        if (agents) for (const id of this.boundSessionIds()) {
          const live = agents.get(SessionId(id));
          if (live) this.retainedAtStart.add(live);
        }
        await this.removals.start();
      }
      catch (error) { await this.domain.close(); throw error; }
      try { await this.placement.start(); }
      catch { this.ctx.logger.warn('[dsh-bot] sidebar grouping unavailable; original workspaces retained'); }
      return () => this.close();
    }, 'dsh-bot: main session store');
    this.ctx.effect(() => this.ctx.on('session/disposed', session => {
      if (this.stopped) return;
      void this.serialize(() => this.removals.retryReleased(session.id))
        .catch(() => this.ctx.logger.warn('[dsh-bot] deferred session removal requires a restart or review'));
    }, { global: true }), 'dsh-bot: retry committed native session removal after release');
    this.off = this.ctx.effect(
      () =>
        this.ctx.on('session/event', (session, event) => {
          if (isDirectoryChange(event.type)) this.releaseWritableDirectory(session);
          const pin = this.pinned.get(session.id);
          if (
            event.type !== 'session/title' ||
            this.naming.has(session.id) ||
            !pin ||
            event.data.title === pin.title ||
            this.repairs.has(session.id)
          )
            return;
          // Coalesce a burst; rename emits the desired title and cannot loop.
          this.repairs.add(session.id);
          queueMicrotask(() => {
            if (this.stopped) return;
            this.pinned.delete(session.id);
            void this.find(pin.botId)
              .catch(() => this.ctx.logger.warn('[dsh-bot] main title repair unavailable'))
              .finally(() => this.repairs.delete(session.id));
          });
        }),
      'dsh-bot: main title invariant',
    );
  }
  private serialize<T>(work: () => Promise<T>): Promise<T> {
    if (this.stopped) return Promise.reject(new DshBotError('bot/unavailable', 'Main sessions are closing'));
    const task = this.tail.then(work);
    this.tail = task.catch(() => {});
    return task;
  }
  private async header(id: string): Promise<SessionHeader | undefined> {
    const live = this.ctx.sessions.get(id as SessionId)?.header;
    if (live) return live;
    const persistence = this.ctx.get('sessionPersistence');
    if (!persistence) throw new DshBotError('bot/unavailable', 'Session metadata is unavailable');
    return (await persistence.stat(id as SessionId))?.header;
  }
  private async identity(id: string, bot: BotRecord) {
    const meta = await this.header(id);
    if (
      !meta ||
      meta.createdAt < bot.createdAt ||
      meta.parentSession ||
      meta.origin === 'subagent' ||
      meta.isSeeded ||
      (meta.delegationDepth ?? 0) > 0
    )
      return;
    const session = this.ctx.sessions.get(id as SessionId);
    let selected: unknown;
    let coldTitle: unknown;
    if (session) selected = this.ctx.get('sessionProjections')?.snapshot(session).values.agentPreset;
    else {
      if (typeof this.ctx.sessionController.projections !== 'function')
        throw new DshBotError('bot/unavailable', 'Current session identity is unavailable');
      const projection = await this.ctx.sessionController.projections({ sessionId: id as SessionId }, new AbortController().signal);
      if (projection?.kind !== 'sequenced')
        throw new DshBotError('bot/unavailable', 'Current session identity is unconfirmed');
      selected = projection.values.agentPreset;
      coldTitle = projection.values.title;
    }
    return { meta, preset: selected ?? meta.agentPreset, coldTitle };
  }
  private async eligible(id: string, bot: BotRecord, persisted = false, observeTitle = false): Promise<boolean> {
    const identity = await this.identity(id, bot);
    if (identity?.preset !== `${this.bots.config.presetIdPrefix}${bot.id}`) return false;
    const live = this.ctx.agents.get(id as SessionId);
    if (live) {
      if (this.recoveryGuards.has(live)) return false;
      const binding = getBotBinding(live);
      if (binding) return binding.botId === bot.id && binding.botCreatedAt === bot.createdAt;
      // ConfigEditor remounts the Host while native Agents may stay retained.
      // Missing process-local context is not evidence that their durable Bot
      // identity disappeared. Only an exact saved incarnation may use this
      // fallback; it never binds an Agent or grants execution permissions.
      if (!persisted) return false;
      return true;
    }
    // A native rename resumes the Agent and takes a writer lease, even if
    // the title is already correct. A directory refresh must not do this.
    if (observeTitle && identity.coldTitle === bot.name)
      this.pinned.set(id, { botId: bot.id, name: bot.name, title: bot.name });
    return true;
  }
  private async restoreBlankDefault(id: string, bot: BotRecord, afterRestore?: () => Promise<void>): Promise<boolean> {
    const presets = this.ctx.agentPresets;
    const defaultPreset = presets.defaultId;
    const prefix = this.bots.config.presetIdPrefix;
    const botPreset = `${prefix}${bot.id}`;
    const identity = await this.identity(id, bot);
    if (!defaultPreset || defaultPreset.startsWith(prefix) ||
      identity?.meta.agentPreset !== botPreset || identity.preset !== defaultPreset)
      return false;

    // DSH can reuse a blank workspace conversation for its default preset.
    // On an exact owner open, the native preset selector can restore this
    // Bot's original blank on the same ID. It refuses a started turn.
    const sessionId = SessionId(id);
    const live = this.ctx.agents.get(sessionId);
    const resolved = live ? { agent: live } : await this.ctx.sessionController.resolveAgent(sessionId);
    if (!('agent' in resolved)) return false;
    const { agent } = resolved;
    if ((await this.bots.get(bot.id)).createdAt !== bot.createdAt || this.boundSessionId(bot.id, bot.createdAt) !== id)
      return false;
    const binding = getBotBinding(agent);
    const projectedPreset = () => this.ctx.get('sessionProjections')?.snapshot(agent.session).values.agentPreset;
    const pending = () => agent.inbox.nextTurn.length || agent.inbox.nextStep.length;
    if (agent.session.id !== sessionId || this.ctx.agents.get(sessionId) !== agent ||
      projectedPreset() !== defaultPreset || presets.defaultId !== defaultPreset || agent.status !== 'idle' || pending() ||
      this.bots.memoryKernel?.domain.table('flow_sessions').get(id) ||
      (binding && (binding.botId !== bot.id || binding.botCreatedAt !== bot.createdAt)) ||
      agent.session.snapshotEvents().some(event => event.type === 'turn/start' || event.type === 'user/message' || event.type === 'assistant/message'))
      return false;

    // Native maintenance keeps newly queued input from running during
    // re-composition. A retained guard fails closed if rollback also fails.
    const restored = await agent.runMaintenance(async signal => {
      if (signal.aborted || pending() || projectedPreset() !== defaultPreset) return false;
      const guard = this.recoveryGuards.get(agent) ?? agent.ctx.effect(() =>
        agent.ctx.on('agent/pre-step', async (_payload, next) =>
          this.recoveryGuards.has(agent) && projectedPreset() === botPreset ? { kind: 'reject' } : next(),
        { prepend: true }), 'dsh-bot: incomplete Bot main recovery');
      this.recoveryGuards.set(agent, guard);
      const ready = () => {
        this.recoveryGuards.delete(agent);
        guard();
      };
      try {
        if (await presets.select(agent, botPreset) !== botPreset) throw new Error('Native preset not restored');
        const prepare = blankBotPreparation(agent);
        if (!prepare) throw new Error('Bot preset context is unavailable');
        await prepare(agent, { botId: bot.id, botCreatedAt: bot.createdAt });
        const activeBinding = getBotBinding(agent);
        if (activeBinding?.botId !== bot.id || activeBinding.botCreatedAt !== bot.createdAt ||
          !(await this.ctx.sessions.flush(agent.session)) || signal.aborted || pending() ||
          projectedPreset() !== botPreset || blankBotPreparation(agent) !== prepare)
          throw new Error('Bot preset context changed during recovery');
        if (afterRestore) {
          await afterRestore();
          if (signal.aborted || pending() || projectedPreset() !== botPreset || blankBotPreparation(agent) !== prepare)
            throw new Error('Bot preset context changed during workspace creation');
        }
        ready();
        return true;
      } catch {
        if (projectedPreset() === botPreset && this.ctx.agents.get(sessionId) === agent) {
          try {
            await presets.select(agent, defaultPreset);
            await this.ctx.sessions.flush(agent.session);
          } catch {
            this.ctx.logger.warn('[dsh-bot] blank main recovery remains blocked');
          }
        }
        if (projectedPreset() === defaultPreset) ready();
        return false;
      }
    });
    return restored && this.eligible(id, bot, true);
  }
  private async pin(bot: BotRecord, sessionId: string) {
    const pinned = this.pinned.get(sessionId);
    if (pinned?.botId === bot.id && pinned.name === bot.name) return;
    // A reload clears this map, even when DSH keeps the same live session.
    // Reuse only an explicit native pin. An automatic title can still drift.
    const live = this.ctx.sessions.get(SessionId(sessionId));
    const logged = live && this.ctx.get('sessionTitle')?.get(live);
    this.naming.add(sessionId);
    let title: string;
    try {
      title = logged?.source.kind === 'user' && logged.title === bot.name
        ? logged.title
        : (await this.ctx.sessionController.rename({ sessionId: SessionId(sessionId), title: bot.name })).title;
    } catch (error) {
      this.pinned.delete(sessionId);
      throw error;
    } finally {
      this.naming.delete(sessionId);
    }
    // Native normalization folds whitespace; use its accepted value for the event guard.
    this.pinned.set(sessionId, { botId: bot.id, name: bot.name, title });
    const session = this.ctx.sessions.get(sessionId as SessionId);
    if (!session || !(await this.ctx.sessions.flush(session))) {
      this.pinned.delete(sessionId);
      throw new DshBotError('bot/unavailable', 'Main title flush failed');
    }
  }
  // A newly opened template Bot also needs a non-reusable native main, even
  // when it has no onboarding flow. Never wake a cold session, a previously
  // saved blank, a running agent or an ordinary chat.
  private async showNewMain(bot: BotRecord, id: string) {
    const agent = this.ctx.agents.get(SessionId(id));
    if (agent?.status !== 'idle' || agent.session.id !== id || !getBotBinding(agent)) return;
    const check = () => {
      const binding = getBotBinding(agent);
      if (binding?.botId !== bot.id || binding.botCreatedAt !== bot.createdAt ||
        !this.isBoundLiveMain(bot.id, bot.createdAt, agent) || !this.bots.botSnapshot(bot.id, bot.createdAt))
        throw new DshBotError('bot/conflict', 'New main identity changed');
    };
    try {
      if (await ensureMainVisible(agent, check, 'create')) await this.ctx.sessions.flush(agent.session);
    } catch {
      // A concurrent prompt wins. Opening the real conversation must still
      // work on hosts that cannot initialize the sidebar without user input.
    }
    check();
  }
  private async migrationRoots() {
    const { items } = await this.ctx.sessionController.list({}, new AbortController().signal);
    return items.filter(row => !row.parentSessionId && row.origin !== 'subagent')
      .sort((a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId));
  }
  private async resolve(botId: string, create: boolean, expectedBotCreatedAt?: number,
    origin: 'main' | 'channel' = 'main', read?: DirectoryRead): Promise<MainSession | undefined> {
    const bot = await this.bots.get(botId);
    if (expectedBotCreatedAt !== undefined && bot.createdAt !== expectedBotCreatedAt)
      throw new DshBotError('bot/conflict', 'Bot identity changed');
    const key = keyOf(bot);
    const table = this.domain.table('bindings');
    const saved = table.get(key);
    let binding = saved;
    let createdHere = false;
    if (binding && !(await this.eligible(binding.sessionId, bot, true, !create)) &&
      !(create && expectedBotCreatedAt !== undefined && await this.restoreBlankDefault(binding.sessionId, bot))) {
      // Keep the durable pointer for explicit recovery and narrow native UI
      // guards. Opening it must not silently mint a different conversation.
      this.pinned.delete(binding.sessionId);
      if (create) throw new DshBotError('bot/unavailable', 'The saved main conversation identity is unavailable');
      binding = undefined;
    }
    if (!binding) {
      // Migration runs only for an unmapped incarnation. A deleted main must not resurrect hidden legacy history.
      if (saved) return undefined;
      // Resolution is serialized. A failed read leaves the batch empty for a retry.
      const batch = read ?? {};
      batch.roots ??= await this.migrationRoots();
      for (const candidate of batch.roots) {
        const projected = candidate.projections?.values.agentPreset;
        if (projected !== undefined && projected !== `${this.bots.config.presetIdPrefix}${bot.id}`) continue;
        if (
          [...table.entries()].some(
            ([, row]) =>
              row.botId === bot.id && row.botCreatedAt !== bot.createdAt && row.sessionId === candidate.sessionId,
          )
        )
          continue;
        if (!(await this.eligible(candidate.sessionId, bot))) continue;
        binding = { botId, botCreatedAt: bot.createdAt, sessionId: candidate.sessionId };
        break;
      }
      if (!binding && create) {
        const presetId = `${this.bots.config.presetIdPrefix}${bot.id}`;
        const preset = (await this.ctx.agentPresets.list()).find((row) => row.id === presetId);
        if (!preset || preset.broken) throw new DshBotError('bot/unavailable', 'Bot preset is unavailable');
        await this.assertRunnable(bot);
        const workspace = await this.bots.ensureBotWorkspace(bot.id, bot.createdAt);
        const created = await this.ctx.sessionController.create({
          workspaceId: workspace.workspaceId as WorkspaceId,
          agentPreset: presetId,
        });
        binding = { botId, botCreatedAt: bot.createdAt, sessionId: created.sessionId };
        createdHere = true;
        const session = this.ctx.sessions.get(created.sessionId);
        if (!session || !(await this.ctx.sessions.flush(session)))
          throw new DshBotError('bot/unavailable', 'Main header flush failed');
        if (!(await this.eligible(binding.sessionId, bot, true)))
          throw new DshBotError('bot/conflict', 'Native main identity changed');
      }
      if (binding) await table.put(key, binding);
    }
    if (!binding) return undefined;
    // Recheck after async creation/migration. A same-id replacement never inherits it.
    const current = await this.bots.get(botId);
    if (current.createdAt !== bot.createdAt) throw new DshBotError('bot/conflict', 'Bot identity changed');
    // The directory already checked the exact cold binding, preset and title above.
    // No write or resume needs a second projection. Always recheck after a migration,
    // rename or activation, and on every explicit open (even a cold one).
    const pinned = this.pinned.get(binding.sessionId);
    if (read && !create && saved && pinned?.botId === botId && pinned.name === current.name &&
        !this.ctx.sessions.get(SessionId(binding.sessionId)) && !this.ctx.agents.get(SessionId(binding.sessionId)))
      return { sessionId: binding.sessionId };
    await this.pin(current, binding.sessionId);
    // Desktop can select its default on a newly attached blank while the
    // binding and title are being persisted. Apply the same exact-open guard
    // as above, including the durable pointer and empty inbox/history checks.
    if (!(await this.eligible(binding.sessionId, current, true)) &&
      !(create && expectedBotCreatedAt !== undefined && await this.restoreBlankDefault(binding.sessionId, current)))
      throw new DshBotError('bot/conflict', 'Native main identity changed');
    if ((await this.bots.get(botId)).createdAt !== bot.createdAt)
      throw new DshBotError('bot/conflict', 'Bot identity changed');
    if (create) {
      await this.joinBotWorkspace(binding.sessionId, current);
      await this.placement.place(current, binding.sessionId);
      // Joining and regrouping are asynchronous. Desktop can claim an empty
      // row for its default preset after the title check. Never hand that
      // ordinary Agent to the caller as a Bot (its tools and memory differ).
      const exact = expectedBotCreatedAt === current.createdAt;
      const live = this.ctx.agents.get(SessionId(binding.sessionId));
      if (live && !this.isBoundLiveMain(botId, current.createdAt, live) &&
        !(exact && await this.restoreBlankDefault(binding.sessionId, current)))
        throw new DshBotError('bot/conflict', 'Native main identity changed during workspace placement');
      if (createdHere && exact && origin === 'main')
        await this.showNewMain(current, binding.sessionId);
    }
    return { sessionId: binding.sessionId };
  }
  /** Refuse an unrunnable Bot model before native creation. The Bot preset refuses it during Agent
   * setup, after the native log is written but before workspace attachment (desktop 2026-12-03). */
  private async assertRunnable(bot: BotRecord) {
    const llm = this.ctx.get('llm');
    if (bot.model && llm) await assertBotRoute(llm, bot.id, bot.model);
  }
  /** Native creation attaches a new main to its Bot workspace (or the legacy shared Bots workspace
   * for older sessions). Attach only a main that no workspace accounts, whose cwd matches an already
   * registered workspace for this Bot, and that is not older than that workspace: an older main may
   * have left with a deleted workspace, and that removal stays. Never create directories or new
   * workspaces here, and never block opening. */
  private async joinBotWorkspace(sessionId: string, bot: BotRecord) {
    const registry = this.ctx.get('workspaceRegistry');
    if (this.joinChecked.has(sessionId) || typeof registry?.list !== 'function' || typeof registry.get !== 'function') return;
    const id = SessionId(sessionId);
    try {
      if (registry.list().some(workspace => workspace.sessionIds.includes(id))) return;
      this.joinChecked.add(sessionId);
      const meta = await this.header(sessionId);
      if (!meta?.cwd) return;
      const workspace = typeof registry.resolveByPath === 'function'
        ? await registry.resolveByPath(meta.cwd)
        : registry.list().find(entry => workspaceDirectory(registry,entry) === meta.cwd);
      if (!workspace || meta.cwd !== workspaceDirectory(registry,workspace)) {
        await this.placement.rejoin(bot, sessionId);
        return;
      }
      if (meta.createdAt < Date.parse(workspace.createdAt)) return;
      let authorized = false;
      if (typeof this.bots.matchesExistingWorkspace === 'function') {
        authorized = await this.bots.matchesExistingWorkspace(bot, meta.cwd);
      } else {
        const own = await this.bots.ensureBotWorkspace(bot.id, bot.createdAt).catch(() => undefined);
        const shared = own?.workspaceId === workspace.id ? undefined : await this.bots.ensureBotsWorkspace().catch(() => undefined);
        authorized = own?.workspaceId === workspace.id || shared?.workspaceId === workspace.id;
      }
      if (!authorized) return;
      await workspace.attachSession(id);
    } catch {
      this.ctx.logger.warn('[dsh-bot] Bot main could not join its workspace');
    }
  }
  find(botId: string, read?: DirectoryRead) {
    return this.serialize(() => this.resolve(botId, false, undefined, 'main', read));
  }
  /** A legacy channel archive can become safe to group after startup. Never create a new binding here. */
  regroup(owner: BotKey, main: string) {
    return this.serialize(async () => {
      const bot = this.bots.botSnapshot(owner.botId, owner.botCreatedAt);
      if (!this.stopped && bot && this.boundSessionId(owner.botId, owner.botCreatedAt) === main)
        await this.placement.place(bot, main);
    });
  }
  /** Native New can select the default preset on a blank Bot main. Keep that ID for its Bot
   * and give the ordinary conversation its own ID in the workspace that actually lists it. */
  resolveWorkspaceBlank(target: WorkspaceBlank): Promise<MainSession> {
    const { botId, botCreatedAt, sessionId } = target;
    const key = JSON.stringify([botId, botCreatedAt, sessionId]);
    const pending = this.workspaceBlanks.get(key);
    if (pending) return pending;
    const resolve = this.serialize(async () => {
      const requireBinding = async () => {
        const bot = await this.bots.get(botId);
        if (bot.createdAt !== botCreatedAt || this.boundSessionId(botId, botCreatedAt) !== sessionId)
          throw new DshBotError('bot/conflict', 'Bot main binding changed');
        return bot;
      };
      const bot = await requireBinding();
      if (await this.eligible(sessionId, bot, true)) {
        await requireBinding();
        return { sessionId };
      }
      const registry = this.ctx.workspaceRegistry;
      const id = SessionId(sessionId);
      const workspace = () => {
        const matches = registry.list().filter(row => row.sessionIds.includes(id));
        return matches.length === 1 && !registry.archivedSessionIds.includes(id) ? matches[0] : undefined;
      };
      const original = workspace();
      if (!original) throw new DshBotError('bot/unavailable', 'Blank main has no active workspace');
      let ordinaryId: SessionId | undefined;
      const defaultPreset = this.ctx.agentPresets.defaultId;
      const restored = await this.restoreBlankDefault(sessionId, bot, async () => {
        await requireBinding();
        if (workspace()?.id !== original.id || this.ctx.agentPresets.defaultId !== defaultPreset)
          throw new DshBotError('bot/conflict', 'The workspace or default preset changed');
        // Passing no sessionId tells the native controller to mint a new ordinary session.
        const created = await this.ctx.sessionController.create({ workspaceId: original.id });
        if (created.sessionId === id || created.agentPreset !== defaultPreset)
          throw new DshBotError('bot/conflict', 'Native workspace conversation identity changed');
        await requireBinding();
        if (workspace()?.id !== original.id) throw new DshBotError('bot/conflict', 'Main workspace changed');
        ordinaryId = created.sessionId;
      });
      if (!restored || !ordinaryId) throw new DshBotError('bot/unavailable', 'Could not confirm the blank Bot main');
      this.bots.invalidate();
      return { sessionId: ordinaryId };
    }).finally(() => { this.workspaceBlanks.delete(key); });
    this.workspaceBlanks.set(key, resolve);
    return resolve;
  }
  async open(botId: string, expectedBotCreatedAt?: number, origin: 'main' | 'channel' = 'main'): Promise<MainSession> {
    return this.serialize(async () => {
      const result = await this.resolve(botId, true, expectedBotCreatedAt, origin);
      if (!result) throw new DshBotError('bot/unavailable', 'Main session unavailable');
      return result;
    });
  }
  /** Explicit user recovery: create a new native conversation without copying or erasing lineage. */
  fresh(botId: string, expectedBotCreatedAt: number, expectedSessionId: string | null): Promise<MainSession> {
    return this.serialize(async () => {
      const bot = await this.bots.get(botId);
      if (bot.createdAt !== expectedBotCreatedAt) throw new DshBotError('bot/conflict', 'Bot identity changed');
      const key = keyOf(bot), table = this.domain.table('bindings');
      const matches = () => (table.get(key)?.sessionId ?? null) === expectedSessionId;
      if (!matches()) throw new DshBotError('bot/conflict', 'Main conversation changed');
      const presetId = `${this.bots.config.presetIdPrefix}${bot.id}`;
      const preset = (await this.ctx.agentPresets.list()).find(row => row.id === presetId);
      if (!preset || preset.broken) throw new DshBotError('bot/unavailable', 'Bot preset is unavailable');
      await this.assertRunnable(bot);
      const workspace = await this.bots.ensureBotWorkspace(bot.id, bot.createdAt);
      const newId = SessionId(randomUUID());
      const created = await this.ctx.sessionController.create({ sessionId: newId, workspaceId: workspace.workspaceId as WorkspaceId, agentPreset: presetId });
      if (created.sessionId !== newId) throw new DshBotError('bot/conflict', 'Native conversation identity changed');
      const session = this.ctx.sessions.get(created.sessionId);
      if (!session || !(await this.ctx.sessions.flush(session))) throw new DshBotError('bot/unavailable', 'Fresh main header flush failed');
      if (!(await this.eligible(created.sessionId, bot, true))) throw new DshBotError('bot/conflict', 'Native main identity changed');
      const current = await this.bots.get(botId);
      if (current.createdAt !== expectedBotCreatedAt) throw new DshBotError('bot/conflict', 'Bot identity changed');
      try {
        const latest = await this.bots.get(botId);
        if (latest.createdAt !== expectedBotCreatedAt || !matches()) throw new DshBotError('bot/conflict', 'Main conversation changed');
        // This serialized service is the sole binding writer. Recheck after every native await.
        await table.put(key, { botId, botCreatedAt: expectedBotCreatedAt, sessionId: created.sessionId });
      } catch (error) { this.pinned.delete(created.sessionId); throw error; }
      await this.placement.place(current, created.sessionId);
      if (expectedSessionId) {
        const old = this.ctx.sessions.get(SessionId(expectedSessionId));
        if (old) this.releaseWritableDirectory(old);
        this.pinned.delete(expectedSessionId);
      }
      this.bots.invalidate();
      return { sessionId: created.sessionId };
    });
  }
  close(): Promise<void> {
    this.closing ??= (async () => {
      this.stopped = true;
      const errors: unknown[] = [];
      try {
        this.off?.();
      } catch (error) {
        errors.push(error);
      }
      await this.tail.catch(() => {});
      for (const session of this.writableRoots.keys()) this.releaseWritableDirectory(session);
      this.pinned.clear();
      this.naming.clear();
      this.repairs.clear();
      this.joinChecked.clear();
      try { await this.placement.close(); }
      catch (error) { errors.push(error); }
      try { await this.removals.close(); }
      catch (error) { errors.push(error); }
      try {
        await this.domain?.close();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, 'Main sessions shutdown failed');
    })();
    return this.closing;
  }
}
