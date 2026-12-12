import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { GROUP_ROOT_PRESET, groupMessageAttachment, type GroupRecord, type GroupDelivery } from '../../shared/groups.js';
import type { FlowEnvelope } from '../../shared/managed-flow.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { ownsNativeTool, ownsWorkspaceTool } from '../data-flow/native-policy.js';
import { independentPrivateCleanups } from '../memory/cleanup-scope.js';
import type { MemoryKernel } from '../memory/op-log.js';
import type { StoppedChatStep } from '../memory/stopped-chat.js';
import { isNativeAmbientSource } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { autoExportAllowed } from './context-flow.js';
import { digest } from '../common/operations.js';
import { groupReaders } from './supergroup-admission.js';
import type { GroupState } from './state.js';
import { isAdmittedGroupInput, isOwnedGroupTool, liveMemberState, type WorkerBinding } from './worker-tool.js';

/** The retained root log is never the source. Only a projection created by the
 * group bridge and delivered copies for the current audience are eligible. */
function cleanAudience(state: GroupState, group: GroupRecord, kernel: MemoryKernel, readers: readonly BotKey[], source: string, privateOwner?: BotKey) {
  const current = state.record({ groupId: group.id, groupCreatedAt: group.createdAt });
  const root = state.roots.get(group.id)?.agent;
  if (state.registry.memoryKernel !== kernel || state.stopped || current.archived || current.supergroup || current.state !== 'ready' ||
      !root || root.session.id !== current.rootSessionId || root.session.header.agentPreset !== GROUP_ROOT_PRESET ||
      root.session.header.parentSession || root.session.header.isSeeded || current.rootSessionId !== group.rootSessionId ||
      current.membershipRevision !== group.membershipRevision || !readers.length ||
      !isDeepStrictEqual(groupReaders(state, current), readers) ||
      !independentPrivateCleanups(kernel, new Set(readers.map(r => r.botId)), new Set([current.rootSessionId, source]))) return false;
  const label = kernel.domain.table('flow_sessions').get(source)?.label;
  if (!label || !isDeepStrictEqual(label.readers, privateOwner ? [privateOwner] : readers) || label.sourceVersions.length || label.grants.length ||
      label.originTrust !== 'candidate' || !isDeepStrictEqual(label.restrictions, ['no-egress']) ||
      kernel.domain.table('recall_reads').get(source)) return false;
  for (const [, read] of kernel.domain.table('receipts').entries())
    if (read.sessionId === source && (read.state !== 'read' || read.versionIds.length)) return false;
  return true;
}

/** The child and the eventual result must reference the same admitted projection,
 * including on a delayed owner review after the worker has been released. */
function memberInput(kernel: MemoryKernel, state: GroupState, group: GroupRecord, delivery: GroupDelivery, readers: BotKey[]) {
  const flow = state.registry.memoryOutlets;
  if (!flow || flow.kernel !== kernel || !delivery.inputFlowId || !delivery.inputFlowSessionId || !delivery.childSessionId) return;
  const input = kernel.domain.table('flows').get(delivery.inputFlowId), e = input?.envelope;
  if (!e || !['dispatching', 'delivered'].includes(input.state) || input.grantUse || e.outlet !== 'group-input' ||
      e.binding.target.kind !== 'bot' || !sameBot(e.binding.target.bot, delivery.bot) || !sameBot(e.binding.bot, delivery.bot) ||
      e.binding.invocation !== `${delivery.inputFlowSessionId}/${delivery.id}` || e.binding.epoch !== kernel.epoch ||
      e.binding.userScope !== kernel.scope.scope.id || e.binding.policyRevision !== kernel.policyRevision ||
      !e.label.groupCopies?.length || e.binding.sourceVersions.length || e.binding.sourceRefs.length ||
      e.label.sourceVersions.length || e.label.grants.length || e.label.originTrust !== 'candidate' ||
      !isDeepStrictEqual(e.label.restrictions, ['no-egress']) || !isDeepStrictEqual(e.label.readers, readers)) return;
  const copies = kernel.domain.table('flow_sessions').get(delivery.childSessionId)?.label.groupCopies;
  if (!copies || !e.label.groupCopies.every(id => copies.includes(id))) return;
  flow.checker.checkGroupCopies(copies, { kind: 'group', groupId: group.id, groupCreatedAt: group.createdAt, members: readers });
  return e;
}

