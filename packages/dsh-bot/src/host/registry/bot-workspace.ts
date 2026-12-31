import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace';
import { z } from 'zod';
import { transcriptId, transcriptPreset } from '../../shared/channel-chat.js';
import type { BotRecord } from '../../shared/schema.js';
import type { DshBotRegistry } from '../registry.js';
import { idleSession, mirroredKeys, preparePrivateSession, type PrivateSession } from './private-environment.js';
import { environmentRegistry, privateSource, transferSessions, uniqueDirectory, type Registry } from './workspace-transfer.js';
import { workspaceDirectory } from './private-workspace.js';

const move = z.strictObject({
  botId: z.string(), botCreatedAt: z.number(), main: z.string(), source: z.string(),
  environment: z.string(), target: z.string(), members: z.array(z.string()).min(1), moving: z.string(),
});
type Move = z.infer<typeof move>;

// DSH makes each attach/detach durable separately. An interrupted move must
// never be mistaken for a user who deliberately detached a conversation.
export const placementDomain = defineDomain({
  name: 'dsh_bot_workspace_placement', version: 1, tables: { moves: domainTable(move) },
});

interface Binding { botId: string; botCreatedAt: number; sessionId: string }

/** A workspace is sidebar membership, never a Bot's execution authority.
 * Keep legacy hosts and user-selected projects on their native path. */
export class BotWorkspacePlacement {
  private store?: Domain<typeof placementDomain>;
  // Only retain proof from a transfer this instance actually completed. A
  // session found unlisted on startup is not evidence of a missing transfer.
  private readonly grouped = new Map<string, { target: WorkspaceId; entry: PrivateSession }>();
  constructor(
    private readonly ctx: Context,
    private readonly bots: DshBotRegistry,
    private readonly bindings: () => Binding[],
    private readonly eligible: (id: string, bot: BotRecord) => Promise<boolean>,
  ) {}

  async start() {
    const registry = environmentRegistry(this.ctx);
    if (!registry) return;
    this.store = await this.ctx.storageDomain.open(placementDomain);
    // Attach prepends. Preserve the relative order of existing workspaces.
    const order = new Map(registry.list().flatMap((row, i) => row.sessionIds.map(id => [String(id), i] as const)));
    for (const entry of this.bindings().sort((a, b) => (order.get(b.sessionId) ?? -1) - (order.get(a.sessionId) ?? -1))) {
      const bot = this.bots.botSnapshot(entry.botId, entry.botCreatedAt);
      if (bot) await this.place(bot, entry.sessionId);
    }
  }

  async close() {
    this.grouped.clear();
    await this.store?.close();
  }

  private current(bot: BotRecord, main: string) {
    const latest = this.bots.botSnapshot(bot.id, bot.createdAt);
    const owners = this.bindings().filter(row => row.sessionId === main);
    return !!latest && !latest.defaultCwd && latest.name === bot.name && owners.length === 1 &&
      owners[0]?.botId === bot.id && owners[0].botCreatedAt === bot.createdAt;
  }

  /** One explicit reopen can repair a lost membership after we unregistered
   * the temporary workspace. Never re-create it or infer an owner from cwd. */
  async rejoin(bot: BotRecord, main: string) {
    const proof = this.grouped.get(main);
    if (!proof) return;
    this.grouped.delete(main);
    const registry = environmentRegistry(this.ctx);
    const target = registry?.get(proof.target);
    const { entry } = proof;
    if (!registry || !target || !this.current(bot, main) || bot.createdAt !== entry.botCreatedAt ||
      entry.preset !== this.bots.config.presetIdPrefix + bot.id) return;
    const paths = await this.bots.existingBotDirectories(bot);
    if (!paths || paths.home !== entry.home || !(await this.eligible(main, bot))) return;
    // Recheck the original log without booting the Agent or appending an event.
    if (!(await preparePrivateSession(this.ctx, entry, () => false, true))) return;
    if (this.current(bot, main) && registry.get(target.id) === target && uniqueDirectory(registry, target, paths.root) &&
      !registry.archivedSessionIds.includes(entry.id) && !registry.resolveBySession(entry.id) &&
      !registry.list().some(row => workspaceDirectory(registry, row) === paths.home || row.sessionIds.includes(entry.id)))
      await target.attachSession(entry.id);
  }

