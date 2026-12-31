import { pageNavigation, type BotsSection, type PageIdentity } from './page-navigation.js';
import { matchesCreation } from './recent-conversations.js';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { absoluteDirectorySchema, homeRemovalReviewSchema, type BotCreateInput, type BotPatch } from '../../shared/schema.js';
import { botSessionRows, sortBotEntries } from '../activity-view.js';
import type { BotDetailRequest } from '../detail-state.js';
import { useSettingsNavigation } from '../components/SettingsNavigation.js';
import { RESTART_REQUIRED_CODE, requiresRestart, restartFault, type PageRestart } from '../restart-required.js';
import { canRecoverGroupRead } from '../group-read-recovery.js';
import { PreservedPersonaDraft } from '../main-chat-draft.js';

import type { Dialog, BotsPageProps } from './bots-page-types.js';
import type { GroupActions } from '../groups-state.js';
const emptyGroups: ReturnType<GroupActions['catalog']['getSnapshot']> = { groups: [], loaded: false, loading: false, pollIntervalMs: 0 };
const emptyRequest: ReturnType<GroupActions['selection']['getSnapshot']> = { loaded: true, loading: false, pollIntervalMs: 0 };
const noSubscribe = () => () => {};
const noGroups = () => emptyGroups;
const noRequest = () => emptyRequest;
function detail(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'message' in error) return String(error.message);
  return typeof error === 'string' ? error : '';
}

