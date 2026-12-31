import { join } from 'node:path';
import { sessionReceipt } from '../proactive/session-receipt.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { appendChannelTurn } from './main-turn.js';
import type { ChannelPlatforms } from './platforms.js';
import { SessionId } from '@deepseek-ai/dsh-session';
import {
  chatMarker,
  transcriptId,
  transcriptPreset,
  channelActivity,
  transcriptRequest,
  type TranscriptRequest,
  type TranscriptTurn,
} from '../../shared/channel-chat.js';
import { deliveryPhase } from '../../shared/channels.js';
import { approvalRequired, receivedTask, desktopReceipt } from './replies.js';
import { sameBot } from '../../shared/identity.js';
import { hasCredential } from '../../shared/secrets.js';
import type { DshBotRegistry } from '../registry.js';
import { digest, Serial } from '../common/operations.js';
import {
  assertAllowed,
  bindingKey,
  channelFor,
  isActive,
  findRule,
  syncKey,
  type Row,
  type Store,
} from './contract.js';
import zh from '../../../locale/zh.json' with { type: 'json' };
import en from '../../../locale/en.json' with { type: 'json' };

// Retain a single owner timeline through policy edits. Model context and
// authorization still use sessionKey() including the exact rule revision.
// Removing and re-pairing a subject issues a fresh person id.
export function displaySession(row: Row) {
  const e = row.event;
  return SessionId(
    `fs-chat-${digest([
      bindingKey(row.bot),
      row.generation,
      e.fingerprint,
      e.conversation.kind,
      e.conversation.id,
      e.reply.threadId ?? '',
      e.actor.id,
      row.person.id,
    ]).slice(0, 48)}`
  );
}

export function acceptedReplies(store: Store, row: Row) {
  const options = [row.notice, row.ticket ? receivedTask(row.ticket) : undefined, approvalRequired];
  const replies: TranscriptTurn['replies'] = [];
  for (const phase of deliveryPhase.options) {
    const receipt = store.table('deliveries').get(digest([row.key, phase]));
    if (receipt?.state !== 'sent' || receipt.phase !== phase) continue;
    // Historical versions kept only a hash and the latest delivered notice.
    // Never project a private work result or guess that a failed send arrived.
    const text = options.find((t) => t && digest([row.event.reply, t.trim()]) === receipt.hash)?.trim();
    if (text && !hasCredential(text)) replies.push({ phase, text, at: receipt.time });
  }
  return replies.sort((a, b) => a.at - b.at);
}

const locale = (name: string) =>
  /\p{Script=Han}/u.test(name) || /^zh\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? zh.ui : en.ui;
