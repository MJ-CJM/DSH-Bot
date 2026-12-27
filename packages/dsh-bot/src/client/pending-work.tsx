import { useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PropsLocale, StandardPropsOf } from '@deepseek-ai/dsh-client-ui-slots';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { sameBot, type BotKey } from '../shared/identity.js';
import type { PendingWorkSource } from './work-source.js';
import { sections, sources, withNative, workKey, type NativeMap, type PendingWorkRow, type WorkSection } from './work-items.js';
import { executorNames } from '../shared/external-dispatch.js';
import type { GroupActions } from './groups-state.js';
import { DirectoryPending } from './pages/DirectoryPending.js';
import { PageRestartContext } from './restart-required.js';
import { useStyleSheet } from './use-style-sheet.js';
import styles from './styles/work-review.module.css';
import css from './styles/work-review.module.css?inline';

export { createPendingWorkSource, type PendingWorkSource } from './work-source.js';
export type { PendingWorkRow } from './work-items.js';
export type NativeStatusHook = StandardPropsOf<'main'>['useSessionStatus'];
type Locale = PropsLocale<'dsh-bot'>;
type Props = Locale & {
  source: PendingWorkSource; useSessionStatus?: NativeStatusHook; groups?: GroupActions;
  mode?: 'global' | 'overview' | 'tasks' | 'badge'; removing?: BotKey; onShowAll?(): void;
};
const none = () => undefined;
const idle = () => none;
const label = (row: PendingWorkRow, t: Locale['t']) => row.receipt
  ? `${executorNames[row.receipt.executor]} · ${t(row.receipt.chat ? 'workReview.chat' : 'workReview.dispatch')}`
  : row.source === 'native' ? t('pendingWork.openNative') : row.title;
function statusText(row: PendingWorkRow, t: Locale['t']) {
  const receipt = row.receipt;
  if (receipt) return t(receipt.resolvedAt !== undefined ? 'timeline.reconciled' : `dispatch.${receipt.state}`);
  if (row.kind === 'unknown') return t('workReview.unknown');
  if (row.suggestion) return t('botPanel.taskSuggestion');
  if (row.workState) return t(`proactive.state.${row.workState}`);
  if (row.condition === 'failed') return t('workReview.failed');
  return t(`workReview.${row.kind === 'closed' ? 'recent' : row.kind}`);
}
function globalLabel(row: PendingWorkRow, t: Locale['t']) {
  if (row.source === 'native') return `${row.name} · ${label(row,t)}`;
  const kind = row.kind === 'unknown' || row.kind === 'input' || row.kind === 'review'
    ? t(`pendingWork.${row.kind}`) : statusText(row,t);
  return [row.name, kind, label(row,t)].join(' · ');
}

