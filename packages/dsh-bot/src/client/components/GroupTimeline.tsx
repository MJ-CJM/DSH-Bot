/** biome-ignore-all lint/a11y/noNoninteractiveTabindex: The scrollable log must be reachable for keyboard users. */
import { replyMismatch } from '../../shared/group-reply-format.js';
import { reportsBlocker } from '../../shared/group-report.js';
import { executorNames } from '../../shared/external-dispatch.js';
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { IconChevronDownOutlineRegular, ImageLightbox, MarkdownText, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupAttachment, GroupMember, GroupView } from '../../shared/groups.js';
import { sameBot } from '../../shared/identity.js';
import { groupExportReviewStatus } from '../../shared/group-export-review.js';
import type { BotRecord } from '../../shared/schema.js';
import { BotAvatar } from './BotAvatar.js';
import { GroupChannelBadge } from './GroupChannelBadge.js';
import { GroupRelayDetails } from './RelayDetails.js';
import { GroupDiscussionProgress } from './GroupDiscussionProgress.js';
import { ReportIssue } from './ReportIssue.js';
import { groupFailureCode, groupStopText } from '../group-failure.js';
import { formatBytes } from '../format-bytes.js';
import { deliveryStatusKey, deliveryReasonKey } from '../group-turn-status.js';
import { groupMemoryWriteCounts, guestQuestionStatus } from '../group-management.js';
import { groupMessagePreview, groupReplyPreview, isLongGroupText } from '../group-reply-preview.js';
export { groupMessagePreview, isLongGroupReply } from '../group-reply-preview.js';
import styles from '../styles/groups.module.css';
import type { GroupActions } from '../groups-state.js';
import { exportStatusKey, GroupTurnAttention, turnExportStatus } from './GroupExportReview.js';
import { GroupExportQueueLink } from './GroupExportQueue.js';
import { GroupReplyTools, useGroupReplyFold, useProcessVisible } from './GroupReplyFolds.js';
import { autoFoldLongReplies, completedJointReport, type RoundReplyFolds } from '../group-reply-folds.js';
import type { ComponentProps } from 'react';
type Message = GroupView['messages'][number];
type Turn = GroupView['turns'][number];
/** Membership is an authoritative fact, not a fabricated chat message. Host
 * GroupMembers.create uses one timestamp for the group and its initial roster;
 * edit preserves that timestamp for retained members. This bounded projection
 * only anchors later admissions within the available Host message window. */
