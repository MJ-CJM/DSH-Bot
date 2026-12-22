import { sessionStatusStore } from './session-status.js';
import type { Context } from '@deepseek-ai/cordis';
import { sameBot, type BotKey } from '../shared/identity.js';
import type { DispatchSummaryPage, DispatchSummaryRequest } from '../shared/dispatch-summary.js';
import { activityPageSchema, type ActivityPage } from '../shared/proactive/protocol.js';
import { createPollingCatalog, type BotCatalog, type BotCatalogOptions, type PollingCatalog } from './state.js';
import type { ProactiveWorkSource, ProactiveWorkSnapshot } from './proactive/work-state.js';
import type { FollowUpSource } from './proactive/follow-up-state.js';
import { mergeWork, receiptRow, type NativeReference, type PendingWorkRow, type WorkOwner, type NativeMap } from './work-items.js';

type Problem = { source: 'work' | 'follow' | 'dispatch' | 'identity'; owner?: BotKey; name?: string };
interface WorkSnapshot {
  rows: PendingWorkRow[];
  native: NativeReference[];
  unavailable: Problem[];
  waitingForSource?: boolean;
  more: boolean;
  extraPending: number;
}
export interface PendingWorkSource {
  catalog: PollingCatalog<WorkSnapshot>;
  forOwner(owner: BotKey): PendingWorkSource;
  open(row: PendingWorkRow | NativeReference, native?: boolean, signal?: AbortSignal): Promise<void>;
  more(): Promise<void>;
  statuses?: { subscribe(listener: () => void): () => void; getSnapshot(): NativeMap };
}
interface WorkIO {
  work(owner: BotKey, cursor?: string): Promise<ActivityPage>;
  ownerWork?: ProactiveWorkSource;
  suggestions?(owner: BotKey, cursor?: string): Promise<ActivityPage>;
  openSuggestion?(owner: BotKey, id: string): void;
  status?(): Promise<'ready' | 'starting' | 'disabled' | 'unavailable'>;
  dispatch?(request: DispatchSummaryRequest): Promise<DispatchSummaryPage>;
  openReceipt?(row: PendingWorkRow, signal?: AbortSignal): Promise<void>;
  openBot(owner: BotKey, ticketId?: string): void;
  openSession(id: string): Promise<void>;
  watchInvalidation?(reset: () => void): () => void;
}
const empty = (): WorkSnapshot => ({ rows: [], native: [], unavailable: [], more: false, extraPending: 0 });
const key = (owner: BotKey) => JSON.stringify([owner.botId, owner.botCreatedAt]);

// Keep origins and the short, owner-visible labels only. Never use transcript
// contents to classify a task or to find a link between two sources.
async function followRows(user: WorkOwner, service: FollowUpSource, signal: AbortSignal) {
  const subject = { kind: 'bot', bot: user.owner } as const;
  const status = await service.readSummary(subject);
  const native: NativeReference[] = [], rows: PendingWorkRow[] = [];
  if (status.state === 'unavailable') throw new Error('Follow-up unavailable');
  if (status.state === 'disabled') return { rows, native };
  let cursor: string | undefined;
  const seen = new Set<string>();
  do {
    signal.throwIfAborted();
    const page = await service.page({ subject, ...(cursor ? { cursor } : {}) });
    for (const card of page.rows) {
      if (card.subject.kind !== 'bot' || !sameBot(card.subject.bot, user.owner)) throw new Error('Follow-up scope changed');
      const origin = card.when?.origin ?? card.origin;
      if (origin.kind === 'native-subagent') native.push({ ...user, id: origin.childSessionId, origin });
      if (card.state !== 'open') continue;
      const condition = card.condition;
      if (condition.kind === 'closed') continue;
      const waiting = condition.kind === 'tracking';
      rows.push({ ...user, id: card.id, title: card.title, origin, source: 'follow', revision: card.revision,
        section: waiting ? 'waiting' : 'pending', condition: condition.kind, at: Date.parse(card.observedAt),
        kind: condition.kind === 'approval-pending' ? 'approval' : condition.kind === 'waiting-input' ? 'input' : waiting ? 'tracking' : 'review',
        reason: condition.kind === 'waiting-input' ? condition.wait.reason :
          condition.kind === 'tracking' || condition.kind === 'approval-pending' ? condition.completion : undefined });
    }
    cursor = page.next;
    if (cursor && seen.has(cursor)) throw new Error('Repeated follow-up page');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return { rows, native };
}

async function suggestionRows(user: WorkOwner, io: WorkIO, signal: AbortSignal, shared?: ProactiveWorkSnapshot) {
  const rows: PendingWorkRow[] = [], seen = new Set<string>();
  if (!io.suggestions) return rows;
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = shared && !cursor ? { collection: 'suggestions' as const, rows: shared.suggestions, next: shared.nextSuggestions }
      : activityPageSchema.parse(await io.suggestions(user.owner, cursor));
    if (page.collection !== 'suggestions') throw new Error('Unexpected suggestions collection');
    for (const item of page.rows) {
      if (item.state !== 'open' || !(Date.parse(item.expiresAt) > Date.now())) continue;
      rows.push({ ...user, id: item.id, source: 'work', section: 'pending', title: item.title,
        at: Date.parse(item.observedAt), kind: 'review', suggestion: true });
    }
    cursor = page.next;
    if (cursor && seen.has(cursor)) throw new Error('Repeated suggestions page');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return rows;
}

async function workRows(user: WorkOwner, io: WorkIO, signal: AbortSignal, shared?: ProactiveWorkSnapshot) {
  const latest = new Map<string, PendingWorkRow>();
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    signal.throwIfAborted();
    const page = shared && !cursor ? { collection: 'work' as const, rows: shared.work, next: shared.nextWork }
      : activityPageSchema.parse(await io.work(user.owner, cursor));
    if (page.collection !== 'work') throw new Error('Unexpected work collection');
    for (const work of page.rows) {
      if (!sameBot(work.target.bot, user.owner) || work.state === 'superseded') continue;
      const old = latest.get(work.ticketId);
      if (old?.revision !== undefined && old.revision >= work.revision) continue;
      const unknown = work.state === 'unknown' || work.notice?.state === 'unknown';
      const section = unknown || work.state === 'delivered' ? 'pending'
        : ['pending','claimed','sent'].includes(work.state) ? 'running' : 'recent';
      latest.set(work.ticketId, { ...user, id: work.assignmentId, title: work.title,
        section, source: 'work', workState: work.state, revision: work.revision,
        kind: unknown ? 'unknown' : section === 'pending' ? 'review' : 'closed',
        at: work.reviewedAt ? Date.parse(work.reviewedAt) : undefined,
        origin: { kind: 'work', ticketId: work.ticketId, assignmentId: work.assignmentId } });
    }
    cursor = page.next;
    if (cursor && seen.has(cursor)) throw new Error('Repeated work page');
    if (cursor) seen.add(cursor);
  } while (cursor);
  return [...latest.values()];
}

