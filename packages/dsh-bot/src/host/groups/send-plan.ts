import { readPresetStatus } from '../registry/snapshot.js';
import { engines } from './engines.js';
import { explicitEngineTask, followsBot } from '../../shared/group-engine.js';
import { isolated } from '../owned-skills/vault.js';
import { routingDescription } from '../../shared/group-auto-recipient.js';
import { hasExplicitBotAddress, isAddressedQuestion, isGroupDelegation, matchGroupAddress, relayNeedsTopic } from '../../shared/addressed-bot.js';
import { jointRecipient } from '../../shared/group-joint-request.js';
import { jointReviewSource } from './joint-review.js';
import { readableGroupMessages } from './context-flow.js';
import { resolveGroupMentions } from '../../shared/group-mentions.js';
import { type GroupRecord, type GroupTurn, type groupSendSchema, groupKey } from '../../shared/groups.js';
import { type GroupPreview, sendScope } from '../../shared/group-preview.js';
import { sameBot } from '../../shared/identity.js';
import { outlets } from '../data-flow/tool-guard.js';
import { digest, need, OperationError } from '../common/operations.js';
import { discussionOrder } from './discussion.js';
import { guestDeliveryKey } from './guest-question.js';
import type { GroupMessages } from './messages.js';
import { selectOnDemand } from './routing.js';
import type { GroupState, GroupRoot } from './state.js';

type Input = ReturnType<typeof groupSendSchema.parse>;

/** Both preview and admission run these exact checks on the group queue.
 * No session creation, model calls, approval writes, receipt binding or dispatch. */
