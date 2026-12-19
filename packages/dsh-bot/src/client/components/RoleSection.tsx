import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { PERSONA_PREFIX_MAX_BYTES, utf8Bytes, type BotRecord } from '../../shared/schema.js';
import { builtinPersona } from '../builtin-cards.js';
import styles from '../styles/bot-panel.module.css';

const errorCode = (error: unknown) => typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
const LONG_ROLE_CHARS = 240;
const LONG_ROLE_LINES = 6;

/** A role edit in progress: the text, the saved role it is checked against and the chat proposal it came from. */
interface RoleDraft {
  text: string;
  /**
   * The saved role the user last saw. `{ after }` marks a Host conflict whose newer version
   * has not been shown yet: the panel adopts it once it displays a version other than `after`.
   */
  base: { updatedAt: number; prefix: string } | { after: number };
  /** `at` of the chat proposal shown when the editor opened. */
  seenAt?: number;
  /** Opened from a chat proposal: its text may equal the displayed translation of a built-in role. */
  fromProposal?: boolean;
  /** The user has been shown that the role changed elsewhere and has not saved since. */
  conflict?: boolean;
  /** A save of this draft is waiting for the Host; every panel of the Bot waits for it, and only its reply settles the draft. */
  saving?: number;
  /** The last save failed for a reason other than a version conflict. */
  failed?: boolean;
}
/** Unsaved role edits by Bot generation, shared by every mounted panel (preview and side panel). */
const roleDrafts = new Map<string, RoleDraft>();
const roleDraftListeners = new Set<() => void>();
let roleSaves = 0;
const setRoleDraft = (key: string, next: RoleDraft | undefined) => {
  if (next) roleDrafts.set(key, next); else roleDrafts.delete(key);
  for (const listener of [...roleDraftListeners]) listener();
};
const subscribeRoleDrafts = (listener: () => void) => {
  roleDraftListeners.add(listener);
  return () => { roleDraftListeners.delete(listener); };
};
const savedRole = (bot: BotRecord) => ({ updatedAt: bot.updatedAt, prefix: bot.persona.prefix });

