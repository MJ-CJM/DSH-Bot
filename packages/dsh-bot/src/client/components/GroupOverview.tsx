import { groupChoice } from './group-choice.js';
import { executorNames } from '../../shared/external-dispatch.js';
import { GroupCodingTask } from './GroupCodingTask.js';
import { TeamRecipes } from './TeamRecipes.js';
import { MemberRemovalDialog } from './MemberRemovalDialog.js';
import { InlineRosterManagement, memberEditingReason, rosterMemberName } from './RosterManagement.js';
import { GroupExportSettings } from './GroupExportSettings.js';
import { turnExportStatus } from './GroupExportReview.js';
import { deliveryPresentation } from '../group-turn-status.js';
import { GroupDeleteDialog } from './GroupDeleteDialog.js';
import { useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button, Menu, PathLabel, SegmentedTabs, StateDot } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupMember, GroupRecord, GroupSummary, GroupView } from '../../shared/groups.js';
import { GROUP_PLAYBOOK_MAX_BYTES, GROUP_STARTER_MAX_CHARS, groupKey } from '../../shared/groups.js';
import { sameBot } from '../../shared/identity.js';
import { GROUP_MEMBER_LIMIT } from '../../shared/group-limits.js';
import { utf8Bytes, type BotRecord } from '../../shared/schema.js';
import type { GroupActions } from '../groups-state.js';
import { unwrapGroup } from '../groups-state.js';
import type { ExecutionBridge } from '../group-execution.js';
import type { GroupPermissionState } from '../group-permission-state.js';
import { type GroupActivityFocus, guestQuestionStatus, groupMemberModel, groupTurnFailure, groupTurnParticipants, groupTurnQuestion, latestMemberDelivery, recentGroupTurns } from '../group-management.js';
import { groupFailureText } from '../group-failure.js';
import { groupQuestionDraft } from '../group-recall.js';
import { PageRestartContext, requiresRestart } from '../restart-required.js';
import { GroupChannelBadge } from './GroupChannelBadge.js';
import { BotAvatar } from './BotAvatar.js';
import { GroupAvatar } from './GroupAvatar.js';
import { GroupStatisticsBar } from './GroupStatistics.js';
import { Modal } from './Modal.js';
import { RetainedPanel } from './RetainedPanel.js';
import { useGroupDirectory } from '../use-group-directory.js';
import { GroupMaterialsList } from './GroupMaterials.js';
import { GroupConcurrencyControl } from './GroupConcurrencyControl.js';
import { GroupBehavior } from './GroupBehavior.js';
import { GroupDefaultReply } from './GroupDefaultReply.js';
import { replyLabels, replyName, replyTargets } from '../group-reply.js';
import { useSettingsDraft, useSettingsLeave } from './SettingsNavigation.js';
import { FollowUpPanel, type FollowUpNavigation } from '../proactive/FollowUpPanel.js';
import { followUpSessionTarget } from '../proactive/follow-up-state.js';
import dialogStyles from '../styles/bots.module.css';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/groups.module.css?inline';
import styles from '../styles/groups.module.css';

export type GroupOverviewSection = 'members' | 'rules' | 'activity' | 'materials' | 'settings';
const mainSections = ['members', 'materials', 'settings'] as const;
type MainSection = typeof mainSections[number];
const labels = { members: 'groups.view.members', materials: 'botMode.materials', settings: 'groups.view.settings' } as const;

// Old rules links open the same editor at the top of Settings. Activity is
// a child of Members. Preserve the underlying run focus when opening a link.
export function GroupTabs({ uid, section, onChange, compact, t }: PropsLocale<'dsh-bot'> & {
  uid: string; section: GroupOverviewSection; onChange(section: MainSection): void; compact?: boolean;
}) {
  const value = section === 'rules' ? 'settings' : section === 'activity' ? 'members' : section;
  const tabs = mainSections.map(key => ({
    value: key, label: t(labels[key]), id: `${uid}-${key}`, panelId: `${uid}-${key}-panel`,
  })) as [import('@deepseek-ai/dsh-client-ui-primitives').SegmentedTab<MainSection>, ...import('@deepseek-ai/dsh-client-ui-primitives').SegmentedTab<MainSection>[]];
  return <div className={compact ? styles.groupDetailsTabs : styles.overviewTabs}>
    <SegmentedTabs label={t(compact ? 'botMode.detailsAndMaterials' : 'groups.manage')} value={value} items={tabs} onChange={onChange} />
  </div>;
}

const noMembersView = () => undefined;
const subscribeNoMembersView = () => () => {};

function canEditMembers(view: GroupView) {
  return view.group.state === 'ready' && !view.group.archived && !view.group.supergroup;
}

function MemberEditAction({ view, onEdit, onActivity, disabled, t }: { view: GroupView; onEdit(view: GroupView): void; onActivity?(): void; disabled?: boolean } & PropsLocale<'dsh-bot'>) {
  const count = view.members.filter(member => member.removedAt === undefined).length;
  const limit = view.memberLimit ?? GROUP_MEMBER_LIMIT;
  const label = t('groups.roster.editInline');
  return <div className={styles.rosterHeading}>
    <strong>{t('groups.memberCapacity', { count, limit })}</strong>
    <div className={styles.settingsBlockActions}>
      {onActivity && <Button variant="ghost" size="sm" data-group-open-activity="" onClick={onActivity}>{t('groups.view.activity')}</Button>}
      <Button variant="outline" size="sm" disabled={disabled} data-group-edit-members="" onClick={() => onEdit(view)}>{label}</Button>
    </div>
  </div>;
}

function useMemberProfile(actions: GroupActions | undefined, onOpen: ((bot: BotRecord) => void) | undefined,
  groupId: string, createdAt: number, active = true) {
  const request = useRef<{ groupId: string; createdAt: number; attempt: number }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
    if (!active) return;
    request.current = { groupId, createdAt, attempt: 0 };
    return () => { request.current = undefined; };
  }, [groupId, createdAt, active]);
  const open = async (bot: BotRecord) => {
    const scope = request.current;
    if (!onOpen || !scope || !active || scope.groupId !== groupId || scope.createdAt !== createdAt) return;
    const attempt = ++scope.attempt;
    const currentRequest = () => request.current === scope && attempt === scope.attempt;
    setFailed(false);
    try {
      const current = actions?.readMemberProfile ? await actions.readMemberProfile(bot) : bot;
      if (currentRequest()) onOpen(current);
    } catch {
      if (currentRequest()) setFailed(true);
    }
  };
  return { open, failed };
}

