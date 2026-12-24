import type { GroupDelivery, GroupTurn } from '../../shared/groups.js';
import { digest } from '../common/operations.js';
import type { GroupState } from './state.js';

export function supervised(state: GroupState, t: GroupTurn) {
  if (!t.leaderMemberId || t.protocol !== 2 || t.guestQuestion || t.proactive || t.ownerFollowUp || t.memoryStatusOnly) return false;
  return t.supervised === true && !state.record(t.group).supergroup;
}

// A joint assignment is bound to the owner's own root message. The usual
// @ handoff is bound to a different, published Bot message.
export function isJointAssignment(turn: GroupTurn, delivery: GroupDelivery) {
  return turn.mentionHandoff && delivery.automatic && delivery.id.startsWith('group-handoff:') &&
    delivery.triggerMessageId === turn.inputMessageId;
}
export function jointIncomplete(turn: GroupTurn, rows: GroupDelivery[]) {
  const partner = rows.find(row => isJointAssignment(turn, row));
  if (!partner) return false;
  const summary = rows.find(row => row.id.startsWith('group-summary:') && row.memberId === turn.orderedMemberIds[0]);
  return [partner, summary].some(row => row?.state !== 'completed' || !row.outputMessageId ||
    row.reasonCode === 'member-reported-blocker');
}

export function reportBlocked(state: GroupState, turn: GroupTurn, delivery: GroupDelivery, text: string) {
  if (turn.discussion && !text.trim()) return true;
  if (!reportsBlocker(text)) return false;
  return isJointAssignment(turn, delivery) ||
    delivery.id.startsWith('group-summary:') && state.deliveries(turn.id).some(row => isJointAssignment(turn, row)) ||
    supervised(state, turn) && Boolean(turn.discussion || delivery.automatic && delivery.memberId !== turn.leaderMemberId);
}

// An approved report can be delivered successfully while its work is blocked.
// A marker is a request for review only, never evidence of completion.
export function reportsBlocker(text: string) {
  const first = text.trimStart().split('\n', 1)[0]?.replace(/[*#_]/gu, '').trim();
  return !!first && /^(?:\[BLOCKED\]|【受阻】|(?:回执|状态|结论|任务状态|status)\s*[:：]\s*(?:受阻|阻塞|blocked)|受阻[，。：:])/iu.test(first);
}
export function reviewVerdict(text:string) {
  const match=/^\[(PASS|FAIL)\]\s+(\S[\s\S]*)$/u.exec(text.trim());
  if (!match || /\[(?:PASS|FAIL|BLOCKED)\]/iu.test(match[2]??'')) return;
  return match[1]==='PASS' ? 'pass' as const : 'fail' as const;
}
export const needsAttention = (d: GroupDelivery) =>
  d.state === 'failed' || (d.state === 'completed' && (d.reasonCode === 'member-reported-blocker' || d.reviewVerdict==='fail'));
export const delayed = (d: GroupDelivery) => d.id.startsWith('group-delay:');
export const watching = (d: GroupDelivery) => d.id.startsWith('group-watch:') || delayed(d);
export const reviewing = (d: GroupDelivery) => d.id.startsWith('group-review:') || watching(d);
export const live = (d: GroupDelivery) => ['pending', 'starting', 'running'].includes(d.state);
export const unsafe = (d: GroupDelivery) => d.state === 'unknown' || d.state === 'cancelled' ||
  (d.state === 'failed' && (d.reasonCode?.startsWith('export-') || d.reasonCode?.includes('approval') ||
    d.reasonCode?.includes('data-blocked') || d.stopReason === 'refusal'));
export const assignments = (t: GroupTurn, rows: GroupDelivery[]) =>
  rows.filter(row => row.automatic && row.memberId !== t.leaderMemberId);
export function obsoleteWatch(t: GroupTurn, notice: GroupDelivery, rows: GroupDelivery[]) {
  if (!watching(notice)) return false;
  return !assignments(t, rows).some(d => delayed(notice)
    ? d.state === 'running' && notice.requestDigest === digest(d.id)
    : live(d));
}
export const remaining = (t: GroupTurn, rows: GroupDelivery[]) =>
  (t.continuationAllowance ?? 0) - rows.filter(row => row.automatic &&
    !(watching(row) && row.state === 'skipped' && row.reasonCode === 'watch-obsolete')).length;

// Durable IDs prevent duplicate wakeups when a tool callback and a completion
// arrive together. A watch cannot conclude the task while peers are active.
export function nextReview(t: GroupTurn, rows: GroupDelivery[], watch: boolean, overdue?: string, reserved = 0) {
  // The explicit speaker order already reserves one final chair turn.
  if (t.discussion) return;
  const work = assignments(t, rows);
  if (!work.length || t.state !== 'running' || t.stoppedMemberIds?.length || rows.some(unsafe) ||
      rows.some(d => d.memberId === t.leaderMemberId && live(d)) || work.some(live) !== watch ||
      remaining(t, rows) - reserved < (watch ? 4 : 1)) return;
  if (watch) {
    if (overdue && work.some(d => d.id === overdue && d.state === 'running'))
      return `group-delay:${digest([t.id, overdue])}`;
    // Only a review with no live workers covers all earlier assignments. A
    // peer dispatched before a watch can still report a blocker afterwards.
    const lastReview = rows.reduce((n, d) => d.memberId === t.leaderMemberId && reviewing(d) && !watching(d)
      ? Math.max(n, d.ordinal) : n, -1);
    const failures = work.filter(d => d.ordinal > lastReview && needsAttention(d)).map(d => d.id).sort();
    if (!failures.length) return;
    const id = `group-watch:${digest([t.id, failures])}`;
    if (!rows.some(d => d.id === id)) return id;
    return;
  }
  return `group-review:${digest([t.id, work.map(d => d.id).sort()])}`;
}

export function canCoordinate(state: GroupState, t: GroupTurn, d: GroupDelivery) {
  if (t.discussion || !t.leaderMemberId || t.leaderMemberId !== d.memberId) return false;
  if (d.ordinal === 0) return true;
  return !!d.automatic && reviewing(d) && supervised(state, t) && t.state === 'running' &&
    !t.stoppedMemberIds?.length && remaining(t, state.deliveries(t.id)) >= 2 && !state.deliveries(t.id).some(unsafe);
}
