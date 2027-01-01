import type { QuoteDisplay } from '../main-chat-handoff.js';
import { codexSetupError } from '../main-chat-draft.js';
import { mainChatState, useMainChatState } from '../main-chat-state.js';
import { ExecutionDetails, QuoteResult, Recovery, RunStatus } from './ChatReceipt.js';
import { hasReceiptBehindDialog, locateReceipt, receiptAnchor } from '../receipt-locator.js';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, Checkbox, IconFolderOpenOutlineRegular, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { executorNames, type DispatchAccess, type DispatchOperation, type DispatchPage, type Executor } from '../../shared/external-dispatch.js';
import type { BotKey } from '../../shared/identity.js';
import type { BotRecord } from '../../shared/schema.js';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/bot-panel.module.css?inline';
import styles from '../styles/bot-panel.module.css';

export interface DispatchActions {
  computer?:import('../../shared/channel-contract.js').ComputerMethods['request'];
  workStatus?:import('../work-status.js').WorkActions;
  workQuery?(text:string):import('../../shared/work-status.js').WorkQuery|undefined;
  engines?(operation:import('../../shared/acp.js').AcpOperation):Promise<import('../../shared/acp.js').EngineDirectory>;
  owner?(sessionId: string, anchor: { commandId?: string; messageId?: string }): Promise<BotKey>;
  compactQuotes?(sessionId: string): boolean;
  insertQuote?(bot: BotRecord, sessionId: string, excerpt: string, display: QuoteDisplay): boolean;
  request(owner: BotKey, operation: DispatchOperation): Promise<DispatchPage>;
  allow(bot: BotRecord, allowed: Executor[]): Promise<void>;
  pickDirectory?: () => Promise<string | null>;
  watch(refresh: () => Promise<void>): () => void;
}

