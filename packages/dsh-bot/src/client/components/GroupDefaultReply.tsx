import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { groupKey, type GroupView, type GroupReplyMode } from '../../shared/groups.js';
import type { MentionTarget } from '../group-mentions.js';
import { replyLabels, replyName } from '../group-reply.js';
import { type GroupActions, unwrapGroup } from '../groups-state.js';
import { useSettingsDraft } from './SettingsNavigation.js';
import styles from '../styles/groups.module.css';

type Notice = 'savedNotice' | 'refresh' | 'changed' | 'failed' | 'autoFailed';

/** Persist only on explicit save. A background poll must never rebase a pending edit. */
export function GroupDefaultReply({ view, members, actions, disabled, onPendingChange, t }: PropsLocale<'dsh-bot'> & {
  view: GroupView;
  members: MentionTarget[];
  actions: GroupActions;
  disabled: boolean;
  onPendingChange(pending: boolean): void;
}) {
  const { group } = view;
  const [draft, setDraft] = useState<{ revision: number; value: string }>();
  const [notice, setNotice] = useState<Notice>();
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);
  const mode = group.replyMode;
  const saved = mode?.kind === 'member' ? `bot:${mode.memberId}` : mode?.kind ?? 'default';
  const selected = draft?.value ?? saved;
  const stale = !!draft && draft.revision !== group.revision;
  const dirty = selected !== saved;
  useSettingsDraft(dirty);
  useLayoutEffect(() => {
    onPendingChange(dirty || saving);
    return () => onPendingChange(false);
  }, [dirty, saving, onPendingChange]);
  const { base, effective } = replyLabels(group, members, t);
  const fixed = members.find(member => `bot:${member.id}` === selected);
  const picking = selected.startsWith('bot:') || selected === 'member';
  const missing = picking && !fixed;
  const coordinated = !!group.leader || !!group.supervision;
  const autoBase = group.mode === 'natural' && !!group.onDemand && !coordinated;
  const automatic = selected === 'automatic';
  const blocked = disabled || saving || group.archived || group.state !== 'ready';
  const choose = (value: string) => {
    setDraft(value === saved ? undefined : { revision: group.revision, value });
    setNotice(undefined);
  };
  const save = async () => {
    if (!draft || !dirty || stale || missing || blocked || lock.current || (automatic && coordinated)) return;
    const replyMode: GroupReplyMode | null = fixed ? { kind: 'member', memberId: fixed.id } :
      selected === 'all' || selected === 'mentions' ? { kind: selected } : null;
    lock.current = true;
    setSaving(true);
    setNotice(undefined);
    const key = groupKey(group);
    let committed = false;
    try {
      const record = unwrapGroup(await actions.remote().setReplyMode(key, {
        expectedRevision: draft.revision, replyMode, ...(automatic ? { automatic: true as const } : {}),
      }));
      if (automatic && (record.mode !== 'natural' || !record.onDemand || record.replyMode || record.leader))
        throw new Error('Automatic selection not confirmed');
      committed = true;
      setDraft(undefined);
      await actions.refreshRoster(key);
      setNotice('savedNotice');
    } catch (error) {
      if (committed) setNotice('refresh');
      else {
        const conflict = (error as { code?: string } | null)?.code === 'dsh-bot/conflict';
        setNotice(conflict ? 'changed' : automatic ? 'autoFailed' : 'failed');
        await actions.refreshRoster(key).catch(() => {});
      }
    } finally {
      lock.current = false;
      setSaving(false);
    }
  };
  const status = stale ? 'changed' : notice;
  const proposed = fixed ? t('groups.defaultFixed', { name: replyName(members, fixed.id, t) }) :
    automatic ? t('groups.replyPicker.demand') : selected === 'mentions' ? t('groups.replyPicker.quietRule') :
      selected === 'all' ? t('groups.replyPicker.all') : selected === 'default' ? base : undefined;
  return <section className={styles.settingsBlock} data-group-default-settings="" aria-label={t('groups.replyPicker.saved')}>
    <label className={styles.collaborationField}>
      <span className={styles.settingsBlockHeading}>{t('groups.replyPicker.saved')}</span>
      <select className={`${styles.collaborationControl} ${styles.collaborationSelect}`} data-group-default-reply=""
        value={picking ? 'member' : selected} disabled={blocked} onChange={event => choose(event.currentTarget.value)}>
        <option value="default">{t('groups.replyPicker.followMode')}</option>
        <option value="member">{t('groups.replyPicker.fixed')}</option>
        <option value="mentions">{t('groups.replyPicker.quietRule')}</option>
        <optgroup label={t('groups.replyPicker.advanced')}>
          {!autoBase && !coordinated && <option value="automatic">{t('groups.replyPicker.demand')}</option>}
          <option value="all">{t('groups.replyPicker.all')}</option>
        </optgroup>
      </select>
    </label>
    {picking && <label className={styles.collaborationField}>
      <span>{t('groups.replyPicker.fixed')}</span>
      <select className={`${styles.collaborationControl} ${styles.collaborationSelect}`} data-group-default-member=""
        disabled={blocked} value={selected} onChange={event => choose(event.currentTarget.value)}>
        {missing && <option value={selected} disabled>{t(selected === 'member' ? 'groups.leaderChoose' : 'groups.unavailable')}</option>}
        {members.map(member => <option key={member.id} value={`bot:${member.id}`}>{replyName(members, member.id, t)}</option>)}
      </select>
    </label>}
    <p className={styles.modeHint} data-group-default-active="" role="status" hidden={!dirty && !mode && !coordinated}>
      {dirty && proposed ? t('groups.defaultChange', { before: effective, after: proposed }) :
        t('groups.replyPicker.active', { name: effective })}
    </p>
    {coordinated && <p className={styles.modeHint}>{t('groups.replyPicker.coordinated')}</p>}
    {automatic && <p className={styles.modeHint}>{t('groups.replyPicker.replace', { name: base })}</p>}
    {fixed && <p className={styles.modeHint}>{t('groups.replyPicker.fixedHint')}</p>}
    {selected === 'default' && group.mode === 'mention' && <p className={styles.modeHint}>{t('groups.replyPicker.requiredRule')}</p>}
    <div className={styles.collaborationActions} hidden={!draft}>
      <Button variant="primary" size="sm" data-group-default-save="" disabled={blocked || !dirty || stale || missing}
        onClick={() => void save()}>{t('groups.replyPicker.save')}</Button>
      {draft && <Button variant="outline" size="sm" disabled={saving} onClick={() => {
        setDraft(undefined);
        setNotice(undefined);
      }}>{t('groups.collaboration.reset')}</Button>}
    </div>
    {status && <p role={status === 'savedNotice' ? 'status' : 'alert'} className={styles.modeHint}>{t(`groups.replyPicker.${status}`)}</p>}
  </section>;
}
