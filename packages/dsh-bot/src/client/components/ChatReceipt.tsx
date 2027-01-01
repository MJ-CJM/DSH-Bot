import { useEffect, useId, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { DispatchPage, DispatchRow } from '../../shared/external-dispatch.js';
import { executionAllowed, engineName, executorNames } from '../../shared/external-dispatch.js';
import type { BotRecord } from '../../shared/schema.js';
import type { DispatchActions } from './ExternalDispatch.js';
import { publishMainChatQuote } from '../main-chat-handoff.js';
import { mainChatState } from '../main-chat-state.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { Modal } from './Modal.js';
import styles from '../styles/main-chat-timeline.module.css';
import css from '../styles/main-chat-timeline.module.css?inline';

type Locale = PropsLocale<'dsh-bot'>;

function receiptState(row: DispatchRow, t: Locale['t']) {
  if (row.state === 'unknown' && row.resolvedAt !== undefined) return t('timeline.reconciled');
  // A returned answer is not proof that the work was successful or accepted.
  if (row.state === 'completed' || row.state === 'unknown' || !row.chatId) return t(`dispatch.${row.state}`);
  return t(`timeline.${row.state}`);
}

export function TimedStatus({ stage, slowStage, startedAt, t }: Locale & { stage: string; slowStage?: string; startedAt?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  const slow = slowStage && startedAt !== undefined && now - startedAt >= 15_000;
  return <span><span role="status">{slow ? slowStage : stage}</span>{startedAt !== undefined && <span aria-hidden="true"> · {t('timeline.elapsed',
    { seconds: Math.max(0, Math.floor((now - startedAt) / 1000)) })}</span>}</span>;
}

export function RunStatus({ row, t }: Locale & { row: DispatchRow }) {
  const live = ['running', 'accepted', 'stopping'].includes(row.state);
  const stage = row.state === 'running' && row.progress ? t(`timeline.${row.progress}`) :
    receiptState(row, t);
  return <TimedStatus stage={stage} startedAt={live ? row.createdAt : undefined} t={t} />;
}

/** A terminal command event is separate from the reply and from ephemeral progress. */
export function ExecutionDetails({ row, t, previewChars }: Locale & { row: DispatchRow; previewChars?: number }) {
  useStyleSheet('main-chat-timeline', css);
  const status = receiptState(row, t);
  const returned = row.state === 'completed';
  const result = !row.chatId && previewChars !== undefined ? row.output : undefined;
  const unconfirmed = row.state === 'unknown' && row.resolvedAt === undefined;
  const interrupted = row.state === 'failed' || row.state === 'stopped' || row.state === 'unknown';
  const commands = row.executor === 'codex' && row.chatId && row.turnId && (returned || interrupted) ? row.commandReceipt : undefined;
  const hasFailure = commands?.entries.some(event => event.status !== 'completed' || (event.exitCode ?? 0) !== 0);
  return <details className={styles.receipt} data-bot-receipt={row.state}>
    <summary>
      <span>{t('timeline.details')}</span>
      {returned && row.chatId && <> · {status}</>}
      {commands ? <> · {t(hasFailure ? 'receipt.commandFailure' : 'receipt.commands', { count: commands.entries.length })}</>
        : returned && row.output && <> · {t('receipt.textOnly')}</>}
      {result && previewChars !== undefined && <span className={styles.preview}>
        {t('dispatch.result')} · {result.slice(0, previewChars)}{result.length > previewChars && '…'}
      </span>}
    </summary>
    <dl>
      <dt>{t('receipt.source')}</dt><dd>{engineName(row)} · {t(row.chatId ? 'receipt.main' : 'receipt.task')}</dd>
      {row.materials && row.turnId && <>
        <dt>{t('materials.turn')}</dt><dd>
          {t('materials.used', { history: row.historyCount ?? 0, added: row.memoryCount ?? 0, received: row.materials.cumulative })}
          {row.materials.role && <div>{t('materials.role')}</div>}
          {row.materials.instructions && <div>{t('materials.instructions')}</div>}
          {!!row.materials.skills && <div>{t('materials.skills', { count: row.materials.skills })}</div>}
        </dd>
      </>}
      <dt>{t('timeline.state')}</dt><dd>{status}</dd>
      <dt>{t('statistics.usage')}</dt><dd>{row.usage ? `${row.usage.totalTokens.toLocaleString()} tok` : t('statistics.noUsage')}</dd>
      {row.usage && <>
        {row.usage.cacheUnreported ? <>
          <dt>{t('statistics.gross')}</dt><dd>{row.usage.totalTokens - row.usage.outputTokens}</dd>
        </> : <>
          <dt>{t('statistics.input')}</dt><dd>{row.usage.uncachedInputTokens}</dd>
          <dt>{t('statistics.read')}</dt><dd>{row.usage.cacheReadTokens}</dd>
          <dt>{t('statistics.write')}</dt><dd>{row.usage.cacheWriteTokens}</dd>
        </>}
        <dt>{t('statistics.output')}</dt><dd>{row.usage.outputTokens}</dd>
        {row.usage.reasoningTokens !== undefined && <><dt>{t('statistics.reasoning')}</dt><dd>{row.usage.reasoningTokens}</dd></>}
        {row.usage.contextUsed !== undefined && <><dt>{t('statistics.context')}</dt><dd>{row.usage.contextUsed}{row.usage.contextWindow ? ` / ${row.usage.contextWindow}` : ''}</dd></>}
      </>}
      <dt>{t('receipt.started')}</dt><dd>{new Date(row.createdAt).toLocaleString()}</dd>
      {row.chatId && /^(local|bundled):[0-9.]+:/.test(row.generation) && <><dt>{t('engine.source')}</dt>
        <dd>{row.executor!=='codex'?engineName(row):t(row.generation.startsWith('local:')?'engine.local':'engine.bundled')} · {row.generation.split(':')[1]}</dd></>}
      {row.engineModel && <><dt>{t('groups.model')}</dt><dd>{row.engineModel}</dd></>}
      <dt>{t('dispatch.directory')}</dt><dd>{row.directory}</dd>
      {row.access && <><dt>{t('timeline.access')}</dt><dd>{t(`dispatch.${row.access}`)}</dd></>}
    </dl>
    {interrupted && <p>{t(unconfirmed ? 'receipt.unknown' : 'receipt.interrupted')}</p>}
    {returned && !row.output && !row.chatId && <p>{t('timeline.unavailable')}</p>}
    {commands ? <div data-command-receipt="">
      <strong>{t('receipt.commandSource')}</strong>
      <ol>{commands.entries.map(event =>
        <li key={event.sequence}>
          {t(`receipt.command.${event.status}`)} · {event.exitCode === undefined
            ? t('receipt.exitUnknown') : t('receipt.exitCode', { code: event.exitCode })}
        </li>)}</ol>
      {commands.truncated && <p>{t('receipt.commandTruncated')}</p>}
      <p>{t('receipt.commandLimits')}</p>
    </div> : (returned || interrupted) && <p>{t('receipt.noEvidence')}</p>}
    {result && <pre className={styles.verbatim}>{result}</pre>}
  </details>;
}

interface Props extends Locale { bot: BotRecord; sessionId: string; page: DispatchPage; actions: DispatchActions }
export function QuoteResult({ bot, sessionId, page, actions, row, t, onAttached }: Props & {
  row: DispatchRow; onAttached?(): void;
}) {
  useStyleSheet('main-chat-timeline', css);
  const id = useId();
  const [selection, setSelection] = useState<{ target: string; excerpt: string; source: string }>();
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const target = page.preference ? page.chat?.id : 'dsh';
  const store = mainChatState(actions, bot, sessionId);
  const available = page.preference?.engine!=='acp'&&!!target && !page.historical && page.sessionId === sessionId && !!row.output &&
    row.state === 'completed' && executionAllowed(bot, row) &&
    (target !== 'dsh' || !!actions.insertQuote);
  useEffect(() => {
    if (!available || target !== selection?.target || row.id !== selection.source) setSelection(undefined);
  }, [target, available, row.id, selection]);
  if (!available || !target || !row.output) return null;
  const submit = async () => {
    if (!selection || busy || target !== selection.target || row.id !== selection.source) return;
    setBusy(true); setFailed(false);
    try {
      const fresh = await store.request({ op: 'list', visible: [`id:${row.id}`] });
      const excerpt = selection.excerpt;
      const source = fresh.rows.find(candidate => candidate.id === row.id);
      if (fresh.historical || fresh.sessionId !== sessionId || (fresh.preference ? fresh.chat?.id : 'dsh') !== target ||
          fresh.preference && fresh.preference.id !== target || !source || source.state !== 'completed' ||
          source.bot.botId !== bot.id || source.bot.botCreatedAt !== bot.createdAt || source.sessionId !== sessionId ||
          !excerpt.trim() || !source.output?.includes(excerpt) || source.memoryEpoch !== row.memoryEpoch) throw new Error('Stale receipt');
      const attached = target === 'dsh' ? actions.insertQuote?.(bot, sessionId, excerpt,
        { label: t('timeline.replyQuote', { engine: engineName(source) }) })
        : publishMainChatQuote(sessionId, target, { id: row.id, excerpt });
      if (!attached) throw new Error('Input unavailable');
      setSelection(undefined); onAttached?.();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <>
    <button type="button" className={styles.link} onClick={() => {
      setFailed(false); setSelection({ target, source: row.id, excerpt: '' });
    }}>{t('timeline.quote')}</button>
    {selection?.target === target && selection.source === row.id &&
      <Modal title={t('timeline.quote')} t={t} onClose={() => setSelection(undefined)} busy={busy} className={styles.previousDialog}>
        <div className={styles.previousBody}>
          <strong>{engineName(row)} · {row.directory} → {bot.name} · {target === 'dsh' ? 'DSH' : engineName(page.preference??{})}</strong>
          {page.chat && <span>{page.chat.account} · {page.chat.directory} · {t(`dispatch.${page.chat.access}`)}</span>}
          <p>{t(target !== 'dsh' ? 'timeline.attachNote' : actions.compactQuotes?.(sessionId) ? 'timeline.inspect' : 'timeline.legacyCopy')}</p>
          <pre className={styles.source}>{row.output}</pre>
          <label htmlFor={id}>{t('mainChat.excerpt')}</label>
          <textarea className={styles.excerpt} id={id} value={selection.excerpt} disabled={busy}
            onChange={e => setSelection({ ...selection, excerpt: e.target.value })} />
          {failed && <p role="alert">{t('timeline.changed')}</p>}
          <div className={styles.controls}>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setSelection({ ...selection, excerpt: row.output ?? '' })}>
              {t('timeline.all')}</Button>
            <Button size="sm" variant="primary" disabled={busy || !selection.excerpt.trim() || !row.output.includes(selection.excerpt)}
              onClick={() => void submit()}>{t(target === 'dsh' ? 'timeline.toDraft' : 'engine.attach')}</Button>
          </div>
        </div>
      </Modal>}
  </>;
}

export function Recovery({ bot, sessionId, page, actions, t }: Props) {
  useStyleSheet('main-chat-timeline', css);
  const [review, setReview] = useState<string>();
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const store = mainChatState(actions, bot, sessionId);
  const pending = page.unresolved ?? [];
  const row = pending.find(item => item.id === review);
  if (!pending.length || page.historical) return null;
  const resolve = async () => {
    if (!row || busy) return;
    setBusy(true);
    try { await store.request({ op: 'resolveUnknown', id: row.id }); setReview(undefined); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <div className={styles.recovery}>
    {pending.map(item => <button className={styles.link} key={item.id} type="button" onClick={() => {
      setReview(item.id); setFailed(false);
    }}>{t('timeline.checkOrphan')} · {executorNames[item.executor]} · {item.directory}</button>)}
    {row && <Modal title={t('timeline.checkOrphan')} t={t} onClose={() => setReview(undefined)} busy={busy}>
      <div className={styles.previousBody}>
        <strong>{engineName(row)} · {new Date(row.createdAt).toLocaleString()}</strong>
        <code>{row.directory}</code>
        <p>{t('timeline.orphanRisk')}</p>
        {failed && <p role="alert">{t('timeline.changed')}</p>}
        <div className={styles.controls}>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => setReview(undefined)}>{t('actions.cancel')}</Button>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void resolve()}>{t('timeline.orphanResolve')}</Button>
        </div>
      </div>
    </Modal>}
  </div>;
}

export function RememberReply({ bot, sessionId, page, actions, row, t }: Props & { row: DispatchRow }) {
  const [value, edit] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [restricted, setRestricted] = useState(false);
  const [independent, setIndependent] = useState(false);
  const [failed, setFailed] = useState(false);
  const store = mainChatState(actions, bot, sessionId);
  const eligible = page.features?.memorySuggestions !== false && page.enabled && !page.historical && bot.memory.enabled && !bot.tools.deny.includes('bot_memory_save') &&
    row.state === 'completed' && !!row.output && !!row.chatId && !row.group && row.sessionId === sessionId;
  useEffect(() => { if (!eligible) edit(undefined); }, [eligible]);
  if (!eligible) return null;
  const save = async () => {
    if (busy || !value?.trim()) return;
    setBusy(true); setFailed(false);
    try {
      const result = await store.request({ op: 'rememberChat', ...(independent ? { independent: true as const } : {}), sessionId, id: row.id, epoch: row.memoryEpoch, content: value });
      if (result.memoryRestricted) { setRestricted(true); return; }
      if (!result.savedMemory) throw new Error('Memory unavailable');
      setSaved(true); edit(undefined);
    } catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <>
    <button type="button" disabled={saved} onClick={() => { setFailed(false); setRestricted(false); setIndependent(false); edit(row.output); }}>
      {t(saved ? 'memory.saved' : 'materials.remember')}
    </button>
    {value !== undefined && <Modal title={t('materials.remember')} t={t} busy={busy} onClose={() => edit(undefined)} className={styles.previousDialog}>
      <div className={styles.previousBody}>
        <strong>{bot.name} · {engineName(row)}</strong>
        <p>{t(independent ? 'materials.independentHint' : restricted ? 'materials.restrictedNote' : 'materials.saveHint')}</p>
        <textarea aria-label={t('materials.remember')} className={styles.excerpt} disabled={busy || restricted} value={value}
          onChange={event => edit(event.target.value)} />
        {failed && <p role="alert">{t('memory.saveError')}</p>}
        <div className={styles.controls}>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => edit(undefined)}>{t('actions.cancel')}</Button>
          {restricted ? <Button size="sm" variant="primary" onClick={() => {
            edit(''); setIndependent(true); setRestricted(false);
          }}>{t('materials.newNote')}</Button> :
          <Button size="sm" variant="primary" disabled={busy || !value.trim() || new TextEncoder().encode(value.trim()).length > 2048}
            onClick={() => void save()}>{t(independent ? 'materials.saveNote' : 'memory.save')}</Button>}
        </div>
      </div>
    </Modal>}
  </>;
}
