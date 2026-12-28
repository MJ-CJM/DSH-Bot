import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { reportsBlocker } from '../../shared/group-report.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { digest } from '../common/operations.js';
import type { AcceptanceSuite } from './acceptance-suite.js';
import { declinesSpeech, onlyAcknowledges } from './review-speech.js';
import type { WorkerBinding } from './worker-tool.js';

// This fixed notice belongs to one live suite. Never classify its source as
// generally trusted ambient text or admit a copy from another delivery.
const notices = new WeakMap<AcceptanceSuite,UserMessage>();
const implementationNotices = new WeakMap<WorkerBinding,{file:string;message:UserMessage}>();
const speechNotices = new WeakMap<WorkerBinding,{stage:WorkerBinding['structuredReview'];message:UserMessage}>();
export function isSpeechReminder(binding: WorkerBinding, input: UserMessage) {
  const notice = speechNotices.get(binding);
  return !!notice && notice.stage===binding.structuredReview && !!notice.stage?.speaking &&
    binding.coordination==='summary' && input.source?.kind==='dsh-bot-speech-reminder' &&
    input.source.deliveryId===binding.deliveryId && isDeepStrictEqual(notice.message,input);
}
function dispatchDirectory(binding: WorkerBinding) {
  const stage = binding.structuredReview;
  return !stage ? binding.recipientAliases : stage.action?.kind==='start' ? stage.action.members : undefined;
}
const dispatchNotices = new WeakMap<WorkerBinding,{directory:ReadonlyMap<string,string>;stage:WorkerBinding['structuredReview'];message:UserMessage}>();
export function isDispatchReminder(binding: WorkerBinding, input: UserMessage) {
  const notice = dispatchNotices.get(binding);
  return !!notice && notice.stage===binding.structuredReview && notice.directory===dispatchDirectory(binding) &&
    binding.coordination==='dispatch' &&
    input.source?.kind==='dsh-bot-dispatch-reminder' && binding.deliveryId===input.source.deliveryId &&
    isDeepStrictEqual(notice.message,input);
}
export function isImplementationReminder(binding: WorkerBinding, input: UserMessage) {
  const notice = implementationNotices.get(binding);
  if (!notice || !!binding.firstBuildEntry === !!binding.repairEntry) return false;
  return notice.file === (binding.firstBuildEntry ?? binding.repairEntry) &&
    input.source?.kind === (binding.firstBuildEntry ? 'dsh-bot-build-reminder' : 'dsh-bot-repair-reminder') &&
    binding.deliveryId === input.source.deliveryId && isDeepStrictEqual(notice.message,input);
}
export function isSuiteReminder(suite: AcceptanceSuite | undefined, input: UserMessage) {
  return !!suite && input.source?.kind === 'dsh-bot-suite-reminder' &&
    isDeepStrictEqual(notices.get(suite),input);
}

// Only a text-only response before any attempt to run the pinned test may
// be redirected. An approval, refusal, pending call or unknown input ends it.
export function missingSuiteCall(events: readonly SessionEvent[], turn: number, binding: WorkerBinding) {
  const suite = binding.suite;
  return !!binding.verifyDevelopment && !!suite?.version && !suite.finished && !notices.has(suite) &&
    stoppedBeforeTool(events,turn,binding,suite.author);
}

