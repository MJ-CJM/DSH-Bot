import { activeRelayApproval } from './relay-approval.js';
import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { GROUP_ROOT_PRESET, groupMessageAttachment, type GroupRecord, type GroupDelivery, type GroupTurn } from '../../shared/groups.js';
import type { FlowEnvelope } from '../../shared/managed-flow.js';
import type { EgressTarget } from '../../shared/data-flow.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { mergeLabels } from '../data-flow/labels.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { ownsNativeTool, ownsWorkspaceTool } from '../data-flow/native-policy.js';
import { independentPrivateCleanups } from '../memory/cleanup-scope.js';
import { verifyGroupReads } from '../memory/group-reads.js';
import { ownsWorkerCapability } from './worker-capabilities.js';
import type { MemoryKernel } from '../memory/op-log.js';
import type { StoppedChatStep } from '../memory/stopped-chat.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { autoExportAllowed } from './context-flow.js';
import { digest, need, OperationError } from '../common/operations.js';
import { guestContext, guestDeliveryKey, guestProjectionId } from './guest-question.js';
import { assertRelayMember, readRelayAnswer } from './relay-answer.js';
import { groupReaders } from './supergroup-admission.js';
import type { GroupState } from './state.js';
import { isAdmittedGroupInput, isOwnedGroupTool, liveMemberState, type WorkerBinding } from './worker-tool.js';

// The member's persisted group projection intentionally excludes the guest's
// answer. Bind the exact combined native prompt without saving a second copy.
const relayPrompts = new WeakMap<WorkerBinding, { flowId: string; hash: string }>();
export function bindRelayPrompt(binding: WorkerBinding, flowId: string, text: string) {
  relayPrompts.set(binding, { flowId, hash: digest(text) });
}

/** The retained root log is never the source. Only a projection created by the
 * group bridge and delivered copies for the current audience are eligible. */
function cleanAudience(state: GroupState, group: GroupRecord, kernel: MemoryKernel, readers: readonly BotKey[], source: string,
  { privateOwner, guest, worker, observed, result, recoveredWorker }: { privateOwner?: BotKey | 'approved-relay'; guest?: BotKey;
    recoveredWorker?: boolean; worker?: BotKey; observed?: readonly string[]; result?: FlowEnvelope } = {}) {
  const current = state.record({ groupId: group.id, groupCreatedAt: group.createdAt });
  const audience = guest ? [...readers, guest] : readers;
  const root = state.roots.get(group.id)?.agent;
  if (state.registry.memoryKernel !== kernel || state.stopped || current.archived || current.supergroup || current.state !== 'ready' ||
      !root || root.session.id !== current.rootSessionId || root.session.header.agentPreset !== GROUP_ROOT_PRESET ||
      root.session.header.parentSession || root.session.header.isSeeded || current.rootSessionId !== group.rootSessionId ||
      current.membershipRevision !== group.membershipRevision || !readers.length ||
      !isDeepStrictEqual(groupReaders(state, current), readers)) return false;
  // A passive reader's stopped private memory is not an input to a fresh member.
  // Keep the exact audience, copy hashes and read receipts for every delivery.
  const owners = recoveredWorker && worker ? [worker] : audience;
  const cleanup = independentPrivateCleanups(kernel, new Set(owners.map(r => r.botId)), new Set([current.rootSessionId, source]));
  const input = kernel.domain.table('flow_sessions').get(source)?.label;
  if (!cleanup || !input || input.grants.length || (!worker && input.sourceVersions.length) ||
      !verifyGroupReads(kernel, cleanup, source, worker, input.sourceVersions, observed)) return false;
  const label = worker ? state.registry.memoryOutlets?.label(source) : input;
  const expected = privateOwner === 'approved-relay' ? [] : privateOwner ? [privateOwner] : audience;
  if (!label || !isDeepStrictEqual(label.readers, expected) || label.grants.length ||
      (result && !isDeepStrictEqual(result.label, label)) ||
      (guest && label.groupCopies?.length) ||
      label.originTrust !== 'candidate' || !isDeepStrictEqual(label.restrictions, ['no-egress']) ||
      kernel.domain.table('recall_reads').get(source)) return false;
  return cleanup;
}