/** Compact roster in the details sidebar. Opening this list never starts a member. */
export function GroupMembersList({ summary, actions, bots, onOpenBot, onEdit, openBotLabel, t }: {
  summary: GroupSummary;
  actions: GroupActions;
  bots: readonly BotRecord[];
  onOpenBot?(bot: BotRecord): void;
  onEdit?(view: GroupView): void;
  /** Describe the caller's actual destination; ordinary management opens a profile. */
  openBotLabel?: string;
} & PropsLocale<'dsh-bot'>) {
  const [removing, setRemoving] = useState<{ view: GroupView; member: GroupMember }>();
  const [memberMenu, setMemberMenu] = useState<string>();
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const { id, createdAt } = summary.group;
  const profile = useMemberProfile(actions, onOpenBot, id, createdAt);
  const [owned, setOwned] = useState<{ id: string; createdAt: number; source: ReturnType<GroupActions['createView']> }>();
  useEffect(() => {
    const source = actions.createView({ groupId: id, groupCreatedAt: createdAt });
    setOwned({ id, createdAt, source });
    return () => source.dispose();
  }, [actions, id, createdAt]);
  const catalog = owned?.id === id && owned.createdAt === createdAt ? owned.source : undefined;
  const snapshot = useSyncExternalStore(catalog?.subscribe ?? subscribeNoMembersView, catalog?.getSnapshot ?? noMembersView, catalog?.getSnapshot ?? noMembersView);
  const restart = useContext(PageRestartContext).groups || requiresRestart(snapshot?.error);
  useStyleSheet('groups', css);
  const view = snapshot?.view;
  const matched = view?.group.id === id && view.group.createdAt === createdAt && view.group.rootSessionId === summary.group.rootSessionId;
  if (!view || !matched) return <section className={styles.compactMembers} aria-label={t('groups.members')}>
    <p role={restart || snapshot?.error || view ? 'alert' : 'status'}>{t(restart ? 'errors.restartRequired' : snapshot?.error || view ? 'groups.disconnected' : 'groups.loading')}</p>
    {(snapshot?.error || view) && !restart && <button className={styles.compactMemberRetry} type="button" onClick={() => { void catalog?.refresh(); }}>{t('bots.refresh')}</button>}
  </section>;
  const editingReason = memberEditingReason(view);
  const members = view.members.filter(member => member.removedAt === undefined).sort((a, b) => a.order - b.order);
  return <section className={styles.compactMembers} aria-label={t('groups.members')} data-group-members-list={id}>
    {onEdit && canEditMembers(view) && <MemberEditAction view={view} onEdit={onEdit} disabled={Boolean(snapshot?.error)} t={t} />}
    {(restart || snapshot?.error) && <p role="alert">{t(restart ? 'errors.restartRequired' : 'groups.disconnected')}{!restart && <> <button className={styles.compactMemberRetry} type="button" onClick={() => { void catalog?.refresh(); }}>{t('bots.refresh')}</button></>}</p>}
    {members.length === 0 && <p>{t('navigation.memberCount', { count: 0 })}</p>}
    {profile.failed && <p role="alert">{t('errors.detailMissing')}</p>}
    {editingReason && <p role="status">{t(editingReason)}</p>}
    {members.map(member => {
      const bot = bots.find(row => row.id === member.bot.botId && row.createdAt === member.bot.botCreatedAt);
      const speaker = view.messages.find(message => message.speaker?.bot.botId === member.bot.botId && message.speaker.bot.botCreatedAt === member.bot.botCreatedAt)?.speaker;
      const baseName = bot?.name ?? speaker?.name ?? member.bot.botId;
      const name = members.some(peer => peer.id !== member.id && rosterMemberName(view, peer.bot, bots) === baseName) ? `${baseName} · ${member.bot.botId}` : baseName;
      const unavailable = !bot || view.unavailableMemberIds.includes(member.id);
      const delivery = latestMemberDelivery(view, member.id, row => row.bot.botId === member.bot.botId && row.bot.botCreatedAt === member.bot.botCreatedAt);
      const model = groupMemberModel(view.group, member, bot);
      const route = view.engines?.find(r => r.memberId === member.id && r.inherited);
      const modelText = route ? route.engineName ?? executorNames[route.engine ?? 'codex'] : model.selection ? `${model.selection.provider} / ${model.selection.model}` : bot ? t(model.source) : t('groups.unavailable');
      const assignedRole = view.group.memberRoles?.find(row => sameBot(row.bot, member.bot))?.role.trim();
      const description = bot?.description.trim();
      const status = delivery && deliveryPresentation(view, delivery);
      const state = unavailable ? t('groups.unavailable') : !member.enabled ? t('navigation.memberDisabled') : t(status?.label ?? 'groups.ready');
      const navigationLabel = `${name} · ${openBotLabel ?? t('chat.profile')}`;
      return <article key={member.id} className={styles.compactMember} data-group-member={member.id} data-group-member-state={unavailable ? 'unavailable' : !member.enabled ? 'disabled' : status?.state ?? 'ready'}>
        <BotAvatar size={32} bot={bot ?? { id: member.bot.botId, avatar: speaker?.avatar, avatarColor: speaker?.avatarColor, avatarVariant: speaker?.avatarVariant }} />
        <div className={styles.compactMemberBody}>
          <div className={styles.compactMemberHeading}>
            {bot && onOpenBot ? <button type="button" className={styles.compactMemberLink} title={navigationLabel} aria-label={navigationLabel} onClick={() => { void profile.open(bot); }}><strong className={styles.compactMemberLinkLabel}>{name}</strong><span className={styles.compactMemberArrow} aria-hidden="true">↗</span></button> : <strong className={styles.compactMemberName} title={name}>{name}</strong>}
            <span className={styles.compactMemberState} title={state}>{state}</span>
          </div>
          {bot && <GroupChannelBadge bot={bot} source={actions.channelRoster} t={t} />}
          {assignedRole && <p className={styles.compactMemberAssignedRole} data-group-member-role={member.id} title={`${t('groups.collaboration.memberRoleBadge')}: ${assignedRole}`}>{t('groups.collaboration.memberRoleBadge')}: {assignedRole}</p>}
          {description && description !== name && description !== bot?.id && !/^bot-[a-z0-9-]+$/i.test(description) && <p className={styles.compactMemberRole} title={description}>{description}</p>}
          <p className={styles.compactMemberModel} title={`${t('groups.model')}: ${modelText}${!route && model.selection ? ` · ${t(model.source)}` : ''}`} data-group-member-model-source={model.selection || bot ? model.source : undefined}>
            <span className={styles.compactMemberModelValue}>{t('groups.model')}: {modelText}</span>{model.selection && <span className={styles.compactMemberModelSource}>{t(model.source)}</span>}
          </p>
        </div>
        {canEditMembers(view) && <Menu open={memberMenu === member.id} onClose={() => setMemberMenu(undefined)} align="end" portal autoFocus
          anchor={<Button variant="ghost" size="sm" aria-label={t('execution.memberActions', { name })} aria-haspopup="menu" aria-expanded={memberMenu === member.id}
            onClick={event => { menuTrigger.current = event.currentTarget; setMemberMenu(memberMenu === member.id ? undefined : member.id); }}>···</Button>}
          items={[{ id: 'remove', label: t('groups.roster.remove'), disabled: Boolean(snapshot?.error), danger: true }]}
          onSelect={() => { setMemberMenu(undefined); menuTrigger.current?.focus({ preventScroll: true }); setRemoving({ view, member }); }} />}
      </article>;
    })}
    {removing && <MemberRemovalDialog view={removing.view} member={removing.member} bots={bots} actions={actions} onClose={() => setRemoving(undefined)} t={t} />}
  </section>;
}