// Process-local and content-bound. ManagedOutlets retains the proof only until
// dispatch. Replaying a persisted envelope cannot reconstruct this authority.
export type GroupPermit = { readonly privateResult: boolean };
const permits = new WeakMap<GroupPermit, { kernel: MemoryKernel; envelope: FlowEnvelope; valid: (grant: boolean) => boolean }>();
export function cleanGroupEnvelope(kernel: MemoryKernel, envelope: unknown, permit: GroupPermit, grant: boolean): boolean {
  const proof = permit && permits.get(permit);
  return !!proof && proof.kernel === kernel && isDeepStrictEqual(envelope, proof.envelope) && proof.valid(grant);
}
export function permitGroupEnvelope(state: GroupState, group: GroupRecord, root: Agent, envelope: FlowEnvelope, review?: { id: string; deliveryId: string }) {
  const kernel = state.registry.memoryKernel;
  if (!kernel?.blocked || group.supergroup) return;
  const readers = groupReaders(state, group), { binding, label, outlet } = envelope;
  const source = binding.invocation.split('/')[0], target = binding.target;
  const privateResult = outlet === 'group-result' && !isDeepStrictEqual(label.readers, readers) &&
    isDeepStrictEqual(label.readers, [binding.bot]);
  if (!source || !readers.some(r => sameBot(r, binding.bot)) || binding.sourceVersions.length || binding.sourceRefs.length ||
      label.sourceVersions.length || label.grants.length || (!privateResult && !isDeepStrictEqual(label.readers, readers)) ||
      !isDeepStrictEqual(label.restrictions, ['no-egress']) ||
      (target.kind === 'bot' ? !sameBot(target.bot, binding.bot) || outlet !== 'group-input' :
        target.kind !== 'group' || target.groupId !== group.id || target.groupCreatedAt !== group.createdAt ||
        !isDeepStrictEqual(target.members, readers))) return;
  if (outlet !== 'group-input' && outlet !== 'group-result') return;
  let speaker: { turnId: string; memberId: string } | undefined;
  if (!label.groupCopies?.length || outlet === 'group-result') {
    // Empty projections are reserved for the group's own fresh user input.
    let message: UserMessage;
    try { message = JSON.parse(envelope.content); } catch { return; }
    const origin = message?.source as UserMessage['source'] & { group?: unknown };
    if (!origin || !('group' in origin) || !isDeepStrictEqual(origin.group, { groupId: group.id, groupCreatedAt: group.createdAt })) return;
    if (outlet === 'group-input') {
      if (target.kind !== 'group' || (origin.kind !== 'user' && origin.kind !== 'dsh-bot-group-followup')) return;
    } else if (!label.groupCopies?.length || origin.kind !== 'dsh-bot-group' || origin.childSessionId !== source ||
        !origin.speaker?.bot || !sameBot(origin.speaker.bot, binding.bot)) return;
    else speaker = origin;
  }
  const permit = Object.freeze({ privateResult });
  const hash = review && digest(envelope);
  permits.set(permit, { kernel, envelope: structuredClone(envelope), valid: grant => {
    if (state.roots.get(group.id)?.agent !== root || !cleanAudience(state, group, kernel, readers, source, privateResult ? binding.bot : undefined)) return false;
    if (outlet === 'group-input') return !grant;
    const deliveryId = review?.deliveryId ?? state.workers.get(source)?.deliveryId;
    const delivery = deliveryId && state.table('deliveries').get(deliveryId);
    const turn = delivery && state.table('turns').get(delivery.turnId);
    if (!delivery || !turn || turn.guestQuestion || turn.memoryStatusOnly || turn.proactive || turn.ownerFollowUp ||
        turn.group.groupId !== group.id || turn.group.groupCreatedAt !== group.createdAt || turn.membershipRevision !== group.membershipRevision ||
        state.cancelledTurns.has(turn.id) || turn.stoppedMemberIds?.includes(delivery.memberId) || delivery.childSessionId !== source ||
        !sameBot(delivery.bot, binding.bot) || speaker?.turnId !== turn.id || speaker.memberId !== delivery.memberId ||
        state.registry.botSnapshot(delivery.bot.botId, delivery.bot.botCreatedAt)?.updatedAt !== delivery.botRevision ||
        !memberInput(kernel, state, group, delivery, readers)) return false;
    if (!privateResult) return !grant;
    // A workspace result may only be the exact final response of this delivery.
    // An interim group_message can never release a private tool result.
    if (binding.invocation !== `${source}/${delivery.id}:result`) return false;
    if (!review) return !grant || autoExportAllowed(state, group, delivery.bot);
    const held = kernel.domain.table('flows').get(review.id);
    if (delivery.exportFlowId !== review.id || delivery.reasonCode !== 'export-approval-required') return false;
    return grant ? held?.state === 'cancelled' && held.envelopeDigest === hash
      : held?.state === 'awaiting-approval' && isDeepStrictEqual(held.envelope, envelope);
  } });
  return permit;
}

/** Private workspace tools narrow the label in nativePolicy before execution.
 * The same worker may continue locally but loses public lookup and messaging. */
