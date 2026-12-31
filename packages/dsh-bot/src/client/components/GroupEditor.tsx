import { GroupChannelBadge } from './GroupChannelBadge.js';
import type { GroupActions } from '../groups-state.js';
import { groupChoice } from './group-choice.js';
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Menu, PathLabel, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { GROUP_NAME_MAX_CHARS, generatedGroupName, GROUP_PLAYBOOK_MAX_BYTES, GROUP_ROLE_MAX_CHARS, GROUP_STARTER_MAX_CHARS,
  type GroupRecord, type GroupView } from '../../shared/groups.js';
import { GROUP_MEMBER_LIMIT } from '../../shared/group-limits.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import { utf8Bytes, type BotRecord } from '../../shared/schema.js';
import { isManagedInternalWorkspacePath } from '../../shared/workspace-paths.js';
import { formatList } from '../format.js';
import { PageRestartContext } from '../restart-required.js';
import { useSettingsDraft, useSettingsLeave } from './SettingsNavigation.js';
import { BotAvatar } from './BotAvatar.js';
import { GroupBehavior } from './GroupBehavior.js';
import { SearchField } from './SearchField.js';
import styles from '../styles/groups.module.css';

type Localized = PropsLocale<'dsh-bot'>;
const keyOf = (b: BotRecord) => ({ botId: b.id, botCreatedAt: b.createdAt });