/** A guest has no right to the member transcript. Rebuild just the addressed
 * question from the exact human input on every admission and dispatch. */
function guestInput(state: GroupState, group: GroupRecord, kernel: MemoryKernel, readers: BotKey[],
  delivery: GroupDelivery, e: FlowEnvelope) {
  const root = state.roots.get(group.id)?.agent, turn = state.table('turns').get(delivery.turnId);
  if (!root || !turn?.guestQuestion || turn.state === 'cancelled' || state.cancelledTurns.has(turn.id) ||
      turn.stoppedMemberIds?.includes(delivery.memberId) || turn.group.groupId !== group.id ||
      turn.group.groupCreatedAt !== group.createdAt || readers.some(bot => sameBot(bot, delivery.bot)) ||
      state.registry.botSnapshot(delivery.bot.botId, delivery.bot.botCreatedAt)?.updatedAt !== delivery.botRevision ||
      e.outlet !== 'group-input' || e.binding.target.kind !== 'bot' || !sameBot(e.binding.target.bot, delivery.bot) ||
      !sameBot(e.binding.bot, delivery.bot) || e.label.groupCopies?.length || e.label.grants.length ||
      e.binding.sourceVersions.length || e.binding.sourceRefs.length || e.label.sourceVersions.length ||
      !isDeepStrictEqual(e.label.readers, [...readers, delivery.bot]) || e.label.originTrust !== 'candidate' ||
      !isDeepStrictEqual(e.label.restrictions, ['no-egress'])) return false;
  if (turn.guestQuestion.via) assertRelayMember(state, turn);
  const { text } = guestContext(state, group, root, turn, delivery);
  const source = guestProjectionId(turn, text);
  return e.content === text && e.binding.invocation === `${source}/${delivery.id}` &&
    !!cleanAudience(state, group, kernel, readers, source, { guest: delivery.bot });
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
      e.binding.sourceVersions.length || e.binding.sourceRefs.length || e.label.sourceVersions.length ||
      e.label.grants.length || e.label.originTrust !== 'candidate' || !isDeepStrictEqual(e.label.restrictions, ['no-egress'])) return;
  const turn = state.table('turns').get(delivery.turnId);
  const worker = kernel.domain.table('flow_sessions').get(delivery.childSessionId)?.label;
  if (!worker || (worker.sourceVersions.length && !(turn?.guestQuestion?.via && delivery.ordinal === 1))) return;
  if (turn?.guestQuestion) {
    if (delivery.ordinal === 0) return guestInput(state, group, kernel, readers, delivery, e) ? e : undefined;
    if (!turn.guestQuestion.via || delivery.ordinal !== 1) return;
    const answer = readRelayAnswer(state, group, turn, delivery);
    if (!isDeepStrictEqual(worker.sourceVersions, answer.label.sourceVersions)) return;
    // A one-off guest → member disclosure does not make the guest's private
    // answer group-readable. Keep the empty intersection, and prove its two
    // exact inputs on every step and again when the member's draft is reviewed.
    const privateAnswer = isDeepStrictEqual(answer.label.readers, [turn.guestQuestion.bot]);
    if (worker?.readers.length === 0 || privateAnswer) {
      if (!privateAnswer || !flow.get(answer.id).grantUse ||
          !isDeepStrictEqual(worker, mergeLabels(e.label, answer.label))) return;
    }
  }
  if (!e.label.groupCopies?.length || !isDeepStrictEqual(e.label.readers, readers)) return;
  const copies = kernel.domain.table('flow_sessions').get(delivery.childSessionId)?.label.groupCopies;
  if (!copies || !e.label.groupCopies.every(id => copies.includes(id))) return;
  flow.checker.checkGroupCopies(copies, { kind: 'group', groupId: group.id, groupCreatedAt: group.createdAt, members: readers });
  return e;
}