  private async candidates(registry: Registry, bot: BotRecord, main: string, members: string[], home: string, environmentId: string) {
    if (!members.includes(main) || new Set(members).size !== members.length) return;
    const sessions: PrivateSession[] = [];
    const owned = this.bindings();
    const prefix = this.bots.config.presetIdPrefix;
    let keys: ReadonlySet<string> | undefined;
    for (const id of members) {
      const archived = registry.archivedSessionIds.includes(SessionId(id));
      if (archived && (id === main || !transcriptId.safeParse(id).success)) return;
      if (id !== main && (owned.some(row => row.sessionId === id) || registry.pinnedSessionIds.includes(SessionId(id)))) return;
      if (archived) keys ??= await mirroredKeys(this.ctx, SessionId(main));
      const blank = id !== main && !archived;
      const preset = archived ? transcriptPreset : blank ? this.ctx.agentPresets.defaultId : prefix + bot.id;
      if (!preset || (blank && preset.startsWith(prefix))) return;
      sessions.push({ id: SessionId(id), botCreatedAt: bot.createdAt, environmentId, home, preset, blank,
        archivedKeys: archived ? keys : undefined });
    }
    return sessions;
  }

  async place(bot: BotRecord, main: string) {
    if (!this.store || bot.defaultCwd) return;
    try {
      const registry = environmentRegistry(this.ctx);
      if (!registry) return;
      const moves = this.store.table('moves');
      const pending = moves.get(main);
      const source = pending ? registry.get(pending.source as WorkspaceId) : registry.resolveBySession(SessionId(main));
      if (!source) {
        if (pending?.members.every(id => registry.resolveBySession(SessionId(id))?.id === pending.target))
          await moves.delete(main);
        return;
      }
      if (source.title !== (bot.name.trim() || bot.id)) return;
      const paths = await this.bots.existingBotDirectories(bot);
      if (!paths || !privateSource(registry, source, paths.home, bot.name.trim() || bot.id)) return;
      if (!this.current(bot, main) || !(await this.eligible(main, bot))) return;
      const environment = source.defaultEnvironmentId;
      const members = pending?.members ?? [...source.sessionIds];
      const sessions = await this.candidates(registry, bot, main, members, paths.home, environment);
      if (!sessions) return;
      const validSource = () => this.current(bot, main) && registry.get(source.id) === source &&
        privateSource(registry, source, paths.home, bot.name.trim() || bot.id) && source.defaultEnvironmentId === environment &&
        uniqueDirectory(registry, source, paths.home) &&
        source.sessionIds.every(id => members.includes(id)) &&
        sessions.every(({ id, archivedKeys }) => registry.archivedSessionIds.includes(id) === !!archivedKeys &&
          (id === main || !registry.pinnedSessionIds.includes(id)) && idleSession(this.ctx, id));
      if (!validSource() || (pending && (pending.main !== main || pending.source !== source.id ||
        pending.botId !== bot.id || pending.botCreatedAt !== bot.createdAt || pending.environment !== environment ||
        !members.includes(pending.moving)))) return;

      // A second, ordinary conversation with content is user-managed. Leave
      // the whole workspace alone, including any unpublished environment.
      const belongs = (id: SessionId) => validSource() && registry.resolveBySession(id)?.id === source.id;
      if (sessions.length > 1) {
        for (const entry of sessions) {
          if (!(await preparePrivateSession(this.ctx, entry, () => belongs(entry.id), true))) return;
        }
      }
      const targetId = pending?.target ?? (await this.bots.ensureBotsWorkspace()).workspaceId;
      const target = registry.get(targetId as WorkspaceId);
      if (!target || target.id === source.id) return;
      const transferred = await transferSessions(this.ctx, {
        registry, source, target, root: paths.root, sessions, interrupted: pending?.moving, validSource,
        async record(moving) {
          const ticket: Move = { botId: bot.id, botCreatedAt: bot.createdAt, main, source: source.id,
            target: target.id, environment, members, moving };
          await moves.put(main, ticket);
        },
      });
      if (transferred) {
        await moves.delete(main);
        const entry = sessions.find(row => row.id === main);
        if (entry) this.grouped.set(main, { target: target.id, entry });
      }
    } catch {
      this.ctx.logger.warn('[dsh-bot] sidebar grouping deferred; original sessions retained');
    }
  }
}
