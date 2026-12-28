import type { StateDotState } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupRecord, GroupTurn, GroupView, GroupViewDelivery } from '../shared/groups.js';
import { sameBot } from '../shared/identity.js';
import type { BotRecord } from '../shared/schema.js';
import { exportStatusKey } from './components/GroupExportReview.js';

export type DeliveryPhaseKey =
  | 'groups.tasks.lead'
  | 'groups.tasks.execute'
  | 'groups.tasks.verify'
  | 'groups.tasks.delay'
  | 'groups.tasks.watch'
  | 'groups.tasks.review'
  | 'groups.tasks.summary';

export type DeliveryStatusKey =
  | NonNullable<ReturnType<typeof exportStatusKey>>
  | `groups.${GroupViewDelivery['state']}`
  | 'execution.nativeDenied'
  | 'execution.coordinationIncomplete'
  | 'execution.handoffBlocked'
  | 'execution.testsFailed'
  | 'execution.reportedBlocker'
  | 'execution.reviewNotPassed';

export type DeliveryReasonKey =
  | 'execution.nativeDenied'
  | 'execution.timeout'
  | 'execution.memberStopped'
  | 'execution.taskStopped'
  | 'execution.unknown'
  | 'execution.failed';

/** Truthful conservative status label derived from Host delivery + export review state. */
export function deliveryStatusKey(
  delivery: Pick<GroupViewDelivery, 'state' | 'reasonCode' | 'reviewVerdict' | 'expectationReview'>,
  exportStatus?: ReturnType<typeof exportStatusKey>,
): DeliveryStatusKey {
  if (exportStatus) return exportStatus;
  if (delivery.state === 'failed' && delivery.reasonCode === 'native-approval-denied') return 'execution.nativeDenied';
  if (delivery.state === 'completed') {
    if (delivery.reasonCode === 'plan-rejected') return 'execution.coordinationIncomplete';
    if (delivery.reasonCode === 'handoff-blocked') return 'execution.handoffBlocked';
    // The Host only creates an expectation review for a verified failed
    // run. A report without that evidence is still an ordinary blocker.
    if (delivery.reasonCode === 'member-reported-blocker')
      return delivery.expectationReview ? 'execution.testsFailed' : 'execution.reportedBlocker';
    if (delivery.reviewVerdict === 'fail') return 'execution.reviewNotPassed';
  }
  return `groups.${delivery.state}`;
}

/** Secondary reason tag for expanded execution cards; avoids contradicting completed/export states. */
export function deliveryReasonKey(
  delivery: Pick<GroupViewDelivery, 'state' | 'reasonCode'>,
  exportStatus?: ReturnType<typeof exportStatusKey>,
): DeliveryReasonKey | undefined {
  if (!delivery.reasonCode || exportStatus) return undefined;
  if (delivery.reasonCode === 'member-reported-blocker') return undefined;
  if (delivery.state === 'failed' && delivery.reasonCode === 'native-approval-denied') return 'execution.nativeDenied';
  if (delivery.reasonCode === 'configured-timeout') return 'execution.timeout';
  if (delivery.reasonCode === 'user-member-stop') return 'execution.memberStopped';
  if (delivery.reasonCode === 'user-task-stop') return 'execution.taskStopped';
  if (delivery.state === 'unknown') return 'execution.unknown';
  if (delivery.state === 'failed') return 'execution.failed';
  return undefined;
}

/** Map authoritative Host delivery + export review state to native StateDot semantics. */
export function deliveryDotState(
  delivery: Pick<GroupViewDelivery, 'state' | 'reasonCode' | 'reviewVerdict'>,
  exportStatus?: ReturnType<typeof exportStatusKey>,
): StateDotState {
  if (exportStatus) {
    if (exportStatus === 'groups.export.closed' || exportStatus === 'groups.export.expiredClosed') return 'idle';
    return 'warning';
  }
  switch (delivery.state) {
    case 'starting':
    case 'running':
      return 'ongoing';
    case 'completed':
      if (delivery.reasonCode === 'plan-rejected' || delivery.reasonCode === 'handoff-blocked' || delivery.reasonCode === 'member-reported-blocker' || delivery.reviewVerdict === 'fail') return 'warning';
      return 'done';
    case 'failed':
      return 'error';
    case 'unknown':
      return 'warning';
    case 'pending':
    case 'cancelled':
    case 'skipped':
      return 'idle';
  }
}