// Process-local and content-bound. ManagedOutlets retains the proof only until
// dispatch. Replaying a persisted envelope cannot reconstruct this authority.
export type GroupPermit = { readonly privateResult: boolean };
const permits = new WeakMap<GroupPermit, { kernel: MemoryKernel; envelope: FlowEnvelope; valid: (grant: boolean) => boolean }>();
export function permitGuestInput(state: GroupState, group: GroupRecord, root: Agent, envelope: FlowEnvelope, deliveryId: string) {
  const kernel = state.registry.memoryKernel;
  if (!kernel?.blocked || group.supergroup) return;
  const readers = groupReaders(state, group), permit = Object.freeze({ privateResult: false });
  permits.set(permit, { kernel, envelope: structuredClone(envelope), valid: grant => {
    const d = state.table('deliveries').get(deliveryId);
    return !grant && state.roots.get(group.id)?.agent === root && d?.state === 'starting' &&
      guestInput(state, group, kernel, readers, d, envelope);
  } });
  return permit;
}
export function cleanGroupEnvelope(kernel: MemoryKernel, envelope: unknown, permit: GroupPermit, grant: boolean): boolean {
  const proof = permit && permits.get(permit);
  return !!proof && proof.kernel === kernel && isDeepStrictEqual(envelope, proof.envelope) && proof.valid(grant);
}

/** The messaging bridge has already built both display copies of a fixed receipt.
 * Bind this one envelope, never the relay's text, a private Agent or a delegate. */
export function permitRelayMarker(state: GroupState, group: GroupRecord, envelope: FlowEnvelope,
  source: string, invocation: string, readers: BotKey[], current: () => boolean) {
  const kernel = state.registry.memoryKernel;
  if (!kernel?.blocked || envelope.outlet !== 'message' || envelope.binding.invocation !== `${source}/${invocation}` ||
      envelope.binding.sourceRefs.length || envelope.binding.sourceVersions.length ||
      !isDeepStrictEqual(envelope.label, { readers, originTrust: 'candidate', restrictions: [], sourceVersions: [], grants: [] })) return;
  const permit = Object.freeze({ privateResult: false });
  permits.set(permit, { kernel, envelope: structuredClone(envelope), valid: grant =>
    !grant && state.registry.memoryKernel === kernel && current() &&
    !kernel.domain.table('recall_reads').get(source) &&
    !!independentPrivateCleanups(kernel, new Set(readers.map(key => key.botId)), new Set([group.rootSessionId, source])) });
  return permit;
}
/** Recheck persisted facts without requiring a live worker or native root.
 * Recovery and the owner UI both run synchronously after this check. */
export function assertRelayHistory(state: GroupState, group: GroupRecord, turn: GroupTurn,
  first: GroupDelivery, member?: GroupDelivery) {
  const via = assertRelayMember(state, turn), guest = need(turn.guestQuestion);
  // An upgrade may interrupt a reply after the handoff. Keep the delivered
  // parts readable without resuming work or overriding an explicit stop.
  const unloaded = [first, member].some(d => d?.state === 'cancelled' && d.reasonCode === 'host-unloaded' && d.acceptedAt !== undefined);
  if (group.id !== turn.group.groupId || group.createdAt !== turn.group.groupCreatedAt || group.state !== 'ready' ||
      group.supergroup || group.archived || (turn.state === 'cancelled' && !unloaded) || turn.membershipRevision !== group.membershipRevision ||
      state.members(group).some(m => m.removedAt === undefined && sameBot(m.bot, guest.bot)) ||
      first.id !== turn.id + ':0' || first.turnId !== turn.id || first.ordinal !== 0 || !sameBot(first.bot, guest.bot) ||
      first.memberId !== guestDeliveryKey(guest.bot) || turn.stoppedMemberIds?.includes(first.memberId) ||
      turn.orderedMemberIds.length !== 2 || turn.orderedMemberIds[0] !== first.memberId || turn.orderedMemberIds[1] !== via.memberId ||
      (member && (member.id !== turn.id + ':1' || member.turnId !== turn.id || member.ordinal !== 1 ||
        member.botRevision !== via.botRevision || member.memberId !== via.memberId || !sameBot(member.bot, via.bot))))
    throw new OperationError('group-data-blocked');
  const kernel = need(state.registry.memoryKernel);
  if (kernel.blocked) {
    const owners = new Set([...groupReaders(state, group), guest.bot].map(bot => bot.botId));
    const sessions = new Set([group.rootSessionId, turn.inputFlowSessionId, first.inputFlowSessionId, first.childSessionId,
      member?.inputFlowSessionId, member?.childSessionId].filter((id): id is string => !!id));
    if (!independentPrivateCleanups(kernel, owners, sessions)) throw new OperationError('group-data-blocked');
  }
  return via;
}

