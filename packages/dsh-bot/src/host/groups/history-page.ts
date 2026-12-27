import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { GroupHistoryQuery } from '../../shared/group-history.js';
import { groupExportReviewStatus } from '../../shared/group-export-review.js';
import { GROUP_TIMELINE_LIMIT, type GroupMessage, type GroupRecord, type GroupTurn, type GroupView } from '../../shared/groups.js';
import { OperationError, need } from '../common/operations.js';
import { projectExportReview } from './export-pending.js';
import { compareTurns, type HistoryTurns } from './history-index.js';
import { terminal } from './model.js';
import type { GroupState } from './state.js';

/** One immutable native snapshot per read. Keep the event log owned by DSH.
 * Never retain a projected page, even if the log itself hasn't changed: guest
 * publication receipts and the reader's permissions can change independently. */
export class GroupEventWindow {
  constructor(
    private readonly events: readonly SessionEvent[],
    private readonly project: (event: SessionEvent, headerOnly: boolean) => GroupMessage[],
  ) {}

  all() {
    return this.events.flatMap(event => this.project(event, false));
  }

  latest() {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const row = this.project(need(this.events[i]), true);
      if (row.length) return row;
    }
    return [];
  }

  // Ordered SessionSeq values are stable within one DSH snapshot. Seek to the
  // cursor before walking backwards. The cursor need not be a message event.
  private end(throughSeq: number) {
    let lo = 0, hi = this.events.length;
    while (lo < hi) {
      const mid = lo + Math.floor((hi - lo) / 2);
      const seq = this.events[mid]?.seq;
      if (seq === undefined) return this.events.findLastIndex(event => event.seq <= throughSeq) + 1;
      if (seq <= throughSeq) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  hasSequence(seq: number) {
    const event = this.events[this.end(seq) - 1];
    return Boolean(event && event.seq === seq && this.project(event, true).length);
  }

  byId(id: string, throughSeq = Number.MAX_SAFE_INTEGER, headerOnly = false) {
    const rows: GroupMessage[] = [];
    const end = this.end(throughSeq);
    // Message IDs are not ordered. Read identifiers only until a match, and
    // don't hide duplicate published IDs behind a first-match shortcut.
    for (let i = 0; i < end; i++) {
      const event = need(this.events[i]);
      if (event.type === 'user/message' && event.data.id === id) rows.push(...this.project(event, headerOnly));
    }
    return rows;
  }

  /** Ordinals count only published human starts in message order. Resolve
   * old turns with no inputSeq via their durable message ID. Inspect headers
   * first so an ordinary group only materialises the requested input texts. */
  taskPage(directory: GroupTurn[], index: GroupView['taskIndex'], throughSeq: number, before: string | undefined, limit: number) {
    const inputs = new Map(directory.filter(t => !t.proactive && !t.ownerFollowUp).map(t => [t.inputMessageId, t]));
    const links = new Map(index?.rows.map(row => [row.turnId, row.root]));
    const starts: { turn: GroupTurn; event: SessionEvent; number: number }[] = [];
    const seen = new Set<string>();
    for (const event of this.events) {
      if (event.type !== 'user/message' || event.seq > throughSeq) continue;
      const turn = inputs.get(event.data.id);
      if (!turn || (turn.inputSeq !== undefined && turn.inputSeq !== event.seq)) continue;
      const input = this.project(event, true)[0];
      if (input?.turnId !== turn.id || input.authorKind !== 'user' || input.speaker) continue;
      if (seen.has(turn.id)) throw new OperationError('conflict');
      seen.add(turn.id);
      starts.push({ turn, event, number: starts.length + 1 });
    }
    // Paginate roots, not raw turns. A supplement may have been manually
    // moved several pages away from its original task, in either direction.
    const rootOf = (turn: GroupTurn) => links.get(turn.id) ?? turn.id;
    const roots = starts.filter(item => rootOf(item.turn) === item.turn.id);
    const end = before === undefined ? roots.length : roots.findIndex(item => item.turn.id === before);
    if (end < 0) throw new OperationError('conflict');
    const begin = Math.max(0, end - limit);
    const visible = new Set(roots.slice(begin, end).map(item => item.turn.id));
    const page = starts.filter(item => visible.has(rootOf(item.turn)));
    return {
      selected: directory.filter(turn => visible.has(rootOf(turn)) && (seen.has(turn.id) || turn.proactive || turn.ownerFollowUp) &&
        (turn.inputSeq === undefined || turn.inputSeq <= throughSeq)),
      rows: page.map(item => need(this.project(item.event, false)[0])),
      taskNumbers: page.map(item => item.number),
      nextTurn: begin > 0 ? roots[begin]?.turn.id : undefined,
    };
  }

  page(throughSeq: number, before: number | undefined, limit: number) {
    const rows: GroupMessage[] = [];
    const end = before === undefined ? throughSeq : Math.min(throughSeq, before - 1);
    let hasEarlier = false;
    for (let i = this.end(end) - 1; i >= 0; i--) {
      const row = this.project(need(this.events[i]), rows.length === limit)[0];
      if (!row) continue;
      if (rows.length === limit) {
        hasEarlier = true;
        break;
      }
      rows.push(row);
    }
    return { rows: rows.reverse(), hasEarlier };
  }
}

/** Page only published events. The current summary is deliberately computed
 * over all records, including events newer than the reading snapshot. */
export function historySelection(state: GroupState, group: GroupRecord, turns: HistoryTurns, events: GroupEventWindow, query: GroupHistoryQuery) {
  const current = events.latest();
  const latest = current[0]?.seq ?? 0;
  const throughSeq = query.scope === 'route' ? latest : query.throughSeq ?? latest;
  if (throughSeq > latest) throw new OperationError('recovery-needed');
  const limit = query.scope === 'route' ? 0 : query.limit ?? GROUP_TIMELINE_LIMIT;
  let rows: GroupMessage[] = [], selected: GroupTurn[] = [], directory: GroupTurn[] | undefined;
  let hasEarlier = false, nextTurn: string | undefined;
  switch (query.scope) {
    case 'messages': {
      ({ rows, hasEarlier } = events.page(throughSeq, query.beforeSeq, limit));
      const ids = new Set(rows.map(row => row.turnId));
      selected = Array.from(ids, turns.get).filter(t => t !== undefined).sort(compareTurns);
      break;
    }
    case 'message': {
      rows = events.byId(query.messageId, throughSeq);
      if (rows.length > 1) throw new OperationError('conflict');
      const turn = rows[0] && turns.get(rows[0].turnId);
      if (turn) selected = [turn];
      break;
    }
    case 'turn': {
      const turn = turns.get(query.turnId);
      if (turn) {
        selected = [turn];
        rows = events.byId(turn.inputMessageId, throughSeq).filter(row => row.turnId === turn.id);
      }
      break;
    }
    case 'activity':
    case 'directory': {
      const before = query.beforeTurnId === undefined ? undefined : turns.get(query.beforeTurnId);
      if (query.beforeTurnId !== undefined && !before) throw new OperationError('conflict');
      if (query.scope === 'directory') {
        directory = state.turns(group);
        if (query.taskPage) break;
      }
      const candidates = (directory ?? turns.candidates).filter(t =>
        (!before || compareTurns(t, before) < 0) && (t.inputSeq === undefined || t.inputSeq <= throughSeq));
      const closed = state.closedExportReviews({ groupId: group.id, groupCreatedAt: group.createdAt });
      const matching = query.scope === 'directory' ? candidates : candidates.filter(t =>
        !terminal(t) || t.state === 'paused' || state.deliveries(t.id).some(d => !closed.has(d.id) &&
          groupExportReviewStatus(group, t, projectExportReview(state, d))));
      selected = matching.slice(-limit);
      if (matching.length > limit) nextTurn = selected[0]?.id;
      break;
    }
    case 'route': break;
  }
  return { selected, rows, current, directory, hasEarlier, throughSeq, nextTurn };
}

/** A single discussion may have many more deliveries than messages.
 * Use a stable delivery ID, never a mutable array index, for continuation. */
export function deliveryWindow<T extends { id: string }>(deliveries: T[], after?: string) {
  const cursor = after === undefined ? 0 : deliveries.findIndex(row => row.id === after) + 1;
  if (after !== undefined && !cursor) throw new OperationError('conflict');
  const rows = deliveries.slice(cursor, cursor + GROUP_TIMELINE_LIMIT);
  const nextDelivery = cursor + rows.length < deliveries.length ? rows.at(-1)?.id : undefined;
  return { rows, nextDelivery };
}
