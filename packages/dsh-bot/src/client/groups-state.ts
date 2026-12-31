import type { ChannelRoster } from '../shared/channels.js';
import { watchChannelRoutes } from './channel-refresh.js';
import { sendScope } from '../shared/group-preview.js';
import { SendPlanChanged, type DraftPreview } from './group-preflight.js';
import { supergroupViewSchema, supergroupSendGroupResultSchema } from '../shared/supergroup.js';
import type {} from '../shared/supergroup-contract.js';
import type { BotRecord } from '../shared/schema.js';
import type { MentionBinding } from './group-mentions.js';
import type { ModelActions } from './model-catalog-state.js';
import type { Context } from '@deepseek-ai/cordis';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionSeq } from '@deepseek-ai/dsh-session';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { UiConversation } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type { GroupMethods } from '../shared/groups-contract.js';
import type { AutomationRemoteMethods } from '../shared/automation-contract.js';
import { DEFAULT_POLL_INTERVAL_MS, MIN_POLL_INTERVAL_MS } from './polling-scheduler.js';
import {
  GROUP_TIMELINE_LIMIT,
  groupSummarySchema,
  type GroupKey,
  type GroupSummary,
  type GroupView,
  type GroupSend,
  type GroupAttachment,
} from '../shared/groups.js';
import { createPollingCatalog, type PollingCatalog, type BotCatalogOptions } from './state.js';
import { GroupReplyFolds } from './group-reply-folds.js';
import { checkedGroupView, GroupRouteUnavailable, readConversation, readGroupPage, readHistory, supportsHistory, unwrapGroup } from './group-history.js';
export { checkedGroupView, GroupRouteUnavailable, unwrapGroup } from './group-history.js';
const delivering = ({ view }: { view?: GroupView }) =>
  view?.turns.some(turn => turn.state === 'accepted' || turn.state === 'running') ?? false;