/** The one place to read, edit and confirm the role description (persona.prefix). */
export function RoleSection({ bot, unsaved, onSave, onDismiss, t }: PropsLocale<'dsh-bot'> & {
  bot: BotRecord;
  unsaved?: { prefix: string; at: number };
  onSave?(prefix: string, seenAt?: number): Promise<void>;
  onDismiss?(at: number): Promise<void>;
}) {
  const current = builtinPersona(bot, t('activity.locale'));
  const key = `${bot.id}:${bot.createdAt}`;
  const draft = useSyncExternalStore(subscribeRoleDrafts, () => roleDrafts.get(key));
  // Saving and its failure belong to the shared draft; this panel only remembers its own last outcome.
  const [state, setState] = useState<'idle' | 'saved' | 'dismissError'>('idle');
  const [expanded, setExpanded] = useState(false);
  const alive = useRef(true);
  const uid = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  // Focus follows this panel's own Edit, Save and Cancel, never a draft typed in another panel.
  const focusNext = useRef<'field' | 'edit' | undefined>(undefined);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const editing = draft !== undefined;
  useEffect(() => {
    if (focusNext.current === 'field' && editing) field.current?.focus();
    if (focusNext.current === 'edit' && !editing) editButton.current?.focus();
    focusNext.current = undefined;
  }, [editing]);
  // After a Host conflict, the version this panel now shows is the one the user has seen.
  useEffect(() => {
    if (draft && 'after' in draft.base && bot.updatedAt !== draft.base.after) setRoleDraft(key, { ...draft, base: savedRole(bot) });
  }, [bot, draft, key]);
  const setDraft = (next: RoleDraft | undefined) => setRoleDraft(key, next);
  const edit = (text: string, proposal?: { at: number }) => {
    const seenAt = proposal?.at ?? unsaved?.at;
    focusNext.current = 'field';
    setDraft({ text, base: savedRole(bot), ...(seenAt === undefined ? {} : { seenAt }), ...(proposal ? { fromProposal: true } : {}) });
    setState('idle');
  };
  const tooLong = editing && utf8Bytes(draft.text) > PERSONA_PREFIX_MAX_BYTES;
  const saving = draft?.saving !== undefined;
  // Unchanged means saving would not change the saved role. A built-in role is shown translated;
  // keeping that translation from Edit is not a change, saving it from a chat proposal is.
  const unchanged = editing && (draft.text === bot.persona.prefix || (!draft.fromProposal && draft.text === current));
  const save = async () => {
    if (!onSave || !draft || saving || tooLong) return;
    const ready: RoleDraft = { ...draft };
    delete ready.failed;
    // The role changed since the user last saw it: show it and keep the draft; saving again replaces it.
    if ('updatedAt' in draft.base && bot.updatedAt !== draft.base.updatedAt && bot.persona.prefix !== draft.base.prefix) {
      setDraft({ ...ready, base: savedRole(bot), conflict: true });
      setState('idle');
      return;
    }
    const token = ++roleSaves;
    setDraft({ ...ready, saving: token });
    setState('idle');
    // The reply settles the draft only while it is still the one this save sent, in whichever panels show it.
    const settle = (next: (latest: RoleDraft) => RoleDraft | undefined) => {
      const latest = roleDrafts.get(key);
      if (latest?.saving !== token) return false;
      const rest: RoleDraft = { ...latest };
      delete rest.saving;
      setRoleDraft(key, next(rest));
      return true;
    };
    try {
      await onSave(draft.text, draft.seenAt);
      focusNext.current = 'edit';
      if (settle(() => undefined) && alive.current) setState('saved');
      else focusNext.current = undefined;
    } catch (error) {
      // The Host has a newer version than this panel; the refreshed catalog brings it.
      settle(latest => errorCode(error) === 'bot/conflict' ? { ...latest, base: { after: bot.updatedAt }, conflict: true } : { ...latest, failed: true });
    }
  };
  const cancel = () => { focusNext.current = 'edit'; setDraft(undefined); setState('idle'); };
  const dismiss = async (at: number) => {
    try { await onDismiss?.(at); } catch { if (alive.current) setState('dismissError'); }
  };
  const long = current.length > LONG_ROLE_CHARS || current.split('\n').length > LONG_ROLE_LINES;
  return <section className={styles.section} data-bot-role="" aria-labelledby={`${uid}-role`}>
    <div className={styles.sectionHeader}>
      <h3 id={`${uid}-role`}>{t('botPanel.role')}</h3>
      {onSave && !editing && <Button ref={editButton} variant="ghost" size="sm" data-bot-role-edit="" onClick={() => edit(current)}>{t('botPanel.roleEdit')}</Button>}
    </div>
    {unsaved && !editing && <div className={styles.unsaved} role="status" data-bot-role-unsaved="">
      <p>{t('botPanel.roleUnsaved')}</p>
      <p className={`${styles.persona} ${styles.clampedShort}`}>{unsaved.prefix}</p>
      <div className={styles.actions}>
        {onSave && <Button variant="primary" size="sm" onClick={() => edit(unsaved.prefix, unsaved)}>{t('botPanel.roleUnsavedEdit')}</Button>}
        {onDismiss && <Button variant="ghost" size="sm" onClick={() => { void dismiss(unsaved.at); }}>{t('botPanel.roleUnsavedDismiss')}</Button>}
      </div>
      {state === 'dismissError' && <p role="alert" className={styles.warning}>{t('errors.save')}</p>}
    </div>}
    {editing ? <form className={styles.roleForm} data-bot-role-form="" onSubmit={event => { event.preventDefault(); void save(); }}>
      <textarea ref={field} rows={8} value={draft.text} disabled={saving} onChange={event => setDraft({ ...draft, text: event.target.value })}
        aria-labelledby={`${uid}-role`} aria-describedby={`${uid}-role-hint`} aria-invalid={tooLong || undefined} />
      <p id={`${uid}-role-hint`} className={styles.notice}>{t('editor.personaHint')}</p>
      {bot.persona.suffix && <p className={styles.notice}>{t('botPanel.roleSuffixHint')}</p>}
      {tooLong && <p role="alert" className={styles.warning}>{t('validation.persona')}</p>}
      {draft.failed && <p role="alert" className={styles.warning}>{t('errors.save')}</p>}
      {draft.conflict && <div className={styles.unsaved} data-bot-role-conflict="">
        <p role="alert" className={styles.warning}>{t('botPanel.roleConflict')}</p>
        <p className={`${current ? styles.persona : styles.notice} ${styles.clampedShort}`} data-bot-role-current="">{current || t('botPanel.roleEmpty')}</p>
      </div>}
      <div className={styles.actions}>
        <Button type="submit" variant="primary" size="sm" disabled={saving || tooLong || unchanged}>
          {t(saving ? 'editor.saving' : 'botPanel.roleSave')}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={cancel}>
          {t('actions.cancel')}
        </Button>
      </div>
    </form> : <>
      <p className={`${current ? styles.persona : styles.notice} ${long && !expanded ? styles.clamped : ''}`} data-bot-role-text="">
        {current || t('botPanel.roleEmpty')}
      </p>
      {long && <div><Button variant="ghost" size="sm" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {t(expanded ? 'botPanel.roleCollapse' : 'persona.expand')}
      </Button></div>}
      {bot.persona.suffix && <details className={styles.role}>
        <summary>{t('manage.personaSuffix')}</summary>
        <p className={styles.persona}>{bot.persona.suffix}</p>
      </details>}
    </>}
    {state === 'saved' && !editing && <p role="status" className={styles.notice} data-bot-role-saved="">{t('botPanel.roleSaved')}</p>}
  </section>;
}
