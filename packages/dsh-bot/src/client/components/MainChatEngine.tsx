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
import { dispatchIntro, remainingTaskChars, type DispatchPage } from '../../shared/external-dispatch.js';
import type { BotRecord } from '../../shared/schema.js';
import type { DispatchActions } from './ExternalDispatch.js';
import { codexSetupError } from '../main-chat-draft.js';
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
  const running = page?.rows.some(r => r.chatId && ['accepted', 'running', 'stopping'].includes(r.state));
  useStyleSheet('bot-main-chat', css);
  return <>
    <Button
      size="sm"
      variant="ghost"
      className={styles.engineTrigger}
      disabled={!!running || (!page && !failed)}
      aria-label={t('engine.settings')}
      aria-description={page ? (page.preference ? 'Codex' : 'DSH') : undefined}
      aria-haspopup="dialog"
      title={t('engine.settings')}
      onClick={() => setOpen(true)}
    >
      <IconDataOutlineRegular size={14} />
      <span>{page ? (page.preference ? 'Codex' : 'DSH') : '…'}</span>
      <IconChevronDownOutlineRegular size={12} />
    </Button>
    {open && <EngineDialog {...props} store={store} page={page} failed={failed} onClose={() => setOpen(false)} />}
  </>;
}

export function EngineDialog({ bot, sessionId, actions, store, page, failed, initialTarget, onClose, t }: Props & {
  store: MainChatState; page?: DispatchPage; failed?: boolean; initialTarget?: 'dsh' | 'codex'; onClose(): void;
}) {
  useStyleSheet('bot-main-chat', css);
  const uid = useId();
  const codexAvailable = !!page?.chatAvailable && !!bot.allowedExecutors?.includes('codex');
  const unavailable = (connections: DispatchPage['connections'] = []) =>
    bot.allowedExecutors?.includes('codex') && connections.some(c => c.executor === 'codex' && c.status === 'absent')
      ? 'engine.codexMissing' : 'engine.codexUnavailable';
  const [selected, setTarget] = useState<'dsh' | 'codex'>(initialTarget ?? (page?.preference ? 'codex' : 'dsh'));
  // A disabled selected segment leaves no tabbable item in the native roving tablist.
  const target = codexAvailable ? selected : 'dsh';
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    body.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, []);
  const [directory, setDirectory] = useState(page?.preference?.directory ?? bot.defaultCwd ?? '');
  const [restart, setRestart] = useState(false);
  const [write, setWrite] = useState(page?.chat?.access === 'workspace-write');
  const [role, setRole] = useState(page?.chat?.includeRole ?? false);
  const [work, setWork] = useState(page?.chat?.includeInstructions ?? false);
  const [inspection, setInspection] = useState<DispatchPage['inspection']>();
  const [revision] = useState(bot.updatedAt);
  const [previous] = useState(page?.preference?.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'engine.bindError' | 'engine.contextTooLong' |
    ReturnType<typeof unavailable> | ReturnType<typeof codexSetupError>>();
  const lock = useRef(false);
  const stale = revision !== bot.updatedAt || previous !== page?.preference?.id;
  const current = page?.chat;
  const unchanged = !restart && !!current && current.id === previous && current.directory === directory &&
    (current.access === 'workspace-write') === write && role === current.includeRole && work === current.includeInstructions;
  const room = page?.maxTaskChars === undefined ? undefined : unchanged ? current?.remainingTaskChars :
    remainingTaskChars(page.maxTaskChars, dispatchIntro(bot, true, role, work));
  const tooLong = !unchanged && room === 0;
  const summary = unchanged ? current : inspection;
  function changeDirectory(value: string) {
    if (value === directory) return;
    // A new project always starts read-only and does not inherit the previous sharing choices.
    setRestart(false); setWrite(false); setRole(false); setWork(false);
    setDirectory(value); setInspection(undefined); setError(undefined);
  }

  async function probe() {
    if (lock.current || stale) return;
    lock.current = true; setBusy(true); setError(undefined); setInspection(undefined);
    try {
      const result = await store.request({ op: 'refreshConnections' });
      if (result.chatAvailable) setTarget('codex');
      else setError(unavailable(result.connections));
    } catch (reason) { setError(codexSetupError(reason) ?? 'engine.bindError'); }
    finally { lock.current = false; setBusy(false); }
  }

  async function apply() {
    if (lock.current || !page || stale || failed || (target === 'codex' && (!codexAvailable || tooLong))) return;
    lock.current = true; setBusy(true); setError(undefined);
    try {
      if (target === 'dsh') {
        if (previous) await store.request({ op: 'closeChat', sessionId, chatId: previous });
        onClose();
      } else if (unchanged) {
        onClose();
      } else if (!inspection) {
        const result = await store.request({ op: 'inspectChat', sessionId, directory });
        if (!result.inspection || result.preference?.id !== previous) throw new Error('Binding changed');
        setInspection(result.inspection);
      } else {
        await store.request({
          op: 'openChat', sessionId, directory: inspection.directory, access: write ? 'workspace-write' : 'read-only',
          includeRole: role, includeInstructions: work, expectedBotRevision: revision, expectedAccount: inspection.account,
          expectedModel: inspection.model, inspectionId: inspection.inspectionId, replaceChatId: previous, ...(restart ? { restart: true } : {}),
        });
        onClose();
      }
    } catch (reason) {
      setError(codexSetupError(reason) ?? (hasOperationCode(reason, 'message-too-large') ? 'engine.contextTooLong' : 'engine.bindError'));
      setInspection(undefined);
    }
    finally { lock.current = false; setBusy(false); }
  }

  return <Modal title={t('engine.settings')} className={styles.engineDialog} onClose={onClose} busy={busy} t={t}>
    <div className={styles.dialogBody} ref={body}>
      <SegmentedControl
        id={`${uid}-engine`}
        label={t('engine.settings')}
        value={target}
        disabled={busy}
        className={styles.engineSegment}
        options={[
          { value: 'dsh', label: 'DSH' },
          { value: 'codex', label: 'Codex', disabled: !codexAvailable, title: !codexAvailable ? t(unavailable(page?.connections)) : undefined },
        ]}
        onChange={next => { setTarget(next); setError(undefined); }}
      />
      <div role="tabpanel" id={`${uid}-engine-codex-panel`} aria-labelledby={`${uid}-engine-codex`}
        hidden={target !== 'codex'} className={styles.enginePanel}>
        {target === 'codex' && <>
          <section className={styles.groupCard}>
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
                      setBusy(true);
                      try { const path = await actions.pickDirectory?.(); if (path) changeDirectory(path); }
                      catch { setError('engine.bindError'); }
                      finally { setBusy(false); }
                    }}
                  >
                    {t('dispatch.pick')}
                  </Button>
                )}
              </div>
            </div>
            <div className={styles.optionBlock}>
              <Checkbox checked={write} disabled={busy} onChange={setWrite} label={t('engine.write')} />
              <p className={styles.choiceHint}>{t('engine.boundary')}</p>
            </div>
          </section>

          <section className={styles.groupCard}>
            <h3 className={styles.sectionTitle}>{t('engine.contextSection')}</h3>
            <p className={styles.sectionNote}>{t('engine.identity', { name: bot.name })}</p>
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
            {tooLong ? <p role="alert" className={styles.errorBanner}>{t('engine.contextTooLong')}</p> :
              room !== undefined && <p className={styles.sectionNote}>{t('engine.room', { count: room })}</p>}
          </section>

          {!!current && !unchanged && <p className={styles.sectionNote}>
            {t('engine.newContext')} {current.directory} · {t(current.access === 'workspace-write' ? 'engine.canWrite' : 'engine.readOnly')} → {directory} · {t(write ? 'engine.canWrite' : 'engine.readOnly')}
          </p>}
          {summary && (
            <section className={styles.connectionCard}>
              <div className={styles.connectionHeader}>
                <StateDot state="done" />
                <span>{t(unchanged ? 'engine.currentConnection' : 'engine.connectionVerified')}</span>
              </div>
              <dl className={styles.metaGrid}>
                <dt>{t('engine.account')}</dt><dd>{summary.account}</dd>
                <dt>{t('engine.model')}</dt><dd>{summary.model}</dd>
                <dt>{t('dispatch.directory')}</dt><dd><code>{summary.directory}</code></dd>
                <dt>{t('timeline.access')}</dt><dd>{t(write ? 'engine.canWrite' : 'engine.readOnly')}</dd>
              </dl>
              {unchanged && <Button size="sm" variant="outline" disabled={busy || stale} onClick={() => {
                setRestart(true); setInspection(undefined); setError(undefined);
              }}>{t('engine.restart')}</Button>}
              {!!summary.sources.length && (
                <details className={styles.sourcesDetails}>
                  <summary>{t('mainChat.permissions')}</summary>
                  <div className={styles.sourcesList}>
                    {summary.sources.map(source => <div key={source}>{source}</div>)}
                  </div>
                </details>
              )}
            </section>
          )}
        </>}
      </div>
      <div role="tabpanel" id={`${uid}-engine-dsh-panel`} aria-labelledby={`${uid}-engine-dsh`}
        hidden={target !== 'dsh'} className={styles.enginePanel}>
        <section className={styles.groupCard}>
          {!codexAvailable && (page?.preference || bot.allowedExecutors?.includes('codex')) && <>
            {!error && <p className={styles.sectionNote}>{t(unavailable(page?.connections))}</p>}
            {bot.allowedExecutors?.includes('codex') && <Button size="sm" variant="outline" disabled={busy || stale} onClick={() => void probe()}>
              {t('engine.probe')}
            </Button>}
          </>}
          <p className={styles.sectionNote}>{t('engine.dsh')}</p>
        </section>
      </div>
      {(error || failed || stale) && (
        <p role="alert" className={styles.errorBanner}>{t(error ?? 'engine.bindError')}</p>
      )}
    </div>
    <footer className={styles.dialogFooter}>
      <Button size="sm" variant="outline" disabled={busy} onClick={onClose}>{t('actions.cancel')}</Button>
      <Button
        size="sm"
        variant="primary"
        disabled={busy || failed || !page || stale || (target === 'codex' && (!directory.trim() || !codexAvailable || tooLong))}
        onClick={() => void apply()}
      >
        {t(target === 'codex' ? unchanged ? 'engine.keepChat' : inspection ? 'engine.useCodex' : 'engine.verify' : 'engine.useDsh')}
      </Button>
    </footer>
  </Modal>;
}