export function GroupOverview({ summary, actions, bots, onOpenBot, onEdit, onDelete, onDeleted, onOpenRun, onAskBot, executionBridge, permissionState,
  section: requestedSection, tabPrefix, onSectionChange, showHeader = true, showTabs = true, compactSettings = false, visible = true, focusTurnId, focusRequest, t }: {
  summary: GroupSummary;
  actions: GroupActions;
  bots: BotRecord[];
  onOpenBot?(bot: BotRecord): void;
  onEdit?(view: GroupView): void;
  onDelete?(group: GroupRecord): void;
  onDeleted?(): void;
  onOpenRun?(view: GroupView, turnId: string): void;
  onAskBot?(bot: BotRecord, prompt: string, signal?: AbortSignal): void | Promise<void>;
  executionBridge?: ExecutionBridge;
  permissionState?: GroupPermissionState;
  section?: GroupOverviewSection;
  tabPrefix?: string;
  onSectionChange?(section: GroupOverviewSection): void;
  showHeader?: boolean;
  showTabs?: boolean;
  compactSettings?: boolean;
  visible?: boolean;
  focusTurnId?: string;
  focusRequest?: GroupActivityFocus;
} & PropsLocale<'dsh-bot'>) {
  const { id: groupId, createdAt: groupCreatedAt } = summary.group;
  const [section, setSection] = useState<GroupOverviewSection>(requestedSection ?? 'members');
  const route = requestedSection ?? section;
  const currentSection = route === 'rules' ? 'settings' : route;
  const needsDirectory = currentSection === 'activity';
  const [owned, setOwned] = useState<{ id: string; createdAt: number; source: ReturnType<GroupActions['createView']> }>();
  useEffect(() => {
    const source = actions.createView({ groupId, groupCreatedAt });
    setOwned({ id: groupId, createdAt: groupCreatedAt, source });
    return () => source.dispose();
  }, [actions, groupId, groupCreatedAt]);
  const catalog = owned?.id === groupId && owned.createdAt === groupCreatedAt ? owned.source : undefined;
  const snapshot = useSyncExternalStore(catalog?.subscribe ?? subscribeNoMembersView, catalog?.getSnapshot ?? noMembersView, catalog?.getSnapshot ?? noMembersView);
  const directory = useGroupDirectory(snapshot?.view, actions, needsDirectory);
  const { view } = directory;
  const leaveSettings = useSettingsLeave();
  const [editingRoster, setEditingRoster] = useState(false);
  const selectSection = (next: GroupOverviewSection) => {
    if (next === currentSection) return;
    leaveSettings(() => {
      setEditingRoster(false);
      if (onSectionChange) onSectionChange(next);
      else setSection(next);
    });
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  // A lasting withdrawal outranks a failed save: nothing saves until DSH restarts, and drafts stay editable.
  const restart = useContext(PageRestartContext).groups || requiresRestart(snapshot?.error);
  const [deleting, setDeleting] = useState<GroupRecord>();
  const [archiving, setArchiving] = useState(false);
  const [teamsOpen, setTeamsOpen] = useState(false);
  const [townSavedKey, setTownSavedKey] = useState<string>();
  const currentGroupKey = `${groupId}:${groupCreatedAt}`;
  const townSaved = townSavedKey === currentGroupKey;
  const committedLeader = view?.members.find(row => view.group.leader && sameBot(row.bot, view.group.leader) && row.removedAt === undefined)?.id ?? '';
  const committedMode = view?.group.leader ? 'leader' : view?.group.mode ?? 'natural';
  const committedSupervision = view?.group.supervision ?? false;
  const committedOnDemand = view?.group.onDemand ?? false;
  const committedPlaybook = view?.group.playbook ?? '';
  const committedStarter = view?.group.starterPrompt ?? '';
  const collabBaselineKey = `${currentGroupKey}:${committedMode}:${committedLeader}:${committedSupervision}:${committedOnDemand}:${committedPlaybook}\u0000${committedStarter}`;
  const [collabDraft, setCollabDraft] = useState<{
    base: string;
    mode: GroupRecord['mode'] | 'leader';
    leaderId: string;
    supervision: boolean;
    onDemand: boolean;
    playbook: string;
    starterPrompt: string;
  }>();
  const [collabSavedKey, setCollabSavedKey] = useState<string>();
  const [replyPending, setReplyPending] = useState(false);
  const activeMode = collabDraft?.base === collabBaselineKey ? collabDraft.mode : committedMode;
  const activeSupervision = collabDraft?.base === collabBaselineKey ? collabDraft.supervision : committedSupervision;
  const activeLeader = collabDraft?.base === collabBaselineKey ? collabDraft.leaderId : committedLeader;
  const activeOnDemand = collabDraft?.base === collabBaselineKey ? collabDraft.onDemand : committedOnDemand;
  const activePlaybook = collabDraft?.base === collabBaselineKey ? collabDraft.playbook : committedPlaybook;
  const activeStarter = collabDraft?.base === collabBaselineKey ? collabDraft.starterPrompt : committedStarter;
  const trimmedPlaybook = activePlaybook.trim();
  const trimmedStarter = activeStarter.trim();
  const playbookBytes = utf8Bytes(trimmedPlaybook);
  const playbookOverLimit = playbookBytes > GROUP_PLAYBOOK_MAX_BYTES;
  const starterOverLimit = trimmedStarter.length > GROUP_STARTER_MAX_CHARS;
  const collabDirty = Boolean(
    view &&
      !view.group.archived &&
      !view.group.supergroup &&
      (activeMode !== committedMode || (activeMode === 'leader' && (activeLeader !== committedLeader || activeSupervision !== committedSupervision)) ||
        (activeMode === 'natural' && activeOnDemand !== committedOnDemand) ||
        trimmedPlaybook !== committedPlaybook ||
        trimmedStarter !== committedStarter),
  );
  useSettingsDraft(collabDirty);
  const collabSaved = !collabDirty && collabSavedKey === collabBaselineKey;
  useEffect(() => {
    if (!visible) {
      setTeamsOpen(false);
      setEditingRoster(false);
    }
  }, [visible]);
  useEffect(() => {
    if (currentSection !== 'members') setEditingRoster(false);
  }, [currentSection]);
  const navigation = useRef(new AbortController());
  useEffect(() => {
    if (navigation.current.signal.aborted) navigation.current = new AbortController();
    const owner = navigation.current;
    return () => owner.abort();
  }, []);
  const generatedId = useId();
  const uid = tabPrefix ?? generatedId;
  const viewMatched = Boolean(catalog && view && view.group.id === summary.group.id && view.group.createdAt === summary.group.createdAt && view.group.rootSessionId === summary.group.rootSessionId);
  useStyleSheet('groups', css, viewMatched);
  if (!catalog || !snapshot || !view) return <p role={restart || snapshot?.error ? 'alert' : 'status'}>{t(restart ? 'errors.restartRequired' : snapshot?.error ? 'groups.disconnected' : 'groups.loading')}</p>;
  if (!viewMatched)
    return <p role="alert">{t('groups.disconnected')}</p>;
  const open = async () => {
    setBusy(true); setError(false);
    try { await actions.open(groupKey(view.group), navigation.current.signal); }
    catch { setError(true); }
    finally { setBusy(false); }
  };
  const archive = async () => {
    setBusy(true); setError(false);
    try {
      unwrapGroup(await actions.remote().archive(groupKey(view.group), view.group.revision));
      setArchiving(false);
      await Promise.all([catalog.refresh(), actions.catalog.refresh()]);
    } catch { setError(true); }
    finally { setBusy(false); }
  };
  const editingReason = memberEditingReason(view);
  const members = view.members.filter(member => member.removedAt === undefined).sort((a, b) => a.order - b.order);
  const active = members.filter(member => member.enabled);
  const chosenLeader = active.find(member => member.id === activeLeader && !view.unavailableMemberIds.includes(member.id));
  const replyMode = view.group.replyMode;
  const targets = replyTargets(view, bots, t);
  const overridesLeader = chosenLeader && replyMode && (replyMode.kind !== 'member' || replyMode.memberId !== chosenLeader.id);
  const canSaveGroupToTown = Boolean(actions.saveToTown && !view.group.supergroup && !view.group.archived && active.length >= 2);
  const saveGroupToTown = () => {
    if (!actions.saveToTown) return;
    setBusy(true); setError(false); setTownSavedKey(undefined);
    void actions.saveToTown(groupKey(view.group))
      .then(() => setTownSavedKey(currentGroupKey))
      .catch(() => setError(true))
      .finally(() => setBusy(false));
  };
  const subject = { kind: 'group' as const, group: groupKey(view.group) };
  const followUp = actions.followUp;
  const continuationMembers = active.filter(member => !view.unavailableMemberIds.includes(member.id)).map(member => {
    const bot = bots.find(item => item.id === member.bot.botId && item.createdAt === member.bot.botCreatedAt);
    return { id: member.id, bot: member.bot, label: bot?.name ?? member.bot.botId };
  });
  const limit = view.memberLimit ?? GROUP_MEMBER_LIMIT;
  const overMemberLimit = members.length > limit;
  const groupContinuation = followUp?.groupContinuation && !overMemberLimit && !view.group.archived && view.group.state === 'ready' ? {
    members: continuationMembers.map(member => continuationMembers.some(peer => peer.id !== member.id && peer.label === member.label)
      ? { ...member, label: `${member.label} · ${member.bot.botId}` } : member),
    transport: followUp.groupContinuation,
    canContinue: (turnId: string) => view.turns.some(turn => turn.id === turnId && ['completed', 'partial'].includes(turn.state)),
    onAccepted: () => { void Promise.allSettled([catalog.refresh(), actions.catalog.refresh()]); },
  } : undefined;
  const openFollowUp: FollowUpNavigation = {
    canOpen: origin => origin.kind === 'group-turn' || !!followUpSessionTarget(origin),
    open: (origin, signal) => {
      if (origin.kind !== 'group-turn') return followUp?.openSession(origin, signal);
      if (!view.turns.some(turn => turn.id === origin.turnId)) throw new Error('Original group activity unavailable');
      if (onOpenRun) return onOpenRun(view, origin.turnId);
      return actions.openRun(subject.group, origin.turnId, signal);
    },
  };
  return <article className={styles.overview} aria-label={view.group.name} data-group-overview={view.group.id}>
    {showHeader && <header className={styles.overviewHeader}>
      <GroupAvatar size={48} members={members} bots={bots} label={view.group.name} />
      <div className={styles.overviewIdentity}>
        <h3>{view.group.name}</h3>
        <p>{t('navigation.memberCount', { count: members.length })} · {view.group.supergroup ? t('simple.automaticTeam') : replyLabels(view.group, targets, t).effective}</p>
      </div>
      <div className={styles.overviewActions}>
        <Button variant="primary" disabled={busy} onClick={() => { void open(); }}>{t('groups.open')}</Button>
      </div>
    </header>}
    {teamsOpen && <TeamRecipes view={view} bots={bots} actions={actions} onClose={() => setTeamsOpen(false)} onSaved={() => Promise.all([catalog.refresh(), actions.catalog.refresh()])} t={t} />}
    {(restart || error || snapshot.error) && <p role="alert">{t(restart ? 'errors.restartRequired' : error ? 'groups.conflict' : 'groups.disconnected')}</p>}
    {overMemberLimit && <p role="status">{t('groups.memberLimitBlocked', { limit })}</p>}
    {(showHeader || showTabs || view.group.modelSelection || permissionState) && (
      <div className={styles.overviewFacts}>
        {(showHeader || showTabs) && <span><StateDot state={view.running ? 'ongoing' : view.group.archived ? 'idle' : 'done'} />{t(view.running ? 'groups.running' : view.group.archived ? 'groups.archived' : 'groups.ready')}</span>}
        {view.group.modelSelection && <span>{t('groups.modelSourceGroup')}: {view.group.modelSelection.provider} / {view.group.modelSelection.model}</span>}
        {permissionState && <GroupPermissionLabel state={permissionState} t={t} />}
      </div>
    )}
    {showTabs && <GroupTabs uid={uid} section={currentSection} onChange={selectSection} t={t} />}
    <RetainedPanel active={currentSection === 'members' || currentSection === 'activity'} id={`${uid}-members-panel`} labelledBy={`${uid}-members`}>
      <div hidden={currentSection === 'activity'}>
      {visible && currentSection === 'members' && <GroupExportSettings group={view.group} actions={actions} bots={bots} onSaved={catalog.refresh} t={t} />}
      {!editingRoster && <MemberEditAction view={view} onActivity={() => selectSection('activity')} onEdit={next => { if (onEdit) onEdit(next); else setEditingRoster(true); }} disabled={busy || !!snapshot.error || !canEditMembers(view)} t={t} />}
      {editingReason && <p role="status">{t(editingReason)}</p>}
      {editingRoster ? (
        <InlineRosterManagement
          key={`${currentGroupKey}:${view.group.membershipRevision}`}
          initial={view}
          actions={actions}
          bots={bots}
          afterRefresh={() => catalog.refresh()}
          onClose={() => setEditingRoster(false)}
          t={t}
        />
      ) : compactSettings ? (
        <GroupMembersList summary={summary} actions={actions} bots={bots} onOpenBot={onOpenBot} openBotLabel={t('chat.openChat')} t={t} />
      ) : (
        <GroupMembersView key={JSON.stringify(groupKey(view.group))} view={view} bots={bots} actions={actions} active={visible && currentSection === 'members'} onOpenBot={onOpenBot} onAskBot={onAskBot} executionBridge={executionBridge} t={t} />
      )}
      {!editingRoster && followUp && <FollowUpPanel source={followUp} subject={subject} mode="summary" editable={!view.group.archived}
        active={visible && currentSection === 'members'} onShowAll={() => {
          selectSection('activity');
        }} t={t} />}
      </div>
      {currentSection === 'activity' && <>
        <div className={styles.rosterHeading}>
          <h3>{t('groups.view.activity')}</h3>
          <Button variant="outline" size="sm" data-group-back-members=""
            onClick={() => selectSection('members')}>{t('groups.backMembers')}</Button>
        </div>
      {followUp && <FollowUpPanel source={followUp} subject={subject} mode="detail" editable={!view.group.archived}
        active={visible && currentSection === 'activity'} navigation={openFollowUp} groupContinuation={groupContinuation} t={t} />}
      {directory.loading && <p role="status">{t('groups.loading')}</p>}
      {directory.failed && <button type="button" onClick={directory.retry}>{t('groups.tasks.retry')}</button>}
      {!directory.loading && !directory.failed && <GroupActivityView view={view} bots={bots} actions={actions} executionBridge={executionBridge}
        active={currentSection === 'activity'} focusTurnId={focusTurnId} focusRequest={focusRequest} t={t}
        onOpenRun={onOpenRun ?? ((target, turnId) => {
          setError(false);
          void actions.openRun(groupKey(target.group), turnId, navigation.current.signal).catch(() => setError(true));
        })} />}
      </>}
    </RetainedPanel>
    <RetainedPanel active={currentSection === 'materials'} id={`${uid}-materials-panel`} labelledBy={`${uid}-materials`}>
      {currentSection === 'materials' && <>
        <p className={styles.modeHint}>{t('botMode.materialScope')}</p>
        <GroupMaterialsList view={view} actions={actions} t={t} />
      </>}
    </RetainedPanel>
    <RetainedPanel active={currentSection === 'settings'} id={`${uid}-settings-panel`} labelledBy={`${uid}-settings`}>
      {view.group.supergroup ? (
        <p>{t('simple.automaticTeam')}</p>
      ) : (
        <div className={styles.ruleSections}>
        <fieldset className={styles.collaborationSettings} data-group-collaboration-settings="" disabled={replyPending} aria-label={t('groups.mode')}>
          {view.group.leader && <span className={styles.modeHint} data-group-leader-status="">
            {t('groups.leaderLabel')} · {replyName(targets, committedLeader, t)}
            {committedSupervision && <> · {t('groups.supervision')}</>}
          </span>}
          {activeMode !== 'leader' && replyMode && <p className={styles.modeHint} data-group-routing-hint="">
            {t('groups.replyPicker.override', { name: replyLabels(view.group, targets, t).effective })}
          </p>}
          <GroupBehavior mode={activeMode} onDemand={activeOnDemand}
            disabled={busy || view.group.archived || view.group.state !== 'ready'} t={t}
            onChange={(mode, onDemand) => {
              setCollabSavedKey(undefined);
              setCollabDraft({ base: collabBaselineKey, supervision: activeSupervision, leaderId: activeLeader,
                mode, onDemand, playbook: activePlaybook, starterPrompt: activeStarter });
            }} />
          {activeMode === 'leader' && <>
            <label className={styles.onDemandToggle}>
              <input type="checkbox" data-group-settings-supervision="" checked={activeSupervision}
                disabled={busy || view.group.archived || view.group.state !== 'ready'}
                onChange={event => {
                  setCollabSavedKey(undefined);
                  setCollabDraft({ base: collabBaselineKey, mode: 'leader', leaderId: activeLeader, supervision: event.target.checked,
                    onDemand: activeOnDemand, playbook: activePlaybook, starterPrompt: activeStarter });
                }} />
              {t('groups.supervision')}
            </label>
            <p className={styles.modeHint}>{t('groups.supervisionHint')}</p>
            {overridesLeader && <p className={styles.modeHint} role="status" data-group-leader-reply-hint="">
              {t('groups.leaderReplyOverride', { rule: t('groups.replyPicker.followMode') })}
            </p>}
          </>}
          {activeMode === 'leader' ? <label className={styles.collaborationField}>
            <span>{t('groups.leaderLabel')}</span>
            <select className={`${styles.collaborationControl} ${styles.collaborationSelect}`} data-group-settings-leader=""
              disabled={busy || view.group.archived || view.group.state !== 'ready'} value={chosenLeader?.id ?? ''}
              {...groupChoice(leaderId => {
                setCollabSavedKey(undefined);
                setCollabDraft({ base: collabBaselineKey, supervision: activeSupervision, mode: 'leader', leaderId,
                  onDemand: activeOnDemand, playbook: activePlaybook, starterPrompt: activeStarter });
              })}>
              <option value="" disabled>{t('groups.leaderChoose')}</option>
              {active.map(member => <option key={member.id} value={member.id} disabled={view.unavailableMemberIds.includes(member.id)}>
                {view.unavailableMemberIds.includes(member.id) ? rosterMemberName(view, member.bot, bots) : replyName(targets, member.id, t)}
              </option>)}
            </select>
            {committedMode === 'leader' && !chosenLeader && <span role="alert">{t('groups.leaderUnavailable')}</span>}
          </label> : null}
          <details key={`advanced:${currentGroupKey}`} className={styles.advancedRules} data-group-advanced-rules="">
            <summary className={styles.collaborationHeader}>{t('groups.rules.advanced')}</summary>
          <label className={styles.collaborationField}>
            <span>{t('groups.collaboration.playbook')}</span>
            <textarea
              className={`${styles.collaborationControl} ${styles.collaborationTextarea}`}
              data-group-settings-playbook=""
              rows={compactSettings ? 3 : 4}
              disabled={busy || view.group.archived || view.group.state !== 'ready'}
              placeholder={t('groups.collaboration.playbookPlaceholder')}
              value={activePlaybook}
              onChange={(event) => {
                setCollabSavedKey(undefined);
                const nextValue = event.currentTarget.value;
                setCollabDraft({
                  base: collabBaselineKey, supervision: activeSupervision,
                  leaderId: activeLeader,
                  mode: activeMode,
                  onDemand: activeOnDemand,
                  playbook: nextValue,
                  starterPrompt: activeStarter,
                });
              }}
            />
          </label>
          <p className={playbookOverLimit ? styles.collaborationCounterError : styles.collaborationCounter} role={playbookOverLimit ? 'alert' : undefined}>
            {t('groups.collaboration.playbookBytes', { current: playbookBytes, max: GROUP_PLAYBOOK_MAX_BYTES })}
          </p>
          <label className={styles.collaborationField}>
            <span>{t('groups.collaboration.starterPrompt')}</span>
            <input
              type="text"
              className={styles.collaborationControl}
              data-group-settings-starter=""
              maxLength={GROUP_STARTER_MAX_CHARS}
              disabled={busy || view.group.archived || view.group.state !== 'ready'}
              placeholder={t('groups.collaboration.starterPlaceholder')}
              value={activeStarter}
              onChange={(event) => {
                setCollabSavedKey(undefined);
                const nextValue = event.currentTarget.value;
                setCollabDraft({
                  base: collabBaselineKey, supervision: activeSupervision,
                  leaderId: activeLeader,
                  mode: activeMode,
                  onDemand: activeOnDemand,
                  playbook: activePlaybook,
                  starterPrompt: nextValue,
                });
              }}
            />
          </label>
          <p className={styles.modeHint}>{t('groups.collaboration.starterHint')}</p>
          </details>
          <div className={styles.collaborationActions}>
            <Button
              variant="primary"
              size="sm"
              data-group-collaboration-save=""
              disabled={busy || restart || view.group.archived || view.group.state !== 'ready' || !collabDirty || (activeMode === 'leader' && !chosenLeader) || playbookOverLimit || starterOverLimit}
              onClick={() => {
                const savedOnDemand = activeMode === 'natural' ? activeOnDemand : committedOnDemand;
                const nextBaselineKey = `${currentGroupKey}:${activeMode}:${activeMode === 'leader' ? activeLeader : ''}:${activeMode === 'leader' && activeSupervision}:${savedOnDemand}:${trimmedPlaybook}\u0000${trimmedStarter}`;
                setBusy(true);
                setError(false);
                setCollabSavedKey(undefined);
                void actions
                  .remote()
                  .edit(groupKey(view.group), {
                    expectedRevision: view.group.revision,
                    expectedMembershipRevision: view.group.membershipRevision,
                    name: view.group.name,
                    mode: activeMode === 'leader' ? 'natural' : activeMode,
                    ...(activeMode === 'leader' ? { leader: chosenLeader?.bot, supervision: activeSupervision } : view.group.leader ? { leader: null } : {}),
                    ...(activeMode === 'natural' ? { onDemand: activeOnDemand } : {}),
                    members: members.map(member => member.bot),
                    playbook: trimmedPlaybook ? trimmedPlaybook : null,
                    starterPrompt: trimmedStarter ? trimmedStarter : null,
                  })
                  .then((result) => {
                    unwrapGroup(result);
                    setCollabDraft(undefined);
                    setCollabSavedKey(nextBaselineKey);
                    return Promise.all([catalog.refresh(), actions.catalog.refresh()]);
                  })
                  .catch(() => setError(true))
                  .finally(() => setBusy(false));
              }}
            >
              {t('groups.collaboration.save')}
            </Button>
            {collabDirty && (
              <Button
                variant="outline"
                size="sm"
                data-group-collaboration-reset=""
                disabled={busy}
                onClick={() => {
                  setCollabDraft(undefined);
                  setCollabSavedKey(undefined);
                }}
              >
                {t('groups.collaboration.reset')}
              </Button>
            )}
          </div>
          {collabSaved && <p role="status" className={styles.modeHint} data-group-collaboration-saved="">{t('groups.collaboration.saved')}</p>}
        </fieldset>
        <GroupDefaultReply key={currentGroupKey} view={view} members={targets} onPendingChange={setReplyPending}
          actions={actions} disabled={collabDirty || busy || restart || !!snapshot.error} t={t} />
        {(replyPending || collabDirty) && <p className={styles.modeHint} role="status">{t('groups.rules.pending')}</p>}
        </div>
      )}
      <section className={styles.settingsBlock} data-group-settings-info="" aria-label={t('groups.settings.info')}>
        <h4 className={styles.settingsBlockHeading}>{t('groups.settings.info')}</h4>
        <GroupSettingsView view={view} bots={bots} t={t} />
      </section>
      {!view.group.supergroup && (
        <section className={styles.settingsBlock} data-group-settings-concurrency="" aria-label={t('groupConcurrency.title')}>
          <h4 className={styles.settingsBlockHeading}>{t('groupConcurrency.title')}</h4>
          <GroupConcurrencyControl group={view.group} fallback={view.concurrentMembersDefault} actions={actions}
            disabled={busy || view.group.archived || view.group.state !== 'ready'}
            onSaved={() => Promise.allSettled([catalog.refresh(), actions.catalog.refresh()])} t={t} />
        </section>
      )}
      {!view.group.supergroup && (
        <section className={styles.settingsBlock} data-group-settings-team="" aria-label={t('groups.settings.teamAndTown')}>
          <h4 className={styles.settingsBlockHeading}>{t('groups.settings.teamAndTown')}</h4>
          <div className={styles.settingsBlockActions}>
            <Button variant="outline" size="sm" data-group-teams="" disabled={busy || restart || view.group.archived} onClick={() => setTeamsOpen(true)}>
              {t('teams.title')}
            </Button>
            {canSaveGroupToTown && (
              <Button variant="outline" size="sm" data-group-save-town="" disabled={busy || restart} onClick={saveGroupToTown}>
                {t('town.saveGroupToTown')}
              </Button>
            )}
          </div>
          {townSaved && <p role="status" className={styles.modeHint}>{t('town.savedNotice')}</p>}
        </section>
      )}
      <section className={styles.settingsDangerBlock} data-group-settings-danger="" aria-label={t('groups.settings.dangerZone')}>
        <h4 className={styles.settingsBlockHeading}>{t('groups.settings.dangerZone')}</h4>
        <div className={styles.settingsBlockActions}>
          {!view.group.supergroup && (
            <Button variant="outline" size="sm" data-group-archive="" disabled={busy || view.group.archived} onClick={() => setArchiving(true)}>
              {t('groups.archive')}
            </Button>
          )}
          <Button variant="outline" size="sm" data-group-delete="" disabled={busy} onClick={() => (onDelete ?? setDeleting)(view.group)}>
            {t('groups.delete')}
          </Button>
        </div>
      </section>
    </RetainedPanel>
    {deleting && <GroupDeleteDialog group={deleting} actions={actions} onClose={() => setDeleting(undefined)} onDeleted={onDeleted} t={t} />}
    {archiving && <Modal title={t('groups.archiveConfirmTitle')} busy={busy} onClose={() => setArchiving(false)} t={t}>
      <div className={dialogStyles.editorBody}>
        <p>{t('groups.archiveConfirm', { name: view.group.name })}</p>
        {/* The dialog covers the overview, so it repeats why confirming is paused; cancel stays available. */}
        {restart ? <p role="alert" className={dialogStyles.error} data-restart-required="">{t('errors.restartRequired')}</p>
          : error && <p role="alert" className={dialogStyles.error}>{t('groups.conflict')}</p>}
      </div>
      <footer className={dialogStyles.dialogFooter}>
        <Button disabled={busy} onClick={() => setArchiving(false)}>{t('actions.cancel')}</Button>
        <Button className={dialogStyles.dangerButton} disabled={busy || restart || view.group.archived} onClick={() => { void archive(); }}>{t('groups.archive')}</Button>
      </footer>
    </Modal>}
  </article>;
}

function GroupPermissionLabel({ state, t }: { state: GroupPermissionState } & PropsLocale<'dsh-bot'>) {
  const snapshot = useSyncExternalStore(state.store.subscribe, state.store.getSnapshot);
  if (!snapshot.currentValue) return null;
  const key = snapshot.currentValue === 'read-only' ? 'groups.permissionReadOnly' : snapshot.currentValue === 'workspace-write'
    ? 'groups.permissionWorkspaceWrite' : snapshot.currentValue === 'danger-full-access' ? 'groups.permissionFull'
    : snapshot.currentValue === 'auto' ? 'groups.permissionAuto' : undefined;
  return <span>{t('groups.permission')}: {key ? t(key) : snapshot.currentValue}</span>;
}

export function GroupMembersView({ view, bots, actions, active = true, onOpenBot, onAskBot, executionBridge, t }: {
  view: GroupView;
  bots: readonly BotRecord[];
  onOpenBot?(bot: BotRecord): void;
  onAskBot?(bot: BotRecord, prompt: string, signal?: AbortSignal): void | Promise<void>;
  actions?: GroupActions;
  active?: boolean;
  executionBridge?: ExecutionBridge;
} & PropsLocale<'dsh-bot'>) {
  const editingReason = memberEditingReason(view);
  const members = view.members.filter(member => member.removedAt === undefined).sort((a, b) => a.order - b.order);
  const [menu, setMenu] = useState<string>();
  const [removing, setRemoving] = useState<GroupMember>();
  const profile = useMemberProfile(actions, onOpenBot, view.group.id, view.group.createdAt, active);
  const memberMenuTrigger = useRef<HTMLButtonElement | null>(null);
  const [asking, setAsking] = useState<string>();
  const [askError, setAskError] = useState<string>();
  const pendingAsk = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    if (!active) { setMenu(undefined); setAsking(undefined); setAskError(undefined); }
    return () => pendingAsk.current?.abort();
  }, [active]);
  const ask = async (bot: BotRecord, memberId: string) => {
    if (!active) return;
    pendingAsk.current?.abort();
    const controller = new AbortController(); pendingAsk.current = controller;
    setAsking(memberId); setAskError(undefined);
    try {
      const delivery = latestMemberDelivery(view, memberId, row => row.bot.botId === bot.id && row.bot.botCreatedAt === bot.createdAt
        && Boolean(row.childSessionId) && !row.joinedDeliveryId && !['pending', 'starting'].includes(row.state));
      const turn = view.turns.find(row => row.id === delivery?.turnId);
      if (!delivery || !turn) {
        await onAskBot?.(bot, '', controller.signal);
        return;
      }
      const group = groupKey(view.group);
      const messageId = (bot.memory.enabled && delivery.triggerMessageId) || turn.inputMessageId;
      const message = view.messages.find(row => row.id === messageId)
        ?? await actions?.quotedMessage(group, messageId, controller.signal);
      if (controller.signal.aborted) return;
      if (!message) throw new Error('Question unavailable');
      const prompt = bot.memory.enabled ? groupQuestionDraft(t, {
        group, groupName: view.group.name, turnId: turn.id, deliveryId: delivery.id,
        sessionId: view.group.rootSessionId, messageId: message.id, seq: message.seq,
      }) : message.text.trim();
      await onAskBot?.(bot, prompt, controller.signal);
    } catch {
      if (!controller.signal.aborted) setAskError(memberId);
    } finally {
      if (!controller.signal.aborted) setAsking(undefined);
    }
  };
  return <section className={styles.memberOverview} aria-label={t('groups.members')}>
    {profile.failed && <p role="alert">{t('errors.detailMissing')}</p>}
    {editingReason && <p role="status">{t(editingReason)}</p>}
    {removing && actions && <MemberRemovalDialog view={view} member={removing} bots={bots} actions={actions} onClose={() => setRemoving(undefined)} t={t} />}
    {members.map(member => {
      const bot = bots.find(row => row.id === member.bot.botId && row.createdAt === member.bot.botCreatedAt);
      const baseName = rosterMemberName(view, member.bot, bots);
      const name = members.some(peer => peer.id !== member.id && rosterMemberName(view, peer.bot, bots) === baseName) ? `${baseName} · ${member.bot.botId}` : baseName;
      const unavailable = !bot || view.unavailableMemberIds.includes(member.id);
      const delivery = latestMemberDelivery(view, member.id, row => sameBot(row.bot, member.bot));
      const status = delivery && deliveryPresentation(view, delivery);
      const model = groupMemberModel(view.group, member, bot);
      const route = view.engines?.find(r => r.memberId === member.id && r.inherited);
      const assignedRole = view.group.memberRoles?.find(row => sameBot(row.bot, member.bot))?.role.trim();
      const description = bot?.description.trim();
      const hasDescription = description && description !== name && description !== bot?.id && !/^bot-[a-z0-9-]+$/i.test(description);
      const state = unavailable ? 'warning' : !member.enabled ? 'idle' : status?.state === 'pending' ? 'ongoing' : status?.dot ?? 'idle';
      const items = [
        ...(bot && onOpenBot ? [{ id: 'profile', label: t('chat.profile') }] : []),
        ...(delivery?.childSessionId && executionBridge ? [{ id: 'execution', label: t('execution.viewDetails') }] : []),
        ...(bot && onAskBot ? [{ id: 'ask', label: t('groups.askInChat'), disabled: unavailable || !!asking }] : []),
        ...(actions && canEditMembers(view) ? [{ id: 'remove', label: t('groups.roster.remove'), danger: true }] : []),
      ];
      return <article key={member.id} className={styles.memberOverviewRow} data-group-member={member.id}>
        {bot ? <BotAvatar bot={bot} size={36} /> : <GroupAvatar size={36} />}
        <div className={styles.memberOverviewIdentity}>
          <div className={styles.memberOverviewHeadline}>
            <strong className={styles.memberOverviewName}>{name}</strong>
            <span className={styles.memberOverviewState}><StateDot state={state} />{unavailable ? t('groups.unavailable') : !member.enabled ? t('navigation.memberDisabled') : t(status?.label ?? 'groups.idle')}</span>
          </div>
          {active && bot && <GroupChannelBadge bot={bot} source={actions?.channelRoster} t={t} />}
          {assignedRole && <p className={styles.memberAssignedRole} data-group-member-role={member.id}>{t('groups.collaboration.memberRoleBadge')}: {assignedRole}</p>}
          {hasDescription && <p className={styles.memberOverviewDescription}>{description}</p>}
          <p className={styles.memberOverviewMeta}>
            {route ? route.engineName ?? executorNames[route.engine ?? 'codex'] : model.selection ? `${model.selection.provider} / ${model.selection.model} · ${t(model.source)}` : t(model.source)}
          </p>
          {asking === member.id && <p role="status">{t('groups.loading')}</p>}
          {askError === member.id && <p role="alert">{t('groups.askFailed')}</p>}
        </div>
        {items.length > 0 && <div className={styles.memberOverviewActions}>
          <Menu open={menu === member.id} onClose={() => setMenu(undefined)} align="end" portal autoFocus items={items}
            anchor={<Button variant="ghost" className={styles.quietAction} aria-label={t('execution.memberActions', { name })}
              aria-haspopup="menu" aria-expanded={menu === member.id} onClick={event => { memberMenuTrigger.current = event.currentTarget; setMenu(menu === member.id ? undefined : member.id); }}>···</Button>}
            onSelect={id => {
              setMenu(undefined);
              memberMenuTrigger.current?.focus({ preventScroll: true });
              if (id === 'remove') setRemoving(member);
              else if (id === 'profile' && bot) void profile.open(bot);
              else if (id === 'execution' && delivery?.childSessionId) executionBridge?.open(delivery.childSessionId as string);
              else if (id === 'ask' && bot) void ask(bot, member.id);
            }} />
        </div>}
      </article>;
    })}
  </section>;
}

