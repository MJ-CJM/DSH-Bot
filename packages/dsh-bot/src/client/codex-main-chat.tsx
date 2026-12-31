import { WorkCard } from './work-status.js';
import { engineName } from '../shared/external-dispatch.js';
import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import {
  Button,
  IconFolderOpenOutlineRegular,
  IconSendOutlineRegular,
  IconStopFillRegular,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { InputState, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { BotCatalog, BotCatalogEntry } from './state.js';
import type { DispatchActions } from './components/ExternalDispatch.js';
import { EngineUsageBar } from './components/EngineUsage.js';
import { MainChatToolbarMenu } from './components/MainChatActions.js';
import { Recovery } from './components/ChatReceipt.js';
import { selectedAcp } from './components/AcpSwitch.js';
import { EngineDialog } from './components/MainChatEngine.js';
import { mainChatState, useMainChatState } from './main-chat-state.js';
import { codexSetupError, draftBudget, draftKey, quotationSource, knownMain, lastOperation, payloadFingerprint, readDraft,
  rememberMain, reserveOperation, sendDisposition, writeDraft, type Quotation } from './main-chat-draft.js';
import { canSendPlan, SessionMaterials, TurnMaterials, useTurnMaterials } from './main-chat-materials.js';
import { watchMainChatQuote } from './main-chat-handoff.js';
import { hasOperationCode } from '../shared/operation-errors.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/main-chat.module.css?inline';
import styles from './styles/main-chat.module.css';

type Locale = PropsLocale<'dsh-bot'>;
function nativeBinding(ctx: Context, id: string) {
  return (ctx.get('sessions') as unknown as ISessions | undefined)?.binding(id as SessionId);
}
export function inputFor(ctx: Context, id: string): SessionInput | undefined {
  const scope = nativeBinding(ctx, id)?.ctx;
  return scope && ctx.get('conversation')?.input.for(scope);
}
function Composer({ entry, sessionId, actions, ctx, t, routeChanged }: Locale & {
  entry: BotCatalogEntry; sessionId: string; actions: DispatchActions; ctx: Context; routeChanged(): void;
}) {
  useStyleSheet('bot-main-chat', css);
  const store = mainChatState(actions, entry.bot, sessionId);
  const { page, failed } = useMainChatState(store);
  const input = inputFor(ctx, sessionId);
  const editor = useSyncExternalStore<InputState | undefined>(input?.state.subscribe ?? idleSubscribe, input?.state.getSnapshot ?? emptySnapshot);
  const text = editor?.draft ?? '';
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const key = draftKey(entry.bot, sessionId);
  const budgetId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'engine.sendError' | 'engine.sendRejected' | 'engine.quoteChanged' |
    'engine.sendFailed' | ReturnType<typeof codexSetupError>>();
  const [checked, setChecked] = useState<{ id: string; retry: boolean }>();
  const [detailsFor, setDetailsFor] = useState<string>();
  const [projectDialog, setProjectDialog] = useState<string>();
  const [, redraw] = useState(0);
  const [quote, setQuote] = useState<{ target: string; value: Quotation; epoch: number }>();
  const chat = page?.chat?.id === page?.preference?.id ? page?.chat : undefined;
  const target = page?.preference ? chat?.id : page ? 'dsh' : undefined;
  const visibleQuote = quote && quote.target === chat?.id &&
    page && quotationSource(page, entry.bot, sessionId, quote.value)?.memoryEpoch === quote.epoch ? quote.value : undefined;
  useEffect(() => { if (projectDialog !== page?.preference?.id) setProjectDialog(undefined); }, [projectDialog, page?.preference?.id]);
  useEffect(() => quote ? store.pin(`id:${quote.value.id}`) : undefined, [store, quote]);
  useEffect(() => { if (quote && !visibleQuote) setQuote(undefined); }, [quote, visibleQuote]);
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(text ? el.scrollHeight : 44, 44), 180)}px`;
  }, [text]);
  const locked = useRef(false);
  let draft: ReturnType<typeof readDraft>;
  try { draft = readDraft(key); } catch { /* Gate adopted drafts and submits when storage is unavailable. */ }
  const held = !!text && draft?.target !== target;
  const pending = !held && draft?.pending;
  const recovery = pending && pending.id === checked?.id ? checked : undefined;
  const quoteTarget = chat?.runtime?.engine==='acp'||held || busy || pending ? undefined : chat?.id;
  const attach = useCallback((destination: string, value: Quotation) => {
    const latest = store.get().page;
    if (locked.current || destination !== quoteTarget || latest?.chat?.id !== destination ||
        latest.preference?.id !== destination) return false;
    const source = quotationSource(latest, entry.bot, sessionId, value);
    if (!source) return false;
    setQuote({ target: destination, value, epoch: source.memoryEpoch });
    return true;
  }, [quoteTarget, store, entry.bot, sessionId]);
  useEffect(() => {
    if (!quoteTarget) return;
    return watchMainChatQuote(sessionId, (destination, value) => {
      if (!attach(destination, value)) return false;
      textareaRef.current?.focus();
      return true;
    });
  }, [sessionId, quoteTarget, attach]);
  const active = page?.rows.find(row => chat && row.chatId === chat.id && ['accepted', 'running', 'stopping'].includes(row.state));
  const [local,setLocal]=useState<import('../shared/work-status.js').WorkQuery>();
  const question=!quote && !pending && actions.workStatus ? actions.workQuery?.(text) : undefined;
  const materials = useTurnMaterials(store, key, chat, text, visibleQuote,
    !!question || held || busy || !!pending || !!active || !!projectDialog || !!editor?.attachmentIds.length || editor?.phase !== 'plain');
  const reviewed = materials.preview?.plan;
  const baseBudget = draftBudget(page, text, visibleQuote);
  const used = reviewed ? [...reviewed.text].length : baseBudget.used;
  const budget = { max: baseBudget.max, used, shared: Math.max(0, used - [...text].length),
    over: baseBudget.max !== undefined && used > baseBudget.max };
  function bindDraft() {
    if (!target || !page || busy) return;
    try {
      writeDraft(key, { target, after: lastOperation(page.rows, target) });
      if (held) setQuote(undefined);
      setError(undefined); setChecked(undefined); redraw(n => n + 1); routeChanged();
      textareaRef.current?.focus();
    } catch { setError('engine.sendError'); }
  }
  function edit(value: string) {
    if (!input || !chat || !page || held || busy || pending) return;
    try {
      if (value && !text) writeDraft(key, { target: chat.id, after: lastOperation(page.rows, chat.id) });
      if (!value) writeDraft(key);
      setError(undefined); setChecked(undefined);
      input.setDraft(value);
    } catch { setError('engine.sendError'); }
  }
  async function submit(intent: 'stop' | 'send' | 'check' | 'retry') {
    if (locked.current || !chat || !input || !editor) return;
    if (intent !== 'stop' && (!text.trim() || held || editor.attachmentIds.length || editor.phase !== 'plain')) return;
    if(intent==='send' && question){
      setLocal({...question});input.setDraft('');writeDraft(key);return;
    }
    setLocal(undefined);
    if (intent === 'retry' && !recovery?.retry) return;
    locked.current = true; setBusy(true); setError(undefined); setChecked(undefined);
    try {
      if (intent === 'stop') { if (active) await store.request({ op: 'cancel', id: active.id }); return; }
      const origin = readDraft(key);
      if (!origin || origin.target !== chat.id) return;
      if (intent === 'send' ? origin.pending : !origin.pending) return;
      const fresh = await store.request({ op: 'list', sessionId,
        visible: origin.pending ? [`operation:${origin.pending.id}`] : [] });
      if (fresh.chat?.id !== chat.id || fresh.preference?.id !== chat.id) throw new Error('Binding changed');
      const textFingerprint = await payloadFingerprint(text);
      const fingerprint = visibleQuote || materials.omit
        ? await payloadFingerprint(text, visibleQuote, materials.omit) : textFingerprint;
      const operationId = origin.pending?.id ?? await reserveOperation(key, origin, fingerprint);
      const stillEditing = () => {
        const current = readDraft(key);
        return current?.target === chat.id && current.after === origin.after && input.state.getSnapshot().draft === text &&
          (!current.pending || current.pending.id === operationId);
      };
      if (!stillEditing()) return;
      const reconcile = (rows: typeof fresh.rows) => {
        const disposition = sendDisposition(rows.find(row => row.operationId === operationId && row.chatId === chat.id));
        if (disposition === 'missing') return false;
        if (!stillEditing()) return true;
        if (disposition === 'unresolved') {
          setError('engine.sendError');
        } else if (disposition === 'rejected') {
          // Retain the draft. A corrected send must not reuse the rejected operation.
          writeDraft(key, { target: chat.id, after: lastOperation(rows, chat.id) });
          setError('engine.sendFailed');
        } else {
          if (!origin.pending || origin.pending.textFingerprint === textFingerprint) {
            input.setDraft(''); setQuote(undefined);
          }
          writeDraft(key); redraw(n => n + 1);
        }
        return true;
      };
      // Checking a lost reply must never dispatch, even if the first request was never admitted.
      if (reconcile(fresh.rows)) return;
      const validQuote = !quote || (visibleQuote && quotationSource(fresh, entry.bot, sessionId, visibleQuote)?.memoryEpoch === quote.epoch);
      if (intent === 'check') {
        setChecked({ id: operationId, retry: !!validQuote && origin.pending?.fingerprint === fingerprint });
        return;
      }
      if (!validQuote) { setError('engine.quoteChanged'); return; }
      if (draftBudget(fresh, text, visibleQuote).over && !materials.omit) return;
      if (origin.pending && (origin.pending.fingerprint !== fingerprint || origin.pending.id !== recovery?.id)) return;
      const message = { ...(chat.runtime?.engine ? { engine: chat.runtime.engine } : {}),
        sessionId, chatId: chat.id, operationId, text, receipt: visibleQuote,
        ...(materials.omit ? { omit: materials.omit } : {}) };
      let planId: string | undefined;
      if (fresh.chat.reviewRequired) {
        // Recompute on submit even if typing already produced a preview. A
        // different set of sources must be displayed before it can be used.
        const { plan } = await store.request({ op: 'planChat', ...message });
        if (!plan || !stillEditing()) throw new Error('Context changed');
        const knownContext = materials.continuing && plan.mode === 'continue' && !plan.added &&
          chat.round === fresh.chat.round && plan.received === chat.received &&
          plan.restrictedHistory === chat.restrictedHistory;
        if (!knownContext && !canSendPlan(plan, operationId, materials.preview)) {
          materials.show({ plan, operation: operationId });
          if (intent === 'retry') setChecked({ id: operationId, retry: true });
          return;
        }
        planId = plan.id;
      }
      writeDraft(key, { ...origin, pending: { id: operationId, fingerprint, textFingerprint } });
      try {
        const result = await store.request({ op: 'sendChat', ...message, ...(planId ? { planId } : {}) });
        if (!reconcile(result.rows)) setError('engine.sendError');
      } catch (reason) {
        // Only a definite refusal may release a pending send without reading the receipt.
        const setupError = codexSetupError(reason);
        if (!setupError && !hasOperationCode(reason, 'invalid') && !hasOperationCode(reason, 'message-too-large')) throw reason;
        if (stillEditing()) {
          writeDraft(key, { target: chat.id, after: origin.after });
          setError(setupError ?? 'engine.sendRejected');
        }
      }
    } catch (reason) { setError(codexSetupError(reason) ?? 'engine.sendError'); }
    finally { locked.current = false; setBusy(false); }
  }
  if (!page) {
    return <div className={styles.composer} role="status">
      <div className={styles.composerBanner}>
        <p>{failed ? t('engine.connectError') : t('bots.loading')}</p>
        {failed && <Button size="sm" variant="outline" onClick={() => void store.refresh()}>{t('bots.refresh')}</Button>}
      </div>
    </div>;
  }
  const blocked = !input || !chat || held || !!editor?.attachmentIds.length || editor?.phase !== 'plain' || (!pending && budget.over);
  const showBudget = !!chat && !held && budget.max !== undefined && budget.used >= budget.max * 0.9;
  const engine = engineName(page.preference ?? {});
  const canReconnect = page.preference?.engine === 'acp' ? !!selectedAcp(page) : page.preference?.engine ? page.products?.some(p=>p.engine===page.preference?.engine && (p.status==='ready'||p.status==='identity')) : page.chatAvailable;
  const folderName = chat?.directory.split(/[\\/]/).filter(Boolean).at(-1) ?? chat?.directory;
  const accessLabel = chat ? t(chat.access === 'workspace-write' ? 'engine.canWrite' : chat.runtime?.engine ? chat.sources.length?'engine.snapshot':'engine.product.ready':'engine.readOnly') : undefined;
  return <section className={styles.composer} data-main-chat-composer="" aria-label={t('engine.composer', { name: entry.bot.name })}>
    {local&&actions.workStatus&&<WorkCard actions={actions.workStatus} query={local} t={t} close={()=>setLocal(undefined)}/>}
    {question&&<small>{t('workStatus.localHint')}</small>}
    {!!page.unresolved?.length && <Recovery bot={entry.bot} sessionId={sessionId} actions={actions} page={page} t={t} />}
    <textarea
      ref={textareaRef}
      value={text}
      rows={1}
      disabled={!input}
      readOnly={!chat || held || !!pending || busy}
      aria-describedby={showBudget ? budgetId : undefined}
      aria-invalid={showBudget && budget.over || undefined}
      placeholder={t('engine.composer', { name: entry.bot.name })}
      aria-label={t('engine.composer', { name: entry.bot.name })}
      onChange={e => edit(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          e.preventDefault();
          if (!active && !busy && !blocked && !e.repeat && (pending || reviewed?.mode !== 'confirm'))
            void submit(pending ? 'check' : 'send');
        }
      }}
    />
    {chat && !held && !active && <TurnMaterials chat={chat} engine={engine} materials={materials} busy={busy} t={t} />}
    {held && target && (
      <div className={styles.composerBanner} role="status">
        <p>{t('engine.heldDraft')}</p>
        <Button size="sm" variant="outline" onClick={bindDraft}>{t('engine.adoptDraft', { name: target === 'dsh' ? 'DSH' : engineName(page.preference??{}) })}</Button>
      </div>
    )}
    {error && <p className={styles.errorBanner} role="alert">{t(error)}</p>}
    {recovery && chat && !active && <div className={styles.composerBanner} role="status">
      <p>{t(recovery.retry ? 'engine.noReceipt' : 'engine.changedPayload')}</p>
      <Button size="sm" disabled={busy} onClick={bindDraft}>{t('engine.editDraft')}</Button>
      {recovery.retry && <Button size="sm" variant="outline" disabled={busy || blocked || budget.over}
        onClick={() => void submit('retry')}>{t('engine.retrySend')}</Button>}
    </div>}
    {!chat && page.preference && <div className={styles.composerBanner} role="status">
      <p>{t(page.preference.engine==='acp'?'acp.idle':canReconnect ? 'engine.reconnect' : page.preference.engine ? 'engine.changed':'engine.codexUnavailable')}</p>
      {canReconnect && <Button size="sm" variant="outline" aria-haspopup="dialog" onClick={() => setProjectDialog(page.preference?.id)}>
        {t('engine.reconnectAction')}
      </Button>}
    </div>}
    {!!editor?.attachmentIds.length && <p className={styles.hint}>{t('engine.textOnly')}</p>}
    {visibleQuote && (
      <details className={styles.quoteChip}>
        <summary>{t('mainChat.receipt')}</summary>
        <pre className={styles.quotePreview}>{visibleQuote.excerpt}</pre>
        <div className={styles.quoteChipHeader}>
          <Button size="sm" variant="outline" disabled={!!pending || busy} onClick={() => setQuote(undefined)}>{t('engine.removeQuote')}</Button>
        </div>
      </details>
    )}
    {showBudget && <div id={budgetId} className={styles.budget} data-over={budget.over || undefined}>
      {budget.shared > 0 && <span>{t('engine.sharedCost', { count: budget.shared })}</span>}
      <span>{t('engine.charCount', { used: budget.used, max: budget.max })}</span>
      {budget.over && <strong role="alert">{t('engine.overLimit', { count: budget.used - (budget.max ?? 0) })}</strong>}
    </div>}
    <div className={styles.toolbar}>
      <div className={styles.toolbarLeading}>
        <MainChatToolbarMenu
          key={target ?? ''}
          busy={busy}
          bot={entry.bot}
          binding={nativeBinding(ctx, sessionId)}
          sessionId={sessionId}
          actions={actions}
          page={page}
          onQuote={quoteTarget ? value => attach(quoteTarget, value) : undefined}
          t={t}
        />
        {chat && chat.runtime?.engine!=='acp' && (
          <button
            type="button"
            aria-haspopup="dialog"
            className={styles.contextChip}
            disabled={!!active || busy}
            title={`${chat.directory} · ${accessLabel}`}
            onClick={() => setProjectDialog(chat.id)}
          >
            <IconFolderOpenOutlineRegular size={13} />
            <span className={styles.contextChipText}>{folderName} · {accessLabel}</span>
          </button>
        )}
        {chat && <button type="button" className={styles.contextChip} aria-expanded={detailsFor === chat.id}
          onClick={() => setDetailsFor(detailsFor === chat.id ? undefined : chat.id)}>{t('materials.session')}</button>}
      </div>
      <div className={styles.toolbarTrailing}>
        <Button
          size="sm"
          variant="primary"
          className={styles.sendButton}
          icon={active ? <IconStopFillRegular size={12} /> : <IconSendOutlineRegular size={14} />}
          disabled={busy || (active ? active.state === 'stopping' : blocked || !text.trim())}
          onClick={() => void submit(active ? 'stop' : pending ? 'check' : 'send')}
        >
          {t(active ? (active.state === 'stopping' ? 'engine.stopping' : 'engine.stop') : pending ? 'engine.checkSend'
            : reviewed?.mode === 'confirm' ? 'materials.confirm' : 'engine.send')}
        </Button>
      </div>
    </div>
    {chat && detailsFor === chat.id && <SessionMaterials key={`materials-${chat.id}`} store={store}
      chat={chat} engine={engine} access={accessLabel ?? ''} plan={reviewed} t={t} />}
    {chat && <EngineUsageBar key={chat.id} botName={entry.bot.name} page={page} store={store}
      sessionId={sessionId} binding={nativeBinding(ctx, sessionId)} running={!!active} t={t} />}
    {projectDialog && projectDialog === page.preference?.id && (
      <EngineDialog
        bot={entry.bot}
        sessionId={sessionId}
        actions={actions}
        store={store}
        page={page}
        failed={failed}
        initialTarget={page.preference?.engine ?? 'codex'}
        onClose={() => setProjectDialog(undefined)}
        t={t}
      />
    )}
  </section>;
}
const idleSubscribe = () => () => {};
const emptySnapshot = () => undefined;

export function registerCodexMainChat(ctx: Context, catalog: BotCatalog, actions: DispatchActions) {
  const owner = (id?: string) => {
    if (!id) return;
    return catalog.getSnapshot().entries.find(row => row.status?.mainSessionId === id);
  };
  const native = new Map<string, string>();
  const opening = new Map<string, Set<symbol>>();
  ctx.effect(() => () => opening.clear(), 'dsh-bot: pending main session opens');
  const identifier = (row: BotCatalogEntry) => JSON.stringify([row.bot.id, row.bot.createdAt]);
  let reelect = () => {};
  const refreshRoutes = new Map<string, () => void>();
  const coldCandidate = (id: SessionId) => {
    if (opening.has(id)) return true;
    const catalogState = catalog.getSnapshot();
    if (catalogState.loaded && !catalogState.error && catalogState.entries.every(row => row.status)) return false;
    const sessions = ctx.get('sessions') as unknown as ISessions | undefined;
    const session = sessions?.list.getSnapshot().byId[id];
    if (session?.parentId || session?.origin === 'subagent') return false;
    return knownMain(id) || !!session?.projectionValues?.agentPreset?.startsWith(catalogState.presetIdPrefix ?? 'bot-');
  };
  ctx.effect(() => ctx.slots.inject('conversation.composer', () => {
    const register = () => ctx.slots.register({
      name: 'conversation.composer', locale: 'dsh-bot', priority: -10, select: scope => {
        const row = owner(scope.sessionId);
        if (!scope.sessionId || scope.pendingInteraction) return null;
        const reserved = row ? native.get(scope.sessionId) !== identifier(row) : coldCandidate(scope.sessionId);
        return reserved ? { id: scope.sessionId } : null;
      },
    }, function External({ matched, t }: Locale & { matched: { id: string } }) {
      useSyncExternalStore(catalog.observe, catalog.getSnapshot);
      const row = owner(matched.id);
      return row ? <Composer key={identifier(row) + matched.id} entry={row} sessionId={matched.id} actions={actions} ctx={ctx}
        routeChanged={() => refreshRoutes.get(matched.id)?.()} t={t} /> : <p role="status">{t('bots.loading')}</p>;
    });
    let remove = register();
    reelect = () => { const previous = remove; remove = register(); previous(); };
    return () => { reelect = () => {}; remove(); };
  }), 'dsh-bot: route the Bot composer');
  // Blank sessions omit the header. The native input dock stays mounted under
  // the composer overlay, so it can return the first draft to DSH safely.
  ctx.effect(() => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
    name: 'conversation.input.dock', id: 'dsh-bot-main-engine-route',
  }, function Route({ sessionId }: PropsRuntime<'conversation.input.dock'>) {
    const { loaded } = useSyncExternalStore(catalog.observe, catalog.getSnapshot);
    const row = owner(sessionId);
    const store = row && mainChatState(actions, row.bot, sessionId), key = row && identifier(row);
    const address = row && draftKey(row.bot, sessionId);
    useEffect(() => {
      if (!store || !key || !address) {
        if (loaded) reelect();
        return;
      }
      try { rememberMain(sessionId); } catch { /* The public session preset can also identify this Bot. */ }
      const input = inputFor(ctx, sessionId);
      const refresh = () => {
        const page = store.get().page;
        const text = input?.state.getSnapshot().draft;
        let safeNative = !text;
        if (text) { try { safeNative = readDraft(address)?.target === 'dsh'; } catch { safeNative = false; } }
        const current = page && !page.preference && safeNative ? key : undefined;
        if (native.get(sessionId) === current) return;
        if (current) native.set(sessionId, current); else native.delete(sessionId);
        reelect();
      };
      let previousText = input?.state.getSnapshot().draft;
      const stopInput = input?.state.subscribe(() => {
        const value = input.state.getSnapshot().draft;
        if (value === previousText) return;
        const started = !previousText && !!value;
        previousText = value;
        if (native.get(sessionId) === key) {
          try {
            if (started && !readDraft(address)) writeDraft(address, { target: 'dsh', after: '' });
            if (!value) writeDraft(address);
          } catch { /* Keep the native route gated when its draft cannot be scoped. */ }
        }
        refresh();
      });
      refreshRoutes.set(sessionId, refresh);
      const stop = store.subscribe(refresh); refresh(); reelect();
      return () => {
        stop(); stopInput?.();
        if (refreshRoutes.get(sessionId) === refresh) refreshRoutes.delete(sessionId);
        if (native.get(sessionId) === key) { native.delete(sessionId); reelect(); }
      };
    }, [store, key, address, sessionId, loaded]);
    return null;
  })), 'dsh-bot: main chat engine route');
  ctx.effect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'dsh-bot-main-engine', locale: 'dsh-bot',
  }, function Engine({ sessionId, t }: PropsRuntime<'conversation.input.left'> & Locale) {
    useSyncExternalStore(catalog.observe, catalog.getSnapshot);
    const row = owner(sessionId);
    return row ? <MainChatToolbarMenu binding={nativeBinding(ctx, sessionId)} bot={row.bot} sessionId={sessionId} actions={actions} t={t} /> : null;
  })), 'dsh-bot: native composer engine settings');
  // A newly created main can open before the first catalog refresh containing
  // it. Gate just that session until the dock can attribute its first draft.
  // A row with a known engine always takes precedence, even mid-navigation.
  return (id: string) => {
    if (owner(id)) return;
    const token = Symbol();
    const pending = opening.get(id) ?? new Set<symbol>();
    opening.set(id, pending.add(token));
    return () => {
      if (!pending.delete(token) || pending.size || opening.get(id) !== pending) return;
      opening.delete(id);
      if (!owner(id)) reelect();
    };
  };
}