type PanelProps = PropsLocale<'dsh-bot'> & {
  directed?:Executor; onNavigate?(): void; historical?: boolean; messageId?: string; initialTask?: string; bot: BotRecord; actions: DispatchActions; settings?: boolean; sessionId?: string; hideTitle?: boolean;
};
export function ExternalDispatchPanel(props: PanelProps) {
  const { bot, sessionId, messageId, historical } = props;
  return <DispatchForm key={JSON.stringify([bot.id, bot.createdAt, sessionId, messageId, historical])} {...props} />;
}
function DispatchForm({ directed="codex", bot, actions, settings, sessionId, initialTask, messageId, hideTitle, historical = false, onNavigate, t }: PanelProps) {
  useStyleSheet('bot-panel', css);
  const uid = useId();
  const store = mainChatState(actions, bot, sessionId ?? '', historical);
  const { page, failed } = useMainChatState(store, messageId ? `message:${messageId}` : undefined);
  const [missing, setMissing] = useState(false);
  const [preview, setPreview] = useState<DispatchPage['preview']>();
  const [executor, setExecutor] = useState<Executor>();
  const [directory, setDirectory] = useState(bot.defaultCwd ?? ''), [text, setText] = useState(initialTask ?? '');
  const [access, setAccess] = useState<DispatchAccess>('read-only');
  const [includeInstructions, setInclude] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState<ReturnType<typeof codexSetupError> | 'dispatch.error'>();
  const alive = useRef(false), lock = useRef(false);
  const rows = (page?.rows ?? []).filter(row => !row.chatId && row.sessionId === sessionId &&
    row.bot.botId === bot.id && row.bot.botCreatedAt === bot.createdAt && (!messageId || row.messageId === messageId));
  const hasChatRequest = !!messageId && rows.some(row => !['expired', 'stopped', 'failed'].includes(row.state));
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(()=>{
    if (!historical && page?.enabled && page.tasksChecked===false && !hasChatRequest)
      void store.request({op:'refreshConnections',target:'task'}).catch(()=>{if(alive.current)setError('dispatch.error');});
  },[store,historical,page?.enabled,page?.tasksChecked,hasChatRequest]);
  const validPreview = preview && rows.find(row => row.id === preview.id && row.state === 'review');
  useEffect(() => { if (!validPreview) setPreview(undefined); }, [validPreview]);
  async function perform(operation: DispatchOperation) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(undefined);
    try {
      const value = await store.request(operation);
      if (alive.current) {
        setPreview(value.preview);
        if (operation.op === 'confirm') { setText(''); setAccess('read-only'); }
      }
    } catch (reason) { if (alive.current) setError(codexSetupError(reason) ?? 'dispatch.error'); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }
  function changeDirectory(next: string) {
    if (next !== directory) { setAccess('read-only'); setInclude(false); }
    setDirectory(next);
  }
  function reveal(id: string) {
    const owner = { botId: bot.id, botCreatedAt: bot.createdAt };
    if (!sessionId || (onNavigate && !hasReceiptBehindDialog(owner, sessionId, id))) { setMissing(true); return; }
    setMissing(false);
    onNavigate?.();
    requestAnimationFrame(() => {
      if (!locateReceipt(owner, sessionId, id) && alive.current) setMissing(true);
    });
  }
  const allowed = bot.allowedExecutors ?? [];
  if (!page) return failed && !messageId ? <div role="alert" className={styles.warning}>{t('engine.connectError')}
    <Button size="sm" variant="ghost" onClick={() => void store.refresh()}>{t('bots.refresh')}</Button></div> : null;
  if (historical && !rows.length) return null;
  if (!settings && ((!page.enabled && !page.rows.length) || page.sessionId !== sessionId)) return null;
  if (messageId && !rows.length && (!page.enabled || !allowed.includes(directed))) return null;
  const choices = page.connections.filter(c => (!messageId || c.executor === directed) && c.status === 'verified' && allowed.includes(c.executor));
  const selected = choices.find(c => c.executor === executor)?.executor ?? choices[0]?.executor;
  const prefix = includeInstructions && bot.workInstructions;
  const used = [...text].length + (prefix ? [...prefix].length + 2 : 0);
  const excess = page.maxTaskChars ? Math.max(0, used - page.maxTaskChars) : 0;
  const cards = rows.filter(row => row.id !== validPreview?.id || row.state !== 'review');
  const finished = (row: DispatchPage['rows'][number]) => ['completed', 'failed', 'expired', 'stopped'].includes(row.state) || !!row.resolvedAt;
  const history = cards.filter(finished);
  const surface = messageId ? 'conversation' : 'panel';
  const card = (row: DispatchPage['rows'][number]) => <article className={styles.dispatchCard} key={row.id} {...receiptAnchor(row, surface)}>
    <strong>{executorNames[row.executor]} · <RunStatus row={row} t={t} /></strong>
    <ExecutionDetails row={row} t={t} previewChars={page.previewChars} />
    {!historical && <div className={styles.dispatchActions}>
      {row.state === 'review' && page.enabled && <Button size="sm" variant="primary" disabled={busy} onClick={() => void perform({ op: 'review', id: row.id })}>{t('dispatch.preview')}</Button>}
      {['review', 'expired', 'accepted', 'running'].includes(row.state) && <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform({ op: 'cancel', id: row.id })}>{t('dispatch.stop')}</Button>}
      {!messageId && row.messageId && <Button size="sm" variant="ghost" onClick={() => reveal(row.id)}>{t('dispatch.origin')}</Button>}
      {sessionId && <QuoteResult {...{bot, sessionId, page, actions, row, t}} onAttached={onNavigate} />}
    </div>}
  </article>;
  return <section data-dispatch-message={messageId} data-dispatch-session={sessionId} tabIndex={messageId ? -1 : undefined} aria-label={t('dispatch.title')} className={styles.section}>
    {!hideTitle && <h3>{t(settings ? 'dispatch.settings' : 'dispatch.title')}</h3>}
    {error && <p role="alert" className={styles.warning}>{t(error)}</p>}
    {page.enabled && !historical && (settings || (validPreview?.executor ?? selected ?? directed) === 'codex') && allowed.includes('codex') && page.connections.filter(c=>c.executor==='codex').map(c=>
      <p key={c.executor} className={styles.notice}>{c.status==='verified' ? `${t('dispatch.extension')} · ${c.version ?? '—'}` :
        t('dispatch.extensionMissing')}{c.status!=='verified' && c.diagnostic && ` ${t(`engine.issue.${c.diagnostic.reason}`)}`}</p>)}
    {settings ? <div className={styles.dispatchChecks}>
      <p className={styles.notice}>{t('dispatch.permissionsHint')}</p>
      {page.sessionId && <Recovery bot={bot} sessionId={page.sessionId} page={page} actions={actions} t={t} />}
      {!page.enabled && <p className={styles.notice}>{t('dispatch.disabled')}</p>}
      {page.enabled && <Button variant="ghost" size="sm" disabled={busy} onClick={() => void perform({op:'refreshConnections',...(page.runtimes?{target:'task' as const}:{})})}>{t('dispatch.rescan')}</Button>}
      {page.connections.map(c => (
        <Checkbox
          key={c.executor}
          checked={allowed.includes(c.executor)}
          disabled={busy || (!allowed.includes(c.executor) && (!page.enabled || c.status !== 'verified'))}
          label={`${executorNames[c.executor]} · ${t(`dispatch.${c.status}`)}`}
          onChange={async checked => {
            const next = checked ? [...allowed, c.executor] : allowed.filter(id => id !== c.executor);
            setBusy(true); setError(undefined);
            try { await actions.allow(bot, next); } catch (reason) { if (alive.current) setError(codexSetupError(reason) ?? 'dispatch.error'); }
            finally { if (alive.current) setBusy(false); }
          }}
        />
      ))}
    </div> : <>
      {!messageId && sessionId && !historical && <Recovery {...{bot, sessionId, page, actions, t}} />}
      {page.enabled && !historical && (validPreview && preview ? <div className={styles.dispatchCard} {...receiptAnchor(validPreview, surface)}>
        <strong>{executorNames[preview.executor]}</strong> <code>{preview.directory}</code>
        {preview.version && <p>{t('dispatch.binding', { version: preview.version, mode: preview.mode ?? '' })}{preview.model && ` · ${preview.model}`}</p>}
        {preview.access && <p>{t(`dispatch.${preview.access}`)}</p>}
        <pre className={styles.persona}>{preview.text}</pre>{!preview.access && <p>{t(preview.version==='0.3.0-rc.2'?'dispatch.isolated':'dispatch.permissions')}</p>}
        {!page.online && <p>{t('dispatch.openMain')}</p>}
        <div className={styles.dispatchActions}>
          <Button size="sm" variant="primary" disabled={busy || !page.online || !page.rows.some(r => r.id === preview.id && r.state === 'review')} onClick={() => void perform({ op: 'confirm', id: preview.id, digest: preview.digest })}>{t('dispatch.confirm')}</Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform({ op: 'cancel', id: preview.id })}>{t('dispatch.edit')}</Button>
        </div>
      </div> : hasChatRequest ? null : selected && sessionId ? <div className={styles.dispatchForm}>
        <div className={styles.dispatchField}>
          <label className={styles.dispatchFieldLabel} htmlFor={`${uid}-executor`}>{t('dispatch.executor')}</label>
          <select id={`${uid}-executor`} value={selected} onChange={e => { setExecutor(e.target.value as Executor); setAccess('read-only'); setInclude(false); }}>
            {choices.map(c => <option key={c.executor} value={c.executor}>{executorNames[c.executor]}</option>)}
          </select>
        </div>
        {selected && selected!=='codex' && choices.find(c=>c.executor===selected)?.version==='0.3.0-rc.2' && <p>{t('dispatch.isolated')}</p>}
        {selected === 'codex' && (
          <Checkbox checked={access === 'workspace-write'} onChange={checked => setAccess(checked ? 'workspace-write' : 'read-only')} label={t('dispatch.workspace-write')} />
        )}
        <div className={styles.dispatchField}>
          <label className={styles.dispatchFieldLabel} htmlFor={`${uid}-directory`}>{t('dispatch.directory')}</label>
          <div className={styles.dispatchDirectory}>
            <Input
              id={`${uid}-directory`}
              className={styles.dispatchDirectoryInput}
              value={directory}
              placeholder={t('dispatch.directoryPlaceholder')}
              onChange={e => changeDirectory(e.target.value)}
            />
            {actions.pickDirectory && (
              <Button size="sm" variant="outline" className={styles.dispatchPick} icon={<IconFolderOpenOutlineRegular size={14} />}
                onClick={async () => { try { const path = await actions.pickDirectory?.(); if (path && alive.current) changeDirectory(path); } catch { setError('dispatch.error'); } }}>
                {t('dispatch.pick')}
              </Button>
            )}
          </div>
        </div>
        <div className={styles.dispatchField}>
          <label className={styles.dispatchFieldLabel} htmlFor={`${uid}-task`}>{t('dispatch.task')}</label>
          <textarea id={`${uid}-task`} aria-label={t('dispatch.task')} value={text} onChange={e => setText(e.target.value)} />
        </div>
        {bot.workInstructions && (
          <Checkbox checked={includeInstructions} onChange={setInclude} label={t('dispatch.include')} />
        )}
        {page.maxTaskChars && <small>{t('engine.charCount', { used, max: page.maxTaskChars })}</small>}
        {excess > 0 && <p role="alert" className={styles.warning}>{t('engine.overLimit', { count: excess })}</p>}
        <div className={styles.dispatchActions}>
          <Button size="sm" variant="primary" disabled={busy || !directory || !text.trim() || excess > 0} onClick={() => void perform({ op: 'prepare', sessionId, messageId, executor: selected, access: selected === 'codex' ? access : undefined, directory, text, includeInstructions })}>{t('dispatch.preview')}</Button>
        </div>
      </div> : <p className={styles.notice}>{t('dispatch.noConnection')}</p>)}
      {messageId ? cards.map(card) : <>
        {missing && <p role="status">{t('dispatch.originMissing')}</p>}
        {cards.filter(row => !finished(row)).map(card)}
        {(history.length > 0 || (page.taskCount ?? 0) > rows.length) && <details className={styles.dispatchHistory}>
          <summary>{t('dispatch.history', { count: history.length + Math.max(0, (page.taskCount ?? 0) - rows.length) })}</summary>
          {history.map(card)}
          {page.cursor && <Button size="sm" variant="outline" onClick={store.more}>{t('timeline.more')}</Button>}
        </details>}
      </>}
    </>}
  </section>;
}