/** Secondary views must resolve the same review receipt as the execution timeline. */
export function deliveryPresentation(view: GroupView, delivery: GroupViewDelivery) {
  const turn = view.turns.find(row => row.id === delivery.turnId);
  const review = turn && exportStatusKey(view.group, turn, delivery);
  return {
    label: deliveryStatusKey(delivery, review),
    dot: deliveryDotState(delivery, review),
    state: review ? 'review' : delivery.state,
  };
}

/** Authoritative Leader workflow phase derived purely from Host turn/delivery records, never reply text. */
export function deliveryStepPhase(
  turn: Pick<GroupTurn, 'leaderMemberId' | 'guestQuestion'>,
  delivery: Pick<GroupViewDelivery, 'id' | 'memberId' | 'automatic' | 'outputMessageId'>,
): DeliveryPhaseKey | undefined {
  if (delivery.id.startsWith('group-handoff:')) return 'groups.tasks.execute';
  if (delivery.id.startsWith('group-summary:')) return 'groups.tasks.summary';
  if (!turn.leaderMemberId || turn.guestQuestion) return undefined;
  if (delivery.id.startsWith('verify:')) return 'groups.tasks.verify';
  if (delivery.memberId !== turn.leaderMemberId) return 'groups.tasks.execute';
  if (!delivery.automatic) return 'groups.tasks.lead';
  if (delivery.id.startsWith('group-delay:')) return 'groups.tasks.delay';
  if (delivery.id.startsWith('group-watch:')) return 'groups.tasks.watch';
  if (delivery.id.startsWith('group-review:')) return delivery.outputMessageId ? 'groups.tasks.summary' : 'groups.tasks.review';
  if (delivery.id.startsWith('group-return:')) return undefined;
  return delivery.outputMessageId ? 'groups.tasks.summary' : undefined;
}

/** Real elapsed execution time in ms; returns undefined when Host has not recorded startedAt (or settled endedAt). */
export function deliveryElapsedMs(
  delivery: Pick<GroupViewDelivery, 'state' | 'startedAt' | 'endedAt'>,
  now: number,
): number | undefined {
  const { startedAt, endedAt, state } = delivery;
  if (startedAt === undefined || !Number.isFinite(startedAt)) return undefined;
  if (endedAt !== undefined) {
    if (!Number.isFinite(endedAt) || endedAt < startedAt) return undefined;
    return endedAt - startedAt;
  }
  if (state === 'starting' || state === 'running') {
    if (!Number.isFinite(now)) return undefined;
    return Math.max(0, now - startedAt);
  }
  return undefined;
}

export function formatDeliveryDuration(
  delivery: Pick<GroupViewDelivery, 'state' | 'startedAt' | 'endedAt'>,
  now: number,
  t: PropsLocale<'dsh-bot'>['t'],
): string | undefined {
  const ms = deliveryElapsedMs(delivery, now);
  if (ms === undefined) return undefined;
  if (ms < 1000 && delivery.endedAt !== undefined) return t('execution.durationSubSecond');
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return t('timeline.elapsed', { seconds: totalSeconds });
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return t('execution.durationMinutes', { minutes: totalMinutes, seconds });
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return t('execution.durationHours', { hours, minutes });
}

export function hasLiveDeliveryTimer(deliveries: readonly Pick<GroupViewDelivery, 'state' | 'startedAt' | 'endedAt'>[]): boolean {
  return deliveries.some(
    delivery =>
      delivery.startedAt !== undefined &&
      Number.isFinite(delivery.startedAt) &&
      delivery.endedAt === undefined &&
      (delivery.state === 'starting' || delivery.state === 'running'),
  );
}