// Only a test author may already have written the pinned suite. Any tool
// attempt rules out a reminder for a developer or a dispatcher.
function stoppedBeforeTool(events: readonly SessionEvent[], turn: number, binding: WorkerBinding, author = false, coordination?: 'dispatch' | 'summary') {
  const dispatch = coordination==='dispatch';
  const proof = binding.approvedInputs?.[0];
  if (binding.coordination !== coordination || binding.followupInputs?.size || binding.restrictedInputId ||
      binding.guestQuestion || binding.automaticSupergroup || binding.resumeAllowed ||
      !proof?.id || binding.approvedInputs?.length !== 1) return false;
  const start = events.findLastIndex(e=>e.type==='turn/start' || e.type==='turn/end');
  const boundary = events[start];
  if (boundary?.type!=='turn/start' || boundary.data.turn!==turn) return false;
  let admitted = false, text = '', wrote = false;
  for (const e of events.slice(start+1)) {
    if (e.type==='user/message' && !isNativeAmbientMessage(e.data)) {
      if (admitted || e.data.id!==proof.id || e.data.source.kind!=='agent-message' ||
          e.data.source.form!=='relay' || e.data.source.senderSessionId!==binding.rootId ||
          digest(e.data.content)!==proof.digest) return false;
      admitted = true;
    }
    if (e.type==='approval/asked' || e.type==='approval/decided') return false;
    if (e.type==='assistant/message') {
      if (!admitted || (coordination && text)) return false;
      text = '';
      for (const c of e.data.message.content) {
        if (c.type==='tool-call' && (!author || !['write','read'].includes(c.name))) return false;
        if (c.type==='text') text += c.text;
        else if (coordination && c.type!=='reasoning') return false;
      }
      if (coordination==='summary' && (!onlyAcknowledges(text) || declinesSpeech(text) || /[?？]|拒绝|不行|不愿|不准|停下|\b(?:stop|refuse|decline|wait)\b/iu.test(text))) return false;
      if (dispatch && (reportsBlocker(text) || /[?？]|请示|确认|等候|等待|授权|审批|批准|权限|禁止|无法|不允许|不能|拒绝|暂不|不要|无需|不必|不派|不分派|\b(?:no|not|never|stop|refus\w*|deny|declin\w*|cannot|blocked|unable|approval|permission|confirm|wait|can't|won't)\b/iu.test(text))) return false;
    }
    if (e.type==='tool/call') {
      if (!author || !['write','read'].includes(e.data.name)) return false;
      if (e.data.name==='write') wrote=true;
    }
    if (e.type==='tool/result' && (!author || e.data.message.isError)) return false;
  }
  if (dispatch && binding.structuredReview?.action?.kind==='start' &&
      !/(?:评审|主持|安排|红方|蓝方|发言人|group_message|\b(?:red|blue|chair|speakers?|debate|panel)\b)/iu.test(text)) return false;
  if (dispatch && binding.structuredReview?.action?.kind!=='start' && !/(?:委派|派发|分派|交给|分工|指派|分配|派单|安排|group_message|\b(?:assign|delegat|dispatch)\w*)/iu.test(text)) return false;
  return admitted && (!author || wrote) && !!text.trim() && !reportsBlocker(text) &&
    !/拒绝|无权|无法|禁止|权限不足|需要授权|未授权|不能|请确认|暂不|请批准|等待审批|有争议|预期有误|\b(?:refused|denied|blocked|forbidden|cannot|unable|dispute|declined|approval|permission|can't)\b/iu.test(text);
}

// A truncated argument may be completed once by its original speaker
// within the same live native turn. Never add a seat, vote or tool call.
export function registerSpeechReminder(agent: Agent, binding: WorkerBinding, live: ()=>boolean) {
  const stage = binding.structuredReview, delivery = binding.deliveryId;
  return agent.ctx.on('agent/turn-stopping',event=>{
    if (!stage?.speaking || stage!==binding.structuredReview || stage.action || stage.ruling || stage.opening ||
        delivery!==binding.deliveryId || binding.development || binding.repair || binding.suite || binding.verifyDevelopment ||
        binding.planAccepted || binding.planRejected || binding.waitingForReplyFromDelivery ||
        event.agent!==agent || event.signal.aborted || !live() || typeof agent.steer!=='function' ||
        speechNotices.has(binding) || !stoppedBeforeTool(agent.session.snapshotEvents(),event.turn,binding,false,'summary')) return;
    const text = stage.chinese
      ? '上一条回复未提供论据。请只完成原议题中分给你的一次发言，给出具体主张或反例并说明后果。无法完成时以 [BLOCKED] 开头。'
      : 'Your last response had no argument. Give only your assigned speech on the original motion, with a concrete claim or counterexample and a consequence. If blocked start with [BLOCKED].';
    const message = createUserMessage({source:{kind:'dsh-bot-speech-reminder',deliveryId:delivery},content:[{type:'text',text}]});
    speechNotices.set(binding,{stage,message});
    agent.steer(message);
  });
}

// A leader may narrate an explicit assignment or a speaker selection.
// Give that same live model a single opportunity to use the native tool.
// Never turn its text into recipients, task arguments or authorization.
export function registerDispatchReminder(agent: Agent, binding: WorkerBinding, live: ()=>boolean) {
  const directory = dispatchDirectory(binding), delivery = binding.deliveryId, stage = binding.structuredReview;
  return agent.ctx.on('agent/turn-stopping',event=>{
    if (!directory?.size || directory!==dispatchDirectory(binding) || stage!==binding.structuredReview || delivery!==binding.deliveryId ||
        binding.development || binding.repair || binding.suite || binding.verifyDevelopment ||
        binding.planAccepted || binding.planRejected || binding.waitingForReplyFromDelivery ||
        event.agent!==agent || event.signal.aborted || !live() || typeof agent.steer!=='function' ||
        dispatchNotices.has(binding) || !stoppedBeforeTool(agent.session.snapshotEvents(),event.turn,binding,false,'dispatch')) return;
    const text = stage?.action?.kind==='start' ? stage.chinese
      ? '还未选择发言人。现在调用 group_message，action 填 plan，blue 和 red 分别填两个不同的 memberId。只调用一次。受阻请以 [BLOCKED] 开头说明。'
      : 'No speakers have been selected. Call group_message once now with action=plan and two distinct memberId values for blue and red. If blocked start with [BLOCKED].'
      : 'No assignment was sent. Call group_message now for each requested task. Use action=send, kind=request, to=the exact memberId and text=only that member’s task. Do not narrate or repeat assignments. If blocked, say why and stop.';
    const message = createUserMessage({source:{kind:'dsh-bot-dispatch-reminder',deliveryId:delivery},content:[{type:'text',text}]});
    dispatchNotices.set(binding,{directory,stage,message});
    agent.steer(message);
  });
}

// A report such as “已写入” can arrive without a single tool call. Keep
// the same worker and native turn. Do not infer an action from its answer.
export function registerImplementationReminder(agent: Agent, binding: WorkerBinding, live: ()=>boolean) {
  const {firstBuildEntry,repairEntry,deliveryId} = binding;
  const file = firstBuildEntry ?? repairEntry;
  return agent.ctx.on('agent/turn-stopping',event=>{
    if (!file || !!firstBuildEntry === !!repairEntry || deliveryId !== binding.deliveryId ||
        firstBuildEntry !== binding.firstBuildEntry || repairEntry !== binding.repairEntry ||
        binding.suite || binding.verifyDevelopment || binding.repair || binding.planRejected ||
        event.agent!==agent || event.signal.aborted || !live() || typeof agent.steer!=='function' ||
        implementationNotices.has(binding) || !stoppedBeforeTool(agent.session.snapshotEvents(),event.turn,binding)) return;
    const message = createUserMessage({
      source:firstBuildEntry ? {kind:'dsh-bot-build-reminder',deliveryId} : {kind:'dsh-bot-repair-reminder',deliveryId},
      content:[{type:'text',text:firstBuildEntry
        ? 'No tool was called. The file is missing. Call write now with the assigned file_path and the complete implementation in content. Only report success after the tool succeeds. If blocked, respond [BLOCKED]. Never write tests.'
        : 'No tool was called for this repair. Use the read tool on the assigned implementation first. Check the failed case against the user request. If blocked or in disagreement, respond [BLOCKED] with evidence. Do not edit tests.'}]});
    implementationNotices.set(binding,{file,message});
    agent.steer(message);
  });
}

export function registerSuiteReminder(agent: Agent, binding: WorkerBinding, live: ()=>boolean, canAuthor = false) {
  const suite = binding.suite;
  return agent.ctx.on('agent/turn-stopping',event=>{
    if (!suite || suite!==binding.suite || event.agent!==agent || event.signal.aborted ||
        !live() || typeof agent.steer!=='function' || !binding.verifyDevelopment || suite.finished || notices.has(suite)) return;
    const events=agent.session.snapshotEvents();
    // A fresh author can end the turn by describing tests before writing
    // anything. Keep a single reminder budget for the whole attempt. A
    // refused or malformed write is never an invitation to try it again.
    const start = canAuthor && suite.author && suite.startedEmpty === true && !suite.version;
    if (!(start ? stoppedBeforeTool(events,event.turn,binding) : missingSuiteCall(events,event.turn,binding))) return;
    // Steering requests a normal model step. It never launches a shell or
    // authors a call. Native sandbox, suite hash and approval checks still apply.
    const zh=/\p{Script=Han}/u.test(suite.request??'');
    const retest = !suite.author && !!suite.version;
    const text = start ? zh
      ? `还没有写入测试。请现在调用 write 工具，file_path 为 ./${suite.file}，content 为你按原需求编写的完整测试。成功后再执行 ${suite.command}。不要只描述计划。若受阻，请回答 [BLOCKED]。`
      : `No tests were written. Call write now with file_path ./${suite.file} and your complete independent tests in content. Only after success run ${suite.command}. Do not narrate a plan. If blocked report [BLOCKED].`
      : zh
      ? `${retest ? '复测开始时已核对实现文件并确认原测试文件未变。请按当前项目状态复测，不要按最初的描述推断目录为空。' : ''}本轮没有执行记录。现在只调用 bash 工具，command 为 ${suite.command}。不要写成代码块。若工具不可用，请回答 [BLOCKED]。`
      : `${retest ? 'At retest start the implementation was present and the original tests matched. Use the current workspace state. ' : ''}No execution was recorded. Call the bash tool now with command ${suite.command}. Do not print a code block. If unavailable, report [BLOCKED].`;
    const message = createUserMessage({source:{kind:'dsh-bot-suite-reminder',deliveryId:binding.deliveryId},
      content:[{type:'text',text}]});
    notices.set(suite,message);
    agent.steer(message);
  });
}
