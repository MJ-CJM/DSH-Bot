import { useGroupDirectory } from '../use-group-directory.js';
import type { GroupActions } from '../groups-state.js';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { Button, IconChevronDownOutlineRegular, IconDatabaseOutlineRegular, IconGaugeOutlineRegular, Menu, Modal, StateDot, type MenuEntry, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives';
import { groupKey, type GroupDelivery, type GroupTurn, type GroupView } from '../../shared/groups.js';
import type { BotRecord } from '../../shared/schema.js';
import type { ExecutionBridge } from '../group-execution.js';
import { type GroupActivityFocus, guestQuestionStatus } from '../group-management.js';
import { deliveryEngine, formatUsagePercent, statisticsByEngine, codexStatistics, aggregateStatistics, cachePercent, contextPercent, defaultStatisticsTurn, groupStatisticsWorkers, loadingStatistics, readStatisticsOnce, statisticsDeliveries, tokenTotal, type ChildStatistics } from '../group-statistics.js';
import { formatDateTime, formatNumber } from '../format.js';
import { turnExportStatus, turnReviewsById } from './GroupExportReview.js';
import { deliveryPresentation } from '../group-turn-status.js';
import styles from '../styles/groups.module.css';

type Localized = PropsLocale<'dsh-bot'>;
const emptyPreference = { subscribe: () => () => {}, getSnapshot: () => undefined };
export function useStatisticsMode(bridge: ExecutionBridge) {
  const form = useMemo(() => {
    const scope = bridge.ctx.get('configForms')?.get('ui-chat');
    return scope ? { subscribe: (listener: () => void) => scope.subscribe(listener), getSnapshot: () => scope.getSnapshot() } : emptyPreference;
  }, [bridge]);
  const snapshot = useSyncExternalStore(form.subscribe, form.getSnapshot);
  const value = snapshot?.value as { performanceUsage?: string } | undefined;
  return value?.performanceUsage === 'detailed' ? 'detailed' : 'compact';
}
type Worker = { delivery: GroupDelivery; conflict: boolean };
const queued = (delivery: GroupDelivery) => delivery.state === 'pending' || delivery.state === 'starting';
const activeTurn = (turn: GroupTurn) => ['accepted', 'running', 'paused'].includes(turn.state);
// A failed dispatch can finish without ever allocating a native child session.
function workerStatus({ delivery, conflict }: Worker, item = loadingStatistics) {
  if (conflict) return 'conflict';
  if (queued(delivery)) return 'waiting';
  if (!delivery.codex && !delivery.childSessionId) return 'unavailable';
  return item.state === 'ready' ? undefined : item.state;
}
/** No reads for reserved IDs. Reset the visible snapshot synchronously on scope changes. */
function useStatistics(bridge: ExecutionBridge, parentId: string, workers: Worker[]) {
  const signature = JSON.stringify(workers.map(({ delivery, conflict }) =>
    !delivery.codex && delivery.childSessionId && !conflict && !queued(delivery) ? delivery.childSessionId : null));
  const sources = useMemo(() => (JSON.parse(signature) as Array<string | null>).map(childId =>
    childId ? bridge.statistics?.source(parentId, childId) : undefined), [bridge, parentId, signature]);
  const [state, setState] = useState<{ sources: typeof sources; values: ChildStatistics[] }>();
  useEffect(() => {
    let live = true;
    const refresh = () => { if (live) setState({ sources, values: sources.map(source => source?.getSnapshot() ?? loadingStatistics) }); };
    const off = sources.map(source => source?.subscribe(refresh)); refresh();
    return () => { live = false; for (const dispose of off) dispose?.(); };
  }, [sources]);
  return workers.map(({ delivery, conflict }, i) => delivery.codex && !conflict && !queued(delivery)
    ? codexStatistics(delivery) : state?.sources === sources ? state.values[i] ?? loadingStatistics : loadingStatistics);
}
/** Settled sessions read concurrently while the whole-group scope loads. */
const READ_AT_ONCE = 4;
type GroupRow = ReturnType<typeof groupStatisticsWorkers>[number];
/**
 * Whole-group totals, read only while that scope is chosen. Sessions that can still change
 * stay subscribed; settled ones are read a few at a time, released at once, and remembered
 * for this view, so the group never holds every member session open.
 */
function useGroupTotals(bridge: ExecutionBridge, parentId: string, rows: GroupRow[], enabled: boolean) {
  const live = rows.filter(row => row.live);
  const liveValues = useStatistics(bridge, parentId, enabled ? live.map(row => ({ delivery: row.delivery, conflict: false })) : []);
  const settled = useRef(new Map<string, ChildStatistics>());
  const [, setRevision] = useState(0);
  const signature = JSON.stringify(enabled ? rows.filter(row => !row.live && !row.delivery.codex).map(row => row.childId) : []);
  useEffect(() => {
    const cache = settled.current, statistics = bridge.statistics;
    // A failed read is retried each time the scope is entered or the settled set changes.
    for (const [id, value] of cache) if (value.state !== 'ready') cache.delete(id);
    const queue = (JSON.parse(signature) as string[]).filter(id => !cache.has(id));
    if (!queue.length || !statistics) return;
    const controller = new AbortController();
    const work = async () => {
      for (let id = queue.shift(); id !== undefined && !controller.signal.aborted; id = queue.shift()) {
        const value = await readStatisticsOnce(statistics.source(parentId, id), controller.signal);
        if (controller.signal.aborted) return;
        cache.set(id, value); setRevision(n => n + 1);
      }
    };
    for (let i = 0; i < Math.min(READ_AT_ONCE, queue.length); i++) void work();
    return () => controller.abort();
  }, [bridge, parentId, signature]);
  if (!enabled) return [];
  return rows.map(row => row.delivery.codex ? codexStatistics(row.delivery) : row.live ? liveValues[live.indexOf(row)] ?? loadingStatistics : settled.current.get(row.childId) ?? loadingStatistics);
}
const number = (value: number, locale: string) => formatNumber(value, locale, { maximumFractionDigits: 1 });
/**
 * The native composer's compact token count (517 / 12.2K / 1.2M), spelled by the
 * shared common `number.*` vocabulary so group and native statistics read alike.
 */
export function compactTokens(value: number, t: Localized['t']) {
  const scaled = (n: number) => n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10);
  if (value < 1e3) return String(value);
  return value < 1e6 ? t('number.thousand', { value: scaled(value / 1e3) }) : t('number.million', { value: scaled(value / 1e6) });
}
/** Native state-dot semantics: ongoing work, user attention, failure, done, or nothing in progress. */
export const TURN_DOT: Record<GroupTurn['state'], StateDotState> = {
  accepted: 'ongoing', running: 'ongoing', idle: 'idle', paused: 'warning', completed: 'done', partial: 'error', cancelled: 'idle', recovery_needed: 'warning',
};
function questionDot(turn: GroupTurn, review: ReturnType<typeof turnExportStatus>): StateDotState {
  if (!review) return TURN_DOT[turn.state];
  return review === 'groups.export.expiredClosed' || review === 'groups.export.closed' || review === 'groups.export.rejected' ? 'idle' : 'warning';
}
/** First non-empty line with runs of whitespace folded, so a pasted log does not fill a menu row. */
export const questionLine = (text: string) => text.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).find(Boolean) ?? '';
const clock = (at: number, locale: string) => {
  const date = new Date(at), today = date.toDateString() === new Date().toDateString();
  return formatDateTime(date, locale, today ? { hour: '2-digit', minute: '2-digit' } : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const LATEST = '__latest', GROUP = '__group';
type UsageView = Pick<ChildStatistics, 'modelSelection' | 'pressure'> & { usage?: ChildStatistics['usage'] | undefined; activity?: { turns: number; steps: number } | undefined };
/** `aggregate` sums several sessions: no single model or context estimate applies. */
function UsageDetails({ value, aggregate = false, t }: { value: UsageView; aggregate?: boolean } & Localized) {
  const locale = t('activity.locale');
  const context = aggregate ? undefined : contextPercent(value);
  return <dl className={styles.statisticsDetails}>
    {!aggregate && value.modelSelection?.lastUsed && <><dt>{t('statistics.model')}</dt><dd>{value.modelSelection.lastUsed.provider} / {value.modelSelection.lastUsed.model}</dd></>}
    {value.activity && <><dt>{t('statistics.activity')}</dt><dd>{t('statistics.counts', value.activity)}</dd></>}
    {value.usage && tokenTotal(value.usage) > 0 ? <>
      <dt>{t('statistics.usage')}</dt><dd>{number(tokenTotal(value.usage), locale)} tok</dd>
      {value.usage.cacheUnreported ? <>
        <dt>{t('statistics.gross')}</dt><dd>{number(tokenTotal(value.usage) - value.usage.outputTokens, locale)}</dd>
      </> : <>
      <dt>{t('statistics.input')}</dt><dd>{number(value.usage.uncachedInputTokens, locale)}</dd>
      <dt>{t('statistics.read')}</dt><dd>{number(value.usage.cacheReadTokens, locale)}</dd>
      <dt>{t('statistics.write')}</dt><dd>{number(value.usage.cacheWriteTokens, locale)}</dd>
      </>}
      <dt>{t('statistics.output')}</dt><dd>{number(value.usage.outputTokens, locale)}</dd>
      {value.usage.reasoningTokens !== undefined && <><dt>{t('statistics.reasoning')}</dt><dd>{number(value.usage.reasoningTokens, locale)}</dd></>}
    </> : <><dt>{t('statistics.usage')}</dt><dd>{t('statistics.noUsage')}</dd></>}
    {!aggregate && <><dt>{t('statistics.context')}</dt><dd>{context === undefined ? t('statistics.noEstimate') : t('statistics.contextEstimate', { percent: formatUsagePercent(context, locale) })}</dd></>}
  </dl>;
}
export function GroupMemberStatistics({ bridge, parentId, workers, view, t }: { bridge: ExecutionBridge; parentId: string; workers: Worker[]; view: GroupView } & Localized) {
  const locale = t('activity.locale');
  const values = useStatistics(bridge, parentId, workers);
  const sum = aggregateStatistics(values), single = workers.length === 1;
  const value = values[0] ?? loadingStatistics;
  const mode = useStatisticsMode(bridge);
  const [open, setOpen] = useState(false);
  const cache = sum.usage && tokenTotal(sum.usage) > 0 ? cachePercent(sum.usage) : undefined;
  const context = single ? contextPercent(value) : undefined;
  const statuses = workers.map((worker, i) => workerStatus(worker, values[i]));
  const partial = statuses.some(Boolean);
  const missing = single ? statuses[0] : undefined;
  return <div className={styles.memberStatistics} data-group-member-statistics={workers[0]?.delivery.childSessionId ?? workers[0]?.delivery.id}>
    {!missing && single && workers[0] && <span>{deliveryEngine(workers[0].delivery)}</span>}
    {missing ? <span>{t(`statistics.${missing}`)}</span> : <>
      {!single && <span>{t('statistics.executions', { count: workers.length })}</span>}
      {mode === 'detailed' && sum.activity && <span>{t('statistics.counts', sum.activity)}</span>}
      {single && value.activity && value.activity.decodeMs > 0 && <span title={t('statistics.speed')}>{number(value.activity.decodeTokens / (value.activity.decodeMs / 1000), locale)} tok/s</span>}
      {sum.usage && tokenTotal(sum.usage) > 0 ? <>
        {mode === 'detailed' && <span>{compactTokens(tokenTotal(sum.usage), t)} tok</span>}
        {cache !== undefined && <span>{t('statistics.cache', { percent: formatUsagePercent(cache, locale) })}</span>}
      </> : <span>{t('statistics.noUsage')}</span>}
      {single && <span title={t('statistics.lastEstimate')}>{context === undefined ? t('statistics.noEstimate') : t('statistics.contextEstimate', { percent: formatUsagePercent(context, locale) })}</span>}
      {partial && <span>{t('statistics.incomplete')}</span>}
      <button type="button" className={styles.statPill} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{t('statistics.details')}</button>
      {open && <Modal open title={t('statistics.details')} closeLabel={t('actions.close')} description={t('statistics.scope')}
        className={styles.statisticsDialog} contentClassName={styles.statisticsContent} onClose={() => setOpen(false)}
        footer={<Button size="sm" onClick={() => setOpen(false)}>{t('actions.close')}</Button>}>
        {workers.map((worker, i) => <section className={styles.statisticsSection} key={worker.delivery.childSessionId ?? worker.delivery.id}>
          <h3>{deliveryEngine(worker.delivery)}{!single && <> · {t('statistics.execution', { count: i + 1 })} · {t(deliveryPresentation(view, worker.delivery).label)}</>}</h3>
          {statuses[i] ? <p>{t(`statistics.${statuses[i]}`)}</p> : <UsageDetails value={values[i] ?? loadingStatistics} t={t} />}
        </section>)}
      </Modal>}
    </>}
  </div>;
}
export function GroupStatisticsBar({ view: recentView, actions, bridge, sent, focusRequest, active = true, bots = [], t }: {
  actions?: GroupActions;
  view: GroupView; bridge: ExecutionBridge; bots?: BotRecord[]; sent?: { turnId: string; followup: boolean; sequence: number };
  focusRequest?: GroupActivityFocus;
  active?: boolean;
} & Localized) {
  const [selected, setSelected] = useState<string | undefined>(focusRequest?.turnId ?? sent?.turnId);
  const [pinned, setPinned] = useState(!!focusRequest || !!sent?.followup), [whole, setWhole] = useState(false), [menu, setMenu] = useState(false), [open, setOpen] = useState(false);
  const directory = useGroupDirectory(recentView, actions, active && (menu || whole || pinned));
  const { view } = directory;
  const turns = view.turns.filter(row => row.routing?.reason !== 'unmentioned');
  const [receipt, setReceipt] = useState({ sent, pending: !!sent });
  // Acknowledgement precedes the shared view refresh. Release the previous
  // question immediately and consume each receipt once, even across rerenders.
  const newReceipt = sent?.sequence !== receipt.sent?.sequence || sent?.turnId !== receipt.sent?.turnId;
  if (newReceipt) {
    setReceipt({ sent, pending: !!sent });
    if (sent) { setSelected(sent.turnId); setPinned(sent.followup); setWhole(false); setMenu(false); setOpen(false); }
  }
  const [appliedFocus, setAppliedFocus] = useState(focusRequest);
  // Apply explicit navigation before committing subscriptions or showing readings for another turn.
  // Snapshot refreshes and manually chosen scopes do not reapply an already consumed request.
  if (focusRequest?.turnId !== appliedFocus?.turnId || focusRequest?.sequence !== appliedFocus?.sequence) {
    setAppliedFocus(focusRequest);
    if (focusRequest) { setSelected(focusRequest.turnId); setPinned(true); setWhole(false); setMenu(false); setOpen(false); }
  }
  const initialTurn = selected === undefined ? defaultStatisticsTurn(turns) : undefined;
  useEffect(() => { if (initialTurn) setSelected(initialTurn.id); }, [initialTurn]);
  useEffect(() => { if (!active) { setMenu(false); setOpen(false); } }, [active]);
  const turn = turns.find(row => row.id === selected) ?? initialTurn;
  const missingReceipt = !whole && !turn && !!sent && selected === sent.turnId;
  // GroupsPanel already observes this draft and catalog. Its send flag covers
  // just the accepted operation and its refresh. Never start a parallel read
  // or substitute old usage while the new question is absent.
  const draft = missingReceipt && receipt.pending ? actions?.draft(view.group.rootSessionId) : undefined;
  const refreshing = draft?.sending && !draft.error && !directory.failed && !actions?.messageView(groupKey(view.group)).getSnapshot().error;
  const awaitingTurn = active && !turn && !whole && (refreshing || (!missingReceipt && pinned && directory.loading));
  if (receipt.pending && !newReceipt && !refreshing) setReceipt({ sent, pending: false });
  // Guest execution sessions are private. The group has delivery receipts, but no usage stream.
  const receiptOnly = Boolean(turn?.guestQuestion && !whole);
  if (open && (receiptOnly || (!turn && !whole && !awaitingTurn))) setOpen(false);
  const workers = turn && !whole && !receiptOnly ? statisticsDeliveries(view, turn.id) : [];
  const exportState = turn && !whole ? turnExportStatus(view.group, turn, view.deliveries.filter(delivery => delivery.turnId === turn.id)) : undefined;
  const questionValues = useStatistics(bridge, view.group.rootSessionId, active ? workers : []);
  const groupRows = whole && !directory.loading && !directory.failed ? groupStatisticsWorkers(view) : [];
  const groupValues = useGroupTotals(bridge, view.group.rootSessionId, groupRows, whole && active);
  const values = whole ? groupValues : questionValues;
  const mode = useStatisticsMode(bridge), sum = aggregateStatistics(values);
  const cache = sum.usage && tokenTotal(sum.usage) > 0 ? cachePercent(sum.usage) : undefined;
  const members = [...new Set(workers.map(row => row.delivery.memberId))];
  const readable = members.filter(id => workers.every((row, i) => row.delivery.memberId !== id || (!row.conflict && values[i]?.state === 'ready'))).length;
  const expected = new Set([...(turn?.orderedMemberIds ?? []), ...members]).size;
  const sessionsReady = groupValues.filter(value => value.state === 'ready').length;
  const partial = (whole ? sessionsReady < groupRows.length : readable < expected) || values.some(value => (!value.activity && !value.codex) || !value.usage);
  const coverage = whole ? t('statistics.sessionsReadable', { count: sessionsReady, total: groupRows.length }) : t('statistics.partial', { count: readable, total: expected });
  // Names what the numbers cover, on hover of the activity and usage readings.
  const scope = whole ? t('statistics.groupScopeHint', { questions: turns.length, count: sessionsReady, total: groupRows.length })
    : t('statistics.questionScope', { count: readable, total: expected });
  const statuses = workers.map((worker, i) => workerStatus(worker, values[i]));
  const waiting = whole ? !groupRows.length && turns.some(activeTurn)
    : turn && activeTurn(turn) && (!workers.length || statuses.includes('waiting'));
  const loading = whole ? values.some(value => value.state === 'loading') : statuses.includes('loading');
  const emptyState = loading ? 'loading' : sum.readable ? 'noUsage' : waiting ? 'waiting' : 'unavailable';
  const other = whole ? 0 : turns.filter(row => row.id !== turn?.id && ['accepted', 'running', 'paused'].includes(row.state)).length;
  const locale = t('activity.locale');
  const text = (row: GroupTurn) => {
    const message = view.messages.find(message => message.id === row.inputMessageId);
    return message?.text.trim() ? message.text : `${t(message?.attachments?.length ? 'groups.attachments' : 'statistics.historical')} · ${formatDateTime(row.createdAt, locale)}`;
  };
  const title = (row: GroupTurn) => questionLine(text(row));
  const label = (d: GroupDelivery) => bots.find(bot => bot.id === d.bot.botId && bot.createdAt === d.bot.botCreatedAt)?.name ??
    view.messages.find(message => message.speaker?.bot.botId === d.bot.botId && message.speaker.bot.botCreatedAt === d.bot.botCreatedAt)?.speaker?.name ?? d.bot.botId;
  if (!turns.length && !missingReceipt && !awaitingTurn) return null;
  const recent = [...turns].sort((a, b) => b.createdAt - a.createdAt);
  // Rows are built only while the list shows; each carries the native state dot plus time, status and members.
  const questions = (): MenuEntry[] => {
    const names = new Map<string, string[]>();
    const reviews = turnReviewsById(view.group, recent, view.deliveries);
    for (const delivery of view.deliveries) {
      const name = label(delivery), list = names.get(delivery.turnId) ?? [];
      if (!list.includes(name)) names.set(delivery.turnId, [...list, name]);
    }
    return [{ id: LATEST, label: t('statistics.followLatest') },
      { id: GROUP, label: <span className={styles.questionOption} data-statistics-scope="group">
        <span className={styles.questionTitle}>{t('statistics.wholeGroup')}</span>
        <span className={styles.questionMeta}>{t('statistics.wholeGroupHint', { count: turns.length })}</span>
      </span> },
      { type: 'separator', id: 'questions' },
      ...recent.map(row => {
        const review = reviews.get(row.id);
        return { id: row.id, icon: <StateDot state={questionDot(row, review)} />,
          label: <span className={styles.questionOption} data-statistics-question={row.id}>
            <span className={styles.questionTitle} title={title(row)}>{title(row)}</span>
            <span className={styles.questionMeta}>{[clock(row.createdAt, locale), guestQuestionStatus(view, row, t) ?? t(review ?? `statistics.status.${row.state}`), (names.get(row.id) ?? []).join(', ')].filter(Boolean).join(' · ')}</span>
          </span> };
      })];
  };
  const current = whole ? t('statistics.wholeGroup') : turn ? title(turn) : '';
  const shown = !current ? t('statistics.select') : pinned || whole ? current : t('statistics.latestQuestion', { title: current });
  const compactSummary = mode === 'compact' && !whole && !pinned && !receiptOnly && !!turn;
  const tokenCount = mode === 'detailed' && sum.usage && tokenTotal(sum.usage) > 0 ? tokenTotal(sum.usage) : undefined;
  // Per-question lines for the whole-group details; a session shared by questions sits under its first one.
  const breakdown = (row: GroupTurn) => {
    const own = groupRows.flatMap((worker, i) => worker.delivery.turnId === row.id ? [groupValues[i] ?? loadingStatistics] : []);
    const total = aggregateStatistics(own), usage = total.usage && tokenTotal(total.usage) > 0 ? total.usage : undefined;
    if (!own.length) return t(activeTurn(row) ? 'statistics.waiting' : 'statistics.unavailable');
    if (own.some(value => value.state === 'loading')) return t('statistics.loading');
    if (!usage) return t(total.readable ? 'statistics.noUsage' : 'statistics.unavailable');
    const hit = cachePercent(usage);
    return [`${compactTokens(tokenTotal(usage), t)} tok`, hit === undefined ? '' : t('statistics.cache', { percent: formatUsagePercent(hit, locale) })].filter(Boolean).join(' · ');
  };
  return <div className={styles.statisticsBar} data-group-statistics-bar data-statistics-turn={whole ? undefined : turn?.id} data-statistics-scope={whole ? 'group' : 'question'}>
    {/* Portaled so the panel's bordered-button default never reaches the native rows; it opens upward from the page foot. */}
    <Menu open={menu} onClose={() => setMenu(false)} portal autoFocus side="top" className={styles.questionAnchor} listClassName={styles.questionMenu}
      selectedId={whole ? GROUP : pinned ? turn?.id : LATEST}
      anchor={<button type="button" className={`${styles.statPill} ${styles.questionTrigger}`} title={current || undefined}
        disabled={!turns.length} aria-label={`${t('statistics.select')}: ${shown}`} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
        <span className={styles.statLabel}>{compactSummary ? t('statistics.latestShort') : shown}</span><IconChevronDownOutlineRegular size={12} />
      </button>}
      items={menu ? directory.loading || directory.failed ? [{ id: 'read-history', label: t(directory.failed ? 'groups.tasks.retry' : 'groups.loading') }] : questions() : []}
      onSelect={id => {
        if (id === 'read-history') { if (directory.failed) directory.retry(); return; }
        setMenu(false); setWhole(id === GROUP);
        if (id !== GROUP) { setPinned(id !== LATEST); setSelected(id === LATEST ? recent[0]?.id : id); }
      }} />
    {whole && (directory.loading || directory.failed)
      ? <button type="button" disabled={directory.loading} onClick={directory.retry}>{t(directory.failed ? 'groups.tasks.retry' : 'groups.loading')}</button>
      : turn || whole || awaitingTurn ? <>
      {whole ? <span className={styles.statisticsStatus} data-statistics-status="group"><span className={styles.statLabel}>{t('statistics.questionCount', { count: turns.length })}</span></span>
        : turn && <span className={styles.statisticsStatus} data-statistics-status={turn.state}><StateDot state={questionDot(turn, exportState)} /><span className={styles.statLabel}>{guestQuestionStatus(view, turn, t) ?? t(exportState ?? `statistics.status.${turn.state}`)}</span></span>}
      {mode === 'detailed' && sum.activity && <span className={`${styles.statItem} ${styles.statisticsWide}`} title={scope}><IconGaugeOutlineRegular /><span className={styles.statLabel}>{t('statistics.counts', sum.activity)}</span></span>}
      {!compactSummary && (tokenCount !== undefined || cache !== undefined) && <span className={`${styles.statItem} ${tokenCount === undefined ? styles.statisticsWide : ''}`} data-group-usage="" title={scope}>
        <IconDatabaseOutlineRegular />
        {tokenCount !== undefined && <span data-group-token-total={tokenCount}>{compactTokens(tokenCount, t)} tok</span>}
        {tokenCount !== undefined && cache !== undefined && <span className={`${styles.statSep} ${styles.statisticsWide}`} aria-hidden="true">·</span>}
        {cache !== undefined && <span className={styles.statisticsWide}>{t('statistics.cache', { percent: formatUsagePercent(cache, locale) })}</span>}
      </span>}
      {awaitingTurn ? <span className={styles.statItem} role="status">{t('statistics.loading')}</span>
        : !receiptOnly && tokenCount === undefined && !sum.reported && <span className={styles.statItem}>{t(`statistics.${emptyState}`)}</span>}
      {!receiptOnly && partial && <span className={`${styles.statItem} ${styles.statisticsWide}`}>{t('statistics.incomplete')} · {coverage}</span>}
      {other > 0 && <button type="button" className={`${styles.statPill} ${styles.statisticsWide}`} onClick={() => setMenu(true)}>{t('statistics.other', { count: other })}</button>}
      {!receiptOnly && <button type="button" className={styles.statPill} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{t('statistics.details')}</button>}
      {!receiptOnly && open && <Modal open title={t('statistics.details')} closeLabel={t('actions.close')} description={t(whole ? 'statistics.groupScope' : 'statistics.scope')}
        className={styles.statisticsDialog} contentClassName={styles.statisticsContent} onClose={() => setOpen(false)}
        footer={<Button size="sm" onClick={() => setOpen(false)}>{t('actions.close')}</Button>}>
        {awaitingTurn ? <p role="status">{t('statistics.loading')}</p> : <section className={styles.statisticsSection} data-statistics-engines="">
          <h3>{t('statistics.byEngine')}</h3>
          {cache !== undefined && <p className={styles.statisticsCoverage}>{t('statistics.cache', { percent: formatUsagePercent(cache, locale) })}</p>}
          <dl className={`${styles.statisticsDetails} ${styles.statisticsBreakdown}`}>
            {statisticsByEngine(whole ? groupRows : workers, values).map(e => <div key={e.name}>
              <dt>{e.name} · {t('statistics.reported', { count: e.reported, total: e.count })}</dt>
              <dd>{e.reported && e.usage ? `${number(tokenTotal(e.usage), locale)} tok` : t('statistics.noUsage')}</dd>
            </div>)}
          </dl>
        </section>}
        {whole ? <>
          <p className={styles.statisticsQuestion}>{t('statistics.wholeGroup')} · {t('statistics.questionCount', { count: turns.length })}</p><p className={styles.statisticsCoverage}>{coverage}</p>
          <section className={styles.statisticsSection}><UsageDetails value={{ usage: sum.usage, activity: sum.activity }} aggregate t={t} /></section>
          <section className={styles.statisticsSection} data-statistics-breakdown=""><h3>{t('statistics.byQuestion')}</h3>
            <dl className={`${styles.statisticsDetails} ${styles.statisticsBreakdown}`}>{recent.map(row => <div key={row.id} data-statistics-breakdown-row={row.id}><dt>{title(row)}</dt><dd>{breakdown(row)}</dd></div>)}</dl>
          </section>
        </> : turn && <>
          <p className={styles.statisticsQuestion}>{text(turn)}</p><p className={styles.statisticsCoverage}>{coverage}</p>
          {workers.map((worker, i) => <section className={styles.statisticsSection} key={worker.delivery.childSessionId ?? worker.delivery.id}><h3>{label(worker.delivery)} · {deliveryEngine(worker.delivery)} · {t(deliveryPresentation(view, worker.delivery).label)}</h3>
            {statuses[i] ? <p>{t(`statistics.${statuses[i]}`)}</p> : <UsageDetails value={values[i] ?? loadingStatistics} t={t} />}
          </section>)}
        </>}
      </Modal>}
    </> : <span>{t('statistics.unavailable')}</span>}
  </div>;
}