export function memberRoleLabel(group: Pick<GroupRecord, 'memberRoles'>, delivery: Pick<GroupViewDelivery, 'bot'>): string | undefined {
  const role = group.memberRoles?.find(row => sameBot(row.bot, delivery.bot))?.role.trim();
  return role || undefined;
}

export function deliveryBotInfo(
  view: Pick<GroupView, 'messages'>,
  turn: Pick<GroupTurn, 'guestQuestion'>,
  bots: readonly BotRecord[],
  delivery: Pick<GroupViewDelivery, 'bot'>,
) {
  const bot = bots.find(row => row.id === delivery.bot.botId && row.createdAt === delivery.bot.botCreatedAt);
  const speaker = view.messages.find(
    message =>
      message.speaker?.bot.botId === delivery.bot.botId &&
      message.speaker.bot.botCreatedAt === delivery.bot.botCreatedAt,
  )?.speaker;
  const baseName =
    bot?.name ??
    speaker?.name ??
    (turn.guestQuestion && sameBot(turn.guestQuestion.bot, delivery.bot) ? turn.guestQuestion.name : delivery.bot.botId);
  const avatarBot = bot ?? {
    id: delivery.bot.botId,
    ...(speaker?.avatar ? { avatar: speaker.avatar } : {}),
    ...(speaker?.avatarColor ? { avatarColor: speaker.avatarColor } : {}),
    ...(speaker?.avatarVariant ? { avatarVariant: speaker.avatarVariant } : {}),
  };
  return { baseName, avatarBot };
}

export function disambiguatedName(
  delivery: Pick<GroupViewDelivery, 'bot'>,
  baseName: string,
  allDeliveries: readonly { delivery: Pick<GroupViewDelivery, 'bot'>; baseName: string }[],
): string {
  const duplicate = allDeliveries.some(
    peer => peer.baseName === baseName && !sameBot(peer.delivery.bot, delivery.bot),
  );
  return duplicate ? `${baseName} · ${delivery.bot.botId}` : baseName;
}

const LIVE_RANK: Partial<Record<GroupViewDelivery['state'], number>> = {
  pending: 1,
  starting: 2,
  running: 3,
};

const isMessageReceipt = (row: Pick<GroupViewDelivery, 'id' | 'reasonCode'>) =>
  row.reasonCode === 'message-published' || /^group-message:[a-f0-9]{64}$/.test(row.id);

/** All worker deliveries of one turn without collapsing reused childSessionId steps. */
export function turnWorkerDeliveries(view: Pick<GroupView, 'deliveries'>, turnId: string): GroupViewDelivery[] {
  return view.deliveries.filter(row => row.turnId === turnId && !isMessageReceipt(row) && !row.joinedDeliveryId);
}

/** Count published worker replies separately from completion. A leader's own
 * summaries never satisfy an assignment. Order versions by publication. */