export function cleanMemberTool(agent: Agent, name: string, localOnly: boolean) {
  return ownsWorkspaceTool(agent, name) || (!localOnly && (isOwnedGroupTool(agent, name) ||
    (name === 'web_search' || name === 'web_fetch') && ownsNativeTool(agent, name)));
}
export function cleanMember(kernel: MemoryKernel, agent: Agent, observed: readonly string[]) {
  const live = liveMemberState(agent), owner = getBotBinding(agent);
  if (!live || !owner || observed.length || agent.session.header.isSeeded !== false || agent.session.header.origin !== 'subagent') return;
  const { state, binding } = live;
  const turn = state.table('turns').get(binding.turnId), delivery = state.table('deliveries').get(binding.deliveryId);
  if (!turn || !delivery || turn.guestQuestion || turn.memoryStatusOnly || turn.proactive || turn.ownerFollowUp ||
      state.cancelledTurns.has(turn.id) || delivery.turnId !== turn.id || delivery.childSessionId !== agent.session.id ||
      !sameBot(delivery.bot, owner) || state.registry.botSnapshot(owner.botId, owner.botCreatedAt)?.updatedAt !== delivery.botRevision ||
      delivery.presetId !== binding.presetId || !delivery.inputFlowId) return;
  const group = state.record(turn.group), readers = binding.audience;
  const label = kernel.domain.table('flow_sessions').get(agent.session.id)?.label;
  const localOnly = !isDeepStrictEqual(label?.readers, readers);
  if (group.membershipRevision !== turn.membershipRevision || group.rootSessionId !== binding.rootId ||
      !cleanAudience(state, group, kernel, readers, agent.session.id, localOnly ? owner : undefined)) return;
  const input = memberInput(kernel, state, group, delivery, readers);
  if (input) return { owner, input, localOnly, binding };
}
// Accept only native attachments from the exact published copies selected for
// this projection. The same file name is insufficient to identify a receipt.
function matchesPrompt(kernel: MemoryKernel, input: FlowEnvelope, message: UserMessage) {
  if (message.source.kind !== 'user' || !isDeepStrictEqual(message.content[0], { type: 'text', text: input.content })) return false;
  if (message.content.length === 1) return true;
  const files = new Map<string, unknown>();
  for (const id of input.label.groupCopies ?? []) {
    const content = kernel.domain.table('flows').get(id)?.envelope?.content;
    if (!content) return false;
    const copy = JSON.parse(content) as UserMessage;
    const origin = copy.source as { kind: string; turnId?: string; rpcId?: string };
    for (const block of copy.content) {
      const file = groupMessageAttachment(block, origin.kind === 'user' && !!origin.turnId && origin.turnId === origin.rpcId);
      if (file) files.set(`${file.type}:${file.attachment.attachmentId}`, file);
    }
  }
  return message.content.length === files.size + 1 && message.content.slice(1).every(block => {
    if (block.type !== 'file' && block.type !== 'image') return false;
    const key = `${block.type}:${block.attachment.attachmentId}`;
    return isDeepStrictEqual(files.get(key), block) && files.delete(key);
  });
}
const starts = new WeakMap<WorkerBinding, { kernel: MemoryKernel; epoch: number; owner: BotKey; first: UserMessage }>();
const steps = new WeakSet<StoppedChatStep>();
export const isMemberStep = (proof: StoppedChatStep) => steps.has(proof);
export function beginMemberStep(kernel: MemoryKernel, agent: Agent, observed: readonly string[],
  messages: readonly UserMessage[], turn: number, step: number): StoppedChatStep | undefined {
  const member = cleanMember(kernel, agent, observed);
  if (!member) return;
  const events = agent.session.snapshotEvents();
  const inputs = messages.filter(m => !isNativeAmbientSource(m.source.kind) && !isWorkingDirectoryNotice(agent, m));
  if (!events.some(e => e.type === 'step/start' || e.surfaceOp)) {
    if (inputs.length !== 1 || !inputs[0] || !matchesPrompt(kernel, member.input, inputs[0])) return;
    starts.set(member.binding, { kernel, epoch: kernel.epoch, owner: member.owner, first: structuredClone(inputs[0]) });
  } else {
    const start = starts.get(member.binding);
    if (!start || start.kernel !== kernel || start.epoch !== kernel.epoch || !sameBot(start.owner, member.owner)) return;
    const received = events.flatMap(e => e.type === 'user/message' && !isNativeAmbientSource(e.data.source.kind) &&
      !isWorkingDirectoryNotice(agent, e.data) ? [e.data] : []);
    if (!isDeepStrictEqual(received[0], start.first) || !received.slice(1).concat(inputs).every(message => isAdmittedGroupInput(agent, message))) return;
    if (!inputs.length) {
      const previous = events.findLast(e => e.surfaceOp || e.type === 'turn/start' || e.type === 'turn/end');
      if (previous?.type !== 'tool/result' || previous.data.turn !== turn || previous.data.step + 1 !== step) return;
    }
  }
  const proof = { owner: member.owner, epoch: kernel.epoch, nextSeq: agent.session.seq, turn, step, workspace: true,
    inputs: new Map(inputs.map(m => [m.id, m])) };
  steps.add(proof);
  return proof;
}
