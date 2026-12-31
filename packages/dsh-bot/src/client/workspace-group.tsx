import { GroupReadNotice } from './components/GroupReadNotice.js';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { z } from 'zod';
import type { Context } from '@deepseek-ai/cordis';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { ComposerChainProps, ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsLocale, PropsRenderFactories } from '@deepseek-ai/dsh-client-ui-slots';
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface';
import { GROUP_ROOT_PRESET, GROUP_ROOT_SESSION_PREFIX, groupKeySchema, groupMessageAttachment, groupFailureSchema, speakerSchema, type GroupMessage, type GroupView, type GroupViewDelivery } from '../shared/groups.js';
import { mergeGroupHistory } from './group-history.js';
import type { GroupActions } from './groups-state.js';
import type { BotCatalog } from './state.js';
import type { ModelActions } from './model-catalog-state.js';
import { createGroupCommandServices, type GroupCommandServices } from './group-commands.js';
import { createGroupPermissionState, type GroupPermissionState } from './group-permission-state.js';
import { GroupConversationDirectory } from './components/GroupConversationDirectory.js';
import { GroupConversation } from './components/GroupsPanel.js';
import { sameBot } from '../shared/identity.js';
import { guestQuestionStatus } from './group-management.js';
import { answersOwnQuestion, coordinationDetail, GroupMemberJoins, PublishedGroupMessage } from './components/GroupTimeline.js';
import { autoFoldLongReplies, completedJointReport } from './group-reply-folds.js';
import { GroupReplyTools, useProcessVisible } from './components/GroupReplyFolds.js';
import { GroupTurnExecution } from './components/GroupTurnExecution.js';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { registerGroupExecution, type ExecutionBridge } from './group-execution.js';
import { createGroupManagementViewStore, defaultGroupManagementViews, registerGroupViews, type GroupManagementViewStore } from './group-views.js';
import type { BotRecord } from '../shared/schema.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/groups.module.css?inline';
import styles from './styles/groups.module.css';

// Restoring a group runs a no-model setup turn. The native tail can have
// zero height and still add a gap for every restore. Keep its slot mounted
// and let the normal spacing return as soon as a provider renders a card.
const emptyGroupProcess = `[data-conversation-content]:has([data-workspace-group-composer])
  [data-chat-flow-kind="turn-process"]:has([data-turn-process-messages="0"][data-turn-process-tool-calls="0"][data-turn-process-subagents="0"])`;
const EMPTY_PROCESS_ROW_CSS = `
  ${emptyGroupProcess} {
    display: none;
  }
  ${emptyGroupProcess} + [data-chat-flow-kind="turn-tail"]:has([data-slot="conversation.chat.turnTail"]):not(:has([data-slot="conversation.chat.turnTail"] > :not([data-slot-item]:empty))) {
    margin-top: 0;
  }
`;
const botSourceSchema = z.object({ kind: z.literal('dsh-bot-group'), group: groupKeySchema, turnId: z.string().min(1),
  memberId: z.string().min(1), speaker: speakerSchema, guestReply: z.literal(true).optional(), relayReply: z.literal(true).optional(), childSessionId: z.string().optional(), stopReason: z.string().optional(),
  // A malformed failure drops only the detail, never the claimed message.
  failure: groupFailureSchema.optional().catch(undefined),
  replyTo: z.string().optional(), causeId: z.string().optional() });
const userSourceSchema = z.object({ kind: z.enum(['user', 'dsh-bot-group-user', 'dsh-bot-group-followup', 'dsh-bot-group-proactive']), group: groupKeySchema, turnId: z.string().min(1), replyTo: z.string().optional(), rpcId: z.string().optional() });
const groupTaskSource = z.object({ kind: z.literal('dsh-bot-supergroup'), group: groupKeySchema, turnId: z.string().min(1), workId: z.string().min(1) });
const ownerFollowupSource = z.object({ kind: z.literal('dsh-bot-group-owner-followup'), group: groupKeySchema, turnId: z.string().min(1),
  groupRootSessionId: z.string().min(1), cardId: z.string().min(1), predecessorTurnId: z.string().min(1) });
