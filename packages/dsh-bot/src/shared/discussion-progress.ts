import type { GroupDelivery, GroupTurn } from './groups.js';

export function publishedSpeech(row: GroupDelivery): row is GroupDelivery & { outputMessageId: string; outputSeq: number } {
  return row.state === 'completed' && row.stopReason === 'completed' && row.reasonCode === undefined &&
    !!row.outputMessageId && row.outputSeq !== undefined;
}

/** Count only the uninterrupted sequence of published speeches. A later
 * receipt cannot stand in for a missing speaker, even on a reused session. */
export function completedSpeeches(t: GroupTurn, rows: readonly GroupDelivery[]): number {
  if (!t.discussion) return 0;
  const { memberIds, rounds } = t.discussion;
  const total = rounds * memberIds.length;
  const speeches = rows.filter(row => row.turnId === t.id && row.automatic && row.id.startsWith('work:'))
    .sort((a, b) => a.ordinal - b.ordinal);
  const outputs = new Set<string>();
  let completed = 0;
  let previousSeq = -1;
  for (const row of speeches) {
    if (completed >= total || row.ordinal !== completed + 1 || row.memberId !== memberIds[completed % memberIds.length] ||
        !publishedSpeech(row) || row.outputSeq <= previousSeq || outputs.has(row.outputMessageId)) break;
    outputs.add(row.outputMessageId);
    previousSeq = row.outputSeq;
    completed++;
  }
  return completed;
}

/** The normal runner and late approval path must agree on completion. */
export function discussionComplete(t: GroupTurn, rows: readonly GroupDelivery[]): boolean {
  if (!t.discussion || !t.leaderMemberId) return false;
  const count = t.discussion.rounds * t.discussion.memberIds.length;
  const active = rows.filter(d => d.turnId === t.id).sort((a,b) => a.ordinal-b.ordinal);
  if (active.length !== count + 2 || completedSpeeches(t,active) !== count) return false;
  const first = active[0], last = active.at(-1);
  return !!first && !first.automatic && first.memberId === t.leaderMemberId && publishedSpeech(first) &&
    !!last?.automatic && last.memberId === t.leaderMemberId && publishedSpeech(last) &&
    active.every((d,i) => d.ordinal === i && (i === 0 || (d.outputSeq ?? -1) > (active[i-1]?.outputSeq ?? -1)));
}

// Only parse an owner's direct request for a counted exchange. Never infer a
// new job from history, a quoted example, a template or a worker's response.
export function requestedRounds(text: string): number | undefined {
  const command = text.trim().normalize('NFKC').replace(/^@[^@\n:：,，]+?(?:\s+Bot)?[\s:，,]+/iu, '').trim();
  const first = command.split(/[\n。！？!?]/u)[0]?.trim() ?? '';
  const clause = first.split(/[,;:；]/u)[0]?.trim() ?? '';
  // An explicit motion may itself ask a question. Check all other clauses,
  // including instructions after a full stop or line break, before dispatch.
  const instructions = command.replace(/(?:[,;:。.\n]\s*(?:主题|辩题|议题|话题|题目)\s*(?:是|为|:)(?!\s*什么)|\b(?:debate|discussion)\s+(?:on|about)\s+)[^,;。.\n!?]+\??/giu, '');
  if (!clause || instructions.includes('?') ||
      /(?:先别|暂不|不用再|取消|暂停|别再|(?:不要|别)(?:实际)?(?:执行|开始|进行|启动|派工)|(?:do not|don't) (?:run|start)|cancel)/iu.test(instructions)) return;
  if (/(?:结果|进度|总结|结束|完成)(?:是|了|如何|吗|到|怎样|怎么样|呢)|谁赢|进行到哪/u.test(instructions.slice(clause.length))) return;
  const request = clause.replace(/^(?:请|麻烦|你来|由你|让(?:大家|他们|双方|红蓝双方|红蓝两方)|重新|再|现在|自动|连续|开始|主持|进行|发起|组织|安排|开展|来|一次|一场|共|\s)+/u, '');
  const before = /^([0-9]+|[一二两三四五六七八九十]+)\s*轮\s*(?:红蓝(?:双方|对抗)?|交互|对抗|交叉|正式|的|\s)*(?:辩论|讨论|交锋|辩驳|攻防)(?:赛)?$/u;
  const after = /^(?:辩论|讨论|交锋|辩驳|攻防)\s*([0-9]+|[一二两三四五六七八九十]+)\s*轮$/u;
  const count = before.exec(request)?.[1] ?? after.exec(request)?.[1] ??
    /^(?:please\s+)?(?:start|host|run|moderate|organize|restart)\s+(?:a\s+)?(\d+)[ -]rounds?(?:\s+of)?\s+(?:debate|discussion)\b/iu.exec(clause)?.[1];
  if (!count) return;
  if (/^\d+$/u.test(count)) return Number(count);
  const digit = (s: string) => '零一二三四五六七八九'.indexOf(s.replace('两','二'));
  if (count.length === 1 && count !== '十') return digit(count);
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(count);
  if (tens) return (tens[1] ? digit(tens[1]) : 1) * 10 + (tens[2] ? digit(tens[2]) : 0);
}