async function externalRows(io: WorkIO, owner: BotKey | undefined, users: Map<string, WorkOwner>, depth: number,
  signal: AbortSignal, retry = true): Promise<Pick<WorkSnapshot, 'rows' | 'more' | 'extraPending'>> {
  const rows: PendingWorkRow[] = [];
  let cursor: string | undefined, pending = 0, revision: string | undefined;
  if (!io.dispatch) return { rows, more: false, extraPending: 0 };
  for (let i = 0; i < depth; i++) {
    signal.throwIfAborted();
    const page = await io.dispatch({ action: 'dispatchSummary', ...(owner ? { bot: owner } : {}), ...(cursor ? { cursor } : {}) });
    if (page.coverage === 'stale' || (revision && page.revision !== revision)) {
      if (retry) return externalRows(io, owner, users, depth, signal, false);
      throw new Error('Changed receipts');
    }
    if (page.coverage === 'disabled') return { rows: [], more: false, extraPending: 0 };
    revision = page.revision;
    for (const item of page.rows) {
      const user = users.get(key(item.bot));
      if (!user) throw new Error('Receipt scope changed');
      rows.push(receiptRow(user.name, item));
    }
    pending = page.pending;
    cursor = page.next;
    if (!cursor || (!owner && rows.length >= pending)) break;
  }
  const extraPending = Math.max(0, pending - rows.filter(row => row.section === 'pending').length);
  return { rows, more: !!cursor && (!!owner || extraPending > 0), extraPending };
}