export async function planSend(
  state: GroupState, messages: GroupMessages, g: GroupRecord, root: GroupRoot | undefined,
  input: Input, ownerInput: boolean, restricted: boolean,
) {
  const ordinary = ownerInput && !g.supergroup && !restricted;
  const replyMode = ordinary && !input.memoryStatusOnly ? g.replyMode : undefined;
  const replied = input.replyTo ? messages.messages(g).find(m => m.id === input.replyTo) : undefined;
  if (input.replyTo && !replied) throw new OperationError('invalid');
  const replyMember = replied?.speaker && state.members(g).find(m =>
    m.bot.botId === replied.speaker?.bot.botId && m.bot.botCreatedAt === replied.speaker.bot.botCreatedAt);
  const memberRows = state.members(g);
  const coordinated = g.leader && g.mode === 'natural' && !g.supergroup && !restricted && !input.memoryStatusOnly;
  const addressable = !g.supergroup && !restricted && !input.round && !input.memoryStatusOnly;
  const checkMentions = ownerInput && !g.supergroup && /[@＠]/u.test(input.text);
  const candidates = checkMentions || addressable && (isAddressedQuestion(input.text) || isGroupDelegation(input.text))
    ? await state.registry.list() : [];
  const roster = memberRows.flatMap(member => {
    if (!member.enabled || member.removedAt !== undefined) return [];
    const bot = candidates.find(b => member.bot.botId === b.id && member.bot.botCreatedAt === b.createdAt);
    return bot ? [{ member, bot }] : [];
  });
  const mentions = checkMentions ? resolveGroupMentions(input.text, roster.map(({ member, bot }) => ({
    id: member.id, botId: bot.id, builtinRole: bot.builtinRole, name: bot.name,
  })), input.memberIds) : undefined;
  if (mentions?.issues.some(issue => issue.reason === 'unknown')) throw new OperationError('mention-not-member');
  if (mentions?.issues.length) throw new OperationError('guest-ambiguous');
  if (mentions?.memberIds.length && input.memberIds.length && (mentions.memberIds.length !== input.memberIds.length ||
    input.memberIds.some(id => !mentions.memberIds.includes(id)))) throw new OperationError('conflict');
  const speaker = replied?.speaker;
  const repliedBot = speaker && candidates.find(bot => sameBot(speaker.bot, { botId: bot.id, botCreatedAt: bot.createdAt }));
  const address = matchGroupAddress(input.text, candidates, replyMember ? repliedBot : undefined, roster.map(row => row.bot));
  if (address?.kind === 'nonmember-mention' && (addressable || checkMentions)) throw new OperationError('mention-not-member');
  // An explicit memberId identifies the intermediary only. Never downgrade a failed relay to a member task.
  if (addressable && address?.kind === 'ambiguous' && address.relay) throw new OperationError('guest-ambiguous');
  const addressed = addressable && (!input.memberIds.length || address?.kind === 'match' && address.via) ? address : undefined;
  if (addressed?.kind === 'ambiguous') throw new OperationError('guest-ambiguous');
  if ((input.expectedGuest || input.expectedRelay) && !addressed) throw new OperationError('guest-changed');
  const memberIds = !input.memberIds.length && !input.round && mentions ? mentions.memberIds : input.memberIds;
  if (addressable && !memberIds.length && !addressed && hasExplicitBotAddress(input.text)) throw new OperationError('guest-unavailable');
  const target = addressed?.kind === 'match' ? { botId: addressed.bot.id, botCreatedAt: addressed.bot.createdAt } : undefined;
  const namedMember = target && memberRows.find(m => m.removedAt === undefined && sameBot(m.bot, target));
  const guest: GroupTurn['guestQuestion'] = target && !namedMember && addressed?.kind === 'match' ? { bot: target, name: addressed.bot.name, ...(addressed.bot.builtinRole ? { builtinRole: addressed.bot.builtinRole } : {}) } : undefined;
  if (guest && !ownerInput) throw new OperationError('approval-denied');
  if (guest && replied?.speaker && !sameBot(replied.speaker.bot, guest.bot) && !/^[@＠]/u.test(input.text) &&
    addressed?.kind === 'match' && !addressed.via) throw new OperationError('guest-unavailable');
  if (input.expectedGuest && (!guest || !sameBot(input.expectedGuest, guest.bot))) throw new OperationError('guest-changed');
  if (namedMember && !namedMember.enabled) throw new OperationError('guest-unavailable');
  if (guest && input.fileReceiptIds.length) throw new OperationError('invalid');
  if (guest && addressed?.kind === 'match' && addressed.via) {
    const via = addressed.via, bot = { botId: via.id, botCreatedAt: via.createdAt };
    const member = memberRows.find(m => m.removedAt === undefined && m.enabled && sameBot(m.bot, bot));
    if (!member || input.memberIds.some(id => id !== member.id)) throw new OperationError('guest-unavailable');
    if (!outlets(state.registry)) throw new OperationError('group-data-blocked');
    await state.validateMembers([bot]);
    const status = need((await readPresetStatus(state.registry)).find(s => s.id === via.id));
    guest.via = { bot, name: via.name, ...(via.builtinRole ? { builtinRole: via.builtinRole } : {}), memberId: member.id, botRevision: via.updatedAt, presetId: status.presetId };
  }
  if (guest && addressed?.kind === 'match' && !input.relayTopic && relayNeedsTopic(addressed.question)) throw new OperationError('relay-topic-required');
  if (input.expectedRelay && (!guest?.via || !sameBot(input.expectedRelay, guest.via.bot))) throw new OperationError('guest-changed');
  if (input.relayTopic && !guest) throw new OperationError('invalid');
  const text = input.relayTopic ? `${input.text}\n\n${input.relayTopic}` : input.text;
  const descriptions = new Map<string, string>();
  if (!replyMode && !coordinated && g.onDemand && !g.supergroup && !restricted && !input.memberIds.length && !replyMember && !input.round) {
    // Read only public Bot metadata; a missing Bot falls through to existing admission checks.
    for (const member of memberRows) {
      const bot = await state.bot(member.bot).catch(() => undefined);
      if (bot) descriptions.set(member.id, routingDescription(bot));
    }
  }
  const choice = guest ? undefined : selectOnDemand(restricted || input.memoryStatusOnly ? { ...g, onDemand: false, leader: undefined } : g, memberRows, input.text,
    namedMember && !memberIds.length && !input.round && coordinated ? [namedMember.id] : memberIds,
    input.memoryStatusOnly ? undefined : namedMember?.id ?? replyMember?.id, input.memoryStatusOnly && !memberIds.length ? true : input.round, state.registry.config.groupMaxTurns, descriptions, replyMode);
  const selected = guest ? [{ id: guestDeliveryKey(guest.bot), bot: guest.bot }] : need(choice).selected;
  const leaderMemberId = coordinated && !guest && !input.round && selected.length === 1 &&
    selected[0] && g.leader && sameBot(selected[0].bot, g.leader) ? selected[0].id : undefined;
  try { await state.validateMembers(selected.map((m) => m.bot)); }
  catch (error) {
    if (guest) throw new OperationError('guest-unavailable');
    if (leaderMemberId) throw new OperationError('leader-unavailable');
    throw error;
  }
  const engineRoutes = !restricted && !guest && !g.supergroup && !input.memoryStatusOnly
    ? engines.get(state.registry)?.options(state,g) ?? [] : [];
  const explicit = !restricted && !guest && !g.supergroup && ownerInput && !input.memoryStatusOnly && explicitEngineTask(input.text);
  if (explicit && (mentions?.memberIds.length!==1 || selected.length!==1 || input.round ||
    input.replyTo || !engineRoutes.some(r=>r.memberId===selected[0]?.id && (r.engine??'codex')===explicit.executor))) throw new OperationError('approval-denied');
  // On-demand selection can narrow the recipients after the UI requested consent.
  // Validate even the unused proofs, so a changed route never falls through to DSH.
  const runtime = engines.get(state.registry);
  const consents = new Map(input.engines?.map(c => [c.memberId, c]));
  if (consents.size !== (input.engines?.length ?? 0)) throw new OperationError('approval-denied');
  const single = selected.length === 1 && consents.size === 1 && !input.round && !input.fileReceiptIds.length;
  const defaultTarget = single && replyMode?.kind === 'member' && replyMode.memberId === selected[0]?.id &&
    !memberIds.length && !namedMember && !replyMember;
  const mentioned = single && mentions?.memberIds.length === 1 && mentions.memberIds[0] === selected[0]?.id &&
    !/[@＠]everyone\b/iu.test(input.text);
  for (const consent of consents.values()) {
    const route = engineRoutes.find(r => r.memberId === consent.memberId);
    const saved = route?.access && route.access.proof === consent.scope;
    const targeted = selected[0]?.id === consent.memberId && (consent.defaultTarget ? defaultTarget : mentioned);
    if (!ownerInput || !route?.scope || (!route.inherited && !explicit) || consent.engine !== route.engine ||
        (consent.defaultTarget && !defaultTarget) ||
        ((consent.write || consent.remember || saved) && (!targeted || !route.inherited || consent.delegate)) ||
        (consent.remember && (!route.rememberable || saved)) ||
        (saved ? route.access?.instructions !== consent.instructions || (consent.write && !route.access?.write)
          : !runtime?.approved(route.scope, consent.scope, consent))) throw new OperationError('approval-denied');
  }
  const mentionHandoff = ownerInput && !restricted && !guest && !g.supergroup && !input.memoryStatusOnly &&
    !input.round && !input.fileReceiptIds.length && !explicit && selected.length === 1 && g.mode !== 'round-robin' &&
    !(leaderMemberId && g.supervision);
  const delegatedEngines:NonNullable<GroupTurn['delegatedEngines']>=[];
  for (const grant of consents.values()) {
    if (!grant.delegate) continue;
    const route=engineRoutes.find(r=>r.memberId===grant.memberId);
    const member=memberRows.find(m=>m.id===grant.memberId);
    if ((!mentionHandoff && !(leaderMemberId && g.supervision)) || grant.write || selected.some(m => m.id === grant.memberId) || explicit ||
        !route?.inherited || !member || input.fileReceiptIds.length || isolated(state.registry.config,member.bot.botId))
      throw new OperationError('approval-denied');
    delegatedEngines.push({memberId:grant.memberId,engine:grant.engine,scope:grant.scope,write:false,
      instructions:grant.instructions,engineName:route.engineName});
  }
  const codex = new Map<string,NonNullable<import('../../shared/groups.js').GroupDelivery['codex']>>();
  for(const m of selected){
    const route=engineRoutes.find(r=>r.memberId===m.id);
    if(!route && !restricted && !guest && !g.supergroup && !input.memoryStatusOnly &&
        followsBot(g,m.id) && runtime?.inherits(m.bot)) throw new OperationError('approval-denied');
    if(!route || (!route.inherited && !explicit))continue;
    // External threads have no native worker on which to run the private
    // knowledge check. Refuse before starting one, never after its effects.
    if (isolated(state.registry.config, m.bot.botId)) throw new OperationError('approval-denied');
    const consent=consents.get(m.id);
    if (!consent || input.fileReceiptIds.length || (consent.write && !route.writable))
      throw new OperationError('approval-denied');
    const { defaultTarget: _default, remember: _remember, delegate: _delegate, ...permission } = consent;
    codex.set(m.id, { ...permission, ...(route.engineName ? { engineName:route.engineName } : {}), once: !route.inherited });
  }
  if (leaderMemberId && g.supervision && codex.has(leaderMemberId)) throw new OperationError('approval-denied');
  const discussion = ordinary && leaderMemberId && g.supervision && !input.fileReceiptIds.length
    ? discussionOrder(input.text, leaderMemberId, memberRows, state.registry.config.groupMaxContinuations)
    : undefined;
  if (discussion) {
    if (!state.taskRecords) throw new OperationError('unavailable');
    await state.validateMembers(memberRows.filter(m => discussion.memberIds.includes(m.id)).map(m => m.bot));
    if ((await state.bot(need(g.leader))).tools.deny.includes('group_message')) throw new OperationError('approval-denied');
  }
  // Resolve a joint request once from the owner's original text, never from a
  // model response, quoted history, file, or a previously published result.
  const coordinator = mentionHandoff && (!input.replyTo || input.jointPartnerId) && mentions?.memberIds.length === 1 && !codex.size
    ? roster.find(row => row.member.id === selected[0]?.id) : undefined;
  const partnerId = coordinator && jointRecipient(input.text, coordinator.member.id,
    roster.map(({ member, bot }) => ({ id: member.id, name: bot.name })));
  const partner = partnerId ? need(roster.find(row => row.member.id === partnerId)) : undefined;
  if (input.jointPartnerId && (input.jointPartnerId !== partner?.member.id || coordinator?.member.id !== input.memberIds[0]))
    throw new OperationError('conflict');
  if (coordinator && partner) {
    if (coordinator.bot.tools.deny.includes('group_message') || isolated(state.registry.config, coordinator.bot.id))
      throw new OperationError('approval-denied');
    if (state.registry.config.groupMaxContinuations < 2) throw new OperationError('invalid');
    await state.validateMembers([partner.member.bot]);
  }
  const sourceMessages = input.jointPartnerId ? messages.messages(g) : undefined;
  const review = sourceMessages ? await jointReviewSource(state, g, need(input.replyTo), sourceMessages,
    readableGroupMessages(state, g, need(root).agent), sourceMessages.at(-1)?.seq ?? -1) : undefined;
  return { replied, memberRows, addressed, guest, text, choice, selected, leaderMemberId, runtime, consents,
    mentionHandoff, delegatedEngines, codex, discussion, partner, review, engineRoutes };
}