function relayInspection(state: GroupState, group: GroupRecord, turn: GroupTurn,
  first: GroupDelivery, id: string, answer: boolean) {
  const flow = need(state.registry.memoryOutlets), kernel = flow.kernel;
  const row = flow.get(id), e = need(row.envelope);
  const source = need(answer ? first.childSessionId : first.inputFlowSessionId);
  if (!answer && (row.id !== id || row.state !== 'delivered' || !sameBot(e.binding.bot, first.bot) ||
        row.grantUse || e.outlet !== 'group-input' || e.binding.target.kind !== 'bot' ||
        !sameBot(e.binding.target.bot, first.bot) || source !== guestProjectionId(turn, e.content) ||
        e.binding.invocation !== source + '/' + first.id)) throw new OperationError('group-data-blocked');
  if (answer) {
    const msg = JSON.parse(e.content) as UserMessage, origin = msg.source;
    if (e.binding.invocation !== source + '/' + first.id + ':result' || origin.kind !== 'dsh-bot-group' ||
        !origin.guestReply || origin.relayReply || origin.childSessionId !== undefined || origin.stopReason !== 'completed' ||
        origin.replyTo !== turn.inputMessageId || origin.causeId !== turn.id || origin.turnId !== turn.id ||
        origin.memberId !== first.memberId || !sameBot(origin.speaker.bot, first.bot) || !isDeepStrictEqual(origin.group, turn.group) ||
        !msg.content.length || !msg.content.every(b => b.type === 'text')) throw new OperationError('group-data-blocked');
  }
  if (kernel.blocked) {
    const { binding, label } = e, audience = [...groupReaders(state, group), first.bot];
    const cleanup = independentPrivateCleanups(kernel, new Set(audience.map(b => b.botId)), new Set([group.rootSessionId, source]));
    const input = kernel.domain.table('flow_sessions').get(source)?.label;
    if (state.registry.memoryKernel !== kernel || !cleanup || !input || input.sourceVersions.length || input.grants.length ||
        !verifyGroupReads(kernel, cleanup, source, answer ? first.bot : undefined) ||
        (!answer && (binding.sourceVersions.length || binding.sourceRefs.length || label.sourceVersions.length)) ||
        label.grants.length || label.groupCopies?.length || label.originTrust !== 'candidate' ||
        !isDeepStrictEqual(label.restrictions, ['no-egress']) || !isDeepStrictEqual(flow.label(source), label) ||
        (!isDeepStrictEqual(label.readers, audience) && !(answer && isDeepStrictEqual(label.readers, [first.bot]))) ||
        kernel.domain.table('recall_reads').get(source)) throw new OperationError('group-data-blocked');
  }
  // Only these two synchronous checks can use the proof. Never return it,
  // accept a new grant or reuse a consumed grant for a different audience.
  const inspect = <T>(envelope: FlowEnvelope, check: (permit?: GroupPermit) => T) => {
    if (!kernel.blocked) return check();
    const permit = Object.freeze({ privateResult: false });
    permits.set(permit, { kernel, envelope: structuredClone(envelope), valid: grant => !grant });
    try { return check(permit); } finally { permits.delete(permit); }
  };
  return { flow, e, inspect };
}