export interface GroupDraft {
  preview?: DraftPreview;
  /** One outgoing message only. Selecting a recipient does not grant engine permissions. */
  temporaryReply?: { membershipRevision: number; target: { kind: 'member'; memberId: string } |
    { kind: 'multiple'; memberIds: string[] } | { kind: 'all' } };
  relayTopic?: { key: string; text: string };
  memoryStatusOnly?: true;
  memoryReferenceId?: string;
  jointDraft?: { text: string; reviewer: string; partner: string; messageId: string };
  text: string; mentions: string[]; mentionBindings?: MentionBinding[]; followup?: { turnId: string; deliveryId: string }; replyTo?: GroupView['messages'][number];
  uploads: Array<{ id: string; name: string; bytes: number; state: 'uploading' | 'uploaded' | 'uploadFailed'; receiptId?: string }>;
  operation?: { signature: string; request: GroupSend };
  checkRoster?: boolean;
  sending: boolean; error: boolean; errorCode?: 'memory-text-required' | 'mention-not-member' | 'mention-required' | 'message-too-long' | 'followup-ended' | 'relay-topic-required' | 'guest-ambiguous' | 'leader-unavailable' | 'guest-unavailable' | 'guest-changed' | 'supergroup-conflict' | 'supergroup-unsupported' | 'group-data-blocked' | 'member-limit' | 'membership-changed' | 'reply-changed' | 'preview-changed' | 'send-invalid' | 'send-unavailable' | 'send-denied' | 'engine-denied' | 'send-unsupported' | 'send-not-found' | 'send-failed' | 'receipt-unknown' | 'receipt-recovered' | 'conflict' | 'route-unavailable';
  errorDiagnostic?: string;
}
type GroupRunSource = { messageId: string; seq: number };
export interface GroupRunRequest { sessionId: string; turnId: string; requestId: number; source?: GroupRunSource }
export interface MemberEditPending {
  operationId: string;
  phase: 'pending' | 'saved';
  /** Set only when the post-save refresh actually failed; a remounted editor otherwise finishes the refresh. */
  refreshFailed?: boolean;
  view: GroupView;
  target: import('../shared/identity.js').BotKey[];
  memberRoles?: Array<{ bot: import('../shared/identity.js').BotKey; role: string }>;
}
export interface GroupActions {
  channelRoster?: PollingCatalog<{ rows: ChannelRoster }>;
  inspectEngine: GroupMethods['inspectEngine'];
  dispatch?: import('./components/ExternalDispatch.js').DispatchActions;
  /** Outstanding member writes survive modal navigation; released with the plugin session. */
  memberEdits?: Map<string, MemberEditPending>;
  readMemberProfile?(bot: BotRecord): Promise<BotRecord>;
  canAddBot?(bot: BotRecord): boolean;
  /** Keep the originating directory visible if removing its native session closed the panel. */
  returnAfterDeletion?(group: GroupKey, rootSessionId: string, section: 'groups' | 'recent'): void;
  followUp?: import('./proactive/follow-up-state.js').FollowUpSource;
  reply(sessionId: string, message: GroupView['messages'][number]): void;
  replies: { subscribe(listener: () => void): () => void; getSnapshot(): { sessionId: string; message: GroupView['messages'][number] } | undefined };
  open(group: GroupKey, signal?: AbortSignal): Promise<void>;
  openRun(group: GroupKey, turnId: string, signal?: AbortSignal, source?: GroupRunSource): Promise<void>;
  runRequests: { subscribe(listener: () => void): () => void; getSnapshot(): GroupRunRequest | undefined };
  consumeRunRequest(requestId: number): void;
  drafts: Map<string, GroupDraft>;
  draft(sessionId: string): GroupDraft;
  patchDraft(sessionId: string, update: (draft: GroupDraft) => GroupDraft): void;
  draftUpdates: { subscribe(listener: () => void): () => void; getSnapshot(): number };
  consumeReply(sessionId: string): void;
  upload(sessionId: string, file: File, signal: AbortSignal): Promise<{ receiptId: string; name: string; bytes: number }>;
  imageUrl(sessionId: string, attachment: GroupAttachment['attachment']): Promise<string>;
  remote(): GroupMethods;
  send(key: GroupKey, request: GroupSend, signal?: AbortSignal, previewScope?: string): Promise<{ turnId?: string }>;
  catalog: PollingCatalog<{ groups: GroupSummary[] }>;
  historicalWindow?(key: GroupKey, seq: number, membershipRevision: number): Promise<GroupView | undefined>;
  quotedMessage(key: GroupKey, id: string, signal?: AbortSignal): Promise<GroupView['messages'][number] | undefined>;
  loadThrough(key: GroupKey, seq: number): Promise<void>;
  messageView(key: GroupKey): PollingCatalog<{ view?: GroupView }>;
  createView(key: GroupKey): PollingCatalog<{ view?: GroupView }>;
  refreshRoster(key: GroupKey): Promise<void>;
  selection: PollingCatalog<{ selectedId?: string; createdAt?: number; requestId?: number }>;
  select(id: string, createdAt?: number): void;
  consumeSelection(requestId: number): void;
  /** Client-session preferences, released with the plugin effect. */
  turnExpansion: Map<string, boolean>;
  replyFolds: GroupReplyFolds;
  /** Native display metadata cached only after a user opens the model menu. */
  modelMetadata?: Map<string, Awaited<ReturnType<ModelActions['modelInfo']>>>;
  saveToTown?(group: GroupKey): Promise<void>;
}
// Host publishes its startup status before opening the group store. Only
// "starting" warrants a wait. A missing or failed status must never gate
// access to a working group service, even if another subsystem failed.
export function waitForGroupStartup(ctx: Context, signal: AbortSignal): Promise<void> | undefined {
  const service = ctx.get('remote.dshBot.automation') as AutomationRemoteMethods<'dshBot.automation'> | undefined;
  if (!service || signal.aborted) return;
  return new Promise<void>(resolve => {
    let done = false, timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      done = true;
      clearTimeout(timer);
      clearTimeout(deadline);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const deadline = setTimeout(finish, DEFAULT_POLL_INTERVAL_MS);
    signal.addEventListener('abort', finish, { once: true });
    const check = async () => {
      try {
        const result = await service.status();
        if (done) return;
        if (result.ok && result.value.state === 'starting') {
          timer = setTimeout(check, MIN_POLL_INTERVAL_MS);
          return;
        }
      } catch { /* The actual list read remains authoritative. */ }
      finish();
    };
    void check();
  });
}

