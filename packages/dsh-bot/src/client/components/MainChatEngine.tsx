import { useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { DispatchPage } from '../../shared/external-dispatch.js';
import type { BotRecord } from '../../shared/schema.js';
import type { DispatchActions } from './ExternalDispatch.js';
import { Modal } from './Modal.js';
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
  const running = page?.rows.some(r => r.chatId && ['accepted','running','stopping'].includes(r.state));
  useStyleSheet('bot-main-chat', css);
  return <>
    <Button size="sm" variant="ghost" disabled={!!running || (!page && !failed)} aria-label={t('engine.settings')} title={t('engine.settings')}
      onClick={() => setOpen(true)}>{page ? (page.preference ? 'Codex' : 'DSH') : '…'} ▾</Button>
    {open && <EngineDialog {...props} store={store} page={page} failed={failed} onClose={() => setOpen(false)} />}
  </>;
}
function EngineDialog({ bot, sessionId, actions, store, page, failed, onClose, t }: Props & {
  store: MainChatState; page?: DispatchPage; failed?: boolean; onClose(): void;
}) {
  const [target, setTarget] = useState(page?.preference ? 'codex' : 'dsh');
  const [directory, setDirectory] = useState(page?.preference?.directory ?? bot.defaultCwd ?? '');
  const [write, setWrite] = useState(page?.chat?.access === 'workspace-write');
  const [role, setRole] = useState(page?.chat?.includeRole ?? false);
  const [work, setWork] = useState(page?.chat?.includeInstructions ?? false);
  const [inspection, setInspection] = useState<DispatchPage['inspection']>();
  const [revision] = useState(bot.updatedAt);
  const [previous] = useState(page?.preference?.id);
  const [busy, setBusy] = useState(false), [error, setError] = useState(false);
  const lock = useRef(false);
  const codexAvailable = !!page?.chatAvailable && bot.allowedExecutors?.includes('codex');
  const changeDirectory = (value: string) => { setDirectory(value); setInspection(undefined); setError(false); };
  async function apply() {
    if (lock.current || !page || bot.updatedAt !== revision || (target === 'codex' && !codexAvailable)) return;
    lock.current = true; setBusy(true); setError(false);
    try {
      if (target === 'dsh') {
        if (page.preference?.id !== previous) throw new Error('Binding changed');
        if (previous) await store.request({ op: 'closeChat', sessionId, chatId: previous });
        onClose();
      } else if (!inspection) {
        const result = await store.request({ op: 'inspectChat', sessionId, directory });
        if (!result.inspection) throw new Error('Missing Codex inspection');
        setInspection(result.inspection);
      } else {
        await store.request({ op: 'openChat', sessionId, directory: inspection.directory, access: write ? 'workspace-write' : 'read-only',
          includeRole: role, includeInstructions: work, expectedBotRevision: revision, expectedAccount: inspection.account,
          expectedModel: inspection.model, inspectionId: inspection.inspectionId, replaceChatId: previous });
        onClose();
      }
    } catch { setError(true); setInspection(undefined); }
    finally { lock.current = false; setBusy(false); }
  }
  return <Modal title={t('engine.settings')} onClose={onClose} busy={busy} t={t}>
    <div className={styles.settings}>
      <label>{t('engine.settings')}<select disabled={busy} value={target} onChange={e => { setTarget(e.target.value); setError(false); }}>
        <option value="dsh">DSH</option><option value="codex" disabled={!codexAvailable}>Codex</option>
      </select></label>
      {target === 'codex' && <>
        <div className={styles.project}><label>{t('dispatch.directory')}<input value={directory} disabled={busy} onChange={e => changeDirectory(e.target.value)} /></label>
          {actions.pickDirectory && <Button size="sm" disabled={busy} onClick={async () => {
            try { const path = await actions.pickDirectory?.(); if (path) changeDirectory(path); } catch { setError(true); }
          }}>{t('dispatch.pick')}</Button>}</div>
        <label className={styles.choice}><input type="checkbox" disabled={busy} checked={write} onChange={e => setWrite(e.target.checked)} />{t('engine.write')}</label>
        <p className={styles.hint}>{t('engine.boundary')}</p>
        <p>{t('engine.identity', { name: bot.name })}</p>
        {bot.persona.prefix && <label className={styles.choice}><input type="checkbox" disabled={busy} checked={role} onChange={e => setRole(e.target.checked)} />{t('mainChat.role')}</label>}
        {role && <pre className={styles.excerpt}>{bot.persona.prefix}</pre>}
        {bot.workInstructions && <label className={styles.choice}><input type="checkbox" disabled={busy} checked={work} onChange={e => setWork(e.target.checked)} />{t('dispatch.include')}</label>}
        {work && <pre className={styles.excerpt}>{bot.workInstructions}</pre>}
        {inspection && <div className={styles.connection}><strong>{inspection.account}</strong><span>{inspection.model}</span><code>{inspection.directory}</code>
          {!!inspection.sources.length && <details><summary>{t('mainChat.permissions')}</summary>{inspection.sources.map(source => <div key={source}>{source}</div>)}</details>}</div>}
      </>}
      {target === 'dsh' && <p className={styles.hint}>{t('engine.dsh')}</p>}
      {(error || failed || revision !== bot.updatedAt) && <p role="alert">{t('engine.bindError')}</p>}
      <Button disabled={busy || !page || revision !== bot.updatedAt || (target === 'codex' && (!directory.trim() || !codexAvailable))}
        onClick={() => void apply()}>{t(target === 'codex' ? inspection ? 'engine.useCodex' : 'engine.verify' : 'engine.useDsh')}</Button>
    </div>
  </Modal>;
}
