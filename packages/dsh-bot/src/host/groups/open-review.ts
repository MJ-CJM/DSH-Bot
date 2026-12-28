import { reportsBlocker } from '../../shared/group-report.js';
import { unquotedInstruction } from '../../shared/group-reply-format.js';
import type { GroupMember, GroupMessage, GroupRecord, GroupTurn } from '../../shared/groups.js';
import type { StepRecord, StepSpec } from '../../shared/task-plan.js';
import { OperationError } from '../common/operations.js';
import { planMembers, publishedExcerpts } from './leader-dispatch.js';
import { declinesSpeech, onlyAcknowledges, type SpeakingOrder } from './review-speech.js';
import type { GroupState } from './state.js';
import { supervised } from './supervision.js';
import { recordsEnabled } from './task-records.js';

// Only the owner's self-contained two-sided review selects this restricted
// tool surface. An example, a fixed order or a project review is different.
export function asksForReview(text: string) {
  const q = text.normalize('NFKC').trim();
  if (q.length > 1200 || /[?"“”「」『』@/\\`]|举例|示例|引用|不要|不必|无需|禁止|暂不|取消|文件|代码|项目|仓库|目录|附件|联网|检索|搜索|调用工具|\b(?:example|quote|never|not|file|files|repo|repository|project|code|search|browse|tool|tools)\b/iu.test(q)) return false;
  return /^(?:请)?(?:主持|组织|评审|评估|审议|讨论|辩论)/u.test(q) && /红方/u.test(q) && /蓝方/u.test(q) &&
    /裁决|判决|结论|决策/u.test(q) ||
    /^(?:please )?(?:chair|review|assess|evaluate|debate|discuss|host)\b/iu.test(q) &&
    (/\bred team\b/iu.test(q) && /\bblue team\b/iu.test(q) ||
      /\bred (?:should|challenges?)\b/iu.test(q) && /\bblue (?:should|proposes?)\b/iu.test(q)) && /\b(?:verdict|decision|ruling)\b/iu.test(q);
}

export function reviewTeam(state: GroupState, group: GroupRecord, turn: GroupTurn, owner: GroupMessage | undefined,
  roster: GroupMember[], names: string[]) {
  if (!turn.leaderMemberId || group.supergroup || turn.discussion || turn.replyTo || turn.jointReplyDigest ||
      turn.guestQuestion || turn.proactive || turn.ownerFollowUp || turn.memoryStatusOnly ||
      turn.delegatedEngines?.length || owner?.authorKind !== 'user' || owner.id !== turn.inputMessageId ||
      owner.hasNonText || owner.attachments?.length || !supervised(state,turn) || !recordsEnabled(state,group) ||
      !asksForReview(owner.text)) return;
  return planMembers(group,turn,roster,names);
}

export type ReviewTeam = NonNullable<ReturnType<typeof reviewTeam>>;
export type ReviewAction =
  | { kind:'start'; members: ReadonlyMap<string,string> }
  | { kind:'followup'; blue:string; red:string; number:number };

export type ReviewStage = {
  instructions: string;
  // A counted speaking cue can contain a user-supplied name. Keep it at user level.
  speaking?: 'counted' | 'assigned';
  opening?: SpeakingOrder;
  action?: ReviewAction;
  ruling?: { evidence: string | undefined; limited?: boolean };
  chinese: boolean;
};

export function startReview(team: ReviewTeam, chinese: boolean): ReviewStage {
  return { chinese, action:{ kind:'start',members:team.members },
    instructions: chinese
      ? '你只负责选人。现在调用一次 group_message，action 填 plan。按 Members 中的职责选两个不同的 memberId，blue 填提案人，red 填质疑人。系统会传递原题，不要用文字宣布安排，不要提前裁决。'
      : 'Your only task is to select speakers. Call group_message once now with action=plan. Set blue and red to distinct memberId values from Members by role. The host forwards the motion. Wait for both speeches before ruling. No prose or files.' };
}

export function chairOpening(chinese: boolean, order: SpeakingOrder): ReviewStage {
  return { chinese, opening:order, instructions:chinese
    ? '请为原议题选两到三个评判标准。仅输出用顿号分隔的短语。系统将按顺序安排真实成员发言。不要模拟对话、写发言稿或提前裁决。'
    : 'Choose two or three judging criteria for the original motion. Reply with comma-separated noun phrases only. The host schedules real speakers. No speeches, simulated debate or verdict.' };
}

// Some providers put a marked decision on its own line after the analysis.
// Never treat a sentence mentioning an option, a quote or two conflicting
// labels as the chair's decision. Only an explicitly tagged label may carry
// one short, plain qualifier. Keep it separate from the two actual excerpts.
export function reviewRuling(answer: string) {
  if (reportsBlocker(answer)) return;
  const lines = unquotedInstruction(answer).trim().split(/\r?\n/u);
  let decision: ReturnType<typeof decisionLabel>;
  let explicit = false, qualifier: string | undefined;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim().replace(/^(?:#{1,6}|[-+*])\s+/u,'').replace(/\*\*|__/gu,'').trim();
    if (/^(?:~~~|`{3})/u.test(line)) return;
    const tagged = /^(?:(?:最终)?裁决(?:结果|结论)?|(?:final )?verdict)\s*[:：]\s*(.*)$/iu.exec(line);
    const value = (tagged?.[1] ?? line).trim().replace(/[.。!！]$/u,'');
    const marked = tagged && /^([^（）()]+?)[ \t]*(（[^（）()]+）|\([^（）()]+\))$/u.exec(value);
    const label = decisionLabel(marked?.[1]?.trim() ?? value);
    if (marked?.[2]) {
      const note = marked[2], inner = note.slice(1,-1).trim();
      if (qualifier || !answer.includes(note) || !/^[\p{L}\p{N}\p{M} ，、,-]{2,140}$/u.test(inner) ||
          !/\p{L}/u.test(inner) || /示例|假设|举例|采纳|否决|驳回|暂缓|待定|未定|不通过|拒绝|裁决|证据不足|\b(?:example|sample|maybe|or|not|accept|conditional|reject|defer|verdict)\b/iu.test(inner)) return;
      qualifier = note;
    }
    if (tagged && !label) return;
    if (!label) continue;
    if (decision && decision !== label) return;
    decision = label;
    if (i === 0 || tagged) explicit = true;
  }
  return explicit && decision ? {choice:decision,qualifier} as const : undefined;
}

export const reviewChoices = ['accept','conditional','reject','defer'] as const;

function decisionLabel(s: string) {
  if (/^(?:采纳|accept)$/iu.test(s)) return 'group_message.reviewAccept';
  if (/^(?:(?:有|附)?条件采纳|accept with conditions|conditional)$/iu.test(s)) return 'group_message.reviewConditional';
  if (/^(?:否决|reject)$/iu.test(s)) return 'group_message.reviewReject';
  if (/^(?:证据不足|暂缓|insufficient evidence|defer)$/iu.test(s)) return 'group_message.reviewDefer';
}

function rulingInstruction(chinese: boolean, limited: boolean) {
  const choices = chinese
    ? limited ? '采纳、条件采纳或否决' : '采纳、条件采纳、否决或证据不足'
    : limited ? 'Accept, Conditional or Reject' : 'Accept, Conditional, Reject or Defer';
  return chinese
    ? `裁决时只发一行，格式为「裁决：选项」。依据双方的实际发言选择${choices}。系统会自动附上双方发言作为依据，无需补写文字。`
    : `Choose one verdict from the actual speeches. Reply only with ${choices}. The host will quote both sides as evidence. No other text.`;
}

function reviewEvidence(pair: readonly GroupMessage[]) {
  return pair.length===2 && pair[0]?.id!==pair[1]?.id && pair.every(m=>!declinesSpeech(m.text) && !onlyAcknowledges(m.text))
    ? publishedExcerpts(pair) : undefined;
}

// A counted debate may ask for a decision from an explicit set of options.
// Keep free-form discussions and other requested formats open-ended.
export function fixedRuling(order: NonNullable<GroupTurn['discussion']>, text: string, reports: readonly GroupMessage[]): ReviewStage | undefined {
  if (order.memberIds.length !== 2 || order.rounds*2 !== reports.length) return;
  const chinese = /\p{Script=Han}/u.test(text);
  const request = unquotedInstruction(text);
  if (/示例|举例|不要|不得|禁止|暂不|无需|不做|不作|另附|另写|表格|逐条|\b(?:example|never|not|table|json|instead)\b/iu.test(request)) return;
  const limited = chinese
    ? /蓝方/u.test(request) && /红方/u.test(request) && /(?:裁决|判决)/u.test(request) &&
      /采纳[、，, ]+(?:有|附)?条件采纳(?:或|[、，, ])+否决/u.test(request)
    : /\bblue\b/iu.test(request) && /\bred\b/iu.test(request) && /\bverdict\b/iu.test(request) &&
      /\baccept,\s*accept with conditions,?\s+or reject\b/iu.test(request);
  if (!limited) return;
  const last = reports.some(m=>declinesSpeech(m.text)) ? [] : reports.slice(-2);
  return { chinese, instructions:rulingInstruction(chinese,true), ruling:{ evidence:reviewEvidence(last), limited:true } };
}

// Reserve a second exchange only when the owner explicitly asks for one.
// A conditional request leaves the decision to the chair.
export function oneMoreExchange(motion: string) {
  const request = unquotedInstruction(motion.normalize('NFKC')).trim();
  if (!request || request.length > 1200 || /示例|举例|假设|不要|不必|无需|禁止|[?]|\b(?:example of|not|never)\b/iu.test(request)) return false;
  const order = request.split(/[。！!\n]|[.]\s+/u).find(s=>
    /(?:请|要求|让|必须|务必|还要|还需|需要)(?:再|向|由|请|让|原){0,3}(?:双方|两方|两位发言人)/u.test(s) ||
    /\b(?:ask|require) both (?:sides|speakers|teams)\b/iu.test(s));
  if (!order || /若|如果|如有|如需|分歧时|必要时|视情况|不足时|一旦|除非|可以|可请|\b(?:if|when|unless|may|optionally)\b/iu.test(order)) return false;
  return /(?:补证[1一](?:次|轮)|补充[1一](?:次|轮|份)(?:具体|实际|可验证的)?(?:证据|论据|案例)).{0,28}(?:再|后|然后|才).{0,12}(?:裁决|判决|决策|结论)/u.test(order) ||
    /\b(?:again|one (?:more|additional) (?:round|example|piece of evidence))\b.{0,72}\b(?:before|then)\b.{0,28}\b(?:verdict|ruling|decision|decide)\b/iu.test(order);
}

// The chair decides whether more evidence is needed. Keep the original
// speakers and reserve their two responses and the next chair turn.
export function reviewCheckpoint(team: ReviewTeam, steps: readonly Pick<StepRecord,'state'|'output'|'key'|'to'>[], slots: number, chinese: boolean, reports: readonly GroupMessage[] = [], motion = ''): ReviewStage {
  const blue = steps[0]?.to, red = steps[1]?.to;
  const active = new Set(team.members.values());
  const paired = !!blue && !!red && blue !== red && active.has(blue) && active.has(red) &&
    steps.length % 2 === 0 &&
    steps.every((s,i) => s.state === 'submitted' && s.output && s.to === (i%2 ? red : blue) &&
      s.key === `${i%2 ? 'red' : 'blue'}-${Math.floor(i/2)+1}`);
  const once = oneMoreExchange(motion);
  const owed = once && steps.length===2;
  const participating = paired && !reports.some(m=>declinesSpeech(m.text));
  const action = participating && (!once || owed) && steps.length < 64 && slots >= 3 ? {kind:'followup' as const, blue, red, number:steps.length/2+1} : undefined;
  const recent = steps.slice(-2);
  const pair = recent.flatMap(s => reports.filter(m => s.output === m.id));
  const ruling = { evidence:participating && !owed ? reviewEvidence(pair) : undefined };
  const choice = chinese
    ? '你是裁判。现在调用一次 group_message 完成裁决。action 选 accept（采纳）、conditional（条件采纳）、reject（否决）或 defer（证据不足），不填 text。仅当关键分歧需要双方补证时，选 followup，text 填共同问题。无需用户再确认。'
    : 'You are the judge. Call group_message once now. Choose action accept, conditional, reject or defer, without text. Only for a specific unresolved disagreement choose followup with a question in text. Do not wait for the user.';
  const missing = chinese
    ? '有成员只作了预告或未提供论据，不能裁决。请立即调用 group_message，action 为 followup，text 要求双方给出可以检验的具体案例及后果。'
    : 'At least one speaker gave no argument. Do not issue a verdict. Call group_message now with action=followup and text asking both speakers for a concrete example and consequence.';
  const supplement = chinese
    ? '用户要求在裁决前向原双方再补证一次。现在只调用一次 group_message，action 为 followup，text 填用户指定的共同补证问题。不能裁决。'
    : 'The owner requires one more exchange before the ruling. Call group_message now with action=followup. Put the requested evidence question for both original speakers in text. No verdict yet.';
  const exhausted = chinese
    ? '缺少必要发言且未获准继续，请以 [BLOCKED] 开头说明。'
    : 'Required evidence is missing and no further exchange is allowed. Start with [BLOCKED].';
  const instructions = action ? owed ? supplement : ruling.evidence ? choice : missing
    : ruling.evidence ? rulingInstruction(chinese,false) : exhausted;
  return { chinese, action, ruling, instructions };
}

export function reviewSpeech(chinese: boolean, red: boolean): ReviewStage {
  const task = chinese
    ? red ? '红方任务是验证方案。针对上一条方案设计边界测试，写清假设、潜在失效、后果和防范措施。不要给蓝方添加引文、条件或门槛。'
      : '蓝方任务是设计方案。说明具体建议、可验证的收益、试点范围和退出条件。未知数据请说明如何测量，不代填数字。'
    : red ? 'Red task: design a boundary test for the proposal. Challenge an actual proposal, with a consequence and safeguard. Never invent quotes or thresholds.'
      : 'Blue task: propose a plan. Give one hypothetical example of its benefits, scope and stop criteria.';
  return { chinese, speaking:'assigned', instructions: task + (chinese
    ? '有补证问题时优先回答。沿用题面或指定语言，只发一段简短正文，直接给出论据。区分假设与事实，不编造数字或代替他人发言。'
    : 'Answer any follow-up first. One short paragraph only. Propose a way to measure unknowns instead of guessing figures. No preamble, promise to respond, role labels, verdicts, files or links.') };
}

export function reviewSteps(action: ReviewAction, chinese: boolean, args: {blue:string;red:string}|{text:string}): StepSpec[] {
  const first = action.kind === 'start';
  const blue = first && 'blue' in args ? action.members.get(args.blue) : !first && 'text' in args ? action.blue : undefined;
  const red = first && 'red' in args ? action.members.get(args.red) : !first && 'text' in args ? action.red : undefined;
  if (!blue || !red || blue === red) throw new OperationError('invalid');
  const number = first ? 1 : action.number;
  const focus = 'text' in args ? ` ${args.text}` : '';
  const proposal = chinese ? '蓝方：针对原议题给出方案、依据与适用边界。' : 'Blue team: defend the proposal with evidence and limits.';
  const challenge = chinese ? '红方：回应蓝方刚才的方案，用具体案例检验风险和边界。' : 'Red team: test the preceding proposal with a concrete counterexample.';
  const criteria = chinese ? '简短发言，注明假设，区分建议与已证事实。' : 'Be concise. Distinguish assumptions from verified facts.';
  return [
    { key:`blue-${number}`,to:blue,text:proposal+focus,criteria,independent:false,after:first?[]:[`red-${number-1}`] },
    { key:`red-${number}`,to:red,text:challenge+focus,criteria,independent:false,after:[`blue-${number}`] },
  ];
}