export function PendingWork(props: Props) {
  return props.useSessionStatus
    ? <WithNative {...props} hook={props.useSessionStatus} />
    : <WithStore {...props} />;
}
function WithNative({ hook, ...props }: Props & { hook: NativeStatusHook }) {
  const statuses = hook(state => state);
  return <WorkList {...props} statuses={statuses} />;
}
function WithStore(props: Props) {
  const store = props.source.statuses;
  const statuses = useSyncExternalStore(store?.subscribe ?? idle, store?.getSnapshot ?? none, none);
  return <WorkList {...props} statuses={statuses} />;
}
function WorkList({ source, t, groups, removing, mode = 'global', onShowAll, statuses }: Props & { statuses?: NativeMap }) {
  useStyleSheet('work-review', css);
  const snapshot = useSyncExternalStore(source.catalog.subscribe, source.catalog.getSnapshot, source.catalog.getSnapshot);
  const groupState = useSyncExternalStore(groups?.catalog.subscribe ?? idle, groups?.catalog.getSnapshot ?? none, none);
  const quiet = useContext(PageRestartContext).notice;
  const global = mode === 'global', tasks = mode === 'tasks';
  const [filter,setFilter] = useState('all'), [category,setCategory] = useState('all');
  const [selected,setSelected] = useState<string>();
  const [expanded,setExpanded] = useState<Partial<Record<WorkSection,boolean>>>({});
  const [fold,setFold] = useState<Partial<Record<WorkSection,boolean>>>({});
  const [failed,setFailed] = useState(false), [busy,setBusy] = useState(false);
  const controller = useRef<AbortController>();
  const list = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null);
  const prior = useRef<{ key: string; top?: number }>();
  const groupsLoading = groupState && !groupState.loaded && !groupState.error && groupState.loading;
  const groupsMissing = groupState && !groupsLoading && (groupState.error || !groupState.loaded ||
    groupState.groups.some(row => !row.group.archived && row.exportPendingCount === undefined));
  const queuedGroups = groupState?.groups.filter(row => !row.group.archived && (row.exportPendingCount ?? 0) > 0) ?? [];
  const groupCount = queuedGroups.length;
  const reports = queuedGroups.reduce((sum, row) => sum + (row.exportPendingCount ?? 0), 0);
  // The Host can retire this generation before the post-delete directory read
  // completes. A rejected deletion ends the wait and exposes its errors again.
  const problems = snapshot.unavailable.filter(item => !removing || !item.owner || !sameBot(removing, item.owner));
  const waiting = snapshot.loading || snapshot.waitingForSource || groupsLoading || problems.length !== snapshot.unavailable.length;
  const nativeMissing = snapshot.native.length > 0 && !statuses;
  const partial = !!snapshot.error || !!groupsMissing || problems.length > 0 || nativeMissing;
  const rows = snapshot.error ? [] : withNative(snapshot.rows, snapshot.native, statuses);
  const pending = rows.filter(r => r.section === 'pending').length + snapshot.extraPending;
  const filtered = rows.filter(r => global ? r.section === 'pending' :
    (filter === 'all' || r.section === filter) && (category === 'all' || r.source === category));
  const current = filtered.findIndex(r => workKey(r) === selected);
  const row = filtered[current];

  useEffect(() => () => controller.current?.abort(), []);
  useLayoutEffect(() => {
    if (selected) heading.current?.focus({ preventScroll: false });
    else if (prior.current) {
      const { key,top } = prior.current;
      const target = [...list.current?.querySelectorAll<HTMLElement>('[data-work-key]') ?? []].find(n => n.dataset.workKey === key);
      const scroller = list.current?.closest<HTMLElement>('[data-bot-panel],[data-bots-page]');
      if (scroller && top !== undefined) scroller.scrollTop = top;
      (target ?? list.current)?.focus({ preventScroll: true });
      prior.current = undefined;
    }
  }, [selected]);
  function select(next?: PendingWorkRow) {
    controller.current?.abort();
    setBusy(false); setFailed(false);
    if (next && !selected) prior.current = { key: workKey(next), top: list.current?.closest<HTMLElement>('[data-bot-panel],[data-bots-page]')?.scrollTop };
    setSelected(next && workKey(next));
  }
  async function open(target: PendingWorkRow) {
    if (busy) return;
    const command = new AbortController();
    controller.current?.abort(); controller.current = command;
    setBusy(true); setFailed(false);
    try { await source.open(target, target.source === 'native', command.signal); }
    catch { if (!command.signal.aborted) { setFailed(true); void source.catalog.refresh(); } }
    finally { if (!command.signal.aborted) setBusy(false); }
  }

  function renderSection(section: WorkSection) {
    const items = filtered.filter(r => r.section === section);
    if (!items.length) return null;
    const approvals = items.filter(r => r.kind === 'approval' || r.kind === 'native').length;
    const limit = tasks ? items.length : Math.max(5, approvals);
    const canFold = items.length > limit + 1;
    const focusedKey = prior.current?.key ?? (typeof document !== 'undefined' && list.current?.contains(document.activeElement)
      ? (document.activeElement as HTMLElement)?.dataset.workKey : undefined);
    const visible = !canFold || expanded[section] ? items :
      items.filter((item, i) => i < limit || workKey(item) === focusedKey);
    const closed = fold[section] ?? (!tasks && section === 'recent');
    return <div key={section} className={styles.section} data-work-section={section}>
      {!global && <button className={styles.sectionTitle} type="button" aria-expanded={!closed}
        onClick={() => setFold({ ...fold, [section]: !closed })}>
        <span aria-hidden="true">{closed ? '›' : '⌄'}</span>{t(`workReview.${section}`)}
        <span>{items.length}{(section === 'pending' ? snapshot.extraPending > 0 : snapshot.more) ? '+' : ''}</span>
      </button>}
      {!closed && visible.map(item => {
        const key = workKey(item), quick = (global && !item.receipt) || !!item.suggestion;
        const time = item.at && new Date(item.at);
        return <div key={key} data-pending-kind={item.kind} data-pending-id={item.id} data-pending-bot={item.owner.botId}>
          <button type="button" className={styles.row} data-bot-work-row={item.id} data-work-key={key}
            data-work-source={item.source} data-work-state={item.receipt?.state ?? item.workState ?? item.kind}
            aria-label={global ? globalLabel(item,t) : undefined}
            onClick={() => quick ? void open(item) : select(item)}>
            <span className={styles.dot} aria-hidden="true" />
            <span className={styles.copy}>
              <span className={styles.title} title={label(item,t)}>{global && `${item.name} · `}{label(item,t)}</span>
              <span className={styles.reason}>{statusText(item,t)}</span>
            </span>
            {!!time && <time title={time.toLocaleString()} dateTime={time.toISOString()}>
              {time.toDateString() === new Date().toDateString() ? time.toLocaleTimeString(undefined, {hour:'2-digit',minute:'2-digit'}) : time.toLocaleDateString(undefined,{ month:'short',day:'numeric' })}
            </time>}
            <span className={styles.arrow} aria-hidden="true">›</span>
          </button>
        </div>;
      })}
      {!closed && canFold && <Button variant="ghost" size="sm" onClick={() => setExpanded({ ...expanded, [section]: !expanded[section] })}>
        {t(expanded[section] ? 'workReview.less' : 'workReview.more')}
      </Button>}
    </div>;
  }

  const refresh = () => { setFailed(false); void source.catalog.refresh(); if (groupsMissing) void groups?.catalog.refresh(); };
  if (mode === 'badge') {
    if (partial && !quiet) return <span className={styles.incomplete} title={t('workReview.partial')}>!</span>;
    if (!snapshot.loaded || waiting || quiet || (!pending && !groupCount)) return null;
    return <span className={styles.badge} title={t('workReview.summaryCounts', { count: pending, groups: groupCount, reports })}>
      {pending > 0 ? pending : '•'}{pending > 0 && groupCount > 0 && ' +'}
    </span>;
  }
  if (selected) return <fieldset aria-label={t('timeline.details')} className={styles.root} data-bot-work-detail={row?.id ?? ''} onKeyDown={event => {
    if (event.key === 'Escape') { event.stopPropagation(); event.preventDefault(); select(); }
  }}>
    <div className={styles.nav}>
      <Button variant="ghost" size="sm" onClick={() => select()}>‹ {t('workReview.back')}</Button>
      <span className={styles.spacer} />
      <button type="button" aria-label={t('workReview.previous')} disabled={current <= 0} onClick={() => select(filtered[current-1])}>↑</button>
      <button type="button" aria-label={t('workReview.next')} disabled={current < 0 || current+1 >= filtered.length} onClick={() => select(filtered[current+1])}>↓</button>
    </div>
    <h3 ref={heading} tabIndex={-1} className={styles.heading}>{row ? label(row,t) : t(snapshot.loading ? 'workReview.quiet' : 'workReview.changed')}</h3>
    {row && <>
      <p className={styles.reason}>{row.name} · {statusText(row,t)}</p>
      <dl className={styles.facts}>
        <dt>{t('receipt.source')}</dt><dd>{t(`workReview.${row.source}`)}</dd>
        {!!row.at && <><dt>{t('workReview.date')}</dt><dd>{new Date(row.at).toLocaleString()}</dd></>}
      </dl>
      {row.reason && <p>{row.reason}</p>}
      {!!row.related?.length && <div className={styles.note}>
        <strong>{t('workReview.blocked')}</strong>
        {row.related.map(other => <p key={other.source + other.id}>{statusText(other,t)}{other.reason && ` · ${other.reason}`}</p>)}
      </div>}
      {row.receipt && <div className={styles.note}>
        {row.receipt.historical && <strong>{t('workReview.old')}</strong>}
        <p>{t(row.receipt.state === 'unknown' ? 'receipt.unknown' :
          ['failed','stopped'].includes(row.receipt.state) ? 'receipt.interrupted' : 'workReview.readOnly')}</p>
        {row.receipt.state === 'completed' && <p>{t('receipt.noEvidence')}</p>}
        {(row.receipt.chat || row.receipt.historical) && !row.receipt.timelineCommandId && !row.receipt.messageId
          ? <p>{t('workReview.noAnchor')}</p> : <p>{t('workReview.unmounted')}</p>}
      </div>}
      <Button size="sm" variant="outline" data-bot-work-locate="" disabled={busy || quiet}
        onClick={() => void open(row)}>{t(!row.receipt ? 'workReview.origin' :
          row.receipt.timelineCommandId || row.receipt.messageId ? 'workReview.locate' :
            row.receipt.chat || row.receipt.historical ? 'workReview.fallback' : 'workReview.form')}</Button>
    </>}
    {(failed || !row && !snapshot.loading) && <p role="alert">{failed && t('workReview.changed')} <Button size="sm" variant="ghost" onClick={refresh}>{t('actions.retry')}</Button></p>}
  </fieldset>;

  return <div className={styles.root} data-bot-work-list={mode} ref={list} tabIndex={-1}
    data-pending-follow-up={global ? '' : undefined} data-pending-native-interaction={global && filtered.some(r => r.source === 'native') ? '' : undefined}>
    <div className={styles.nav}>
      <strong>{t(global ? 'workReview.all' : tasks ? 'workReview.allBot' : 'workReview.summary')}</strong>
      {!waiting && !partial && snapshot.loaded && <span className={styles.count} data-work-pending-count={pending}>{global && groupCount
        ? t('workReview.summaryCounts', { count: pending, groups: groupCount, reports })
        : t('workReview.attention', { count: pending })}</span>}
      <span className={styles.spacer}/>
      <button type="button" aria-label={t('workReview.refresh')} title={t('workReview.refresh')} onClick={refresh}>↻</button>
    </div>
    {tasks && <div className={styles.filters}>
      <select aria-label={t('workReview.any')} value={filter} onChange={e => setFilter(e.target.value)}>
        <option value="all">{t('workReview.any')}</option>
        {sections.map(id => <option key={id} value={id}>{t(`workReview.${id}`)}</option>)}
      </select>
      <select aria-label={t('workReview.source')} value={category} onChange={e => setCategory(e.target.value)}>
        <option value="all">{t('workReview.source')}</option>
        {sources.map(id => <option key={id} value={id}>{t(`workReview.${id}`)}</option>)}
      </select>
    </div>}
    {!quiet && (partial || failed) && <div role="status" className={styles.note}>
      {t(failed ? 'workReview.changed' : 'workReview.partial')}
      {problems.map(item => <div key={JSON.stringify([item.source,item.owner])}>{item.name && t('pendingWork.botUnavailable',{ name: item.name })} {t(`workReview.${item.source}`)}</div>)}
      {nativeMissing && <div>{t('workReview.native')}</div>}
      {groupsMissing && <div>{t('workReview.queue')}</div>}
      <Button size="sm" variant="ghost" onClick={refresh}>{t('actions.retry')}</Button>
    </div>}
    {waiting && <p className={styles.reason} role="status">{t('workReview.quiet')}</p>}
    {sections.map(renderSection)}
    {groups && <DirectoryPending groups={groups} t={t} />}
    {!filtered.length && !groupCount && !waiting && !partial && snapshot.loaded &&
      <p className={styles.reason}>{t(filter !== 'all' || category !== 'all' ? 'workReview.filtered' : tasks ? 'workReview.emptyTasks' : 'workReview.empty')}</p>}
    {snapshot.more && (tasks || global || snapshot.extraPending > 0) && <Button variant="ghost" size="sm"
      onClick={() => void source.more()}>{t('workReview.moreHistory')}</Button>}
    {onShowAll && <Button variant="ghost" size="sm" onClick={onShowAll}>{t('workReview.focus')} ›</Button>}
  </div>;
}