type SendPlan = Awaited<ReturnType<typeof planSend>>;

/** Keep the proof and sensitive details in the Host. The digest is only a
 * comparison against the user's preview; actual permissions are checked again. */
export function sendPreview(state: GroupState, group: GroupRecord, input: Input, plan: SendPlan): GroupPreview {
  if (plan.guest) throw new OperationError('guest-changed');
  const { expectedDecision: _previous, ...request } = input;
  const memberIds = plan.selected.map(row => row.id);
  const partnerId = plan.partner?.member.id;
  // Delegated external work needs an explicit read-only grant even when
  // the first recipient is a native coordinator. No fallback to a local call.
  for (const member of plan.memberRows) {
    if (member.id !== partnerId && !plan.discussion?.memberIds.includes(member.id)) continue;
    const external = followsBot(group, member.id) && plan.runtime?.inherits(member.bot);
    const granted = plan.delegatedEngines.some(row => row.memberId === member.id);
    if (!!external !== granted) throw new OperationError('approval-denied');
  }
  const scope = sendScope({ group, members: plan.memberRows, engines: plan.engineRoutes });
  const directory = state.registry.dispatchAccessSnapshot?.();
  const revisions = plan.memberRows.filter(m => m.removedAt === undefined && m.enabled).map(m => directory?.get(m.bot.botId)?.updatedAt);
  const agent = state.roots.get(group.id)?.agent;
  const sandbox = agent?.ctx?.get('sandboxPolicy')?.resolve({ session: agent.session });
  const policy = [sandbox?.mode, sandbox?.workspaceRoot, (sandbox as { additionalWritableRoots?: readonly string[] } | undefined)?.additionalWritableRoots];
  const maxTurns = state.registry.config.groupMaxTurns;
  const id = digest([1, request, scope, revisions, policy, memberIds, partnerId, plan.leaderMemberId, plan.discussion, plan.mentionHandoff,
    plan.review?.fingerprint, maxTurns, state.registry.config.groupMaxContinuations]);
  return { group: groupKey(group), operationId: input.operationId, decision: { version: 1, id },
    memberIds, ...(partnerId && { partnerId }), maxTurns };
}

// Native settings can change while the context size and attachment checks
// await. Re-read them inside the group queue immediately before admission.
export function recheckSendPreview(state: GroupState, group: GroupRecord, input: Input, plan: SendPlan) {
  if (!input.expectedDecision) return;
  const runtime = engines.get(state.registry);
  const fresh = sendPreview(state, group, input, { ...plan, runtime, engineRoutes: runtime?.options(state, group) ?? [] });
  if (fresh.decision.id !== input.expectedDecision.id) throw new OperationError('conflict');
}
