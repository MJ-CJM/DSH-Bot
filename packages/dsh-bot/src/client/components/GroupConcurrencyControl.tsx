import { useId, useState, type FormEvent } from 'react';
import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { groupKey, type GroupRecord } from '../../shared/groups.js';
import { GROUP_CONCURRENT_MEMBERS, parseConcurrentMembers } from '../../shared/group-concurrency.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import { unwrapGroup, type GroupActions } from '../groups-state.js';
import { useSettingsDraft } from './SettingsNavigation.js';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/group-concurrency.module.css?inline';
import styles from '../styles/group-concurrency.module.css';

type Notice = 'saved' | 'conflict' | 'failed';

/** This group's own simultaneous-member limit. An empty value or "Use default" follows the plugin default. */
export function GroupConcurrencyControl({ group, fallback, actions, disabled, onSaved, t }: {
  group: GroupRecord;
  /** Plugin default reported by the Host; older Hosts omit it. */
  fallback?: number;
  actions: Pick<GroupActions, 'remote'>;
  disabled?: boolean;
  onSaved(): unknown;
} & PropsLocale<'dsh-bot'>) {
  useStyleSheet('group-concurrency', css);
  const uid = useId();
  const defaultValue = fallback ?? GROUP_CONCURRENT_MEMBERS.default;
  const own = group.concurrentMembers;
  const [draft, setDraft] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const text = draft ?? (own === undefined ? '' : String(own));
  const parsed = parseConcurrentMembers(text);
  const invalid = text.trim() !== '' && parsed === undefined;
  const target = text.trim() === '' ? null : parsed ?? null;
  const changed = draft !== undefined && !invalid && target !== (own ?? null);
  useSettingsDraft(draft !== undefined && text.trim() !== (own === undefined ? '' : String(own)));
  const locked = busy || Boolean(disabled);
  const save = async (concurrentMembers: number | null) => {
    setBusy(true); setNotice(undefined);
    try {
      unwrapGroup(await actions.remote().setConcurrency(groupKey(group), { concurrentMembers, expectedConcurrentMembers: own ?? null }));
      setDraft(undefined); setNotice('saved');
    } catch (error) {
      setNotice(hasOperationCode(error, 'conflict') ? 'conflict' : 'failed');
    } finally {
      setBusy(false);
      await onSaved();
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (changed && !locked) void save(target);
  };
  const range = { min: GROUP_CONCURRENT_MEMBERS.min, max: GROUP_CONCURRENT_MEMBERS.max };
  return (
    <form className={styles.form} onSubmit={submit} noValidate data-group-concurrency="">
      <label htmlFor={`${uid}-value`} className={styles.label}>{t('groupConcurrency.label', { default: defaultValue })}</label>
      <div className={styles.row}>
        <Input id={`${uid}-value`} className={styles.input} type="number" inputMode="numeric" min={range.min} max={range.max} step={1}
          value={text} placeholder={t('groupConcurrency.placeholder', { default: defaultValue })} disabled={locked}
          aria-invalid={invalid || undefined} aria-describedby={`${uid}-hint${invalid ? ` ${uid}-invalid` : ''}`}
          onChange={event => { setNotice(undefined); setDraft(event.target.value); }} />
        <Button variant="primary" size="sm" type="submit" disabled={locked || !changed}>{t('groupConcurrency.save')}</Button>
        {own !== undefined && <Button variant="outline" size="sm" type="button" disabled={locked} onClick={() => { void save(null); }}>
          {t('groupConcurrency.useDefault')}
        </Button>}
      </div>
      <p className={styles.current} data-group-concurrency-current="">
        {own === undefined ? t('groupConcurrency.currentDefault', { value: defaultValue }) : t('groupConcurrency.currentOwn', { value: own })}
      </p>
      {invalid && <p id={`${uid}-invalid`} role="alert" className={styles.error}>{t('groupConcurrency.invalid', range)}</p>}
      <p id={`${uid}-hint`} className={styles.hint}>{t('groupConcurrency.cost')}</p>
      {notice && <p role={notice === 'saved' ? 'status' : 'alert'} className={notice === 'saved' ? styles.saved : styles.error}>
        {t(`groupConcurrency.${notice}`)}
      </p>}
    </form>
  );
}
