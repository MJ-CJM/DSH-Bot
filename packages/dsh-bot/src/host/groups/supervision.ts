import type { GroupDelivery, GroupTurn } from '../../shared/groups.js';
import { digest } from '../common/operations.js';
import type { GroupState } from './state.js';

export function supervised(state: GroupState, t: GroupTurn) {
  if (!t.leaderMemberId || t.protocol !== 2 || t.guestQuestion || t.proactive || t.ownerFollowUp || t.memoryStatusOnly) return false;
  return t.supervised === true && !state.record(t.group).supergroup;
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
export const remaining = (t: GroupTurn, rows: GroupDelivery[]) =>
  (t.continuationAllowance ?? 0) - rows.filter(row => row.automatic).length;

// Durable IDs prevent duplicate wakeups when a tool callback and a completion
// arrive together. A watch cannot conclude the task while peers are active.
export function nextReview(t: GroupTurn, rows: GroupDelivery[], watch: boolean, overdue?: string) {
  const work = assignments(t, rows);
  if (!work.length || t.state !== 'running' || t.stoppedMemberIds?.length || rows.some(unsafe) ||
      rows.some(d => d.memberId === t.leaderMemberId && live(d)) || work.some(live) !== watch ||
      remaining(t, rows) < (watch ? 4 : 1)) return;
  if (watch) {
    if (overdue && work.some(d => d.id === overdue && d.state === 'running'))
      return 'group-delay:' + digest([t.id, overdue]);
    // A repair already issued at a checkpoint handles earlier failures.
    const lastReview=rows.reduce((n,d)=>d.memberId===t.leaderMemberId && reviewing(d)?Math.max(n,d.ordinal):n,-1);
    const failures = work.filter(d=>d.ordinal>lastReview && needsAttention(d)).map(d => d.id).sort();
    if (!failures.length) return;
    return 'group-watch:' + digest([t.id, failures]);
  }
  return 'group-review:' + digest([t.id, work.map(d => d.id).sort()]);
}

export function canCoordinate(state: GroupState, t: GroupTurn, d: GroupDelivery) {
  if (!t.leaderMemberId || t.leaderMemberId !== d.memberId) return false;
  if (d.ordinal === 0) return true;
  return !!d.automatic && reviewing(d) && supervised(state, t) && t.state === 'running' &&
    !t.stoppedMemberIds?.length && remaining(t, state.deliveries(t.id)) >= 2 && !state.deliveries(t.id).some(unsafe);
}
