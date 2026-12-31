import { reportsBlocker } from '../../shared/group-report.js';
import { completedJointReport } from '../group-reply-folds.js';
import { engineName } from '../../shared/external-dispatch.js';
import { defaultStatisticsTurn, statisticsDeliveries } from '../group-statistics.js';
import { stopDisplayedMember, stopDisplayedTurn } from '../group-member-stop.js';
import {
  deliveryBotInfo,
  deliveryDotState,
  deliveryReasonKey,
  deliveryStatusKey,
  deliveryStepPhase,
  disambiguatedName,
  formatDeliveryDuration,
  hasLiveDeliveryTimer,
  roundReplyProgress,
  memberRoleLabel,
  roundMemberSummaries,
  turnWorkerDeliveries,
} from '../group-turn-status.js';
import { GroupRelayDetails } from './RelayDetails.js';
import { GroupDiscussionProgress } from './GroupDiscussionProgress.js';
import { GroupMemberStatistics } from './GroupStatistics.js';
import { Button, Menu, StateDot } from '@deepseek-ai/dsh-client-ui-primitives';
import { Fragment, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupTurn, GroupView, GroupViewDelivery } from '../../shared/groups.js';
import { groupExportReviewStatus } from '../../shared/group-export-review.js';
import { type GroupActions, unwrapGroup } from '../groups-state.js';
import type { BotCatalog } from '../state.js';
import { sessionStatusStore } from '../session-status.js';
import type { ExecutionBridge } from '../group-execution.js';
import { GroupMemberProcess, GroupPermissionDenialProbe } from './GroupMemberProcess.js';
import { BotAvatar } from './BotAvatar.js';
import { ReportIssue } from './ReportIssue.js';
import { groupFailureCode, groupFailureText } from '../group-failure.js';
import { groupMemoryWriteCounts, guestQuestionStatus } from '../group-management.js';
import { exportStatusKey, GroupTurnAttention, turnExportStatus } from './GroupExportReview.js';
import { GroupExportQueueLink } from './GroupExportQueue.js';
import styles from '../styles/groups.module.css';

// Native approval and question decisions stay in the child composer. Observe
// only its public status and release the subscription with the last live row.
function useWorkerStatuses(bridge?: ExecutionBridge) {
  const ctx = bridge?.ctx;
  const store = ctx && sessionStatusStore(ctx);
  const subscribe = useCallback((listener: () => void) => {
    if (!ctx || !store) return () => {};
    return ctx.effect(() => store.subscribe(listener), 'dsh-bot: running group interactions');
  }, [ctx, store]);
  return useSyncExternalStore(subscribe, () => store?.getSnapshot());
}

function pendingWorkerLabel(pending: unknown, child: string):
  'workStatus.state.approval' | 'workStatus.state.input' | 'execution.pendingInteraction' | undefined {
  if (!pending) return;
  if (typeof pending === 'object' && 'sessionId' in pending && pending.sessionId !== child) return;
  const kind = typeof pending === 'object' && 'kind' in pending ? pending.kind : pending;
  if (kind === 'approval') return 'workStatus.state.approval';
  if (kind === 'question') return 'workStatus.state.input';
  return 'execution.pendingInteraction';
}

// Only a visibly published, uneventful reply can stand in for the status
// strip. Partial pages and unconfirmed receipts keep the full presentation.
function settledReplies(view: GroupView, turn: GroupTurn, rows: GroupViewDelivery[]) {
  if (turn.state !== 'idle' && turn.state !== 'completed') return false;
  if (turn.discussion || turn.leaderMemberId || turn.supervised || turn.guestQuestion || turn.proactive ||
      turn.memoryStatusOnly || turn.followups?.length || turn.stoppedMemberIds?.length || view.group.supergroup) return false;
  if (rows.length !== 1 && !completedJointReport(turn, rows)) return false;
  if (rows.length === 1 && (turn.orderedMemberIds.length !== 1 || rows[0]?.memberId !== turn.orderedMemberIds[0])) return false;
  return rows.every(row => {
    if (row.codex || row.state !== 'completed' || row.reasonCode || row.failure || row.skipped || row.memoryWriteStatus || !row.outputMessageId ||
        row.reviewVerdict === 'fail' || (row.stopReason && row.stopReason !== 'completed')) return false;
    const message = view.messages.find(m => m.id === row.outputMessageId && m.turnId === turn.id && m.seq === row.outputSeq);
    return message?.authorKind === 'bot' && !message.failure && (!message.stopReason || message.stopReason === 'completed') &&
      !reportsBlocker(message.text);
  });
}