export function createGroupActions(ctx: Context, options: BotCatalogOptions): GroupActions {
  let cold = true;
  const remote = (): GroupMethods => {
    const service = ctx.get('remote.dshBot.groups');
    if (!service) throw new Error('Groups unavailable');
    return service;
  };
  // Only join an outstanding read. A later review must check the account again.
  const inspections = new Map<string, ReturnType<GroupMethods['inspectEngine']>>();
  ctx.effect(() => () => inspections.clear(), 'dsh-bot: pending group engine inspections');
  const supergroupOperations = new Map<string, { workId: string; revision: number }>();
  ctx.effect(() => () => supergroupOperations.clear(), 'dsh-bot: group input operation receipts');
  const memberEdits = new Map<string, MemberEditPending>();
  ctx.effect(() => () => memberEdits.clear(), 'dsh-bot: outstanding roster receipts');
  const turnExpansion = new Map<string, boolean>();
  const replyFolds = new GroupReplyFolds();
  const modelMetadata = new Map<string, Awaited<ReturnType<ModelActions['modelInfo']>>>();
  const messageViews = new Map<string, PollingCatalog<{ view?: GroupView }>>();
  // Coalesce a native viewport's old nodes into sequence windows. Do not cache
  // bodies after the last awaiting component or across a change of readers.
  const historyReads = new Map<string, Promise<GroupView | undefined>>();
  const reading = new AbortController();
  ctx.effect(() => () => { reading.abort(); historyReads.clear(); }, 'dsh-bot: historical group windows');
  const openViews = new Map<PollingCatalog<{ view?: GroupView }>, GroupKey>();
  ctx.effect(() => () => { for (const view of messageViews.values()) view.dispose(); messageViews.clear(); openViews.clear(); }, 'group views');
  const drafts: GroupActions['drafts'] = new Map();
  let draftRevision = 0; const draftListeners = new Set<() => void>();
  const draft = (id: string): GroupDraft => { let value = drafts.get(id); if (!value) { value = { text: '', mentions: [], uploads: [], sending: false, error: false }; drafts.set(id, value); } return value; };
  const patchDraft = (id: string, update: (value: GroupDraft) => GroupDraft) => { if (!live) return; drafts.set(id, update(draft(id))); draftRevision++; for (const listener of draftListeners) listener(); };
  let reply: ReturnType<GroupActions['replies']['getSnapshot']>;
  const replyListeners = new Set<() => void>();
  let live = true, openEpoch = 0, runRequest: GroupRunRequest | undefined, runRequestSequence = 0;
  const runRequestListeners = new Set<() => void>();
  const publishRunRequest = (request?: GroupRunRequest) => { runRequest = request; for (const listener of runRequestListeners) listener(); };
  ctx.effect(() => () => { live = false; openEpoch++; drafts.clear(); draftListeners.clear(); replyListeners.clear(); reply = undefined; runRequest = undefined; runRequestListeners.clear(); }, 'dsh-bot: group navigation');
  ctx.effect(() => () => { turnExpansion.clear(); replyFolds.clear(); modelMetadata.clear(); }, 'dsh-bot: group display preferences');
  let requested: { selectedId?: string; createdAt?: number; requestId?: number } = {};
  let requestSequence = 0;
  const selection = createPollingCatalog(ctx, requested, async () => requested, options);
  const open = async (group: GroupKey, signal?: AbortSignal, turnId?: string, source?: GroupRunSource) => {
    if (!live || signal?.aborted) return;
    const epoch = ++openEpoch;
    const navigation = ctx.get('layout')?.beginNavigation();
    const receipt = unwrapGroup(await remote().open(group));
    if (!live || epoch !== openEpoch || navigation?.aborted || signal?.aborted) return;
    publishRunRequest(turnId ? { sessionId: receipt.sessionId, turnId, requestId: ++runRequestSequence, ...(source && { source }) } : undefined);
    ctx.uiWorkspace.openSession(receipt.sessionId as SessionId);
  };
  // One shared read while any picker or member list is visible. The optional
  // channel service cannot block group creation, membership or delivery.
  const channels = createPollingCatalog<{ rows: ChannelRoster }>(ctx, { rows: [] }, async () => {
    const remote = ctx.get('remote.dshBot.channels');
    const result = await remote?.roster?.();
    return { rows: result?.ok ? result.value : [] };
  }, { ...options, refreshOnMount: false });
  let badges = 0;
  ctx.effect(() => watchChannelRoutes(session => {
    if (!session && badges) void channels.refresh();
  }), 'dsh-bot: group channel changes');
  const result: GroupActions = {
    channelRoster: {
      ...channels,
      subscribe(listener) {
        badges++;
        const unsubscribe = channels.subscribe(listener);
        let active = true;
        return () => {
          if (!active) return;
          active = false;
          unsubscribe();
          if (--badges === 0) channels.reset({ rows: [] });
        };
      },
    },
    inspectEngine(group, scope) {
      const id = JSON.stringify([group.groupId, group.groupCreatedAt, scope]);
      const existing = inspections.get(id);
      if (existing) return existing;
      const check = remote().inspectEngine(group, scope).finally(() => inspections.delete(id));
      inspections.set(id, check);
      return check;
    },
    drafts, draft, patchDraft, memberEdits,
    draftUpdates: { subscribe(listener) { draftListeners.add(listener); return () => { draftListeners.delete(listener); }; }, getSnapshot: () => draftRevision },
    consumeReply(sessionId) { if (reply?.sessionId === sessionId) { reply = undefined; for (const listener of replyListeners) listener(); } },
    replies: { subscribe(listener) { replyListeners.add(listener); return () => { replyListeners.delete(listener); }; }, getSnapshot: () => reply },
    reply(sessionId, message) {
      patchDraft(sessionId, value => ({ ...value, replyTo: message }));
      reply = { sessionId, message }; for (const listener of replyListeners) listener();
    },
    open(group, signal) { return open(group, signal); },
    openRun(group, turnId, signal, source) { return open(group, signal, turnId, source); },
    runRequests: { subscribe(listener) { runRequestListeners.add(listener); return () => { runRequestListeners.delete(listener); }; }, getSnapshot: () => runRequest },
    consumeRunRequest(requestId) { if (runRequest?.requestId === requestId) publishRunRequest(); },
    async upload(sessionId, file, signal) {
      // Structural facade of the public fileUpload.upload contract; optional service avoids
      // making every Bot page depend on an upload provider. Never construct upload URLs.
      const service = ctx.get('fileUpload') as unknown as { upload(sessionId: SessionId, file: File, name: string,
        signal: AbortSignal): Promise<RemoteResult<{ receiptId: string; file: { name: string; bytes: number } }>> } | undefined;
      if (!service) throw new Error('Native file upload unavailable');
      signal.throwIfAborted();
      const value = unwrapGroup(await service.upload(sessionId as SessionId, file, file.name, signal));
      signal.throwIfAborted();
      return { receiptId: value.receiptId, name: value.file.name, bytes: value.file.bytes };
    },
    async imageUrl(sessionId, attachment) {
      const service = ctx.get('uiConversation') as unknown as UiConversation | undefined;
      if (!service) throw new Error('Native image preview unavailable');
      return service.imageUrl(sessionId as SessionId, attachment as Parameters<UiConversation['imageUrl']>[1]);
    },
    turnExpansion, replyFolds, modelMetadata,
    remote,
    async send(key, request, signal, previewScope) {
      // Directory entries are display caches. Missing/stale entries must never
      // choose the ordinary route for an automatic collaboration group.
      const check = () => { if (!live || signal?.aborted) throw new GroupRouteUnavailable(); };
      check();
      let fresh: GroupView;
      try { fresh = await readGroupPage(remote(), key, { scope: 'route' }, signal); }
      catch { throw new GroupRouteUnavailable(); }
      check();
      const group = fresh.group;
      if (previewScope && (group.supergroup || !fresh.jointReply || sendScope(fresh) !== previewScope)) throw new SendPlanChanged();
      const cached = result.catalog.getSnapshot().groups.find(row => row.group.id === key.groupId && row.group.createdAt === key.groupCreatedAt)?.group;
      if (cached && (cached.rootSessionId !== group.rootSessionId || Boolean(cached.supergroup) !== Boolean(group.supergroup) ||
        cached.supergroup?.workId !== group.supergroup?.workId)) throw new GroupRouteUnavailable();
      if (!group.supergroup) {
        const service = remote();
        const turn = unwrapGroup(await service.send(key, request));
        if (supportsHistory(service)) {
          const accepted = request.followup ? request.followup.turnId === turn.id && turn.followups?.some(row =>
            row.operationId === request.operationId && row.deliveryId === request.followup?.deliveryId && row.state === 'accepted')
            : turn.operationId === request.operationId;
          if (!accepted || turn.group.groupId !== key.groupId || turn.group.groupCreatedAt !== key.groupCreatedAt ||
            turn.state === 'recovery_needed' || turn.inputSeq === undefined) throw new GroupRouteUnavailable();
        }
        return { turnId: turn.id };
      }
      const rootId = group.rootSessionId;
      if (request.fileReceiptIds?.length || request.round || request.followup || request.memoryStatusOnly || request.expectedGuest || !request.text?.trim()) {
        patchDraft(rootId, value => ({ ...value, errorCode: 'supergroup-unsupported' }));
        throw new Error('Supergroup input unsupported');
      }
      const service = ctx.get('remote.dshBotSupergroup');
      if (!service) throw new GroupRouteUnavailable();
      let current: ReturnType<typeof supergroupViewSchema.parse> | null;
      try { current = supergroupViewSchema.nullable().parse(unwrapGroup(await service.byGroup({ group: key }))); }
      catch { throw new GroupRouteUnavailable(); }
      check();
      if (!current || current.work.id !== group.supergroup.workId || current.work.group?.groupId !== key.groupId ||
        current.work.group.groupCreatedAt !== key.groupCreatedAt || current.group?.group.rootSessionId !== rootId ||
        current.group.group.id !== key.groupId || current.group.group.createdAt !== key.groupCreatedAt)
        throw new GroupRouteUnavailable();
      const operationKey = JSON.stringify([key, request.operationId]);
      const original = supergroupOperations.get(operationKey) ?? { workId: current.work.id, revision: current.work.revision };
      if (original.workId !== current.work.id) throw new GroupRouteUnavailable();
      supergroupOperations.set(operationKey, original);
      const sent = supergroupSendGroupResultSchema.parse(unwrapGroup(await service.sendGroupInput({ group: key, workId: original.workId,
        expectedRevision: original.revision, operationId: request.operationId, text: request.text,
        memberIds: request.memberIds ?? [], ...(request.replyTo ? { replyTo: request.replyTo } : {}) })));
      await Promise.all([result.catalog.refresh(), result.messageView(key).refresh()]);
      const { receipt, view: sentView } = sent;
      // Persistence precedes queuing. A retry can see a stored receipt before
      // admission, or a different operation's response after reconnecting.
      if (receipt.operationId !== request.operationId || receipt.expectedRevision !== original.revision ||
          sentView.work.id !== original.workId || sentView.work.group?.groupId !== key.groupId ||
          sentView.work.group.groupCreatedAt !== key.groupCreatedAt ||
          (sentView.group && (sentView.group.group.id !== key.groupId || sentView.group.group.createdAt !== key.groupCreatedAt ||
            sentView.group.group.rootSessionId !== rootId || sentView.group.group.supergroup?.workId !== original.workId)) ||
          receipt.state === 'stored') throw new GroupRouteUnavailable();
      if (sent.receipt.state === 'conflict' || sent.receipt.state === 'cancelled' || sent.receipt.state === 'unknown') {
        patchDraft(rootId, value => ({ ...value, errorCode: 'supergroup-conflict', ...(sent.receipt.state === 'conflict' ? { operation: undefined } : {}) }));
        if (sent.receipt.state === 'conflict') supergroupOperations.delete(operationKey);
        throw new Error('Supergroup input saved but not queued');
      }
      supergroupOperations.delete(operationKey);
      patchDraft(rootId, value => ({ ...value, errorCode: undefined, errorDiagnostic: undefined }));
      // Queued inputs do not yet own a turn. Never select the preceding question.
      const turnId = sentView.group?.turns.find(turn => turn.inputMessageId === receipt.messageId &&
        sentView.work.turnIds.includes(turn.id) && (receipt.seq === undefined || turn.inputSeq === undefined || turn.inputSeq === receipt.seq))?.id;
      return turnId ? { turnId } : {};
    },
    selection,
    select(id, createdAt) {
      requested = { selectedId: id, createdAt, requestId: ++requestSequence };
      selection.reset(requested);
    },
    consumeSelection(requestId) {
      if (requested.requestId !== requestId) return;
      requested = {};
      selection.reset(requested);
    },
    catalog: createPollingCatalog(
      ctx,
      { groups: [] as GroupSummary[] },
      async signal => {
        if (cold) {
          // Without a status service, start the list synchronously so a
          // concurrent roster refresh supersedes the intended request.
          const pending = waitForGroupStartup(ctx, signal);
          if (pending) await pending;
          signal.throwIfAborted();
          cold = false;
        }
        return { groups: unwrapGroup(await remote().list()).map((g) => groupSummarySchema.parse(g)) };
      },
      options,
    ),
    historicalWindow(key, seq, membershipRevision) {
      const beforeSeq = (Math.floor(seq / GROUP_TIMELINE_LIMIT) + 1) * GROUP_TIMELINE_LIMIT;
      const id = JSON.stringify([key.groupId, key.groupCreatedAt, membershipRevision, beforeSeq]);
      const active = historyReads.get(id);
      if (active) return active;
      const load = readHistory(remote(), key, { scope: 'messages', beforeSeq, limit: GROUP_TIMELINE_LIMIT }, reading.signal)
        .finally(() => historyReads.delete(id));
      historyReads.set(id, load);
      return load;
    },
    async quotedMessage(key, id, signal) {
      if (!live || signal?.aborted) return;
      if (typeof remote().historyPage === 'function') {
        const direct = await readHistory(remote(), key, { scope: 'message', messageId: id }, signal)
          .catch(error => { if (!signal?.aborted) throw error; return undefined; });
        if (direct) return live && !signal?.aborted ? direct.messages.find(row => row.id === id) : undefined;
      }
      let beforeSeq: number | undefined;
      while (live && !signal?.aborted) {
        const response = await remote().view(key, beforeSeq === undefined ? {} : { beforeSeq });
        if (!live || signal?.aborted) return;
        const page = checkedGroupView(key, unwrapGroup(response));
        const message = page.messages.find(row => row.id === id); if (message) return message;
        const next = page.messages[0]?.seq;
        if (!page.hasEarlier || next === undefined || (beforeSeq !== undefined && next >= beforeSeq)) return;
        beforeSeq = next;
      }
    },
    async loadThrough(key, seq) {
      const group = unwrapGroup(await remote().open(key));
      const sessions = ctx.get('sessions') as unknown as ISessions | undefined;
      const binding = sessions?.binding(group.sessionId as SessionId);
      if (!live || !binding) throw new Error('Group session unavailable');
      await binding.session.loadThrough(seq as SessionSeq);
    },
    messageView(key) {
      const id = JSON.stringify(key); let view = messageViews.get(id);
      if (!view) {
        // Native message nodes mount before the composer during session restore.
        // Do not cache an early page failure while the directory is still starting.
        view = createPollingCatalog(ctx, {} as { view?: GroupView }, async signal => {
          if (cold) {
            const pending = waitForGroupStartup(ctx, signal);
            if (pending) await pending;
            signal.throwIfAborted();
          }
          return { view: await readConversation(remote(), key, signal) };
        }, options, delivering);
        messageViews.set(id, view);
      }
      return view;
    },
    createView(key) {
      const view = createPollingCatalog(
        ctx,
        {} as { view?: GroupView },
        async signal => ({ view: await readConversation(remote(), key, signal) }),
        options,
        delivering,
      );
      return {
        ...view,
        subscribe(listener) { openViews.set(view, key); return view.subscribe(listener); },
        observe(listener) { openViews.set(view, key); return view.observe(listener); },
        dispose() { openViews.delete(view); view.dispose(); },
      };
    },
    async refreshRoster(key) {
      const views: PollingCatalog<{ view?: GroupView }>[] = [];
      const reads = [result.catalog.refresh()];
      const messages = messageViews.get(JSON.stringify(key));
      if (messages) { views.push(messages); reads.push(messages.refresh()); }
      for (const [view, target] of openViews) {
        if (key.groupId === target.groupId && key.groupCreatedAt === target.groupCreatedAt) { views.push(view); reads.push(view.refresh()); }
      }
      await Promise.all(reads);
      if (result.catalog.getSnapshot().error || views.some(view => view.getSnapshot().error))
        throw new Error('Roster updated; refresh incomplete');
    },
  };
  return result;
}
