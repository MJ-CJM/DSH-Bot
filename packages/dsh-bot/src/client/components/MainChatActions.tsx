import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  Button,
  IconChevronDownOutlineRegular,
  IconDataOutlineRegular,
  IconPaperPlaneOutlineRegular,
  Menu,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { executorNames, type DispatchPage } from '../../shared/external-dispatch.js';
import { canQuote, quotationSource, type Quotation } from '../main-chat-draft.js';
import type { BotRecord } from '../../shared/schema.js';
import { mainChatState, useMainChatState } from '../main-chat-state.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { ExternalDispatchPanel, type DispatchActions } from './ExternalDispatch.js';
import { EngineDialog } from './MainChatEngine.js';
import { Modal } from './Modal.js';
import css from '../styles/main-chat.module.css?inline';
import styles from '../styles/main-chat.module.css';

type DialogState =
  | { kind: 'engine'; target?: 'dsh' | 'codex' }
  | { kind: 'task' }
  | { kind: 'quote'; target: string };

/** Single composer toolbar control: switches the main chat engine and opens task/quote actions without duplicating DSH's native '+' button. */
export function MainChatToolbarMenu({ bot, sessionId, actions, page: passedPage, onQuote, busy, t }: PropsLocale<'dsh-bot'> & {
  bot: BotRecord; sessionId: string; actions: DispatchActions; page?: DispatchPage; busy?: boolean; onQuote?(value: Quotation): void;
}) {
  useStyleSheet('bot-main-chat', css);
  const uid = useId();
  const store = mainChatState(actions, bot, sessionId);
  const state = useMainChatState(store);
  const page = passedPage ?? state.page;
  const failed = state.failed;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogState>();
  const [source, setSource] = useState<{ id: string; epoch: number }>(), [excerpt, setExcerpt] = useState('');

  const running = page?.rows.some(r => r.chatId && ['accepted', 'running', 'stopping'].includes(r.state));
  const currentEngine: 'dsh' | 'codex' = page?.preference ? 'codex' : 'dsh';
  const engineLabel = page ? (page.preference ? 'Codex' : 'DSH') : '…';
  const hasActions = !!bot.allowedExecutors?.length;
  const engineDisabled = !!busy || !!running || (!page && !failed);
  const candidates = page?.rows.filter(r => canQuote(r, bot, sessionId)) ?? [];
  const row = source && candidates.find(r => r.id === source.id && r.memoryEpoch === source.epoch);
  useEffect(() => source ? store.pin(`id:${source.id}`) : undefined, [source, store]);
  const quoteReady = dialog?.kind === 'quote' && !!onQuote && dialog.target === page?.chat?.id &&
    dialog.target === page.preference?.id && (!source || !!row);
  const closeQuote = useCallback(() => { setDialog(undefined); setSource(undefined); setExcerpt(''); }, []);
  useEffect(() => {
    if (dialog?.kind === 'quote' && !quoteReady) closeQuote();
  }, [dialog, quoteReady, closeQuote]);

  const trigger = (
    <Button
      ref={triggerRef}
      size="sm"
      variant="ghost"
      className={styles.engineTrigger}
      disabled={busy || (!hasActions && engineDisabled)}
      aria-label={t('engine.settings')}
      aria-description={engineLabel}
      aria-haspopup={hasActions ? 'menu' : 'dialog'}
      aria-expanded={hasActions ? menuOpen : undefined}
      title={t('engine.settings')}
      onClick={() => {
        if (hasActions) setMenuOpen(open => !open);
        else setDialog({ kind: 'engine' });
      }}
    >
      <IconDataOutlineRegular size={14} />
      <span>{engineLabel}</span>
      <IconChevronDownOutlineRegular size={12} />
    </Button>
  );

  const menuItems: MenuEntry[] = [
    { type: 'label', id: 'engine-section', text: t('engine.settings') },
    { id: 'engine:dsh', label: 'DSH', disabled: engineDisabled },
    { id: 'engine:codex', label: 'Codex', disabled: engineDisabled || (!bot.allowedExecutors?.includes('codex') && currentEngine !== 'codex') },
    { type: 'separator', id: 'actions-sep' },
    { id: 'task', label: t('engine.newTask'), disabled: !page?.enabled, icon: <IconPaperPlaneOutlineRegular size={14} /> },
    ...(onQuote && (candidates.length > 0 || page?.cursor) ? [{ id: 'quote', label: t('mainChat.receipt') }] : []),
  ];

  return <>
    {hasActions ? (
      <Menu
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        portal
        autoFocus
        side="top"
        selectedId={`engine:${currentEngine}`}
        className={styles.engineMenuAnchor}
        listClassName={styles.engineMenu}
        items={menuItems}
        anchor={trigger}
        onSelect={id => {
          // Let the native modal capture a stable return target before the menu unmounts.
          triggerRef.current?.focus();
          setMenuOpen(false);
          if (id === 'engine:dsh') setDialog({ kind: 'engine', target: 'dsh' });
          else if (id === 'engine:codex') setDialog({ kind: 'engine', target: 'codex' });
          else if (id === 'task' && page?.enabled) setDialog({ kind: 'task' });
          else if (id === 'quote' && page?.chat && onQuote) setDialog({ kind: 'quote', target: page.chat.id });
        }}
      />
    ) : trigger}

    {dialog?.kind === 'engine' && (
      <EngineDialog
        bot={bot}
        sessionId={sessionId}
        actions={actions}
        store={store}
        page={page}
        failed={failed}
        initialTarget={dialog.target}
        onClose={() => setDialog(undefined)}
        t={t}
      />
    )}

    {dialog?.kind === 'task' && (
      <Modal title={t('engine.newTask')} className={styles.taskDialog} onClose={() => setDialog(undefined)} t={t}>
        <div className={styles.dialogBody}>
          <ExternalDispatchPanel bot={bot} sessionId={sessionId} actions={actions} hideTitle onNavigate={() => setDialog(undefined)} t={t} />
        </div>
      </Modal>
    )}

    {quoteReady && (
      <Modal title={t('mainChat.receipt')} className={styles.engineDialog} onClose={closeQuote} t={t}>
        <div className={styles.dialogBody}>
          <div className={styles.field}>
            <label className={styles.fieldLabel} htmlFor={`${uid}-receipt`}>{t('mainChat.receipt')}</label>
            <select
              data-modal-autofocus
              id={`${uid}-receipt`}
              className={styles.select}
              value={source?.id ?? ''}
              onChange={e => {
                const selected = candidates.find(candidate => candidate.id === e.target.value);
                setSource(selected && { id: selected.id, epoch: selected.memoryEpoch });
                setExcerpt('');
              }}
            >
              <option value="">{t('mainChat.none')}</option>
              {candidates.map(r => (
                <option key={r.id} value={r.id}>{r.chatId ? t('mainChat.title') : executorNames[r.executor]} · {r.output?.slice(0, 64)}</option>
              ))}
            </select>
            {page?.cursor && <Button size="sm" variant="outline" onClick={store.more}>{t('timeline.more')}</Button>}
          </div>
          {row?.output && <>
            <p className={styles.hint}>{row.directory} → {bot.name} · Codex · {page.chat?.directory}</p>
            <pre className={styles.quotePreview}>{row.output}</pre>
            <div className={styles.field}>
              <label className={styles.fieldLabel} htmlFor={`${uid}-excerpt`}>{t('mainChat.excerpt')}</label>
              <textarea
                id={`${uid}-excerpt`}
                className={styles.textarea}
                value={excerpt}
                onChange={e => setExcerpt(e.target.value)}
              />
            </div>
          </>}
        </div>
        <footer className={styles.dialogFooter}>
          {row?.output && <Button size="sm" variant="outline" onClick={() => setExcerpt(row.output ?? '')}>{t('timeline.all')}</Button>}
          <Button size="sm" variant="outline" onClick={closeQuote}>{t('actions.cancel')}</Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!row?.output || !excerpt.trim() || !row.output.includes(excerpt)}
            onClick={() => {
              const latest = store.get().page;
              if (!row || latest?.chat?.id !== dialog.target || latest.preference?.id !== dialog.target) { closeQuote(); return; }
              const value = { id: row.id, excerpt };
              if (quotationSource(latest, bot, sessionId, value)?.memoryEpoch === row.memoryEpoch) onQuote?.(value);
              closeQuote();
            }}
          >
            {t('engine.attach')}
          </Button>
        </footer>
      </Modal>
    )}
  </>;
}