export function useBotsPage({
  groups,
  models,
  materialsWorkspace,
  pageNavigation: providedNavigation,
  useCatalog,
  useActivity,
  useSessionCatalog,
  useWorkspaceCatalog,
  useBotDetail,
  onDetailConsumed,
  onCountMemories,
  onCreate,
  onCreateForChat,
  onStartExact,
  onUpdate,
  onStart,
  onRefresh,
  getCatalogSnapshot,
  t,
}: BotsPageProps) {
  const snapshot = useCatalog((value) => value);
  const catalogRef = useRef(snapshot);
  catalogRef.current = snapshot;
  const activity = useActivity((value) => value);
  const sessions = useSessionCatalog((value) => value);
  const requestedDetail = useBotDetail((value) => value);
  const settings = useSettingsNavigation(t);
  const leaveSettings = settings.leave;
  const handledDetail = useRef<number>();
  const workspaces = useWorkspaceCatalog((value) => value);
  const pageElement = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && window.innerWidth < 760);
  const [pageState] = useState(() => providedNavigation ?? pageNavigation());
  const [tab, updateTab] = useState<BotsSection | 'management'>(() => {
    // Restore a chosen destination. Never navigate away when a late catalog refresh completes.
    if (!pageState.visited && !pageState.create && !requestedDetail && !pageState.getRequest?.() &&
        pageState.section === 'bots' && activity.sessions?.some(row => snapshot.entries.some(entry =>
          entry.status?.mainSessionId === row.sessionId && entry.bot.id === row.botId && entry.bot.createdAt === row.botCreatedAt)))
      return 'recent';
    return pageState.section;
  });
  useLayoutEffect(() => {
    pageState.visited = true;
    if (tab !== 'management') pageState.section = tab;
  }, [pageState, tab]);
  const scrollElement = useRef<HTMLDivElement>(null);
  const currentTab = useRef(tab);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const [selectedGroup, updateGroup] = useState<PageIdentity | undefined>(pageState.group);
  const setSelectedGroup = useCallback((value: PageIdentity | undefined) => {
    pageState.group = value; updateGroup(value);
  }, [pageState]);
  const setTab = useCallback((next: BotsSection | 'management') => {
    if (currentTab.current !== 'management' && scrollElement.current) pageState.scroll[currentTab.current] = scrollElement.current.scrollTop;
    currentTab.current = next;
    if (next !== 'management') pageState.section = next;
    updateTab(next);
  }, [pageState]);
  const section = tab === 'management' ? pageState.section : tab;
  const groupList = useSyncExternalStore(groups?.catalog.subscribe ?? noSubscribe, groups?.catalog.getSnapshot ?? noGroups);
  // The two Remotes register independently. After the Bot directory connects,
  // give a cold group list one read-only recovery, never replaying a command.
  const retriedInitialGroups = useRef(false);
  useLayoutEffect(() => {
    if (!groups || retriedInitialGroups.current || !snapshot.loaded || snapshot.error ||
        groupList.loaded || !groupList.error || groupList.groups.length || groups.catalog.isRefreshing?.() ||
        groups.catalog.getSnapshot() !== groupList || !canRecoverGroupRead(groupList.error)) return;
    const { code } = groupList.error;
    retriedInitialGroups.current = true;
    // Keep the gateway's consecutive withdrawal count for the restart hint.
    if (code !== RESTART_REQUIRED_CODE) groups.catalog.reset({ groups: [] });
    void groups.catalog.refresh();
  }, [groups, groupList, snapshot.loaded, snapshot.error]);
  const groupRequest = useSyncExternalStore(groups?.selection.subscribe ?? noSubscribe, groups?.selection.getSnapshot ?? noRequest);
  const [selectedId, setSelectedId] = useState<string>();
  const [selectedCreatedAt, setSelectedCreatedAt] = useState<number>();
  const [showDetail, setShowDetail] = useState(false);
  const [detailDestination, setDetailDestination] = useState<BotDetailRequest>();
  const onDetailTargetReached = useCallback((requestId: number) => setDetailDestination(current =>
    current?.requestId === requestId ? { ...current, target: undefined } : current), []);
  const [more, setMore] = useState(false);
  const listElement = useRef<HTMLDivElement>(null);
  const backElement = useRef<HTMLButtonElement>(null);
  const focusListOnReturn = useRef(false);
  const listId = useId();
  const locale = t('activity.locale');
  const entries = sortBotEntries(snapshot.entries, activity.bots, locale);
  const [dialog, setDialog] = useState<Dialog | undefined>(() => {
    if (pageState.create !== 'bot') return;
    delete pageState.create;
    return { kind: 'create' };
  });
  const [busy, setBusy] = useState(false);
  // A directory deep link should render its exact target on the first frame.
  // An open editor owns its selection until the user accepts the navigation.
  const incoming = !showDetail && !dialog && !busy && tab !== 'management' && requestedDetail;
  const selected = incoming
    ? entries.find(({ bot }) => bot.id === incoming.botId &&
      (incoming.botCreatedAt === undefined || bot.createdAt === incoming.botCreatedAt))
    : entries.find(({ bot }) => bot.id === selectedId &&
      (selectedCreatedAt === undefined || bot.createdAt === selectedCreatedAt)) ??
      (selectedId === undefined ? entries[0] : undefined);
  const rows = selected
    ? botSessionRows(
        selected.bot.id,
        snapshot.entries,
        sessions,
        activity.sessions,
        workspaces.archivedSessionIds,
        workspaces.items,
      )
    : [];
  const ready = !snapshot.error && !snapshot.loading && selected?.status?.preset.state === 'ok';
  const [memoryCount, setMemoryCount] = useState<{ count?: number; token?: string; failed?: boolean; code?: string }>({});
  const [countAttempt, setCountAttempt] = useState(0);
  const [deleteSession, setDeleteSession] = useState(false);
  const [deleteMemories, setDeleteMemories] = useState(false);
  const [deleteHome, setDeleteHome] = useState(false);
  const busyRef = useRef(false);
  const navigation = useRef<AbortController>();
  const [navigating, setNavigating] = useState(false);
  const cancelNavigation = useCallback(() => {
    navigation.current?.abort();
    navigation.current = undefined;
    setNavigating(false);
  }, []);
  const [toast, setToast] = useState<{ text: string; error: boolean; inline?: boolean; recoveryPath?: string }>();
  const [copyId, setCopyId] = useState('');
  const [copyInvalid, setCopyInvalid] = useState(false);
  const copyInput = useId();
  const lifetime = useRef<AbortController>();
  const detailOrigin = useRef<HTMLElement>();
  const detailScroll = useRef(0);
  const openedWithTarget = useRef(false);
  const returnFromDetail = () => { setShowDetail(false); };
  useLayoutEffect(() => {
    if (showDetail) {
      if (scrollElement.current) scrollElement.current.scrollTop = 0;
      if (!openedWithTarget.current) backElement.current?.focus({ preventScroll: true });
    }
    else if (detailOrigin.current) {
      if (scrollElement.current) scrollElement.current.scrollTop = detailScroll.current;
      detailOrigin.current.focus({ preventScroll: true }); detailOrigin.current = undefined;
    }
  }, [showDetail]);
  const showBot = (bot: { id: string; createdAt: number }, section?: 'settings') => {
    detailOrigin.current = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    detailScroll.current = scrollElement.current?.scrollTop ?? 0;
    // The local shortcut mounts a fresh detail. Remote requests start at 1.
    openedWithTarget.current = !!section;
    setDetailDestination(section ? { botId: bot.id, botCreatedAt: bot.createdAt, section, requestId: 0 } : undefined);
    setSelectedId(bot.id); setSelectedCreatedAt(bot.createdAt); setShowDetail(true);
  };
  useEffect(() => {
    if (!groups || !('selectedId' in groupRequest) || !groupRequest.selectedId || !groupRequest.requestId || !groupList.loaded || groupList.error) return;
    const found = groupList.groups.find(row => row.group.id === groupRequest.selectedId &&
      (groupRequest.createdAt === undefined || row.group.createdAt === groupRequest.createdAt));
    setSelectedGroup(found && !found.group.archived ? { id: found.group.id, createdAt: found.group.createdAt } : undefined);
    setTab('groups'); setShowDetail(false); setDialog(undefined);
    if (!found || found.group.archived) setToast({ text: t('navigation.targetMissing'), error: true });
    groups.consumeSelection(groupRequest.requestId);
  }, [groups, groupRequest, groupList, setSelectedGroup, setTab, t]);
  useEffect(() => {
    if (!selectedGroup || !groupList.loaded || groupList.error) return;
    const found = groupList.groups.find(row => row.group.id === selectedGroup.id && row.group.createdAt === selectedGroup.createdAt);
    if (!found) { setSelectedGroup(undefined); setToast({ text: t('navigation.targetMissing'), error: true }); }
  }, [selectedGroup, groupList, setSelectedGroup, t]);
  useEffect(() => {
    if (showDetail && !busy && !dialog && !requestedDetail && snapshot.loaded && !snapshot.loading && !snapshot.error && !selected) {
      setShowDetail(false); setToast({ text: t('errors.detailMissing'), error: true });
    }
  }, [showDetail, busy, dialog, requestedDetail, snapshot, selected, t]);
  useLayoutEffect(() => {
    if (tab !== 'management' && (!snapshot.loaded || (tab === 'groups' && !groupList.loaded))) return;
    if (scrollElement.current) scrollElement.current.scrollTop = tab === 'management' ? 0 : pageState.scroll[tab];
  }, [tab, pageState, snapshot.loaded, groupList.loaded]);
  const returnFromSettings = () => { setTab(pageState.section); settingsButton.current?.focus({ preventScroll: true }); };

  useEffect(() => {
    // Lock the first complete ordering, then retain that Bot across activity polls.
    if (!snapshot.loaded || (!activity.loaded && !activity.error) || requestedDetail) return;
    // A synchronous detail-request consumption can schedule another render
    // before its explicit selection commits. Preserve the latest queued target.
    if (!showDetail) setSelectedId(current => entries.some(({ bot }) => bot.id === current) ? current : entries[0]?.bot.id);
  }, [snapshot.loaded, activity.loaded, activity.error, entries, requestedDetail, showDetail]);
  useEffect(() => {
    if (!compact || dialog) return;
    if (showDetail) {
      // The selected work row or section manages focus for a deep link.
      if (!openedWithTarget.current) backElement.current?.focus();
    } else if (focusListOnReturn.current) {
      listElement.current?.focus();
      focusListOnReturn.current = false;
    }
  }, [compact, showDetail, dialog]);
  useEffect(() => {
    const page = pageElement.current;
    if (!page) return;
    const update = (width: number) => {
      if (width > 0) setCompact(width < 760);
    };
    update(page.clientWidth || window.innerWidth);
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(([entry]) => {
        if (entry) update(entry.contentRect.width);
      });
      observer.observe(page);
      return () => observer.disconnect();
    }
    const onResize = () => update(page.clientWidth || window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      navigation.current?.abort();
    };
  }, []);
  useEffect(() => {
    if (!requestedDetail || !snapshot.loaded || snapshot.loading || snapshot.error || handledDetail.current === requestedDetail.requestId) return;
    handledDetail.current = requestedDetail.requestId;
    const found = snapshot.entries.find(({ bot }) => bot.id === requestedDetail.botId &&
      (requestedDetail.botCreatedAt === undefined || bot.createdAt === requestedDetail.botCreatedAt));
    onDetailConsumed(requestedDetail.requestId);
    if (!found || (!models && (requestedDetail.section === 'capabilities' || requestedDetail.section === 'skills')) ||
      (!materialsWorkspace && requestedDetail.section === 'materials')) {
      setToast({ text: t('errors.detailMissing'), error: true });
      return;
    }
    leaveSettings(() => {
      const latest = catalogRef.current;
      if (handledDetail.current !== requestedDetail.requestId) return;
      if (latest.error || !latest.entries.some(({ bot }) => bot.id === found.bot.id && bot.createdAt === found.bot.createdAt)) {
        setToast({ text: t('errors.detailMissing'), error: true });
        return;
      }
      openedWithTarget.current = !!(requestedDetail.target || requestedDetail.section);
      setTab('bots');
      setSelectedId(found.bot.id);
      setSelectedCreatedAt(found.bot.createdAt);
      setDetailDestination(requestedDetail);
      setShowDetail(true);
      cancelNavigation();
      setDialog(undefined);
      setToast(undefined);
    });
  }, [requestedDetail, snapshot, onDetailConsumed, t, cancelNavigation, setTab, leaveSettings, models, materialsWorkspace]);
  const deleteId = dialog?.kind === 'delete' ? dialog.bot.id : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry explicitly refreshes the same Bot.
  useEffect(() => {
    let current = true;
    setMemoryCount({});
    if (deleteId)
      void onCountMemories(deleteId).then(
        (count) => {
          if (current) setMemoryCount(typeof count === 'number' ? { count } : count);
        },
        (error: unknown) => {
          // Keep the failure's code: a confirmed withdrawal is explained once by the restart hint instead of a retry.
          const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined;
          if (current) setMemoryCount({ failed: true, ...(code ? { code } : {}) });
        },
      );
    return () => {
      current = false;
    };
  }, [deleteId, onCountMemories, countAttempt]);
  const alive = () => lifetime.current?.signal.aborted === false;

  async function navigate(
    action: (signal: AbortSignal) => Promise<void>,
    errorKey: 'errors.start' | 'activity.openError',
  ) {
    if (busyRef.current || navigation.current) return;
    const controller = new AbortController();
    navigation.current = controller;
    setNavigating(true);
    setToast(undefined);
    try {
      await action(controller.signal);
    } catch (error: unknown) {
      if (alive() && !controller.signal.aborted)
        setToast({
          text: error instanceof PreservedPersonaDraft ? error.message
            : errorKey === 'activity.openError' ? t(errorKey) : `${t(errorKey)} ${detail(error)}`.trim(),
          error: true,
          inline: errorKey === 'errors.start',
        });
    } finally {
      if (navigation.current === controller) {
        navigation.current = undefined;
        if (alive()) setNavigating(false);
      }
    }
  }

  async function perform(
    action: () => Promise<void>,
    errorKey: 'errors.save' | 'errors.delete' | 'errors.duplicate',
    successKey?: 'bots.saveSuccess' | 'delete.success' | 'delete.keptSuccess' | 'duplicate.success',
  ) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setToast(undefined);
    try {
      await action();
      if (alive()) {
        if (errorKey === 'errors.delete') setShowDetail(false);
        if (successKey) {
          const note = errorKey === 'errors.delete' && deleteSession ? ` ${t('delete.sessionRelease')}` : '';
          setToast({ text: t(successKey) + note, error: false });
        }
        setDialog(undefined);
      }
    } catch (error: unknown) {
      if (alive()) {
        const deleteCode = errorKey === 'errors.delete' && typeof error === 'object' && error !== null && 'code' in error
          ? error.code : undefined;
        const details = deleteCode && error && typeof error === 'object' && 'details' in error ? error.details : undefined;
        if (deleteCode === 'bot/session-cleanup-failed') {
          setShowDetail(false);
          setDialog(undefined);
          setToast({ text: t('delete.sessionCleanupFailed'), error: true });
        } else if (dialog?.kind === 'delete' && deleteCode === 'bot/session-removal-blocked') {
          setDialog(current => current === dialog ? { ...dialog, sessionBlocked: true } : current);
        } else if (deleteCode === 'bot/home-cleanup-failed') {
          const recovery = absoluteDirectorySchema.safeParse(details && typeof details === 'object' && 'recoveryPath' in details ? details.recoveryPath : undefined);
          setDialog(undefined);
          const both = details && typeof details === 'object' && 'sessionCleanupFailed' in details && details.sessionCleanupFailed === true;
          const text = [t('delete.homeCleanupFailed'), ...(both ? [t('delete.sessionCleanupFailed')] : [])].join(' ');
          setToast({ text, error: true, recoveryPath: recovery.success ? recovery.data : undefined });
        } else if (dialog?.kind === 'delete' && (deleteCode === 'bot/home-removal-blocked' || deleteCode === 'bot/home-removal-review')) {
          const review = homeRemovalReviewSchema.safeParse(deleteCode === 'bot/home-removal-review' ? details : undefined);
          const homeReview = review.success ? review.data : 'blocked';
          setDialog(current => current === dialog ? { ...dialog, sessionBlocked: false, homeReview } : current);
        } else {
          if (dialog?.kind === 'delete' && deleteCode === 'bot/conflict' && deleteMemories) {
            // Never carry an earlier consent forward to a refreshed removal scope.
            setDeleteMemories(false);
            setMemoryCount({});
            setCountAttempt(attempt => attempt + 1);
          }
          if (dialog?.kind === 'delete' && (dialog.homeReview || dialog.sessionBlocked))
            setDialog(current => current === dialog ? { kind: 'delete', bot: dialog.bot } : current);
          setToast({ text: `${t(errorKey)} ${detail(error)}`.trim(), error: true });
        }
      }
      throw error;
    } finally {
      busyRef.current = false;
      if (alive()) setBusy(false);
    }
  }
  const [createdId, setCreatedId] = useState<string>();
  const [creationUnknown, setCreationUnknown] = useState(false);
  const acceptedCreation = useRef<{ id: string; createdAt?: number }>();
  const creationOperation = useRef<{ id: string; input: BotCreateInput; language: 'zh' | 'en'; chat: boolean }>();
  async function save(input: BotCreateInput | BotPatch, chat = true) {
    if (dialog?.kind !== 'create') return perform(
      () => dialog?.kind === 'edit' ? onUpdate(dialog.bot.id, input as BotPatch) : Promise.resolve(),
      'errors.save', 'bots.saveSuccess',
    );
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setToast(undefined);
    const create = input as BotCreateInput;
    const id = create.id;
    try {
      if (!acceptedCreation.current) {
        let created: { id: string; createdAt?: number } = { id };
        try {
          if (onCreateForChat) {
            // A lost response must replay the exact submitted payload, even if the UI language changed.
            creationOperation.current ??= { id: crypto.randomUUID(), input: create,
              language: locale.startsWith('zh') ? 'zh' : 'en', chat };
            const operation = creationOperation.current;
            const result = await onCreateForChat(operation.input, operation.id, operation.language, operation.chat && !!onStartExact);
            if (result) {
              if (result.id !== operation.input.id) throw new Error(t('errors.detailMissing'));
              created = result;
            }
          } else await onCreate(create);
        }
        catch (error) {
          // An onboarding create response is recovered only by the Host's
          // stable operation, never by treating a matching name as ownership.
          if (onCreateForChat) {
            const rejected = typeof error === 'object' && error !== null && 'code' in error &&
              (error.code === 'bot/conflict' || error.code === 'bot/invalid' || error.code === 'bot/invalid-input');
            if (rejected) creationOperation.current = undefined;
            if (alive()) setCreationUnknown(!rejected);
            throw error;
          }
          // Reconcile an unknown response before offering another create attempt.
          await onRefresh();
          const latestSnapshot = getCatalogSnapshot?.() ?? catalogRef.current;
          const match = latestSnapshot.entries.find(entry => entry.bot.id === id && matchesCreation(create, entry.bot));
          if (!match) throw error;
          created = { id, createdAt: match.bot.createdAt };
        }
        acceptedCreation.current = created;
        if (!alive()) {
          if (creationOperation.current?.chat && onStartExact) void onRefresh();
          return;
        }
        setCreationUnknown(false);
        setCreatedId(created.id);
      }
      const owner = acceptedCreation.current;
      if (!(creationOperation.current?.chat ?? chat)) {
        setToast({ text: t('chat.createdOnly', { name: creationOperation.current?.input.name ?? create.name }), error: false });
      } else if (owner.createdAt !== undefined && onStartExact) {
        try { await onStartExact({ id: owner.id, createdAt: owner.createdAt }, lifetime.current?.signal); }
        catch (error) {
          // The Bot already exists even if native navigation failed. Keep its exact
          // generation for retry and make it available to the rest of the client.
          void onRefresh();
          throw error;
        }
      } else await onStart(owner.id, lifetime.current?.signal);
      if (alive()) setDialog(undefined);
    } finally { busyRef.current = false; if (alive()) setBusy(false); }
  }
  function open(next: Dialog) {
    // Editing supersedes pending navigation, not the Host operation itself.
    cancelNavigation();
    acceptedCreation.current = undefined; creationOperation.current = undefined; setCreatedId(undefined); setCreationUnknown(false);
    setDialog(next);
    setToast(undefined);
    if (next.kind === 'delete') {
      setDeleteSession(false);
      setDeleteMemories(false);
      setDeleteHome(false);
    }
    if (next.kind === 'duplicate') {
      setCopyId(`${next.bot.id.slice(0, 27)}-copy`);
      setCopyInvalid(false);
    }
  }
  const unavailable =
    snapshot.error?.code === 'bot/unavailable' || snapshot.error?.code === 'gateway/service-unavailable';
  // The page reads Bots, activity and groups; any of them lasting in the withdrawn state shows the hint,
  // while writes pause only for the service whose own reads confirm the withdrawal.
  const restartError = restartFault([snapshot.error, activity.error, groupList.error]);
  const restartRequired = restartError !== undefined;
  const botsWithdrawn = requiresRestart(snapshot.error);
  const groupsWithdrawn = requiresRestart(groupList.error);
  const pageRestart = useMemo<PageRestart>(
    () => ({ notice: restartRequired, bots: botsWithdrawn, groups: groupsWithdrawn }),
    [restartRequired, botsWithdrawn, groupsWithdrawn],
  );
  return {
    snapshot,
    activity,
    sessions,
    requestedDetail,
    settings,
    detailDestination,
    onDetailTargetReached,
    workspaces,
    pageElement,
    pageState,
    scrollElement,
    settingsButton,
    rememberScroll: (top: number) => { if (currentTab.current !== 'management' && !showDetail) pageState.scroll[currentTab.current] = top; },
    section,
    selectedGroup,
    setSelectedGroup,
    showBot,
    returnFromDetail,
    returnFromSettings,
    compact,
    tab,
    setTab,
    selectedId,
    setSelectedId,
    showDetail,
    directoryVisible: tab !== 'management' && !showDetail && !requestedDetail,
    setShowDetail,
    more,
    setMore,
    listElement,
    backElement,
    focusListOnReturn,
    listId,
    locale,
    entries,
    selected,
    rows,
    ready,
    memoryCount,
    setCountAttempt,
    deleteSession,
    setDeleteSession,
    deleteMemories,
    setDeleteMemories,
    deleteHome,
    setDeleteHome,
    dialog,
    setDialog,
    busy,
    navigating,
    toast,
    setToast,
    copyId,
    setCopyId,
    copyInvalid,
    setCopyInvalid,
    copyInput,
    navigate,
    cancelNavigation,
    perform,
    save,
    createdId,
    creationUnknown,
    open,
    unavailable,
    restartError,
    restartRequired,
    pageRestart,
  };
}
export type BotsPageModel = ReturnType<typeof useBotsPage>;
