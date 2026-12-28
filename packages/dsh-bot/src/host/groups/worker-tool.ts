import { isSpeechReminder, isDispatchReminder, isImplementationReminder, isSuiteReminder } from './suite-reminder.js';
import { isolateSuiteExecution, type AcceptanceSuite } from './acceptance-suite.js';
import { developmentSteps, type Development } from './development.js';
import { reviewChoices, reviewSteps, type ReviewStage } from './open-review.js';
import { ownerOutputs, reviewMatches, repairSteps, type PairedRepair } from './leader-repair.js';
import { planInput } from '../../shared/task-plan.js';
import { refreshPlan, scopedProgress } from './task-plan.js';
import { canCoordinate, supervised } from './supervision.js';
import { recordsEnabled, refineTask } from './task-records.js';
import { taskKind, taskKinds } from '../../shared/task-records.js';
import { registeredTool } from '../data-flow/tool-definition.js';
import { registerGroupUsage } from './tally-usage.js';
import { installWorkerApproval, workerApprovalMatches } from './worker-approval.js';
import en from '../../../locale/en.json' with { type: 'json' };
import { sameBot, type BotKey } from '../../shared/identity.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import { z } from 'zod';
import { OperationError, digest, need } from '../common/operations.js';
import { nativeRelayContent } from '../common/subagent-activation.js';
import { hasJobSource, isWorkspaceChildJobNotice } from '../common/workspace-job-notice.js';
import { GROUP_ROOT_SESSION_PREFIX, type GroupModelSelection } from '../../shared/groups.js';
import type { GroupState } from './state.js';
import type { GroupTurnRunner } from './turn-runner.js';
import { checkSupergroup, reserveSupergroupRequest } from './supergroup-admission.js';
import { developmentCheckPermits, firstBuildPermits, executionWorkerMode, protectWorkerCapabilities, registerWorkerCapability, type GroupWorkerMode } from './worker-capabilities.js';
export interface WorkerBinding {
  /** A reply was requested and actually queued by this specific delivery. */
  waitingForReplyFromDelivery?: string;
  standaloneQuestionId?: string;
  numericFollowupId?: string;
  textOnly?: boolean;
  assignment?: { id:string; ownerId:string; target:string; role?:string };
  coordination?: 'dispatch' | 'review' | 'summary';
  development?: Development;
  structuredReview?: ReviewStage;
  reviewChoice?: typeof reviewChoices[number];
  firstBuildEntry?: string;
  directFunction?: boolean;
  repairEntry?: string;
  repairProof?: import('./worker-capabilities.js').RepairProof;
  buildDirectory?: string;
  verifyDevelopment?: boolean;
  suite?: AcceptanceSuite;
  planAccepted?: boolean;
  repair?: PairedRepair;
  reviewMismatch?: true;
  recipientAliases?: ReadonlyMap<string,string>;
  replyFormat?: import('../../shared/group-reply-format.js').ReplyFormat;
  planRejected?:boolean; turnId: string; deliveryId: string; childId: string; rootId: string; presetId: string; resumeAllowed?: boolean; approvedInputs?: { digest: string; id?: string }[]; followupInputs?: Map<string, { digest: string; id?: string }>; restrictedInputId?: string; modelSelection?: GroupModelSelection; guestQuestion?: true; ownWork?: true; recentActivity?: string; guestIdentity?: { bot: BotKey; revision: number }; audience: BotKey[]; automaticSupergroup?: boolean; isActive?: () => boolean; agent?: Agent }
