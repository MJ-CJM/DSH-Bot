import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { builtinName } from '../shared/builtin-team.js';
import { onDemandRecipient, rotationRecipient, routingDescription, routingMembers } from '../shared/group-auto-recipient.js';
import { jointRecipient } from '../shared/group-joint-request.js';
import type { GroupRecord, GroupView } from '../shared/groups.js';
import { sameBot } from '../shared/identity.js';
import type { BotRecord } from '../shared/schema.js';
import type { MentionTarget, resolveGroupMentions } from './group-mentions.js';
import type { GroupDraft } from './groups-state.js';

type Translate = PropsLocale<'dsh-bot'>['t'];
export type TemporaryReply = NonNullable<GroupDraft['temporaryReply']>['target'];

export function replyTargets(view: GroupView, bots: readonly BotRecord[], t: Translate): MentionTarget[] {
  return routingMembers(view.members).filter(member => !view.unavailableMemberIds.includes(member.id)).map(member => {
    const bot = bots.find(row => row.id === member.bot.botId && row.createdAt === member.bot.botCreatedAt);
    return { id: member.id, botId: member.bot.botId, builtinRole: bot?.builtinRole,
      name: bot ? builtinName(bot, t('activity.locale')) : member.bot.botId };
  });
}

export function replyName(members: readonly MentionTarget[], id: string, t: Translate) {
  const member = members.find(row => row.id === id);
  if (!member) return t('groups.unavailable');
  return members.some(other => other.id !== id && other.name === member.name)
    ? `${member.name} (${member.botId})` : member.name;
}

/** The old fallback and a saved preference differ for replies, quiet posts and leader routing. */
export function replyLabels(group: GroupRecord, members: readonly MentionTarget[], t: Translate) {
  const all = t('groups.replyPicker.all');
  const base = group.mode !== 'natural' ? t(`groups.${group.mode}`) :
    group.leader ? t('groups.leader') : group.onDemand ? t('groups.replyPicker.demand') : all;
  const mode = group.replyMode;
  const leader = group.leader;
  const effective = mode?.kind === 'member' ? replyName(members, mode.memberId, t) :
    mode?.kind === 'all' ? all : mode?.kind === 'mentions' ? t('groups.replyPicker.mentions') :
      leader ? t('groups.replyPicker.lead', { name: replyName(members, members.find(m => m.botId === leader.botId)?.id ?? '', t) }) : base;
  return { base, effective };
}

/** Display and consent use this preview, never manufacture a mention or a write grant. */
export function previewAutoRecipient(view: GroupView, draft: string, bots: readonly BotRecord[]) {
  const { group } = view;
  if (group.mode === 'round-robin') return rotationRecipient(group, routingMembers(view.members));
  if (group.mode !== 'natural' || !group.onDemand || group.leader) return;
  const live = routingMembers(view.members);
  const descriptions = new Map<string, string>();
  for (const member of live) {
    const bot = bots.find(candidate => candidate.id === member.bot.botId && candidate.createdAt === member.bot.botCreatedAt);
    if (bot) descriptions.set(member.id, routingDescription(bot));
  }
  return onDemandRecipient(group, live, draft, descriptions).member;
}

// Never skip an ineligible latest message and silently choose an older topic.
export function reviewSubject(view: GroupView | undefined, reply?: GroupDraft['replyTo']) {
  if (!view?.jointReply) return;
  const row = reply ?? view.messages.at(-1);
  if (!row?.turnId || !row.text.trim() || row.authorKind === 'proactive' || row.guestReply ||
      row.relayReply || row.failure || row.hasNonText || row.attachments?.length) return;
  return row;
}

/** Resolve against the actual roster names used by the Host, not translated aliases. */
export function jointPreview(view: GroupView, bots: readonly BotRecord[], draft: string, coordinator: string) {
  if (view.group.mode === 'round-robin' || view.group.supergroup ||
    view.engines?.some(route => route.memberId === coordinator && route.inherited)) return;
  const roster = routingMembers(view.members).flatMap(member => {
    const bot = bots.find(row => sameBot(member.bot, { botId: row.id, botCreatedAt: row.createdAt }));
    return bot ? [{ id: member.id, name: bot.name }] : [];
  });
  return jointRecipient(draft, coordinator, roster);
}

/** Derive the audience and permitted engine choices once for the preview and submission.
 * This is a local projection. Host routing and permission checks remain authoritative.
 */
