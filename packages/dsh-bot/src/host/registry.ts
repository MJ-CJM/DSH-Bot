import { roleAliases } from '../shared/builtin-team.js';
import { builtinTeam } from './registry/builtin-seed.js';
import { installBuiltinSchema, type InstallBuiltin } from '../shared/schema.js';
import { workStatus } from './work-status.js';
import type { WorkQuery } from '../shared/work-status.js';
import { teamUsage } from './messaging/team-usage.js';
import { MemoryConsolidation } from './memory/consolidation.js';
import { nativeConsolidation } from './memory/consolidation-native.js';
import { createHash } from 'node:crypto';
import { createForChatSchema, type CreateForChatInput, type StartOnboardingInput } from '../shared/onboarding.js';
import type { Onboarding } from './onboarding/coordinator.js';
import type { Supergroup } from './supergroup/service.js';
import { AutoShareQuota } from './memory/quota.js';
import { autoShareToggleSchema } from '../shared/data-flow.js';
import { migrateMemoryDeny } from '../shared/memory-tool-names.js';
import { MemoryManagement } from './memory/facade.js';
import { retireShard } from './memory/shards.js';
import { isDeepStrictEqual } from 'node:util';
import type {} from '@deepseek-ai/dsh-workspace';
import { Remote, RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { botIdSchema } from '../shared/ids.js';
import { botKeySchema, type BotKey } from '../shared/identity.js';
import {
  botChangeSchema, botsWorkspaceSchema, workspaceBlankSchema, type WorkspaceBlank,
  type CatalogInfo, type BotStatus, type BotChange, type BotHome, type BotsWorkspace, type DshBotMethods,
} from '../shared/remote-contract.js';
import {
  type BotCreateInput, type BotPatch, type BotRecord, type BotRemoveOptions,
  botPatchSchema, botRemoveOptionsSchema, botSchema, normalizeBotPatch,
} from '../shared/schema.js';
import { DshBotError, parseInput } from './errors.js';
import { HomeCleanupRecovery, HomeRemovalReview, isManagedWorkspacePath, isManagedWorkspacePathSync, resolveUserCwd } from './home.js';
import { workspaceDirectory, capturePrivateWorkspace, cleanupDeletedPrivateWorkspace, finalizePrivateHomeRemoval } from './registry/private-workspace.js';
import { BotMemoryService } from './memory/service.js';
import type { ActivityListResult, ActivitySession } from '../shared/activity.js';
import { activitySessionIdSchema } from '../shared/activity.js';
import type { ActivityStore } from './store.js';
import { RegistryMutations } from './registry/mutations.js';
import { messageOf } from './registry/identity.js';
import { need, redactedErrorMetadata } from './common/operations.js';
import type { BotChanged } from './registry/types.js';
export type { BotChanged } from './registry/types.js';
export { Config } from './registry-config.js';
export { composeBotPreset } from './composer.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshBots: DshBotRegistry;
  }
  interface Events {
    'dsh-bot/changed'(change: BotChanged): void;
    'dsh-bot/supergroup-changed'(): void;
    'dsh-bot/engines-changed'(): void;
  }
}

export class DshBotRegistry extends RegistryMutations implements DshBotMethods {
  async memoryConsolidation() {
    return this.manageMemory(m => {
      if (!this.consolidationService) {
        const service = new MemoryConsolidation(m.kernel, this.config.memoryConsolidation,
          key => !!this.onboardingSnapshot(key.botId, key.botCreatedAt), nativeConsolidation(this.ctx, this));
        this.consolidationService = service;
        this.ctx.effect(() => () => service.close(), 'dsh-bot: memory consolidation owner');
      }
      return this.consolidationService;
    });
  }
  onboarding?: Onboarding;
  sessionRecovery?: Promise<void>;
  supergroup?: Supergroup;
  private readonly personaListeners = new Set<() => void>();
  /** Role descriptions proposed in chat that were not written. Process-local: a Host restart
   * forgets this hint, never a saved Bot. Saving the proposed text, or dismissing it, clears it. */
  private readonly unsavedRoles = new Map<string, { createdAt: number; prefix: string; at: number }>();

  /**
   * bot_manage reports a chat update of persona.prefix that ended before it was written.
   * @returns whether the text is now pending: false when it is already the saved role,
   * so a request that kept the role (or one the panel saved meanwhile) leaves the pending draft alone.
   */
  noteUnsavedRole(bot: { id: string; createdAt: number }, prefix: string): boolean {
    const saved = this.stores.bots.list().find(row => row.id === bot.id);
    if (saved?.createdAt !== bot.createdAt || saved.persona.prefix === prefix) return false;
    const previous = this.unsavedRoles.get(bot.id);
    // The same proposal again keeps its version, so an open Dismiss still matches it.
    if (previous?.prefix === prefix) return true;
    // Strictly increasing per Bot, so dismissing an older notice never removes a newer draft.
    const at = Math.max(Date.now(), (previous?.at ?? 0) + 1);
    this.unsavedRoles.set(bot.id, { createdAt: bot.createdAt, prefix, at });
    this.invalidate();
    return true;
  }