export function memberJoinsForMessage(view: GroupView, message: Message, position: 'before' | 'after'): GroupMember[] {
  const messages = [...view.messages].sort((a, b) => a.seq - b.seq);
  if (!messages.some(row => row.id === message.id)) return [];
  return view.members.filter(member => {
    if (member.joinedAt <= view.group.createdAt) return false;
    // A paged-out earlier admission must not move into the current window.
    if (view.hasEarlier && member.joinedAt < (messages[0]?.at ?? 0)) return false;
    const anchor = messages.find(row => row.at >= member.joinedAt) ?? messages.at(-1);
    return anchor?.id === message.id && (member.joinedAt <= anchor.at ? position === 'before' : position === 'after');
  }).sort((a, b) => a.joinedAt - b.joinedAt || a.order - b.order);
}
export function GroupMemberJoins({ view, message, bots, position, t }: {
  view: GroupView; message: Message; bots: readonly BotRecord[]; position: 'before' | 'after';
} & PropsLocale<'dsh-bot'>) {
  const joined = memberJoinsForMessage(view, message, position);
  const latest = joined.at(-1);
  if (!latest) return null;
  const hasHistory = view.hasEarlier || view.messages.some(row => row.at < latest.joinedAt);
  return <>{joined.map(member => {
    const bot = bots.find(row => row.id === member.bot.botId && row.createdAt === member.bot.botCreatedAt);
    const speaker = view.messages.find(row => row.speaker?.bot.botId === member.bot.botId && row.speaker.bot.botCreatedAt === member.bot.botCreatedAt)?.speaker;
    const name = bot?.name ?? speaker?.name ?? member.bot.botId;
    return <div className={styles.memberJoin} key={member.id} data-group-member-joined={member.id}>
      <BotAvatar size={18} bot={bot ?? { id: member.bot.botId, avatar: speaker?.avatar, avatarColor: speaker?.avatarColor, avatarVariant: speaker?.avatarVariant }} />
      <span>{t('groups.memberJoined', { name })}</span><time dateTime={new Date(member.joinedAt).toISOString()}>{new Date(member.joinedAt).toLocaleTimeString(t('activity.locale'), { hour: '2-digit', minute: '2-digit' })}</time>
    </div>;
  })}
    {hasHistory && !view.group.supergroup && <p className={styles.joinHistoryHint}>{t('groups.joinHistoryHint')}</p>}
  </>;
}
export function GroupMessageCard({ message: m, channelRoster, supervisedCwd, members, bots, quoted, quotedLoading = false, hideQuote = false, reviewSource = false, sourceLabel, allowExecutionSource = true, labels, onReply, onOpenSession, onOpenAttachment, onPreviewAttachment, onJump, fold, t }: {
  members?: GroupView['members']; bots?: readonly BotRecord[];
  message: Message; quoted?: Message; quotedLoading?: boolean; onJump?(id: string): void; labels: MarkdownLabels; onReply(message: Message): void;
  /** The reply answers this round's own question, which is already shown right above it. */
  hideQuote?: boolean; reviewSource?: boolean;
  channelRoster?: GroupActions['channelRoster'];
  supervisedCwd?: string;
  sourceLabel?: string; allowExecutionSource?: boolean;
  fold?: { expanded: boolean; toggle(): void };
  onOpenSession(id: string): Promise<void>;
  onOpenAttachment(messageId: string, attachmentId: string): Promise<void>;
  onPreviewAttachment?(messageId: string, attachment: GroupAttachment['attachment']): Promise<string>;
} & PropsLocale<'dsh-bot'>) {
  const [opening, setOpening] = useState(false), [openError, setOpenError] = useState(false);
  const [preview, setPreview] = useState<{ src: string; alt: string }>();
  const disclosure = fold;
  const partial = Boolean(m.failure || ['error', 'aborted', 'max-tokens', 'refusal'].includes(m.stopReason ?? ''));
  const collapsed = disclosure?.expanded === false;
  const evidence = collapsed && reviewSource && !partial && !reportsBlocker(m.text);
  const longText = isLongGroupText(m.text);
  const bodyId = useId(), headerButton = useRef<HTMLButtonElement>(null);
  const returnToHeader = useRef(false);
  const excerpt = useMemo(() => collapsed ? groupReplyPreview(m.text, quoted?.text) : '', [collapsed, m.text, quoted?.text]);
  useLayoutEffect(() => {
    if (!collapsed || !returnToHeader.current) return;
    returnToHeader.current = false;
    headerButton.current?.focus({ preventScroll: true });
    headerButton.current?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
  }, [collapsed]);
  // The checked worker bridge marks an expert tool request separately from
  // ordinary discussion. Never infer execution records from JSON-shaped text.
  const expertRequest = m.authorKind === 'bot' && m.stopReason === 'expert-request' && m.causeId?.startsWith('expert-request:');
  const proactiveSource = sourceLabel ?? t('proactive.groupSource');
  const authorOf = (message: Message) => {
    const speaker = message.speaker;
    if (!speaker) return message.authorKind === 'proactive' ? proactiveSource :
      t(message.authorKind === 'bot' ? 'groups.unknownBot' : 'groups.you');
    // Keep the published name even when the original Bot has been renamed.
    const duplicate = members?.some(member => !sameBot(member.bot, speaker.bot) &&
      bots?.some(bot => bot.id === member.bot.botId && bot.createdAt === member.bot.botCreatedAt && bot.name === speaker.name));
    return duplicate ? `${speaker.name} · ${speaker.bot.botId}` : speaker.name;
  };
  const author = authorOf(m);
  const mismatch = useMemo(() => !partial && !collapsed && m.authorKind === 'bot' && m.turnId && m.turnId === quoted?.turnId &&
    m.replyTo === quoted.id && quoted.authorKind === 'user' && !m.guestReply && !m.relayReply
    ? replyMismatch(quoted.text, m.text) : undefined, [collapsed, partial, m, quoted]);
  // A generated local reference is neither an artifact receipt nor a
  // reliable execution directory. Show the current setting separately.
  const showDirectory = supervisedCwd && !collapsed && m.authorKind === 'bot' && !m.guestReply && !m.relayReply &&
    /\bfile:\/\/|(?:^|[\s`'"(（:：])(?:~\/|[A-Za-z]:[\\/]|\/[^\s/]+\/)/iu.test(m.text);
  const foldLabel = t(collapsed ? 'groups.replies.expand' : 'groups.replies.collapse', { name: author });
  // Show the Bot's current binding only on its own group replies. Guest and
  // relay labels describe a different relationship with this conversation.
  const speaker = m.speaker?.bot;
  const linkedMember = channelRoster && speaker && m.authorKind === 'bot' && !m.guestReply && !m.relayReply &&
    members?.some(member => member.removedAt === undefined && sameBot(member.bot, speaker));
  const identity = <>
    {m.speaker && <BotAvatar bot={{ id: m.speaker.bot.botId, avatar: m.speaker.avatar,
      avatarColor: m.speaker.avatarColor, avatarVariant: m.speaker.avatarVariant }} size={28} label={m.speaker.name} />}
    <strong className={styles.messageAuthor} title={author}>{author}</strong>
    {linkedMember && <GroupChannelBadge source={channelRoster} bot={{ id: speaker.botId, createdAt: speaker.botCreatedAt }} t={t} />}
    {m.executor && <small>{executorNames[m.executor]}</small>}
    {m.relayReply && <small data-group-relay-author={m.speaker?.bot.botId}>{t('groups.relay.author')}</small>}
    {m.guestReply && <small data-group-guest-author={m.speaker?.bot.botId}>{t('groups.guest.author')}</small>}
  </>;
  const timestamp = <time dateTime={new Date(m.at).toISOString()} title={new Date(m.at).toLocaleString(t('activity.locale'))}>{new Date(m.at).toLocaleTimeString(t('activity.locale'), { hour: '2-digit', minute: '2-digit' })}</time>;
  return (
    <div className={`${styles.message} ${m.authorKind === 'user' ? styles.userMessage : styles.botMessage} ${collapsed ? styles.foldedReply : ''}`} data-group-review-source={evidence ? '' : undefined} data-group-message={m.id} data-group-author={m.authorKind}>
      <div className={`${styles.bar} ${styles.messageHeader}`}>
        {!collapsed && <>{identity}{timestamp}</>}
        {disclosure && <button type="button" ref={headerButton} className={styles.replyFoldToggle} data-group-reply-toggle={m.id}
          data-short-message={!longText ? '' : undefined}
          aria-expanded={disclosure.expanded} aria-controls={bodyId} aria-describedby={collapsed ? `${bodyId}-preview` : undefined}
          aria-label={foldLabel} title={foldLabel} onClick={disclosure.toggle}>
          {collapsed && identity}
          {collapsed && partial && <small>{t('groups.partial')}</small>}
          {collapsed && <span id={`${bodyId}-preview`} className={styles.replyFoldPreview} data-group-reply-preview="">{evidence ? t('groups.replies.reviewSource') : excerpt || m.attachments?.[0]?.attachment.name || t(m.attachments?.length ? 'groups.attachments' : 'groups.replies.fullText')}</span>}
          <span className={styles.replyFoldArrow} aria-hidden="true"><IconChevronDownOutlineRegular size={14} /></span>
        </button>}
        <button type="button" className={styles.replyAction} onClick={() => onReply(m)}>{t('groups.reply')}</button>
      </div>
      <div className={styles.messageContent} id={bodyId} hidden={collapsed}>
      {!collapsed && <>
      {quoted && !hideQuote && <blockquote className={styles.quote}><button type="button" onClick={() => onJump?.(quoted.id)}>
        <strong>{authorOf(quoted)}</strong> {groupMessagePreview(quoted.text)}</button>
      </blockquote>}
      {m.replyTo && !quoted && !hideQuote && <p className={styles.quote}>{t(quotedLoading ? 'groups.quoteLoading' : 'groups.quoteUnavailable')}</p>}
      {showDirectory && <aside className={styles.quote} data-group-path-note="">
        <strong>{t('groups.currentDirectory')}</strong> <bdi>{supervisedCwd}</bdi>
        <div>{t('groups.pathNote')}</div>
      </aside>}
      {expertRequest ? <details className={styles.executionMeta} data-group-expert-request={m.id}>
        <summary>{t('groups.expertRequest')}</summary><pre><code>{m.text}</code></pre>
      </details> : <MarkdownText text={m.text} labels={labels} />}
      {mismatch && <small className={styles.modeHint} data-reply-mismatch={mismatch.kind}>
        {mismatch.kind === 'han' ? t('groups.format.han', { count: mismatch.length }) :
          t(mismatch.kind === 'name' ? 'groups.format.name' : 'groups.format.number')}
      </small>}
      {Boolean(m.attachments?.length) && <ul className={styles.attachments} aria-label={t('groups.attachments')}>
        {[...new Map(m.attachments?.map(block => [`${block.type}:${block.attachment.attachmentId}`, block])).entries()].map(([id, block]) => <li key={id}>
          <span>{block.attachment.name ?? t('groups.image')} · {formatBytes(block.attachment.bytes, t('activity.locale'))}</span>
          <button type="button" disabled={opening} onClick={() => {
            setOpening(true); setOpenError(false);
            const action = block.type === 'image' && onPreviewAttachment
              ? onPreviewAttachment(m.id, block.attachment).then(src => { if (src) setPreview({ src, alt: block.attachment.name ?? t('groups.image') }); })
              : onOpenAttachment(m.id, block.attachment.attachmentId);
            void action.catch(() => setOpenError(true)).finally(() => setOpening(false));
          }}>{t('groups.openAttachment', { name: block.attachment.name ?? t('groups.image') })}</button>
        </li>)}
        {allowExecutionSource && m.childSessionId && <li><button type="button" onClick={() => { void onOpenSession(m.childSessionId ?? ''); }}>
          {t('groups.openArtifactSource')}
        </button></li>}
      </ul>}
      {openError && <p role="alert">{t('groups.attachmentUnavailable')}</p>}
      {m.hasNonText && <p>{t('groups.nonText')}</p>}
      {m.stopReason && ['error', 'aborted', 'max-tokens', 'refusal'].includes(m.stopReason) &&
        <p role="status" className={styles.stopStatus} data-group-stop={m.stopReason}>
          {t('groups.partial')} · {groupStopText(m.stopReason, m.failure, t)}
          {m.failure && groupFailureCode(m.failure) && <span className={styles.failureCode}>{groupFailureCode(m.failure)}</span>}
          {m.failure?.requestId && <span>{t('groups.failureRequestId')} <code className={styles.failureRequestId}>{m.failure.requestId}</code></span>}
        </p>}
      {m.stopReason === 'error' && <ReportIssue feature="groups" code={m.failure?.code} status={m.failure?.status} t={t} />}
      {disclosure && longText && <button type="button" className={styles.replyFoldFooter} data-group-reply-collapse={m.id} aria-controls={bodyId}
        onClick={() => { returnToHeader.current = true; disclosure.toggle(); }}>{t('groups.replies.collapseThis')}</button>}
      </>}
      </div>
      {preview && <ImageLightbox src={preview.src} alt={preview.alt}
        labels={{ dialog: t('groups.imagePreview'), close: t('actions.close') }} onClose={() => setPreview(undefined)} />}
    </div>
  );
}
/** Bot replies quote the round question by design; that question already sits right above the round. */
export function answersOwnQuestion(message: Message, turn: Turn | undefined): boolean {
  return message.authorKind === 'bot' && Boolean(turn && message.replyTo && message.replyTo === turn.inputMessageId);
}

export function coordinationDetail(turn: Turn | undefined, message: Message, deliveries: GroupView['deliveries']) {
  return Boolean(turn?.leaderMemberId && message.authorKind === 'bot' &&
    !deliveries.some(d => d.turnId === turn.id && d.memberId === turn.leaderMemberId && d.outputMessageId === message.id));
}

export function PublishedGroupMessage({ round, autoFold, detail, reportId, ...props }: ComponentProps<typeof GroupMessageCard> & { round?: RoundReplyFolds; autoFold: boolean; detail?: boolean; reportId?: string }) {
  const show = useProcessVisible(round);
  const fold = useGroupReplyFold(round, props.message, autoFold, reportId);
  if (round && detail && !show) return null;
  return <GroupMessageCard {...props} reviewSource={props.message.id === reportId} fold={fold} />;
}

export function GroupTimeline({ view, messages, lookup, expanded, onExpand, busy, onCancel, onReply, onOpenSession, onOpenAttachment, onPreviewAttachment, actions, t }: {
  actions?: GroupActions;
  view: GroupView; messages: Message[]; lookup(id: string): BotRecord | undefined;
  expanded: Record<string, boolean>; onExpand(id: string, open: boolean): void; busy: boolean;
  onCancel(turn: Turn): void; onReply(message: Message): void; onOpenSession(id: string): Promise<void>;
  onOpenAttachment(messageId: string, attachmentId: string): Promise<void>;
  onPreviewAttachment?(messageId: string, attachment: GroupAttachment['attachment']): Promise<string>;
} & PropsLocale<'dsh-bot'>) {
  const labels = useMemo<MarkdownLabels>(() => ({ code: { copyLabel: t('groups.markdownCopy'),
    copiedLabel: t('groups.markdownCopied') }, footnotes: t('groups.markdownFootnotes') }), [t]);
  const byId = new Map(messages.map(message => [message.id, message]));
  const turns = new Map(view.turns.map(turn => [turn.id, turn]));
  const group = { groupId: view.group.id, groupCreatedAt: view.group.createdAt };
  const memberBots = view.members.flatMap(member => { const bot = lookup(member.id); return bot ? [bot] : []; });
  const sourceLabel = view.group.supergroup ? t('groups.collaborationSource') : undefined;
  const executions = view.turns.filter(turn => turn.routing?.reason !== 'unmentioned');
  const active = executions.filter(turn => ['accepted', 'running'].includes(turn.state) || (turn.discussion && turn.state === 'paused'));
  return <>
    {active.length > 0 && <section className={styles.working} aria-label={t('groups.working')}>
      <strong role="status">{t('groups.working')}</strong>
      {active.map(turn => <div key={turn.id} className={styles.bar} data-group-working={turn.id}>
        <span>{byId.get(turn.inputMessageId)?.text.slice(0, 120) ?? t('groups.working')}</span>
        <button type="button" disabled={busy} onClick={() => onCancel(turn)}>{t('groups.cancelTurn')}</button>
      </div>)}
    </section>}
    <div className={styles.timeline} role="log" tabIndex={0} aria-label={t('groups.timeline')} aria-live="polite">
      {messages.map(message => {
        const turn = turns.get(message.turnId);
        const reportId = completedJointReport(turn, view.deliveries);
        const round = actions?.replyFolds?.forTurn(group, turn, message.turnId || message.id);
        return <div key={message.id}>
          <GroupMemberJoins view={view} message={message} bots={memberBots} position="before" t={t} />
          <PublishedGroupMessage channelRoster={actions?.channelRoster} supervisedCwd={turn?.supervised ? view.group.cwd : undefined} members={view.members} bots={memberBots} detail={coordinationDetail(turn, message, view.deliveries)} round={round} reportId={reportId} autoFold={autoFoldLongReplies(turn)} message={message} sourceLabel={sourceLabel} allowExecutionSource={!turn?.guestQuestion}
            quoted={message.replyTo ? byId.get(message.replyTo) : undefined} hideQuote={answersOwnQuestion(message, turn)} labels={labels} onReply={onReply}
            onOpenSession={onOpenSession} onOpenAttachment={onOpenAttachment} onPreviewAttachment={onPreviewAttachment} t={t} />
          <GroupMemberJoins view={view} message={message} bots={memberBots} position="after" t={t} />
          {turn?.guestQuestion && turn.inputMessageId === message.id && <p role="status">{guestQuestionStatus(view, turn, t)}</p>}
          {round && turn?.inputMessageId === message.id && <GroupReplyTools leaderMemberId={turn.leaderMemberId} round={round} reportId={reportId} autoFold={autoFoldLongReplies(turn)} turnId={turn.id}
            messages={messages} deliveries={view.deliveries} t={t} />}
        </div>;
      })}
    </div>
    {executions.length > 0 && <section className={styles.executions} aria-label={t('groups.executionDetails')}>
      <h4>{t('groups.executionDetails')}</h4>
      {executions.map(turn => {
        const open = expanded[turn.id] ?? false;
        const deliveries = view.deliveries.filter(delivery => delivery.turnId === turn.id);
        const exportState = turnExportStatus(view.group, turn, deliveries);
        return <section key={turn.id} className={styles.turn} data-group-turn={turn.id} aria-label={t('groups.turns')}>
          <button type="button" className={styles.turnSummary} aria-expanded={open} onClick={() => onExpand(turn.id, !open)}>
            <span aria-hidden="true">{open ? '▾' : '▸'}</span>
            <span data-group-guest-status={turn.guestQuestion && turn.id}>{guestQuestionStatus(view, turn, t) ?? t('groups.turnSummary', { count: turn.leaderMemberId ? new Set(deliveries.map(row => row.memberId)).size : turn.orderedMemberIds.length, state: t(exportState ?? `groups.${turn.state}`) })}</span>
            <GroupTurnAttention group={view.group} turn={turn} deliveries={deliveries} t={t} />
          </button>
          {turn.discussion && <GroupDiscussionProgress view={view} turn={turn} bots={memberBots} t={t} />}
          {turn.memoryStatusOnly && <p role="status">{t('groups.memoryStatus.summary', groupMemoryWriteCounts(deliveries))}</p>}
          <div hidden={!open}>
            {open && actions && <GroupRelayDetails actions={actions} view={view} turn={turn} deliveries={deliveries} t={t} />}
            {deliveries.map(delivery => {
              const exportStatus = exportStatusKey(view.group, turn, delivery);
              const review = groupExportReviewStatus(view.group, turn, delivery);
              return <div key={delivery.id} className={styles.delivery}>
              <span>{lookup(delivery.memberId)?.name ?? (turn.guestQuestion && sameBot(turn.guestQuestion.bot, delivery.bot) ? turn.guestQuestion.name : delivery.bot.botId)} · {t(deliveryStatusKey(delivery, exportStatus))}{' '}
                {deliveryReasonKey(delivery, exportStatus) === 'execution.failed' ? t('groups.failureHint') : ''}</span>
              {turn.memoryStatusOnly && <span>{t(`groups.memoryStatus.${delivery.memoryWriteStatus ?? 'unverified'}`)}</span>}
              {delivery.failure?.requestId && <span>{t('groups.failureRequestId')} <code className={styles.failureRequestId}>{delivery.failure.requestId}</code></span>}
              {actions && review === 'pending' && <GroupExportQueueLink view={view} actions={actions} t={t} />}
              {delivery.contextTruncated && <span>{t('groups.truncated')}</span>}
              {!turn.guestQuestion && delivery.childSessionId && <button type="button" onClick={() => { void onOpenSession(delivery.childSessionId ?? ''); }}>{t('groups.child')}</button>}
            </div>})}
            {actions && exportState === 'groups.export.expiredStatus' && <GroupExportQueueLink view={view} actions={actions} stale t={t} />}
          </div>
        </section>;
      })}
    </section>}
  </>;
}