export function resolveReplyPlan({
  view, sharedDraft, ordinary, explicit, recipientId, addressedByName,
  availableMembers, mentionTargets, resolveMentions, bots, t,
}: {
  view?: GroupView;
  sharedDraft: GroupDraft;
  ordinary: boolean;
  explicit: boolean;
  recipientId?: string;
  addressedByName: boolean;
  availableMembers: GroupView['members'];
  mentionTargets: MentionTarget[];
  resolveMentions(text: string): ReturnType<typeof resolveGroupMentions>;
  bots: readonly BotRecord[];
  t: Translate;
}) {
  const { text: draft, uploads, replyTo } = sharedDraft;
  const mode = ordinary ? view?.group.replyMode : undefined;
  // A quoted message supplies context to the leader under the default rule.
  // Preview the same recipient that will be asked for engine authorization.
  const configuredLeader = ordinary && view?.group.mode === 'natural' ? view.group.leader : undefined;
  const leader = !mode ? configuredLeader : undefined;
  const direct = leader && !addressedByName
    ? availableMembers.find(m => m.bot.botId === leader.botId && m.bot.botCreatedAt === leader.botCreatedAt)
    : recipientId ? mentionTargets.find(member => member.botId === recipientId) : undefined;
  const tagged = resolveMentions(draft).memberIds;
  const temporary = sharedDraft.temporaryReply?.target;
  const manual = temporary?.kind === 'member' ? [temporary.memberId] :
    temporary?.kind === 'multiple' ? temporary.memberIds :
    temporary?.kind === 'all' ? mentionTargets.map(row => row.id) : undefined;
  const named = addressedByName && ordinary && !tagged.length ? direct?.id : undefined;
  const staleTarget = manual && (sharedDraft.temporaryReply?.membershipRevision !== view?.group.membershipRevision ||
    !manual.length || manual.some(id => !mentionTargets.some(m => m.id === id)));
  const conflictingTarget = manual && (!ordinary || staleTarget || (tagged.length > 0 &&
    (tagged.length !== manual.length || tagged.some(id => !manual.includes(id)))) ||
    (named && (manual.length !== 1 || manual[0] !== named)));
  const explicitIds = tagged.length ? tagged : manual ?? (direct ? [direct.id] : []);
  // Undefined means the Host still has to select (on demand, round robin, or all).
  // An empty list is the distinct "post without a reply" case.
  const audience = explicitIds.length ? explicitIds : mode?.kind === 'member' ? [mode.memberId] :
    mode?.kind === 'mentions' ? [] : mode?.kind === 'all' ? mentionTargets.map(m => m.id) : undefined;
  const targetIds = ordinary ? audience ?? [] : [];
  // The Host also supervises an explicitly selected leader, regardless of the saved reply rule.
  const supervisedTarget = !!(configuredLeader && view?.group.supervision && targetIds.length === 1 &&
    availableMembers.some(member => member.id === targetIds[0] && sameBot(member.bot, configuredLeader)));
  const externalLeader = supervisedTarget && view?.engines?.some(route => route.memberId === targetIds[0] && route.inherited);

  const autoRecipient = ordinary && view && !audience && !explicit ? previewAutoRecipient(view, draft, bots) : undefined;
  const coordinator = tagged.length === 1 ? tagged[0] : undefined;
  const partner = ordinary && view && coordinator && !conflictingTarget && !supervisedTarget && !uploads.length && (!replyTo || view.jointReply) && !explicit
    ? jointPreview(view, bots, draft, coordinator) : undefined;
  const reviewMessage = reviewSubject(view, replyTo);
  // Editing the inserted wording must not silently downgrade two-person
  // review to a single-recipient send. Re-parse the current text against
  // the roster, retaining the chosen people and the message being checked.
  const pinned = sharedDraft.jointDraft;
  const changedReview = !!pinned && (pinned.messageId !== replyTo?.id || pinned.reviewer !== coordinator ||
    pinned.partner !== partner || !view?.jointReply);
  const missingReview = !!(partner && view?.jointReply && (!replyTo || !reviewMessage));
  const jointDraft = (reviewer: string, worker: string) => {
    if (!ordinary || !view || draft || uploads.length || !reviewMessage || (view.group.supervision && configuredLeader &&
      availableMembers.some(m => m.id === reviewer && sameBot(m.bot, configuredLeader)))) return;
    const text = t('groups.replyPicker.jointDraft', {
      first: replyName(mentionTargets, worker, t), last: replyName(mentionTargets, reviewer, t),
    });
    const resolved = resolveMentions(text);
    if (resolved.issues.length || resolved.memberIds.length !== 1 || resolved.memberIds[0] !== reviewer) return;
    if (jointPreview(view, bots, text, reviewer) === worker) return text;
  };
  // A quoted author, implicit leader or broadcast cannot use saved write access.
  const explicitTarget = tagged.length === 1 && !/[@＠]everyone\b/iu.test(draft);
  const defaultMember = mode?.kind === 'member' && !explicitIds.length;
  const selectedEngine = !supervisedTarget && targetIds.length === 1 && (explicitTarget || defaultMember) ? view?.engines?.find(r => r.memberId === targetIds[0] && r.inherited) : undefined;
  const handoffPeers = targetIds.length === 1
    ? (view?.engines ?? []).filter(route => route.inherited && route.memberId !== targetIds[0]) : [];
  const canHandoff = ordinary && !partner && !explicit && !uploads.length && audience?.length === 1 &&
    view?.group.mode !== 'round-robin' && !supervisedTarget && handoffPeers.length > 0;
  return {
    mode, tagged, temporary, manual, staleTarget, conflictingTarget, explicitIds, audience, supervisedTarget,
    externalLeader, autoRecipient, coordinator, partner, reviewMessage, changedReview, missingReview, jointDraft,
    selectedEngine, handoffPeers, canHandoff,
  };
}
