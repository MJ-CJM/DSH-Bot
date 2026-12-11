import { useEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { executorNames, type DispatchAccess, type DispatchOperation, type DispatchPage, type Executor } from '../../shared/external-dispatch.js';
import type { BotKey } from '../../shared/identity.js';
import type { BotRecord } from '../../shared/schema.js';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/bot-panel.module.css?inline';
import styles from '../styles/bot-panel.module.css';

export interface DispatchActions {
  request(owner: BotKey, operation: DispatchOperation): Promise<DispatchPage>;
  allow(bot: BotRecord, allowed: Executor[]): Promise<void>;
  pickDirectory?: () => Promise<string | null>;
  watch(refresh: () => Promise<void>): () => void;
}

export function ExternalDispatchPanel({ bot, actions, settings, sessionId, initialTask, messageId, t }: PropsLocale<'dsh-bot'> & {
  messageId?: string; initialTask?: string; bot: BotRecord; actions: DispatchActions; settings?: boolean; sessionId?: string;
}) {
  useStyleSheet('bot-panel', css);
  const [page, setPage] = useState<DispatchPage>();
  const [preview, setPreview] = useState<DispatchPage['preview']>();
  const [executor, setExecutor] = useState<Executor>();
  const [directory, setDirectory] = useState(bot.defaultCwd ?? ''), [text, setText] = useState(initialTask ?? '');
  const [access, setAccess] = useState<DispatchAccess>('read-only');
  const [includeInstructions, setInclude] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const alive = useRef(false), version = useRef(0);
  const { id: botId, createdAt: botCreatedAt } = bot;
  const owner = { botId, botCreatedAt };
  const rows = (page?.rows ?? []).filter(row => !row.chatId && (!messageId || row.messageId === messageId));
  const hasChatRequest = !!messageId && rows.some(row => !['expired', 'stopped', 'failed'].includes(row.state));
  const track = !settings && (!!preview || rows.some(row => ['running', 'accepted', 'stopping'].includes(row.state)));
  useEffect(() => {
    alive.current = true;
    const refresh = async () => {
      const token = version.current;
      try {
        const value = await actions.request({ botId, botCreatedAt }, { op: 'list' });
        if (alive.current && version.current === token) setPage(value);
      } catch { if (alive.current && version.current === token) setError(true); }
    };
    void refresh();
    const stop = track && actions.watch(refresh);
    return () => { alive.current = false; version.current++; if (stop) stop(); };
  }, [actions, botId, botCreatedAt, track]);
  async function perform(operation: DispatchOperation) {
    setBusy(true); setError(false); version.current++;
    try {
      const value = await actions.request(owner, operation);
      if (alive.current) { setPage(value); setPreview(value.preview); if (operation.op === 'confirm') { setText(''); setAccess('read-only'); } }
    } catch { if (alive.current) setError(true); }
    finally { if (alive.current) setBusy(false); }
  }
  const allowed = bot.allowedExecutors ?? [];
  if (!page) return error ? <p role="alert">{t('dispatch.error')}</p> : null;
  if (!settings && ((!page.enabled && !page.rows.length) || page.sessionId !== sessionId)) return null;
  if (messageId && !rows.length && (!page.enabled || !allowed.includes('codex'))) return null;
  const choices = page.connections.filter(c => (!messageId || c.executor === 'codex') && c.status === 'verified' && allowed.includes(c.executor));
  const selected = choices.find(c => c.executor === executor)?.executor ?? choices[0]?.executor;
  return <section data-dispatch-message={messageId} aria-label={t('dispatch.title')} className={styles.section}>
    <h3>{t(settings ? 'dispatch.settings' : 'dispatch.title')}</h3>
    {error && <p role="alert">{t('dispatch.error')}</p>}
    {settings ? <>
      {!page.enabled && <p>{t('dispatch.disabled')}</p>}
      {page.connections.map(c => <div key={c.executor}><label>
        <input type="checkbox" checked={allowed.includes(c.executor)} disabled={busy || (!allowed.includes(c.executor) && (!page.enabled || c.status !== 'verified'))}
          onChange={async event => {
            const next = event.target.checked ? [...allowed, c.executor] : allowed.filter(id => id !== c.executor);
            setBusy(true); setError(false);
            try { await actions.allow(bot, next); } catch { if (alive.current) setError(true); }
            finally { if (alive.current) setBusy(false); }
          }} /> {executorNames[c.executor]} · {t(`dispatch.${c.status}`)}
      </label></div>)}
    </> : <>
      {page.enabled && (preview ? <div className={styles.dispatchCard}>
        <strong>{executorNames[preview.executor]}</strong> <code>{preview.directory}</code>
        {preview.version && <p>{t('dispatch.binding', { version: preview.version, mode: preview.mode ?? '' })}{preview.model && ' · ' + preview.model}</p>}
        {preview.access && <p>{t(`dispatch.${preview.access}`)}</p>}
        <pre className={styles.persona}>{preview.text}</pre>{!preview.access && <p>{t('dispatch.permissions')}</p>}
        {!page.online && <p>{t('dispatch.openMain')}</p>}
        <Button disabled={busy || !page.online || !page.rows.some(r => r.id === preview.id && r.state === 'review')} onClick={() => void perform({ op: 'confirm', id: preview.id, digest: preview.digest })}>{t('dispatch.confirm')}</Button>
        <Button disabled={busy} onClick={() => void perform({ op: 'cancel', id: preview.id })}>{t('dispatch.edit')}</Button>
      </div> : hasChatRequest ? null : selected && sessionId ? <div className={styles.dispatchForm}>
        <label>{t('dispatch.executor')} <select value={selected} onChange={e => setExecutor(e.target.value as Executor)}>
          {choices.map(c => <option key={c.executor} value={c.executor}>{executorNames[c.executor]}</option>)}</select></label>
        {selected === 'codex' && <label><input type="checkbox" checked={access === 'workspace-write'} onChange={e => setAccess(e.target.checked ? 'workspace-write' : 'read-only')} /> {t('dispatch.workspace-write')}</label>}
        <div className={styles.dispatchDirectory}><label>{t('dispatch.directory')} <input value={directory} onChange={e => setDirectory(e.target.value)} /></label>
          {actions.pickDirectory && <Button onClick={async () => { try { const path = await actions.pickDirectory?.(); if (path && alive.current) setDirectory(path); } catch { setError(true); } }}>{t('dispatch.pick')}</Button>}</div>
        <div><label>{t('dispatch.task')} <textarea aria-label={t('dispatch.task')} value={text} onChange={e => setText(e.target.value)} /></label></div>
        {bot.workInstructions && <label><input type="checkbox" checked={includeInstructions} onChange={e => setInclude(e.target.checked)} /> {t('dispatch.include')}</label>}
        <Button disabled={busy || !directory || !text.trim()} onClick={() => void perform({ op: 'prepare', sessionId, messageId, executor: selected, access: selected === 'codex' ? access : undefined, directory, text, includeInstructions })}>{t('dispatch.preview')}</Button>
      </div> : <p>{t('dispatch.noConnection')}</p>)}
      {rows.filter(row => row.id !== preview?.id || row.state !== 'review').map(row => <article className={styles.dispatchCard} key={row.id}>
        <strong>{executorNames[row.executor]} · {t(`dispatch.${row.state}`)}</strong><div><code>{row.directory}</code></div>
        {row.access && <div>{t(`dispatch.${row.access}`)}</div>}
        {row.output && <details><summary>{t('dispatch.result')} · {row.output.slice(0, page.previewChars)}{row.output.length > page.previewChars && '…'}</summary><pre className={styles.persona}>{row.output}</pre></details>}
        {row.state === 'review' && page.enabled && <Button disabled={busy} onClick={() => void perform({op:'review', id:row.id})}>{t('dispatch.preview')}</Button>}
        {['review','expired','accepted','running'].includes(row.state) && <Button disabled={busy} onClick={() => void perform({ op: 'cancel', id: row.id })}>{t('dispatch.stop')}</Button>}
      </article>)}
    </>}
  </section>;
}
