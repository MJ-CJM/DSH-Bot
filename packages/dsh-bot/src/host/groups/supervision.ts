import { reportsBlocker } from '../../shared/group-report.js';
export { reportsBlocker } from '../../shared/group-report.js';
import type { GroupDelivery, GroupTurn } from '../../shared/groups.js';
import { isJointAssignment } from '../../shared/group-joint-request.js';
export { isJointAssignment } from '../../shared/group-joint-request.js';
import { digest } from '../common/operations.js';
import type { GroupState } from './state.js';

export function supervised(state: GroupState, t: GroupTurn) {
  if (!t.leaderMemberId || t.protocol !== 2 || t.guestQuestion || t.proactive || t.ownerFollowUp || t.memoryStatusOnly) return false;
  return t.supervised === true && !state.record(t.group).supergroup;
}

export function jointIncomplete(turn: GroupTurn, rows: GroupDelivery[]) {
  const partner = rows.find(row => isJointAssignment(turn, row));
  if (!partner) return false;
  const summary = rows.find(row => row.id.startsWith('group-summary:') && row.memberId === turn.orderedMemberIds[0]);
  return [partner, summary].some(row => row?.state !== 'completed' || !row.outputMessageId ||
    row.reasonCode === 'member-reported-blocker');
}

function ordinaryLeader(turn: GroupTurn) {
  return turn.protocol === 2 && !!turn.leaderMemberId && !turn.supervised && !turn.discussion &&
    !turn.guestQuestion && !turn.proactive && !turn.ownerFollowUp && !turn.memoryStatusOnly;
}

// A one-pass leader cannot supersede a blocked assignment with a repair.
// Supervised turns instead use the latest attempt recorded in their plan.
export function ordinaryLeaderIncomplete(turn: GroupTurn, rows: GroupDelivery[]) {
  return ordinaryLeader(turn) && rows.some(row => row.state === 'failed' || row.state === 'cancelled' ||
    row.reasonCode === 'handoff-blocked' || row.reasonCode === 'member-reported-blocker');
}

// A current test report can introduce its verdict with a short summary and
// an optional heading. Never search arbitrary prose or older quoted output.
function failedCommandReport(text: string, summary: string) {
  if (!/^(?:实测|本次测试|本轮测试|测试结果|复测结果|验收结果|test results?\b)/iu.test(summary)) return false;
  if (/\[\s*pass\s*\]|历史|回顾|引用|示例|上次|之前|此前|已修复|修复后|复测通过|全部通过|全过|\b(?:previous|example|fixed|all passed)\b/iu.test(text)) return false;
  if (/\n[ \t]*\[FAIL\][ \t]*$/iu.test(text.trimEnd()) && !text.includes('```')) return true;
  const [, second, third] = text.trimStart().split(/\r?\n(?:[ \t]*\r?\n)*/u, 3);
  const line = /^(?:测试结果(?:记录)?|实测结果|复测结果|test results?)[:：]?$/iu.test(second?.replace(/[*#_]/gu, '').trim() ?? '') ? third : second;
  const evidence = /^ {0,3}[-*+]\s+`\[FAIL\]\s+[^\s`][^`]*`\s*[-–—:：]\s*(.+)$/iu.exec(line ?? '')?.[1];
  if (!evidence) return false;
  if (/(?:^|[\s,，/])[1-9]\d*\s*(?:个|项)?\s*(?:失败|未通过|failed\b)/iu.test(evidence)) return true;
  const actual = /(?:实际|实测|\bactual|\bgot)\s*[:：=]?\s*(-?\d+(?:\.\d+)?)/iu.exec(evidence)?.[1];
  const expected = /(?:期望|预期|\bexpected)\s*[:：=]?\s*(-?\d+(?:\.\d+)?)/iu.exec(evidence)?.[1];
  return actual !== undefined && expected !== undefined && Number(actual) !== Number(expected);
}

function reportsFailure(text: string) {
  const first = text.trimStart().split('\n', 1)[0] ?? '';
  if (/^(?:#{1,6}\s+)?(?:\*\*|__)?(?:\[\s*(?:fail|失败|未通过)\s*\]|【\s*(?:fail|失败|未通过)\s*】)/iu.test(first)) return true;
  // Some models lead with a test count despite the verdict instruction.
  // Accept an explicit, current, non-zero failure count in the opening line.
  // Ignore quotations, historical comparisons and a successful retest.
  if (/^(?:>|[`"'“]|(?:\*\*)?\[PASS\])|上次|此前|之前|原先|首测|曾经|示例|已修复|全部通过|全过|\b(?:previously|previous|prior|initially|example|now passing|all passed|fixed)\b/iu.test(first)) return false;
  const summary = first.replace(/`[^`]*`/gu,'').replace(/\*\*/gu,'').trim();
  return /(?:^|[\s，,。:：、])(?:[1-9]\d*\s*(?:个|项|条)?\s*(?:测试|用例|断言)(?:未通过|失败)|(?:测试|用例|断言)失败\s*[:：]?\s*[1-9]\d*\s*(?:个|项|条)?|[1-9]\d*\s+(?:tests?|assertions?) failed\b)/iu.test(summary)
    || failedCommandReport(text, summary);
}

export function reportBlocked(state: GroupState, turn: GroupTurn, delivery: GroupDelivery, text: string) {
  if (turn.discussion && !text.trim()) return true;
  // Only a specialist's own verdict blocks its dependants. Independent
  // reviews have a separate, stricter verdict tied to the exact artifact.
  if (delivery.automatic && !turn.discussion && delivery.memberId !== turn.leaderMemberId &&
      !delivery.id.startsWith('verify:') && (ordinaryLeader(turn) || supervised(state, turn)) &&
      reportsFailure(text)) return true;
  if (!reportsBlocker(text)) return false;
  return isJointAssignment(turn, delivery) ||
    delivery.id.startsWith('group-summary:') && state.deliveries(turn.id).some(row => isJointAssignment(turn, row)) ||
    (ordinaryLeader(turn) || supervised(state, turn)) && Boolean(turn.discussion || delivery.automatic && delivery.memberId !== turn.leaderMemberId);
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
  // The last approved report can arrive after the runner drained. Reuse the
  // same review ID and all live-run safety checks. A watch never reopens work.
  const released = !watch && t.state === 'partial' && t.supervised && work.some(d =>
    d.state === 'completed' && d.outputMessageId && d.outputSeq !== undefined);
  if (!work.length || (t.state !== 'running' && !released) || t.stoppedMemberIds?.length || rows.some(unsafe) ||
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