const bindings = new WeakMap<Agent, WorkerBinding>();
const modes = new WeakMap<WorkerBinding, { mode: GroupWorkerMode; state: GroupState }>();
export const workerReservations = new Map<string, WorkerBinding>();
const workerStates = new Set<GroupState>();
/** Derive the privacy boundary from an exact Host reservation before preset initialization. */
function automaticBinding(agent: Agent, binding: WorkerBinding): boolean {
  return groupWorkerMode(agent, binding) === 'supergroup';
}
export function groupWorkerMode(agent: Agent, binding: WorkerBinding): GroupWorkerMode | undefined {
  if (binding.childId !== agent.session.id || workerReservations.get(binding.childId) !== binding) return;
  for (const state of workerStates) {
    if (state.stopped || state.workers.get(binding.childId) !== binding) continue;
    const turn = state.table('turns').get(binding.turnId), group = turn && state.table('groups').get(turn.group.groupId);
    if (turn && group && group.createdAt === turn.group.groupCreatedAt && group.rootSessionId === binding.rootId) {
      if (binding.restrictedInputId || Boolean(turn.guestQuestion) !== Boolean(binding.guestQuestion)) return;
      return turn.guestQuestion ? 'guest' : turn.memoryStatusOnly ? 'memory' : group.supergroup ? 'supergroup' : 'member';
    }
  }
}
export function getGroupWorkerBinding(agent: Agent) {
  const binding = workerReservations.get(agent.session.id) ?? bindings.get(agent);
  if (!binding || agent.session.header.parentSession !== binding.rootId || agent.session.header.agentPreset !== binding.presetId) return;
  binding.automaticSupergroup = automaticBinding(agent, binding);
  return binding;
}
/** A persisted supergroup marker alone cannot classify an unrelated Agent. */
export const isSupergroupWorker = (agent: Agent): boolean => Boolean(getGroupWorkerBinding(agent)?.automaticSupergroup);
export function isLiveGroupWorker(agent: Agent): boolean {
  const binding = getGroupWorkerBinding(agent);
  return Boolean(binding && binding.agent === agent && workerReservations.get(agent.session.id) === binding && binding.isActive?.());
}
export function liveMemberState(agent: Agent) {
  const binding = getGroupWorkerBinding(agent);
  const policy = binding && modes.get(binding);
  if (binding && (policy?.mode === 'member' || policy?.mode === 'guest') && policy.state.workers.get(agent.session.id) === binding &&
      isLiveGroupWorker(agent) && groupWorkerMode(agent, binding) === policy.mode) return { state: policy.state, binding };
}
export function hasGroupParent(agent: Agent): boolean {
  // A group-root marker can only remove capabilities, never grant them.
  return Boolean(agent.session.header.parentSession?.startsWith(GROUP_ROOT_SESSION_PREFIX) || getGroupWorkerBinding(agent));
}
export function protectGroupWorker(agent: Agent) {
  if (!hasGroupParent(agent)) return;
  protectWorkerCapabilities(agent, () => {
    const binding = getGroupWorkerBinding(agent);
    const policy = binding && modes.get(binding);
    return policy && !policy.state.stopped && workerStates.has(policy.state) && isLiveGroupWorker(agent) ? policy.mode : undefined;
  }, (() => { const binding = getGroupWorkerBinding(agent); return binding && groupWorkerMode(agent, binding); })(),
  name => {
    if (!workerApprovalMatches(agent)) return false;
    // A sibling call may have narrowed the audience while this one was
    // waiting for approval. Recheck on dispatch after persistence as well.
    if (name !== 'web_search' && name !== 'web_fetch') return true;
    const registry = liveMemberState(agent)?.state.registry;
    return !registry?.memoryKernel?.snapshot.forgotten.size || registry.memoryAdmission?.offersToolDuringCleanup(agent, name) === true;
  }, (name, exec) => {
    const binding = getGroupWorkerBinding(agent);
    if (binding?.textOnly) return false;
    if (binding?.repair?.review) return name === 'group_message' && !binding.planAccepted && !binding.planRejected &&
      binding.coordination === 'review' && !binding.followupInputs?.size && !binding.restrictedInputId;
    if (binding?.deliveryId.startsWith('verify:'))
      return ['read','read_image','glob','grep','bot_knowledge_check','bot_task_status'].includes(name);
    const entry = binding?.firstBuildEntry ?? binding?.repairEntry;
    if (binding && entry && !binding.verifyDevelopment)
      return !!binding.buildDirectory && firstBuildPermits(agent,entry,name,exec,binding.buildDirectory,
        !!binding.firstBuildEntry || !!binding.repairProof?.wholeFile,binding.directFunction);
    return !binding?.verifyDevelopment || developmentCheckPermits(agent, name, exec, binding.suite);
  }, () => getGroupWorkerBinding(agent)?.suite, () => {
    const binding = getGroupWorkerBinding(agent);
    return binding?.firstBuildEntry ? binding : binding?.repairProof;
  });
}
function activateWorkerMode(agent: Agent, binding: WorkerBinding, mode: GroupWorkerMode, state: GroupState) {
  // The fresh acceptance child inherits the root's policy before agent/created.
  // Narrow this session only, leaving the original developer and root untouched.
  if (mode === 'member' && binding.verifyDevelopment) {
    if (!binding.suite?.author) setSandboxMode(agent.session, 'read-only');
    if (binding.suite) isolateSuiteExecution(agent,binding.suite);
  }
  modes.set(binding, { mode, state });
  if (!executionWorkerMode(mode)) return;
  installWorkerApproval(agent, () => {
    if (!isLiveGroupWorker(agent) || state.stopped || state.workers.get(binding.childId) !== binding ||
      groupWorkerMode(agent, binding) !== mode) return;
    const rootId = agent.session.header.parentSession; if (!rootId) return;
    const parent = state.ctx.get('agents')?.get(rootId);
    return parent?.id === binding.rootId && parent.session.id === binding.rootId ? parent : undefined;
  });
}
/** Only exact inputs admitted by the group bridge retain the shared label. */
export function isAdmittedGroupInput(agent: Agent, message: import('@deepseek-ai/dsh-llm').UserMessage): boolean {
  const binding = getGroupWorkerBinding(agent);
  if (!binding || !isLiveGroupWorker(agent)) return false;
  if (binding.restrictedInputId)
    return message.id === binding.restrictedInputId && message.source.kind === 'dsh-bot-group-owner-followup' &&
      message.source.turnId === binding.turnId;
  if (message.source.kind === 'dsh-bot-speech-reminder') return isSpeechReminder(binding,message);
  if (message.source.kind === 'dsh-bot-dispatch-reminder') return isDispatchReminder(binding,message);
  if (message.source.kind === 'dsh-bot-repair-reminder' || message.source.kind === 'dsh-bot-build-reminder')
    return isImplementationReminder(binding,message);
  if (message.source.kind === 'dsh-bot-suite-reminder')
    return !!binding.verifyDevelopment && binding.deliveryId === message.source.deliveryId &&
      isSuiteReminder(binding.suite,message);
  // Native steer keeps the user's attribution. It is not an agent relay.
  // Only a dispatched group supplement may extend the current worker's proof.
  if (message.source.kind === 'user') {
    const rpcId = 'rpcId' in message.source && message.source.rpcId;
    const entry = rpcId && binding.followupInputs?.get(rpcId);
    if (!entry || !message.id || binding.guestQuestion || entry.digest !== digest(message.content)) return false;
    entry.id ??= message.id; // The inbox can run before prompt returns its receipt.
    return entry.id === message.id;
  }
  // A long shell call can complete in a later step of this same run. Keep
  // its already-private audience only for the exact native job receipt.
  if (hasJobSource(message)) {
    const live = liveMemberState(agent);
    if (!live || binding.guestQuestion) return false;
    const { state } = live;
    const delivery = state.table('deliveries').get(binding.deliveryId);
    const turn = state.table('turns').get(binding.turnId);
    const readers = state.registry.memoryOutlets?.label(binding.childId).readers;
    return !!turn && !!delivery && delivery.turnId === turn.id && delivery.childSessionId === binding.childId &&
      turn.membershipRevision === state.table('groups').get(turn.group.groupId)?.membershipRevision &&
      !state.cancelledTurns.has(turn.id) && !turn.stoppedMemberIds?.includes(delivery.memberId) &&
      Array.isArray(readers) && readers.length === 1 && !!readers[0] && sameBot(readers[0], delivery.bot) &&
      isWorkspaceChildJobNotice(agent, message);
  }
  if (!message.id || message.source.kind !== 'agent-message' || message.source.form !== 'relay' ||
      message.source.senderSessionId !== binding.rootId || !binding.approvedInputs) return false;
  // DSH may consume the message before the sender gets its receipt. Bind
  // the first exact match once, then require the same ID on later steps.
  const hash = digest(message.content);
  const existing = binding.approvedInputs.find(input => input.id === message.id);
  if (existing) return existing.digest === hash;
  const pending = binding.approvedInputs.find(input => !input.id && input.digest === hash);
  if (!pending) return false;
  pending.id = message.id;
  return true;
}
/** Called only inside the admitted group-input dispatch. Retain the exact
 * native identity for subsequent steps which recheck prior user messages. */
