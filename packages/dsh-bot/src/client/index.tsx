import { refreshChannelRoutes } from './channel-refresh.js';
import { sessionStatusStore } from './session-status.js';
import { registerWorkCards,type WorkActions } from './work-status.js';
import { resolveWork } from '../shared/work-status.js';
import { locateReceipt, revealForm } from './receipt-locator.js';
import { proactiveStatusSchema } from '../shared/proactive/protocol.js';
import { invalidateMainChats, mainChatState, onReceiptInvalidated, watchMainChatInvalidations } from './main-chat-state.js';
import { inputFor, insertNativeQuote } from './main-chat-handoff.js';
import { dispatchOwner } from './model-catalog-state.js';
import { registerCodexMainChat } from './codex-main-chat.js';
import { registerChannelComposer } from './channel-composer.js';
import { registerChannelTranscript } from './channel-transcript.js';
import { registerMainChatTimeline } from './main-chat-timeline.js';
import { registerDispatchChatCard } from './dispatch-chat.js';
import {createFeedbackActions} from "./proactive/feedback-api.js";
import { matchesCreation, restoreRecentPreferences } from './pages/recent-conversations.js';
import { CAPABILITIES_REMOTE, capabilityResult } from '../shared/capabilities-contract.js';
import { refreshMainChats } from './main-chat-state.js';
import { createModelCatalog, readDispatchSummary, readBotFileLocations, readBotWorkspace, requestDispatch, requestBotFiles, requestEngines } from './model-catalog-state.js';
import { sharedPollingScheduler } from './polling-scheduler.js';
import { createBackgroundActions } from './background-work-state.js';
import NATIVE_SUBAGENTS_REMOTE from '@deepseek-ai/dsh-subagent/remote';
import NATIVE_PERMISSION_REMOTE from '@deepseek-ai/dsh-permission-presets/remote';
import { MESSAGING_REMOTE, messageOverviewSchema } from '../shared/messaging-contract.js';
import { registerMessaging } from './messaging.js';
import { registerBotMainGuard } from './bot-main-guard.js';
import { registerBotPanel } from './bot-panel.js';
import type { BotPanelSection } from './components/BotRightPanel.js';
import { createProactiveWorkSource } from './proactive/work-state.js';
import { createFollowUpSource } from './proactive/follow-up-state.js';
import type { BotRecord } from '../shared/schema.js';
import { GroupSessionLeading, GroupSessionHover } from './components/GroupSessionRow.js';
import { WORKSPACE_REMOTE } from '../shared/workspace-contract.js';
import { createWorkspaceActions } from './workspace-state.js';
import type { GroupKey, GroupSummary } from '../shared/groups.js';
import { GROUPS_REMOTE } from '../shared/groups-contract.js';
import { createGroupActions } from './groups-state.js';
import { OPTIONAL_REMOTE } from '../shared/channel-contract.js';
import { TOWN_REMOTE } from '../shared/town-contract.js';
import { createTownActions } from './town-state.js';
import { createGroupRecallBinding } from './group-recall.js';
import { GroupSessionBadge } from './components/GroupSessionBadge.js';
import { registerWorkspaceGroups } from './workspace-group.js';
import { createTaskOriginFocus, createTaskSupportActions, type TaskOrigin } from './task-support.js';
import { registerSupergroup, registerSupergroupSettings } from './supergroup.js';
import { stopGroupWork } from './stop-group.js';
import { registerGroupDetails } from './group-details.js';
import { supergroupViewSchema } from '../shared/supergroup.js';
import type { WorkMaterialsActions } from './work-materials.js';
import { COLLABORATION_REMOTE } from '../shared/collaboration-contract.js';
import { createCollaborationActions } from './collaboration-state.js';
import { INTEGRATIONS_REMOTE } from '../shared/integrations-contract.js';
import { createIntegrationActions } from './integrations-state.js';
import NATIVE_SCHEDULE_REMOTE from '@deepseek-ai/dsh-schedule/remote';
import { PROACTIVE_REMOTE } from '../shared/proactive/remote-contract.js';
import { AUTOMATION_REMOTE } from '../shared/automation-contract.js';
import { createRoutineActions } from './automation-state.js';
import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-gateway/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import type {} from '@deepseek-ai/dsh-client-ui-layout/client';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import TYPERT_REMOTE from '../typert.remote-client.js';
import type { DshBotRemoteMethods } from '../shared/remote-contract.js';
import { Config } from './config.js';
import { registerBotsRightTab } from './right-tab.js';
import { BotsPage, type BotsPageInjected } from './pages/BotsPage.js';
import { createPendingWorkSource } from './pending-work.js';
import { BotConversationWorkspace, type BotWorkspaceInjected } from './components/BotConversationWorkspace.js';
import { BotComposerIdentity } from './components/BotComposerIdentity.js';
import { createOnboardingTransport } from './onboarding-transport.js';
import { PreservedPersonaDraft } from './main-chat-draft.js';
import { registerOnboardingNotice } from './onboarding-notice.js';
import type { StartOnboardingInput } from '../shared/onboarding.js';
import { FirstChatHint } from './components/FirstChatHint.js';
import { BotBlockedTurnHeaders } from './components/BotBlockedTurnHeaders.js';
import { SessionBotBadge } from './components/SessionBotBadge.js';
import { BrandMark } from './components/BrandMark.js';
import { SessionBotLeading, SessionBotHover, type SessionBotRowInjected } from './components/SessionBotLeading.js';
import { BotSessionsSidebar, type BotSessionsSidebarInjected } from './components/BotSessionsSidebar.js';
import type { MemoryCatalog } from './memory-state.js';
import { memoryPanelFactory } from './memory-panel.js';
import { createBotDetailSource, type BotDetailDestination } from './detail-state.js';
import { createPageNavigation } from './pages/page-navigation.js';
import { createBotCatalog } from './state.js';
import { createActivityCatalog } from './activity-state.js';

export { Config };

const namespace = 'dsh-bot';

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dsh-bot': keyof typeof en.ui;
  }
}

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap { dshBotPersona: unknown; dshBotGroupAsk: unknown }
}

// Standard Web/Desktop composition includes locale (dsh-v0.2.1-rc.2:
// packages/bundle/web-app/cordis.patch.yml:257-258). Cordis waits for both services.
// This assembly mounts dshBot, so it must not depend on remote.dshBot itself.
export const inject = ['slots', 'locale', 'remote', 'uiWorkspace', 'workspaces', 'sessions', 'layout'];