export function createPendingWorkSource(ctx: Context, bots: BotCatalog, followUp: FollowUpSource,
  io: WorkIO, options: BotCatalogOptions): PendingWorkSource {
  const scopes = new Map<string, PendingWorkSource>();
  const live = new Set<() => void>();
  const current = (owner: BotKey) => {
    const snapshot = bots.getSnapshot();
    return !snapshot.error && snapshot.entries.find(({ bot }) => bot.id === owner.botId && bot.createdAt === owner.botCreatedAt);
  };
  const invalidate = () => { for (const reset of live) reset(); };
  ctx.effect(() => {
    const off = bots.watch?.(invalidate);
    const revoke = io.watchInvalidation?.(invalidate);
    return () => { off?.(); revoke?.(); live.clear(); scopes.clear(); };
  }, 'dsh-bot: work summary invalidation');

  async function open(row: PendingWorkRow | NativeReference, native = false, signal?: AbortSignal) {
    const entry = current(row.owner);
    if (!entry) throw new Error('Pending Bot incarnation changed');
    signal?.throwIfAborted();
    if ('suggestion' in row && row.suggestion && io.openSuggestion) return io.openSuggestion(row.owner, row.id);
    if ('receipt' in row && row.receipt) {
      if (!io.dispatch || !io.openReceipt) throw new Error('Receipt unavailable');
      const result = await io.dispatch({ action: 'dispatchSummary', bot: row.owner, id: row.id });
      const fresh = result.rows[0];
      signal?.throwIfAborted();
      if (result.coverage !== 'ready' || !fresh || !current(row.owner) || !sameBot(fresh.bot, row.owner) ||
        fresh.id !== row.id || fresh.sessionId !== row.receipt.sessionId || fresh.historical !== row.receipt.historical ||
        fresh.timelineCommandId !== row.receipt.timelineCommandId || fresh.messageId !== row.receipt.messageId)
        throw new Error('Receipt changed');
      await io.openReceipt(receiptRow(row.name, fresh), signal);
      return;
    }
    if (native && (row.origin?.kind === 'native-subagent' ? row.origin.sessionId : row.id) !== entry.status?.mainSessionId)
      throw new Error('Pending main conversation changed');
    const targetSignal = signal ?? new AbortController().signal;
    if (native && row.origin) followUp.openSession(row.origin, targetSignal);
    else if (native) await io.openSession(row.id);
    else if (row.origin?.kind === 'work') io.openBot(row.owner, row.origin.ticketId);
    else if (row.origin && row.origin.kind !== 'watch' && row.origin.kind !== 'group-turn')
      followUp.openSession(row.origin, targetSignal, true);
    else io.openBot(row.owner);
  }

  function scope(owner?: BotKey): PendingWorkSource {
    const id = owner ? key(owner) : '*';
    const saved = scopes.get(id);
    if (saved) return saved;
    // The right panel already holds this lease for duties and decisions.
    // Borrow its first pages instead of polling the coordinator twice.
    const shared = owner && io.ownerWork?.(owner);
    let stopWatching: (() => void) | undefined;
    let depth = 1, subscribers = 0;
    const catalog = createPollingCatalog<WorkSnapshot>(ctx, empty(), async signal => {
      // A pending main-page navigation can replace the directory in this commit.
      await Promise.resolve();
      signal.throwIfAborted();
      const snapshot = bots.getSnapshot();
      if (snapshot.error) throw new Error('Bot directory unavailable');
      const result = empty();
      const users = new Map<string, WorkOwner>();
      for (const { bot, status } of snapshot.entries) {
        const user = { owner: { botId: bot.id, botCreatedAt: bot.createdAt }, name: bot.name };
        if (owner && !sameBot(user.owner, owner)) continue;
        users.set(key(user.owner), user);
        if (status?.mainSessionId) result.native.push({ ...user, id: status.mainSessionId });
      }
      if (!snapshot.loaded && !users.size) return { ...result, waitingForSource: true };
      if (owner && !users.size) throw new Error('Bot unavailable');
      const receipts = externalRows(io, owner, users, depth, signal).catch(() => undefined);
      const first = shared?.getSnapshot();
      const status = first ? first.error ? 'unavailable' : first.status?.state ?? 'starting'
        : await io.status?.().catch(() => 'unavailable');
      // Read each independently: disabling follow-up must not hide an existing
      // work ticket. The coordinator itself can also be completely disabled.
      if (status === 'starting') result.waitingForSource = true;
      if (status === 'unavailable') result.unavailable.push({ source: 'work' });
      for (const user of users.values()) {
        signal.throwIfAborted();
        const ready = status === undefined || status === 'ready';
        const [follow, work, suggestions] = await Promise.all([
          followRows(user, followUp, signal).catch(() => undefined),
          ready ? workRows(user, io, signal, first).catch(() => undefined) : [],
          ready ? suggestionRows(user, io, signal, first).catch(() => undefined) : [],
        ]);
        if (work) result.rows.push(...work);
        if (suggestions) result.rows.push(...suggestions);
        if (!work || !suggestions) result.unavailable.push({ ...user, source: 'work' });
        if (follow) {
          const valid = follow.native.filter(child => child.origin?.kind === 'native-subagent' &&
            child.origin.sessionId === result.native.find(r => sameBot(r.owner, user.owner) && !r.origin)?.id);
          result.native.push(...valid);
          result.rows.push(...follow.rows.filter(row => {
            const origin = row.origin;
            return origin?.kind !== 'work' || !work?.some(other => other.origin?.kind === 'work' &&
              other.origin.ticketId === origin.ticketId && other.origin.assignmentId !== origin.assignmentId);
          }));
        } else result.unavailable.push({ ...user, source: 'follow' });
      }
      const external = await receipts;
      if (external) {
        result.extraPending = external.extraPending;
        result.more = external.more;
        result.rows.push(...external.rows);
      } else result.unavailable.push({ source: 'dispatch' });
      result.rows = mergeWork(result.rows);
      return result;
    }, options);
    const reset = () => { catalog.reset(empty()); void catalog.refresh(); };
    const source: PendingWorkSource = {
      catalog: { ...catalog, async refresh() {
        if (shared) await shared.refresh();
        await catalog.refresh();
      }, subscribe(listener) {
        if (!subscribers++) {
          live.add(reset);
          stopWatching = shared?.watch?.(() => { void catalog.refresh(); });
        }
        const off = catalog.subscribe(listener);
        let active = true;
        return () => {
          if (!active) return;
          active = false; off();
          if (--subscribers === 0) { stopWatching?.(); live.delete(reset); depth = 1; catalog.reset(empty()); }
        };
      } },
      open, forOwner: scope,
      more: async () => { if (catalog.getSnapshot().more) { depth++; await catalog.refresh(); } },
      statuses: sessionStatusStore(ctx),
    };
    scopes.set(id, source);
    return source;
  }
  return scope();
}