export function roundReplyProgress(turn: GroupTurn, workers: readonly GroupViewDelivery[], deliveries: readonly GroupViewDelivery[]) {
  if (turn.guestQuestion || turn.memoryStatusOnly) return;
  if (!turn.leaderMemberId) {
    // A regular @mention can fan out without a designated leader. Joined requests
    // share their worker's answer. Receipt rows are not additional participants.
    const byId = new Map(workers.map(row => [row.id, row]));
    const assignments = new Set<string>();
    const authors = new Set<string>();
    const destinations = new Map<string, Set<string>>();
    for (const request of deliveries) {
      if (!request.returnMemberId) continue;
      if (request.joinedDeliveryId && request.reasonCode !== 'inbox-accepted') continue;
      const work = byId.get(request.joinedDeliveryId ?? request.id);
      if (!work || work.memberId !== request.memberId) continue;
      assignments.add(work.memberId);
      if (work.outputMessageId) {
        const members = destinations.get(work.outputMessageId) ?? new Set<string>();
        members.add(request.returnMemberId);
        destinations.set(work.outputMessageId, members);
        authors.add(work.memberId);
      }
    }
    if (!assignments.size) return;
    const versions = new Map<string, number>();
    const counts = new Map<string, number>();
    for (const update of [...workers].sort((a, b) => (a.outputSeq ?? 0) - (b.outputSeq ?? 0))) {
      if (!update.id.startsWith('group-return:') || !update.triggerMessageId || !destinations.get(update.triggerMessageId)?.has(update.memberId)
        || !update.outputMessageId || update.outputSeq === undefined || versions.has(update.outputMessageId)) continue;
      const number = (counts.get(update.memberId) ?? 0) + 1;
      counts.set(update.memberId, number);
      versions.set(update.outputMessageId, number);
    }
    return { total: assignments.size, replied: authors.size, versions };
  }
  const members = new Set<string>();
  const replied = new Set<string>();
  const summaries = new Map<string, number>();
  for (const row of workers) {
    if (row.memberId !== turn.leaderMemberId) {
      members.add(row.memberId);
      if (row.outputMessageId) replied.add(row.memberId);
    } else if (row.outputMessageId && row.outputSeq !== undefined && deliveryStepPhase(turn, row) === 'groups.tasks.summary') {
      summaries.set(row.outputMessageId, row.outputSeq);
    }
  }
  if (!members.size) return;
  const ordered = [...summaries].sort((a, b) => a[1] - b[1]);
  const versions = new Map(ordered.map(([id], index) => [id, index + 1]));
  return { total: members.size, replied: replied.size, versions };
}

export interface RoundMemberSummary {
  /** Authoritative representative delivery for status/phase/duration display. */
  delivery: GroupViewDelivery;
  /** Latest delivery by ordinal for the same member in this turn that published a reply, if any. */
  jumpDelivery?: GroupViewDelivery;
}

/**
 * Pick one authoritative representative delivery per distinct member for the compact collapsed round strip.
 * Priority within a member's deliveries in the same turn:
 * 1. Active live state (running > starting > pending), latest by ordinal on tie;
 * 2. Actionable pending export approval;
 * 3. Latest delivery by ordinal (reflects retries and updated Leader summaries).
 * Preserves jumpDelivery to the latest published reply of the same member in this turn even when a later
 * follow-up check/retry has no outputMessageId.
 */
export function roundMemberSummaries(
  group: GroupRecord,
  turn: GroupTurn,
  deliveries: readonly GroupViewDelivery[],
): RoundMemberSummary[] {
  const order: string[] = [];
  const grouped = new Map<string, GroupViewDelivery[]>();
  for (const delivery of deliveries) {
    let list = grouped.get(delivery.memberId);
    if (!list) {
      list = [];
      grouped.set(delivery.memberId, list);
      order.push(delivery.memberId);
    }
    list.push(delivery);
  }
  return order.flatMap(memberId => {
    const list = grouped.get(memberId) ?? [];
    const first = list[0];
    if (!first) return [];
    let chosen = first;
    let latestPublished: GroupViewDelivery | undefined = first.outputMessageId ? first : undefined;
    for (const candidate of list.slice(1)) {
      if (candidate.outputMessageId && (!latestPublished || candidate.ordinal >= latestPublished.ordinal)) {
        latestPublished = candidate;
      }
      const chosenLive = LIVE_RANK[chosen.state] ?? 0;
      const candidateLive = LIVE_RANK[candidate.state] ?? 0;
      if (candidateLive !== chosenLive) {
        if (candidateLive > chosenLive) chosen = candidate;
        continue;
      }
      if (chosenLive > 0) {
        if (candidate.ordinal >= chosen.ordinal) chosen = candidate;
        continue;
      }
      const chosenPendingExport = exportStatusKey(group, turn, chosen) === 'groups.export.pending';
      const candidatePendingExport = exportStatusKey(group, turn, candidate) === 'groups.export.pending';
      if (candidatePendingExport !== chosenPendingExport) {
        if (candidatePendingExport) chosen = candidate;
        continue;
      }
      if (candidate.ordinal >= chosen.ordinal) chosen = candidate;
    }
    const jumpDelivery = chosen.outputMessageId ? chosen : latestPublished;
    return [{ delivery: chosen, ...(jumpDelivery ? { jumpDelivery } : {}) }];
  });
}
