import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { InputState, SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { BotCatalog, BotCatalogEntry } from './state.js';
import type { DispatchActions } from './components/ExternalDispatch.js';
import { MainChatActions, type Quotation } from './components/MainChatActions.js';
import { MainChatEngine } from './components/MainChatEngine.js';
import { mainChatState, useMainChatState } from './main-chat-state.js';
import { draftKey, knownMain, lastOperation, payloadFingerprint, readDraft, rememberMain, reserveOperation, writeDraft } from './main-chat-draft.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/main-chat.module.css?inline';
import styles from './styles/main-chat.module.css';

type Locale = PropsLocale<'dsh-bot'>;
function inputFor(ctx: Context, id: string): SessionInput | undefined {
  const sessions = ctx.get('sessions') as unknown as ISessions | undefined;
  const scope = sessions?.binding(id as SessionId)?.ctx;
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
  const key = draftKey(entry.bot, sessionId);
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const [, redraw] = useState(0);
  const [quote, setQuote] = useState<{ target: string; value: Quotation }>();
  const chat = entry.bot.allowedExecutors?.includes('codex') ? page?.chat : undefined;
  const target = page?.preference ? chat?.id : page ? 'dsh' : undefined;
  const visibleQuote = quote && quote.target === chat?.id &&
    page?.rows.some(r => !r.chatId && r.id === quote.value.id && r.state === 'completed' && r.output?.includes(quote.value.excerpt)) ? quote.value : undefined;
  useEffect(() => { if (quote && !visibleQuote) setQuote(undefined); }, [quote, visibleQuote]);
  const locked = useRef(false);
  let draft: ReturnType<typeof readDraft>;
  try { draft = readDraft(key); } catch { /* Gate adopted drafts and submits when storage is unavailable. */ }
  const held = !!text && draft?.target !== target;
  const active = page?.rows.find(row => chat && row.chatId === chat.id && ['accepted','running','stopping'].includes(row.state));
  function bindDraft() {
    if (!target || !page) return;
    try {
      writeDraft(key, { target, after: lastOperation(page.rows, target) });
      setQuote(undefined); setError(false); redraw(n => n + 1); routeChanged();
    } catch { setError(true); }
  }
  function edit(value: string) {
    if (!input || !chat || !page || held || busy) return;
    try {
      if (value && !text) writeDraft(key, { target: chat.id, after: lastOperation(page.rows, chat.id) });
      if (!value && !draft?.pending) writeDraft(key);
      input.setDraft(value);
    } catch { setError(true); }
  }
  async function submit(stop: boolean) {
    if (locked.current || !chat || !input || !editor) return;
    if (!stop && (!text.trim() || held || editor.attachmentIds.length || editor.phase !== 'plain')) return;
    locked.current = true; setBusy(true); setError(false);
    try {
      if (stop) { if (active) await store.request({ op: 'cancel', id: active.id }); return; }
      const origin = readDraft(key);
      if (!origin || origin.target !== chat.id) throw new Error('Draft belongs to another engine');
      const fresh = await store.request({ op: 'list' });
      if (fresh.chat?.id !== chat.id || fresh.preference?.id !== chat.id) throw new Error('Binding changed');
      const accepted = (id: string, rows: typeof fresh.rows) => rows.some(row =>
        row.operationId === id && row.chatId === chat.id && row.state !== 'review');
      const clear = () => {
        if (readDraft(key)?.target !== chat.id || input.state.getSnapshot().draft !== text) return;
        input.setDraft(''); writeDraft(key); setQuote(undefined);
      };
      // Reading an existing receipt is sufficient after a lost response, even
      // if its optional quotation did not survive the window restart.
      const textFingerprint = await payloadFingerprint(text);
      if (origin.pending && accepted(origin.pending.id, fresh.rows)) {
        if (origin.pending.textFingerprint === textFingerprint) clear();
        else { writeDraft(key); redraw(n => n + 1); }
        return;
      }
      if (quote && (!visibleQuote || !fresh.rows.some(r => !r.chatId && r.id === quote.value.id && r.output?.includes(quote.value.excerpt))))
        throw new Error('Quotation changed');
      const fingerprint = await payloadFingerprint(text, visibleQuote);
      const operationId = await reserveOperation(key, origin, fingerprint);
      if (input.state.getSnapshot().draft !== text || readDraft(key)?.target !== chat.id) throw new Error('Draft changed');
      writeDraft(key, { ...origin, pending: { id: operationId, fingerprint, textFingerprint } });
      if (accepted(operationId, fresh.rows)) { clear(); return; }
      const result = await store.request({ op: 'sendChat', sessionId, chatId: chat.id, operationId, text, receipt: visibleQuote });
      if (!accepted(operationId, result.rows)) throw new Error('Awaiting receipt');
      clear();
    } catch { setError(true); }
    finally { locked.current = false; setBusy(false); }
  }
  if (!page) return <div className={styles.composer} role="status">{failed ? t('engine.connectError') : t('bots.loading')}
    {failed && <Button size="sm" onClick={() => void store.refresh()}>{t('bots.refresh')}</Button>}</div>;
  const blocked = !input || !chat || held || !!editor?.attachmentIds.length || editor?.phase !== 'plain';
  return <section className={styles.composer} data-main-chat-composer="" aria-label={t('engine.composer', { name: entry.bot.name })}>
    <textarea value={text} rows={2} disabled={!input} readOnly={held || !!draft?.pending || busy} placeholder={t('engine.composer', { name: entry.bot.name })}
      aria-label={t('engine.composer', { name: entry.bot.name })} onChange={e => edit(e.target.value)}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
          e.preventDefault(); if (!active && !busy && !blocked) void submit(false);
        }
      }} />
    {held && target && <div role="status"><p>{t('engine.heldDraft')}</p>
      <Button size="sm" onClick={bindDraft}>{t('engine.adoptDraft', { name: target === 'dsh' ? 'DSH' : 'Codex' })}</Button></div>}
    {error && <p role="alert">{t('engine.sendError')}</p>}
    {!chat && page.preference && <p className={styles.hint}>{t(page.chatAvailable && entry.bot.allowedExecutors?.includes('codex') ? 'engine.reconnect' : 'engine.codexUnavailable')}</p>}
    {!!editor?.attachmentIds.length && <p className={styles.hint}>{t('engine.textOnly')}</p>}
    {visibleQuote && <details><summary>{t('mainChat.receipt')}</summary><pre className={styles.excerpt}>{visibleQuote.excerpt}</pre>
      <Button size="sm" onClick={() => setQuote(undefined)}>{t('engine.removeQuote')}</Button></details>}
    <div className={styles.toolbar}>
      {!!entry.bot.allowedExecutors?.length && <MainChatActions key={target ?? ''} bot={entry.bot} actions={actions} page={page} sessionId={sessionId}
        onQuote={chat ? value => setQuote({target: chat.id, value}) : undefined} t={t} />}
      <MainChatEngine bot={entry.bot} sessionId={sessionId} actions={actions} t={t} />
      {chat && <span className={styles.hint} title={chat.directory}>{chat.directory.split(/[\\/]/).filter(Boolean).at(-1)} · {t(chat.access === 'workspace-write' ? 'engine.canWrite' : 'engine.readOnly')}</span>}
      <Button size="sm" disabled={busy || (active ? active.state === 'stopping' : blocked || !text.trim())}
        onClick={() => void submit(!!active)}>{t(active ? (active.state === 'stopping' ? 'engine.stopping' : 'engine.stop') : draft?.pending ? 'engine.checkSend' : 'engine.send')}</Button>
    </div>
  </section>;
}
const idleSubscribe = () => () => {};
const emptySnapshot = () => undefined;

export function registerCodexMainChat(ctx: Context, catalog: BotCatalog, actions: DispatchActions) {
  const owner = (id?: string) => {
    if (!id) return;
    return catalog.getSnapshot().entries.find(row => row.status?.mainSessionId === id &&
      (row.bot.allowedExecutors?.includes('codex') || knownMain(id)));
  };
  const native = new Map<string, string>();
  const identifier = (row: BotCatalogEntry) => JSON.stringify([row.bot.id, row.bot.createdAt]);
  let reelect = () => {};
  const refreshRoutes = new Map<string, () => void>();
  const coldCandidate = (id: SessionId) => {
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
  ctx.effect(() => ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
    name: 'conversation.session.header.utilities', id: 'dsh-bot-main-engine-route',
  }, function Route({ sessionId }: PropsRuntime<'conversation.session.header.utilities'>) {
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
    return row ? <>{!!row.bot.allowedExecutors?.length && <MainChatActions bot={row.bot} sessionId={sessionId} actions={actions} t={t} />}<MainChatEngine bot={row.bot} actions={actions} sessionId={sessionId} t={t} /></> : null;
  })), 'dsh-bot: native composer engine settings');
}
