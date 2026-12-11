import { useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { DispatchPage } from '../../shared/external-dispatch.js';
import type { BotRecord } from '../../shared/schema.js';
import { Modal } from './Modal.js';
import { ExternalDispatchPanel, type DispatchActions } from './ExternalDispatch.js';
import styles from '../styles/main-chat.module.css';

export interface Quotation { id: string; excerpt: string }
export function MainChatActions({ bot, sessionId, actions, page, onQuote, t }: PropsLocale<'dsh-bot'> & {
  bot: BotRecord; sessionId: string; actions: DispatchActions; page?: DispatchPage; onQuote?(value: Quotation): void;
}) {
  const [mode, setMode] = useState<'menu' | 'task' | 'quote'>();
  const [source, setSource] = useState(''), [excerpt, setExcerpt] = useState('');
  const candidates = page?.rows.filter(r => !r.chatId && r.state === 'completed' && r.output) ?? [];
  const row = candidates.find(r => r.id === source);
  return <>
    <Button size="sm" variant="ghost" aria-label={t('engine.actions')} title={t('engine.actions')} onClick={() => setMode('menu')}>＋</Button>
    {mode && <Modal title={t(mode === 'task' ? 'engine.newTask' : mode === 'quote' ? 'mainChat.receipt' : 'engine.actions')} onClose={() => setMode(undefined)} t={t}>
      {mode === 'menu' && <div className={styles.toolbar}><Button onClick={() => setMode('task')}>{t('engine.newTask')}</Button>
        {onQuote && candidates.length > 0 && <Button onClick={() => setMode('quote')}>{t('mainChat.receipt')}</Button>}</div>}
      {mode === 'task' && <ExternalDispatchPanel bot={bot} sessionId={sessionId} actions={actions} t={t}/>}
      {mode === 'quote' && <div className={styles.settings}>
        <label>{t('mainChat.receipt')}<select value={source} onChange={e => { setSource(e.target.value); setExcerpt(''); }}>
          <option value="">{t('mainChat.none')}</option>{candidates.map(r => <option key={r.id} value={r.id}>{r.executor} · {r.output?.slice(0,64)}</option>)}</select></label>
        {row?.output && <><pre className={styles.excerpt}>{row.output}</pre><label>{t('mainChat.excerpt')}<textarea value={excerpt} onChange={e => setExcerpt(e.target.value)} /></label></>}
        <Button disabled={!row?.output || !excerpt.trim() || !row.output.includes(excerpt)} onClick={() => {
          if (!row?.output?.includes(excerpt)) return;
          onQuote?.({id: row.id, excerpt}); setMode(undefined); setSource(''); setExcerpt('');
        }}>{t('engine.attach')}</Button>
      </div>}
    </Modal>}
  </>;
}