/** Reconstruct a receipt only after the caller matched the unique delivered result. */
export function readRecoveredRelayResult(state: GroupState, group: GroupRecord, turn: GroupTurn, first: GroupDelivery, id: string) {
  const via = assertRelayHistory(state, group, turn, first);
  const { flow, e, inspect } = relayInspection(state, group, turn, first, id, true);
  flow.checker.checkGroupCopies([need(turn.inputFlowId)], { kind: 'group', ...turn.group, members: groupReaders(state, group) });
  return inspect(e, p => flow.deliveredBotResult(id, first.bot, via.bot, p));
}

/** Owner-only view. A consumed grant is valid only for its original recipient. */
export function readDeliveredRelay(state: GroupState, group: GroupRecord, turn: GroupTurn,
  first: GroupDelivery, target: EgressTarget, member?: GroupDelivery): string {
  const id = need(member ? first.relayAnswerFlowId : first.inputFlowId);
  const { flow, e, inspect } = relayInspection(state, group, turn, first, id, !!member);
  const text = member ? inspect(e, p => readRelayAnswer(state, group, turn, member, p)).text : e.content;
  if (!member || target.kind !== 'bot' || !sameBot(target.bot, member.bot)) {
    const preview = { ...e, binding: { ...e.binding, target } };
    inspect(preview, p => flow.checker.check(preview, undefined, undefined, undefined, [], p));
  }
  return text;
}
type Review = { id: string; deliveryId: string; relayReadback?: true };
function reviewedResult(kernel: MemoryKernel, delivery: GroupDelivery, envelope: FlowEnvelope, review: Review, grant: boolean) {
  const held = kernel.domain.table('flows').get(review.id);
  if (delivery.exportFlowId !== review.id || delivery.reasonCode !== 'export-approval-required') return false;
  return grant ? held?.state === 'cancelled' && held.envelopeDigest === digest(envelope)
    : held?.state === 'awaiting-approval' && isDeepStrictEqual(held.envelope, envelope);
}

/** Guest replies deliberately omit childSessionId on the timeline. The
 * binding and delivery must still prove exactly which native child spoke. */
