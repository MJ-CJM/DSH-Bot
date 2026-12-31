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
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client';
import { EngineUsageDialog } from './EngineUsage.js';
import { AcpSwitch,type AcpChoice } from './AcpSwitch.js';
import { ComputerPanel } from './ComputerPanel.js';
import { EngineManager } from './EngineManager.js';
import { useSettingsNavigation,SettingsDrafts } from './SettingsNavigation.js';
import enginesStyle from '../styles/engines.module.css';
import { engineName,executorNames, type DispatchPage, type Executor } from '../../shared/external-dispatch.js';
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
  | { kind: 'engine'; target?: 'dsh' | Executor }
  | { kind:'manage'; initial?:string }
  | { kind:'acp'; entry:AcpChoice }
  | { kind: 'task' }
  | { kind: 'computer' }
  | { kind: 'usage' }
  | { kind: 'quote'; target: string };

/** Single composer toolbar control: switches the main chat engine and opens task/quote actions without duplicating DSH's native '+' button. */
export function MainChatToolbarMenu({ bot, sessionId, binding, actions, page: passedPage, onQuote, busy, t }: PropsLocale<'dsh-bot'> & {
  binding?: SessionBinding; bot: BotRecord; sessionId: string; actions: DispatchActions; page?: DispatchPage; busy?: boolean; onQuote?(value: Quotation): void;
}) {
  useStyleSheet('bot-main-chat', css);
  const uid = useId();
  const store = mainChatState(actions, bot, sessionId);
  const state = useMainChatState(store);
  const page = passedPage ?? state.page;
  const failed = state.failed;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const navigation=useSettingsNavigation(t);
  const [managing,setManaging]=useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<DialogState>();
  const [source, setSource] = useState<{ id: string; epoch: number }>(), [excerpt, setExcerpt] = useState('');

  const running = page?.rows.some(r => r.chatId && ['accepted', 'running', 'stopping'].includes(r.state));
  const currentEngine = page?.preference ? (page.preference.connectionId ?? page.preference.engine ?? 'codex') : 'dsh';
  const engineLabel = page ? (page.preference ? engineName(page.preference) : 'DSH') : '…';
  const hasActions = !!bot.allowedExecutors?.length;
  const engineDisabled = !!busy || !!running || (!page && !failed);
  // Both entry points open the same review; only its confirmation changes the binding.
  function openEngine(target: 'dsh' | Executor | AcpChoice) {
    if (engineDisabled) return;
    if (typeof target === 'string') setDialog({ kind: 'engine', target });
    else if (target.state === 'ready') setDialog({ kind: 'acp', entry: target });
    else setDialog({ kind: 'manage', initial: target.id });
  }
  const candidates = page?.rows.filter(r => canQuote(r, bot, sessionId)) ?? [];
  const row = source && candidates.find(r => r.id === source.id && r.memoryEpoch === source.epoch);
  useEffect(() => source ? store.pin(`id:${source.id}`) : undefined, [source, store]);
  const quoteReady = dialog?.kind === 'quote' && !!onQuote && dialog.target === page?.chat?.id &&
    dialog.target === page.preference?.id && (!source || !!row);
  const closeQuote = useCallback(() => { setDialog(undefined); setSource(undefined); setExcerpt(''); }, []);
  useEffect(() => {
    if (dialog?.kind === 'quote' && !quoteReady) closeQuote();
  }, [dialog, quoteReady, closeQuote]);

  const review = page?.sessionId === sessionId ? page.toolReview : undefined;
  const usageProps = { botName: bot.name, store, sessionId, page, binding, running, t };
  const [permit, setPermit] = useState<string>();
  const [sending, setSending] = useState(false);
  const [requestError, setRequestError] = useState(false);
  const decide = async (approve: boolean) => {
    if (!review || sending) return;
    setSending(true);
    setRequestError(false);
    try {
      await store.request(approve ? { op: 'confirm', id: review.id, digest: review.digest,
        allowReadOnly: permit === review.id ? true : undefined } : { op: 'cancel', id: review.id });
    } catch { setRequestError(true); store.refresh(); }
    finally { setSending(false); }
  };
  const trigger = (
    <Button
      ref={triggerRef}
      size="sm"
      variant="ghost"
      className={styles.engineTrigger}
      disabled={busy || (!hasActions && !actions.computer && engineDisabled)}
      aria-label={t('engine.settings')}
      aria-description={engineLabel}
      aria-haspopup="menu"
      aria-expanded={menuOpen}
      title={t('engine.settings')}
      onClick={() => setMenuOpen(open => !open)}
    >
      <IconDataOutlineRegular size={14} />
      <span>{engineLabel}</span>
      <IconChevronDownOutlineRegular size={12} />
    </Button>
  );

  const products = (page?.products??[]).filter(p=>p.status==='ready'||p.status==='identity'||p.engine===currentEngine||!actions.engines)
    .map(p=>({key:p.engine as string,label:executorNames[p.engine]+(p.status==='ready'||p.status==='identity'?'':` · ${t(`engine.product.${p.status}`)}`)}));
  const local=(page?.acp??[]).filter(p=>p.state==='ready'||p.id===currentEngine)
    .map(p=>({key:p.id,label:p.name+(p.state==='ready'?'':` · ${t('acp.recheck')}`)}));
  if(page?.preference?.engine==='acp'&&!local.some(p=>p.key===currentEngine))local.unshift({key:currentEngine,label:`${engineLabel} · ${t('acp.recheck')}`});
  const choices=[...products,...local];
  // Adding the built-in agy row must not displace the first saved ACP connection.
  const shortcutCount = products.some(item => item.key === 'antigravity') ? 4 : 3;
  const menuItems: MenuEntry[] = [
    { type: 'label', id: 'engine-section', text: t('engine.settings') },
    { id: 'engine:dsh', label: 'DSH', disabled: engineDisabled },
    { id: 'engine:codex', label: 'Codex', disabled: engineDisabled },
    ...choices.filter((item,index)=>item.key===currentEngine||index<shortcutCount).map(p=>({id:`engine:${p.key}`,label:p.label,disabled:engineDisabled})),
    ...(actions.engines?[{id:'manage',label:t(choices.length>shortcutCount?'acp.more':'acp.manage'),disabled:engineDisabled}]:[]),
    { id: 'usage', label: t('statistics.engines') },
    ...(page?.autoRead ? [{ id: 'revoke', label: t('dispatch.revokeRead') + ' · ' + page.autoRead.directory + ' · ' +
      new Date(page.autoRead.expires).toLocaleTimeString() }] : []),
    ...(actions.computer ? [{id:'computer',label:t('pc.assign')}] : []),
    ...(hasActions ? [
      { type: 'separator' as const, id: 'actions-sep' },
      { id: 'task', label: t('engine.newTask'), disabled: !page?.enabled, icon: <IconPaperPlaneOutlineRegular size={14} /> },
    ] : []),
    ...(onQuote && (candidates.length > 0 || page?.cursor) ? [{ id: 'quote', label: t('mainChat.receipt') }] : []),
  ];

  return <>
    {requestError && !review && <span role="alert">{t('dispatch.error')}</span>}
    {review && <Modal title={`${bot.name} ${t('dispatch.request')}`} t={t} busy={sending}
      className={styles.taskDialog} onClose={() => void decide(false)} closeLabel={t('dispatch.stop')}>
      <div className={styles.dialogBody}>
        <p>{t('dispatch.consent')}</p>
        <strong>{t(`dispatch.${review.access}`)}</strong>
        <div className={styles.reviewText}>{review.directory}</div>
        <pre className={styles.reviewText}>{review.text}</pre>
        <small>{t('dispatch.until')} {new Date(review.expires).toLocaleTimeString()}</small>
        {review.access === 'read-only' && <label><input type="checkbox" checked={permit === review.id}
          onChange={e => setPermit(e.target.checked ? review.id : undefined)} /> {t('dispatch.allowRead')}</label>}
        {requestError && <span role="alert">{t('dispatch.error')}</span>}
        <Button disabled={sending} onClick={() => void decide(true)}>{t('dispatch.confirm')}</Button>
      </div>
    </Modal>}
    {page?.timelineIssue && <details className={styles.sourcesDetails}>
      <summary>{t('summaryIssue.title')}</summary>
      <p>{t(`summaryIssue.${page.timelineIssue}`)} {t('summaryIssue.help')}</p>
    </details>}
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
          if (id === 'usage') { setDialog({ kind: 'usage' }); }
          else if (id === 'revoke') void store.request({ op: 'revokeReadOnly', sessionId }).catch(() => setRequestError(true));
          else if (id === 'engine:dsh') openEngine('dsh');
          else if (id === 'engine:codex') openEngine('codex');
          else if(id==='manage')setDialog({kind:'manage'});
          else if(id.startsWith('engine:acp')){
            const entry=page?.acp?.find(r=>`engine:${r.id}`===id);
            if (entry) openEngine(entry);
            else setDialog({kind:'manage'});
          }
          else if (id.startsWith('engine:')) {
            const product=page?.products?.find(p=>id===`engine:${p.engine}`);
            if(product)openEngine(product.engine);
          }
          else if(id==='computer'&&actions.computer)setDialog({kind:'computer'});
          else if (id === 'task' && hasActions && page?.enabled) setDialog({ kind: 'task' });
          else if (id === 'quote' && page?.chat && onQuote) setDialog({ kind: 'quote', target: page.chat.id });
        }}
      />

    {dialog?.kind==='computer'&&actions.computer&&<>
      <Modal title={t('pc.assign')} className={styles.taskDialog} t={t}
        onClose={()=>navigation.leave(()=>setDialog(undefined))}>
        <div className={styles.dialogBody}>
          <SettingsDrafts.Provider value={navigation.registry}>
            <ComputerPanel key={`${bot.id}:${bot.createdAt}`} bot={bot} request={actions.computer} t={t}/>
          </SettingsDrafts.Provider>
        </div>
      </Modal>
      {navigation.confirmation}
    </>}
    {dialog?.kind==='manage'&&actions.engines&&<>
      <Modal title={t('engine.settings')} className={enginesStyle.dialog} t={t} busy={managing}
        onClose={()=>navigation.leave(()=>{setDialog(undefined);void store.refresh();})}>
        <div className={enginesStyle.body}><SettingsDrafts.Provider value={navigation.registry}>
          <EngineManager request={actions.engines} initial={dialog.initial} t={t} onBusy={setManaging}
            picker={{ bot: bot.name, current: page && currentEngine, disabled: engineDisabled, onUse: openEngine }}/>
        </SettingsDrafts.Provider></div>
      </Modal>
      {navigation.confirmation}
    </>}
    {dialog?.kind==='acp'&&<AcpSwitch entry={dialog.entry} bot={bot} page={page} sessionId={sessionId} store={store} t={t} onClose={()=>setDialog(undefined)}/>}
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

    {dialog?.kind === 'usage' && <EngineUsageDialog key={sessionId} {...usageProps} onClose={() => setDialog(undefined)} />}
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
                <option key={r.id} value={r.id}>{r.chatId ? t('mainChat.title', { engine: engineName(r) }) : engineName(r)} · {r.output?.slice(0, 64)}</option>
              ))}
            </select>
            {page?.cursor && <Button size="sm" variant="outline" onClick={store.more}>{t('timeline.more')}</Button>}
          </div>
          {row?.output && <>
            <p className={styles.hint}>{row.directory} → {bot.name} · {engineLabel} · {page.chat?.directory}</p>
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
