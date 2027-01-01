import { useEffect, useId, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  IconChevronDownOutlineRegular,
  IconDataOutlineRegular,
  IconFolderOpenOutlineRegular,
  Input,
  SegmentedControl,
  StateDot,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { hasOperationCode } from '../../shared/operation-errors.js';
import {
  agyVariant, engineName, executorNames, maxReturnedExchanges, baseChoice, handoffPrefix, dispatchIntro, remainingTaskChars,
  type Executor, type ContextChoice, type DispatchPage, type RuntimeSource,
} from '../../shared/external-dispatch.js';
import type { BotRecord } from '../../shared/schema.js';
import { engineDirectory, engineSelection } from '../engine-defaults.js';
import type { DispatchActions } from './ExternalDispatch.js';
import { canQuote, codexSetupError } from '../main-chat-draft.js';
import { selectedAcp, AcpSwitch,type AcpChoice} from './AcpSwitch.js';
import { HistorySelection } from './HistorySelection.js';
import { AntigravityHelp } from './AntigravityHelp.js';
import { Modal } from './Modal.js';
import { TimedStatus } from './ChatReceipt.js';
import { mainChatState, useMainChatState, type MainChatState } from '../main-chat-state.js';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/main-chat.module.css?inline';
import styles from '../styles/main-chat.module.css';

type Locale = PropsLocale<'dsh-bot'>;
type Props = Locale & { bot: BotRecord; sessionId: string; actions: DispatchActions };

export function MainChatEngine(props: Props) {
  const { bot, sessionId, actions, t } = props;
  const store = mainChatState(actions, bot, sessionId);
  const { page, failed } = useMainChatState(store);
  const [open, setOpen] = useState(false);
  const running = page?.rows.some(r => r.chatId && ['accepted', 'running', 'stopping'].includes(r.state));
  useStyleSheet('bot-main-chat', css);
  return <>
    <Button
      size="sm"
      variant="ghost"
      className={styles.engineTrigger}
      disabled={!!running || (!page && !failed)}
      aria-label={t('engine.settings')}
      aria-description={page ? (page.preference ? engineName(page.preference) : 'DSH') : undefined}
      aria-haspopup="dialog"
      title={t('engine.settings')}
      onClick={() => setOpen(true)}
    >
      <IconDataOutlineRegular size={14} />
      <span>{page ? (page.preference ? engineName(page.preference) : 'DSH') : '…'}</span>
      <IconChevronDownOutlineRegular size={12} />
    </Button>
    {page?.timelineIssue && <details className={styles.sourcesDetails}>
      <summary>{t('summaryIssue.title')}</summary>
      <p>{t(`summaryIssue.${page.timelineIssue}`)} {t('summaryIssue.help')}</p>
    </details>}
    {open && <EngineDialog {...props} store={store} page={page} failed={failed} onClose={() => setOpen(false)} />}
  </>;
}

export function EngineDialog({ bot, sessionId, actions, store, page, failed, initialTarget, onClose, t }: Props & {
  store: MainChatState; page?: DispatchPage; failed?: boolean; initialTarget?: 'dsh' | Executor; onClose(): void;
}) {
  useStyleSheet('bot-main-chat', css);
  const uid = useId();
  const codexAvailable = !!page?.chatAvailable;
  const [picked, pick] = useState<RuntimeSource>();
  const [edit, setEdit] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [useDefault, setUseDefault] = useState(false);
  const [selected, setTarget] = useState<'dsh' | Executor>(initialTarget ?? (page?.preference ? page.preference.engine ?? 'codex' : 'dsh'));
  const panelProps = (id:'codex'|'dsh') => page?.products?.length
    ? {role:'group', 'aria-label':selected==='dsh'?'DSH':executorNames[selected]}
    : {role:'tabpanel','aria-labelledby':`${uid}-engine-${id}`};
  const product=page?.products?.find(p=>p.engine===selected);
  const other=selected!=='dsh' && selected!=='codex';
  const [selection,selectOption]=useState<string>();
  const options=product?.options;
  const resolved = engineSelection(page, selected, picked, selection);
  const { option: selectedOption, source, runtime, saved, missing } = resolved;
  const reuseModel = selected === 'codex' && resolved.match && !useDefault;
  const selectedAuth = selectedOption?.auth ??
    (!selection && options?.some(o => o.auth === saved?.auth) ? saved?.auth : undefined);
  const sourceOptions = options?.filter(o => o.auth === selectedAuth) ?? [];
  const modelNames = new Set(sourceOptions.map(o => o.model));
  const variant = (model: string) => selected === 'antigravity' ? agyVariant(model, modelNames) : undefined;
  const baseModels = sourceOptions.filter(o => !variant(o.model));
  const selectedBase = selectedOption && (variant(selectedOption.model)?.model ?? selectedOption.model);
  const baseModel = baseModels.find(o => o.model === selectedBase);
  const efforts = baseModel ? sourceOptions.filter(o => variant(o.model)?.model === baseModel.model) : [];
  const changedSource = !!page?.preference && (missing || useDefault ||
    (other && !!selectedOption && page.preference.runtimeFingerprint !== selectedOption.option) ||
    (page.preference.engine ?? 'codex') !== selected || (!!page.runtimes && (page.preference.source ?? 'bundled') !== source));
  const codexDiagnostic = (current: Pick<DispatchPage, 'enabled' | 'chatAvailable' | 'runtimes' | 'codexDiagnostic' | 'connections'> | undefined) => {
    if (!current?.enabled || current.chatAvailable || current.runtimes?.length) return undefined;
    if (current.codexDiagnostic) return current.codexDiagnostic;
    if (current.runtimes) return undefined;
    return current.connections.find(c => c.executor === 'codex')?.diagnostic;
  };
  const diagnostic = codexDiagnostic(page);
  const unavailable = (current: Pick<DispatchPage, 'enabled' | 'engineIssue' | 'connections'> | undefined = page) =>
    current && !current.enabled ? 'engine.disabled' : current?.engineIssue === 'missing' ? 'engine.codexMissing' :
    current?.engineIssue === 'ambiguous' ? 'engine.codexAmbiguous' :
    current?.engineIssue === 'changed' ? 'engine.changed' :
    current?.engineIssue ? 'engine.codexUnsupported' : current?.connections.some(c => c.executor === 'codex' && c.status === 'absent')
      ? 'engine.codexMissing' : current?.connections.some(c => c.executor === 'codex' && c.status === 'unverified')
        ? 'engine.codexUnsupported' : 'engine.codexUnavailable';
  // A disabled selected segment leaves no tabbable item in the native roving tablist.
  const target = other || (selected==='codex' && page?.products?.length) ? 'codex' : codexAvailable ? selected : 'dsh';
  const ready = other ? product?.status === 'ready' : codexAvailable;
  const available = ready && !missing && (other || !page?.runtimes || !!runtime);
  const extra = other ? { engine: selected as Executor, ...(selectedOption ? { option: selectedOption.option } : {}) }
    : reuseModel ? { useSavedModel: true as const } : {};
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, []);
  const [chosenDirectory, setDirectory] = useState(() => engineDirectory(page, bot.defaultCwd));
  const directory = chosenDirectory ?? engineDirectory(page, bot.defaultCwd) ?? '';
  const sessionDirectory = page?.chatDirectory || bot.defaultCwd;
  const newConnection = !page?.preference || changedSource || !page.chat;
  const restored = resolved.match && newConnection;
  const resetSharing = changedSource || (!!page?.engineDefaults && newConnection);
  const [restart, setRestart] = useState(false);
  const [write, setWrite] = useState(!changedSource && page?.chat?.access === 'workspace-write');
  const defaultRole = !page?.preference?.roleDisabled && !!bot.persona.prefix;
  const defaultWork = !page?.preference?.instructionsDisabled && !!bot.workInstructions;
  const dynamic = page?.features?.dynamicMemory !== false ? true : undefined;
  const [role, setRole] = useState(!resetSharing && (page?.chat?.includeRole ?? defaultRole));
  const [choice, choose] = useState<ContextChoice>({ history: [], memories: [] });
  const [fresh, setFresh] = useState(false);
  const [bringBack, setBringBack] = useState<string[]>([]);
  const completed = (page?.rows ?? []).filter(r => r.chatId && r.chatId === page?.preference?.id &&
    r.userText && r.timelineCommandId && canQuote(r, bot, sessionId)).reverse();
  const selectedRows = completed.filter(r => bringBack.includes(r.id));
  const [work, setWork] = useState(!resetSharing && (page?.chat?.includeInstructions ?? defaultWork));
  const [revision] = useState(bot.updatedAt);
  const [previous] = useState(page?.preference?.id);
  const [pending, setPending] = useState<{ step: 'picker' | 'probe' | 'inspect' | 'switch'; since: number }>();
  const busy = !!pending;
  // Connection inspection produces a dialog-local preview only. Closing it never
  // commits the switch. A confirmed switch must settle before dismissal.
  const inspecting = pending?.step === 'inspect';
  const locked = busy && !inspecting;
  // A successful open may publish a new preference before its promise resolves.
  // Keep the checked details visible while the controls are locked.
  const bindingPending = busy && previous !== page?.preference?.id;
  // A background catalog refresh can replace a model option without a UI change event.
  const scope = JSON.stringify([selected, source, runtime?.version, selectedOption?.option,
    reuseModel && saved?.option, reuseModel && saved?.model, directory, write]);
  const [review, setReview] = useState<{ scope: string; value: NonNullable<DispatchPage['inspection']> }>();
  const inspection = bindingPending || review?.scope === scope ? review?.value : undefined;
  function setInspection(value?: DispatchPage['inspection']) {
    setReview(value ? { scope, value } : undefined);
  }
  useEffect(() => {
    if (bindingPending || !review || review.scope === scope) return;
    setReview(undefined);
    setWrite(false);
    setRole(false);
    setWork(false);
    choose({ history: [], memories: [] });
  }, [bindingPending, review, scope]);
  const [error, setError] = useState<'engine.closePending' | 'engine.quoteFailed' | 'engine.bindError' | 'engine.contextTooLong' |
    ReturnType<typeof unavailable> | ReturnType<typeof codexSetupError>>();
  const lock = useRef(false);
  const compact = restored && !useDefault && !edit && !error && available;
  const authLabel = (auth: 'cli' | 'api') => product?.engine === 'antigravity'
    ? auth === 'cli' ? product.login === 'signedIn' ? t('engine.antigravityLogin') : 'GEMINI_API_KEY' : 'DSH_BOT_ANTIGRAVITY_API_KEY'
    : t(`engine.product.${auth}`);
  const stale = revision !== bot.updatedAt || previous !== page?.preference?.id;
  const current = page?.chat;
  const unchanged = !restart && !changedSource && !!current && current.id === previous && current.directory === directory &&
    (current.access === 'workspace-write') === write && role === current.includeRole && work === current.includeInstructions;
  const context = inspection?.context;
  const intro = dispatchIntro(bot, true, role, work);
  const selectedSize = context?.memories.filter(m => choice.memories.includes(m.key)).reduce((n,m) => n + [...m.text].length, 0) ?? 0;
  const room = page?.maxTaskChars === undefined ? undefined : unchanged ? current?.remainingTaskChars :
    remainingTaskChars(page.maxTaskChars, context ? handoffPrefix(intro, context, baseChoice(choice)) : intro);
  const tooLong = !unchanged && room === 0;
  const summary = unchanged ? current : inspection;
  const simpleContext = compact && !tooLong && !showContext && !role && !work &&
    !choice.history.length && !choice.memories.length && !choice.skills?.length;
  const sourceLabel = selectedOption ? authLabel(selectedOption.auth) : t(source === 'local' ? 'engine.local' : 'engine.bundled');
  useEffect(() => {
    if (inspection && body.current) body.current.scrollTop = 0;
  }, [inspection]);
  function changeDirectory(value: string) {
    if (value === directory) return;
    // A new project always starts read-only and does not inherit the previous sharing choices.
    setRestart(false); setWrite(false); setRole(!page?.chat && !resetSharing && defaultRole); setWork(!page?.chat && !resetSharing && defaultWork);
    setDirectory(value); setInspection(undefined); setError(undefined);
  }

  function changeOption(option?:string){
    selectOption(option);setInspection(undefined);setWrite(false);setRestart(false);
    setRole(false);setWork(false);
    setError(undefined);choose({history:[],memories:[]});
  }
  function changeTarget(id: 'dsh' | Executor) {
    if (selected === id) return;
    setTarget(id); pick(undefined); setEdit(false); setShowContext(false); setUseDefault(false); changeOption();
    if (id !== 'dsh' && id !== 'codex' && id !== 'antigravity' && !engineSelection(page, id).match) void probe(id);
  }
  async function probe(engine:Executor|undefined=other?selected as Executor:undefined) {
    if (lock.current || stale) return;
    lock.current = true; setPending({ step: 'probe', since: Date.now() }); setError(undefined); setInspection(undefined);
    try {
      const result = await store.request({ op: 'refreshConnections', ...(engine?{probe:engine}:{}), ...(page?.runtimes?{target:'engine' as const}:{}) });
      if(engine){setInspection(undefined);return;}
      if (result.chatAvailable) setTarget('codex');
      // Discovery status is rendered from the current page. A verified binary can still fail login or handshake.
    } catch (reason) { setError(codexSetupError(reason) ?? 'engine.bindError'); }
    finally { lock.current = false; setPending(undefined); }
  }

  const firstProbe=useRef(false);
  useEffect(()=>{
    if(firstProbe.current)return;
    firstProbe.current=true;
    // Opening the Antigravity card is passive. Only an explicit check starts agy.
    if(other&&!resolved.match&&selected!=='antigravity'&&product?.login&&product.status!=='missing')void probe();
  });
  function attachSelection(after: DispatchPage) {
    const first = selectedRows[0];
    if (!first || after.preference || after.historical || after.sessionId !== sessionId ||
        selectedRows.length !== bringBack.length) return false;
    const engine = engineName(first);
    const verified = selectedRows.every(old => after.rows.some(row =>
      row.id === old.id && row.executor === old.executor && engineName(row) === engine &&
      row.chatId === previous && row.timelineCommandId === old.timelineCommandId &&
      row.userText === old.userText && row.memoryEpoch === old.memoryEpoch && row.output === old.output &&
      canQuote(row, bot, sessionId)
    ));
    if (!verified) return false;
    const pairs = selectedRows.map(row =>
      `${t('materials.you')} · ${row.userText}\n${bot.name} · ${row.output}`);
    return actions.insertQuote?.(bot, sessionId, pairs.join('\n\n'), {
      label: t(pairs.length === 1 ? 'engine.returnOne' : 'engine.returnMany', { engine, count: pairs.length }),
      heading: t('materials.quote', { engine }),
    });
  }

  async function apply() {
    if (lock.current || !page || stale || failed || (target === 'codex' && (!available || tooLong))) return;
    lock.current = true;
    setPending({ step: target === 'codex' && !inspection && !unchanged ? 'inspect' : 'switch', since: Date.now() });
    setError(undefined);
    try {
      if (target === 'dsh') {
        if (previous) {
          const after = await store.request({ op: 'closeChat', sessionId, chatId: previous, ...(bringBack.length ? { bringBack } : {}) });
          if (bringBack.length && !attachSelection(after)) {
            setError('engine.quoteFailed');
            return;
          }
        }
        onClose();
      } else if (unchanged) {
        onClose();
      } else if (!inspection) {
        const result = await store.request({ op: 'inspectChat', ...extra, ...(source ? {source}:{}), sessionId, directory, withContext: true, access: write ? 'workspace-write' : 'read-only' });
        if (!result.inspection || result.preference?.id !== previous) throw new Error('Binding changed');
        setFresh(resetSharing || !!saved);
        choose({ dynamic, history: resetSharing || saved || result.inspection.context?.historyRestricted ? [] : result.inspection.context?.history.map(h => h.key) ?? [], memories: [] });
        setInspection(result.inspection);
      } else {
        await store.request({
          op: 'openChat', ...extra, ...(source ? {source}:{}), sessionId, ...(context ? { choice } : {}), directory: inspection.directory, access: write ? 'workspace-write' : 'read-only',
          includeRole: role, includeInstructions: work, expectedBotRevision: revision, expectedAccount: inspection.account,
          expectedModel: inspection.model, inspectionId: inspection.inspectionId, replaceChatId: previous, ...(restart ? { restart: true } : {}),
        });
        onClose();
      }
    } catch (reason) {
      // A retained main can fail before the host returns a typed setup
      // error. Only use the status of this main, never a remote error string.
      const offline = target !== 'dsh' && !page.online && !page.historical && page.sessionId === sessionId;
      setError(hasOperationCode(reason, 'recovery-needed') ? 'engine.closePending' : codexSetupError(reason) ??
        (hasOperationCode(reason, 'message-too-large') ? 'engine.contextTooLong' :
          offline ? 'engine.mainNotAttached' : 'engine.bindError'));
      setInspection(undefined);
    }
    finally { lock.current = false; setPending(undefined); }
  }

  const [acpEntry,setAcpEntry]=useState<AcpChoice>();
  const reconnect = initialTarget === 'acp' ? selectedAcp(page) : undefined;
  if(reconnect)return <AcpSwitch entry={reconnect} bot={bot} sessionId={sessionId} store={store} page={page} t={t} onClose={onClose}/>;
  if(acpEntry)return <AcpSwitch entry={acpEntry} bot={bot} sessionId={sessionId} store={store} page={page} t={t} onClose={onClose}/>;
  return <Modal title={t('engine.settings')} description={t('groupCode.follow')} className={styles.engineDialog} onClose={onClose} busy={locked} t={t}>
    <div className={styles.dialogBody} ref={body}>
      {initialTarget && page?.products?.length ? <strong>{selected==='dsh'?'DSH':executorNames[selected]}</strong> : page?.products?.length ? <div className={styles.engineTabs}>
        {(['dsh','codex',...page.products.map(p=>p.engine)] as const).map(id=>
          <Button key={id} size="sm" aria-pressed={selected===id} variant={selected===id?'primary':'ghost'} disabled={busy}
            onClick={() => changeTarget(id)}>{id==='dsh'?'DSH':executorNames[id]}</Button>)}
      </div> : <SegmentedControl
        id={`${uid}-engine`}
        label={t('engine.settings')}
        value={target}
        disabled={busy}
        className={styles.engineSegment}
        options={[
          { value: 'dsh', label: 'DSH' },
          { value: 'codex', label: 'Codex', disabled: !codexAvailable, title: !codexAvailable ? t(unavailable(page)) : undefined },
        ]}
        onChange={changeTarget}
      />}
      {!initialTarget&&page?.acp?.some(c=>c.state==='ready')&&<div className={styles.engineTabs}>
        {page.acp.filter(c=>c.state==='ready').map(c=><Button key={c.id} disabled={busy}
          aria-pressed={page.preference?.connectionId===c.id} variant={page.preference?.connectionId===c.id?'primary':'ghost'}
          onClick={()=>setAcpEntry(c)}>{c.name}</Button>)}
      </div>}
      <div {...panelProps('codex')} id={`${uid}-engine-codex-panel`}
        hidden={target !== 'codex'} className={styles.enginePanel}>
        {target === 'codex' && <>
          {summary && (
            <section className={styles.connectionCard} data-engine-checked="">
              <div className={styles.connectionHeader}>
                <StateDot state="done" />
                <span>{t(unchanged ? 'engine.currentConnection' : 'engine.connectionVerified')}</span>
                {compact && <Button size="sm" variant="ghost" disabled={busy || stale} onClick={() => setEdit(true)}>
                  {t('engine.editDefaults')}
                </Button>}
              </div>
              {summary.accountChanged && <p className={styles.errorBanner} role="alert">{t('engine.accountChanged')}</p>}
              <dl className={styles.metaGrid}>
                <dt>{t('engine.account')}</dt><dd>{summary.account}</dd>
                <dt>{t('engine.model')}</dt><dd>{compact && <>{sourceLabel} · </>}{summary.model}</dd>
                <dt>{t('dispatch.directory')}</dt><dd><code>{summary.directory}</code></dd>
                <dt>{t('timeline.access')}</dt><dd>{t(write ? 'engine.canWrite' : other ? summary?.sources.length ? 'engine.snapshot':'engine.product.ready' : 'engine.readOnly')}</dd>
              </dl>
              {unchanged && <Button size="sm" variant="outline" disabled={busy || stale} onClick={() => {
                setRestart(true); setInspection(undefined); setError(undefined);
              }}>{t('engine.restart')}</Button>}
              {!!summary.sources.length && (
                <details className={styles.sourcesDetails} open={other||undefined}>
                  <summary>{t(other?'engine.snapshot':'mainChat.permissions')}</summary>
                  <div className={styles.sourcesList}>
                    {summary.sources.map(source => <div key={source}>{source}</div>)}
                  </div>
                </details>
              )}
            </section>
          )}
          {(!compact || !inspection) && <section className={styles.groupCard}>
            {compact && <div className={styles.savedEngine} data-engine-reused="">
              <div className={styles.connectionHeader}>
                <span>{t('engine.reused')}</span>
                <Button size="sm" variant="ghost" disabled={busy || stale} onClick={() => setEdit(true)}>
                  {t('engine.editDefaults')}
                </Button>
              </div>
              <strong>{sourceLabel} · {selectedOption?.model ?? saved?.model}</strong>
              <code title={directory}>{directory}</code>
            </div>}
            {!compact && (missing || resolved.changed) && <p role="status" className={styles.sectionNote}>
              {t(!missing ? 'engine.savedChanged' : selectedAuth ? 'engine.savedModelMissing' : 'engine.savedMissing')}
            </p>}
            {!compact && other && product && <>
              <div className={styles.directoryRow}>
                <strong>{executorNames[product.engine]} {product.version}</strong>
                <Button variant="outline" size="sm" disabled={busy||stale} onClick={()=>void probe()}>{t(product.engine === 'antigravity' ? 'engine.antigravityDetect' : 'engine.product.detect')}</Button>
              </div>
              <p role="status" className={styles.sectionNote}>
                {busy&&!inspection?t('engine.product.checking'):product.engine==='antigravity' && product.status==='identity' && !product.checkedAt && !product.probeIssue
                  ? t('engine.antigravityUnchecked')
                  : product.engine === 'antigravity' && product.checkedAt && product.login === 'unknown'
                  ? t('engine.antigravityUnconfirmed') : product.login&&product.status!=='unsupported'&&product.status!=='unverified'
                  ?t(product.engine === 'antigravity' && product.login === 'api' ? 'engine.antigravityKeys' : `engine.login.${product.login}`)
                  :t(`engine.product.${product.status}`)}
              </p>
              {product.probeIssue && <p role="alert">{t(`engine.probeIssue.${product.probeIssue}`)}</p>}
              {product.defaultModel&&<div className={styles.sectionNote}>{t('engine.product.default')} · {product.defaultModel}</div>}
              {!!options?.length&&<>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>{t('engine.product.auth')}</span>
                  <select className={styles.engineSelect} disabled={busy||stale} value={selectedAuth ?? ''}
                    onChange={e=>changeOption(options.find(o=>o.auth===e.target.value)?.option)}>
                    {!selectedAuth && <option value="" disabled>{t('engine.pickSource')}</option>}
                    {(['cli','api'] as const).filter(auth=>product.engine !== 'antigravity' || product.login !== 'signedIn' || auth === 'cli').map(auth=><option value={auth} key={auth}
                      disabled={!options.some(o=>o.auth===auth)}>{authLabel(auth)}</option>)}
                  </select>
                </label>
                {selectedAuth && <label className={styles.field}>
                  <span className={styles.fieldLabel}>{t('engine.model')}</span>
                  <select className={styles.engineSelect} disabled={busy||stale} value={baseModel?.option ?? selectedOption?.option ?? ''}
                    onChange={e=>changeOption(e.target.value)}>
                    {!selectedOption && <option value="" disabled>{t('engine.pickModel')}</option>}
                    {baseModels.map(o=><option key={o.option} value={o.option}>
                      {o.preferred?`${t('engine.product.default')} · `:''}{o.model}</option>)}
                  </select>
                </label>}
                {selectedOption && baseModel && efforts.length > 0 && <label className={styles.field}>
                  <span className={styles.fieldLabel}>{t('groups.reasoning')}</span>
                  <select className={styles.engineSelect} disabled={busy||stale} value={selectedOption.option}
                    onChange={e=>changeOption(e.target.value)}>
                    <option value={baseModel.option}>{t('groups.reasoningDefault')}</option>
                    {efforts.map(o=><option key={o.option} value={o.option}>{o.model.slice(baseModel.model.length + 1)}</option>)}
                  </select>
                </label>}
                <p className={styles.sectionNote}>{t(product.engine === 'antigravity' ? 'engine.antigravityPinned' : 'engine.product.pinned')}</p>
              </>}
              {!busy&&!available&&product.status==='identity'&&<div className={styles.sectionNote}>
                {product.engine==='antigravity'
                  ? <AntigravityHelp t={t} />
                  : t(product.engine==='opencode'?'engine.product.opencodeHelp':'engine.product.claudeHelp')}
              </div>}
            </>}
            {!other && !codexAvailable && <>
              {diagnostic ? <>
                <p className={styles.sectionNote}>{t('engine.versions', {
                  host: diagnostic.host ?? '—', extension: diagnostic.extension ?? '—', cli: diagnostic.cli ?? '—',
                })}</p>
                <p role="alert" className={styles.errorBanner}>{t(`engine.issue.${diagnostic.reason}`)}</p>
              </> : !error && <p className={styles.sectionNote}>{t(unavailable(page))}</p>}
              {page?.enabled && <Button size="sm" variant="outline" disabled={busy || stale} onClick={() => void probe()}>
                {t('engine.probe')}
              </Button>}
            </>}
            {ready && <>
            {!compact && !other && page?.runtimes && <details className={styles.sourcesDetails} open={!runtime || undefined}>
              <summary>{t('engine.source')} · {runtime ? `${t(`engine.${runtime.source}`)} · ${runtime.version}` : t('engine.changed')}</summary>
              {page.runtimes.map(r=><label key={r.source} className={styles.directoryRow}>
                <input type="radio" name={`${uid}-source`} checked={source===r.source} disabled={busy || stale}
                  onChange={()=>{
                    pick(r.source);setUseDefault(false);changeOption();
                  }}/>
                {t(`engine.${r.source}`)} · {r.version} · {r.location}
              </label>)}
              {source==='bundled' && <p className={styles.sectionNote}>{t('engine.bundledHint')}</p>}
              <Button size="sm" variant="outline" disabled={busy || stale} onClick={()=>void probe()}>{t('engine.probe')}</Button>
            </details>}
            {!compact && !other && resolved.match && saved?.model && <label className={styles.field}>
              <span className={styles.fieldLabel}>{t('engine.model')}</span>
              <select className={styles.engineSelect} disabled={busy || stale} value={useDefault ? 'default' : 'saved'}
                onChange={e => { setUseDefault(e.target.value === 'default'); changeOption(); }}>
                <option value="saved">{saved.model}</option>
                <option value="default">{t('engine.codexDefault')}</option>
              </select>
            </label>}
            {!other && page?.preference && page.runtimes && !page.preference.source && <p className={styles.sectionNote}>{t('engine.legacy')}</p>}
            {!compact && <>
            <h3 className={styles.sectionTitle}>{t('engine.projectSection')}</h3>
            <div className={styles.field}>
              <label className={styles.fieldLabel} htmlFor={`${uid}-directory`}>{t('dispatch.directory')}</label>
              <div className={styles.directoryRow}>
                <Input
                  id={`${uid}-directory`}
                  className={styles.directoryInput}
                  value={directory}
                  disabled={busy}
                  placeholder={t('dispatch.directoryPlaceholder')}
                  onChange={e => changeDirectory(e.target.value)}
                />
                {actions.pickDirectory && (
                  <Button
                    size="sm"
                    variant="outline"
                    className={styles.pickButton}
                    icon={<IconFolderOpenOutlineRegular size={14} />}
                    disabled={busy}
                    onClick={async () => {
                      setPending({ step: 'picker', since: Date.now() });
                      try { const path = await actions.pickDirectory?.(); if (path) changeDirectory(path); }
                      catch { setError('engine.bindError'); }
                      finally { setPending(undefined); }
                    }}
                  >
                    {t('dispatch.pick')}
                  </Button>
                )}
              </div>
              {sessionDirectory && sessionDirectory !== directory && <div>
                <Button size="sm" variant="ghost" disabled={busy || stale} title={sessionDirectory}
                  onClick={() => changeDirectory(sessionDirectory)}>{t('engine.useSessionDirectory')}</Button>
              </div>}
            </div>
            </>}
            <div className={styles.optionBlock}>
              {(!other || product?.write) && <Checkbox checked={write} disabled={busy} onChange={value => { setWrite(value); setInspection(undefined); }} label={t('engine.write')} />}
              <p className={!other || product?.write ? styles.choiceHint : styles.sectionNote}>
                {t(other ? product?.project?'engine.snapshot':'engine.product.ready' : 'engine.boundary')}
              </p>
            </div>
          </>}
          </section>}

          {simpleContext && <div className={styles.optionalContext}>
            <p className={styles.sectionNote}>{t('engine.nameOnly', { name: bot.name })}</p>
            {(bot.persona.prefix || bot.workInstructions || context) && (
              <Button variant="ghost" size="sm" disabled={busy || stale} onClick={() => setShowContext(true)}>
                {t('engine.chooseContext')}
              </Button>
            )}
          </div>}
          {!simpleContext && (!other ? codexAvailable : available) && <section className={styles.groupCard}>
            <h3 className={styles.sectionTitle}>{t('engine.contextSection')}</h3>
            <p className={styles.sectionNote}>{t(other?'engine.product.identityText':'engine.identity', { name: bot.name })}</p>
            {bot.persona.prefix && (
              <div className={styles.optionBlock}>
                <Checkbox checked={role} disabled={busy} onChange={setRole} label={t('mainChat.role')} />
                {role && <pre className={styles.excerpt}>{bot.persona.prefix}</pre>}
              </div>
            )}
            {bot.workInstructions && (
              <div className={styles.optionBlock}>
                <Checkbox checked={work} disabled={busy} onChange={setWork} label={t('dispatch.include')} />
                {work && <pre className={styles.excerpt}>{bot.workInstructions}</pre>}
              </div>
            )}
            {context && <>
      <SegmentedControl id={`${uid}-resume`} label={t('engine.history')} disabled={busy}
                value={fresh ? 'fresh' : 'resume'}
                options={[{ value: 'resume', label: t('engine.resume') }, { value: 'fresh', label: t('engine.fresh') }]}
                onChange={mode => {
                  setFresh(mode === 'fresh');
                  choose({ ...choice, history: mode === 'fresh' || context.historyRestricted ? [] : context.history.map(h => h.key) });
                }} />
              {!fresh && <HistorySelection
                t={t} context={context} botName={bot.name} selected={choice.history} disabled={busy || stale}
                onChange={history => choose({ ...choice, history })}
              />}
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
                setRole(false); setWork(false); setFresh(true); choose({ history: [], memories: [], dynamic });
              }}>{t('materials.empty')}</Button>
                <details className={styles.sourcesDetails}>
                  <summary>{t('engine.memories', { count: choice.memories.length })}</summary>
                  <p className={styles.sectionNote}>{t('engine.memoryLimit', { count: context.memoryItems, chars: context.memoryChars })}</p>
                  {dynamic && <p className={styles.sectionNote}>{t('materials.policy')}</p>}
                  {dynamic && <Checkbox label={t('materials.once')} checked={!!choice.oneTurn}
                    disabled={busy || (!choice.oneTurn && (choice.memories.length > context.memoryItems || selectedSize > context.memoryChars))}
                    onChange={yes => choose({ ...choice, oneTurn: yes ? true : undefined })} />}
                  {!context.memories.length && <p>{t('engine.noMemory')}</p>}
                  {context.memories.map(m => <Checkbox key={m.key} label={`${t(m.scope === 'shared' ? 'engine.shared' : 'engine.private')} · ${m.text}`}
                    checked={choice.memories.includes(m.key)} disabled={busy || (!choice.memories.includes(m.key) &&
                      (!dynamic || choice.oneTurn ? choice.memories.length >= context.memoryItems || selectedSize + [...m.text].length > context.memoryChars : choice.memories.length >= 10))}
                    onChange={yes => choose({ ...choice, memories: yes ? [...choice.memories, m.key] : choice.memories.filter(k => k !== m.key) })} />)}
                </details>
              {dynamic && !!context.skills?.length && <details className={styles.sourcesDetails}>
                <summary>{t('materials.skills', { count: choice.skills?.length ?? 0 })}</summary>
                <p className={styles.sectionNote}>{t('materials.skillHelp')}</p>
                {context.skills.map(item => <details key={item.key}>
                  <summary>{item.name}</summary>
                  <pre className={styles.excerpt}>{item.text}</pre>
                  <Checkbox label={t('materials.shareSkill')} checked={!!choice.skills?.includes(item.key)}
                    disabled={busy || (!choice.skills?.includes(item.key) && (choice.skills?.length ?? 0) >= 10)}
                    onChange={yes => choose({ ...choice, skills: yes ? [...(choice.skills ?? []), item.key] : choice.skills?.filter(k => k !== item.key) })} />
                </details>)}
              </details>}
              <p className={styles.sectionNote}>{t('engine.previewCount', { history: choice.history.length, memories: choice.memories.length })}</p>
            </>}
            {unchanged && current && <p className={styles.sectionNote}>{t(current.contextSent ? 'engine.brought' : 'engine.previewCount',
              { history: current.historyCount ?? 0, memories: (current.contextSent ? current.received : current.memoryCount) ?? 0 })} · {t('engine.completed', { count: current.completed ?? 0 })}</p>}
            {tooLong ? <p role="alert" className={styles.errorBanner}>{t('engine.contextTooLong')}</p> :
              room !== undefined && <p className={styles.sectionNote}>{t('engine.room', { count: room })}</p>}
          </section>}

          {!!current && !unchanged && !compact && <p className={styles.sectionNote}>
            {t('engine.newContext')} {current.directory} · {t(current.access === 'workspace-write' ? 'engine.canWrite' : 'engine.readOnly')} → {directory} · {t(write ? 'engine.canWrite' : other ? summary?.sources.length ? 'engine.snapshot':'engine.product.ready' : 'engine.readOnly')}
          </p>}
        </>}
      </div>
      <div {...panelProps('dsh')} id={`${uid}-engine-dsh-panel`}
        hidden={target !== 'dsh'} className={styles.enginePanel}>
        <section className={styles.groupCard}>
          {target === 'dsh' && !other && !codexAvailable && <>
            {diagnostic ? <>
              <p className={styles.sectionNote}>{t('engine.versions', {
                host: diagnostic.host ?? '—', extension: diagnostic.extension ?? '—', cli: diagnostic.cli ?? '—',
              })}</p>
              <p role="alert" className={styles.errorBanner}>{t(`engine.issue.${diagnostic.reason}`)}</p>
            </> : !error && <p className={styles.sectionNote}>{t(unavailable(page))}</p>}
            {page?.enabled && <Button size="sm" variant="outline" disabled={busy || stale} onClick={() => void probe()}>
              {t('engine.probe')}
            </Button>}
          </>}
          <p className={styles.sectionNote}>{t('engine.dsh')}</p>
          {page?.features?.returnQuotes !== false && !!completed.length && actions.insertQuote && <>
            <div className={styles.historyControls}>
              <h3 className={styles.sectionTitle}>{t('engine.bringBack')}</h3>
              <span className={styles.sectionNote} role="status">{t('engine.selectedPairs', { count: selectedRows.length, total: completed.length })}</span>
            </div>
            <p className={styles.sectionNote}>{t('timeline.nativeCopy')} {t(actions.compactQuotes?.(sessionId) ? 'timeline.inspect' : 'timeline.legacyCopy')}</p>
            {bringBack.length >= maxReturnedExchanges && completed.length > maxReturnedExchanges &&
              <p role="status" className={styles.sectionNote}>{t('engine.returnLimit', { count: maxReturnedExchanges })}</p>}
            {completed.map((row, index) => <div key={row.id} className={styles.returnRow}>
              <Checkbox checked={bringBack.includes(row.id)} disabled={busy || (bringBack.length >= maxReturnedExchanges && !bringBack.includes(row.id))}
                label={`${t('engine.pair', { count: index + 1 })} · ${row.userText?.slice(0, 80).replace(/\s+/g, ' ')}`}
                onChange={yes => setBringBack(ids => yes ? [...ids, row.id] : ids.filter(id => id !== row.id))} />
              <details className={styles.sourcesDetails}>
                <summary>{t('engine.viewPair')}</summary>
                <pre className={styles.excerpt}>{t('materials.you')} · {row.userText}{'\n'}{bot.name} · {row.output}</pre>
              </details>
            </div>)}
          </>}
        </section>
      </div>
      {/* A switch publishes its new preference before apply() closes the dialog.
          Keep stale controls locked, but let the pending request report its own result. */}
      {(error || failed || (stale && !busy)) && (
        <p role="alert" className={styles.errorBanner}>{t(error ?? 'engine.bindError')}</p>
      )}
    </div>
    <footer className={styles.dialogFooter}>
      {pending && pending.step !== 'picker' && <div className={styles.engineProgress}>
        <TimedStatus t={t} startedAt={pending.since}
          slowStage={selected === 'codex' && pending.step !== 'probe' ? t(inspecting ? 'engine.codexStillChecking' : 'engine.codexStillSwitching') : undefined}
          stage={pending.step === 'switch' ? t('engine.switching', { engine: selected === 'dsh' ? 'DSH' : executorNames[selected] }) : t('engine.product.checking')} />
      </div>}
      <Button size="sm" variant="outline" disabled={locked} onClick={onClose}>{t(inspecting ? 'engine.keepCurrent' : 'actions.cancel')}</Button>
      <Button
        size="sm"
        variant="primary"
        disabled={busy || failed || !page || stale || (target === 'codex' && (!directory.trim() || !available || tooLong))}
        onClick={() => void apply()}
      >
        {t(target === 'codex' ? unchanged ? 'engine.keepChat' : other ? inspection ? 'engine.product.confirm' : 'engine.product.inspect' : inspection ? 'engine.useCodex' : 'engine.verify' : 'engine.useDsh')}
      </Button>
    </footer>
  </Modal>;
}