function BotsIcon({ size }: PropsRuntime<'sidebar.panellist'>) {
  return <BrandMark size={size} />;
}

function unwrap<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

export async function apply(ctx: Context, options: Partial<Config> = {}): Promise<void> {
  const config = Config(options);
  ctx.effect(() => {
    let storage: Storage | undefined;
    try { storage = window.localStorage; } catch { /* Browser storage can be disabled. */ }
    return restoreRecentPreferences(storage, window.location.pathname);
  }, 'dsh-bot: recent conversation preferences');
  await ctx.effect(async () => await ctx.remote.$mount(TYPERT_REMOTE), 'dsh-bot: Remote contribution');
  // Standard Web already mounts this public namespace; slim clients may not.
  if (!ctx.get('remote.schedule'))
    await ctx.effect(async () => await ctx.remote.$mount(NATIVE_SCHEDULE_REMOTE), 'dsh-bot: native schedule Remote');
  if (!ctx.get('remote.subagents'))
    await ctx.effect(async () => await ctx.remote.$mount(NATIVE_SUBAGENTS_REMOTE), 'dsh-bot: native subagent Remote');
  if (!ctx.get('remote.permissionPresets'))
    await ctx.effect(async () => await ctx.remote.$mount(NATIVE_PERMISSION_REMOTE), 'dsh-bot: native permission Remote');
  await ctx.effect(() => ctx.remote.$mount(PROACTIVE_REMOTE), 'dsh-bot: proactive Remote');
  await ctx.effect(async () => await ctx.remote.$mount(AUTOMATION_REMOTE), 'dsh-bot: automation Remote');
  await ctx.effect(async () => await ctx.remote.$mount(INTEGRATIONS_REMOTE), 'dsh-bot: integration Remote');
  await ctx.effect(async () => await ctx.remote.$mount(COLLABORATION_REMOTE), 'dsh-bot: collaboration Remote');
  await ctx.effect(async () => await ctx.remote.$mount(GROUPS_REMOTE), 'dsh-bot: groups Remote');
  await ctx.effect(async () => await ctx.remote.$mount(WORKSPACE_REMOTE), 'dsh-bot: workspace Remote');
  ctx.effect(
    () =>
      ctx.locale.register(namespace, {
        en: en.ui,
        zh: zh.ui,
      }),
    'dsh-bot: dictionaries',
  );
  const t = ctx.locale.bind(namespace);
  await ctx.effect(async () => await ctx.remote.$mount(MESSAGING_REMOTE), 'dsh-bot: messaging Remote');
  await ctx.effect(async () => await ctx.remote.$mount(CAPABILITIES_REMOTE), 'dsh-bot: capabilities Remote');
  await ctx.effect(async () => await ctx.remote.$mount(OPTIONAL_REMOTE), 'dsh-bot: computer and messaging Remotes');
  await ctx.effect(async () => await ctx.remote.$mount(TOWN_REMOTE), 'dsh-bot: town Remote');
  const models = createModelCatalog(ctx, config);
  const catalog = createBotCatalog(ctx, config);
  const activity = createActivityCatalog(ctx, config);
  const routines = createRoutineActions(ctx, config);
  const integrations = createIntegrationActions(ctx, config);
  const collaboration = createCollaborationActions(ctx, config);
  const followUp = createFollowUpSource(ctx, config);
  const pageNavigation = createPageNavigation(ctx);
  const baseGroups = createGroupActions(ctx, config);
  const town = createTownActions(ctx, config, async () => {
    await Promise.all([catalog.refresh(), activity.refresh(), baseGroups.catalog.refresh()]);
  }, () => (t('activity.locale').startsWith('zh') ? 'zh' : 'en'));
  const groups = {
    ...baseGroups,
    catalog: {
      ...baseGroups.catalog,
      refresh: async () => {
        await Promise.all([baseGroups.catalog.refresh(), catalog.refresh(), activity.refresh()]);
      },
    },
    followUp,
    dispatch: undefined as NonNullable<BotsPageInjected['materialsWorkspace']>['dispatch'],
    async saveToTown(group: GroupKey) {
      await town.captureGroup({ group });
    },
    async readMemberProfile(bot: BotRecord) {
      const current = unwrap(await remote().get(bot.id));
      if (!active || current.id !== bot.id || current.createdAt !== bot.createdAt)
        throw new Error(t('errors.detailMissing'));
      return current;
    },
    canAddBot(bot: BotRecord) {
      return catalog.getSnapshot().entries.some(entry => entry.bot.id === bot.id && entry.bot.createdAt === bot.createdAt && entry.status?.preset.state === 'ok');
    },
    returnAfterDeletion(group: GroupKey, rootSessionId: string, section: 'groups' | 'recent') {
      if (!active) return;
      refreshNativeList();
      if (pageNavigation.group?.id === group.groupId && pageNavigation.group.createdAt === group.groupCreatedAt) delete pageNavigation.group;
      const currentPanel = ctx.layout.panelInfo?.getSnapshot().activePanelId;
      if (currentPanel) return;
      const current = Object.values(sessions.list.getSnapshot().byId).find(row => (row.retainedBy?.mainView ?? 0) > 0);
      if (current && current.id !== rootSessionId && !current.blank) return;
      pageNavigation.open?.(section);
      ctx.layout.selectPanel('dsh-bot' as MainPanelId);
    },
  };
  const groupRecall = createGroupRecallBinding(groups, t, (bot, prompt, signal) => askBot(bot, prompt, signal));
  const management = createWorkspaceActions(ctx, config, () => refresh());
  // Host and Client ambient Context declarations share a TS program here;
  // this entry runs only on the Client and uses its public service contract.
  const sessions = ctx.sessions as unknown as ISessions;
  const detail = createBotDetailSource(ctx);
  const onboardingTransport = createOnboardingTransport();
  ctx.effect(() => () => onboardingTransport.dispose(), 'dsh-bot: onboarding transport diagnostics');
  const memories = new Set<MemoryCatalog>();
  // Client memory only: shared by page/sidebar, cleared on plugin unload.
  const preferredWorkspace = '';
  let active = true;
  ctx.effect(
    () => () => {
      active = false;
    },
    'dsh-bot: action lifetime',
  );
  // The first native list may predate Host recovery of a released main.
  // Refresh metadata only. Never open, retain or dispose a session here.
  function refreshNativeList() {
    if (active) void sessions.refresh().catch(() => {
      // A list read cannot undo a committed deletion. Leave retries to DSH.
    });
  }
  ctx.effect(() => {
    let done = false;
    let offList: (() => void) | undefined;
    const reconcile = () => {
      if (done || !active) return;
      const bots = catalog.getSnapshot();
      if (!bots.loaded || bots.error) return;
      const list = sessions.list.getSnapshot();
      if (list.phase === 'pending') {
        offList ??= sessions.list.subscribe(reconcile);
        return;
      }
      done = true;
      offList?.();
      offList = undefined;
      if (list.ids.length) queueMicrotask(refreshNativeList);
    };
    const offBots = catalog.watch?.(reconcile);
    reconcile();
    return () => { offBots?.(); offList?.(); };
  }, 'dsh-bot: reconcile native session list after Host startup');
  const remote = (): DshBotRemoteMethods => {
    const service = ctx.get('remote.dshBot');
    if (!active || !service) throw new Error(t('errors.unavailable'));
    return service;
  };
  const memoryRemote = (): DshBotRemoteMethods['memory'] => {
    const service = ctx.get('remote.dshBot.memory') as DshBotRemoteMethods['memory'] | undefined;
    if (!active || !service) throw new Error(t('errors.unavailable'));
    return service;
  };
  const mutate = async (operation: () => Promise<RemoteResult<unknown>>) => {
    const result = await operation();
    if (!result.ok && (result.error.code === 'bot/home-cleanup-failed' || result.error.code === 'bot/session-cleanup-failed')) {
      // The Host deletion has committed even though cleanup failed. Reflect
      // the authoritative catalog, then report the incomplete cleanup clearly.
      await Promise.all([catalog.refresh(), activity.refresh()]);
      const message = t(result.error.code === 'bot/session-cleanup-failed' ? 'delete.sessionCleanupFailed' : 'delete.homeCleanupFailed');
      throw Object.assign(new Error(message), { code: result.error.code, details: result.error.details });
    }
    unwrap(result);
    // A successful commit must not reuse a read begun before that commit.
    await Promise.all([catalog.refresh(), activity.refresh()]);
  };
  const refresh = async () => {
    await Promise.all([catalog.refresh(), activity.refresh(), town.catalog.refresh()]);
  };
  const openSession = async (id: string, beforeOpen?: (id: SessionId) => void, signal?: AbortSignal) => {
    if (!active || signal?.aborted) return;
    const navigation = ctx.layout.beginNavigation();
    try {
      await activity.markRead(id);
    } catch {
      // Read receipts are best effort. Do not leak transport/payload details
      // and do not block the primary action when the receipt cannot be saved.
      if (active) console.warn(t('activity.readFailed'));
    }
    if (active && !navigation.aborted && !signal?.aborted) {
      beforeOpen?.(id as SessionId);
      ctx.uiWorkspace.openSession(id as SessionId);
    }
  };
  const executionBridge = registerWorkspaceGroups(ctx, groups, catalog, openSession, models,
    bot => {
      const current = catalog.getSnapshot().entries.find(entry => entry.bot.id === bot.id);
      if (current?.bot.createdAt === bot.createdAt) openBot(bot.id);
    }, (bot, prompt, signal) => askBot(bot, prompt, signal));
  registerOnboardingNotice(ctx);
  const openExactMain = async (id: string, createdAt: number) => {
    const main = unwrap(await remote().openConversationExact({ botId: id, botCreatedAt: createdAt }));
    // The Host may have restored this exact blank from the native default
    // preset. Refresh the two identity reads used by the composer guard.
    const sessionId = main.sessionId as SessionId;
    if (active && !sessions.list.getSnapshot().byId[sessionId]) await sessions.refresh();
    const cached = sessions.list.getSnapshot().byId[sessionId]?.projectionValues?.agentPreset;
    const status = catalog.getSnapshot().entries.find(({ bot }) => bot.id === id && bot.createdAt === createdAt)?.status;
    if (active && (!status || status.mainSessionState === 'unavailable' || cached && cached !== status.presetId)) {
      await Promise.all([sessions.refreshProjections(sessionId), catalog.refresh()]);
    }
    return main;
  };
  let reserveMain: ReturnType<typeof registerCodexMainChat> | undefined;
  const startBot = async (id: string, signal?: AbortSignal, beforeOpen?: (id: SessionId) => void, operationId?: string, expectedBotCreatedAt?: number) => {
    if (!active || signal?.aborted) return;
    const navigation = ctx.layout.beginNavigation();
    const { sessionId } = expectedBotCreatedAt === undefined ? unwrap(await remote().openConversation(id)) : await openExactMain(id, expectedBotCreatedAt);
    if (!active || signal?.aborted || navigation.aborted) return;
    beforeOpen?.(sessionId as SessionId);
    const release = reserveMain?.(sessionId);
    try {
      ctx.uiWorkspace.openSession(sessionId as SessionId);
      if (operationId && active) {
        // A model failure must leave the native conversation open and editable.
        // Status is read by FirstChatHint; only navigation failures reject create.
        const intent = { botId: id, operationId, sessionId };
        void remote().startOnboarding(intent).then(unwrap).then(() => {
          if (active) onboardingTransport.clear(intent);
        }, () => { if (active) onboardingTransport.failed(intent); });
      }
      if (active) await refresh();
    } finally {
      release?.();
    }
  };
  const startExact = (bot: Pick<BotRecord, 'id' | 'createdAt'>, signal?: AbortSignal) => startBot(bot.id, signal, undefined, undefined, bot.createdAt);
  // Compatibility for existing injected callers: every launch resolves the same Host-owned main.
  const startBotInWorkspace = (
    id: string,
    _workspaceId: string,
    signal?: AbortSignal,
    beforeOpen?: (id: SessionId) => void,
  ) => startBot(id, signal, beforeOpen);
  const proactiveRemote = () => {
    const remote = ctx.get('remote.dshBot.proactive');
    if (!active || !remote) throw new Error('Proactive coordinator unavailable');
    return remote;
  };
  const proactiveWork = createProactiveWorkSource(ctx, {
    page: async (owner, collection) => unwrap(await proactiveRemote().activityPage({ owner, collection })),
    status: async () => unwrap(await proactiveRemote().status()),
    responsibilities: async owner => unwrap(await proactiveRemote().responsibilities(owner)),
    suggestions: async owner => unwrap(await proactiveRemote().botSuggestions(owner)),
    work: async owner => unwrap(await proactiveRemote().botWork(owner)),
  }, config);
  const taskSupport = createTaskSupportActions(ctx, listener => groups.catalog.watch?.(listener) ?? (() => {}));
  const taskFocus = createTaskOriginFocus();
  ctx.effect(() => () => taskFocus.set(), 'dsh-bot: task navigation lifetime');
  const openPendingTask = async (target: TaskOrigin) => {
    if (!active) return;
    const navigation = ctx.layout.beginNavigation();
    const pending = await taskSupport.pending();
    const match = pending.find(row => row.workId === target.workId && row.originSessionId === target.originSessionId
      && row.inputMessageId === target.inputMessageId && row.owner.botId === target.owner.botId
      && row.owner.botCreatedAt === target.owner.botCreatedAt);
    const bot = match && unwrap(await remote().get(target.owner.botId));
    if (!active || navigation.aborted) return;
    if (!bot || bot.createdAt !== target.owner.botCreatedAt) throw new Error(t('taskSupport.failed'));
    await openSession(target.originSessionId, () => taskFocus.set(target));
  };
  const supergroupSettings = await registerSupergroupSettings(ctx, catalog);
  let clearLocation: (() => void) | undefined;
  ctx.effect(() => () => clearLocation?.(), 'dsh-bot: pending work navigation');
  const page: BotsPageInjected = {
    taskSupport,
    openPendingTask,
    pendingWork: createPendingWorkSource(ctx, catalog, followUp, {
      ownerWork: proactiveWork,
      suggestions: async (owner, cursor) => unwrap(await proactiveRemote().activityPage({ owner, collection: 'suggestions', ...(cursor ? { cursor } : {}) })),
      openSuggestion: (owner, id) => showBotPage(owner.botId, { botCreatedAt: owner.botCreatedAt, section: 'work', target: { kind: 'suggestion', id } }),
      status: async () => proactiveStatusSchema.parse(unwrap(await proactiveRemote().status())).state,
      dispatch: request => readDispatchSummary(ctx, request),
      watchInvalidation: onReceiptInvalidated,
      async openReceipt({ receipt }, signal) {
        if (!receipt || !active || signal?.aborted) return;
        clearLocation?.();
        const { bot, sessionId, id, historical } = receipt;
        const panel = !receipt.chat && !receipt.messageId && !historical;
        const surface = panel ? 'panel' : 'conversation';
        if (locateReceipt(bot, sessionId, id, surface)) return;
        const mounted = () => ctx.get('sidebarRight')?.mounted.getSnapshot();
        if (mounted() !== sessionId) ctx.uiWorkspace.openSession(sessionId as SessionId);
        // Pin older form-only rows through the existing authorized history
        // window. Do not request a second transcript or replay the operation.
        const release = panel && materialsWorkspace.dispatch
          ? mainChatState(materialsWorkspace.dispatch, { id: bot.botId, createdAt: bot.botCreatedAt }, sessionId).pin(`id:${id}`)
          : undefined;
        let opened = false, arrived = false;
        const locate = () => {
          if (!active || !catalog.getSnapshot().entries.some(({ bot: b }) =>
            b.id === bot.botId && b.createdAt === bot.botCreatedAt)) return true;
          if (arrived && mounted() !== sessionId) return true;
          if (mounted() === sessionId) {
            arrived = true;
            if (panel && !revealForm(bot, sessionId) && !opened) {
              opened = true;
              botPanel.open(bot.botId, 'tasks');
            }
          }
          return locateReceipt(bot, sessionId, id, surface);
        };
        if (locate()) { release?.(); return; }
        // The originating page may unmount during navigation. Keep a single
        // bounded observer for the destination, disposed on supersession.
        const observer = new MutationObserver(() => { if (locate()) clear(); });
        const timeout = setTimeout(() => clear(), config.pollIntervalMs);
        const clear = () => {
          observer.disconnect(); clearTimeout(timeout); release?.();
          if (clearLocation === clear) clearLocation = undefined;
        };
        clearLocation = clear;
        observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'inert'] });
      },
      work: async (owner, cursor) => unwrap(await proactiveRemote().activityPage({ owner, collection: 'work', ...(cursor ? { cursor } : {}) })),
      openSession: id => openSession(id),
      openBot: (owner, id) => showBotPage(owner.botId, { botCreatedAt: owner.botCreatedAt, section: 'work',
        ...(id ? { target: { kind: 'work', id } } : {}) }),
    }, config),
    proactiveWork,
    followUp,
    onOpenFollowUpWork: (owner, id) => detail.open(owner.botId, {
      botCreatedAt: owner.botCreatedAt, section: 'work', target: { kind: 'work', id },
    }),
    proactiveGovernance: { forget: async input => unwrap(await proactiveRemote().forgetSource(input)) },
 proactiveFeedback:createFeedbackActions(ctx,()=>active),
 proactiveResponsibilities:{list:async owner=>unwrap(await proactiveRemote().responsibilities(owner)),mutate:async input=>unwrap(await proactiveRemote().changeResponsibility(input))},
    proactive: {
      activityPage: async input => unwrap(await proactiveRemote().activityPage(input)),
      setup: async input => unwrap(await proactiveRemote().setup(input)),
      submitDocument: async input => unwrap(await proactiveRemote().submitDocument(input)),
      reconcileWork: async input => unwrap(await proactiveRemote().reconcileWork(input)),
      workDetail: async input => unwrap(await proactiveRemote().workDetail(input)),
      workContinuation: async input => unwrap(await proactiveRemote().workContinuation(input)),
      adjust:async input=>unwrap(await proactiveRemote().adjustSuggestion(input)),
      change: async input => unwrap(await proactiveRemote().changeSuggestion(input)),
      feedback: async input => unwrap(await proactiveRemote().feedback(input)),
 workHistory:async input=>unwrap(await proactiveRemote().workHistory(input)),
 workspaceReview:async input=>unwrap(await proactiveRemote().workspaceReview(input)),
      groupReview: async input => unwrap(await proactiveRemote().groupReview(input)),
      externalNotice: async input => unwrap(await proactiveRemote().externalNotice(input)),
      accept: async input => unwrap(await proactiveRemote().accept(input)),
      cancel: async input => unwrap(await proactiveRemote().cancel(input)),
      pause: async input => unwrap(await proactiveRemote().pause(input)),
      revokeSource: async input => unwrap(await proactiveRemote().revokeSource(input)),
      review: async input => unwrap(await proactiveRemote().review(input)),
    },
    models,
    background: createBackgroundActions(ctx, config),
    messages: { subscribe(refresh) { return ctx.effect(() => sharedPollingScheduler(ctx, config).register({
      polling: true, refresh: async () => { await refresh(); return undefined; },
    }), 'dsh-bot: message overview'); }, async request(input) {
      const remote = ctx.get('remote.dshBot.messaging');
      if (!active || !remote) throw new Error(t('messages.disabled'));
      return messageOverviewSchema.parse(unwrap(await remote.request(input)));
    } },
    routines,
    integrations,
    collaboration,
    groups,
    town,
    management,
    pageNavigation,
    supergroupSettings,
    hooks: {
      catalog,
      activity,
      sessionCatalog: sessions.list,
      workspaceCatalog: ctx.workspaces.list,
      botDetail: detail,
    },
    onOpenSession: (id, signal) => openSession(id, undefined, signal),
    onDetailConsumed: detail.consume,
    onCountMemories: async (id) => unwrap(await memoryRemote().removalScope(id)),
    createMemoryPanel: memoryPanelFactory(ctx, memories, () => ({
      pollIntervalMs: catalog.getSnapshot().pollIntervalMs, pageSize: config.memoryPageSize,
    }), memoryRemote, openSession, groupRecall),
    onRefresh: refresh,
    getCatalogSnapshot: catalog.getSnapshot,
    isCatalogRefreshing: catalog.isRefreshing,
    getPreferredWorkspace: () => preferredWorkspace,
    onPollInterval: (value) => {
      const interval = Config({ pollIntervalMs: value }).pollIntervalMs;
      catalog.setPollIntervalMs(interval);
      activity.setPollIntervalMs(interval);
      routines.catalog.setPollIntervalMs(interval);
      integrations.catalog.setPollIntervalMs(interval);
      collaboration.im.setPollIntervalMs(interval);
      groups.catalog.setPollIntervalMs(interval);
      groups.channelRoster?.setPollIntervalMs(interval);
      town.catalog.setPollIntervalMs(interval);
      models.catalog.setPollIntervalMs(interval);
      for (const memory of memories) memory.setPollIntervalMs(interval);
    },
    onInstallBuiltin: input => mutate(() => remote().installBuiltin(input)),
    onCreate: async (input) => {
      try { await mutate(() => remote().create(input)); }
      catch (error) {
        await catalog.refresh();
        // The Host may have committed before the transport failed; only recognize
        // this exact generated identity and complete intent, never an arbitrary ID collision.
        if (!catalog.getSnapshot().entries.some(entry => matchesCreation(input, entry.bot))) throw error;
      }
    },
    onCreateForChat: async (bot, operationId, language, openNext) => {
      const created = unwrap(await remote().createForChat({ bot, operationId, language }));
      // The exact open checks the new identity, then refreshes all three lists.
      // Do not scan every old conversation before even requesting that main.
      if (!openNext) await refresh();
      return { id: created.id, createdAt: created.createdAt };
    },
    onStartCreated: (id, operationId, signal) => startBot(id, signal, undefined, operationId),
    onEditPersona: async (bot) => {
      if (!active) return;
      const navigation = ctx.layout.beginNavigation();
      const current = unwrap(await remote().get(bot.id));
      if (!active || navigation.aborted) return;
      if (current.createdAt !== bot.createdAt) throw new Error(t('errors.detailMissing'));
      const { sessionId } = await openExactMain(bot.id, bot.createdAt);
      const conversation = ctx.get('conversation');
      if (!active || navigation.aborted) return;
      if (!conversation) throw new Error(t('errors.unavailable'));
      await sessions.using(sessionId as SessionId, { source: 'dshBotPersona' }, async reference => {
        const binding = await reference.ready;
        if (!active || navigation.aborted) return;
        const latest = unwrap(await remote().get(bot.id));
        if (!active || navigation.aborted) return;
        if (latest.createdAt !== bot.createdAt) throw new Error(t('errors.detailMissing'));
        const result = conversation.input.requestDraftInitialization(binding, { prompt: t('persona.prompt') });
        if (result !== 'applied') throw new PreservedPersonaDraft(t('persona.draftBlocked'));
        ctx.uiWorkspace.openSession(sessionId as SessionId);
      });
    },
    onUpdate: async (id, patch) => {
      try { await mutate(() => remote().update(id, patch)); }
      catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'bot/conflict') await catalog.refresh();
        throw error;
      }
    },
    onDuplicate: (id, newId) => mutate(() => remote().duplicate(id, newId)),
    onReadFileLocations: owner => readBotFileLocations(ctx, owner),
    onDelete: async (id, options) => {
      await mutate(() => remote().delete(id, options));
      if (options.deleteSession) refreshNativeList();
    },
    onEnsureHome: async (id) => unwrap(await remote().ensureHome(id)).path,
    onEnsureBotsWorkspace: async () => unwrap(await remote().ensureBotsWorkspace()).path,
    onPickDirectory:
      typeof ctx.uiWorkspace.pickDirectory === 'function' ? () => ctx.uiWorkspace.pickDirectory() : undefined,
    onStart: startBot,
    onStartExact: startExact,
    onStartInWorkspace: startBotInWorkspace,
  };
  registerBotsRightTab(
    ctx,
    {
      hooks: { catalog, activity, sessionCatalog: sessions.list, workspaceCatalog: ctx.workspaces.list },
      onOpenSession: (id, signal) => openSession(id, undefined, signal),
      onStart: startBot,
      onStartInWorkspace: startBotInWorkspace,
      getPreferredWorkspace: page.getPreferredWorkspace,
      onRefresh: refresh,
      onManage: () => {
        if (active) ctx.layout.selectPanel('dsh-bot' as MainPanelId);
      },
    },
    { open: openSession, start: startBot, startInWorkspace: startBotInWorkspace },
  );
  const showBotPage = (id: string, destination?: BotDetailDestination) => {
    if (!active) return;
    detail.open(id, destination);
    ctx.layout.selectPanel('dsh-bot' as MainPanelId);
  };
  const workMaterials: WorkMaterialsActions = {
    async list(scope) {
      const service = ctx.get('remote.dshBotSupergroup');
      if (!active || !service) throw new Error(t('supergroup.unavailable'));
      return supergroupViewSchema.array().parse(unwrap(await service.catalog(scope)));
    },
    tasks: taskSupport, integrations, openSession: page.onOpenSession,
  };
  const openGroupDetails = registerGroupDetails(ctx, {
    actions: groups, bots: catalog, executionBridge, work: workMaterials, openBot: startExact,
    async stopWork({ group }) {
      const service = ctx.get('remote.dshBotSupergroup');
      if (!active || !service) throw new Error(t('supergroup.unavailable'));
      await stopGroupWork(group, {
        read: async () => supergroupViewSchema.nullable().parse(unwrap(await service.byGroup({ group: { groupId: group.id, groupCreatedAt: group.createdAt } }))),
        async cancel(work) {
          if (!active) throw new Error(t('supergroup.unavailable'));
          unwrap(await service.cancel({ workId: work.id, expectedRevision: work.revision }));
        },
        refresh: groups.catalog.refresh,
      });
    },
    async openOrigin({ group }) {
      if (!active || !group.supergroup) return;
      const { owner, originSessionId } = group.supergroup;
      const navigation = ctx.layout.beginNavigation();
      const status = unwrap(await remote().status());
      const bot = unwrap(await remote().get(owner.botId));
      if (!active || navigation.aborted) return;
      if (bot.createdAt !== owner.botCreatedAt || !status.some(row => row.id === owner.botId && row.mainSessionId === originSessionId))
        throw new Error(t('errors.detailMissing'));
      await openSession(originSessionId);
    },
  });
  ctx.effect(watchMainChatInvalidations, 'dsh-bot: retire external results across windows');
  const workStatus:WorkActions={
    read:async query=>{
      const rows=unwrap(await remote().workStatus(query));
      const native=sessionStatusStore(ctx)?.getSnapshot();
      for(const row of rows){
        if(!row.main||query.topic==='runtime')continue;
        if(!native){row.partial=true;continue;}
        const pending=native.get(row.main)?.pendingInteraction;
        if(pending){
          const item=row.items.find(i=>i.session===row.main && i.kind==='chat' && i.engine==='DSH');
          const state=pending==='question'?'input':'approval';
          if(item)item.state=state;
          else row.items.push({kind:'chat',engine:'DSH',session:row.main,state});
        }
      }
      return rows;
    },
    open:id=>openSession(id),
    draft:(id,text)=>{
      const input=inputFor(ctx,id);
      const current=input?.state.getSnapshot();
      if(!input||!current||current.draft||current.attachmentIds.length||current.phase!=='plain')return false;
      input.setDraft(text);return true;
    },
    watch:refresh=>ctx.effect(()=>sharedPollingScheduler(ctx,config).register({polling:true,refresh:async()=>{await refresh();return undefined;}}),'dsh-bot: visible work status'),
  };
  const materialsWorkspace: NonNullable<BotsPageInjected['materialsWorkspace']> = {
    dispatch: {
      workStatus,
      computer:management.computer,
      workQuery:text=>resolveWork(text,catalog.getSnapshot().entries.map(e=>e.bot)),
      request: (owner, op) => requestDispatch(ctx, owner, op),
      engines: async op=>{
        const result=await requestEngines(ctx,op);
        if(op.op!=='list'&&op.op!=='catalog'&&!result.problem)refreshMainChats();
        return result;
      },
      owner: (session, anchor) => dispatchOwner(ctx, session, anchor),
      compactQuotes: session => typeof inputFor(ctx, session)?.insertQuote === 'function',
      insertQuote: (bot, session, excerpt, display) => {
        if (!catalog.getSnapshot().entries.some(row => row.bot.id === bot.id &&
          row.bot.createdAt === bot.createdAt && row.status?.mainSessionId === session)) return false;
        if (!insertNativeQuote(ctx, bot, session, excerpt, display)) return false;
        // A user who explicitly quotes into DSH should see the local draft,
        // even if a channel composer was covering it. Keep that draft separate.
        refreshChannelRoutes(session, '');
        return true;
      },
      allow: async (bot, allowedExecutors) => { await mutate(() => remote().update(bot.id, {
        expectedCreatedAt: bot.createdAt, expectedUpdatedAt: bot.updatedAt, allowedExecutors,
      })); invalidateMainChats(); },
      pickDirectory: page.onPickDirectory,
      watch: refresh => ctx.effect(() => sharedPollingScheduler(ctx, config).register({
        polling: true, refresh: async () => { await refresh(); return undefined; },
      }), 'dsh-bot: external dispatch receipts'),
    },
    read: owner => readBotWorkspace(ctx, owner),
    files: (owner, operation) => requestBotFiles(ctx, owner, operation),
    watchFiles: refresh => ctx.effect(() => sharedPollingScheduler(ctx, config).register({
      polling: true, refresh: async () => { await refresh(); return undefined; },
    }), 'dsh-bot: authorized memory file view'),
    work: workMaterials,
    // Only persona.prefix changes; the version check refuses to overwrite a newer edit.
    onSaveRole: async (bot, prefix, seenUnsavedAt) => {
      try {
        await mutate(() => remote().update(bot.id, {
          persona: { ...bot.persona, prefix }, expectedCreatedAt: bot.createdAt, expectedUpdatedAt: bot.updatedAt,
        }));
      } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'bot/conflict') await catalog.refresh();
        throw error;
      }
      // Resolve the chat proposal the user was shown; one that arrived while they edited stays.
      if (seenUnsavedAt !== undefined) {
        try {
          await mutate(() => remote().dismissUnsavedRole(bot.id, seenUnsavedAt));
        } catch {
          // The role is saved; the proposal simply stays until it is dismissed.
        }
      }
    },
    onDismissUnsavedRole: ({ botId }, at) => mutate(() => remote().dismissUnsavedRole(botId, at)),
  };
  groups.dispatch = materialsWorkspace.dispatch;
  page.materialsWorkspace = materialsWorkspace;
  if (materialsWorkspace.dispatch) {
    registerWorkCards(ctx,catalog,workStatus);
    registerDispatchChatCard(ctx, catalog, materialsWorkspace.dispatch);
    reserveMain = registerCodexMainChat(ctx, catalog, materialsWorkspace.dispatch);
    registerMainChatTimeline(ctx, catalog, materialsWorkspace.dispatch);
  }
  registerChannelTranscript(ctx);
  registerChannelComposer(ctx, catalog, (id, botCreatedAt, channelId) =>
    showBotPage(id, { botCreatedAt, section: 'channels', channelId }));
  const botPanel = registerBotPanel(ctx, {
    pendingWork: page.pendingWork,
    hooks: { catalog },
    proactiveWork,
    followUp,
    workMaterials,
    materialsWorkspace,
    onOpenSkills: owner => showBotPage(owner.botId, { botCreatedAt: owner.botCreatedAt, section: 'skills' }),
    messages: page.messages,
    onOpenSession: (id) => openSession(id),
    onStart: ({ botId, botCreatedAt }) => startExact({ id: botId, createdAt: botCreatedAt }),
    onOpenMemory: owner => showBotPage(owner.botId, { botCreatedAt: owner.botCreatedAt, section: 'memory' }),
    onOpenSettings: owner => showBotPage(owner.botId, { botCreatedAt: owner.botCreatedAt, section: 'settings' }),
    onOpenMaterials: owner => showBotPage(owner.botId, { botCreatedAt: owner.botCreatedAt, section: 'materials' }),
    onOpenWork: (owner, target) => showBotPage(owner.botId, { botCreatedAt: owner.botCreatedAt, section: 'work', target }),
    onSaveRole: materialsWorkspace.onSaveRole,
    onDismissUnsavedRole: materialsWorkspace.onDismissUnsavedRole,
  });
  const openBot = (id: string, section?: BotPanelSection, expectedCreatedAt?: number) => {
    if (!active) return;
    const bot = catalog.getSnapshot().entries.find(entry => entry.bot.id === id)?.bot;
    if ((expectedCreatedAt !== undefined && bot?.createdAt !== expectedCreatedAt) || !botPanel.open(id, section)) {
      const destination: BotDetailDestination = section === 'messages' ? { section: 'work', target: { kind: 'messages' } }
        : section === 'tasks' ? { section: 'work' } : section === 'materials' ? { section } : {};
      showBotPage(id, { botCreatedAt: expectedCreatedAt ?? bot?.createdAt, ...destination });
    }
  };
  registerBotMainGuard(ctx, catalog, showBotPage, bot => startExact(bot));
  const askBot = async (bot: Pick<BotRecord, 'id' | 'createdAt'>, prompt: string, signal?: AbortSignal) => {
    if (!active || signal?.aborted) return;
    const navigation = ctx.layout.beginNavigation();
    const current = unwrap(await remote().get(bot.id));
    if (!active || navigation.aborted || signal?.aborted) return;
    if (current.createdAt !== bot.createdAt) throw new Error(t('errors.detailMissing'));
    const { sessionId } = await openExactMain(bot.id, bot.createdAt);
    const conversation = ctx.get('conversation');
    if (!active || navigation.aborted || signal?.aborted) return;
    if (!conversation && prompt) throw new Error(t('errors.unavailable'));
    await sessions.using(sessionId as SessionId, { source: 'dshBotGroupAsk' }, async reference => {
      const binding = await reference.ready;
      if (!active || navigation.aborted || signal?.aborted) return;
      const latest = unwrap(await remote().get(bot.id));
      if (!active || navigation.aborted || signal?.aborted) return;
      if (latest.createdAt !== bot.createdAt) throw new Error(t('errors.detailMissing'));
      if (prompt) {
        const result = conversation?.input.requestDraftInitialization(binding, { prompt });
        if (result !== 'applied') throw new Error(t('groups.askFailed'));
      }
      ctx.uiWorkspace.openSession(sessionId as SessionId);
    });
  };
  registerMessaging(ctx, { groups, usage: async (id, session, language) => unwrap(await remote().teamUsage(id, session, language)),
    onOpenBot: (id, createdAt) => openBot(id, undefined, createdAt), onShowStatus: (id, createdAt) => openBot(id, 'messages', createdAt) });
  const firstChatInjected = () => ({
    hooks: { catalog: { getSnapshot: catalog.getSnapshot, subscribe: catalog.observe }, activity },
    onMarkRead: activity.markRead,
    onOpenBot: (id: string) => openBot(id),
    onboardingTransport,
    onDraftExample: (sessionId: string, owner: Pick<BotRecord, 'id' | 'createdAt'>, prompt: string) => {
      if (!active || !catalog.getSnapshot().entries.some(({ bot, status }) => bot.id === owner.id &&
        bot.createdAt === owner.createdAt && status?.mainSessionId === sessionId)) return false;
      return workStatus.draft(sessionId, prompt);
    },
    onOnboardingStatus: async (id: string) => unwrap(await remote().onboardingStatus(id)),
    onRetryOnboarding: async (input: StartOnboardingInput) => {
      try {
        const result = unwrap(await remote().retryOnboarding(input));
        if (active) onboardingTransport.clear(input);
        return result;
      } catch (error) { if (active) onboardingTransport.failed(input); throw error; }
    },
  });
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'dsh-bot-first-chat', locale: namespace,
    inject: firstChatInjected,
  }, FirstChatHint)), 'dsh-bot: first chat guidance');
  ctx.effect(() => ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
    name: 'conversation.chat.turnTail', id: 'dsh-bot-blocked-turn', locale: namespace,
    inject: (sessionId: SessionId) => ({
      hooks: { catalog: { getSnapshot: catalog.getSnapshot, subscribe: catalog.observe } },
      turnEvents: sessions.binding(sessionId)?.eventSource,
    }),
  }, BotBlockedTurnHeaders)), 'dsh-bot: blocked conversation turns');
  const getDirectoryAccess: BotWorkspaceInjected['getDirectoryAccess'] = async (bot, sessionId, expectedCwd) => {
    const service = ctx.get('remote.dshBot.capabilities');
    if (!service || !active) throw new Error(t('errors.unavailable'));
    const result = capabilityResult.parse(unwrap(await service.request({ action: 'directoryAccess', bot, sessionId, expectedCwd })));
    if (result.kind !== 'directoryAccess' || result.sessionId !== sessionId || result.cwd !== expectedCwd) throw new Error(t('errors.unavailable'));
    return result.access;
  };
  const setDirectory: BotWorkspaceInjected['setDirectory'] = async (bot, sessionId, expectedCwd, selected, signal, allowWorkspaceWrite = false) => {
    if (!active || signal.aborted) return;
    const navigation = ctx.layout.beginNavigation();
    const current = () => active && !signal.aborted && !navigation.aborted;
    // Only the current, reviewed folder can be granted. A picker result is never consent.
    if (allowWorkspaceWrite && (selected !== expectedCwd || await getDirectoryAccess(bot, sessionId, expectedCwd) !== 'needsGrant')) {
      throw new Error(t('chat.directoryGrantFailed'));
    }
    const path = selected ?? await ctx.uiWorkspace.pickDirectory();
    if (!path || !current()) return;
    const service = ctx.get('remote.dshBot.capabilities');
    if (!service) throw new Error(t('errors.unavailable'));
    // The wire contract accepts literal true or omission. Omission is false on the Host.
    const result = capabilityResult.parse(unwrap(await service.request({
      action: 'setWorkingDirectory', bot, sessionId, expectedCwd, path,
      ...(allowWorkspaceWrite ? { allowWorkspaceWrite: true } : {}),
    })));
    if (result.kind !== 'workingDirectory' || result.sessionId !== sessionId) throw new Error(t('errors.unavailable'));
    if (current()) await sessions.refreshProjections(sessionId as SessionId);
  };
  ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'dsh-bot-conversation-workspace', locale: namespace,
    inject: () => ({
      hooks: { catalog: { getSnapshot: catalog.getSnapshot, subscribe: catalog.observe }, workspaceCatalog: ctx.workspaces.list },
      getDirectoryAccess,
      setDirectory, canPickDirectory: typeof ctx.uiWorkspace.pickDirectory === 'function',
    }),
  }, BotConversationWorkspace)), 'dsh-bot: conversation working directory');
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'dsh-bot-empty-identity', order: -20, locale: namespace,
    inject: firstChatInjected,
  }, BotComposerIdentity)), 'dsh-bot: empty conversation identity');
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.session.header.utilities', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.utilities',
            id: 'dsh-bot',
            locale: namespace,
            inject: () => ({
              hooks: { catalog: { getSnapshot: catalog.getSnapshot, subscribe: catalog.observe }, activity },
              onMarkRead: activity.markRead,
              onOpenBot: (id: string) => openBot(id),
            }),
          },
          SessionBotBadge,
        ),
      ),
    'dsh-bot: session badge',
  );
  ctx.effect(
    () =>
      ctx.slots.inject('conversation.session.header.utilities', () =>
        ctx.slots.register(
          {
            name: 'conversation.session.header.utilities',
            id: 'dsh-bot-group',
            locale: namespace,
            inject: () => ({
              hooks: { groups: groups.catalog },
              onOpenGroup: (summary: GroupSummary, section?: 'settings') => {
                if (!active || openGroupDetails(summary, section)) return;
                groups.select(summary.group.id, summary.group.createdAt);
                ctx.layout.selectPanel('dsh-bot' as MainPanelId);
              },
            }),
          },
          GroupSessionBadge,
        ),
      ),
    'dsh-bot: group session navigation',
  );
  for (const [slot, component] of [
    ['sidebar.session.row.leading', GroupSessionLeading],
    ['sidebar.session.row.hover', GroupSessionHover],
  ] as const) {
    ctx.effect(
      () =>
        ctx.slots.inject(slot, () =>
          ctx.slots.register(
            {
              name: slot,
              id: 'dsh-bot-group',
              order: -1,
              locale: namespace,
              inject: () => ({ hooks: { groups: groups.catalog, catalog } }),
            },
            component,
          ),
        ),
      'dsh-bot: group row identity',
    );
  }
  const row = (): SessionBotRowInjected => ({
    hooks: { catalog, activity },
  });
  // All visible rows share these catalogs and at most one timer per catalog.
  // Active leases keep externally edited/deleted Bot identities up to date.
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.session.row.leading', () =>
        ctx.slots.register(
          {
            name: 'sidebar.session.row.leading',
            id: 'dsh-bot-avatar',
            order: 0,
            locale: namespace,
            inject: row,
          },
          SessionBotLeading,
        ),
      ),
    'dsh-bot: session row avatar',
  );
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.session.row.hover', () =>
        ctx.slots.register(
          {
            name: 'sidebar.session.row.hover',
            id: 'dsh-bot-identity',
            order: 0,
            locale: namespace,
            inject: row,
          },
          SessionBotHover,
        ),
      ),
    'dsh-bot: session row identity',
  );
  ctx.effect(
    () =>
      ctx.slots.inject('main', () =>
        ctx.slots.register(
          {
            name: 'main',
            key: 'dsh-bot',
            locale: namespace,
            inject: () => page,
          },
          BotsPage,
        ),
      ),
    'dsh-bot: main page',
  );
  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register(
          {
            name: 'sidebar.panellist',
            id: 'dsh-bot',
            order: 20,
            locale: namespace,
            label: () => t('bots.title'),
          },
          BotsIcon,
        ),
      ),
    'dsh-bot: sidebar entry',
  );
  // One stable function, so the footer's effect keeps a single lease instead of re-acquiring per render.
  const pollCatalog = () => catalog.subscribe(() => {});
  ctx.effect(() => ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: 'dsh-bot-sessions', order: 20, locale: namespace,
    inject: (): BotSessionsSidebarInjected => ({
      workStatus,
      hooks: {
        catalog: { getSnapshot: catalog.getSnapshot, subscribe: catalog.observe },
        activity,
        workspaceCatalog: ctx.workspaces.list,
      },
      sessionLimit: config.sidebarSessionLimit,
      onStart: page.onStart,
      onStartInWorkspace: page.onStartInWorkspace,
      getPreferredWorkspace: page.getPreferredWorkspace,
      onRefresh: refresh,
      onOpenSession: openSession,
      onManage: () => { if (active) ctx.layout.selectPanel('dsh-bot' as MainPanelId); },
      pollCatalog,
    }),
  }, BotSessionsSidebar)), 'dsh-bot: sidebar conversations');
  await registerSupergroup(ctx, groups, catalog, executionBridge, { actions: taskSupport, integrations, openSession: page.onOpenSession, focus: taskFocus });
}