/** One disclosure owned by the original question, never by its replies or the composer. */
export function GroupTurnExecution({ view, turn, actions, bots, onOpenExecution, onJumpToReply, executionBridge, renderFactorySlot, onStopTurn, onRequestSupplement, t }: {
  view: GroupView; turn: GroupTurn; actions: GroupActions; bots: BotCatalog;
  onOpenExecution(childId: string): void;
  /** Present only inside the group chat where published replies can be revealed and focused. */
  onJumpToReply?: ((delivery: GroupViewDelivery, signal: AbortSignal) => Promise<boolean> | boolean | undefined) | null;
  executionBridge?: ExecutionBridge; renderFactorySlot?: PropsRenderFactories['renderFactorySlot'];
  onStopTurn?: (() => Promise<void>) | null;
  /** null suppresses group-root draft controls in a projected main conversation. */
  onRequestSupplement?: ((deliveryId: string) => void) | null;
} & PropsLocale<'dsh-bot'>) {
  const key = { groupId: view.group.id, groupCreatedAt: view.group.createdAt };
  const expansionKey = JSON.stringify([key.groupId, key.groupCreatedAt, turn.id]);
  const [choice, setChoice] = useState(() => actions.turnExpansion.get(expansionKey));
  const bodyId = useId();
  const botState = useSyncExternalStore(bots.subscribe, bots.getSnapshot);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const [unavailableAt, setUnavailableAt] = useState<string>();
  const messageWindow = JSON.stringify([expansionKey, view.messages.length, view.messages[0]?.id, view.messages.at(-1)?.id]);
  const replyUnavailable = unavailableAt === messageWindow;
  const jump = useRef<AbortController>();
  useEffect(() => () => jump.current?.abort(), []);
  const lock = useRef(false);
  const active = ['accepted', 'running', 'paused'].includes(turn.state);
  const expanded = choice ?? false;
  const [menu, setMenu] = useState<string>();
  const disabled = busy || view.group.archived || view.group.state !== 'ready';
  // A persistent worker can have several deliveries. Its native trace appears only once.
  const workers = statisticsDeliveries(view, turn.id);
  const deliveries = workers.map(row => row.delivery);
  const turnWorkers = turnWorkerDeliveries(view, turn.id);
  const engines = [...new Set(deliveries.flatMap(d => d.codex ? [engineName(d.codex)] : []))];
  const readable = workers.filter(row => !row.conflict).map(row => row.delivery);
  const running = active && !turn.guestQuestion && !turn.memoryStatusOnly && !view.group.supergroup && executionBridge
    ? readable.filter(row => row.state === 'running' && row.childSessionId && !row.codex) : [];
  const statuses = useWorkerStatuses(running.length ? executionBridge : undefined);
  const interaction = (delivery: GroupViewDelivery) => {
    const child = delivery.childSessionId;
    if (!child || !running.includes(delivery)) return;
    const pending = pendingWorkerLabel(statuses?.get(child)?.pendingInteraction, child);
    return { child, pending, action: pending ? t('execution.reviewInteraction') : t('execution.inspectWorker') };
  };
  const turnDeliveries = view.deliveries.filter(delivery => delivery.turnId === turn.id);
  const exportState = turnExportStatus(view.group, turn, turnDeliveries);
  const hasReview = turnDeliveries.some(delivery => groupExportReviewStatus(view.group, turn, delivery) === 'pending');
  const botRecords = botState.entries.map(row => row.bot);
  const participants = turnWorkers.map(delivery => ({ delivery, ...deliveryBotInfo(view, turn, botRecords, delivery) }));
  const peerIdentities = [
    ...(view.members ?? []).map(member => ({ delivery: { bot: member.bot }, ...deliveryBotInfo(view, turn, botRecords, { bot: member.bot }) })),
    ...participants,
  ];
  const identityOf = (delivery: GroupViewDelivery) => {
    const entry = peerIdentities.find(row => row.delivery === delivery)
      ?? { delivery, ...deliveryBotInfo(view, turn, botRecords, delivery) };
    return {
      name: disambiguatedName(delivery, entry.baseName, peerIdentities),
      avatarBot: entry.avatarBot,
    };
  };
  const nameOf = (delivery: GroupViewDelivery) => identityOf(delivery).name;
  const needsLiveClock = !turn.guestQuestion && hasLiveDeliveryTimer(turnWorkers);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!needsLiveClock) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [needsLiveClock]);
  const memberSummaries = !turn.guestQuestion ? roundMemberSummaries(view.group, turn, turnWorkers) : [];
  const progress = roundReplyProgress(turn, turnWorkers, turnDeliveries);
  const participantCount = new Set([...turn.orderedMemberIds, ...turnWorkers.map(row => row.memberId)]).size;
  const versionLabel = (delivery?: GroupViewDelivery) => {
    const number = delivery?.outputMessageId && progress?.versions.get(delivery.outputMessageId);
    return number && progress && (!turn.leaderMemberId || progress.versions.size > 1)
      ? { number, label: t(turn.leaderMemberId ? 'execution.summaryNumber' : 'execution.returnNumber', { number }) }
      : undefined;
  };
  const summaryVersion = (delivery?: GroupViewDelivery) => {
    const version = versionLabel(delivery);
    return version ? <span className={styles.memberMetaTag} data-group-summary-version={version.number}>{version.label}</span> : null;
  };
  const jumpToReply = (delivery: GroupViewDelivery) => {
    if (!onJumpToReply || !delivery.outputMessageId) return;
    jump.current?.abort();
    const controller = new AbortController();
    jump.current = controller;
    setUnavailableAt(undefined);
    void (async () => {
      try {
        if (await onJumpToReply(delivery, controller.signal) !== false) return;
      } catch {
        // History may have become unavailable while loading.
      }
      if (!controller.signal.aborted) setUnavailableAt(messageWindow);
    })();
  };
  // Only the latest question is observed while collapsed, bounding retained child histories.
  const latest = defaultStatisticsTurn(view.turns)?.id === turn.id;
  const [deniedChildren, setDeniedChildren] = useState<ReadonlySet<string>>(() => new Set());
  const reportDenial = useCallback((childId: string, denied: boolean) => setDeniedChildren(current => {
    if (current.has(childId) === denied) return current;
    const next = new Set(current); if (denied) next.add(childId); else next.delete(childId); return next;
  }), []);
  // Rejection notices describe this turn's participants, not bystanders with the same display name.
  const deniedNames = [...new Set(participants.flatMap(({ delivery, baseName }) =>
    delivery.childSessionId && deniedChildren.has(delivery.childSessionId) && readable.includes(delivery)
      ? [disambiguatedName(delivery, baseName, participants)] : []))];
  const perform = async (work: () => Promise<unknown>) => {
    if (lock.current || disabled) return;
    lock.current = true; setBusy(true); setFailed(false);
    try {
      await work();
      await Promise.all([actions.messageView(key).refresh(), actions.catalog.refresh()]);
    } catch { setFailed(true); }
    finally { lock.current = false; setBusy(false); }
  };
  const supplement = (deliveryId: string) => {
    if (onRequestSupplement) { onRequestSupplement(deliveryId); return; }
    actions.patchDraft(view.group.rootSessionId, draft => ({ ...draft,
      followup: { turnId: turn.id, deliveryId }, replyTo: undefined, mentions: [], mentionBindings: [] }));
    const composer = [...document.querySelectorAll<HTMLElement>('[data-workspace-group-composer]')]
      .find(element => element.dataset.workspaceGroupComposer === view.group.rootSessionId);
    composer?.querySelector('textarea')?.focus();
  };
  const canSupplement = (delivery: GroupView['deliveries'][number]) =>
    active && delivery.state === 'running' && !delivery.codex && !turn.guestQuestion && onRequestSupplement !== null;
  const runningSupplementable = turnWorkers.filter(canSupplement);
  const stepsByChild = new Map<string, GroupViewDelivery[]>();
  if (expanded) for (const step of turnWorkers) {
    if (!step.childSessionId) continue;
    const steps = stepsByChild.get(step.childSessionId) ?? [];
    steps.push(step);
    stepsByChild.set(step.childSessionId, steps);
  }
  const compact = !expanded && !exportState && !hasReview && !failed && !deniedNames.length && !replyUnavailable &&
    !workers.some(row => row.conflict) && settledReplies(view, turn, turnDeliveries);
  return <section className={styles.inlineExecution} data-group-turn={turn.id} data-group-turn-state={turn.state}
    data-group-turn-compact={compact ? '' : undefined}>
    <button type="button" className={styles.turnSummary} aria-expanded={expanded} aria-controls={bodyId} onClick={() => {
      actions.turnExpansion.set(expansionKey, !expanded); setChoice(!expanded);
    }}>
      <span className={styles.executionChevron} aria-hidden="true">{expanded ? '▾' : '▸'}</span>
      <span>{engines.length > 0 && `${engines.join(' / ')} · `}{t(turn.guestQuestion?.via ? 'groups.relay.marker' : 'groups.executionDetails')}</span>
      {!compact && <span className={styles.turnSummaryState} data-group-guest-status={turn.guestQuestion && turn.id}>{guestQuestionStatus(view, turn, t) ?? t('groups.turnSummary', { count: participantCount,
        state: t(exportState ?? `groups.${turn.state}`) })}{!turn.guestQuestion?.via && <GroupTurnAttention group={view.group} turn={turn} deliveries={turnDeliveries} t={t} />}</span>}
    </button>
    {active && onStopTurn !== null && <button type="button" className={styles.stopTurn} disabled={disabled} onClick={() => {
      void perform(async () => onStopTurn ? onStopTurn() : stopDisplayedTurn(actions, view, turn));
    }}>{t('execution.stopTurn')}</button>}
    {turn.discussion ? <GroupDiscussionProgress view={view} turn={turn} bots={botRecords} t={t} /> : !compact && progress && <span className={styles.executionMeta} data-group-reply-progress="">
      {t('execution.replyProgress', { replied: progress.replied, total: progress.total })}
    </span>}
    {failed && <p role="alert">{t('groups.conflict')}</p>}
    {!expanded && !compact && memberSummaries.length > 0 && (
      <ul className={styles.memberStatusList} data-group-member-statuses="" aria-label={t('execution.memberStatuses')}>
        {memberSummaries.map(({ delivery, jumpDelivery }) => {
          const { name, avatarBot } = identityOf(delivery);
          const exportStatus = exportStatusKey(view.group, turn, delivery);
          const native = interaction(delivery);
          const stateLabel = t(native?.pending ?? deliveryStatusKey(delivery, exportStatus));
          const dotState = native?.pending ? 'warning' : deliveryDotState(delivery, exportStatus);
          const phaseKey = deliveryStepPhase(turn, delivery);
          const duration = formatDeliveryDuration(delivery, now, t);
          const role = memberRoleLabel(view.group, delivery);
          const isLeader = turn.leaderMemberId === delivery.memberId;
          const jumpTarget = !turn.memoryStatusOnly ? jumpDelivery : undefined;
          const canJump = Boolean(onJumpToReply && jumpTarget?.outputMessageId);
          const canStop = active && onStopTurn !== null && turn.protocol === 2 && delivery.state === 'running'
            && !turn.stoppedMemberIds?.includes(delivery.memberId) && readable.includes(delivery)
            && turnWorkers.filter(row => row.memberId === delivery.memberId && row.state === 'running').length === 1;
          const phaseLabel = isLeader && phaseKey ? t(phaseKey) : undefined;
          const version = versionLabel(jumpTarget)?.label;
          const summaryTitle = [name, isLeader ? t('execution.leaderTag') : undefined, phaseLabel, role, version, stateLabel, duration].filter(Boolean).join(' · ');
          const ariaState = [phaseLabel, version, stateLabel].filter(Boolean).join(' · ');
          const content = <>
            <BotAvatar bot={avatarBot} size={16} />
            <StateDot state={dotState} />
            <span className={styles.memberStatusName}>{name}</span>
            {isLeader && <span className={styles.memberRoleTag}>{t('execution.leaderTag')}</span>}
            {phaseLabel && <span className={styles.memberRoleTag} data-group-delivery-phase={phaseKey}>{phaseLabel}</span>}
            {summaryVersion(jumpTarget)}
            <span className={styles.memberStatusState}>{stateLabel}</span>
            {duration && <span className={styles.memberStatusDuration} data-group-delivery-duration={delivery.id}>{duration}</span>}
            {canJump && <span className={styles.memberJumpMark} aria-hidden="true">↓</span>}
          </>;
          return (
            <li key={delivery.memberId} data-group-member-status={delivery.id} data-group-delivery-state={delivery.state} data-group-delivery-tone={dotState}>
              {canJump && jumpTarget ? (
                <button
                  type="button"
                  className={`${styles.memberStatusChip} ${styles.memberStatusJump}`}
                  data-group-jump-reply={jumpTarget.outputMessageId}
                  title={summaryTitle}
                  aria-label={t('execution.jumpToMemberReply', { name, state: ariaState })}
                  onClick={() => jumpToReply(jumpTarget)}
                >
                  {content}
                </button>
              ) : (
                <span className={styles.memberStatusChip} title={summaryTitle}>
                  {content}
                </span>
              )}
              {native && <button type="button" className={styles.workerDetails}
                data-group-worker-details={delivery.id}
                aria-label={t('execution.openWorker', { name, state: stateLabel, action: native.action })}
                onClick={() => onOpenExecution(native.child)}>{native.action}</button>}
              {canStop && <button type="button" className={styles.stopMember} disabled={disabled}
                data-group-stop-member={delivery.id} aria-label={t('execution.stopNamed', { name })}
                title={t('execution.stopNamed', { name })}
                onClick={() => void perform(() => stopDisplayedMember(actions, view, turn, delivery))}>
                {t('execution.stopShort')}
              </button>}
            </li>
          );
        })}
      </ul>
    )}
    {!expanded && runningSupplementable.length > 0 && (
      <div className={styles.runningSupplementBar} data-group-running-supplement="">
        {runningSupplementable.map(delivery => {
          const { name: memberName, avatarBot: memberBot } = identityOf(delivery);
          return (
            <Button
              key={delivery.id}
              variant="outline"
              size="sm"
              className={styles.supplementAction}
              data-group-supplement-action={delivery.id}
              disabled={disabled}
              aria-label={t('groups.supplementMember', { name: memberName })}
              onClick={() => supplement(delivery.id)}
            >
              <BotAvatar bot={memberBot} size={16} />
              <span>{t('groups.supplementMember', { name: memberName })}</span>
            </Button>
          );
        })}
      </div>
    )}
    {replyUnavailable && <p role="status" className={styles.executionMeta} data-group-reply-unavailable="">{t('execution.replyUnavailable')}</p>}
    {latest && !turn.guestQuestion && executionBridge && readable.map(delivery => delivery.childSessionId && !['pending', 'starting'].includes(delivery.state) &&
      <GroupPermissionDenialProbe key={delivery.childSessionId} parentId={view.group.rootSessionId} childId={delivery.childSessionId}
        inputId={delivery.childMessageId} bridge={executionBridge} onChange={reportDenial} />)}
    {latest && deniedNames.length > 0 && <p role="status" className={styles.permissionDenied} data-group-permission-denied="">
      {t('groups.permissionDenied', { names: new Intl.ListFormat(t('activity.locale'), { type: 'conjunction' }).format(deniedNames) })}</p>}
    {/* A failed member without a reply message would otherwise show its cause only inside the collapsed details. */}
    {deliveries.flatMap(delivery => delivery.state === 'failed' && delivery.failure && !delivery.outputMessageId ? [{ delivery, failure: delivery.failure }] : [])
      .map(({ delivery, failure }) => <Fragment key={delivery.id}><p role="status" className={styles.memberFailure} data-group-member-failure={delivery.id}>
        {t('groups.memberFailed', { name: nameOf(delivery), reason: groupFailureText(failure, t) })}
        {groupFailureCode(failure) && <span className={styles.failureCode}>{groupFailureCode(failure)}</span>}
        {failure.requestId && <span>{t('groups.failureRequestId')} <code className={styles.failureRequestId}>{failure.requestId}</code></span>}
      </p><ReportIssue feature="groups" code={failure.code} status={failure.status} t={t} /></Fragment>)}
    {!turn.guestQuestion?.via && !expanded && exportState === 'groups.export.pending' && <p role="status">{t('groups.export.pending')}</p>}
    {hasReview && <GroupExportQueueLink view={view} actions={actions} t={t} />}
    {exportState === 'groups.export.expiredStatus' && <GroupExportQueueLink view={view} actions={actions} stale t={t} />}
    {turn.memoryStatusOnly && <p role="status">{t('groups.memoryStatus.summary', groupMemoryWriteCounts(deliveries))}</p>}
    <div id={bodyId} hidden={!expanded}>
      {expanded && !view.group.supergroup && turnDeliveries.some(row => row.contextTruncated) &&
        <p className={styles.executionMeta}>{t('groups.historyOmitted')}</p>}
      {expanded && <GroupRelayDetails actions={actions} view={view} turn={turn} deliveries={turnDeliveries} t={t} />}
      {turn.state === 'paused' && <p role="status">{t('execution.budgetPaused')} <button type="button" disabled={disabled} onClick={() => {
        void perform(async () => unwrapGroup(await actions.remote().continueTurn(key, turn.id, turn.revision)));
      }}>{t('execution.continue')}</button></p>}
      {workers.filter(({ delivery }) => !turn.guestQuestion?.via || (active && ['pending', 'starting', 'running'].includes(delivery.state))).map(({ delivery, conflict }) => {
        const previous = !conflict && delivery.childSessionId
          ? stepsByChild.get(delivery.childSessionId)?.filter(step => step.id !== delivery.id && step.memberId === delivery.memberId)
          : undefined;
        const { name, avatarBot } = identityOf(delivery);
        const exportStatus = exportStatusKey(view.group, turn, delivery);
        const native = interaction(delivery);
        const stateLabel = t(native?.pending ?? deliveryStatusKey(delivery, exportStatus));
        const reasonKey = deliveryReasonKey(delivery, exportStatus);
        const dotState = native?.pending ? 'warning' : deliveryDotState(delivery, exportStatus);
        const phaseKey = deliveryStepPhase(turn, delivery);
        const role = memberRoleLabel(view.group, delivery);
        const duration = !turn.guestQuestion ? formatDeliveryDuration(delivery, now, t) : undefined;
        const jumpTarget = delivery.outputMessageId
          ? delivery
          : delivery.childSessionId
            ? turnWorkers
                .filter(row => row.memberId === delivery.memberId && row.childSessionId === delivery.childSessionId && row.outputMessageId)
                .sort((a, b) => b.ordinal - a.ordinal)[0]
            : undefined;
        const canJump = Boolean(onJumpToReply && jumpTarget?.outputMessageId && !turn.memoryStatusOnly);
        const menuItems = [
          ...(delivery.state === 'running' && !delivery.codex && !turn.guestQuestion && onRequestSupplement !== null ? [{ id: 'supplement', label: t('groups.supplement') }] : []),
          ...(turn.protocol === 2 ? [{ id: 'stop', label: t('execution.stopMember'), danger: true }] : []),
        ];
        return <div key={delivery.id} className={styles.memberExecution} data-group-execution-card={delivery.id} data-group-delivery-state={delivery.state} data-group-delivery-tone={dotState}>
        <div className={styles.delivery}>
        <BotAvatar bot={avatarBot} size={22} />
        <strong>{name}</strong>
        {summaryVersion(delivery)}
        {phaseKey && <span className={styles.memberMetaTag} data-group-delivery-phase={phaseKey}>{t(phaseKey)}</span>}
        {role && <span className={styles.memberMetaTag}>{role}</span>}
        {delivery.codex && <span className={styles.memberMetaTag}>{engineName(delivery.codex)}</span>}
        <span className={styles.deliveryState}><StateDot state={dotState} /><span>{stateLabel}</span></span>
        {duration && <span className={styles.memberDuration} data-group-delivery-duration={delivery.id}>{duration}</span>}
        {turn.memoryStatusOnly && <span>{t(`groups.memoryStatus.${delivery.memoryWriteStatus ?? 'unverified'}`)}</span>}
        {reasonKey && reasonKey !== deliveryStatusKey(delivery, exportStatus) && <span>{t(reasonKey)}</span>}
        {delivery.failure && <span className={styles.failureReason}>{groupFailureText(delivery.failure, t)}</span>}
        {delivery.failure?.requestId && <span>{t('groups.failureRequestId')} <code className={styles.failureRequestId}>{delivery.failure.requestId}</code></span>}
        {canJump && jumpTarget && (
          <Button variant="ghost" size="sm" data-group-jump-reply={jumpTarget.outputMessageId} onClick={() => jumpToReply(jumpTarget)}>
            {t('execution.jumpToReply')}
          </Button>
        )}
        {!turn.guestQuestion && delivery.childSessionId && (conflict ? <span>{t('execution.unavailable')}</span> :
          <Button variant="ghost" onClick={() => { if (delivery.childSessionId) onOpenExecution(delivery.childSessionId); }}>{native?.pending ? native.action : t('execution.viewDetails')}</Button>)}
        {canSupplement(delivery) && (
          <Button
            variant="outline"
            size="sm"
            className={styles.supplementAction}
            data-group-supplement-action={delivery.id}
            disabled={disabled}
            aria-label={t('groups.supplementMember', { name })}
            onClick={() => supplement(delivery.id)}
          >
            {t('groups.supplementShort')}
          </Button>
        )}
        {active && (delivery.state === 'running' || (turn.protocol === 2 && ['starting', 'pending'].includes(delivery.state))) && menuItems.length > 0 && <Menu
          open={menu === delivery.id} onClose={() => setMenu(undefined)} align="end" portal autoFocus
          anchor={<Button variant="ghost" disabled={disabled} aria-label={t('execution.memberActions', { name })} aria-expanded={menu === delivery.id} aria-haspopup="menu" onClick={() => setMenu(menu === delivery.id ? undefined : delivery.id)}>···</Button>}
          items={menuItems}
          onSelect={id => { setMenu(undefined); if (id === 'supplement') supplement(delivery.id); else void perform(() => stopDisplayedMember(actions, view, turn, delivery)); }} />}

        </div>

        {!turn.guestQuestion && previous?.map(step => {
          const status = exportStatusKey(view.group, turn, step);
          const tone = deliveryDotState(step, status);
          const phase = deliveryStepPhase(turn, step);
          const elapsed = formatDeliveryDuration(step, now, t);
          return <div key={step.id} className={styles.delivery} data-group-prior-step={step.id} data-group-delivery-tone={tone}>
            <span>{t('execution.previousStep')}</span>
            {phase && <span>{t(phase)}</span>}
            {summaryVersion(step)}
            {step.outputMessageId && onJumpToReply && !turn.memoryStatusOnly && step.outputMessageId !== jumpTarget?.outputMessageId &&
              <Button variant="ghost" size="sm" data-group-jump-reply={step.outputMessageId} onClick={() => jumpToReply(step)}>
                {t('execution.jumpToReply')}
              </Button>}
            <span className={styles.deliveryState}><StateDot state={tone} /><span>{t(deliveryStatusKey(step, status))}</span></span>
            {elapsed && <span className={styles.memberDuration}>{elapsed}</span>}
          </div>;
        })}
        {expanded && !turn.guestQuestion?.via && executionBridge?.statistics && workers.find(row => row.delivery.memberId === delivery.memberId)?.delivery === delivery && <GroupMemberStatistics bridge={executionBridge} view={view} parentId={view.group.rootSessionId} workers={workers.filter(row => row.delivery.memberId === delivery.memberId)} t={t} />}
        {expanded && !conflict && !turn.guestQuestion && !turn.memoryStatusOnly && delivery.childSessionId && executionBridge && renderFactorySlot && <GroupMemberProcess
          key={delivery.childSessionId} parentId={view.group.rootSessionId} childId={delivery.childSessionId}
          readyToRead={!['pending', 'starting'].includes(delivery.state)} bridge={executionBridge} renderFactorySlot={renderFactorySlot} t={t} />}
      </div>})}
      {!turn.guestQuestion && turn.protocol === 2 && <details className={styles.executionMeta}><summary>{t('execution.advanced')}</summary><p>{t('execution.allowance')} · {turn.automaticExecutions ?? 0} / {turn.continuationAllowance ?? 0}</p></details>}
    </div>
  </section>;
}