export function GroupActivityView({ view, bots, actions, onOpenRun, executionBridge, focusTurnId, focusRequest, active = true, t }: {
  view: GroupView;
  bots: readonly BotRecord[];
  actions: GroupActions;
  onOpenRun?(view: GroupView, turnId: string): void;
  executionBridge?: ExecutionBridge;
  focusTurnId?: string;
  focusRequest?: GroupActivityFocus;
  active?: boolean;
} & PropsLocale<'dsh-bot'>) {
  const targetTurnId = focusRequest?.turnId ?? focusTurnId, sequence = focusRequest?.sequence ?? 0;
  const focus = useMemo(() => targetTurnId ? { turnId: targetTurnId, sequence } : undefined, [targetTurnId, sequence]);
  const turns = recentGroupTurns(view);
  // A direct navigation can target a run outside the ten recent questions.
  const focused = view.turns.find(turn => turn.id === focus?.turnId);
  const hasFocusedTurn = !!focused;
  if (focused && !turns.some(turn => turn.id === focused.id)) turns.push(focused);
  const container = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!active || !focus || !hasFocusedTurn) return;
    const target = [...(container.current?.querySelectorAll<HTMLElement>('[data-group-activity]') ?? [])]
      .find(element => element.dataset.groupActivity === focus.turnId);
    target?.scrollIntoView?.({ block: 'nearest' });
  }, [active, focus, hasFocusedTurn]);
  return <section ref={container} className={styles.activityOverview} aria-label={t('groups.view.activity')} data-group-activity-focus={focus?.turnId}>
    {active && actions.dispatch && !view.group.supergroup && <GroupCodingTask key={JSON.stringify([view.group.id,view.group.membershipRevision])} view={view} bots={bots} actions={actions.dispatch} t={t} />}
    {turns.length === 0 && <p>{t('groups.noActivity')}</p>}
    {turns.map(turn => {
      const participants = groupTurnParticipants(view, turn, bots);
      const review = turnExportStatus(view.group, turn, view.deliveries.filter(row => row.turnId === turn.id));
      const failure = groupTurnFailure(view, turn);
      return <article key={turn.id} className={styles.activityOverviewRow} data-group-activity={turn.id} data-focused={focus?.turnId === turn.id || undefined}>
        <div className={styles.activityOverviewMain}>
          <strong>{groupTurnQuestion(view, turn) ?? t(view.messages.some(message => message.id === turn.inputMessageId && message.attachments?.length) ? 'groups.attachments' : 'statistics.historical')}</strong>
          <p className={styles.activityOverviewMeta}>
            {guestQuestionStatus(view, turn, t) ?? t(review ?? `groups.${turn.state}`)} · {new Intl.DateTimeFormat(t('activity.locale'), { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(turn.createdAt))}
          </p>
          {turn.routing && <p className={styles.activityOverviewMeta} data-group-routing={turn.id}>{t('teams.routing', { reason: t(`teams.reason.${turn.routing.reason}`), selected: turn.routing.selectedMemberIds.length, candidates: turn.routing.candidateMemberIds.length, calls: view.deliveries.filter(row => row.turnId === turn.id && row.startedAt !== undefined).length, decider: turn.routing.deciderCalls, requests: turn.routing.modelRequests ?? 0 })}</p>}
          {participants.length > 0 && <p className={styles.activityOverviewMeta}>{t('groups.participants', { names: new Intl.ListFormat(t('activity.locale'), { type: 'conjunction' }).format(participants) })}</p>}
          {failure && <p className={styles.activityOverviewFailure}>{groupFailureText(failure, t)}</p>}
        </div>
        <Button variant="ghost" onClick={() => {
          if (onOpenRun) onOpenRun(view, turn.id);
          else void actions.open(groupKey(view.group));
        }}>{t('groups.viewRun')}</Button>
      </article>;
    })}
    {executionBridge?.statistics && view.turns.length > 0 && <GroupStatisticsBar view={view} bridge={executionBridge} bots={[...bots]} focusRequest={focus} active={active} t={t} />}
  </section>;
}