/** A Host-registered native Workspace offered as a group cwd. */
export interface GroupWorkspaceChoice { path: string; title: string }
/** Group cwd from native Workspaces or the Host directory picker; it is the workspace-write boundary. */
function GroupWorkspaceField({ cwd, onChange, workspaces = [], onPickDirectory, disabled, t }: {
  cwd: string; onChange(value: string): void; workspaces?: readonly GroupWorkspaceChoice[];
  onPickDirectory?: () => Promise<string | null>; disabled: boolean;
} & Localized) {
  const [manual, setManual] = useState(false);
  const [open, setOpen] = useState(false), [pickFailed, setPickFailed] = useState(false);
  const hintId = useId();
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const known = workspaces.filter((row, index) =>
    row.path
    && (!isManagedInternalWorkspacePath(row.path) || row.path === cwd)
    && workspaces.findIndex(other => other.path === row.path) === index,
  );
  const items: MenuEntry[] = [
    { id: 'default', label: t('groups.workspaceUseDefault') },
    ...(known.length ? [{ type: 'label' as const, id: 'known', text: t('groups.workspaceKnown') },
      ...known.map((row, index) => ({ id: `workspace:${index}`, label: <PathLabel path={row.path} /> }))] : []),
    ...(onPickDirectory ? [{ type: 'separator' as const, id: 'pick-separator' }, { id: 'pick', label: t('groups.workspaceOtherFolder') }, { id: 'type-path', label: t('groups.workspaceType') }] : []),
  ];
  const selectedIndex = known.findIndex(row => row.path === cwd);
  const choose = (id: string) => {
    setOpen(false); setPickFailed(false);
    if (disabled) return;
    setManual(id === 'type-path');
    if (id === 'default') onChange('');
    else if (id.startsWith('workspace:')) { const row = known[Number(id.slice('workspace:'.length))]; if (row) onChange(row.path); }
    else if (id === 'pick' && onPickDirectory) void onPickDirectory().then(path => { if (alive.current && path) onChange(path); },
      () => { if (alive.current) setPickFailed(true); });
  };
  return <fieldset className={styles.workspaceField} data-group-workspace="" aria-describedby={hintId}>
    <legend>{t('groups.cwd')}</legend>
    <div className={styles.workspaceValue}>
      {cwd ? <PathLabel path={cwd} /> : <span className={styles.workspaceDefault}>{t('groups.workspaceDefault')}</span>}
      <Menu open={open && !disabled} portal autoFocus items={items} onSelect={choose} onClose={() => setOpen(false)}
        selectedId={cwd ? (selectedIndex >= 0 ? `workspace:${selectedIndex}` : undefined) : 'default'} listClassName={styles.workspaceMenu}
        anchor={<Button variant="outline" size="sm" disabled={disabled} aria-haspopup="menu" aria-expanded={open && !disabled}
          onClick={() => setOpen(!open)}>{t('groups.workspaceChoose')}</Button>} />
    </div>
    {(!onPickDirectory || manual || pickFailed) && <input placeholder={t('groups.workspacePath')} aria-label={t('groups.workspacePath')} disabled={disabled} value={cwd} onChange={(e) => onChange(e.target.value)} />}
    {pickFailed && <p role="alert">{t('groups.workspacePickFailed')}</p>}
    <p id={hintId} className={styles.workspaceHint}>{t('groups.workspaceHint')}</p>
  </fieldset>;
}
export function GroupEditor({
  bots,
  channelRoster,
  initial,
  creationSaved = false,
  createdName,
  onSave,
  onCancel,
  workspaces,
  onPickDirectory,
  t,
}: {
  bots: BotRecord[];
  channelRoster?: GroupActions['channelRoster'];
  workspaces?: readonly GroupWorkspaceChoice[];
  onPickDirectory?: () => Promise<string | null>;
  initial?: GroupView;
  creationSaved?: boolean;
  createdName?: string;
  onSave(input: {
    operationId: string;
    name: string;
    mode: GroupView['group']['mode'];
    leader?: ReturnType<typeof keyOf>;
    supervision?: boolean;
    onDemand?: boolean;
    members: ReturnType<typeof keyOf>[];
    memberRoles?: Array<{ bot: ReturnType<typeof keyOf>; role: string }>;
    playbook?: string;
    starterPrompt?: string;
    cwd?: string;
    autoAllowExport?: boolean;
    historyConfirmed: true;
  }): Promise<void>;
  onCancel(): void;
} & Localized) {
  const memberKeyString = (k: ReturnType<typeof keyOf>) => `${k.botId}:${k.botCreatedAt}`;
  const [name, setName] = useState(initial?.group.name ?? '');
  const editorForm = useRef<HTMLFormElement>(null);
  const editIdentity = initial ? JSON.stringify([initial.group.id, initial.group.createdAt]) : undefined;
  useEffect(() => {
    if (!editIdentity) return;
    editorForm.current?.scrollIntoView?.({ block: 'start' });
    editorForm.current?.querySelector<HTMLInputElement>('fieldset input:not(:disabled)')?.focus({ preventScroll: true });
  }, [editIdentity]);
  const [mode, setMode] = useState<GroupRecord['mode'] | 'leader'>(initial?.group.leader ? 'leader' : initial?.group.mode ?? 'natural');
  const [supervision, setSupervision] = useState(initial?.group.supervision ?? false);
  const [leaderKey, setLeaderKey] = useState(initial?.group.leader ? memberKeyString(initial.group.leader) : '');
  const [onDemand, setOnDemand] = useState(initial ? initial.group.onDemand ?? false : true);
  const [autoAllowExport, setAutoAllowExport] = useState(true);
  const [members, setMembers] = useState(
    () => initial?.members.filter((m) => m.removedAt === undefined).map((m) => m.bot) ?? [],
  );
  const [roleDrafts, setRoleDrafts] = useState<Record<string, string>>(() =>
    Object.fromEntries((initial?.group.memberRoles ?? []).map((row) => [memberKeyString(row.bot), row.role])),
  );
  const [playbook, setPlaybook] = useState(initial?.group.playbook ?? '');
  const [starterPrompt, setStarterPrompt] = useState(initial?.group.starterPrompt ?? '');
  const originalMembers = useRef(members);
  const limit = initial?.memberLimit ?? GROUP_MEMBER_LIMIT;
  const legacyOverLimit = originalMembers.current.length > limit;
  const canSaveMembers = members.length >= 2 && (legacyOverLimit
    ? members.length < originalMembers.current.length && members.every(member => originalMembers.current.some(original => original.botId === member.botId && original.botCreatedAt === member.botCreatedAt))
    : members.length <= limit);
  const [cwd, setCwd] = useState('');
  const initialDraft = useRef(JSON.stringify([name, mode, leaderKey, supervision, members, cwd, onDemand, roleDrafts, playbook, starterPrompt, autoAllowExport]));
  useSettingsDraft(!creationSaved && JSON.stringify([name, mode, leaderKey, supervision, members, cwd, onDemand, roleDrafts, playbook, starterPrompt, autoAllowExport]) !== initialDraft.current);
  const leave = useSettingsLeave();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'conflict' | 'member-limit'>();
  // Fields stay editable so the draft can be copied; only saving waits for the group service.
  const paused = useContext(PageRestartContext).groups;
  const memberHintId = useId();
  const exportHintId = useId();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const results = needle ? bots.filter(bot =>
    [bot.name, bot.id, bot.description].some(text => text.toLowerCase().includes(needle))) : bots;
  const saveHintId = useId();
  const intent = useRef({
    operationId: `create:${crypto.randomUUID()}`,
    signature: '',
  });
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const change = (next: typeof members) => {
    setMembers(next);
    setConfirmed(false);
  };
  const botDisplayName = (b: BotRecord) =>
    bots.some((other) => (other.id !== b.id || other.createdAt !== b.createdAt) && other.name === b.name)
      ? `${b.name} · ${b.id}`
      : b.name;
  const memberDisplayName = (k: ReturnType<typeof keyOf>) => {
    const matched = bots.find((b) => b.id === k.botId && b.createdAt === k.botCreatedAt);
    if (!matched) return `${t('groups.unavailable')} · ${k.botId}`;
    return botDisplayName(matched);
  };
  const trimmedPlaybook = playbook.trim();
  const playbookBytes = utf8Bytes(trimmedPlaybook);
  const playbookOverLimit = playbookBytes > GROUP_PLAYBOOK_MAX_BYTES;
  const trimmedStarter = starterPrompt.trim();
  const starterOverLimit = trimmedStarter.length > GROUP_STARTER_MAX_CHARS;
  // A brand-new group has no history to reveal; consent only matters when an edit adds members.
  const addsMembers = Boolean(initial) && members.some(member => !originalMembers.current.some(original => original.botId === member.botId && original.botCreatedAt === member.botCreatedAt));
  const needsConsent = addsMembers && !confirmed;
  const leader = members.find(member => memberKeyString(member) === leaderKey);
  const nameOverLimit = !creationSaved && [...name.trim()].length > GROUP_NAME_MAX_CHARS;
  const saveDisabled = busy || paused || nameOverLimit || (mode === 'leader' && !leader) || needsConsent || (!creationSaved && !canSaveMembers) || playbookOverLimit || starterOverLimit;
  const saveRequirements: string[] = [];
  if (nameOverLimit) saveRequirements.push(t('groups.nameLimit', { max: GROUP_NAME_MAX_CHARS }));
  if (!busy && !creationSaved && !canSaveMembers) {
    if (legacyOverLimit) saveRequirements.push(t('groups.saveRequirement.reduceLegacy', { limit }));
    else if (members.length < 2) saveRequirements.push(t('groups.saveRequirement.minMembers'));
    else saveRequirements.push(t('groups.saveRequirement.maxMembers', { limit }));
  }
  if (!busy && playbookOverLimit) {
    saveRequirements.push(t('groups.saveRequirement.playbookMax', { max: GROUP_PLAYBOOK_MAX_BYTES }));
  }
  if (!busy && needsConsent) {
    saveRequirements.push(t('groups.saveRequirement.historyConsent'));
  }
  const requirementSeparator = t('activity.locale').startsWith('zh') ? '；' : '; ';
  return (
    <form
      ref={editorForm}
      className={styles.editor}
      aria-label={t(initial ? 'groups.edit' : 'groups.create')}
      onKeyDown={event => {
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement && event.target.type === 'search')
          event.preventDefault();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (saveDisabled) return;
        setBusy(true);
        setError(undefined);
        const memberRoles = members.flatMap((bot) => {
          const role = roleDrafts[memberKeyString(bot)]?.trim();
          return role ? [{ bot, role: role.slice(0, GROUP_ROLE_MAX_CHARS) }] : [];
        });
        const input = {
          name: name.trim() || generatedGroupName(formatList(members.map(key => bots.find(bot => bot.id === key.botId && bot.createdAt === key.botCreatedAt)?.name ?? key.botId), t('activity.locale'))),
          mode: mode === 'leader' ? 'natural' as const : mode,
          ...(mode === 'leader' ? { leader, supervision } : {}),
          ...(mode === 'natural' ? { onDemand } : {}),
          members,
          ...(memberRoles.length ? { memberRoles } : {}),
          ...(trimmedPlaybook ? { playbook: trimmedPlaybook } : {}),
          ...(trimmedStarter ? { starterPrompt: trimmedStarter } : {}),
          ...(cwd ? { cwd } : {}),
          ...(!initial && autoAllowExport ? { autoAllowExport: true } : {}),
          historyConfirmed: true as const,
        };
        const signature = JSON.stringify(input);
        if (intent.current.signature && intent.current.signature !== signature)
          intent.current.operationId = `create:${crypto.randomUUID()}`;
        intent.current.signature = signature;
        void onSave({ ...input, operationId: intent.current.operationId })
          .catch((cause: unknown) => {
            setError(hasOperationCode(cause, 'member-limit') ? 'member-limit' : 'conflict');
          })
          .finally(() => {
            if (alive.current) setBusy(false);
          });
      }}
    >
      <h3>{t(initial ? 'groups.edit' : 'groups.create')}</h3>
      {/* A confirmed group-service withdrawal outranks this submit's generic failure; the member limit stays specific. */}
      {error && !(paused && (creationSaved || error !== 'member-limit')) && <p role="alert">{t(creationSaved ? 'groups.createdOpenFailed' : error === 'member-limit' ? 'groups.memberLimitFailed' : 'groups.conflict', { limit })}</p>}
      <label>
        {t('groups.name')}
        <input disabled={busy || creationSaved} aria-invalid={nameOverLimit} aria-describedby={nameOverLimit ? saveHintId : undefined}
          placeholder={t('groups.namePlaceholder')} value={creationSaved ? createdName ?? name : name} onChange={(e) => setName(e.target.value)} />
      </label>
      <fieldset className={styles.memberPicker} aria-describedby={memberHintId}>
        <legend>{t('groups.members')}</legend>
        <p id={memberHintId} role="status">{t(legacyOverLimit ? 'groups.memberLimitLegacy' : initial ? 'groups.memberLimit' : 'groups.createCount', { count: members.length, limit })}</p>
        {(bots.length > 6 || query) && <SearchField label={t('groups.roster.search')} clearLabel={t('detail.clearSearch')}
          value={query} disabled={busy || creationSaved} onChange={setQuery} />}
        {needle && !results.length && <p role="status">{t('groups.createNoMatches')}</p>}
        <div className={styles.memberOptions} data-group-member-options="">
        {results.map((b) => {
          const selected = members.some((m) => m.botId === b.id && m.botCreatedAt === b.createdAt);
          return (
            <label key={`${b.id}:${b.createdAt}`} data-selected={selected}>
              <input
                type="checkbox"
                checked={selected}
                disabled={busy || creationSaved || (!selected && (legacyOverLimit || members.length >= limit))}
                onChange={(e) => {
                  if (e.target.checked && (legacyOverLimit || members.length >= limit)) return;
                  change(e.target.checked ? [...members, keyOf(b)] : members.filter((m) => m.botId !== b.id || m.botCreatedAt !== b.createdAt));
                }}
              />
              <BotAvatar bot={b} size={24} />
              <span>{botDisplayName(b)}<GroupChannelBadge bot={b} source={channelRoster} t={t} /></span>
            </label>
          );
        })}
        </div>
      </fieldset>
      <div className={styles.routingSection} data-group-mode-section="">
        <GroupBehavior mode={mode} onDemand={onDemand} disabled={busy || creationSaved}
          onChange={(next, automatic) => { setMode(next); setOnDemand(automatic); }} t={t} />
        {mode === 'leader' && <label>{t('groups.leaderLabel')}
          <select data-group-create-leader="" disabled={busy || creationSaved} value={leader ? leaderKey : ''} {...groupChoice(setLeaderKey)}>
            <option value="" disabled>{t('groups.leaderChoose')}</option>
            {members.map(member => <option key={memberKeyString(member)} value={memberKeyString(member)}>{memberDisplayName(member)}</option>)}
          </select>
        </label>}
        {mode === 'leader' && <div className={styles.onDemandGroup}>
          <label className={styles.onDemandToggle}>
            <input type="checkbox" data-group-create-supervision="" checked={supervision} disabled={busy || creationSaved}
              onChange={event => setSupervision(event.target.checked)} />
            {t('groups.supervision')}
          </label>
          <p className={styles.modeHint}>{t('groups.supervisionHint')}</p>
        </div>}
      </div>
      {!initial && <>
        <p className={styles.modeHint} data-group-create-defaults="">
          {cwd ? <PathLabel path={cwd} /> : t('simple.newGroupDefaults')}
        </p>
        <label data-group-auto-allow-export="">
          <input type="checkbox" aria-describedby={exportHintId} checked={autoAllowExport} disabled={busy || creationSaved}
            onChange={event => setAutoAllowExport(event.target.checked)} />
          {t('groups.autoAllowExport')}
        </label>
        <p className={styles.modeHint} id={exportHintId}>{t('groups.autoAllowExportHint')}</p>
      </>}
      <GroupEditorMore create={!initial} label={t('groups.createMore')}>
      {!initial && <GroupWorkspaceField cwd={cwd} onChange={setCwd} workspaces={workspaces} onPickDirectory={onPickDirectory}
        disabled={busy || Boolean(creationSaved)} t={t} />}
      <div className={styles.routingSection} data-group-routing-section="">
        {members.length > 0 && <p className={styles.modeHint}>{t('groups.collaboration.memberRolesHint')}</p>}
        <ol>
          {members.map((k, i) => {
            const label = memberDisplayName(k);
            const memberKeyStr = memberKeyString(k);
            return (
              <li key={memberKeyStr} className={styles.editorMemberRow} data-editor-member={k.botId}>
                <div className={styles.editorMemberMain}>
                  <span className={styles.editorMemberLabel}>{label}</span>
                  <input
                    type="text"
                    className={styles.memberRoleInput}
                    data-editor-member-role={k.botId}
                    maxLength={GROUP_ROLE_MAX_CHARS}
                    disabled={busy || creationSaved}
                    aria-label={`${t('groups.collaboration.memberRole')} ${label}`}
                    placeholder={t('groups.collaboration.memberRolePlaceholder')}
                    value={roleDrafts[memberKeyStr] ?? ''}
                    onChange={(event) => {
                      const nextRole = event.currentTarget.value;
                      setRoleDrafts((current) => ({ ...current, [memberKeyStr]: nextRole }));
                    }}
                  />
                </div>
                <div className={styles.editorMemberActions}>
                  <button
                    type="button"
                    disabled={busy || creationSaved || i === 0}
                    aria-label={`${t('groups.moveUp')} ${label}`}
                    onClick={() => {
                      const next = [...members];
                      [next[i - 1], next[i]] = [next[i] as typeof k, next[i - 1] as typeof k];
                      change(next);
                    }}
                  >
                    {t('groups.moveUp')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || creationSaved || i === members.length - 1}
                    aria-label={`${t('groups.moveDown')} ${label}`}
                    onClick={() => {
                      const next = [...members];
                      [next[i], next[i + 1]] = [next[i + 1] as typeof k, next[i] as typeof k];
                      change(next);
                    }}
                  >
                    {t('groups.moveDown')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || creationSaved}
                    aria-label={`${t('groups.removeMember')} ${label}`}
                    onClick={() => change(members.filter((m) => m !== k))}
                  >
                    {t('groups.removeMember')}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      <details className={styles.advanced} data-group-collaboration-details="" open={Boolean(initial?.group.playbook || initial?.group.starterPrompt)}>
        <summary>{t('groups.collaboration.advancedTitle')}</summary>
        <label>
          {t('groups.collaboration.playbook')}
          <textarea
            data-group-editor-playbook=""
            rows={4}
            disabled={busy || creationSaved}
            placeholder={t('groups.collaboration.playbookPlaceholder')}
            value={playbook}
            onChange={(event) => setPlaybook(event.currentTarget.value)}
          />
        </label>
        <p className={playbookOverLimit ? styles.collaborationCounterError : styles.modeHint} role={playbookOverLimit ? 'alert' : undefined}>
          {t('groups.collaboration.playbookBytes', { current: playbookBytes, max: GROUP_PLAYBOOK_MAX_BYTES })}
        </p>
        <label>
          {t('groups.collaboration.starterPrompt')}
          <input
            type="text"
            data-group-editor-starter=""
            maxLength={GROUP_STARTER_MAX_CHARS}
            disabled={busy || creationSaved}
            placeholder={t('groups.collaboration.starterPlaceholder')}
            value={starterPrompt}
            onChange={(event) => setStarterPrompt(event.currentTarget.value)}
          />
        </label>
        <p className={styles.modeHint}>{t('groups.collaboration.starterHint')}</p>
      </details>
      <p>{t('groups.capabilities')}</p>
      </GroupEditorMore>
      {addsMembers && (
        <label data-group-history-consent="">
          <input
            type="checkbox"
            required
            checked={confirmed}
            disabled={busy || creationSaved}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          {t('groups.historyConsent')}
        </label>
      )}
      {saveRequirements.length > 0 && (
        <p id={saveHintId} role="status" className={styles.saveHint} data-group-save-hint="">
          {t('groups.saveRequirements', { reasons: saveRequirements.join(requirementSeparator) })}
        </p>
      )}
      {paused && <p role="alert" data-restart-required="">{t('errors.restartRequired')}</p>}
      <div className={styles.bar}>
        <Button variant="primary" type="submit" disabled={saveDisabled} aria-describedby={saveRequirements.length > 0 ? saveHintId : undefined}>
          {t(creationSaved ? 'groups.open' : initial ? 'integrations.save' : 'groups.createSubmit')}
        </Button>
        <Button variant="ghost" type="button" disabled={busy} onClick={() => leave(onCancel)}>
          {t('groups.close')}
        </Button>
      </div>
    </form>
  );
}
/** New groups keep advanced choices one click away; editing shows them inline. */
function GroupEditorMore({ create, label, children }: { create: boolean; label: string; children: ReactNode }) {
  if (!create) return <>{children}</>;
  return (
    <details className={styles.createMore} data-group-create-more="">
      <summary>{label}</summary>
      {children}
    </details>
  );
}