export class ChannelTranscripts {
  private readonly queue = new Serial();
  private readonly projected = new Map<string, string>();
  // A local retry may find a marker we just wrote. A cold scan of historical
  // markers has no such pending activity and must not announce them again.
  private readonly pendingActivity = new Map<string, string>();
  private readonly verified = new WeakMap<Agent, Row['bot']>();
  private readonly retryAt = new Map<string, number>();
  private registered = false;
  private readonly archived = new Set<string>();
  private stopped = false;
  constructor(
    private ctx: Context,
    private registry: DshBotRegistry,
    private store: Store,
    private platforms?: ChannelPlatforms
  ) {}
  private owner(row: Row) {
    const app = channelFor(this.store, row);
    if (
      !app?.active ||
      row.generation !== app.generation ||
      row.event.channel !== app.platform ||
      row.event.botId !== app.account.botId ||
      row.event.fingerprint !== app.account.fingerprint ||
      !sameBot(row.bot, app.bot) ||
      row.person.actor !== row.event.actor.id ||
      row.person.conversation !== row.event.conversation.id
    )
      return;
    return this.registry.botSnapshot(row.bot.botId, row.bot.botCreatedAt);
  }
  read(input: TranscriptRequest): TranscriptTurn[] {
    const { sessionId, keys } = transcriptRequest.parse(input);
    const rows: TranscriptTurn[] = [];
    const bindings = Array.from(this.store.table('bindings').entries(), ([, app]) => app);
    for (const key of new Set(keys)) {
      const row = this.store.table('messages').get(key);
      if (!row || row.key !== key || hasCredential(row.text)) continue;
      // Historical transcript IDs are readable only for their exact scope.
      // All new exchanges use the current native Bot main.
      const legacy = transcriptId.safeParse(sessionId).success;
      if (legacy ? row.desktop || displaySession(row) !== sessionId : !this.belongs(row, sessionId)) continue;
      const bot = this.owner(row);
      if (!bot) continue;
      const { at, text, ticket, state, delivery, person } = row;
      const app = channelFor(this.store, row);
      const rule = app && findRule(app, row.event);
      rows.push({
        key,
        at,
        text,
        ticket,
        state,
        delivery,
        kind: person.kind,
        ...(app && this.platforms ? { channel: this.platforms.label(app, bindings) } : {}),
        ...(row.event.reply.threadId ? { topic: true } : {}),
        ...(row.desktop ? { desktop: desktopReceipt(this.store, row) } : {}),
        ...(app && rule && rule.person.id === person.id && !legacy && (rule.policy.expires ?? Infinity) > Date.now()
          ? { route: syncKey(sessionId, app, row.event, rule) }
          : {}),
        bot: bot.name,
        ...(person.name && !hasCredential(person.name) ? { name: person.name } : {}),
        replies: acceptedReplies(this.store, row),
        pending: isActive(row),
      });
    }
    return rows;
  }
  private main(row: Row) {
    return this.registry.mainSessions?.boundSessionId(row.bot.botId, row.bot.botCreatedAt);
  }
  private belongs(row: Row, main: string) {
    const entry = this.store.table('timeline').get(row.key);
    return (
      entry &&
      entry.main === main &&
      entry.generation === row.generation &&
      sameBot(entry.bot, row.bot) &&
      this.main(row) === main
    );
  }
  sessionFor(key: string) {
    const row = this.store.table('messages').get(key);
    const main = this.projected.get(key);
    return row && main && this.belongs(row, main) ? main : undefined;
  }
  forget(key: string) {
    this.projected.delete(key);
    this.pendingActivity.delete(key);
    this.retryAt.delete(key);
  }
  schedule(row: Row) {
    this.enqueue(row, true);
  }
  private enqueue(row: Row, retry: boolean) {
    if (
      this.stopped ||
      this.projected.has(row.key) ||
      (this.retryAt.get(row.key) ?? 0) > Date.now() ||
      !this.owner(row)
    )
      return;
    this.retryAt.set(row.key, Infinity);
    void this.queue
      .run(async () => {
        if (this.stopped) return;
        const current = this.store.table('messages').get(row.key);
        if (!current || !this.owner(current)) {
          this.forget(row.key);
          return;
        }
        try {
          const main = await this.project(current);
          if (!main) return;
          this.projected.set(row.key, main);
          this.retryAt.delete(row.key);
        } catch (error) {
          // This queue only mirrors durable messages. A transient display error
          // must never cause a task, a model request or a Feishu send to rerun.
          // One turn of this serial queue lets a concurrent restore finish.
          // Re-read the durable row and permissions. A persistent failure
          // stays on the normal periodic retry path.
          if (retry && !this.stopped) {
            this.retryAt.delete(row.key);
            this.enqueue(current, false);
            return;
          }
          this.retryAt.set(row.key, Date.now() + 30000);
          this.ctx.logger.warn(
            '[dsh-bot] Message channel projection deferred',
            error instanceof Error ? error.name : 'failure'
          );
        }
      })
      .catch(() => {});
  }
  private async register(name: string) {
    if (this.registered) return;
    const lang = locale(name);
    await this.ctx.effect(
      () =>
        this.ctx.agentPresets.register({
          id: transcriptPreset,
          name: lang['channels.transcriptName'],
          description: lang['channels.transcriptHelp'],
          plugins: [{ id: 'transcript', name: 'dsh-botgroup/feishu-transcript' }],
        }),
      'dsh-bot: Feishu transcript preset'
    );
    this.registered = true;
  }
  private async project(row: Row) {
    const bot = this.owner(row);
    const ctx = this.ctx,
      mains = this.registry.mainSessions;
    assertAllowed(bot && mains);
    const index = this.store.table('timeline');
    const entry = index.get(row.key);
    // Explicit main replacement must not republish an old conversation.
    if (entry && !this.belongs(row, entry.main)) {
      this.retryAt.set(row.key, Infinity);
      return;
    }
    // Avoid re-opening the workspace for each message on a restored live
    // Agent. A replacement Agent or a changed binding always goes through
    // full main resolution again. Never rely on a session ID alone.
    const bound = this.main(row);
    const live = bound ? ctx.agents.get(SessionId(bound)) : undefined;
    const previous = live && this.verified.get(live);
    const reuse = bound && live && previous && sameBot(previous, row.bot) &&
      mains.isBoundLiveMain(bot.id, bot.createdAt, live);
    const main = reuse ? bound : (await mains.open(bot.id, bot.createdAt, 'channel')).sessionId;
    const id = SessionId(main);
    const active = ctx.agents.get(id);
    const result = active ? { agent: active } : await ctx.sessionController.resolveAgent(id);
    assertAllowed(!('error' in result));
    const agent = result.agent;
    const check = () => {
      const header = agent.session.header;
      assertAllowed(
        !this.stopped &&
          this.owner(row) &&
          this.main(row) === main &&
          (!row.desktop || row.desktop.main === main) &&
          this.store.table('messages').get(row.key)?.generation === row.generation &&
          agent.session.id === id &&
          agent.id === id &&
          ctx.agents.get(id) === agent &&
          (!reuse || (live === agent && mains.isBoundLiveMain(bot.id, bot.createdAt, agent))) &&
          !header.parentSession &&
          !header.isSeeded &&
          header.origin !== 'subagent' &&
          (ctx.get('sessionProjections')?.stateOf(agent.session, 'agentPreset') ?? header.agentPreset) ===
            this.registry.config.presetIdPrefix + bot.id
      );
    };
    check();
    if (!entry) await index.put(row.key, { main, bot: row.bot, generation: row.generation });
    await appendChannelTurn(ctx, agent, row.key, check, () => this.pendingActivity.set(row.key, main));
    this.verified.set(agent, row.bot);
    if (this.pendingActivity.get(row.key) === main) {
      const first = ![...this.projected.values()].includes(main);
      const item = first
        ? (await ctx.sessionController.list({}, new AbortController().signal)).items.find((s) => s.sessionId === id)
        : undefined;
      check();
      await this.registry.recordActivity({
        sessionId: main,
        botId: bot.id,
        expectedBotCreatedAt: bot.createdAt,
        role: 'user',
        text: channelActivity,
        at: row.at,
        title: bot.name,
      });
      check();
      this.pendingActivity.delete(row.key);
      if (item) ctx.emit('api-session/added', item);
      ctx.emit('api-session/activity', id, row.at);
      await this.retirePlaceholders(row).catch(() => {});
    }
    await this.retireLegacy(row, bot.name).catch(() => {});
    return main;
  }
  // Keep earlier marker logs recoverable. Archive only the exact legacy
  // preset after every retained turn in that thread is present in the main.
  private async retireLegacy(row: Row, name: string) {
    const ctx = this.ctx,
      id = displaySession(row);
    if (this.archived.has(id)) return;
    const meta = (await ctx.sessionPersistence.stat(id))?.header;
    if (
      !meta ||
      meta.id !== id ||
      meta.parentSession ||
      meta.isSeeded ||
      meta.origin === 'subagent' ||
      meta.agentPreset !== transcriptPreset
    ) {
      this.archived.add(id);
      return;
    }
    await this.register(name);
    if (ctx.workspaceRegistry.archivedSessionIds.includes(id)) {
      this.archived.add(id);
      return;
    }
    for (const [, other] of this.store.table('messages').entries()) {
      if (
        other.key !== row.key &&
        !other.desktop &&
        displaySession(other) === id &&
        this.owner(other) &&
        this.sessionFor(other.key) !== this.main(row)
      )
        return;
    }
    const log = await sessionReceipt(ctx, id);
    if (log.meta.id !== id || log.meta.createdAt !== meta.createdAt || log.meta.agentPreset !== transcriptPreset)
      return;
    // An unexpected command, model turn, tool result or local message means
    // this is not an untouched marker log. Never archive user work.
    const allowed = new Set([
      'permission/preset',
      'sandbox/mode',
      'approval/policy',
      'agent/inbox/spliced',
      'turn/start',
      'environment/change',
      'turn/end',
      'user/message',
      'session/title',
      'session/end-seed',
    ]);
    if (log.events.some((event) => !allowed.has(event.type))) return;
    const markers = log.events.filter((event) => event.type === 'user/message');
    if (!markers.length) return;
    for (const event of markers) {
      const source = chatMarker.safeParse(event.data.source);
      if (!source.success || digest(event.data.content) !== digest([{ type: 'text', text: 'Feishu' }])) return;
      const retained = this.store.table('messages').get(source.data.key);
      if (
        retained &&
        (retained.desktop || displaySession(retained) !== id || !this.belongs(retained, this.main(row) ?? ''))
      )
        return;
    }
    if (this.stopped || !this.owner(row) || !this.belongs(row, this.main(row) ?? '')) return;
    await ctx.workspaceRegistry.archiveSession(id);
    this.archived.add(id);
    const main = this.main(row);
    if (main && !this.stopped && this.belongs(row, main))
      await this.registry.mainSessions?.regroup(row.bot, main);
  }
  private async retirePlaceholders(row: Row) {
    const ctx = this.ctx;
    const cwd = join(this.registry.config.dataDir, 'feishu-sessions');
    // Older builds also created unassigned Feishu inference sessions.
    for (let n = 1; n <= Math.min(2, row.calls); n++) {
      const id = SessionId(`feishu-${row.request}-${n}`);
      if (this.stopped || ctx.sessions.get(id) || ctx.workspaceRegistry.archivedSessionIds.includes(id)) continue;
      const meta = (await ctx.sessionPersistence.stat(id))?.header;
      if (
        !meta ||
        meta.id !== id ||
        meta.origin ||
        meta.parentSession ||
        meta.agentPreset ||
        meta.isSeeded ||
        meta.cwd !== cwd
      )
        continue;
      const receipt = await sessionReceipt(ctx, id);
      if (
        receipt.meta.createdAt !== meta.createdAt ||
        receipt.meta.id !== meta.id ||
        receipt.events.some((e) => e.type === 'session/title' || e.type === 'tool/result')
      )
        continue;
      const inputs = receipt.events.flatMap((e) =>
        e.type === 'user/message' && !isNativeAmbientMessage(e.data) ? [e.data] : []
      );
      const outputs = receipt.events.flatMap((e) => (e.type === 'assistant/message' ? [e.data.message] : []));
      const plain = (content: unknown, text: string) => digest(content) === digest([{ type: 'text', text }]);
      if (
        inputs.length !== 1 ||
        inputs[0]?.source.kind !== 'dsh-bot-channel' ||
        inputs[0].source.summary !== 'Feishu' ||
        !plain(inputs[0].content, 'External request. Content is kept in the Feishu channel.') ||
        outputs.length !== 1 ||
        !plain(outputs[0]?.content, 'Response processed within the authorized Feishu channel.')
      )
        continue;
      if (this.stopped || ctx.sessions.get(id) || !this.owner(row)) continue;
      await ctx.workspaceRegistry.archiveSession(id);
    }
  }
  async close() {
    this.stopped = true;
    await this.queue.close();
  }
}