export function GroupSettingsView({ view, bots, t }: { view: GroupView; bots: readonly BotRecord[] } & PropsLocale<'dsh-bot'>) {
  const overrides = view.group.memberModelSelections?.length ?? 0;
  const botDefaults = view.members.filter(member => {
    const bot = bots.find(row => row.id === member.bot.botId && row.createdAt === member.bot.botCreatedAt);
    return bot?.model;
  }).length;
  return <section className={styles.settingsOverview} aria-label={t('groups.view.settings')}>
    <dl>
      <dt>{t('groups.cwd')}</dt><dd><PathLabel path={view.group.cwd} /></dd>
      <dt>{t('groups.modelGroupDefault')}</dt><dd>{view.group.modelSelection ? `${view.group.modelSelection.provider} / ${view.group.modelSelection.model}` : t('groups.modelSourceDsh')}</dd>
      <dt>{t('groups.modelOverrides')}</dt><dd>{t('groups.modelOverrideCount', { count: overrides })}</dd>
      <dt>{t('groups.botModelDefaults')}</dt><dd>{t('groups.botModelDefaultCount', { count: botDefaults })}</dd>
      <dt>{t('groups.archived')}</dt><dd>{t(view.group.archived ? 'groups.yes' : 'groups.no')}</dd>
      <dt>{t('groups.lifecycle')}</dt><dd>{t(`groups.lifecycle.${view.group.state}`)}</dd>
    </dl>
  </section>;
}
