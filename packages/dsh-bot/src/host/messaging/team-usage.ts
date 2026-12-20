import type { Context } from '@deepseek-ai/cordis';
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import { foldSurface } from '../common/session-store.js';
import type { MessageRecord } from '../../shared/messaging.js';
import type { DshBotRegistry } from '../registry.js';
import { observedModelUsage } from '../proactive/model-budget.js';
import { committedMainSessionId } from '../registry/snapshot.js';
import { sameBot } from '../../shared/identity.js';
import { peerResultFromRows } from './peer-result.js';
import { outlets } from '../data-flow/tool-guard.js';
import { groupRelayWork } from './scoped-projection.js';
import { roleAliases } from '../../shared/builtin-team.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };

/** Local wall-clock time for a usage report; the task ID line stays exact for follow-up queries. */
export function usageTime(at: number, language: 'zh' | 'en') {
  return new Date(at).toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US', { hour12: false });
}

export const usageNumber = (value: number) => value.toLocaleString('en-US');

/** Chat replies render Markdown: keep every report line on its own row with hard breaks. */
export const usageMarkdown = (text: string) => text.split('\n').join('  \n');

function count(events: readonly SessionEvent[]) {
  let tokens = 0, measured = 0, unknown = 0;
  for (const event of events) {
    if (event.type !== 'assistant/attempt' && event.type !== 'assistant/message') continue;
    const chunk = event.data.stream?.findLast(record => record.type === 'chunk' && record.chunk.type === 'usage');
    const usage = observedModelUsage(event.type === 'assistant/message' ? event.data.usage :
      chunk?.type === 'chunk' && chunk.chunk.type === 'usage' ? chunk.chunk.usage : undefined);
    if (!usage) { unknown++; continue; }
    tokens += usage.inputTokens + usage.outputTokens;
    measured++;
  }
  return { tokens, measured, unknown };
}

export async function childUsage(ctx: Context, id: string | undefined, parent: string) {
  if (!id || id === parent) return;
  try {
    const storage = ctx.get('sessionPersistence');
    if (!storage) return;
    const reader = await storage.open(SessionId(id), 'read');
    try {
      if (reader.header.parentSession !== parent) return;
      const { events } = await reader.read(Number(reader.inheritedEventCount));
      return count(events);
    } finally { await reader.close(); }
  } catch { return; }
}

/** Only the local owner's private, settled Chief/Sidekick exchanges qualify.
 * Native projections and current disclosure grants are rechecked on every read. */