  @Remote
  async dismissUnsavedRole(id: string, at: number): Promise<boolean> {
    return this.enqueue(() => {
      const key = parseInput(botIdSchema, id);
      if (this.unsavedRoles.get(key)?.at !== at) return false;
      this.unsavedRoles.delete(key);
      this.invalidate();
      return true;
    });
  }

  private withUnsavedRoles(rows: BotStatus[]): BotStatus[] {
    if (!this.unsavedRoles.size) return rows;
    const generations = new Map(this.stores.bots.list().map(bot => [bot.id, bot.createdAt]));
    for (const [id, draft] of this.unsavedRoles) {
      if (generations.get(id) !== draft.createdAt) this.unsavedRoles.delete(id);
    }
    return rows.map(row => {
      const draft = this.unsavedRoles.get(row.id);
      return draft ? { ...row, unsavedRole: { prefix: draft.prefix, at: draft.at } } : row;
    });
  }
  /** Synchronous generation snapshot for preset plugins. It deliberately bypasses
   * the Remote queue: register() activates rows while that queue is held. */
  directorySnapshot() {
    if (!this.initialized || this.stopping) return [];
    return this.stores.bots.list().map(({ id, name, description, builtinRole }) => ({ id, name, description, ...(builtinRole ? { aliases: [...roleAliases(builtinRole)] } : {}) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }
  presetBot(botId: string): BotRecord {
    const key = parseInput(botIdSchema, botId);
    const bot = this.activating.get(key) ?? this.leases.get(`${this.config.presetIdPrefix}${key}`)?.bot;
    if (!bot) throw new DshBotError('bot/unavailable', `No activating Bot preset for '${key}'`);
    return structuredClone(bot);
  }

  /** Host-only committed snapshot for a live Agent. Never observe an activating
   * candidate or adopt a deleted/recreated Bot with the same display ID. */
  personaSnapshot(botId: string, createdAt: number): BotRecord['persona'] | undefined {
    if (!this.initialized || this.stopping || this.failed) return undefined;
    const bot = this.stores.bots.list().find(row => row.id === botId && row.createdAt === createdAt);
    return bot ? { ...bot.persona } : undefined;
  }

  /** Committed synchronous Bot snapshot bypassing the registry queue.
   * Safe inside ManagedOutlets.dispatch beforeAttempt callbacks while MemoryKernel.tail is held. */
  botSnapshot(botId: string, createdAt?: number): BotRecord | undefined {
    if (!this.initialized || this.stopping || this.failed) return undefined;
    const bot = this.stores.bots.list().find(
      row => row.id === botId && (createdAt === undefined || row.createdAt === createdAt),
    );
    return bot ? structuredClone(bot) : undefined;
  }

  /** Host-only. A synchronous access check for a whole dispatch page must not
   * enumerate and clone the Bot directory again for every receipt owner. */
  dispatchAccessSnapshot(botId?: string) {
    this.assertReady();
    if (this.failed) throw new DshBotError('bot/unavailable', 'Bot registry needs recovery');
    const records = botId === undefined ? this.stores.bots.list() : [this.stores.bots.get(botId)];
    return new Map(records.map(({ id, createdAt, updatedAt, allowedExecutors }) =>
      [id, { createdAt, updatedAt, allowedExecutors }]));
  }

  /** Synchronous final onboarding admission after its durable dispatch receipt. */
  onboardingSnapshot(botId: string, createdAt: number): BotRecord | undefined {
    return this.botSnapshot(botId, createdAt);
  }

  /** Host-only synchronous commit notification; listeners cannot undo a commit. */
  subscribePersonaChanges(listener: () => void): () => void {
    this.personaListeners.add(listener);
    return () => { this.personaListeners.delete(listener); };
  }

  /** Host-only, Bot-bound access to the existing domain; never open a second store.
   * Join the registry queue so unload drains accepted operations before closing it.
   */
  memoryFor(botId: string, readScope?: () => ((versionId: string) => boolean) | undefined): BotMemoryService {
    this.assertReady();
    const key = parseInput(botIdSchema, botId);
    return new BotMemoryService(
      this.stores.memories,
      key,
      (operation) =>
        this.enqueue(() => {
          this.stores.bots.get(key);
          return operation();
        }),
      this.config.memoryListLimit,
      readScope,
    );
  }

  async autoShareStatus() {
    return this.enqueue(() => {
      if (!this.memoryKernel) throw new Error('Memory kernel unavailable');
      return { ...new AutoShareQuota(this.memoryKernel).status(), shadow: this.shadow?.status() };
    });
  }
  shadow?: import('./shadow/planner.js').ShadowPlanner;
  async setAutoShare(input: import('zod').z.input<typeof autoShareToggleSchema>) {
    const f = autoShareToggleSchema.parse(input);
    return this.enqueue(async () => {
      if (!this.memoryKernel) throw new Error('Memory kernel unavailable');
      const quota = new AutoShareQuota(this.memoryKernel), { revision: _revision, ...policy } = quota.policy;
      await quota.configure({ ...policy, enabled: f.enabled }, f.expectedRevision); this.invalidate();
      return { ...quota.status(), shadow: this.shadow?.status() };
    });
  }

  async manageMemory<T>(operation: (memory: MemoryManagement) => T | Promise<T>): Promise<T> {
    return this.enqueue(() => {
      if (!this.memoryKernel) throw new Error('Memory kernel unavailable');
      return operation(new MemoryManagement(this.memoryKernel, this.stores.bots, this.config.journalDays));
    });
  }

  /** Management-only total includes orphaned legacy rows that have no current Bot panel. */
  async memoryQuarantineCount(): Promise<number> {
    return this.enqueue(() => {
      const kernel = this.memoryKernel;
      if (!kernel) throw new Error('Memory kernel is not ready');
      const state = kernel.snapshot;
      return [...kernel.domain.table('migration_items').entries()].filter(([, item]) =>
        item.quarantine && state.versions.get(item.memoryId)?.status === 'proposed').length;
    });
  }

  /** Host-only completion sink. The same queue drains before domain shutdown
   * and serializes accepted messages with Bot deletion and Remote reads. */
  async recordActivity(input: Parameters<ActivityStore['record']>[0]): Promise<void> {
    await this.enqueue(async () => {
      const previous = this.stores.activities.list();
      await this.stores.activities.record(input);
      if (!isDeepStrictEqual(previous, this.stores.activities.list())) this.invalidate();
    });
  }

  async listActivity(): Promise<ActivityListResult> {
    try {
      const data = await this.enqueue(() => this.stores.activities.list());
      const mainSessions = this.mainSessions;
      if (!mainSessions) return data;
      const bots = await this.list();
      const bySession = new Map(data.sessions.map(row => [row.sessionId, row]));
      const read = {};
      const summaries = await Promise.all(bots.map(async bot => {
        let main: Awaited<ReturnType<typeof mainSessions.find>>;
        try { main = await mainSessions.find(bot.id, read); }
        catch { return { botId: bot.id, lastActivityAt: 0, unreadCount: 0, mainSessionState: 'unavailable' as const }; }
        const row = main && bySession.get(main.sessionId);
        const latest = row?.botId === bot.id && (row.botCreatedAt === undefined || row.botCreatedAt === bot.createdAt) ? row : undefined;
        return { botId: bot.id, lastActivityAt: latest?.updatedAt ?? 0, unreadCount: latest?.unread ? 1 : 0,
          ...(latest ? { latest: { ...latest.lastMessage, sessionId: latest.sessionId } } : {}) };
      }));
      // The generation-checked history also supplies identities for historical session rows.
      return { sessions: data.sessions, bots: summaries };
    } catch (error) {
      if (error instanceof DshBotError && (error.code === 'store/unavailable' || error.code === 'bot/unavailable')) {
        return { sessions: [], bots: [] };
      }
      throw error;
    }
  }

  async markActivityRead(sessionId: string): Promise<ActivitySession> {
    const key = parseInput(activitySessionIdSchema, sessionId);
    try {
      return await this.enqueue(async () => {
        const previous = this.stores.activities.list();
        const result = await this.stores.activities.markRead(key);
        if (!isDeepStrictEqual(previous, this.stores.activities.list())) this.invalidate();
        return result;
      });
    } catch (error) {
      if (error instanceof DshBotError && error.code === 'bot/unavailable') {
        throw new DshBotError('store/unavailable', 'Activity store is unavailable', { cause: error });
      }
      throw error;
    }
  }

  protected changed(id: string, action: BotChanged['action']): void {
    for (const listener of this.personaListeners) {
      try { listener(); }
      catch (error) {
        this.ctx.logger.warn('[dsh-bot] persona listener failed', {
          botId: id, action, phase: 'persona-listener', ...redactedErrorMetadata(error),
        });
      }
    }
    this.invalidate();
    // Host-only event. Do not await listeners inside the writer queue: listeners
    // may themselves read the registry. Their failures cannot undo a commit.
    void this.ctx.parallel('dsh-bot/changed', { id, action }).catch((error: unknown) => {
      this.ctx.logger.warn('[dsh-bot] changed listener failed', {
        botId: id, action, phase: 'changed-listener', ...redactedErrorMetadata(error),
      });
    });
  }

  invalidate(): void {
    this.changeRevision++;
    for (const changed of this.changeListeners) changed();
  }

  /** A fresh opening invalidation closes the subscribe/read race; each Client
   * keeps one coalesced pending revision, then refetches its ordinary catalogs.
   * Remote cancellation and Host effect disposal both wake a suspended pull.
   */
  @Remote({ mode: 'stream' })
  async *watch(signal: AbortSignal): AsyncIterable<BotChange> {
    await this.waitUntilReady();
    if (signal.aborted) return;
    let stopped = false;
    let pending = true;
    let wake: (() => void) | undefined;
    const changed = () => {
      pending = true;
      wake?.();
    };
    const release = this.watchOwner.effect(() => {
      this.changeListeners.add(changed);
      return () => {
        this.changeListeners.delete(changed);
        stopped = true;
        wake?.();
      };
    }, 'dsh-bot: change stream');
    const abort = () => {
      release();
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      while (!stopped && !signal.aborted) {
        if (pending) {
          pending = false;
          yield botChangeSchema.parse({ revision: this.changeRevision });
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        wake = undefined;
      }
    } finally {
      signal.removeEventListener('abort', abort);
      release();
    }
  }

  @Remote
  async list(): Promise<BotRecord[]> {
    return this.enqueue(() => this.stores.bots.list());
  }

  @Remote
  async catalogInfo(): Promise<CatalogInfo> {
    // Recovery itself needs the registry queue. Never wait inside enqueue.
    await this.sessionRecovery;
    return this.enqueue(() => ({ presetIdPrefix: this.config.presetIdPrefix }));
  }

  /** Host work admission checks the current preset and template, without migrating private chats. */
  async presetStatus(): Promise<BotStatus[]> {
    return this.enqueue(async () => this.withUnsavedRoles(await this.statusRows()));
  }

  @Remote
  async status(): Promise<BotStatus[]> {
    const rows = await this.presetStatus();
    const mainSessions = this.mainSessions;
    if (!mainSessions) return rows;
    const read = {};
    return Promise.all(
      rows.map(async (row) => {
        let boundMainSessionId: string | undefined;
        try {
          const bot = await this.get(row.id);
          boundMainSessionId = mainSessions.boundSessionId?.(row.id, bot.createdAt);
          const main = await mainSessions.find(row.id, read);
          if ((await this.get(row.id)).createdAt !== bot.createdAt) return { ...row, mainSessionState: 'unavailable' as const };
          const detached = main && main.sessionId === boundMainSessionId &&
            mainSessions.isDetachedMain?.(row.id, bot.createdAt, main.sessionId);
          return { ...row, ...(boundMainSessionId ? { boundMainSessionId } : {}),
            ...(main ? { mainSessionId: main.sessionId, mainSessionState: detached ? 'detached' as const : 'ready' as const }
              : boundMainSessionId ? { mainSessionState: 'unavailable' as const } : {}) };
        } catch {
          // One cold/unavailable main cannot erase the rest of the directory.
          return { ...row, ...(boundMainSessionId ? { boundMainSessionId } : {}), mainSessionState: 'unavailable' as const };
        }
      }),
    );
  }

  @Remote
  async openConversation(botId: string) {
    return this.openMainConversation(botId);
  }

  @Remote
  async workStatus(query: WorkQuery) {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
    return workStatus(this.ctx,this,query);
  }

  @Remote
  async teamUsage(requestId: string, sessionId: string, language: 'zh' | 'en') {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
    return teamUsage(this.ctx, this, language, requestId, sessionId);
  }

  @Remote
  async openConversationExact(bot: BotKey) {
    const key = parseInput(botKeySchema, bot);
    return this.openMainConversation(key.botId, key.botCreatedAt);
  }

  @Remote
  async resolveWorkspaceBlank(input: WorkspaceBlank) {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
    const target = parseInput(workspaceBlankSchema, input);
    await this.waitUntilReady();
    if (!this.mainSessions) throw new DshBotError('bot/unavailable', 'Main sessions are starting');
    return this.mainSessions.resolveWorkspaceBlank(target);
  }

  private async openMainConversation(botId: string, expectedBotCreatedAt?: number) {
    await this.waitUntilReady();
    if (!this.mainSessions) throw new DshBotError('bot/unavailable', 'Main sessions are starting');
    const id = parseInput(botIdSchema, botId);
    const result = expectedBotCreatedAt === undefined
      ? await this.mainSessions.open(id) : await this.mainSessions.open(id, expectedBotCreatedAt);
    const graph = this.ctx.get('dshBotReferenceMemory');
    if (graph) {
      const bot = await this.get(botId);
      try {
        await graph.apply({ botId: bot.id, botCreatedAt: bot.createdAt });
      } catch {
        this.ctx.logger.warn('[dsh-bot] reference graph unavailable; internal memory remains active');
      }
    }
    if (expectedBotCreatedAt !== undefined && (await this.get(botId)).createdAt !== expectedBotCreatedAt)
      throw new DshBotError('bot/conflict', 'Bot identity changed');
    this.invalidate();
    return result;
  }

  @Remote
  async get(id: string): Promise<BotRecord> {
    return this.enqueue(() => this.stores.bots.get(id));
  }

  @Remote
  async ensureHome(botId: string): Promise<BotHome> {
    return this.enqueue(async () => {
      const bot = this.stores.bots.get(botId);
      return this.homes.ensure(bot.id);
    });
  }

  /** Runs only during initialization or in a registry queue slot. Do not call
   * the queued Remote from initialization: readiness and the writer would wait
   * on each other. The native registry independently serializes path creation.
   */
  protected async ensureWorkspace(): Promise<BotsWorkspace> {
    try {
      const registry = this.ctx.get('workspaceRegistry');
      if (!registry) throw new DshBotError('bot/unavailable', 'Workspace registry is unavailable');
      const { path } = await this.homes.ensureRoot();
      // Resolve the authoritative path on every request: a saved id can have
      // been deleted, and an existing user-named workspace must retain its name.
      const workspace = (await registry.resolveByPath(path)) ?? (await registry.create(path, 'Bots'));
      if (this.stores.bots.botsWorkspaceId() !== workspace.id) await this.stores.bots.saveBotsWorkspaceId(workspace.id);
      // Never attach historical activity here. Native deletion deliberately
      // removed its membership; archive state and old private-home cwd survive.
      return botsWorkspaceSchema.parse({ workspaceId: workspace.id, path: workspaceDirectory(registry,workspace) });
    } catch (error) {
      if (error instanceof DshBotError) throw error;
      throw new DshBotError('bot/unavailable', `Cannot ensure the shared Bots workspace: ${messageOf(error)}`, {
        cause: error,
      });
    }
  }

  @Remote
  async ensureBotsWorkspace(): Promise<BotsWorkspace> {
    return this.enqueue(() => this.ensureWorkspace());
  }

  /** Host-only. Validate the managed paths without creating a missing home or
   * trusting a workspace name, a header path, or a caller-supplied directory. */
  async existingBotDirectories(bot: BotRecord) {
    if (bot.defaultCwd || !this.botSnapshot(bot.id, bot.createdAt)) return;
    const home = await this.homes.existingDirectory(bot.id);
    const root = await this.homes.existingRoot();
    if (home && root && home !== root) return { home, root };
  }

  /** Host-internal per-Bot workspace resolver for main sessions.
   * Uses the Bot's configured `defaultCwd` when set (validated and canonicalized, never created/modified);
   * otherwise binds to the Bot's own private home (`$DSH_HOME/dsh-bot/bots/<botId>/home`)
   * The private registration establishes the native cwd and sandbox. On hosts
   * that separate membership from cwd, MainSessions then groups the chat in Bots.
   */
  async ensureBotWorkspace(botId: string, expectedBotCreatedAt?: number): Promise<BotsWorkspace> {
    return this.enqueue(async () => {
      const bot = this.stores.bots.get(botId);
      if (expectedBotCreatedAt !== undefined && bot.createdAt !== expectedBotCreatedAt) {
        throw new DshBotError('bot/conflict', 'Bot identity changed');
      }
      const registry = this.ctx.get('workspaceRegistry');
      if (!registry) throw new DshBotError('bot/unavailable', 'Workspace registry is unavailable');
      if (bot.defaultCwd) {
        const canonical = await resolveUserCwd(bot.defaultCwd, this.cwdOptions());
        try {
          const workspace = (await registry.resolveByPath(canonical)) ?? (await registry.create(canonical));
          return botsWorkspaceSchema.parse({ workspaceId: workspace.id, path: workspaceDirectory(registry,workspace) });
        } catch (error) {
          if (error instanceof DshBotError) throw error;
          throw new DshBotError('bot/unavailable', `Cannot ensure the Bot workspace: ${messageOf(error)}`, { cause: error });
        }
      }
      const { path } = await this.homes.ensure(bot.id);
      try {
        const title = bot.name.trim() || bot.id;
        const workspace = (await registry.resolveByPath(path)) ?? (await registry.create(path, title));
        return botsWorkspaceSchema.parse({ workspaceId: workspace.id, path: workspaceDirectory(registry,workspace) });
      } catch (error) {
        if (error instanceof DshBotError) throw error;
        throw new DshBotError('bot/unavailable', `Cannot ensure the Bot workspace: ${messageOf(error)}`, { cause: error });
      }
    });
  }

  /** Host-internal per-group default workspace allocator (`$DSH_HOME/dsh-bot/groups/<dir>`). */
  async ensureGroupWorkspace(groupId: string, groupName?: string): Promise<BotHome> {
    this.assertReady();
    return this.groupWorkspaces.ensure(groupId, groupName);
  }

  /** Read-only sidebar placement. Never create a missing home or grant the
   * shared Bots directory as a group's execution environment. */
  async existingGroupDirectories(id: string, cwd: string) {
    const root = await this.homes.existingRoot();
    if (!root || cwd === root) return;
    const managed = await this.groupWorkspaces.existingDirectory(id);
    if (managed) return managed === cwd ? { root, home: managed, managed: true } : undefined;
    // A user-selected cwd still needs native proof of the original registration.
    const home = await this.resolveUserCwd(cwd);
    if (home === cwd) return { root, home, managed: false };
  }

  /** Host-internal validator returning the canonical realpath of a user-selected directory. */
  resolveUserCwd(path: string): Promise<string> {
    return resolveUserCwd(path, this.cwdOptions());
  }

  /** Host-internal fail-closed check for managed DSH/Bot directories (including symlinks and errors). */
  isManagedWorkspacePath(path: string): Promise<boolean> {
    return isManagedWorkspacePath(path, this.cwdOptions());
  }

  /** Synchronous fail-closed check for managed DSH/Bot directories (used during writable-root restoration). */
  isManagedWorkspacePathSync(path: string): boolean {
    return isManagedWorkspacePathSync(path, this.cwdOptions());
  }

  /** Backward-compatible alias for fail-closed managed-path check. */
  isManagedBotsDirectory(path: string): Promise<boolean> {
    return this.isManagedWorkspacePath(path);
  }

  /** Host-internal check for whether a directory is a managed per-group default workspace. */
  isManagedGroupDirectory(path: string): Promise<boolean> {
    return this.groupWorkspaces.isManagedGroupDirectory(path);
  }

  /** Read-only check for whether an existing workspace path belongs to this Bot without creating directories. */
  async matchesExistingWorkspace(bot: BotRecord, candidatePath: string): Promise<boolean> {
    if (bot.defaultCwd) {
      const canonicalDefault = await resolveUserCwd(bot.defaultCwd, this.cwdOptions()).catch(() => undefined);
      if (canonicalDefault && canonicalDefault === candidatePath) return true;
    }
    const existingHome = await this.homes.existingDirectory(bot.id).catch(() => undefined);
    if (existingHome && existingHome === candidatePath) return true;
    const existingShared = await this.homes.existingRoot().catch(() => undefined);
    if (existingShared && existingShared === candidatePath) return true;
    return false;
  }

  @Remote
  async create(input: BotCreateInput): Promise<BotRecord> {
    if (input.allowedExecutors !== undefined && this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
    return this.enqueue(() => this.createRecord(input, 'create'), true);
  }

  @Remote
  async installBuiltin(input: InstallBuiltin): Promise<BotRecord> {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
    const { role, id, existing, language } = parseInput(installBuiltinSchema, input);
    return this.enqueue(async () => {
      if (this.stores.bots.list().some(bot => bot.builtinRole === role)) throw new DshBotError('bot/conflict', 'Role already installed');
      const { builtinRole, ...card } = need(builtinTeam(language).find(entry => entry.builtinRole === role));
      if (!existing) return this.createRecord({ ...card, id }, 'create', undefined, builtinRole);
      const previous = this.stores.bots.get(id);
      if (previous.builtinRole || previous.createdAt !== existing.createdAt || previous.updatedAt !== existing.updatedAt)
        throw new DshBotError('bot/conflict', 'Review the current Bot before assigning a role');
      const fields = existing.usePersona ? { persona: card.persona } : {};
      const candidate = botSchema.parse({ ...previous, ...fields, builtinRole });
      const record = await this.transition(id, candidate, () => this.stores.bots.update(id, fields, previous.updatedAt, builtinRole));
      this.changed(id, 'update');
      return record;
    }, true);
  }

  /** Internal helper for installing Bot & Group Town cards with explicit avatar/metadata and optional built-in role. */
  async installTownBot(input: BotCreateInput, builtinRole?: BotRecord['builtinRole']): Promise<BotRecord> {
    return this.enqueue(async () => {
      if (builtinRole && this.stores.bots.list().some(bot => bot.builtinRole === builtinRole)) {
        throw new DshBotError('bot/conflict', 'Role already installed');
      }
      return this.createRecord(input, 'create', undefined, builtinRole);
    }, true);
  }

  @Remote
  async createForChat(input: CreateForChatInput): Promise<BotRecord> {
    const f = createForChatSchema.parse(input);
    const inputDigest = createHash('sha256').update(JSON.stringify(f)).digest('hex');
    return this.enqueue(async () => {
      const existing = this.stores.bots.list().find(bot => bot.onboarding?.operationId === f.operationId);
      if (existing) {
        if (existing.onboarding?.inputDigest !== inputDigest) throw new DshBotError('bot/conflict', 'Creation operation input changed');
        return existing;
      }
      if (this.stores.bots.retiredCreation(f.operationId)) throw new DshBotError('bot/conflict', 'Creation operation belongs to a removed Bot');
      return this.createRecord(f.bot, 'create', { operationId: f.operationId, language: f.language, policyVersion: 1, inputDigest });
    }, true);
  }

  @Remote
  async onboardingStatus(botId: string) {
    await this.waitUntilReady();
    if (!this.onboarding) return { botId: parseInput(botIdSchema, botId), state: 'unavailable' as const, retryable: false };
    return this.onboarding.status(botId);
  }

  @Remote
  async startOnboarding(input: StartOnboardingInput) {
    await this.waitUntilReady();
    if (!this.onboarding) throw new DshBotError('bot/unavailable', 'Onboarding is starting');
    return this.onboarding.dispatch(input);
  }

  @Remote
  async retryOnboarding(input: StartOnboardingInput) {
    await this.waitUntilReady();
    if (!this.onboarding) throw new DshBotError('bot/unavailable', 'Onboarding is starting');
    return this.onboarding.dispatch(input, true);
  }

  async cleanBotFileReferences(ids: string[]) {
    return this.enqueue(async () => {
      const targets = new Set(ids);
      for (const bot of this.stores.bots.list()) await this.files.cleanReferences(bot, targets);
    });
  }

  async botFileLocations(owner: BotKey) {
    return this.enqueue(async () => {
      const bot = this.stores.bots.get(owner.botId);
      if (bot.createdAt !== owner.botCreatedAt) throw new DshBotError('bot/conflict', 'Bot identity changed');
      const [home, files] = await Promise.all([this.homes.existingDirectory(bot.id), this.files.existingDirectory(bot)]);
      return { kind: 'fileLocations' as const, home: home ?? null, files: files ?? null };
    });
  }

  async botFiles(owner: BotKey, operation: import('../shared/bot-files.js').FileOperation) {
    return this.enqueue(async () => {
      const bot = this.stores.bots.get(owner.botId);
      if (bot.createdAt !== owner.botCreatedAt) throw new DshBotError('bot/conflict', 'Bot changed');
      const memory = this.memoryKernel && new MemoryManagement(this.memoryKernel, this.stores.bots, this.config.journalDays);
      const result = await this.files.run(bot, operation, (text, file) => this.updateRecord(bot.id, {
        ...(file === 'AGENTS.md' ? { workInstructions: text || undefined } : { persona: { ...bot.persona, prefix: text } }),
        expectedCreatedAt: bot.createdAt, expectedUpdatedAt: bot.updatedAt,
      }), memory);
      if (operation.op === 'write' && operation.path === 'SOUL.md' && operation.seenProposal !== undefined &&
        this.unsavedRoles.get(bot.id)?.at === operation.seenProposal) {
        this.unsavedRoles.delete(bot.id);
        this.invalidate();
      }
      if (['remember', 'revise', 'promote'].includes(operation.op)) this.invalidate();
      return result;
    }, true);
  }

  private async updateRecord(id: string, patch: BotPatch) {
    const reviewed = parseInput(botPatchSchema, patch);
    const fields = normalizeBotPatch(reviewed);
    if (fields.tools) fields.tools = { ...fields.tools, deny: migrateMemoryDeny(fields.tools.deny) };
    const previous = this.stores.bots.get(id);
    if ((reviewed.expectedCreatedAt !== undefined && reviewed.expectedCreatedAt !== previous.createdAt)
      || (reviewed.expectedUpdatedAt !== undefined && reviewed.expectedUpdatedAt !== previous.updatedAt)) {
      throw new DshBotError('bot/conflict', 'Bot changed; get its current details and review the update again');
    }
    if (fields.defaultCwd !== undefined) fields.defaultCwd = await resolveUserCwd(fields.defaultCwd, this.cwdOptions());
    const candidate = parseInput(botSchema, { ...previous, ...fields });
    const record = await this.transition(id, candidate, () =>
      this.stores.bots.update(id, fields, previous.updatedAt),
    );
    // Saving the proposed text resolves an unsaved chat draft. A different text leaves it for the
    // user: it may have arrived while they edited; the panel dismisses the draft it showed them.
    if (fields.persona && this.unsavedRoles.get(id)?.prefix === fields.persona.prefix) this.unsavedRoles.delete(id);
    this.changed(id, 'update');
    return record;
  }

  @Remote
  async update(id: string, patch: BotPatch): Promise<BotRecord> {
    if (patch.allowedExecutors !== undefined && (this.ctx.invocation?.peer.principal.kind !== 'owner' ||
      patch.expectedCreatedAt === undefined || patch.expectedUpdatedAt === undefined)) throw new Error('A versioned owner update is required');
    const updated = await this.enqueue(async () => {
      const record = await this.updateRecord(id, patch);
      await this.syncBotFiles(record);
      return record;
    }, true);
    if (patch.name !== undefined) {
      try {
        const latest = this.botSnapshot(updated.id, updated.createdAt);
        if (latest) {
          const homePath = await this.homes.existingDirectory(latest.id);
          const ws = homePath ? await this.ctx.get('workspaceRegistry')?.resolveByPath?.(homePath) : undefined;
          const live = this.botSnapshot(updated.id, updated.createdAt);
          if (live && ws && typeof ws.setTitle === 'function') {
            const title = live.name.trim() || live.id;
            if (ws.title !== title) await ws.setTitle(title);
          }
        }
      } catch {
        /* Managed private workspace title sync is best-effort and never blocks Bot updates. */
      }
    }
    try {
      await this.mainSessions?.find(id);
    } catch (error) {
      this.ctx.logger.warn('[dsh-bot] main session refresh after Bot update failed', {
        botId: id, phase: 'update-main-session', ...redactedErrorMetadata(error),
      });
    }
    return updated;
  }

  @Remote
  async duplicate(id: string, newId: string): Promise<BotRecord> {
    return this.enqueue(async () => {
      const original = this.stores.bots.get(id);
      const {
        id: _id,
        createdAt: _createdAt,
        updatedAt: _updatedAt,
        schemaVersion: _schemaVersion,
        builtinRole: _builtinRole,
        onboarding: _onboarding,
        townCardId: _townCardId,
        allowedExecutors: _allowedExecutors,
        ...fields
      } = original;
      const duplicate = await this.createRecord({ ...fields, id: newId }, 'duplicate');
      try {
        await this.ctx
          .get('dshBotConnectors')
          ?.copyDisabled(
            { botId: original.id, botCreatedAt: original.createdAt },
            { botId: duplicate.id, botCreatedAt: duplicate.createdAt },
          );
      } catch (error) {
        this.ctx.logger.warn('[dsh-bot] connector copy after Bot duplicate failed', {
          sourceBotId: original.id, botId: duplicate.id, phase: 'duplicate-copy-connectors', ...redactedErrorMetadata(error),
        });
      }
      return duplicate;
    }, true);
  }

  @Remote('delete')
  async remove(id: string, options?: BotRemoveOptions): Promise<void> {
    const owner = this.ctx.invocation?.peer.principal.kind === 'owner';
    const fields = parseInput(botRemoveOptionsSchema, options ?? {});
    const mains = fields.deleteSession ? this.mainSessions : undefined;
    if (fields.deleteSession && (!owner || !mains))
      throw new DshBotError('bot/session-removal-blocked', 'A ready owner session is required');
    const remove = () => this.enqueue(async () => {
      const key = parseInput(botIdSchema, id);
      if (fields.reviewedHome && !owner) throw new Error('Owner access required');
      const removedBot = this.stores.bots.get(key);
      if ((fields.expectedCreatedAt !== undefined && fields.expectedCreatedAt !== removedBot.createdAt)
        || (fields.expectedUpdatedAt !== undefined && fields.expectedUpdatedAt !== removedBot.updatedAt)) {
        throw new DshBotError('bot/conflict', 'Bot changed; review its current details before deleting');
      }
      // A rejected directory cleanup must leave the Bot and its memories usable.
      const removeHome = fields.deleteHome ? await this.homes.prepareRemoval(key, fields.reviewedHome, {
        createdAt: removedBot.createdAt, updatedAt: removedBot.updatedAt,
      }).catch((cause: unknown) => {
        if (cause instanceof HomeRemovalReview) {
          if (!owner) throw new Error('Owner access required');
          throw new RemoteError('bot/home-removal-review', 'Review the private directory before deleting it.',
            { path: cause.path, token: cause.token });
        }
        throw new DshBotError('bot/home-removal-blocked',
          'Cannot verify the private directory for removal. Keep the directory to delete the Bot.', { cause });
      }) : undefined;
      const mainId = mains?.boundSessionId(key, removedBot.createdAt);
      const privateHomePath = removeHome?.path ?? (mainId ? await this.homes.existingDirectory(key).catch(() => undefined) : undefined);
      const privateWorkspace = await capturePrivateWorkspace(this.ctx.get('workspaceRegistry'), privateHomePath);
      const commit = async () => {
        if (fields.deleteMemories) {
          if (fields.reviewedMemories && !this.stores.memories.removalScope)
            throw new DshBotError('bot/conflict', 'Memory store changed after review');
          await this.stores.memories.removeByBot(key, fields.reviewedMemories);
        }
        if (this.memoryKernel) await retireShard(this.memoryKernel, { botId: key, botCreatedAt: removedBot.createdAt });
        await this.transition(key, undefined, () => this.stores.bots.remove(key, fields));
      };
      const failed = mains ? await mains.removals.run(removedBot, commit) : await commit();
      this.unsavedRoles.delete(key);
      this.changed(key, 'remove');
      try {
        await finalizePrivateHomeRemoval({
          removeHome,
          removeFiles: fields.deleteHome ? () => this.files.remove(removedBot) : undefined,
          wsRegistry: this.ctx.get('workspaceRegistry'),
          privateHomePath,
          privateWorkspace,
        });
        if (!failed && !removeHome && mainId && privateWorkspace)
          await cleanupDeletedPrivateWorkspace(this.ctx.get('workspaceRegistry'), privateHomePath, privateWorkspace);
      } catch (error) {
        throw new RemoteError(
          'bot/home-cleanup-failed',
          'Bot was deleted, but its private home cleanup failed; its remaining private files may need manual cleanup',
          { ...(owner && error instanceof HomeCleanupRecovery && { recoveryPath: error.path }),
            ...(failed && { sessionCleanupFailed: true }) },
          { cause: error },
        );
      }
      if (failed) throw new DshBotError('bot/session-cleanup-failed', 'Bot removed but session cleanup is incomplete');
    }, true);
    // MainSessions.open/find already take the main queue before the registry queue.
    return mains ? mains.serializeRemoval(remove) : remove();
  }
}