function guestResultPermit(state: GroupState, group: GroupRecord, root: Agent, kernel: MemoryKernel,
  readers: BotKey[], envelope: FlowEnvelope, deliveryId: string, review?: Review) {
  const { binding, label } = envelope;
  const source = binding.invocation.split('/')[0];
  if (!source || binding.invocation !== `${source}/${deliveryId}:result` ||
      label.grants.length || label.originTrust !== 'candidate' || !isDeepStrictEqual(label.restrictions, ['no-egress'])) return;
  let message: UserMessage;
  try { message = JSON.parse(envelope.content); } catch { return; }
  const origin = message?.source;
  if (origin?.kind !== 'dsh-bot-group' || origin.childSessionId !== undefined || origin.stopReason !== 'completed' ||
      !origin.speaker?.bot || !sameBot(origin.speaker.bot, binding.bot) || !message.content?.length ||
      !message.content.every(b => b.type === 'text')) return;
  const relayOnly = origin.relayReply && label.readers.length === 0;
  const privateResult = relayOnly || isDeepStrictEqual(label.readers, [binding.bot]);
  const permit = Object.freeze({ privateResult });
  permits.set(permit, { kernel, envelope: structuredClone(envelope), valid: grant => {
    const d = state.table('deliveries').get(deliveryId), turn = d && state.table('turns').get(d.turnId);
    if (!d || !turn?.guestQuestion || state.roots.get(group.id)?.agent !== root || turn.state === 'cancelled' ||
        state.cancelledTurns.has(turn.id) || turn.stoppedMemberIds?.includes(d.memberId) || d.childSessionId !== source ||
        d.acceptedAt === undefined || turn.group.groupId !== group.id || turn.group.groupCreatedAt !== group.createdAt ||
        turn.membershipRevision !== group.membershipRevision || !sameBot(d.bot, binding.bot) ||
        state.registry.botSnapshot(d.bot.botId, d.bot.botCreatedAt)?.updatedAt !== d.botRevision ||
        origin.turnId !== turn.id || origin.memberId !== d.memberId || !isDeepStrictEqual(origin.group, turn.group) ||
        origin.replyTo !== turn.inputMessageId || origin.causeId !== turn.id ||
        Boolean(origin.guestReply) !== (d.ordinal === 0) || Boolean(origin.relayReply) !== (d.ordinal === 1)) return false;
    const guest = d.ordinal === 0 ? d.bot : undefined;
    const via = guest && turn.guestQuestion.via;
    const target = via ? { kind: 'bot', bot: via.bot }
      : { kind: 'group', ...turn.group, members: readers };
    if (!isDeepStrictEqual(binding.target, target) || !isDeepStrictEqual(label.readers,
      relayOnly ? [] : privateResult ? [d.bot] : guest ? [...readers, guest] : readers) ||
      !cleanAudience(state, group, kernel, readers, source, { privateOwner: relayOnly ? 'approved-relay' : privateResult ? d.bot : undefined,
        guest, worker: d.bot, result: envelope }) ||
      !memberInput(kernel, state, group, d, readers)) return false;
    if (review?.relayReadback) {
      const row = kernel.domain.table('flows').get(review.id);
      return !grant && !!via && d.state === 'completed' && d.relayAnswerFlowId === review.id &&
        row?.state === 'delivered' && isDeepStrictEqual(row.envelope, envelope);
    }
    if (review) return privateResult && reviewedResult(kernel, d, envelope, review, grant);
    return d.state === 'running' && state.workers.get(source)?.deliveryId === d.id &&
      (!grant || privateResult && !!activeRelayApproval(state, turn, d, binding.sourceVersions));
  } });
  return permit;
}
export function permitGroupEnvelope(state: GroupState, group: GroupRecord, root: Agent, envelope: FlowEnvelope, review?: Review) {
  const kernel = state.registry.memoryKernel;
  if (!kernel?.blocked || group.supergroup) return;
  const readers = groupReaders(state, group), { binding, label, outlet } = envelope;
  const source = binding.invocation.split('/')[0], target = binding.target;
  if (source && outlet === 'group-result') {
    const id = review?.deliveryId ?? state.workers.get(source)?.deliveryId;
    const d = id && state.table('deliveries').get(id);
    if (d && state.table('turns').get(d.turnId)?.guestQuestion)
      return guestResultPermit(state, group, root, kernel, readers, envelope, d.id, review);
  }
  if (review?.relayReadback) return;
  const privateResult = outlet === 'group-result' && !isDeepStrictEqual(label.readers, readers) &&
    isDeepStrictEqual(label.readers, [binding.bot]);
  if (!source || !readers.some(r => sameBot(r, binding.bot)) ||
      (outlet === 'group-input' && (binding.sourceVersions.length || binding.sourceRefs.length || label.sourceVersions.length)) ||
      label.grants.length || (!privateResult && !isDeepStrictEqual(label.readers, readers)) ||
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
  permits.set(permit, { kernel, envelope: structuredClone(envelope), valid: grant => {
    if (state.roots.get(group.id)?.agent !== root || !cleanAudience(state, group, kernel, readers, source,
      { privateOwner: privateResult ? binding.bot : undefined, worker: outlet === 'group-result' ? binding.bot : undefined,
        result: envelope })) return false;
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
    return reviewedResult(kernel, delivery, envelope, review, grant);
  } });
  return permit;
}

/** Private workspace tools narrow the label in nativePolicy before execution.
 * The same worker may continue locally but loses public lookup and messaging. */
export function cleanMemberTool(agent: Agent, name: string, localOnly: boolean) {
  return ((name === 'bot_memory_list' || name === 'bot_memory_search') && ownsWorkerCapability(agent, name)) ||
    ownsWorkspaceTool(agent, name) || (!localOnly && (isOwnedGroupTool(agent, name) ||
    (name === 'web_search' || name === 'web_fetch') && ownsNativeTool(agent, name)));
}
export function cleanMember(kernel: MemoryKernel, agent: Agent, observed: readonly string[]) {
  const live = liveMemberState(agent), owner = getBotBinding(agent);
  if (!live || !owner || agent.session.header.isSeeded !== false || agent.session.header.origin !== 'subagent') return;
  const { state, binding } = live;
  const turn = state.table('turns').get(binding.turnId), delivery = state.table('deliveries').get(binding.deliveryId);
  if (!turn || !delivery || !!turn.guestQuestion !== !!binding.guestQuestion || turn.memoryStatusOnly || turn.proactive || turn.ownerFollowUp ||
      state.cancelledTurns.has(turn.id) || delivery.turnId !== turn.id || delivery.childSessionId !== agent.session.id ||
      !sameBot(delivery.bot, owner) || state.registry.botSnapshot(owner.botId, owner.botCreatedAt)?.updatedAt !== delivery.botRevision ||
      delivery.presetId !== binding.presetId || !delivery.inputFlowId) return;
  const group = state.record(turn.group), readers = binding.audience;
  if (!kernel.domain.table('flow_sessions').get(agent.session.id)) return;
  const label = state.registry.memoryOutlets?.label(agent.session.id);
  const guest = turn.guestQuestion && delivery.ordinal === 0 ? delivery.bot : undefined;
  const localOnly = !isDeepStrictEqual(label?.readers, guest ? [...readers, guest] : readers);
  const relayOnly = turn.guestQuestion?.via && delivery.ordinal === 1 && label?.readers.length === 0;
  if (group.membershipRevision !== turn.membershipRevision || group.rootSessionId !== binding.rootId) return;
  const recoveredWorker = !turn.guestQuestion && kernel.isFreshAfterRecovery(agent.session);
  const cleanup = cleanAudience(state, group, kernel, readers, agent.session.id,
    { privateOwner: relayOnly ? 'approved-relay' : localOnly ? owner : undefined, guest, worker: owner, observed, recoveredWorker });
  if (!cleanup) return;
  const input = memberInput(kernel, state, group, delivery, readers);
  if (input) return { owner, input, localOnly: localOnly || recoveredWorker, binding, cleanup };
}
// Accept only native attachments from the exact published copies selected for
// this projection. The same file name is insufficient to identify a receipt.
function matchesPrompt(kernel: MemoryKernel, input: FlowEnvelope, message: UserMessage, binding: WorkerBinding, agent: Agent) {
  // Only unwrap a relay whose full envelope was registered for this live child.
  const content = message.source.kind === 'user' ? message.content
    : message.source.kind === 'agent-message' && isAdmittedGroupInput(agent, message) ? message.content.slice(1) : undefined;
  const relay = relayPrompts.get(binding);
  if (!content || (relay ? content[0]?.type !== 'text' || digest(content[0].text) !== relay.hash ||
      kernel.domain.table('flows').get(relay.flowId)?.state !== 'delivered'
    : !isDeepStrictEqual(content[0], { type: 'text', text: input.content }))) return false;
  if (content.length === 1) return true;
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
  return content.length === files.size + 1 && content.slice(1).every(block => {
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
  const inputs = messages.filter(m => !isNativeAmbientMessage(m) && !isWorkingDirectoryNotice(agent, m));
  if (!events.some(e => e.type === 'step/start' || e.surfaceOp)) {
    if (inputs.length !== 1 || !inputs[0] || !matchesPrompt(kernel, member.input, inputs[0], member.binding, agent)) return;
    starts.set(member.binding, { kernel, epoch: kernel.epoch, owner: member.owner, first: structuredClone(inputs[0]) });
  } else {
    const start = starts.get(member.binding);
    if (!start || start.kernel !== kernel || start.epoch !== kernel.epoch || !sameBot(start.owner, member.owner)) return;
    const received = events.flatMap(e => e.type === 'user/message' && !isNativeAmbientMessage(e.data) &&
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