export async function teamUsage(ctx: Context, registry: DshBotRegistry, language: 'zh' | 'en', requestId?: string, sessionId?: string) {
  const strings = (language === 'zh' ? zh : en).ui;
  const messaging = ctx.get('dshBotMessaging');
  if (!messaging || !registry.config.messagingEnabled) return strings['teamUsage.unavailable'];
  const { store } = messaging;
  const rows = store.rows();
  function eligible(row: MessageRecord) {
    const { envelope: e, execution } = row;
    return execution?.phase === 'request' && !groupRelayWork(execution.workId) && execution.workId.startsWith('peer:') &&
      e.mode === 'ask' && sameBot(e.from, e.origin.bot) && e.origin.sessionId === e.fromSessionId &&
      (!sessionId || sessionId === e.fromSessionId) &&
      (!!row.nativeInput?.source.peerEngine || registry.botSnapshot(e.from.botId, e.from.botCreatedAt)?.builtinRole === 'chief' &&
      registry.botSnapshot(e.to.botId, e.to.botCreatedAt)?.builtinRole === 'sidekick');
  }
  const candidates = rows.filter(row => eligible(row) && (!requestId || row.envelope.id === requestId));
  const available: MessageRecord[] = [];
  async function readMain(id: string, botId: string) {
    const live = ctx.get('agents')?.get(SessionId(id));
    let events: readonly SessionEvent[];
    if (live) events = live.session.snapshotEvents();
    else {
      const storage = ctx.get('sessionPersistence');
      if (!storage) return;
      const reader = await storage.open(SessionId(id), 'read');
      try {
        if (reader.header.parentSession || reader.header.isSeeded ||
          reader.header.agentPreset !== registry.config.presetIdPrefix + botId) return;
        events = (await reader.read()).events;
      } finally { await reader.close(); }
    }
    const visible = new Set(live ? live.session.surface.nodes : (await foldSurface(events, ctx.get('sessions')?.messageProjections)).nodes);
    return {events, visible};
  }
  const snapshots = new Map<string, NonNullable<Awaited<ReturnType<typeof readMain>>>>();
  async function verify(row: MessageRecord) {
    const e = row.envelope;
    if (!eligible(row) || await committedMainSessionId(registry, e.from) !== e.fromSessionId ||
      await committedMainSessionId(registry, e.to) !== e.toSessionId) return;
    let snapshot = snapshots.get(e.fromSessionId);
    if (!snapshot) {
      snapshot = await readMain(e.fromSessionId, e.from.botId).catch(() => undefined);
      if (!snapshot) return;
      snapshots.set(e.fromSessionId, snapshot);
    }
    const {events, visible} = snapshot;
    if (!events.some(ev => visible.has(ev.seq) && ev.type === 'user/message' && ev.data.source.kind === 'user' && ev.data.id === e.origin.userMessageId)) return;
    const result = peerResultFromRows(store.peerRows(e.from, e.to, e.id), e.from, e.to, e.fromSessionId, e.toSessionId,
      events.filter(ev => visible.has(ev.seq)), outlets(registry), e.id, true, registry.supergroup?.peerReplyStatus.bind(registry.supergroup));
    if (result.status === 'completed') return events;
  }
  for (const row of candidates) if (await verify(row)) available.push(row);
  const [ask] = available;
  if (!ask) return candidates.length || requestId ? strings['teamUsage.unavailable'] : strings['teamUsage.empty'];
  if (available.length > 1) return [strings['teamUsage.choose'], ...available.map(({ envelope: e }) =>
    usageTime(e.ts, language) + '  ' + e.id)].join('\n');
  const e = ask.envelope;
  const reply = rows.find(row => row.envelope.replyTo === e.id && row.execution?.phase === 'reply' &&
    row.execution.operationId === ask.execution?.operationId);
  const external = reply?.nativeInput?.source.peerEngine;
  const usage = reply?.nativeInput?.source.peerUsage;
  const [draft, answer] = await Promise.all([external ? undefined : childUsage(ctx, ask.execution?.childSessionId, e.fromSessionId),
    external ? (usage ? {tokens:usage.totalTokens,measured:1,unknown:0} : undefined) :
    childUsage(ctx, reply?.execution?.childSessionId, e.fromSessionId)]);
  snapshots.clear();
  const events = await verify(ask);
  if (!events) return strings['teamUsage.unavailable'];
  const input = events.findIndex(ev => ev.type === 'user/message' && ev.data.id === e.origin.userMessageId);
  const start = events.slice(0, input).findLast(ev => ev.type === 'turn/start');
  const turn = start?.data.turn;
  const end = events.find(ev => ev.type === 'turn/end' && ev.data.turn === turn);
  const inTurn = events.filter(ev => start && ev.seq > start.seq && (!end || ev.seq < end.seq));
  // Concurrent human inputs or more than one dispatch share the parent turn.
  // Assigning the whole parent turn to either operation would double-count.
  const personal = inTurn.filter(ev => ev.type === 'user/message' && ev.data.source.kind === 'user');
  const unique = rows.filter(row => row.execution?.phase === 'request' && row.envelope.origin.sessionId === e.origin.sessionId &&
    row.envelope.origin.userMessageId === e.origin.userMessageId).length === 1;
  const main = turn !== undefined && personal.length === 1 && unique ? count(inTurn) : undefined;
  const parts = external ? [main,answer] : [main, draft, answer];
  const total = parts.reduce((n, p) => n + (p?.tokens ?? 0), 0);
  const measured = parts.reduce((n, p) => n + (p?.measured ?? 0), 0);
  const unknown = parts.reduce((n, p) => n + (p?.unknown ?? 0), 0);
  const field = (part: ReturnType<typeof count> | undefined) => part?.measured ? usageNumber(part.tokens) : strings['teamUsage.unknown'];
  const name = (role: 'chief' | 'sidekick') => external ? (role === 'chief' ? e.fromDisplay.name : e.toDisplay.name + ' · ' + external) : roleAliases(role)[language === 'zh' ? 0 : 1];
  return [strings['teamUsage.total'] + ' ' + (measured ? usageNumber(total) : strings['teamUsage.unknown']) + ' tokens',
    `${name('chief')} · ${strings['teamUsage.main']} ${field(main)}`, ...(external ? [] : [`${name('chief')} · ${strings['teamUsage.draft']} ${field(draft)}`]),
    `${name('sidekick')} · ${strings['teamUsage.execution']} ${field(answer)}`, strings['teamUsage.measured'] + ' ' + measured + '/' + (measured + unknown),
    ...(!end || parts.some(p => !p || !p.measured && !p.unknown) ? [strings['teamUsage.partial']] : []),
    strings['teamUsage.fees'], `${strings['teamUsage.time']} ${usageTime(Date.now(), language)}`, `${strings['teamUsage.taskId']} ${e.id}`].join('\n');
}
