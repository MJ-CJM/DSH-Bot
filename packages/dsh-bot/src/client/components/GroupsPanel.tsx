import { GroupTaskHistory } from './GroupTaskHistory.js';
import { builtinName } from '../../shared/builtin-team.js';
import { isManagedInternalWorkspacePath } from '../../shared/workspace-paths.js';
import { engineName } from '../../shared/external-dispatch.js';
import { explicitEngineTask } from '../../shared/group-engine.js';
import { requestedRounds } from '../../shared/discussion-progress.js';
import { onDemandRecipient, rotationRecipient, routingDescription, routingMembers } from '../../shared/group-auto-recipient.js';
import { GroupEngineConsent, type GroupEngineReview, type InspectedEngine } from './GroupEngineConsent.js';
import { GroupExportQueue } from './GroupExportQueue.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { ExecutionBridge } from '../group-execution.js';
import { GroupStatisticsBar } from './GroupStatistics.js';
import { SettingsDrafts, useSettingsNavigation, useSettingsDraft, useSettingsLeave } from './SettingsNavigation.js';
import type { PageIdentity } from '../pages/page-navigation.js';
import { GroupComposerInput } from './GroupComposer.js';
import { GroupReplyPicker } from './GroupReplyPicker.js';
import { GroupModelControl } from './GroupModelControl.js';
import { GroupPermissionControl } from './GroupPermissionControl.js';
import type { GroupPermissionState } from '../group-permission-state.js';
import { Button, IconDatabaseOutlineRegular, IconDataOutlineRegular, IconDownloadOutlineRegular, IconPaperclipOutlineRegular, IconPlusOutlineMedium, IconPlusOutlineRegular, IconPaperPlaneOutlineRegular, IconSendOutlineMedium, IconShieldOutlineRegular, Menu, PathLabel, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives';
import { availableGroupCommands, bareGroupCommand, GROUP_COMMANDS, type GroupCommandName, type GroupCommandServices } from '../group-commands.js';
import type { GroupCommandSource } from '../group-trigger.js';
import type { ModelActions } from '../model-catalog-state.js';
import { stopDisplayedTurn } from '../group-member-stop.js';
import { GroupTimeline, groupMessagePreview } from './GroupTimeline.js';
import { GroupDirectory } from './GroupDirectory.js';
import { GroupDeleteDialog } from './GroupDeleteDialog.js';
import { GroupMembersView, GroupOverview } from './GroupOverview.js';
import { RosterManagement, rosterMemberName } from './RosterManagement.js';
import { memoryOnlyIntent, singleMemoryReference } from '../../shared/group-memory-intent.js';
import { sameBot } from '../../shared/identity.js';
import { isGroupDelegation, matchAddressedBot, matchGroupAddress, relayNeedsTopic } from '../../shared/addressed-bot.js';
import { resolveGroupMentions } from '../group-mentions.js';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { PageRestartContext, loadErrorKey, requiresRestart } from '../restart-required.js';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import {
  GROUP_ATTACHMENT_LIMIT,
  GROUP_PLAYBOOK_MAX_BYTES,
  GROUP_ROLE_MAX_CHARS,
  GROUP_STARTER_MAX_CHARS,
  GROUP_TEXT_MAX_BYTES,
  groupKey,
  groupViewSchema,
  sameGroupReplyMode,
  type GroupReplyMode,
  type GroupSummary,
  type GroupView,
  type GroupSend,
  type GroupRecord,
} from '../../shared/groups.js';
import { GROUP_MEMBER_LIMIT } from '../../shared/group-limits.js';
import { utf8Bytes, type BotRecord } from '../../shared/schema.js';
import { checkedGroupView, GroupRouteUnavailable, type GroupActions, type GroupDraft, unwrapGroup } from '../groups-state.js';
import { formatBytes } from '../format-bytes.js';
import { formatList } from '../format.js';
import { BotAvatar } from './BotAvatar.js';
import { Modal } from './Modal.js';
import dialogStyles from '../styles/bots.module.css';
import { useStyleSheet } from '../use-style-sheet.js';
import styles from '../styles/groups.module.css';
import css from '../styles/groups.module.css?inline';
const sendErrors = ['memory-text-required', 'mention-not-member', 'guest-ambiguous', 'leader-unavailable', 'guest-unavailable', 'guest-changed', 'relay-topic-required', 'member-limit', 'group-data-blocked', 'conflict'] as const;
const definitiveRejectionCodes = ['memory-text-required', 'mention-not-member', 'guest-ambiguous', 'leader-unavailable', 'guest-unavailable', 'guest-changed', 'relay-topic-required', 'member-limit', 'group-data-blocked', 'invalid', 'unavailable', 'approval-denied', 'unsupported', 'not-found'] as const;
const uncertainDraftErrors = new Set<NonNullable<GroupDraft['errorCode']>>(['send-failed', 'conflict', 'supergroup-conflict', 'route-unavailable']);
function unavailableEngineIssue(routes: NonNullable<GroupView['engines']>) {
  if (routes.some(route => !route.scope && route.engine === 'antigravity')) return 'engine.antigravityGroupUnavailable';
  if (routes.some(route => !route.scope && route.engine === 'acp')) return 'acp.groupUnavailable';
  return 'groupCode.unsupported';
}
/** Limit consent checks without pinning the selection or changing the outgoing mentions. */
function previewAutoRecipient(view: GroupView, draft: string, bots: readonly BotRecord[]) {
  const { group } = view;
  if (group.mode === 'round-robin') return rotationRecipient(group, routingMembers(view.members));
  if (group.mode !== 'natural' || !group.onDemand || group.leader) return;
  const live = routingMembers(view.members);
  const descriptions = new Map<string, string>();
  for (const member of live) {
    const bot = bots.find(candidate => candidate.id === member.bot.botId && candidate.createdAt === member.bot.botCreatedAt);
    if (bot) descriptions.set(member.id, routingDescription(bot));
  }
  return onDemandRecipient(group, live, draft, descriptions).member;
}
const safeErrorCode = (error: unknown): string | undefined => {
  if (typeof error !== 'object' || error === null || !('code' in error) || typeof error.code !== 'string') return;
  return /^(?:dsh-bot|gateway)\/[a-z0-9-]+$/.test(error.code) ? error.code : undefined;
};
const isDefinitivePreDispatchRejection = (error: unknown): boolean =>
  definitiveRejectionCodes.some(code => hasOperationCode(error, code)) || safeErrorCode(error) === 'gateway/input-invalid';
const clearDefinitiveError = (value: GroupDraft): GroupDraft =>
  !value.error || !value.errorCode || uncertainDraftErrors.has(value.errorCode)
    ? value
    : { ...value, error: false, errorCode: undefined, errorDiagnostic: undefined };
const draftErrorText = {
  'mention-not-member': 'groups.mentionMembersOnly',
  'mention-required': 'groups.mentionRequired',
  'message-too-long': 'groups.messageTooLong',
  'followup-ended': 'groups.supplementEnded',
  'memory-text-required': 'groups.memoryStatus.needsText',
  'relay-topic-required': 'groups.relay.topicRequired',
  'guest-ambiguous': 'groups.guest.ambiguous',
  'leader-unavailable': 'groups.leaderUnavailable',
  'guest-unavailable': 'groups.guest.unavailable',
  'guest-changed': 'groups.guest.changed',
  'group-data-blocked': 'groups.export.dataBlocked',
  'membership-changed': 'groups.sendMembershipChanged',
  'reply-changed': 'groups.replyPicker.changed',
  'route-unavailable': 'groups.routeUnavailable',
  'supergroup-conflict': 'botMode.inputConflict',
  'supergroup-unsupported': 'botMode.inputUnsupported',
  'member-limit': 'groups.memberLimitFailed',
  'send-invalid': 'groups.sendInvalid',
  'send-unavailable': 'groups.sendUnavailable',
  'send-denied': 'groups.sendDenied',
  'engine-denied': 'groups.engineDenied',
  'send-unsupported': 'groups.sendUnsupported',
  'send-not-found': 'groups.sendNotFound',
  'send-failed': 'groups.export.sendFailed',
  conflict: 'groups.conflict',
} as const satisfies Record<NonNullable<GroupDraft['errorCode']>, string>;
const keyOf = (b: BotRecord) => ({ botId: b.id, botCreatedAt: b.createdAt });
const subscribeNoPermission = (_listener: () => void) => () => {};
const subscribeNoGroupView = (_listener: () => void) => () => {};
const emptyGroupViewSnapshot: ReturnType<ReturnType<GroupActions['createView']>['getSnapshot']> = {
  loading: true,
  loaded: false,
  pollIntervalMs: 0,
};
const getEmptyGroupView = () => emptyGroupViewSnapshot;
/** Icon and copy of each '/' row, following the native composer menu's icons. */
const COMMAND_FACE = {
  file: { icon: IconPaperclipOutlineRegular, label: 'groups.commandFile', hint: 'groups.commandFileHint' },
  memory: { icon: IconDatabaseOutlineRegular, label: 'groups.memoryStatus.toggle', hint: 'groups.memoryStatus.hint' },
  model: { icon: IconDataOutlineRegular, label: 'groups.commandModel', hint: 'groups.commandModelHint' },
  permission: { icon: IconShieldOutlineRegular, label: 'groups.commandPermission', hint: 'groups.commandPermissionHint' },
  export: { icon: IconDownloadOutlineRegular, label: 'groups.commandExport', hint: 'groups.commandExportHint' },
  feedback: { icon: IconPaperPlaneOutlineRegular, label: 'groups.commandFeedback', hint: 'groups.commandFeedbackHint' },
} as const;
type Localized = PropsLocale<'dsh-bot'>;
/** A Host-registered native Workspace offered as a group cwd. */
export interface GroupWorkspaceChoice { path: string; title: string }
export function GroupsPanel({
  actions,
  bots,
  onOpenSession,
  initialCreate = false,
  visible = true,
  selectedGroup, onSelectGroup, onOpenBot, onCreateFinished, onRefreshBots, onNotice,
  workspaces, onPickDirectory,
  t,
}: {
  initialCreate?: boolean;
  visible?: boolean;
  /** Native Workspace catalog rows; the group cwd stays immutable after creation. */
  workspaces?: readonly GroupWorkspaceChoice[];
  /** Host-native directory picker; absent keeps a typed-path fallback. */
  onPickDirectory?: () => Promise<string | null>;
  selectedGroup?: PageIdentity;
  onSelectGroup?(value: PageIdentity | undefined): void;
  onOpenBot?(bot: BotRecord): void;
  onCreateFinished?(): void;
  onRefreshBots?(): void;
  onNotice?(text: string, error?: boolean): void;
  actions: GroupActions;
  bots: BotRecord[];
  onOpenSession(id: string): Promise<void>;
} & Localized) {
  const navigation = useSettingsNavigation(t);
  const list = useSyncExternalStore(
    actions.catalog.subscribe,
    actions.catalog.getSnapshot,
    actions.catalog.getSnapshot,
  );
  // The page already shows the restart hint; a second "refresh" notice here would contradict it.
  const pageRestart = useContext(PageRestartContext).notice;
  const [selected, setSelected] = useState<PageIdentity>();
  const [deleting, setDeleting] = useState<GroupRecord>();
  const [deletedName, setDeletedName] = useState<string>();
  const [townNotice, setTownNotice] = useState<{ text: string; error: boolean }>();
  const listRef = useRef<HTMLElement>(null), origin = useRef<HTMLElement | null>(null), scroll = useRef(0);
  const back = () => {
    setSelected(undefined); onSelectGroup?.(undefined);
    requestAnimationFrame(() => { const page = listRef.current?.closest('[data-bots-page]')?.firstElementChild; if (page) page.scrollTop = scroll.current; origin.current?.focus({ preventScroll: true }); });
  };
  const [creating, setCreating] = useState(initialCreate);
  const [created, setCreated] = useState<GroupRecord>();
  const createdRef = useRef<GroupRecord>();
  const startCreate = () => navigation.leave(() => { createdRef.current = undefined; setCreated(undefined); setCreating(true); onRefreshBots?.(); });
  useEffect(() => {
    if (!visible && !initialCreate) {
      setCreating(false);
      createdRef.current = undefined;
      setCreated(undefined);
    }
  }, [visible, initialCreate]);
  const [expandedTurns, setExpandedTurns] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(actions.turnExpansion),
  );
  const choice = onSelectGroup ? selectedGroup : selected;
  const active = list.groups.find(row => row.group.id === choice?.id && row.group.createdAt === choice.createdAt);
  const select = (group: GroupRecord) => {
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    scroll.current = listRef.current?.closest('[data-bots-page]')?.firstElementChild?.scrollTop ?? 0;
    const identity = { id: group.id, createdAt: group.createdAt };
    setSelected(identity); onSelectGroup?.(identity); setCreating(false);
  };
  useStyleSheet('groups', css);
  return (
    <SettingsDrafts.Provider value={navigation.registry}><section className={styles.panel} aria-label={t('groups.title')}>
      {!initialCreate && <h2>{t('groups.title')}</h2>}
      {list.error && !pageRestart && <p role="alert">{t(loadErrorKey(list.error, 'groups.disconnected'))}</p>}
      {deletedName && <p role="status">{t('groups.deleted', { name: deletedName })}</p>}
      {townNotice && <p role={townNotice.error ? 'alert' : 'status'}>{townNotice.text}</p>}
      {list.loading && !list.loaded && <p role="status">{t('groups.loading')}</p>}
      <div className={initialCreate ? styles.content : styles.layout} data-group-selected={!!active || creating}>
        {!initialCreate && <nav ref={listRef} aria-label={t('groups.list')} className={styles.list}>
          <GroupDirectory rows={list.groups} bots={bots} selectedId={!creating ? active?.group.id : undefined}
            onSelect={group => { navigation.leave(() => select(group)); }}
            onDelete={group => { setDeletedName(undefined); setDeleting(group); }}
            onSaveToTown={actions.saveToTown ? (group) => {
              setDeletedName(undefined);
              setTownNotice(undefined);
              return actions.saveToTown?.(groupKey(group)).then(
                () => {
                  if (onNotice) onNotice(t('town.savedNotice'), false);
                  else setTownNotice({ text: t('town.savedNotice'), error: false });
                },
                () => {
                  if (onNotice) onNotice(t('town.errorGeneric'), true);
                  else setTownNotice({ text: t('town.errorGeneric'), error: true });
                },
              );
            } : undefined}
            onOpen={(group, signal) => actions.open(groupKey(group), signal)}
            onCreate={startCreate}
            onRefresh={() => { void actions.catalog.refresh(); }} t={t} />
        </nav>}
        <div className={styles.content}>
          {active && !creating && <Button className={styles.groupBack} variant="ghost" onClick={() => navigation.leave(back)}>{t('navigation.returnTo', { name: t('groups.title') })}</Button>}
          {creating ? (
            <GroupEditor
              key="create"
              creationSaved={Boolean(created)}
              createdName={created?.name}
              bots={bots}
              workspaces={workspaces}
              onPickDirectory={onPickDirectory}
              t={t}
              onCancel={() => { setCreating(false); onCreateFinished?.(); }}
              onSave={async (input) => {
                if (!createdRef.current) {
                  const saved = unwrapGroup(await actions.remote().create(input));
                  createdRef.current = saved;
                  setCreated(saved);
                }
                const g = createdRef.current;
                await actions.catalog.refresh();
                await actions.open(groupKey(g));
                select(g); onCreateFinished?.();
              }}
            />
          ) : active ? (
            <GroupManager
              key={`${active.group.id}:${active.group.createdAt}`}
              expandedTurns={expandedTurns}
              onExpandTurn={(id, expanded) => {
                actions.turnExpansion.set(id, expanded);
                setExpandedTurns((old) => ({ ...old, [id]: expanded }));
              }}
              summary={active}
              onDelete={group => { setDeletedName(undefined); setDeleting(group); }}
              visible={visible}
              onOpenBot={onOpenBot}
              actions={actions}
              bots={bots}
              t={t}
              onOpenSession={onOpenSession}
            />
          ) : (
            list.groups.length ? <p>{t('navigation.selectGroup')}</p> : (
              <div className={styles.emptyState} data-group-empty-state="">
                <p>{t('groups.empty')}</p>
                <Button variant="primary" onClick={startCreate}><IconPlusOutlineRegular size={14} />{t('groups.create')}</Button>
              </div>
            )
          )}
        </div>
      </div>
      {navigation.confirmation}
      {deleting && <GroupDeleteDialog group={deleting} actions={actions} t={t} onClose={() => setDeleting(undefined)}
        onDeleted={group => {
          if (choice?.id === group.id && choice.createdAt === group.createdAt) back();
          setDeletedName(group.name);
        }} />}
    </section></SettingsDrafts.Provider>
  );
}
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
  const modeHintId = useId();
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
  const saveDisabled = busy || paused || (mode === 'leader' && !leader) || needsConsent || (!creationSaved && !canSaveMembers) || playbookOverLimit || starterOverLimit;
  const saveRequirements: string[] = [];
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
          name: name.trim() || formatList(members.map(key => bots.find(bot => bot.id === key.botId && bot.createdAt === key.botCreatedAt)?.name ?? key.botId), t('activity.locale')).slice(0, 120),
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
        <input disabled={busy || creationSaved} placeholder={t('groups.namePlaceholder')} value={creationSaved ? createdName ?? name : name} onChange={(e) => setName(e.target.value)} />
      </label>
      <fieldset aria-describedby={memberHintId}>
        <legend>{t('groups.members')}</legend>
        <p id={memberHintId} role="status">{t(legacyOverLimit ? 'groups.memberLimitLegacy' : 'groups.memberLimit', { count: members.length, limit })}</p>
        {bots.map((b) => {
          const selected = members.some((m) => m.botId === b.id && m.botCreatedAt === b.createdAt);
          return (
            <label key={`${b.id}:${b.createdAt}`}>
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
              {botDisplayName(b)}
            </label>
          );
        })}
      </fieldset>
      {!initial && <p className={styles.modeHint} data-group-create-defaults="">{t('simple.newGroupDefaults')}</p>}
      <GroupEditorMore create={!initial} label={t('groups.createMore')}>
      {!initial && <GroupWorkspaceField cwd={cwd} onChange={setCwd} workspaces={workspaces} onPickDirectory={onPickDirectory}
        disabled={busy || Boolean(creationSaved)} t={t} />}
      <div className={styles.routingSection} data-group-routing-section="">
        <label>
          {t('groups.mode')}
          <select aria-describedby={modeHintId} disabled={busy || creationSaved} value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
            <option value="natural">{t('groups.natural')}</option>
            <option value="mention">{t('groups.mention')}</option>
            <option value="round-robin">{t('groups.round-robin')}</option>
            <option value="leader">{t('groups.leader')}</option>
          </select>
        </label>
        <p id={modeHintId} className={styles.modeHint} data-group-mode-hint="">{t(`groups.modeHint.${mode}`)}</p>
        {mode === 'leader' && <label>{t('groups.leaderLabel')}
          <select data-group-create-leader="" disabled={busy || creationSaved} value={leader ? leaderKey : ''} onChange={event => setLeaderKey(event.target.value)}>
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
        {mode === 'natural' && (
          <div className={styles.onDemandGroup} data-group-ondemand-field="">
            <label className={styles.onDemandToggle}>
              <input type="checkbox" checked={onDemand} disabled={busy || creationSaved} onChange={event => setOnDemand(event.target.checked)} />
              {t('teams.onDemand')}
            </label>
            <p className={styles.modeHint}>{t('teams.onDemandHint')}</p>
          </div>
        )}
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
      {!initial && (
        <>
          <label data-group-auto-allow-export="">
            <input
              type="checkbox"
              checked={autoAllowExport}
              disabled={busy || creationSaved}
              onChange={(e) => setAutoAllowExport(e.target.checked)}
            />
            {t('groups.autoAllowExport')}
          </label>
          <p className={styles.modeHint}>{t('groups.autoAllowExportHint')}</p>
        </>
      )}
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
        <button type="submit" disabled={saveDisabled} aria-describedby={saveRequirements.length > 0 ? saveHintId : undefined}>
          {t(creationSaved ? 'groups.open' : initial ? 'integrations.save' : 'groups.createSubmit')}
        </button>
        <button type="button" disabled={busy} onClick={() => leave(onCancel)}>
          {t('groups.close')}
        </button>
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
/** Compatibility export: all existing routes open the same native modal. */
export function GroupRosterEditor(props: {
  initial: GroupView; actions: GroupActions; bots: BotRecord[]; onClose(): void;
} & Localized) { return <RosterManagement {...props} />; }

export function GroupConversation({
  workspace = false,
  directoryControl,
  executionBridge,
  models,
  permissionState,
  commandServices,
  expandedTurns,
  onExpandTurn,
  summary,
  actions,
  bots,
  onOpenSession,
  t,
}: {
  workspace?: boolean;
  directoryControl?: ReactNode;
  executionBridge?: ExecutionBridge;
  models?: ModelActions;
  permissionState?: GroupPermissionState;
  /** Native command bridge; local group actions remain available without it. */
  commandServices?: GroupCommandServices;
  expandedTurns: Record<string, boolean>;
  onExpandTurn(id: string, expanded: boolean): void;
  summary: GroupSummary;
  actions: GroupActions;
  bots: BotRecord[];
  onOpenSession(id: string): Promise<void>;
} & Localized) {
  const [statisticsSent, setStatisticsSent] = useState<{ turnId: string; followup: boolean; sequence: number }>();
  const { id: groupId, createdAt: groupCreatedAt } = summary.group;
  const sharedCatalog = useMemo(() => workspace ? actions.messageView({ groupId, groupCreatedAt }) : undefined, [actions, workspace, groupId, groupCreatedAt]);
  const [ownedCatalog, setOwnedCatalog] = useState<{ id: string; createdAt: number; source: ReturnType<GroupActions['createView']> }>();
  useEffect(() => {
    if (workspace) { setOwnedCatalog(undefined); return; }
    const source = actions.createView({ groupId, groupCreatedAt });
    setOwnedCatalog({ id: groupId, createdAt: groupCreatedAt, source });
    return () => source.dispose();
  }, [actions, workspace, groupId, groupCreatedAt]);
  const catalog = workspace ? sharedCatalog : (ownedCatalog?.id === groupId && ownedCatalog.createdAt === groupCreatedAt ? ownedCatalog.source : undefined);
  const snapshot = useSyncExternalStore(catalog?.subscribe ?? subscribeNoGroupView, catalog?.getSnapshot ?? getEmptyGroupView, catalog?.getSnapshot ?? getEmptyGroupView);
  const view = snapshot.view;
  // Writes fail until DSH restarts; the draft stays in the composer for copying.
  const restart = useContext(PageRestartContext).groups || requiresRestart(snapshot.error);
  const automaticGroup = Boolean(view?.group.supergroup ?? summary.group.supergroup);
  const runRequest = useSyncExternalStore(actions.runRequests.subscribe, actions.runRequests.getSnapshot);
  const focusRequest = workspace && runRequest?.sessionId === summary.group.rootSessionId ? runRequest : undefined;
  const focusMessageId = focusRequest?.source?.messageId ?? (focusRequest && view?.turns.find(row => row.id === focusRequest.turnId)?.inputMessageId);
  useEffect(() => {
    if (!focusRequest || !focusMessageId) return;
    const { requestId } = focusRequest;
    const group = { groupId, groupCreatedAt };
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && actions.runRequests.getSnapshot()?.requestId === requestId;
    let frame: number | undefined;
    void actions.quotedMessage(group, focusMessageId, controller.signal).then(async message => {
      if (!message || (focusRequest.source && message.seq !== focusRequest.source.seq) || !isCurrent()) return;
      await actions.loadThrough(group, message.seq);
      if (!isCurrent()) return;
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          if (!isCurrent()) return;
          const target = [...document.querySelectorAll<HTMLElement>('[data-workspace-group-message]')].find(element =>
            element.dataset.workspaceGroupMessage === message.id && element.dataset.workspaceGroup === `${groupId}:${groupCreatedAt}`);
          if (!target) return;
          actions.consumeRunRequest(requestId);
          target.scrollIntoView({ block: 'center', behavior: 'smooth' });
          target.focus({ preventScroll: true });
        });
      });
    }).catch(() => {});
    return () => {
      controller.abort();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [actions, focusRequest, focusMessageId, groupId, groupCreatedAt]);
  const readSeq = view?.messages.at(-1)?.seq, readRevision = view?.readRevision;
  useEffect(() => {
    if (!view?.unread || readSeq === undefined || readRevision === undefined) return;
    let active = true, pending = false;
    // An unchanged background snapshot is not published again on focus.
    const markVisible = async () => {
      if (pending || document.visibilityState === 'hidden') return;
      pending = true;
      try {
        unwrapGroup(await actions.remote().markRead({ groupId, groupCreatedAt }, readSeq, readRevision));
        if (active) await Promise.all([...(catalog ? [catalog.refresh()] : []), actions.catalog.refresh()]);
      } catch { pending = false; }
    };
    document.addEventListener('visibilitychange', markVisible);
    void markVisible();
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', markVisible);
    };
  }, [actions, catalog, groupId, groupCreatedAt, readSeq, readRevision, view?.unread]);
  const [mentionIssues, setMentionIssues] = useState<ReturnType<typeof resolveGroupMentions>['issues']>([]);
  const mentionAlerts = new Map(mentionIssues.map(issue => [`${issue.reason}:${issue.mention}`, issue]));
  const [guestIssue, setGuestIssue] = useState<'groupCode.saveFailed' | 'groupCode.revokeFailed' | 'engine.antigravityGroupUnavailable' | 'acp.groupUnavailable' | 'groupCode.unsupported' | 'groups.memoryStatus.needsText' | 'groups.mentionMembersOnly' | 'groups.guest.changed' | 'groups.guest.unsupported' | 'groups.guest.ambiguous' | 'groups.relay.topicRequired'>();
  const rootId = summary.group.rootSessionId;
  const dispatchLifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController(); dispatchLifetime.current = controller;
    return () => controller.abort();
  }, []);
  useSyncExternalStore(actions.draftUpdates.subscribe, actions.draftUpdates.getSnapshot);
  const sharedDraft = actions.draft(rootId);
  const { text: draft, replyTo, uploads, mentions } = sharedDraft;
  const fieldSetter = <K extends keyof typeof sharedDraft>(key: K) => (value: typeof sharedDraft[K] | ((old: typeof sharedDraft[K]) => typeof sharedDraft[K])) =>
    actions.patchDraft(rootId, current => ({ ...current, [key]: typeof value === 'function' ? (value as (old: typeof sharedDraft[K]) => typeof sharedDraft[K])(current[key]) : value }));
  const setDraft = fieldSetter('text'), setReplyTo = fieldSetter('replyTo'), setUploads = fieldSetter('uploads'), setMentions = fieldSetter('mentions');
  const uploadControllers = useRef(new Map<string, AbortController>());
  const incomingReply = useSyncExternalStore(actions.replies.subscribe, actions.replies.getSnapshot);
  useEffect(() => { if (incomingReply?.sessionId === rootId) actions.consumeReply(rootId); }, [actions, incomingReply, rootId]);

  const [editing, setEditing] = useState<GroupView>();
  const [archiving, setArchiving] = useState(false);
  const [commandMenuOpen, setCommandMenuOpen] = useState(false);
  const [localBusy, setBusy] = useState(false), [modelBusy, setModelBusy] = useState(false);
  const permissionSaving = useSyncExternalStore(permissionState?.store.subscribe ?? subscribeNoPermission,
    () => Boolean(permissionState?.rootSessionId === rootId && permissionState?.store.getSnapshot().saving));
  const [syncingScope, setSyncingScope] = useState(false);
  const busy = localBusy || sharedDraft.sending || modelBusy || permissionSaving || syncingScope, error = sharedDraft.error;
  const setError = fieldSetter('error');
  const [older, setOlder] = useState<GroupView['messages']>([]);
  const [hasOlder, setHasOlder] = useState<boolean>();
  const operation = { get current() { return actions.draft(rootId).operation; }, set current(value: { signature: string; request: GroupSend } | undefined) { actions.patchDraft(rootId, current => ({ ...current, operation: value })); } };
  const composer = useRef<HTMLTextAreaElement>(null);
  const attachmentInput = useRef<HTMLInputElement>(null);

  const alive = useRef(true);
  const lock = useRef(false);
  const scopeRequest = useRef(0);
  const inspecting = useRef<GroupEngineReview>();
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      ++scopeRequest.current;
      inspecting.current = undefined;
      actions.patchDraft(rootId, current => ({ ...current, uploads: current.uploads.map(upload => upload.state === 'uploading' ? { ...upload, state: 'uploadFailed' } : upload) }));
      for (const controller of uploadControllers.current.values()) controller.abort();
      uploadControllers.current.clear();
    };
  }, [actions, rootId]);
  const [filesOverLimit, setFilesOverLimit] = useState(false);
  const attach = (files: FileList | null) => {
    // Automatic collaboration admits shared text only. Refuse before upload,
    // even if a file-input event arrives after the group changed or was hidden.
    if (!view || automaticGroup || !files) return;
    const remaining = Math.max(0, GROUP_ATTACHMENT_LIMIT - actions.draft(rootId).uploads.length);
    setFilesOverLimit(files.length > remaining);
    for (const file of Array.from(files).slice(0, remaining)) {
      const id = crypto.randomUUID(), controller = new AbortController();
      uploadControllers.current.set(id, controller);
      setUploads(current => [...current, { id, name: file.name, bytes: file.size, state: 'uploading' }]);
      void actions.upload(view.group.rootSessionId, file, controller.signal).then(receipt => {
        if (alive.current && !controller.signal.aborted)
          setUploads(current => current.map(row => row.id === id ? { ...row, ...receipt, state: 'uploaded' } : row));
      }).catch(() => {
        if (alive.current && !controller.signal.aborted)
          setUploads(current => current.map(row => row.id === id ? { ...row, state: 'uploadFailed' } : row));
      }).finally(() => uploadControllers.current.delete(id));
    }
  };
  const classifyError = (error: unknown, options: {
    isFollowup?: boolean;
    mentionMissingTarget?: boolean;
    isRetry?: boolean;
  } = {}): NonNullable<GroupDraft['errorCode']> => {
    if (error instanceof GroupRouteUnavailable) return 'route-unavailable';
    const mapped = sendErrors.find(code => hasOperationCode(error, code));
    if (mapped) return mapped;
    if (options.isRetry) return 'send-failed';
    if (hasOperationCode(error, 'unavailable')) {
      if (automaticGroup) return 'send-failed';
      return options.isFollowup ? 'followup-ended' : 'send-unavailable';
    }
    if (hasOperationCode(error, 'invalid') || safeErrorCode(error) === 'gateway/input-invalid')
      return options.mentionMissingTarget ? 'mention-required' : 'send-invalid';
    if (hasOperationCode(error, 'approval-denied')) return 'send-denied';
    if (hasOperationCode(error, 'unsupported')) return 'send-unsupported';
    if (hasOperationCode(error, 'not-found')) return 'send-not-found';
    return 'send-failed';
  };
  const perform = async (work: () => Promise<unknown>, options: { isFollowup?: boolean; mentionMissingTarget?: boolean; isRetry?: boolean } = {}) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(false);
    actions.patchDraft(rootId, value => ({ ...value, errorCode: undefined, errorDiagnostic: undefined, checkRoster: false }));
    try {
      await work();
      await Promise.all([...(catalog ? [catalog.refresh()] : []), actions.catalog.refresh()]);
    } catch (error) {
      const diagnostic = safeErrorCode(error);
      const fallback = classifyError(error, options);
      // Host membership validation reports "conflict" for both a deleted Bot and
      // a replacement with the same id. Keep the original send receipt for retries.
      const checkRoster = !automaticGroup && options.isFollowup === false &&
        (['conflict', 'unavailable', 'group-data-blocked'] as const).some(code => hasOperationCode(error, code));
      if (checkRoster) void catalog?.refresh();
      let finalCode: NonNullable<GroupDraft['errorCode']> = fallback;
      actions.patchDraft(rootId, value => {
        finalCode = value.errorCode ?? fallback;
        return {
          ...value,
          checkRoster,
          errorCode: finalCode,
          errorDiagnostic: finalCode === 'send-failed' ? diagnostic : undefined,
        };
      });
      if (finalCode === 'send-failed') {
        if (diagnostic) console.warn('[dsh-bot] Group operation did not complete', { code: diagnostic });
        else console.warn('[dsh-bot] Group operation did not complete');
      }
      setError(true);
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const availableMembers = (view?.members ?? []).filter(m => m.enabled && m.removedAt === undefined && !view?.unavailableMemberIds.includes(m.id));
  const memberBots = bots.filter(bot => availableMembers.some(m => m.bot.botId === bot.id && m.bot.botCreatedAt === bot.createdAt));
  const mentionTargets = availableMembers.map(member => {
    const bot = memberBots.find(candidate => candidate.id === member.bot.botId && candidate.createdAt === member.bot.botCreatedAt);
    return { id: member.id, botId: member.bot.botId, builtinRole: bot?.builtinRole,
      name: bot ? builtinName(bot, t('activity.locale')) : member.bot.botId };
  });
  const guestCandidates = automaticGroup ? [] : bots.filter(bot => !view?.members.some(member =>
    member.removedAt === undefined && member.bot.botId === bot.id && member.bot.botCreatedAt === bot.createdAt));
  const author = replyTo?.speaker?.bot;
  const replyAuthor = author && memberBots.find(bot => bot.id === author.botId && bot.createdAt === author.botCreatedAt);
  const addressed = automaticGroup ? undefined : matchGroupAddress(draft, bots, replyAuthor, memberBots);
  const guest = addressed?.kind === 'match' && guestCandidates.includes(addressed.bot) ? addressed.bot : undefined;
  const via = guest && addressed?.kind === 'match' ? addressed.via : undefined;
  const viaMember = via && mentionTargets.find(member => member.botId === via.id);
  const needsTopic = Boolean(guest && addressed?.kind === 'match' && relayNeedsTopic(addressed.question));
  const topicKey = guest ? JSON.stringify([rootId, via && keyOf(via), keyOf(guest), replyTo?.id, draft]) : undefined;
  const topic = topicKey && sharedDraft.relayTopic?.key === topicKey ? sharedDraft.relayTopic.text : '';
  const quoteExcerpt = needsTopic && replyTo && (!via || replyAuthor === via) ? groupMessagePreview(replyTo?.text) : '';
  const updateTopic = (text: string) => {
    if (!topicKey) return;
    actions.patchDraft(rootId, value => clearDefinitiveError({ ...value, relayTopic: { key: topicKey, text } }));
    setGuestIssue(undefined);
  };
  const resolveMentions = (text: string) => resolveGroupMentions(text, mentionTargets, mentions, sharedDraft.mentionBindings ?? []);
  const limit = view?.memberLimit ?? GROUP_MEMBER_LIMIT;
  const overMemberLimit = (view?.members.filter(member => member.removedAt === undefined).length ?? 0) > limit;
  const memoryIntent = automaticGroup ? undefined : memoryOnlyIntent(draft);
  const suggestedQuote = memoryIntent === 'reference' && !replyTo && sharedDraft.memoryReferenceId
    ? view?.messages.find(row => row.id === sharedDraft.memoryReferenceId) : undefined;
  const followupDelivery = sharedDraft.followup ? view?.deliveries.find(row => row.id === sharedDraft.followup?.deliveryId) : undefined;
  const followupTurn = sharedDraft.followup ? view?.turns.find(row => row.id === sharedDraft.followup?.turnId) : undefined;
  const followupEnded = Boolean(sharedDraft.followup && (
    (followupDelivery && (followupDelivery.state !== 'running' || followupDelivery.skipped)) ||
    (followupTurn && ['completed', 'partial', 'cancelled', 'idle', 'recovery_needed'].includes(followupTurn.state))
  ));
  const memoryConflict = Boolean(sharedDraft.followup && (sharedDraft.memoryStatusOnly || memoryIntent) ||
    sharedDraft.memoryStatusOnly && replyTo && !memoryIntent);
  const draftReady = Boolean(view && !restart && !memoryConflict && uploads.length <= GROUP_ATTACHMENT_LIMIT && !overMemberLimit && !busy && !view.group.archived && !view.reason && view.group.state === 'ready' &&
    (draft.trim() || uploads.length) && uploads.every(row => row.state === 'uploaded'));
  const [modelOpen, setModelOpen] = useState(0), [permissionOpen, setPermissionOpen] = useState(0);
  const commandLauncher = useRef<() => void>();
  const permissionReady = useSyncExternalStore(permissionState?.store.subscribe ?? subscribeNoPermission,
    () => { const value = permissionState?.rootSessionId === rootId ? permissionState.store.getSnapshot() : undefined; return Boolean(value && value.currentValue !== undefined && value.catalog); });
  const usable = Boolean(view && !view.group.archived && view.group.state === 'ready');
  const local = { file: workspace && usable && !busy && !automaticGroup, model: Boolean(models) && usable && !localBusy && !sharedDraft.sending && !permissionSaving,
    memory: usable && !busy && !automaticGroup && !replyTo && !sharedDraft.followup && !sharedDraft.memoryStatusOnly,
    permission: permissionReady && usable && !busy };
  const commandState = useRef({ local }); commandState.current.local = local;
  const commandLabel = (name: GroupCommandName) => t(COMMAND_FACE[name].label);
  const runCommand = (name: GroupCommandName) => {
    if (name === 'file') { if (!automaticGroup) attachmentInput.current?.click(); }
    else if (name === 'memory') {
      if (commandState.current.local.memory) actions.patchDraft(rootId, value => ({ ...value, memoryStatusOnly: true }));
      composer.current?.focus({ preventScroll: true });
    }
    else if (name === 'model') setModelOpen(value => value + 1);
    else if (name === 'permission') setPermissionOpen(value => value + 1);
    else if (name === 'export') commandServices?.exportLog(rootId);
    else commandServices?.feedback(rootId);
  };
  const runRef = useRef(runCommand); runRef.current = runCommand;
  const rootRef = useRef(rootId); rootRef.current = rootId;
  const tRef = useRef(t); tRef.current = t;
  const [commands] = useState<GroupCommandSource>(() => ({
    async rows() {
      const host = await commandServices?.hostCommands(rootRef.current) ?? new Set<string>();
      const offered = availableGroupCommands(host, commandState.current.local, commandServices?.installed ?? (() => false));
      const translate = tRef.current;
      return offered.map(name => ({ name, label: translate(COMMAND_FACE[name].label), description: translate(COMMAND_FACE[name].hint), icon: COMMAND_FACE[name].icon,
        section: translate(name === 'file' || name === 'memory' ? 'groups.commandsAdd' : 'groups.commands') }));
    },
    run(name) { if ((GROUP_COMMANDS as readonly string[]).includes(name)) runRef.current(name as GroupCommandName); },
  }));
  const [review, setReview] = useState<GroupEngineReview>();
  const [approved, setApproved] = useState<{ scope: string; proof: string; instructions: boolean; write?: boolean }[]>([]);
  const refreshScope = useCallback(() => {
    if (!catalog) return;
    const request = ++scopeRequest.current;
    setSyncingScope(true);
    void catalog.refresh().then(() => {
      if (request !== scopeRequest.current) return;
      setSyncingScope(false);
      if (catalog.getSnapshot().error) setApproved([]);
    });
  }, [catalog]);
  useEffect(() => {
    setSyncingScope(false);
    if (!catalog || !permissionState || permissionState.rootSessionId !== rootId) return;
    // The native permission command and projection may arrive in either order.
    // Even a read-only engine's scope includes the root's writable policy.
    const store = permissionState.store;
    let previous = store.getSnapshot();
    const stop = store.subscribe(() => {
      const next = store.getSnapshot();
      const changed = previous.currentValue !== next.currentValue || (previous.saving && !next.saving && !next.saveError);
      previous = next;
      if (changed && catalog.getSnapshot().view?.engines?.length) refreshScope();
    });
    return stop;
  }, [catalog, permissionState, rootId, refreshScope]);
  // A late projection for the same command must not dismiss a fresh review.
  useEffect(() => {
    const current = (scope: string) => view?.engines?.some(route => route.scope === scope);
    setApproved(old => old.every(item => current(item.scope)) ? old : old.filter(item => current(item.scope)));
    if (!review || review.failure) return;
    const invalid = review.recipients.find(({ route }) => !current(route.scope));
    if (invalid) {
      inspecting.current = undefined;
      setReview({ ...review, checks: undefined, failure: invalid.name, stale: true });
    }
  }, [review, view?.engines]);
  const [replyNotice, setReplyNotice] = useState<'changed' | 'failed' | 'refresh'>();
  const chooseReplyMode = async (replyMode: GroupReplyMode | null) => {
    if (!view || automaticGroup || lock.current || busy || !usable) return;
    const key = groupKey(view.group);
    lock.current = true;
    setBusy(true);
    setReplyNotice(undefined);
    setReview(undefined);
    let saved = false;
    try {
      unwrapGroup(await actions.remote().setReplyMode(key, { expectedRevision: view.group.revision, replyMode }));
      saved = true;
      actions.patchDraft(rootId, clearDefinitiveError);
      await actions.refreshRoster(key);
    } catch (cause) {
      if (!saved) await catalog?.refresh();
      if (alive.current) setReplyNotice(saved ? 'refresh' : hasOperationCode(cause, 'conflict') ? 'changed' : 'failed');
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(false);
        composer.current?.focus({ preventScroll: true });
      }
    }
  };
  const explicit = explicitEngineTask(draft);
  const ordinary = !automaticGroup && !guest && !memoryIntent && !sharedDraft.memoryStatusOnly && !sharedDraft.followup;
  const mode = ordinary ? view?.group.replyMode : undefined;
  const recipient = addressed?.kind === 'match' && memberBots.includes(addressed.bot) ? addressed.bot : replyAuthor;
  // A quoted message supplies context to the leader under the default rule.
  // Preview the same recipient that will be asked for engine authorization.
  const configuredLeader = ordinary && view?.group.mode === 'natural' ? view.group.leader : undefined;
  const leader = !mode ? configuredLeader : undefined;
  const direct = leader && addressed?.kind !== 'match'
    ? availableMembers.find(m => m.bot.botId === leader.botId && m.bot.botCreatedAt === leader.botCreatedAt)
    : recipient && mentionTargets.find(member => member.botId === recipient.id);
  const tagged = resolveMentions(draft).memberIds;
  const explicitIds = tagged.length ? tagged : direct ? [direct.id] : [];
  // Undefined means the Host still has to select (on demand, round robin, or all).
  // An empty list is the distinct "post without a reply" case.
  const audience = explicitIds.length ? explicitIds : mode?.kind === 'member' ? [mode.memberId] :
    mode?.kind === 'mentions' ? [] : mode?.kind === 'all' ? mentionTargets.map(m => m.id) : undefined;
  const targetIds = ordinary ? audience ?? [] : [];
  // The Host also supervises an explicitly selected leader, regardless of the saved reply rule.
  const supervisedTarget = !!(configuredLeader && view?.group.supervision && targetIds.length === 1 &&
    availableMembers.some(member => member.id === targetIds[0] && sameBot(member.bot, configuredLeader)));
  const externalLeader = supervisedTarget && view?.engines?.some(route => route.memberId === targetIds[0] && route.inherited);
  const canSend = draftReady && !externalLeader;
  // A quoted author, implicit leader or broadcast cannot use saved write access.
  const explicitTarget = tagged.length === 1 && !/[@＠]everyone\b/iu.test(draft);
  const defaultMember = mode?.kind === 'member' && !explicitIds.length;
  const selectedEngine = !supervisedTarget && targetIds.length === 1 && (explicitTarget || defaultMember) ? view?.engines?.find(r => r.memberId === targetIds[0] && r.inherited) : undefined;
  const handoffPeers = targetIds.length === 1
    ? (view?.engines ?? []).filter(route => route.inherited && route.memberId !== targetIds[0]) : [];
  const canHandoff = ordinary && !explicit && !uploads.length && audience?.length === 1 &&
    view?.group.mode !== 'round-robin' && !supervisedTarget && handoffPeers.length > 0;
  const pageAccess = approved.find(a => a.scope === selectedEngine?.scope);
  const canConfigure = usable && !busy && !restart && !snapshot.error && !view?.reason && !!selectedEngine?.scope;
  const recipientInfo = (route: GroupEngineReview['recipients'][number]['route'], optional = false) => {
    const target = mentionTargets.find(m => m.id === route.memberId);
    const bot = memberBots.find(b => b.id === target?.botId);
    return { route, optional, name: target?.name ?? route.memberId, avatar: {
      id: bot?.id ?? route.memberId, avatar: bot?.avatar, avatarColor: bot?.avatarColor, avatarVariant: bot?.avatarVariant,
    } };
  };
  const openReview = (next: GroupEngineReview) => {
    if (!view) return;
    inspecting.current = next;
    setReview(next);
    void (async () => {
      const checks: InspectedEngine[] = [];
      for (const { route, name } of next.recipients) {
        if (inspecting.current !== next) return;
        try {
          const actual = unwrapGroup(await actions.inspectEngine(groupKey(view.group), route.scope));
          checks.push({ scope: route.scope, ...actual });
        } catch (cause) {
          if (inspecting.current !== next) return;
          inspecting.current = undefined;
          const stale = hasOperationCode(cause, 'dispatch-scope');
          if (stale) { setApproved([]); refreshScope(); }
          setReview(old => old === next ? { ...next, failure: name, stale } : old);
          return;
        }
      }
      if (inspecting.current !== next) return;
      inspecting.current = undefined;
      setReview(old => old === next ? { ...next, checks } : old);
    })();
  };
  const configureAccess = () => {
    if (!canConfigure || !selectedEngine || lock.current || review) return;
    setGuestIssue(undefined);
    const access = selectedEngine.access ?? pageAccess;
    openReview({
      settings: true, key: selectedEngine.scope, recipients: [recipientInfo(selectedEngine)],
      directory: selectedEngine.directory, once: false, round: false,
      canWrite: selectedEngine.hostReview?.writable ?? selectedEngine.writable,
      canRemember: !!selectedEngine.hostReview || selectedEngine.rememberable,
      write: !!access?.write, instructions: !!access?.instructions, remember: !!selectedEngine.access,
    });
  };
  const changeAccess = async (revoke: boolean) => {
    if (!view || !catalog || !review?.settings || !canConfigure || lock.current ||
        !selectedEngine || review.key !== selectedEngine.scope) return;
    const { scope, rememberable, hostReview } = selectedEngine;
    const proof = review.checks?.find(check => check.scope === scope)?.proof;
    if (!revoke && (!proof || review.failure)) return;
    inspecting.current = undefined;
    lock.current = true;
    setBusy(true);
    setReview(undefined);
    setApproved(old => old.filter(a => a.scope !== scope));
    const choice = { instructions: review.instructions, write: review.canWrite && review.write, remember: !!review.remember };
    try {
      const key = groupKey(view.group);
      if (revoke) {
        unwrapGroup(await actions.remote().revokeEngineAccess(key, scope));
        await catalog.refresh();
        if (catalog.getSnapshot().error) throw new GroupRouteUnavailable();
      } else if (proof) {
        const receipt = rememberable || hostReview
          ? unwrapGroup(await actions.remote().setEngineAccess(key, { scope, proof, ...choice }))
          : { scope, proof };
        await catalog.refresh();
        const fresh = catalog.getSnapshot();
        const route = fresh.view?.engines?.find(r => r.scope === receipt.scope && r.memberId === selectedEngine.memberId);
        if (fresh.error || !route || !!route.access !== choice.remember ||
            (route.access && route.access.proof !== receipt.proof)) throw new GroupRouteUnavailable();
        if (alive.current && !choice.remember) setApproved(old => [...old, { ...receipt, ...choice }]);
      }
    } catch {
      if (alive.current) setGuestIssue(revoke ? 'groupCode.revokeFailed' : 'groupCode.saveFailed');
      await catalog.refresh();
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };
  const submit = (round: boolean, consent?: GroupEngineReview, handoff = false) => {
    if (review?.settings) return;
    // Keep unavailable peers discoverable without falling back to a primary-only send.
    if (handoff && (!canHandoff || !handoffPeers.some(route => route.scope))) {
      setReview(undefined);
      setGuestIssue(canHandoff ? unavailableEngineIssue(handoffPeers) : 'groupCode.unsupported');
      return;
    }
    // A bare command typed as the whole draft runs as the command, never as a message, as in the
    // native composer. Like its Enter path, wait for the root's catalog rather than guess from the menu.
    const services = commandServices;
    const bare = !round && uploads.length === 0 ? bareGroupCommand(draft, GROUP_COMMANDS, commandLabel) : undefined;
    if (bare) {
      if (lock.current) return;
      const typed = draft;
      void (services?.hostCommands(rootId) ?? Promise.resolve(new Set<string>())).then(host => {
        const current = actions.draft(rootId);
        if (!alive.current || current.text !== typed || !availableGroupCommands(host, commandState.current.local, services?.installed ?? (() => false)).includes(bare)) return;
        actions.patchDraft(rootId, value => ({ ...value, text: '', mentionBindings: [], mentions: [] }));
        runRef.current(bare);
      });
      return;
    }
    if (!canSend || lock.current || !view) return;
    setGuestIssue(undefined);
    setReplyNotice(undefined);
    if (new TextEncoder().encode(draft.trim()).length > GROUP_TEXT_MAX_BYTES) {
      actions.patchDraft(rootId, value => ({ ...value, error: true, errorCode: 'message-too-long', errorDiagnostic: undefined }));
      return;
    }
    if (memoryIntent === 'reference' && !replyTo && !suggestedQuote && !uploads.length) {
      setGuestIssue('groups.memoryStatus.needsText'); return;
    }
    let resolved = resolveMentions(draft);
    const picked = sharedDraft.mentionBindings?.filter(binding => binding.start >= 0 && draft.slice(binding.start, binding.end) === binding.text) ?? [];
    if (addressed?.kind === 'nonmember-mention' || picked.some(binding => binding.memberId.startsWith('guest:'))) {
      setGuestIssue('groups.mentionMembersOnly'); return;
    }
    if (resolved.issues.length) { setMentionIssues(resolved.issues); return; }
    if (addressed?.kind === 'ambiguous' && (addressed.relay || isGroupDelegation(draft) || !/^[@＠]/u.test(draft.trimStart()) && matchAddressedBot(draft, guestCandidates) &&
        !picked.some(binding => mentionTargets.some(member => member.id === binding.memberId)))) {
      setGuestIssue('groups.guest.ambiguous'); return;
    }
    if (guest && addressed?.kind === 'match') {
      resolved = resolveGroupMentions(addressed.question, mentionTargets);
      if (via && (!viaMember || picked.some(binding => binding.memberId !== viaMember.id))) {
        setGuestIssue('groups.guest.changed'); return;
      }
      if (needsTopic && !topic.trim()) { setGuestIssue('groups.relay.topicRequired'); return; }
      if (round || uploads.length || sharedDraft.followup || sharedDraft.memoryStatusOnly || resolved.memberIds.length || mentions.some(id => id !== viaMember?.id)) {
        setGuestIssue('groups.guest.unsupported'); return;
      }
      if (viaMember) resolved = { ...resolved, memberIds: [viaMember.id] };
    }
    setMentionIssues(resolved.issues);
    if (resolved.issues.length) return;
    const mentionMissingTarget = ordinary && !mode && !round && !recipient && view.group.mode === 'mention' && resolved.memberIds.length === 0;
    if (mentions.some(id => !resolved.memberIds.includes(id)) || (sharedDraft.followup && (uploads.length || resolved.memberIds.length || replyTo))) {
      actions.patchDraft(rootId, value => ({ ...value, error: true, errorCode: 'send-invalid', errorDiagnostic: undefined }));
      return;
    }
    const reference = replyTo ?? suggestedQuote;
    const team = handoff || (!round && !explicit && supervisedTarget);
    // Only a counted discussion requires every peer. Other delegations are
    // optional and the Host never accepts external delegates on uploads.
    const discussion = team && !handoff && !uploads.length && (requestedRounds(draft) ?? 0) > 0;
    const optionalPeer = (id: string) => team && !discussion && !audience?.includes(id);
    const autoRecipient = ordinary && !round && !team && !audience && !explicit
      ? previewAutoRecipient(view, draft, bots) : undefined;
    const routes = !ordinary ? [] :
      (view.engines ?? []).filter(route => {
        if (!route.inherited && !explicit) return false;
        if (optionalPeer(route.memberId)) return !uploads.length && !!route.scope;
        if (round || team) return true;
        if (audience) return audience.includes(route.memberId);
        if (autoRecipient) return autoRecipient.id === route.memberId;
        return view.group.mode !== 'mention';
      });
    if (routes.length && snapshot.error) { setReview(undefined); refreshScope(); return; }
    if (routes.some(route => !route.scope)) {
      setGuestIssue(unavailableEngineIssue(routes));
      return;
    }
    const once = routes.some(r => !r.inherited);
    if ((routes.length && uploads.length) ||
        (explicit && !automaticGroup && (round || resolved.memberIds.length !== 1 || routes.length !== 1 || (routes[0]?.engine??'codex')!==explicit.executor || reference))) {
      setGuestIssue('groupCode.unsupported'); return;
    }
    const consentKey = JSON.stringify([rootId, draft, round, team, handoff, discussion, routes, reference?.id, resolved.memberIds, view.group.replyMode]);
    const route = routes[0];
    const defaultTarget = mode?.kind === 'member' && mode.memberId === route?.memberId &&
      !explicitIds.length && !resolved.memberIds.length && !!route?.rememberable;
    const single = !team && !once && !round && routes.length === 1 && (defaultTarget ||
      (resolved.memberIds.length === 1 && resolved.memberIds[0] === route?.memberId && !/[@＠]everyone\b/iu.test(draft)));
    const canWrite = single && !!route?.writable;
    const saved = single && !consent ? route?.access : undefined;
    if (consent && consent.key !== consentKey) { setReview(undefined); setGuestIssue('groupCode.unsupported'); return; }
    if (routes[0] && !consent && !saved && (team || once || routes.some(r => !approved.some(a => a.scope === r.scope)))) {
      const recipients = routes.map(r => recipientInfo(r, optionalPeer(r.memberId)));
      const next: GroupEngineReview = {
        key: consentKey, team, handoff, round, once, canWrite, write: false, canRemember: single && route?.rememberable,
        recipients, directory: routes[0].directory,
        instructions: !team && !once && routes.every(r => approved.some(a => a.scope === r.scope && a.instructions)),
      };
      openReview(next);
      return;
    }
    const grants = saved && route ? [{ scope: route.scope, proof: saved.proof }] : consent?.checks ?? approved;
    const proof=(scope:string)=>grants.find(r=>r.scope===scope)?.proof ?? '';
    if(routes.some(r=>!proof(r.scope)))return;
    if (consent) {
      setReview(undefined);
      if (!team && !once && !consent.remember) setApproved(old => [
        ...old.filter(a => !routes.some(r => r.scope === a.scope)),
        ...routes.map(r => ({ scope: r.scope, proof: proof(r.scope), instructions: consent.instructions })),
      ]);
    }
    const nextWrite = canWrite && !saved && !consent && approved.find(a => a.scope === route?.scope && a.write);
    const write = canWrite && !!(saved?.write ?? consent?.write ?? nextWrite);
    const allowed = routes.filter(r => !optionalPeer(r.memberId) || !consent?.excluded?.includes(r.memberId));
    const base = {
      ...(allowed.length ? { engines: allowed.map(r => ({
        ...(team && !audience?.includes(r.memberId) ? { delegate: true as const } : {}), ...(r.engine ? { engine: r.engine } : {}),
        ...(defaultTarget && (saved || consent?.remember || write) ? { defaultTarget: true as const } : {}),
        ...(consent?.remember ? { remember: true as const } : {}),
        memberId: r.memberId, scope: proof(r.scope), write,
        instructions: saved?.instructions ?? consent?.instructions ?? approved.find(a => a.scope === r.scope)?.instructions ?? false,
      })) } : {}),
      expectedMembershipRevision: view.group.membershipRevision,
      ...(!automaticGroup && !sharedDraft.followup && view.group.replyMode ? { expectedReplyMode: view.group.replyMode } : {}),
      ...(sharedDraft.followup ? { followup: sharedDraft.followup } : {}),
      ...(!automaticGroup && !sharedDraft.followup && (memoryIntent || !replyTo && sharedDraft.memoryStatusOnly) ? { memoryStatusOnly: true as const } : {}),
      text: draft,
      ...(guest ? { expectedGuest: keyOf(guest) } : {}),
      ...(via ? { expectedRelay: keyOf(via) } : {}),
      ...(needsTopic ? { relayTopic: topic.trim() } : {}),
      memberIds: round ? [] : resolved.memberIds,
      round,
      ...(reference ? { replyTo: reference.id } : {}),
      fileReceiptIds: uploads.flatMap(row => row.receiptId ? [row.receiptId] : []),
    };
    const signatureFor = (engines: GroupSend['engines']) => JSON.stringify({
      expectedReplyMode: base.expectedReplyMode,
      engines,
      followup: base.followup,
      memoryStatusOnly: base.memoryStatusOnly,
      text: base.text,
      expectedGuest: base.expectedGuest,
      expectedRelay: base.expectedRelay,
      relayTopic: base.relayTopic,
      memberIds: base.memberIds,
      round: base.round,
      replyTo: base.replyTo,
      fileReceiptIds: base.fileReceiptIds,
    });
    const signature = signatureFor(base.engines);
    const previous = operation.current;
    // Saving access rotates the proof during admission. If the reply was lost,
    // retry the recorded request verbatim so the Host returns its receipt.
    const isPendingRetry = !!previous && (previous.signature === signature ||
      (!!previous.request.engines?.length && previous.signature === signatureFor(previous.request.engines) &&
        view.turns.some(turn => turn.operationId === previous.request.operationId)));
    if (followupEnded && !isPendingRetry) {
      actions.patchDraft(rootId, value => ({ ...value, error: true, errorCode: 'followup-ended', errorDiagnostic: undefined }));
      return;
    }
    const pending = isPendingRetry ? previous : {
      signature,
      request: { ...base, operationId: `send:${crypto.randomUUID()}` },
    };
    if (!isPendingRetry) operation.current = pending;
    const selectedAtSend = [...mentions];
    actions.patchDraft(rootId, value => ({ ...value, sending: true }));
    void perform(async () => {
      if (typeof actions.send !== 'function') throw new GroupRouteUnavailable();
      let turnId: string | undefined;
      try {
        ({ turnId } = await actions.send(groupKey(view.group), pending.request, dispatchLifetime.current.signal));
      } catch (cause) {
        if (pending.request.engines?.length && hasOperationCode(cause, 'approval-denied')) {
          setApproved([]);
          actions.patchDraft(rootId, current => ({ ...current, errorCode: 'engine-denied' }));
          void catalog?.refresh();
        }
        const confirmFreshView = (): Promise<GroupView | undefined> => {
          const signal = dispatchLifetime.current.signal;
          if (signal.aborted || !alive.current) return Promise.resolve(undefined);
          const pendingView = actions.remote().view(groupKey(view.group), {});
          void pendingView.catch(() => {});
          return new Promise<GroupView | undefined>(resolve => {
            const finish = (value?: GroupView) => {
              signal.removeEventListener('abort', onAbort);
              resolve(value);
            };
            const onAbort = () => finish(undefined);
            signal.addEventListener('abort', onAbort, { once: true });
            if (signal.aborted) { onAbort(); return; }
            void pendingView.then(
              result => {
                if (signal.aborted || !alive.current) { finish(undefined); return; }
                try { finish(groupViewSchema.parse(unwrapGroup(result))); }
                catch { finish(undefined); }
              },
              () => finish(undefined),
            );
          });
        };
        if (!automaticGroup && !pending.request.followup && hasOperationCode(cause, 'conflict')) {
          const fresh = await confirmFreshView();
          // Only release the idempotency key after THIS live remote.view() call succeeds
          // while mounted and proves an updated roster with no recorded turn for this exact operation.
          if (fresh && fresh.group.id === view.group.id && fresh.group.createdAt === view.group.createdAt &&
              (fresh.group.membershipRevision > pending.request.expectedMembershipRevision ||
                !sameGroupReplyMode(fresh.group.replyMode, pending.request.expectedReplyMode)) &&
              !fresh.turns.some(turn => turn.operationId === pending.request.operationId)) {
            actions.patchDraft(rootId, current => current.operation?.request.operationId === pending.request.operationId
              ? { ...current, operation: undefined, errorCode: fresh.group.membershipRevision > pending.request.expectedMembershipRevision
                ? 'membership-changed' : 'reply-changed' } : current);
            void catalog?.refresh();
          }
        } else if (isPendingRetry && !automaticGroup && pending.request.followup && hasOperationCode(cause, 'unavailable')) {
          const fresh = await confirmFreshView();
          const recorded = fresh?.turns.some(turn => turn.operationId === pending.request.operationId ||
            turn.followups?.some(row => row.operationId === pending.request.operationId));
          // Only release an unconfirmed supplement retry after THIS live remote.view() call
          // succeeds while mounted and proves this exact operationId was never persisted.
          if (fresh && fresh.group.id === view.group.id && fresh.group.createdAt === view.group.createdAt && !recorded) {
            const targetTurn = fresh.turns.find(turn => turn.id === pending.request.followup?.turnId);
            const targetDelivery = fresh.deliveries.find(delivery => delivery.id === pending.request.followup?.deliveryId);
            const targetEnded = !targetTurn || !targetDelivery || targetDelivery.state !== 'running' || Boolean(targetDelivery.skipped) ||
              ['completed', 'partial', 'cancelled', 'idle', 'recovery_needed'].includes(targetTurn.state);
            actions.patchDraft(rootId, current => current.operation?.request.operationId === pending.request.operationId
              ? { ...current, operation: undefined, errorCode: targetEnded ? 'followup-ended' : 'send-unavailable' } : current);
            void catalog?.refresh();
          }
        } else if (!isPendingRetry && isDefinitivePreDispatchRejection(cause) && (!automaticGroup || !hasOperationCode(cause, 'unavailable'))) {
          actions.patchDraft(rootId, current => current.operation?.request.operationId === pending.request.operationId
            ? { ...current, operation: undefined } : current);
          if (!automaticGroup && pending.request.followup && hasOperationCode(cause, 'unavailable')) void catalog?.refresh();
        }
        throw cause;
      }
      // Keep the same grant and operation id until the Host acknowledges this turn.
      // The Host independently limits the receipt to a single write execution.
      if (nextWrite && pending.request.engines?.some(r => r.write && r.scope === nextWrite.proof))
        setApproved(old => old.map(a => a === nextWrite ? { ...a, write: false } : a));
      if (turnId && (round || audience?.length !== 0)) setStatisticsSent(previous => ({ turnId, followup: Boolean(pending.request.followup), sequence: (previous?.sequence ?? 0) + 1 }));
      actions.patchDraft(rootId, value => ({ ...value, mentionBindings: value.text === pending.request.text ? [] : value.mentionBindings,
        memoryReferenceId: value.text === pending.request.text ? undefined : value.memoryReferenceId,
        relayTopic: value.relayTopic?.key === topicKey ? undefined : value.relayTopic,
        memoryStatusOnly: pending.request.memoryStatusOnly ? undefined : value.memoryStatusOnly,
        followup: value.followup?.deliveryId === pending.request.followup?.deliveryId ? undefined : value.followup }));
      setDraft((current) => (current === pending.request.text ? '' : current));
        setMentions((current) => (JSON.stringify(current) === JSON.stringify(selectedAtSend) ? [] : current));
        setReplyTo(current => current?.id === pending.request.replyTo ? undefined : current);
        setUploads(current => current.filter(row => !row.receiptId || !pending.request.fileReceiptIds?.includes(row.receiptId)));
        operation.current = undefined;
        if (alive.current) setFilesOverLimit(false);
    }, { isFollowup: Boolean(pending.request.followup), mentionMissingTarget, isRetry: isPendingRetry }).finally(() => actions.patchDraft(rootId, value => ({ ...value, sending: false })));
  };
  useStyleSheet('groups', css, Boolean(catalog && view));
  if (!catalog || !view)
    return (
      <p role={snapshot.error ? 'alert' : 'status'}>
        {t(restart ? 'errors.restartRequired' : snapshot.error ? 'groups.disconnected' : 'groups.loading')}
      </p>
    );
  const members = view.members.filter((m) => m.enabled && m.removedAt === undefined);
  const unavailable = error && sharedDraft.checkRoster && !automaticGroup && !sharedDraft.followup
    ? members.filter(member => view.unavailableMemberIds.includes(member.id)).map(({ bot }) => {
        const name = rosterMemberName(view, bot, bots);
        return name === bot.botId ? name : `${name} (${bot.botId})`;
      }) : [];
  const lookup = (memberId: string) => {
    const m = view.members.find((m) => m.id === memberId);
    return bots.find((b) => b.id === m?.bot.botId && b.createdAt === m.bot.botCreatedAt);
  };
  const messages = [...new Map([...older, ...view.messages].map((m) => [m.id, m])).values()].sort(
    (a, b) => a.seq - b.seq,
  );
  return (
    <article className={`${styles.conversation} ${workspace ? `${styles.panel} ${styles.workspace}` : ''}`} aria-label={view.group.name} data-workspace-group-composer={workspace ? view.group.rootSessionId : undefined}>
      {workspace && !automaticGroup && <GroupTaskHistory name={id=>lookup(id)?.name} view={view} actions={actions} t={t} />}
      {view.group.state === 'ready' && !view.group.archived && !view.hasEarlier && !view.messages.length && !view.turns.length && (
        <>
          <p role="status" data-group-empty-conversation="">{t('groups.emptyConversation')}</p>
          {(view.group.playbook || view.group.starterPrompt) && (
            <div
              data-group-starter-hint=""
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '8px',
                padding: '8px 12px',
                marginBottom: '8px',
                borderRadius: '8px',
                border: '1px solid var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-secondary)',
                fontSize: '0.875rem',
              }}
            >
              <span>{view.group.starterPrompt ?? t('town.groupReadyHint')}</span>
              {view.group.starterPrompt && (
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  data-group-fill-starter=""
                  disabled={busy}
                  onClick={() => {
                    const starter = view.group.starterPrompt ?? '';
                    setDraft(starter);
                    actions.patchDraft(rootId, value => clearDefinitiveError({ ...value, text: starter, mentionBindings: [], mentions: [] }));
                    composer.current?.focus({ preventScroll: true });
                  }}
                >
                  {t('town.fillStarter')}
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {overMemberLimit && <p role="status">{t('groups.memberLimitBlocked', { limit })}</p>}
      {(restart || error || snapshot.error) && <p role="alert">{restart ? t('errors.restartRequired') : unavailable.length ? <>
        {sharedDraft.errorCode === 'group-data-blocked' && <>{t('groups.export.dataBlocked')} </>}
        {sharedDraft.errorCode === 'send-failed' && <>{t('groups.export.sendFailed')} </>}
        {t('groups.sendUnavailableMembers', { members: formatList(unavailable, t('activity.locale')) })}
        {workspace && !view.group.archived && view.group.state === 'ready' &&
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(view)}>{t('groups.roster.manage')}</Button>}
      </> : <>{t(error ? draftErrorText[sharedDraft.errorCode ?? 'conflict'] : 'groups.disconnected', {
        limit, members: members.map(m => lookup(m.id)?.name ?? m.bot.botId).join(', '),
      })}{error && sharedDraft.errorCode === 'send-failed' && sharedDraft.errorDiagnostic ? ` (${sharedDraft.errorDiagnostic})` : ''}</>}</p>}
      {(view.reason || view.group.state !== 'ready') && <p role="alert">{t('groups.recovery')}</p>}
      {editing && (
        <GroupRosterEditor bots={bots} actions={actions} initial={editing} t={t} onClose={() => setEditing(undefined)} />
      )}
      {!workspace && <>
      <h3>{view.group.name}</h3>
      <div className={styles.bar}>
        <span>{t(view.group.leader ? 'groups.leader' : `groups.${view.group.mode}`)}</span>
        <button type="button" disabled={view.group.archived || view.group.state !== 'ready' || !!view.group.supergroup} onClick={() => setEditing(view)}>
          {t('groups.roster.manage')}
        </button>
        <button
          type="button"
          disabled={busy || view.group.archived}
          onClick={() => setArchiving(true)}
        >
          {t('groups.archive')}
        </button>
      </div>
      {archiving && (
        <Modal title={t('groups.archiveConfirmTitle')} busy={busy} onClose={() => setArchiving(false)} t={t}>
          <div className={dialogStyles.editorBody}>
            <p>{t('groups.archiveConfirm', { name: view.group.name })}</p>
          </div>
          <footer className={dialogStyles.dialogFooter}>
            <Button disabled={busy} onClick={() => setArchiving(false)}>{t('actions.cancel')}</Button>
            <Button
              className={dialogStyles.dangerButton}
              disabled={busy || view.group.archived}
              onClick={() => {
                setArchiving(false);
                void perform(async () =>
                  unwrapGroup(await actions.remote().archive(groupKey(view.group), view.group.revision)),
                );
              }}
            >
              {t('groups.archive')}
            </Button>
          </footer>
        </Modal>
      )}
      <p>{t('navigation.memberCount', { count: view.members.filter(member => member.removedAt === undefined).length })}</p>
      <GroupMembersView view={view} bots={bots} actions={actions} executionBridge={executionBridge} t={t} />
      {(hasOlder ?? view.hasEarlier) && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            void perform(async () => {
              const key = groupKey(view.group);
              const page = checkedGroupView(key, unwrapGroup(await actions.remote().view(key, { beforeSeq: messages[0]?.seq })));
              if (alive.current) {
                setOlder((old) => [...page.messages, ...old]);
                setHasOlder(page.hasEarlier);
              }
            });
          }}
        >
          {t('groups.older')}
        </button>
      )}
      <GroupTimeline
        actions={actions}
        view={view}
        messages={messages}
        lookup={lookup}
        expanded={expandedTurns}
        onExpand={onExpandTurn}
        busy={busy}
        onCancel={(turn) => {
          void perform(() => stopDisplayedTurn(actions, view, turn));
        }}
        onOpenSession={onOpenSession}
        onOpenAttachment={async (messageId, attachmentId) => {
          unwrapGroup(await actions.remote().openAttachment(groupKey(view.group), messageId, attachmentId));
        }}
        onPreviewAttachment={(_messageId, attachment) => actions.imageUrl(rootId, attachment)}
        onReply={message => {
          setReplyTo(message);
          composer.current?.focus({ preventScroll: true });
        }}
        t={t}
      />
      </>}
      {review && <GroupEngineConsent review={review} t={t} onChange={setReview}
        canConfirm={review.settings ? canConfigure && review.key === selectedEngine?.scope : canSend && !snapshot.error}
        onRevoke={review.settings && (selectedEngine?.access || pageAccess) ? () => void changeAccess(true) : undefined}
        onClose={() => { inspecting.current = undefined; setReview(undefined); }}
        onConfirm={() => review.settings ? void changeAccess(false) : submit(review.round, review, !!review.handoff)} />}
      <form
        className={styles.composer}
        onSubmit={(e) => {
          e.preventDefault();
          submit(false);
        }}
      >
        <GroupExportQueue key={JSON.stringify(groupKey(view.group))} view={view} bots={bots} actions={actions} autoPreviewLatest t={t} />
        {!automaticGroup && sharedDraft.memoryStatusOnly && <div className={styles.memoryStatusTag} data-group-memory-status="" role="status" title={t('groups.memoryStatus.hint')}>
          <IconDatabaseOutlineRegular size={16} /><span>{t('groups.memoryStatus.toggle')}</span>
          <Button variant="ghost" size="sm" type="button" data-group-memory-cancel="" aria-label={t('groups.memoryStatus.cancel')} title={t('groups.memoryStatus.cancel')}
            disabled={busy} onMouseDown={event => event.preventDefault()} onClick={() => { actions.patchDraft(rootId, value => clearDefinitiveError({ ...value, memoryStatusOnly: undefined })); composer.current?.focus({ preventScroll: true }); }}>×</Button>
        </div>}
        {suggestedQuote && <div className={styles.replyPreview} role="status" data-group-memory-reference="">
          <strong>{t('groups.memoryStatus.reference', { name: suggestedQuote.speaker?.name ?? t('groups.you') })}</strong>
          <span>{groupMessagePreview(suggestedQuote.text)}</span>
        </div>}
        {memoryConflict && <p role="alert">{t('groups.memoryStatus.incompatible')}</p>}
        {replyTo && <div className={styles.replyPreview} role="status">
          <strong>{t('groups.replying', { name: replyTo.speaker?.name ?? t('groups.you') })}</strong>
          <span>{groupMessagePreview(replyTo.text)}</span>
          <button type="button" onClick={() => { actions.patchDraft(rootId, value => clearDefinitiveError({ ...value, replyTo: undefined })); composer.current?.focus({ preventScroll: true }); }}>
            {t('groups.clearReply')}
          </button>
        </div>}
        {sharedDraft.followup && <div className={styles.replyPreview} role="status">
          {t('groups.supplement')} · {lookup(followupDelivery?.memberId ?? '')?.name ?? t('groups.unavailable')}
          {followupEnded && !(sharedDraft.operation?.request.followup?.deliveryId === sharedDraft.followup.deliveryId && sharedDraft.operation?.request.followup?.turnId === sharedDraft.followup.turnId) && <span> · {t('groups.supplementEndedShort')}</span>}
          <button type="button" onClick={() => actions.patchDraft(rootId, value => clearDefinitiveError({ ...value, followup: undefined }))}>{t('groups.close')}</button>
        </div>}
        <GroupComposerInput sessionId={rootId} text={draft} quiet={mode?.kind === 'mentions' && !explicitIds.length} bindings={sharedDraft.mentionBindings ?? []} targets={mentionTargets} inputRef={composer} t={t}
          commands={commands} commandLauncher={commandLauncher} onCommandMenuOpenChange={setCommandMenuOpen}
          onChange={(text, mentionBindings) => {
            actions.patchDraft(rootId, value => clearDefinitiveError({ ...value, text, mentionBindings, mentions: [],
              memoryReferenceId: !automaticGroup && !value.replyTo && !value.followup && memoryOnlyIntent(text) === 'reference'
                ? (memoryOnlyIntent(value.text) === 'reference' ? value.memoryReferenceId : singleMemoryReference(view)?.id) : undefined }));
            setMentionIssues([]); setGuestIssue(undefined);
          }} onSubmit={() => submit(false)} />
        <label hidden={workspace} style={workspace ? { display: 'none' } : undefined}>
          {t('groups.attach')}
          <input ref={attachmentInput} type="file" multiple disabled={busy || view.group.archived || automaticGroup} onChange={event => {
            attach(event.currentTarget.files); event.currentTarget.value = '';
          }} />
        </label>
        {(filesOverLimit || uploads.length > GROUP_ATTACHMENT_LIMIT) && <p role="alert">{t('groups.attachmentLimit', { limit: GROUP_ATTACHMENT_LIMIT })}</p>}
        {uploads.length > 0 && <ul className={styles.attachments} aria-label={t('groups.attachments')}>
          {uploads.map(upload => <li key={upload.id}>
            <span>{upload.name} · {formatBytes(upload.bytes, t('activity.locale'))} · {t(`groups.${upload.state}`)}</span>
            <button type="button" disabled={busy} aria-label={t('groups.removeAttachment', { name: upload.name })} onClick={() => {
              setFilesOverLimit(false);
              uploadControllers.current.get(upload.id)?.abort();
              actions.patchDraft(rootId, value => clearDefinitiveError({ ...value, uploads: value.uploads.filter(row => row.id !== upload.id) }));
            }}>{t('groups.removeAttachment', { name: upload.name })}</button>
          </li>)}
        </ul>}
        {guest && via && <p role="status" data-group-relay-route="">{t('groups.relay.hint', { sender: via.name, guest: guest.name })}</p>}
        {needsTopic && topicKey && <>
          <label>{t('groups.relay.topicLabel')}
            <input type="text" data-group-relay-topic="" maxLength={2048} value={topic} disabled={busy}
              onChange={event => updateTopic(event.currentTarget.value)} />
          </label>
          {quoteExcerpt && !topic && <button type="button" disabled={busy} onClick={() => updateTopic(quoteExcerpt)}>
            {t('groups.relay.useQuoteExcerpt')}
          </button>}
        </>}
        {guest && !via && replyTo && <p role="status">{t('groups.guest.quoteHint', { name: guest.name })}</p>}
        {externalLeader && <p role="alert" data-group-supervision-model="">{t('groups.supervisionNativeLeader')}</p>}
        {guestIssue && <p role="alert">{t(guestIssue)}</p>}
        {replyNotice && <p role="alert">{t(`groups.replyPicker.${replyNotice}`)}</p>}
        {Array.from(mentionAlerts, ([key, issue]) => (
          <p role="alert" key={key}>
            @{issue.mention} ·{' '}
            {t(issue.reason === 'ambiguous' ? 'groups.ambiguousMention' : 'groups.mentionMembersOnly')}
          </p>
        ))}
        {!workspace && <p>{t('groups.routingHint')}</p>}
        <div className={`${styles.bar} ${styles.composerFooter}`} title={t('groups.keyboardHint')}>
          <Button variant="ghost" size="sm" className={styles.attachAction} aria-label={t(automaticGroup ? 'groups.commands' : 'groups.addOrCommand')} title={t(automaticGroup ? 'groups.commands' : 'groups.addOrCommand')} aria-haspopup="listbox" aria-expanded={commandMenuOpen}
            data-group-command-launcher="" disabled={view.group.archived} onMouseDown={event => event.preventDefault()} onClick={() => commandLauncher.current?.()}><IconPlusOutlineMedium size={14} /></Button>
          {ordinary && <GroupReplyPicker group={view.group} members={mentionTargets} bots={memberBots} explicitIds={explicitIds}
            disabled={busy || !usable || restart || !!review} onChoose={next => void chooseReplyMode(next)} t={t} />}
          {permissionState && permissionState.rootSessionId === rootId && <GroupPermissionControl state={permissionState} cwd={view.group.cwd} disabled={busy || view.group.archived || view.group.state !== 'ready'} openRequest={permissionOpen || undefined} t={t} />}
          {directoryControl}
          {canHandoff && <Button type="button" variant="ghost" size="sm" disabled={!canSend || !!review}
            title={t('groupCode.handoffHint')} onClick={() => submit(false, undefined, true)}>
            {t('groupCode.handoff')}
          </Button>}
          {selectedEngine && (selectedEngine.rememberable || selectedEngine.hostReview || selectedEngine.access || pageAccess) &&
            <Button type="button" variant="ghost" size="sm" className={`${styles.modelTrigger} ${styles.engineAccess}`} title={t('groupCode.review')}
              disabled={!canConfigure || !!review} onClick={configureAccess}>
              {t(selectedEngine.access?.write ? 'groupCode.edit' : pageAccess?.write ? 'groupCode.editNext' : 'groupCode.read',
                { engine: engineName(selectedEngine) })}
            </Button>}
          {!directoryControl && <span className={styles.keyboardHint}>{t('groups.keyboardHint')}</span>}
          {models && <GroupModelControl group={view.group} members={view.members} bots={bots} actions={actions} models={models} disabled={localBusy || sharedDraft.sending || permissionSaving || view.group.archived || view.group.state !== 'ready'} openRequest={modelOpen || undefined} onBusyChange={setModelBusy} onSaved={() => catalog.refresh()} t={t} />}
          <div className={styles.sendActions}>
          <Button variant="primary" size="sm" className={styles.sendAction} aria-label={t('groups.send')} title={t('groups.send')}
            type="submit"
            disabled={!canSend}
          >
            {workspace ? <IconSendOutlineMedium size={16} /> : t('groups.send')}
          </Button>
          {view.group.mode !== 'natural' && <button
            type="button"
            disabled={!canSend}
            onClick={() => submit(true)}
          >
            {t('groups.round')}
          </button>}
          </div>
        </div>
      </form>
      {workspace && executionBridge?.statistics && <GroupStatisticsBar key={`${view.group.id}:${view.group.createdAt}`} view={view} bridge={executionBridge} bots={bots} sent={statisticsSent} t={t} />}
    </article>
  );
}

function GroupManager({ summary, actions, bots, t, onOpenBot, visible, onDelete }: Parameters<typeof GroupConversation>[0] & {
  onOpenBot?(bot: BotRecord): void; visible?: boolean; onDelete(group: GroupRecord): void;
}) {
  return <GroupOverview summary={summary} actions={actions} bots={bots} onOpenBot={onOpenBot}
    onDelete={onDelete} visible={visible} t={t} />;
}