const supergroupInputSource = z.object({ kind: z.literal('user'), group: groupKeySchema, supergroupWorkId: z.string().min(1), operationId: z.string().min(1), replyTo: z.string().optional() });
const sourceSchema = z.union([botSourceSchema, userSourceSchema, groupTaskSource, ownerFollowupSource, supergroupInputSource]);
export interface WorkspaceGroupMessage {
  group: z.output<typeof groupKeySchema>; message: GroupMessage;
  publishedInput?: { kind: 'task' | 'input'; workId: string } | { kind: 'followup'; rootId: string; cardId: string; predecessor: string };
}
const noSubscription = () => () => {};
const noBots = () => undefined;
declare module '@deepseek-ai/dsh-client-ui-chat/client' { interface ChatNodeDataMap { 'dsh-bot-group': WorkspaceGroupMessage } }
export const groupMessageDefinition: ConversationNodeDefinition<WorkspaceGroupMessage> = {
  kind: 'dsh-bot-group', target: 'chat',
  match(event) {
    if (event.type !== 'user/message' || !isAppendSurfaceEvent(event) || !sourceSchema.safeParse(event.data.source).success) return null;
    return { id: String(event.data.id), role: 'start', exclusive: true };
  },
  start(_context, match) {
    const event = match.event; if (event.type !== 'user/message') throw new Error('Group message required');
    const source = sourceSchema.parse(event.data.source);
    const legacyUpload = source.kind === 'user' && 'turnId' in source && source.rpcId === source.turnId;
    const publishedInput: WorkspaceGroupMessage['publishedInput'] = source.kind === 'dsh-bot-supergroup' ? { kind: 'task', workId: source.workId }
      : source.kind === 'dsh-bot-group-owner-followup' ? { kind: 'followup', rootId: source.groupRootSessionId, cardId: source.cardId, predecessor: source.predecessorTurnId }
      : 'supergroupWorkId' in source ? { kind: 'input', workId: source.supergroupWorkId } : undefined;
    const proactive = source.kind === 'dsh-bot-group-proactive' || publishedInput?.kind === 'task' || publishedInput?.kind === 'followup';
    return { group: source.group, ...(publishedInput ? { publishedInput } : {}), message: { id: event.data.id, seq: Number(event.seq), at: event.time,
      text: event.data.content.filter(block => block.type === 'text').map(block => block.text).join('\n'),
      turnId: 'turnId' in source ? source.turnId : '', authorKind: source.kind === 'dsh-bot-group' ? 'bot' : proactive ? 'proactive' : 'user',
      replyTo: 'replyTo' in source ? source.replyTo : undefined,
      ...(source.kind === 'dsh-bot-group' ? { speaker: source.speaker, causeId: source.causeId, ...(source.guestReply ? { guestReply: true as const } : source.relayReply ? { relayReply: true as const } : { childSessionId: source.childSessionId }), stopReason: source.stopReason,
        ...(source.failure ? { failure: source.failure } : {}) } : {}),
      attachments: event.data.content.flatMap(block => {
        const attachment = groupMessageAttachment(block, legacyUpload);
        return attachment ? [attachment] : [];
      }) } };
  },
  update: context => context.state,
  buildViewNode(context): ChatNode<'dsh-bot-group'> | null {
    if (!context.state) return null;
    return { key: context.key, id: context.id, kind: 'dsh-bot-group', target: 'chat', anchorSeq: context.state.message.seq,
      location: context.start?.location ?? { kind: 'unresolved' }, visibility: 'visible', data: context.state };
  },
};
export function selectGroupComposer(owner: Pick<ComposerChainProps, 'sessionId'> & Partial<Pick<ComposerChainProps, 'pendingInteraction'>>, actions: GroupActions, preset?: string) {
  // The public Conversation owner subscribes to pending interactions. A native
  // approval/question takeover must precede the group's ordinary input.
  if (owner.pendingInteraction != null) return null;
  const id = owner.sessionId;
  if (!id) return null;
  // The native mode picker also offers the group root preset to a regular conversation. Only a
  // group root session id may claim the composer before the catalog loads; a regular conversation
  // keeps the native composer, so it can still switch modes and the Host explains the refusal.
  return actions.catalog.getSnapshot().groups.some(row => row.group.rootSessionId === id) ||
    (preset === GROUP_ROOT_PRESET && id.startsWith(GROUP_ROOT_SESSION_PREFIX)) ? { sessionId: id } : null;
}
export function WorkspaceGroupComposer({ matched, actions, bots, models, directoryContext, createPermissionState, commandServices, executionBridge, managementViews = defaultGroupManagementViews, onOpenSession, t }: {
  executionBridge?: ExecutionBridge; commandServices?: GroupCommandServices; managementViews?: GroupManagementViewStore;
  directoryContext?: Context; matched: { sessionId: string }; actions: GroupActions; bots: BotCatalog; models?: ModelActions;
  createPermissionState?(rootSessionId: string): GroupPermissionState; onOpenSession(id: string): Promise<void>;
} & PropsLocale<'dsh-bot'>) {
  const state = useSyncExternalStore(actions.catalog.subscribe, actions.catalog.getSnapshot);
  const botState = useSyncExternalStore(bots.subscribe, bots.getSnapshot);
  const managementActive = useSyncExternalStore(
    managementViews.subscribe,
    () => managementViews.isActive(matched.sessionId),
    () => managementViews.isActive(matched.sessionId),
  );
  const route = useMemo(() => ({ catalog: actions.catalog, sessionId: matched.sessionId }),
    [actions.catalog, matched.sessionId]);
  const [checked, setChecked] = useState<typeof route>();
  useEffect(() => {
    const { catalog, sessionId } = route;
    const snapshot = catalog.getSnapshot();
    // A cold subscription already started a read. A warm cache may predate
    // this root; even an unchanged empty result needs a completion signal.
    const cachedMiss = (snapshot.loaded || snapshot.error) &&
      !snapshot.groups.some(row => row.group.rootSessionId === sessionId);
    if (!cachedMiss && catalog.isRefreshing?.()) {
      setChecked(route);
      return;
    }
    let current = true;
    const finish = () => { if (current) setChecked(route); };
    void catalog.refresh().then(finish, finish);
    return () => { current = false; };
  }, [route]);
  const group = state.groups.find(row => row.group.rootSessionId === matched.sessionId);
  const rootId = group?.group.rootSessionId;
  const [permissionState, setPermissionState] = useState<GroupPermissionState>();
  useStyleSheet('workspace-group-composer', EMPTY_PROCESS_ROW_CSS, Boolean(group) && !managementActive);
  useStyleSheet('groups', css, !group && !managementActive);
  useEffect(() => {
    if (managementActive || !rootId || !createPermissionState) { setPermissionState(undefined); return; }
    const bridge = createPermissionState(rootId); setPermissionState(bridge);
    return () => bridge.dispose();
  }, [createPermissionState, managementActive, rootId]);
  if (managementActive) return null;
  if (!group) return <section className={`${styles.panel} ${styles.workspace} ${styles.fallbackComposer}`}>
    <div className={styles.fallbackCard}>
      {checked === route && (state.error || state.loaded)
        ? <GroupReadNotice key={matched.sessionId} catalog={actions.catalog} error={state.error} t={t} />
        : <p role="status" className={styles.fallbackMessage}>{t('groups.loading')}</p>}
      <div className={styles.fallbackInputRow}>
        <textarea disabled aria-label={t('groups.message')} />
        <Button variant="primary" size="sm" disabled>{t('groups.send')}</Button>
      </div>
    </div>
  </section>;
  // Group roots run native setup with no model content. Hide only the empty
  // process row in this conversation. Member/standard chats keep native details.
  return <GroupConversation key={matched.sessionId} workspace executionBridge={executionBridge} summary={group} actions={actions} models={models} commandServices={commandServices}
    directoryControl={directoryContext && !group.group.archived && !group.group.supergroup && group.group.state === 'ready' ?
      (model, openRequest) => <GroupConversationDirectory key={matched.sessionId} ctx={directoryContext}
        group={group.group} actions={actions} openRequest={openRequest} t={t}>{model}</GroupConversationDirectory> : undefined}
    permissionState={permissionState?.rootSessionId === matched.sessionId ? permissionState : undefined}
    bots={botState.entries.map(row => row.bot)} expandedTurns={{}} onExpandTurn={() => {}} onOpenSession={onOpenSession} t={t} />;
}
type WorkspaceMessageProps = { node: ChatNode<'dsh-bot-group'>; sessionId?: string; actions: GroupActions;
  bots?: BotCatalog; executionBridge?: ExecutionBridge; onOpenSession(id: string): Promise<void> } & Partial<PropsRenderFactories> & PropsLocale<'dsh-bot'>;