export async function promptGroupFollowup<T extends { messageId: string }>(
  binding: WorkerBinding | undefined, operationId: string, content: readonly import('@deepseek-ai/dsh-llm').ContentBlock[],
  prompt: () => Promise<T>,
): Promise<T> {
  if (!binding) return prompt(); // Legacy activations have no worker reservation.
  binding.followupInputs ??= new Map();
  const entries = binding.followupInputs;
  if (entries.has(operationId)) throw new OperationError('conflict');
  const entry: { digest: string; id?: string } = { digest: digest(content) };
  entries.set(operationId, entry);
  try {
    const receipt = await prompt();
    if (!receipt.messageId || (entry.id && entry.id !== receipt.messageId)) throw new OperationError('conflict');
    entry.id = receipt.messageId;
    return receipt;
  } catch (error) {
    entries.delete(operationId);
    throw error;
  }
}
export function admitGroupInput(binding: WorkerBinding, content: readonly import('@deepseek-ai/dsh-llm').ContentBlock[], sender: Agent) {
  if (sender.id !== binding.rootId || sender.session.id !== binding.rootId || sender.ctx.get('agents')?.get(sender.id) !== sender)
    throw new OperationError('approval-denied');
  const relay = nativeRelayContent(sender, content);
  binding.approvedInputs ??= [];
  binding.approvedInputs.push({ digest: digest(relay) });
}
const definitions = new WeakMap<Agent, { definition: ToolDefinition; live: () => boolean }>();
export function isOwnedGroupTool(agent: Agent, name: string): boolean {
  const owned = definitions.get(agent);
  return name === 'group_message' && Boolean(owned?.live() && registeredTool(agent, name) === owned.definition);
}
export const groupToolInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('skip') }),
  z.strictObject({ action: z.literal('request-expert'), botId: z.string().min(1), question: z.string().trim().min(1).max(8192) }),
  z.strictObject({ action: z.literal('send'), to: z.string().min(1).optional(), targets: z.array(z.string().min(1)).min(1).max(16).optional(), kind: z.enum(['request', 'progress']).optional(), text: z.string().trim().min(1).max(65536),
    replyTo: z.string().min(1).optional(), requestReply: z.boolean().default(false) }),
]);
/** Only a pre-reserved local worker receives the tool; no address is model supplied. */
export function installWorkerTools(state: GroupState, runner: GroupTurnRunner) {
  return state.ctx.effect(() => {
    workerStates.add(state);
    const releases = new Set<() => void>();
    const off = state.ctx.on('agent/created', async ({ agent, source }) => {
      protectGroupWorker(agent);
      const binding = state.workers.get(agent.session.id);
      if (!binding || (source !== 'startup' && !binding.resumeAllowed) || binding.agent || agent.session.header.parentSession !== binding.rootId || agent.session.header.agentPreset !== binding.presetId) return;
      modes.delete(binding);
      binding.agent = agent;
      if (state.table('turns').get(binding.turnId)?.routing) agent.ctx.effect(() => agent.ctx.on('agent/request', async ({ agent: requesting }, next) => {
        if (requesting === agent) await state.queue.run(async () => {
          const turn = state.table('turns').get(binding.turnId);
          if (turn?.routing && state.workers.get(agent.session.id) === binding && binding.isActive?.())
            await state.putTurn({ ...turn, routing: { ...turn.routing, modelRequests: (turn.routing.modelRequests ?? 0) + 1 } });
        });
        return next();
      }, { prepend: true }), 'dsh-bot: ordinary group observed request count');
      const turn = state.table('turns').get(binding.turnId);
      const group = state.table('groups').get(turn?.group.groupId ?? '');
      if (!turn || !group || group.createdAt !== turn.group.groupCreatedAt || group.rootSessionId !== binding.rootId || binding.restrictedInputId) return;
      const delivery = state.table('deliveries').get(binding.deliveryId);
      if (!delivery || Boolean(turn.guestQuestion) !== Boolean(binding.guestQuestion) ||
          (turn.guestQuestion && !sameBot(delivery.ordinal === 1 && turn.guestQuestion.via ? turn.guestQuestion.via.bot : turn.guestQuestion.bot, delivery.bot))) return;
      const bot = await state.bot(delivery.bot);
      const mode = groupWorkerMode(agent, binding);
      if (!mode) return;
      if (turn.guestQuestion || turn.memoryStatusOnly || binding.textOnly) { activateWorkerMode(agent, binding, mode, state); return; }
      if (bot.builtinRole === 'tally' && mode === 'member' && !turn.proactive && !turn.ownerFollowUp)
        registerGroupUsage(state, agent, binding, group, turn, bot);
      if (group?.supergroup) agent.ctx.effect(() => agent.ctx.on('agent/request', async ({ agent: requesting }, next) => {
        if (requesting !== agent || !isLiveGroupWorker(agent)) throw new OperationError('approval-denied');
        await checkSupergroup(state, group);
        await reserveSupergroupRequest(state, group);
        return next();
      }, { prepend: true }), 'dsh-bot: supergroup native request budget');
      if (binding.coordination === 'summary' || binding.verifyDevelopment) {
        activateWorkerMode(agent, binding, mode, state);
        return;
      }
      const planning=supervised(state,turn) && recordsEnabled(state,group);
      if (planning && !binding.structuredReview && !binding.repair?.review && !bot.tools.deny.includes('bot_task_status')) {
        agent.ctx.effect(()=>registerWorkerCapability(agent,defineTool({
          name:'bot_task_status', description:'Read current task phases, prerequisite versions and blockers in your scope. Read only. Never poll.',
          parameters:{},
          output:{schema:{type:'object',additionalProperties:true},render:(_a,v)=>[{type:'text',text:JSON.stringify(v)}]},
          async execute(_args,exec) {
            return state.queue.run(async()=>{
              if (exec.agent!==agent || exec.parent!==undefined || !isLiveGroupWorker(agent) ||
                binding.agent!==agent || state.workers.get(binding.childId)!==binding ||
                state.record(turn.group).membershipRevision!==turn.membershipRevision) throw new OperationError('approval-denied');
              const d=need(state.table('deliveries').get(binding.deliveryId));
              if (d.turnId!==turn.id || d.memberId!==delivery.memberId || d.state!=='running') throw new OperationError('approval-denied');
              const plan=await refreshPlan(state,turn);
              exec.signal.throwIfAborted();
              if (plan.history.some(s=>state.table('turns').get(s.turnId)?.membershipRevision!==turn.membershipRevision))
                throw new OperationError('approval-denied');
              return JSON.parse(JSON.stringify({steps:scopedProgress(plan,d.memberId,d.memberId===turn.leaderMemberId)}));
            });
          },
        })));
      }
      if (turn.leaderMemberId && !canCoordinate(state, turn, delivery)) {
        activateWorkerMode(agent, binding, mode, state);
        return;
      }
      if (bot.tools.deny.includes('group_message') || binding.deliveryId.startsWith('group-handoff:') ||
          binding.deliveryId.startsWith('group-summary:')) { activateWorkerMode(agent, binding, mode, state); return; }
      bindings.set(agent, binding);
      const live = () => binding.agent === agent && !state.stopped && state.workers.get(agent.session.id) === binding &&
        !state.cancelledTurns.has(binding.turnId) && Boolean(binding.isActive?.());
      const onePass = Boolean(binding.recipientAliases && binding.coordination==='dispatch' && !planning);
      const recorder = Boolean(!onePass && !binding.structuredReview && delivery.ordinal === 0 && turn.leaderMemberId && recordsEnabled(state,group) && !turn.replyTo &&
        !turn.proactive && !turn.ownerFollowUp && live());
      const explicit = ownerOutputs(binding.repair?.review);
      const topic = binding.structuredReview?.action;
      const canDecide = topic?.kind === 'followup' && !!binding.structuredReview?.ruling?.evidence;
      const tool = defineTool({
        name: 'group_message',
        description: topic ? en.tools[topic.kind === 'start' ? 'group_message.debate' : 'group_message.followup'] :
          explicit ? en.tools['group_message.confirmExamples'] : binding.repair?.review ? en.tools['group_message.review'] : binding.development ? en.tools['group_message.development'] : binding.repair ? en.tools['group_message.repair'] : turn.leaderMemberId ? (supervised(state, turn)
          ? en.tools['group_message.plan']
          : en.tools['group_message.leader']) + (recorder ? en.tools['group_message.record'] : '') : `${en.tools['group_message.description']}${group?.supergroup ? `\n${en.tools['group_message.expertGuidance']}` : ''}`,
        parameters: topic?.kind === 'start' ? {
          action: { type:'string', required:true, enum:['plan'] },
          blue: { type:'string', required:true, enum:[...topic.members.keys()] },
          red: { type:'string', required:true, enum:[...topic.members.keys()] },
        } : topic ? {
          action: { type:'string', required:true, enum:canDecide ? [...reviewChoices,'followup'] : ['followup'] },
          text: { type:'string', ...(canDecide ? {} : {required:true as const}), description:'Only for followup: one unresolved question for both speakers.' },
        } : onePass ? {
          action: { type:'string', required:true, enum:['send'] },
          kind: { type:'string', required:true, enum:['request'] },
          to: { type:'string', description:'Exact memberId of the assigned specialist. Use one call per distinct task.' },
          targets: { type:'array', items:{type:'string'}, description:'Instead of to, only for identical work by multiple specialists.' },
          text: { type:'string', required:true, description:'Only the task for this recipient. Include all required inputs.' },
        } : binding.development ? {
          action: { type:'string', required:true, enum:['plan'] },
          developer: { type:'string', required:true, enum:[...binding.development.members.keys()] },
          tester: { type:'string', required:true, enum:[...binding.development.members.keys()] },
          text: { type:'string', description:'Optional brief engineering focus. Do not repeat the request.' },
        } : explicit ? {
          action: { type:'string', required:true, enum:['confirm','dispute'] },
        } : binding.repair?.review ? {
          action: { type:'string', required:true, enum:['review','dispute'] }, text: { type:'string' },
        } : binding.repair ? {
          action: { type:'string', required:true, enum:['repair'] }, text: { type:'string', required:true },
        } : { action: { type: 'string', required: true, enum: turn.leaderMemberId ? (['send',...(planning?['plan']:[]),...(recorder?['classify-task']:[])]) : ['send', 'skip', ...(group?.supergroup ? ['request-expert'] : [])] },
          ...(recorder ? {intent:{type:'string' as const,enum:[...taskKinds]}} : {}),
          botId: { type: 'string', description: 'Exact botId from the authorized expert directory; used with action=request-expert.' },
          question: { type: 'string', description: 'Specific task question for that expert, up to 8192 characters; used with action=request-expert.' },
          to: { type: 'string' }, targets: { type: 'array', items: { type: 'string' } }, kind: { type: 'string', enum: turn.leaderMemberId ? ['request'] : ['request', 'progress'] }, text: { type: 'string' }, replyTo: { type: 'string' }, requestReply: { type: 'boolean' } },
        output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        async execute(_args, exec) {
          exec.signal.throwIfAborted();
          if (exec.agent !== agent || exec.parent !== undefined || !live() || !isOwnedGroupTool(agent, exec.name)) throw new OperationError('approval-denied');
          if (topic) {
            if (!planning || binding.planAccepted || binding.reviewChoice || binding.restrictedInputId || binding.followupInputs?.size ||
                binding.structuredReview?.action !== topic || binding.coordination !== (topic.kind === 'start' ? 'dispatch' : 'review'))
              throw new OperationError('approval-denied');
            binding.planRejected = true;
            // A decision is local to this delivery. It never creates a task or
            // publishes the model's prose. The normal output checks still run.
            if (canDecide && binding.structuredReview.ruling?.evidence) {
              const vote = z.strictObject({action:z.enum(reviewChoices),text:z.literal('').optional()}).safeParse(exec.arguments);
              if (vote.success) {
                binding.reviewChoice = vote.data.action;
                binding.planRejected = false;
                return { status:'decided' };
              }
            }
            const args = topic.kind === 'start'
              ? z.strictObject({action:z.literal('plan'),blue:z.string(),red:z.string()}).parse(exec.arguments)
              : z.strictObject({action:z.literal('followup'),text:z.string().trim().min(1).max(512)}).parse(exec.arguments);
            const specs = planInput.parse(reviewSteps(topic,binding.structuredReview.chinese,args));
            const result = await runner.submitPlan(agent,binding,specs,exec.callId,exec.signal);
            binding.planRejected = false;
            binding.planAccepted = true;
            return { status:result.status };
          }
          if (binding.development) {
            if (!planning || binding.planAccepted || binding.followupInputs?.size) throw new OperationError('approval-denied');
            binding.planRejected = true;
            const args = z.strictObject({action:z.literal('plan'),developer:z.string(),tester:z.string(),
              text:z.string().trim().max(512).optional()}).parse(exec.arguments);
            const specs = planInput.parse(developmentSteps(binding.development,args));
            const result = await runner.submitPlan(agent,binding,specs,exec.callId,exec.signal);
            binding.planRejected = false;
            binding.planAccepted = true;
            return JSON.parse(JSON.stringify(result));
          }
          if (binding.repair?.review) {
            // Never reveal the test's answer or use the model's text as an instruction.
            const args = z.strictObject({action:z.literal('review'),text:z.string().max(4096)}).safeParse(exec.arguments);
            let outputs: unknown;
            try {
              if (explicit) {
                if (!z.strictObject({action:z.literal('confirm')}).safeParse(exec.arguments).success ||
                    digest(explicit) !== binding.repair.review.expectedDigest) return {status:'held'};
                outputs = explicit;
              } else if (args.success) outputs = JSON.parse(args.data.text, (_key, value:unknown) => {
                // JSON serialization folds -0 into 0 and non-finite numbers into null.
                if (typeof value === 'number' && (!Number.isSafeInteger(value) || Object.is(value,-0)))
                  throw new TypeError('Unsupported output');
                return value;
              });
            } catch { /* unresolved */ }
            if (!reviewMatches(binding.repair.review,outputs)) {
              // Distinguish an independent disagreement from a missing
              // decision. Never retain the predicted or the tested values.
              if (Array.isArray(outputs) && outputs.length === JSON.parse(binding.repair.review.inputs).length)
                binding.reviewMismatch = true;
              return {status:'held'};
            }
            const specs = planInput.parse(repairSteps(binding.repair,binding.repair.build.criteria));
            const result = await runner.submitPlan(agent,binding,specs,exec.callId,exec.signal);
            binding.planAccepted = true;
            binding.planRejected = false;
            return JSON.parse(JSON.stringify(result));
          }
          if (binding.repair && _args.action !== 'repair') throw new OperationError('approval-denied');
          if (planning && binding.repair && _args.action === 'repair') {
            binding.planRejected = true;
            const args = z.strictObject({action:z.literal('repair'),text:z.string().trim().min(1).max(4000)}).parse(exec.arguments);
            const specs = planInput.parse(repairSteps(binding.repair,args.text));
            const result = await runner.submitPlan(agent,binding,specs,exec.callId,exec.signal);
            binding.planRejected = false;
            binding.planAccepted = true;
            return JSON.parse(JSON.stringify(result));
          }
          if (planning && _args.action==='plan') {
            binding.planRejected=true;
            const args=z.strictObject({action:z.literal('plan'),text:z.string().max(65536)}).parse(exec.arguments);
            // Accept one trailing statement terminator seen in local model output.
            // A second value, script, comment or malformed step still fails validation.
            const specs=planInput.parse(JSON.parse(args.text.trimEnd().replace(/;$/u, '')));
            const result=await runner.submitPlan(agent,binding,specs,exec.callId,exec.signal);
            binding.planRejected=false;
            if (binding.coordination) binding.planAccepted = true;
            return JSON.parse(JSON.stringify(result));
          }
          if (recorder && _args.action==='classify-task') {
            const request=z.strictObject({action:z.literal('classify-task'),intent:taskKind}).parse(exec.arguments);
            return refineTask(state,group,turn.id,request.intent,live);
          }
          if (binding.planRejected) throw new Error('Correct the rejected plan before dispatch.');
          return JSON.parse(JSON.stringify(await runner.groupMessage(agent, binding, groupToolInput.parse(exec.arguments), JSON.stringify([
            agent.session.snapshotEvents().findLast(e => e.type === 'step/start' || e.type === 'turn/start')?.seq,
            exec.rootCallId, exec.callId]), exec.signal)));
        },
      });
      // defineTool validates the wire schema before entering its callback.
      // Consume even a malformed first guess and reject a concurrent second one.
      const definition: ToolDefinition = binding.repair?.review ? {
        ...tool,
        async execute(args,exec) {
          if (exec.agent !== agent || exec.parent !== undefined || !live() || !isOwnedGroupTool(agent,exec.name) ||
              !planning || binding.planAccepted || binding.planRejected || binding.coordination !== 'review' ||
              binding.followupInputs?.size || binding.restrictedInputId) throw new OperationError('approval-denied');
          binding.planRejected = true;
          return tool.execute(args,exec);
        },
      } : tool;
      const release = agent.ctx.effect(() => {
        definitions.set(agent, { definition, live });
        const unregister = registerWorkerCapability(agent, definition);
        const offDirectory = group?.supergroup ? agent.ctx.systemPrompt.context({
          name: 'dsh-bot:supergroup-experts', order: 9055, required: true, interpolate: false,
          text: () => {
            if (!live()) return '';
            const readers = group.supergroup?.readers ?? [];
            const directory = state.registry.directorySnapshot().filter(row => {
              if (row.id === delivery.bot.botId) return false;
              const reader = readers.find(key => key.botId === row.id);
              return reader !== undefined && state.registry.onboardingSnapshot(reader.botId, reader.botCreatedAt) !== undefined;
            }).map(row => ({ id: row.id, name: [...row.name].slice(0, 64).join(''),
              description: [...row.description].slice(0, 160).join('') }));
            return `${en.tools['group_message.expertGuidance']}\n${JSON.stringify({ authorizedExperts: directory })}`;
          },
        }) : () => {};
        return () => { offDirectory(); definitions.delete(agent); bindings.delete(agent); unregister(); releases.delete(release); };
      }, 'dsh-bot: group worker tool');
      releases.add(release);
      activateWorkerMode(agent, binding, mode, state);
    });
    return () => { workerStates.delete(state); off(); for (const release of releases) release(); releases.clear(); };
  }, 'dsh-bot: owned group workers');
}
