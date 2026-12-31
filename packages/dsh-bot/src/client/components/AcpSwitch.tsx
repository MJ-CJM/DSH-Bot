import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { DispatchPage } from '../../shared/external-dispatch.js';
import type { MainChatState } from '../main-chat-state.js';
import { acpSelection, engineDirectory } from '../engine-defaults.js';
import type { BotRecord } from '../../shared/schema.js';
import { Modal } from './Modal.js';
import { HistorySelection } from './HistorySelection.js';
import styles from '../styles/main-chat.module.css';

export type AcpChoice = NonNullable<DispatchPage['acp']>[number];

// Catalog rows describe connections, while preferences bind one exact model revision.
export function selectedAcp(page?: DispatchPage) {
  const p = page?.preference;
  if (p?.engine !== 'acp' || !p.runtimeFingerprint) return;
  return page?.acp?.find(c => c.id === p.connectionId && c.state === 'ready' &&
    (c.live ? c.live.models.some(m => m.option === p.runtimeFingerprint) : c.option === p.runtimeFingerprint));
}

export function AcpSwitch({
  entry,
  bot,
  sessionId,
  store,
  page,
  onClose,
  t,
}: PropsLocale<'dsh-bot'> & {
  entry: AcpChoice;
  bot: BotRecord;
  sessionId: string;
  store: MainChatState;
  page?: DispatchPage;
  onClose(): void;
}) {
  const [previous] = useState(page?.preference?.id);
  const [revision] = useState(bot.updatedAt);
  const [directory, setDirectory] = useState(() => engineDirectory(page, bot.defaultCwd));
  const sessionDirectory = page?.chatDirectory || bot.defaultCwd;
  const [preview, setPreview] = useState<DispatchPage['inspection']>();
  const [initial] = useState(() => acpSelection(page, entry));
  const [option, setOption] = useState(initial.option);
  const live = !!entry.live;
  const dynamic = live && page?.features?.dynamicMemory !== false;
  const [oneTurn, setOneTurn] = useState(false);
  const [memories, setMemories] = useState<string[]>([]);
  const context = preview?.context;
  const selectedSize = context?.memories.reduce((n, m) =>
    n + (memories.includes(m.key) ? [...m.text].length : 0), 0) ?? 0;
  const reuse = !!page?.engineDefaults && (!page.chat || page.preference?.connectionId !== entry.id);
  const [role, setRole] = useState(!reuse && !!entry.live && !page?.preference?.roleDisabled && !!bot.persona.prefix);
  const [work, setWork] = useState(!reuse && !!entry.live && !page?.preference?.instructionsDisabled && !!bot.workInstructions);
  const [history, setHistory] = useState<string[]>([]);
  const [failed, fail] = useState(false);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const offered = page?.acp?.find(c => c.id === entry.id);
  const withdrawn = offered?.state !== 'ready' ||
    (!!option && (offered.live ? !offered.live.models.some(m => m.option === option) : offered.option !== option));
  const invalid = previous !== page?.preference?.id || revision !== bot.updatedAt || withdrawn;
  const selectedModel = entry.live ? entry.live.models.find(m => m.option === option)?.id : entry.model;
  useEffect(() => {
    let active = true;
    fail(false);
    setPreview(undefined);
    setMemories([]);
    setHistory([]);
    if (!option || invalid) return;
    const inspect = async () => {
      if (!directory) throw Error();
      const result = await store.request({
        op: 'inspectChat',
        engine: 'acp',
        source: 'local',
        option,
        ...(live ? { withContext: true } : {}),
        sessionId,
        directory,
      });
      if (!result.inspection || result.inspection.runtime?.connectionId !== entry.id) throw Error();
      if (active) setPreview(result.inspection);
    };
    void inspect().catch(() => {
      if (active) fail(true);
    });
    return () => {
      active = false;
    };
  }, [entry.id, live, option, store, directory, sessionId, invalid]);
  async function apply() {
    if (!preview || invalid || lock.current) return;
    lock.current = true;
    setBusy(true);
    try {
      await store.request({
        op: 'openChat',
        engine: 'acp',
        option,
        source: 'local',
        sessionId,
        directory: preview.directory,
        inspectionId: preview.inspectionId,
        replaceChatId: previous,
        choice: { history, memories, ...(dynamic && (oneTurn || memories.length || history.length) ? { dynamic: true as const, oneTurn: oneTurn ? true as const : undefined } : {}) },
        access: 'read-only',
        includeRole: role,
        includeInstructions: work,
        expectedAccount: preview.account,
        expectedModel: preview.model,
        expectedBotRevision: revision,
      });
      onClose();
    } catch {
      fail(true);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return (
    <Modal
      t={t}
      title={`${bot.name} · ${entry.name}`}
      className={styles.engineDialog}
      busy={busy}
      onClose={onClose}
    >
      <div className={styles.dialogBody}>
        <strong>
          {entry.name} · {preview?.model ?? selectedModel ?? t('acp.unknown')}
        </strong>
        {initial.restored && initial.option === option && <p className={styles.sectionNote}>{t('engine.reused')}</p>}
        <p>{t('acp.review')}</p>
        {!entry.live && !entry.profileOnly ? (
          <p>{t('acp.limit')}</p>
        ) : (
          <>
            {entry.live ? <section className={styles.groupCard}>
              <span className={styles.sectionNote}>
                {entry.live.endpoint} · {entry.live.variable}
              </span>
              <label className={styles.field}>
                {t('acp.model')}
                <select
                  className={styles.engineSelect}
                  value={option}
                  disabled={busy || (!!option && !preview && !failed)}
                  onChange={(e) => {
                    setPreview(undefined);
                    setOption(e.target.value);
                  }}
                >
                  {!option && <option value="" disabled>{t('engine.pickModel')}</option>}
                  {entry.live.models.map((m, i) => (
                    <option key={m.option} value={m.option}>
                      {i === 0 ? `${t('engine.product.default')} · ` : ''}
                      {m.id}
                    </option>
                  ))}
                </select>
              </label>
              <p className={styles.choiceHint}>{t('acp.singleOnly')}</p>
            </section> : <p>{t('acp.profileOnly')}</p>}
            <section className={styles.groupCard}>
              <h3 className={styles.sectionTitle}>{t('engine.contextSection')}</h3>
              {!!bot.persona.prefix && (
                <>
                  <Checkbox label={t('mainChat.role')} checked={role} disabled={busy} onChange={setRole} />
                  {role && <pre className={styles.excerpt}>{bot.persona.prefix}</pre>}
                </>
              )}
              {!!bot.workInstructions && (
                <>
                  <Checkbox label={t('dispatch.include')} checked={work} disabled={busy} onChange={setWork} />
                  {work && <pre className={styles.excerpt}>{bot.workInstructions}</pre>}
                </>
              )}
              {!!preview?.context?.history.length && (
                <details>
                  <summary>
                    {t('engine.history')} · {history.length}/{preview.context.history.length}
                  </summary>
                  <div className={styles.optionBlock}>
                    <HistorySelection
                      t={t}
                      context={preview.context}
                      botName={bot.name}
                      selected={history}
                      disabled={busy || invalid}
                      onChange={setHistory}
                    />
                  </div>
                </details>
              )}
              {dynamic && context && (
                <Checkbox
                  label={t('materials.once')}
                  checked={oneTurn}
                  disabled={busy || invalid || (!oneTurn && (memories.length > context.memoryItems || selectedSize > context.memoryChars))}
                  onChange={setOneTurn}
                />
              )}
              {!!context?.memories.length && (
                <details>
                  <summary>
                    {t('acp.sharedMemory')} · {memories.length}
                  </summary>
                  <p className={styles.choiceHint}>{t(dynamic ? 'acp.memoryHelp' : 'acp.fixedMemory')}</p>
                  {context.memories.map((m) => (
                    <Checkbox
                      key={m.key}
                      label={m.text}
                      checked={memories.includes(m.key)}
                      disabled={busy || invalid || (!memories.includes(m.key) && (
                        dynamic && !oneTurn ? memories.length >= 10 :
                        memories.length >= context.memoryItems || selectedSize + [...m.text].length > context.memoryChars))}
                      onChange={(v) => setMemories(v ? [...memories, m.key] : memories.filter((k) => k !== m.key))}
                    />
                  ))}
                </details>
              )}
            </section>
          </>
        )}
        {invalid || failed ? (
          <p role="alert">{t('acp.error')}</p>
        ) : (
          !option ? <p role="status">{t('engine.savedMissing')}</p> : !preview && <p role="status">{t('bots.loading')}</p>
        )}
        {failed && !invalid && sessionDirectory && sessionDirectory !== directory && (
          <Button variant="outline" size="sm" title={sessionDirectory} disabled={busy} onClick={() => {
            setPreview(undefined);
            setRole(false);
            setWork(false);
            setOneTurn(false);
            setDirectory(sessionDirectory);
          }}>{t('engine.useSessionDirectory')}</Button>
        )}
        <Button variant="primary" disabled={invalid || !preview || busy || failed} onClick={() => void apply()}>
          {t('engine.product.confirm')}
        </Button>
      </div>
    </Modal>
  );
}