export function WorkspaceMessage(props: WorkspaceMessageProps) {
  // Native chat can reuse a row across sessions. Quotes and page lookups
  // belong to one group incarnation, even if message IDs coincide.
  const { group, message } = props.node.data;
  const identity = JSON.stringify([props.sessionId, group.groupId, group.groupCreatedAt, message.id]);
  return <WorkspaceMessageRow key={identity} {...props} />;
}
// A native session can mount hundreds of rows at once. The catalog and
// historicalWindow share immutable snapshots. Merge each pair only once and
// let each snapshot's lifetime bound reuse, including across roster changes.
const mergedWindows = new WeakMap<GroupView, WeakMap<GroupView, GroupView>>();
function windowWithRecent(recent: GroupView, earlier: GroupView) {
  const windows = mergedWindows.get(recent) ?? new WeakMap<GroupView, GroupView>();
  const existing = windows.get(earlier);
  if (existing) return existing;
  const merged = mergeGroupHistory(recent, earlier);
  windows.set(earlier, merged);
  mergedWindows.set(recent, windows);
  return merged;
}

function WorkspaceMessageRow({ node, sessionId, actions, bots, executionBridge, renderFactorySlot, onOpenSession, t }: WorkspaceMessageProps) {
  const catalog = useMemo(() => actions.messageView({ groupId: node.data.group.groupId, groupCreatedAt: node.data.group.groupCreatedAt }),
    [actions, node.data.group.groupId, node.data.group.groupCreatedAt]);
  const recent = useSyncExternalStore(catalog.subscribe, catalog.getSnapshot);
  const [windowResult, setWindowResult] = useState<{ generation: number; seq: number; page?: GroupView }>();
  const { group: key, message: source } = node.data;
  const generation = recent.view?.group.membershipRevision;
  const needsWindow = !!recent.view?.hasEarlier && source.seq < (recent.view.messages[0]?.seq ?? 0);
  const windowReady = windowResult?.generation === generation && windowResult?.seq === source.seq;
  const earlier = windowReady ? windowResult?.page : undefined;
  useEffect(() => {
    if (!needsWindow || generation === undefined || !actions.historicalWindow) return;
    let current = true;
    void actions.historicalWindow({ groupId: key.groupId, groupCreatedAt: key.groupCreatedAt }, source.seq, generation)
      .then(page => { if (current) setWindowResult({ generation, seq: source.seq, page }); })
      .catch(() => { if (current) setWindowResult({ generation, seq: source.seq }); });
    return () => { current = false; };
  }, [actions, generation, needsWindow, key.groupId, key.groupCreatedAt, source.seq]);
  const snapshot = useMemo(() => {
    if (!needsWindow || !recent.view || !earlier || earlier.group.id !== key.groupId ||
        earlier.group.createdAt !== key.groupCreatedAt || earlier.group.membershipRevision !== generation ||
        earlier.group.rootSessionId !== recent.view.group.rootSessionId ||
        !earlier.messages.some(row => row.seq === source.seq && row.id === source.id)) return recent;
    return { ...recent, view: windowWithRecent(recent.view, earlier) };
  }, [recent, earlier, generation, key.groupId, key.groupCreatedAt, needsWindow, source.id, source.seq]);
  const botSnapshot = useSyncExternalStore(bots?.subscribe ?? noSubscription, bots?.getSnapshot ?? noBots);
  const memberBots = botSnapshot?.entries.map(row => row.bot) ?? [];
  const sourceLabel = snapshot.view?.group.id === node.data.group.groupId
    && snapshot.view.group.createdAt === node.data.group.groupCreatedAt && snapshot.view.group.supergroup
    ? t('groups.collaborationSource') : undefined;
  const { publishedInput } = node.data;
  const messageTurn = snapshot.view?.turns.find(row => publishedInput?.kind === 'input' ? row.inputMessageId === node.data.message.id : row.id === node.data.message.turnId);
  const turn = messageTurn?.inputMessageId === node.data.message.id ? messageTurn : undefined;
  const reportId = snapshot.view && completedJointReport(messageTurn, snapshot.view.deliveries);
  const round = actions.replyFolds?.forTurn(node.data.group, messageTurn, messageTurn?.id || node.data.message.turnId);
  // The owner may publish an input before the work service assigns a turn.
  const messageRound = publishedInput?.kind === 'input' ? actions.replyFolds?.forTurn(node.data.group, undefined, node.data.message.id) : round;
  const unfolded = useProcessVisible(round);
  const group = snapshot.view?.group;
  const atRoot = group?.id === node.data.group.groupId && group.createdAt === node.data.group.groupCreatedAt && group.rootSessionId === sessionId;
  const exactInput = Boolean(turn && (turn.inputSeq === undefined || turn.inputSeq === node.data.message.seq));
  const publicInput = !publishedInput || (atRoot && (publishedInput.kind === 'followup'
    ? sessionId === publishedInput.rootId && exactInput && turn?.ownerFollowUp?.cardId === publishedInput.cardId && turn.ownerFollowUp.predecessorTurnId === publishedInput.predecessor
    : group.supergroup?.workId === publishedInput.workId && (publishedInput.kind === 'input' || exactInput)));
  const [historicQuote, setHistoricQuote] = useState<{ id: string; message?: GroupMessage; generation?: number }>();
  const resolved = !!historicQuote && historicQuote.generation === generation && historicQuote.id === source.replyTo;
  const quoted = snapshot.view?.messages.find(message => message.id === source.replyTo) ?? (resolved ? historicQuote.message : undefined);
  const quotedLoading = Boolean(source.replyTo && !quoted && !resolved);
  // Let shared reads cover nearby quotes before looking up a cross-page
  // reference. Do not fan out into per-row requests on cold startup.
  const waitingForPage = (!recent.view && (recent.loading || !!recent.error))
    || (needsWindow && !!actions.historicalWindow && generation !== undefined && !windowReady);
  useEffect(() => {
    if (waitingForPage || !publicInput || !node.data.message.replyTo || quoted || resolved) return;
    const controller = new AbortController();
    const replyTo = node.data.message.replyTo;
    void actions.quotedMessage(node.data.group, replyTo, controller.signal).then(message => {
      if (!controller.signal.aborted) {
        setHistoricQuote({ id: replyTo, message: message?.id === replyTo ? message : undefined, generation });
      }
    }).catch(() => {
      if (!controller.signal.aborted) setHistoricQuote({ id: replyTo, generation });
    });
    return () => { controller.abort(); };
  }, [actions, node.data.group, node.data.message.replyTo, quoted, resolved, publicInput, generation, waitingForPage]);
  const [jumpUnavailable, setJumpUnavailable] = useState(false);
  const jump = (id: string) => {
    void (async () => {
    if (quoted) await actions.loadThrough(node.data.group, quoted.seq);
    await new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve()); }); });
    const target = [...document.querySelectorAll<HTMLElement>('[data-workspace-group-message]')].find(element => element.dataset.workspaceGroupMessage === id && element.dataset.workspaceGroup === `${node.data.group.groupId}:${node.data.group.groupCreatedAt}`);
    setJumpUnavailable(!target);
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' }); target?.focus({ preventScroll: true });
    })().catch(() => setJumpUnavailable(true));
  };
  const jumpToReply = async (delivery: GroupViewDelivery, signal: AbortSignal) => {
    const messageId = delivery.outputMessageId;
    if (!messageId) return false;
    const waitFrames = () => new Promise<void>(resolve => { requestAnimationFrame(() => { requestAnimationFrame(() => resolve()); }); });
    const revealedProcess = Boolean(turn?.leaderMemberId && delivery.memberId !== turn.leaderMemberId && round && !round.showProcess());
    if (revealedProcess) round?.toggleProcess();
    round?.expand(messageId);
    const targetSeq = delivery.outputSeq ?? snapshot.view?.messages.find(row => row.id === messageId)?.seq;
    const find = () => [...document.querySelectorAll<HTMLElement>('[data-workspace-group-message]')].find(
      element => element.dataset.workspaceGroupMessage === messageId
        && element.dataset.workspaceGroup === `${node.data.group.groupId}:${node.data.group.groupCreatedAt}`,
    );
    await waitFrames();
    if (signal.aborted) return false;
    let target = find();
    if (!target && targetSeq !== undefined) {
      await actions.loadThrough(node.data.group, targetSeq);
      await waitFrames();
      target = find();
    }
    if (!target || signal.aborted) return false;
    target.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
    target.focus({ preventScroll: true });
    return true;
  };
  const labels = useMemo(() => ({ code: { copyLabel: t('groups.markdownCopy'), copiedLabel: t('groups.markdownCopied') }, footnotes: t('groups.markdownFootnotes') }), [t]);
  const message = node.data.message;
  let visible = publicInput;
  if (visible && message.authorKind === 'bot') {
    if (!snapshot.view) visible = false;
    else {
      const guest = messageTurn?.guestQuestion;
      if (message.guestReply || message.relayReply || guest) {
        const author = guest?.via ? message.relayReply && !message.guestReply && guest.via.bot : message.guestReply && !message.relayReply && guest?.bot;
        const committed = Boolean(author && message.speaker && sameBot(message.speaker.bot, author) &&
          snapshot.view.deliveries.some(row => row.turnId === message.turnId && sameBot(row.bot, author) &&
            row.state === 'completed' && row.outputMessageId === message.id && row.outputSeq === message.seq));
        if (!committed) visible = false;
      }
    }
  }
  if (round && !unfolded && snapshot.view && coordinationDetail(messageTurn, message, snapshot.view.deliveries)) visible = false;
  useStyleSheet('groups', css, visible);
  if (!visible) return null;
  return <div className={`dsh-bot-group-workspace ${styles.panel} ${styles.workspaceMessage}`} data-workspace-group-message={node.data.message.id} data-workspace-group-turn={node.data.message.turnId} data-workspace-group={`${node.data.group.groupId}:${node.data.group.groupCreatedAt}`} tabIndex={-1}>
    {snapshot.view && <GroupMemberJoins view={snapshot.view} message={node.data.message} bots={memberBots} position="before" t={t} />}
    <PublishedGroupMessage channelRoster={actions.channelRoster} supervisedCwd={messageTurn?.supervised ? snapshot.view?.group.cwd : undefined} members={snapshot.view?.members} bots={memberBots} round={messageRound} reportId={reportId} autoFold={autoFoldLongReplies(messageTurn)} message={node.data.message} allowExecutionSource={!messageTurn?.guestQuestion} quoted={quoted} quotedLoading={quotedLoading} hideQuote={answersOwnQuestion(node.data.message, messageTurn)} sourceLabel={sourceLabel} onJump={jump} labels={labels} t={t}
    onOpenSession={onOpenSession} onReply={message => { const row = actions.catalog.getSnapshot().groups.find(group =>
      group.group.id === node.data.group.groupId && group.group.createdAt === node.data.group.groupCreatedAt);
      if (row) actions.reply(row.group.rootSessionId, message);
    }} onOpenAttachment={async (messageId, attachmentId) => { const result = await actions.remote().openAttachment(node.data.group, messageId, attachmentId); if (!result.ok) throw result.error; }}
    onPreviewAttachment={(_messageId, attachment) => {
      const row = actions.catalog.getSnapshot().groups.find(group => group.group.id === node.data.group.groupId && group.group.createdAt === node.data.group.groupCreatedAt);
      if (!row) throw new Error('Group session unavailable');
      return actions.imageUrl(row.group.rootSessionId, attachment);
    }} />
    {snapshot.view && <GroupMemberJoins view={snapshot.view} message={node.data.message} bots={memberBots} position="after" t={t} />}
    {jumpUnavailable && <p role="status">{t('groups.quoteUnavailable')}</p>}
    {node.data.message.authorKind !== 'bot' && turn && turn.routing?.reason !== 'unmentioned' && snapshot.view && bots && executionBridge && <GroupTurnExecution
      key={JSON.stringify([node.data.group.groupId, node.data.group.groupCreatedAt, turn.id])} view={snapshot.view} turn={turn} actions={actions} bots={bots}
      onOpenExecution={executionBridge.open} onJumpToReply={jumpToReply} executionBridge={executionBridge} renderFactorySlot={renderFactorySlot} t={t} />}
    {turn?.guestQuestion && snapshot.view && (!bots || !executionBridge) && <p role="status" data-group-guest-status={turn.id}>{guestQuestionStatus(snapshot.view, turn, t)}</p>}
    {turn && round && snapshot.view && <GroupReplyTools leaderMemberId={turn.leaderMemberId} round={round} reportId={reportId} autoFold={autoFoldLongReplies(turn)} turnId={turn.id}
      messages={snapshot.view.messages} deliveries={snapshot.view.deliveries} t={t} />}
  </div>;
}
export function registerWorkspaceGroups(ctx: Context, actions: GroupActions, bots: BotCatalog, onOpenSession: (id: string) => Promise<void>, models?: ModelActions,
  onOpenBot?: (bot: BotRecord) => void, onAskBot?: (bot: BotRecord, prompt: string, signal?: AbortSignal) => void | Promise<void>) {
  const executionBridge = registerGroupExecution(ctx);
  const managementViews = createGroupManagementViewStore();
  ctx.effect(() => () => managementViews.clear(), 'dsh-bot: group management view state');
  const createPermissionState = (rootSessionId: string) => createGroupPermissionState(ctx, rootSessionId);
  const commandServices = createGroupCommandServices(ctx);
  registerGroupViews(ctx, actions, bots, executionBridge, onOpenBot, onAskBot, managementViews);
  ctx.effect(() => ctx.slots.inject('conversation.composer', () => ctx.slots.register({ name: 'conversation.composer',
    priority: -20, locale: 'dsh-bot', select: owner => {
      const sessions = ctx.get('sessions') as unknown as ISessions | undefined;
      const preset = owner.sessionId ? sessions?.list?.getSnapshot().byId[owner.sessionId]?.projectionValues?.agentPreset : undefined;
      return selectGroupComposer(owner, actions, preset ?? undefined);
    },
  }, (props: { matched: { sessionId: string } } & PropsLocale<'dsh-bot'>) => <WorkspaceGroupComposer {...props} directoryContext={ctx} executionBridge={executionBridge} managementViews={managementViews} actions={actions} bots={bots} models={models} createPermissionState={createPermissionState} commandServices={commandServices} onOpenSession={onOpenSession} />)), 'dsh-bot: group workspace composer');
  ctx.inject(['uiConversation'], scope => {
    if (typeof scope.uiConversation.events?.register !== 'function') return;
    scope.effect(() => scope.slots.inject('conversation.chat.node', () => scope.effect(function* () {
      yield scope.slots.register({ name: 'conversation.chat.node', key: 'dsh-bot-group', locale: 'dsh-bot' },
        (props: { node: ChatNode<'dsh-bot-group'> } & PropsLocale<'dsh-bot'>) => <WorkspaceMessage {...props} actions={actions} bots={bots} executionBridge={executionBridge} onOpenSession={onOpenSession} />);
      yield scope.uiConversation.events.register(groupMessageDefinition);
    }, 'dsh-bot: group message projection')), 'dsh-bot: group renderer');
  });
  return executionBridge;
}
