import { ExternalDispatchPanel } from '../components/ExternalDispatch.js';
import { WorkMaterials } from '../work-materials.js';
import { PendingWork } from '../pending-work.js';
import { BotMaterialsWorkspace, ChatEngineProfile, WorkspaceDiagnostics } from '../components/BotMaterialsWorkspace.js';
import { builtinDescription, builtinPersona } from '../builtin-cards.js';
import { builtinName, alternateBuiltinName } from '../../shared/builtin-team.js';
import {ResponsibilityWorkspace} from "../proactive/ResponsibilityWorkspace.js";
import {GovernancePanel} from "../proactive/GovernancePanel.js";
import {FeedbackWorkspace} from "../proactive/FeedbackWorkspace.js";
import { SuggestionPanel } from '../proactive/SuggestionPanel.js';
import { FollowUpPanel } from '../proactive/FollowUpPanel.js';
import { followUpSessionTarget, useFollowUpPolicyRevision } from '../proactive/follow-up-state.js';
import { ProactiveSetup } from '../proactive/ProactiveSetup.js';
import { Button, SegmentedTabs, Menu } from '@deepseek-ai/dsh-client-ui-primitives';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type MutableRefObject, type ReactNode } from 'react';
import { BotSkills } from '../components/BotSkills.js';
import { CapabilitiesPanel } from '../components/CapabilitiesPanel.js';
import { MessageOverviewPanel } from '../components/MessageOverview.js';
import { BackgroundTasksPanel } from '../components/BackgroundTasksPanel.js';
import { RoutinePanel } from '../components/RoutinePanel.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { ComputerPanel } from '../components/ComputerPanel.js';
import { ChannelsPanel } from '../components/ChannelsPanel.js';
import { BotEditor } from '../components/BotEditor.js';
import { ManagementPanel } from '../components/ManagementPanel.js';
import { ConnectorsPanel } from '../components/ConnectorsPanel.js';
import { NotificationsPanel } from '../components/NotificationsPanel.js';
import { RetainedPanel } from '../components/RetainedPanel.js';
import { SettingsBotContext } from '../components/SettingsBotContext.js';
import { SettingsDrafts, useSettingsNavigation } from '../components/SettingsNavigation.js';
import detailStyles from '../styles/detail.module.css';
import css from '../styles/detail.module.css?inline';
import { useStyleSheet } from '../use-style-sheet.js';
import type { BotsPageProps } from './bots-page-types.js';
import type { BotsPageModel } from './use-bots-page.js';
import { BotSessionHistory } from './BotSessionHistory.js';
import { MemoryTab } from './BotMemoryTab.js';
import { useProactiveWork } from '../proactive/work-state.js';
import workspaceStyles from '../proactive/workspace.module.css';

type Section = 'materials' | 'overview' | 'work' | 'memory' | 'settings' | 'history' | 'skills';
const primaryTabs = ['overview', 'resources', 'settings'] as const;
type PrimaryTab = (typeof primaryTabs)[number];
function primaryTab(section: Section): PrimaryTab {
  if (section === 'materials' || section === 'memory' || section === 'skills') return 'resources';
  return section === 'settings' ? 'settings' : 'overview';
}
type SettingsSection = 'profile' | 'computer' | 'channels' | 'capabilities' | 'connectors' | 'notifications';
const emptyGroupCatalog = { groups: [], loading: false, loaded: true, pollIntervalMs: 0 };
const subscribeNoGroups = () => () => {};
const getEmptyGroupCatalog = () => emptyGroupCatalog;
function WorkDraftScope({ leaveRef, t, children }: {
  leaveRef: MutableRefObject<(run: () => void) => void>;
  t: BotsPageProps['t'];
  children: ReactNode;
}) {
  const workNavigation = useSettingsNavigation(t);
  leaveRef.current = workNavigation.leave;
  return <SettingsDrafts.Provider value={workNavigation.registry}>
    {children}
    {workNavigation.confirmation}
  </SettingsDrafts.Provider>;
}

/** One owner-bound page; long settings never grow the quick-create modal. */
export function BotsTab({ page, model }: { page: BotsPageProps; model: BotsPageModel }) {
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const leaveWork = useRef<(run: () => void) => void>(run => run());
  const [diagnostics, setDiagnostics] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savingTown, setSavingTown] = useState(false);
  const destination = model.detailDestination;
  const requestId = destination?.requestId;
  const requestedSection = destination?.section;
  const destinationSection = requestedSection === 'capabilities' || requestedSection === 'channels' ? 'settings' : requestedSection;
  const targetKind = destination?.target?.kind;
  const onTargetReached = model.onDetailTargetReached;
  const otherWork = useRef<HTMLElement>(null);
  const messages = useRef<HTMLElement>(null);
  const focusedRequest = useRef<number>();
  const uid = useId(), { t } = page, navigation = useSettingsNavigation(t);
  const [settingsPanel, setSettingsPanel] = useState<SettingsSection>('profile');
  const [panel, setPanel] = useState<Section>(destinationSection ?? 'overview');
  useLayoutEffect(() => {
    if (requestId !== undefined) {
      setPanel(destinationSection ?? 'overview');
      if (requestedSection === 'capabilities' || requestedSection === 'channels') setSettingsPanel(requestedSection);
      if (requestedSection === 'settings') setSettingsPanel('profile');
    }
  }, [requestId, destinationSection, requestedSection]);
  useEffect(() => {
    if (!destinationSection || panel !== destinationSection || requestId === undefined || focusedRequest.current === requestId) return;
    // A suggestion or ticket manages its own focus, including after its target is consumed.
    focusedRequest.current = requestId;
    if (targetKind === 'suggestion' || targetKind === 'work') return;
    const target = targetKind === 'messages' ? messages.current : targetKind === 'other-work' ? otherWork.current
      : document.getElementById(`${uid}-${panel}`);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'nearest' });
    if (targetKind) onTargetReached(requestId);
  }, [panel, destinationSection, targetKind, requestId, onTargetReached, uid]);
  const [profileMounted, setProfileMounted] = useState(false);
  const [more, setMore] = useState(false);
  const profileActive = panel === 'settings' && settingsPanel === 'profile';
  useEffect(() => {
    if (profileActive) setProfileMounted(true);
  }, [profileActive]);
  const groupsSnapshot = useSyncExternalStore(
    page.groups?.catalog.subscribe ?? subscribeNoGroups,
    page.groups?.catalog.getSnapshot ?? getEmptyGroupCatalog,
    page.groups?.catalog.getSnapshot ?? getEmptyGroupCatalog,
  );
  const { selected, showDetail, tab, busy } = model;
  const activeDetail = !(tab === 'management' || !showDetail || !selected);
  useStyleSheet('detail', css, activeDetail);
  if (!activeDetail) return null;
  const bot = selected.bot, bots = [bot];
  const summary = panel === 'overview' && page.pendingWork?.forOwner({ botId: bot.id, botCreatedAt: bot.createdAt });
  const start = () => navigation.leave(() => {
    void model.navigate(signal => page.onStartExact ? page.onStartExact(bot, signal) : page.onStart(bot.id, signal), 'errors.start');
  });
  const back = () => navigation.leave(model.returnFromDetail);
  const openFromMaterials = (section: 'memory' | 'settings' | 'skills') => {
    if (section === 'settings') setSettingsPanel('capabilities');
    setPanel(section);
    document.getElementById(`${uid}-${primaryTab(section)}`)?.focus();
  };
  const primary = primaryTab(panel);
  const resources: Section[] = [...(page.materialsWorkspace ? ['materials' as const] : []), 'memory', ...(page.models ? ['skills' as const] : [])];
  const openSection = (next: Section) => {
    if (next === panel) return;
    if (panel === 'work') leaveWork.current(() => setPanel(next));
    else setPanel(next);
  };
  const firstPanel = (value: PrimaryTab): Section => value === 'resources' ? page.materialsWorkspace ? 'materials' : 'memory' : value;
  const services: ('computer' | 'channels')[] = [];
  if (page.management?.computer) services.push('computer');
  if (page.management?.channels) services.push('channels');
  const settingsSections: SettingsSection[] = ['profile', ...services, ...(page.models ? ['capabilities' as const] : []), ...(page.integrations ? ['connectors' as const, 'notifications' as const] : [])];
  return <SettingsDrafts.Provider value={navigation.registry}>
    <SettingsBotContext.Provider value={{ bot, select: () => {} }}>
    <article className={detailStyles.page} data-bot-detail={bot.id} data-bot-identity={`${bot.id}:${bot.createdAt}`}>
      <div className={detailStyles.returnBar} data-mac={typeof navigator !== 'undefined' && /Mac/.test(navigator.platform) || undefined}>
        <button ref={model.backElement} type="button" className={detailStyles.returnButton} data-bot-back="" onClick={back} disabled={busy || saving}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M14 8H2m5-5L2 8l5 5"/></svg>
          {t('navigation.returnTo', { name: t(model.section === 'groups' ? 'groups.title' : model.section === 'town' ? 'town.title' : model.section === 'recent' ? 'chat.recent' : 'navigation.myBots') })}
        </button>
      </div>
      <header className={detailStyles.header}>
        <BotAvatar bot={bot} size={48} />
        <div className={detailStyles.identity}><h1>{builtinName(bot, t('activity.locale'))}{bot.builtinRole && <small> · {alternateBuiltinName(bot.builtinRole, t('activity.locale'))}</small>}</h1>{builtinDescription(bot, t('activity.locale')) && <p>{builtinDescription(bot, t('activity.locale'))}</p>}</div>
        <div className={detailStyles.actions}>
          <Button variant="primary" disabled={busy || model.navigating || !model.ready} onClick={start}>{t('chat.openChat')}</Button>
          {page.town && (
            <Button
              variant="outline"
              data-bot-save-town=""
              disabled={busy || saving || savingTown}
              onClick={() => {
                if (!page.town) return;
                setSavingTown(true);
                void page.town.captureBot({ bot: { botId: bot.id, botCreatedAt: bot.createdAt } })
                  .then(
                    () => model.setToast({ text: t('town.savedNotice'), error: false }),
                    () => model.setToast({ text: t('town.errorGeneric'), error: true }),
                  )
                  .finally(() => { if (live.current) setSavingTown(false); });
              }}
            >
              {t('town.saveBotToTown')}
            </Button>
          )}
          <Menu open={more} onClose={() => setMore(false)} align="end" portal autoFocus
            anchor={<Button variant="ghost" aria-haspopup="menu" aria-expanded={more} disabled={busy || saving} onClick={() => setMore(!more)}>{t('card.more')}</Button>}
            items={[
              { id: 'duplicate', label: t('card.duplicate') },
              { id: 'delete', label: t('actions.delete'), danger: true },
            ]}
            onSelect={id => {
              setMore(false);
              navigation.leave(() => model.open({ kind: id === 'delete' ? 'delete' : 'duplicate', bot }));
            }} />
        </div>
      </header>
      {selected.status?.preset.state !== 'ok' && <p role="status">{t(selected.status?.preset.state === 'broken' ? 'card.statusBroken' : selected.status?.preset.state === 'missing' ? 'card.statusMissing' : 'card.statusUnknown')} {selected.status?.preset.reason}</p>}
      <div className={detailStyles.tabs} data-detail-navigation={primary}>
        <SegmentedTabs label={t('detail.navigation')} value={primary} onChange={next => openSection(firstPanel(next))}
          items={primaryTabs.map(value => ({ value, label: t(`detail.${value}`), id: `${uid}-${value}`,
            panelId: `${uid}-${value === primary ? panel : firstPanel(value)}-panel` })) as [import('@deepseek-ai/dsh-client-ui-primitives').SegmentedTab<PrimaryTab>, ...import('@deepseek-ai/dsh-client-ui-primitives').SegmentedTab<PrimaryTab>[]]} />
      </div>
      {primary !== 'settings' && <div className={detailStyles.settingsNav} data-detail-section={panel}>
        {(primary === 'resources' ? resources : ['overview', 'work', 'history'] as const).map(key =>
          <Button key={key} id={key === 'overview' ? `${uid}-summary` : `${uid}-${key}`} variant="ghost"
            aria-pressed={panel === key} onClick={() => openSection(key)}>
            {t(key === 'overview' ? 'detail.summary' : `detail.${key}`)}
          </Button>)}
      </div>}
      {panel === 'materials' && page.materialsWorkspace && <RetainedPanel active id={`${uid}-materials-panel`} labelledBy={`${uid}-materials`}>
        <BotMaterialsWorkspace key={JSON.stringify([bot.id, bot.createdAt, selected.status?.mainSessionId])} entry={selected}
          actions={page.materialsWorkspace} onSettings={() => { setSettingsPanel('profile'); setPanel('settings'); }} onMemory={() => openFromMaterials('memory')}
          onSkills={page.models && (() => openFromMaterials('skills'))} t={t} />
      </RetainedPanel>}
      {panel === 'skills' && page.models && <RetainedPanel active id={`${uid}-skills-panel`} labelledBy={`${uid}-skills`}>
        <BotSkills key={`${bot.id}:${bot.createdAt}`} bot={bot} actions={page.models} t={t} />
        <Button variant="ghost" onClick={() => openFromMaterials('settings')}>{t('detail.manageTools')}</Button>
      </RetainedPanel>}
      <RetainedPanel active={panel === 'overview'} id={`${uid}-overview-panel`} labelledBy={`${uid}-overview`}>
        {summary && <PendingWork source={summary} mode="overview" useSessionStatus={page.useSessionStatus}
          onShowAll={() => { setPanel('work'); document.getElementById(`${uid}-work`)?.focus(); }} t={t} />}
        {!page.pendingWork && page.followUp && <div className={detailStyles.section}><FollowUpPanel source={page.followUp}
          subject={{ kind: 'bot', bot: { botId: bot.id, botCreatedAt: bot.createdAt } }} mode="summary" active={panel === 'overview'}
          onShowAll={() => { setPanel('work'); document.getElementById(`${uid}-work`)?.focus(); }} t={t} /></div>}
        {services.length > 0 && <div className={detailStyles.services} data-bot-services="">
          {services.map(key => <button type="button" key={key} onClick={() => {
            setSettingsPanel(key);
            setPanel('settings');
            document.getElementById(`${uid}-settings`)?.focus();
          }}>
            <span><strong>{t(`detail.${key}`)}</strong><small>{t(`detail.${key}Hint`)}</small></span>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
              <path d="M6 3l5 5-5 5" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>)}
        </div>}
        <section data-bot-persona={bot.id} className={detailStyles.section}>
          <div className={detailStyles.sectionHeading}>
            <h2>{t('persona.title')}</h2>
            <Button variant="ghost" onClick={() => { setPanel('settings'); setSettingsPanel('profile'); model.cancelNavigation(); }}>{t('card.edit')}</Button>
          </div>
          <p className={detailStyles.persona}>{builtinPersona(bot, t('activity.locale')) || t('persona.empty')}</p>
          {page.onEditPersona && <Button variant="ghost" disabled={busy || model.navigating || !model.ready} onClick={() => navigation.leave(() => { void model.navigate(async () => { await page.onEditPersona?.(bot); }, 'errors.start'); })}>{t('persona.edit')}</Button>}
          <dl className={detailStyles.facts}><dt>{t('manage.model')}</dt><dd>{bot.model ? `${bot.model.provider} / ${bot.model.model}` : t('profile.inheritModel')}</dd>
            <dt><button type="button" className={detailStyles.memoryLink} onClick={() => openFromMaterials('memory')}>{t('detail.memory')}</button></dt>
            <dd>{t(bot.memory.enabled ? 'editor.enabled' : 'editor.disabled')}</dd></dl>
           {bot.builtinRole === 'sidekick' && !bot.model && <Button variant="ghost" onClick={() => {
            setPanel('settings'); setSettingsPanel('profile');
          }}>{t('teamUsage.chooseModel')}</Button>}
          <details onToggle={e => setDiagnostics(e.currentTarget.open)}><summary>{t('botPanel.moreInfo')}</summary>{diagnostics && panel === 'overview' && page.materialsWorkspace?.files &&
            <WorkspaceDiagnostics entry={selected} actions={page.materialsWorkspace} onSkills={page.models && (() => openFromMaterials('skills'))} t={t} />}</details>
          <details><summary>{t('detail.identity')}</summary><code>{bot.id}</code></details>
        </section>
        {page.groups && (() => {
          const memberGroups = groupsSnapshot.groups.filter(row =>
            !row.group.archived &&
            !row.group.supergroup &&
            row.members.some(member => member.removedAt === undefined && member.bot.botId === bot.id && member.bot.botCreatedAt === bot.createdAt),
          );
          return (
            <section className={detailStyles.section} data-bot-groups={bot.id} aria-label={t('bots.groupsTitle')}>
              <h2>{t('bots.groupsTitle')}</h2>
              {memberGroups.length === 0 ? (
                <p className={detailStyles.notice}>{t('bots.groupsEmpty')}</p>
              ) : (
                <ul className={detailStyles.groupList}>
                  {memberGroups.map(row => {
                    const role = row.group.memberRoles?.find(item => item.bot.botId === bot.id && item.bot.botCreatedAt === bot.createdAt)?.role.trim();
                    return (
                      <li key={`${row.group.id}:${row.group.createdAt}`}>
                        <button
                          type="button"
                          className={detailStyles.groupItem}
                          data-bot-group={row.group.id}
                          onClick={() => navigation.leave(() => {
                            model.setSelectedGroup({ id: row.group.id, createdAt: row.group.createdAt });
                            model.setTab('groups');
                            model.setShowDetail(false);
                          })}
                        >
                          <span className={detailStyles.groupItemName}>{row.group.name}</span>
                          <span className={detailStyles.groupItemRole} data-bot-group-role={row.group.id}>{role || t('bots.groupRoleNone')}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })()}
      </RetainedPanel>
      <RetainedPanel active={panel === 'work'} id={`${uid}-work-panel`} labelledBy={`${uid}-work`}>
        <WorkDraftScope leaveRef={leaveWork} t={t}>
        <div className={detailStyles.section}><Button variant="ghost" disabled={busy || model.navigating || !model.ready} onClick={start}>{t('detail.createTask')}</Button></div>
        <BotWorkSection page={page} model={model} bot={bot} active={panel === 'work'}
          onSettings={setting => { leaveWork.current(() => { setPanel('settings'); setSettingsPanel(setting); }); }}>
          <section ref={otherWork} data-bot-other-work="" tabIndex={-1} aria-label={t('botPanel.otherWork')}>
            {page.background && <BackgroundTasksPanel bot={bot} actions={page.background} t={t} />}
            {page.routines && <RoutinePanel actions={page.routines} bots={bots} botId={bot.id} onOpenSession={page.onOpenSession} t={t} />}
          </section>
          {panel === 'work' && <section ref={messages} tabIndex={-1} data-bot-messages="" aria-label={t('botPanel.messages')}>
            {page.messages ? <MessageOverviewPanel botId={bot.id} actions={page.messages} onOpen={page.onOpenSession} t={t} />
              : <p role="status">{t('messages.disabled')}</p>}
          </section>}
          {panel === 'work' && page.materialsWorkspace && selected.status?.mainSessionId &&
            <WorkMaterials scope={{ bot: { botId: bot.id, botCreatedAt: bot.createdAt } }} sessionId={selected.status.mainSessionId}
              actions={page.materialsWorkspace.work} bots={[bot]} t={t} />}
        </BotWorkSection>
        </WorkDraftScope>
      </RetainedPanel>
      <RetainedPanel active={panel === 'memory'} id={`${uid}-memory-panel`} labelledBy={`${uid}-memory`}>
        {page.management ? <ManagementPanel bots={bots} actions={page.management} createMemoryPanel={page.createMemoryPanel} active={panel === 'memory'} t={t} />
          : <MemoryTab bot={bot} create={page.createMemoryPanel} active={panel === 'memory'} t={t} />}
      </RetainedPanel>
      <RetainedPanel active={panel === 'settings'} id={`${uid}-settings-panel`} labelledBy={`${uid}-settings`}>
        <div className={detailStyles.settingsNav} data-bot-settings={settingsPanel}>{settingsSections.map(key => <Button key={key} variant="ghost" aria-pressed={settingsPanel === key} onClick={() => setSettingsPanel(key)}>{t(`detail.${key}`)}</Button>)}</div>
        <RetainedPanel active={settingsPanel === 'profile'}>
          {(profileActive || profileMounted) && (
            <section className={detailStyles.section} data-bot-profile-editor="" aria-label={t('detail.profile')}>
              <p className={detailStyles.notice}>{t('bots.newSessionsNotice')}</p>
              <BotEditor key={`${bot.id}:${bot.createdAt}`} embedded bot={bot} avatarWarning={selected.status?.warnings?.includes('avatar/invalid')} models={page.models} busy={busy}
                onEnsureHome={page.onEnsureHome} onEnsureBotsWorkspace={page.onEnsureBotsWorkspace} onPickDirectory={page.onPickDirectory}
                onCancel={() => {}}
                onSave={async input => { setSaving(true); try { await page.onUpdate(bot.id, input); if (live.current) { model.setToast({ text: t('bots.saveSuccess'), error: false }); } } finally { if (live.current) setSaving(false); } }} t={t} />
              {profileActive && selected.status?.mainSessionId && page.materialsWorkspace?.dispatch &&
                <ChatEngineProfile bot={bot} sessionId={selected.status.mainSessionId} actions={page.materialsWorkspace.dispatch} t={t} />}
              {profileActive && page.materialsWorkspace?.dispatch && <ExternalDispatchPanel key={JSON.stringify([bot.id, bot.createdAt])} settings bot={bot} actions={page.materialsWorkspace.dispatch} t={t} />}
            </section>
          )}
        </RetainedPanel>
        {page.management?.computer && <RetainedPanel active={settingsPanel === 'computer'}>
          <ComputerPanel key={`${bot.id}:${bot.createdAt}`} bot={bot} request={page.management.computer}
            active={panel === 'settings' && settingsPanel === 'computer'} t={t} />
        </RetainedPanel>}
        {page.management?.channels && <RetainedPanel active={settingsPanel === 'channels'}>
          <ChannelsPanel key={`${bot.id}:${bot.createdAt}:${requestId ?? ''}`} bot={bot} request={page.management.channels}
            initialChannel={destination?.channelId} imPanel={page.management.imPanel}
            active={panel === 'settings' && settingsPanel === 'channels'} t={t} onOpenSession={page.onOpenSession} />
        </RetainedPanel>}
        {page.models && <RetainedPanel active={settingsPanel === 'capabilities'}>
          <Button variant="ghost" onClick={() => openFromMaterials('skills')}>{t('detail.skills')}</Button>
          <CapabilitiesPanel expanded placement="tools" bot={bot} actions={page.models} t={t} />
        </RetainedPanel>}
        {page.integrations && <>
          <RetainedPanel active={settingsPanel === 'connectors'}><ConnectorsPanel actions={page.integrations} active={panel === 'settings' && settingsPanel === 'connectors'} bots={bots} onOpenSession={page.onOpenSession} t={t} /></RetainedPanel>
          <RetainedPanel active={settingsPanel === 'notifications'}><NotificationsPanel actions={page.integrations} bots={bots} onOpenSession={page.onOpenSession} t={t} /></RetainedPanel>
        </>}
      </RetainedPanel>
      <RetainedPanel active={panel === 'history'} id={`${uid}-history-panel`} labelledBy={`${uid}-history`}>
        <BotSessionHistory page={page} model={model} />
        {panel === 'history' && page.models && selected.status && <CapabilitiesPanel placement="history" bot={bot}
          mainSessionId={selected.status.boundMainSessionId ?? selected.status.mainSessionId} actions={page.models} t={t} />}
      </RetainedPanel>
      {navigation.confirmation}
    </article>
    </SettingsBotContext.Provider>
  </SettingsDrafts.Provider>;
}

function BotWorkSection({ page, model, bot, active, onSettings, children }: {
  page: BotsPageProps;
  model: BotsPageModel;
  bot: NonNullable<BotsPageModel['selected']>['bot'];
  active: boolean;
  onSettings(section: SettingsSection): void;
  children: ReactNode;
}) {
  const owner = { botId: bot.id, botCreatedAt: bot.createdAt };
  const { proactive, proactiveResponsibilities, proactiveGovernance, proactiveFeedback, followUp, onOpenFollowUpWork, t } = page;
  const continuationPolicy = useFollowUpPolicyRevision(followUp, { kind: 'bot', bot: owner }, active);
  const { snapshot, refresh } = useProactiveWork(page.proactiveWork, owner, active && !!proactive);
  const destination = model.detailDestination;
  return <>
    {followUp && <div className={detailStyles.section}><FollowUpPanel source={followUp} subject={{ kind: 'bot', bot: owner }}
      mode="detail" active={active} navigation={{
        canOpen: origin => origin.kind === 'work' ? !!onOpenFollowUpWork : !!followUpSessionTarget(origin),
        open: (origin, signal) => origin.kind === 'work'
          ? onOpenFollowUpWork?.(owner, origin.ticketId) : followUp.openSession(origin, signal),
      }}
      advanced={allowed => active && allowed && snapshot.status?.state === 'ready' && !snapshot.status.localFeedScope && proactive?.setup
        ? <ProactiveSetup setup={proactive.setup} refresh={refresh} t={t} /> : null} t={t} /></div>}
    {active && proactive && <SuggestionPanel actions={proactive} bot={bot} snapshot={snapshot} refresh={refresh} followUpControls={!!followUp}
      continuationPolicy={continuationPolicy}
      target={destination?.target?.kind === 'work' || destination?.target?.kind === 'suggestion' ? destination.target : undefined} onTargetReached={() => {
        if (destination) model.onDetailTargetReached(destination.requestId);
      }} onOpen={page.onOpenSession} t={t} />}
    {children}
    {/* These independent reads can fill their panels after the work link is focused. */}
    {/* Optional power-user tools stay folded so enabling follow-ups does not flood the everyday task view. */}
    {active && proactive && snapshot.status?.state !== 'disabled' && <details className={`${detailStyles.section} ${workspaceStyles.content}`} data-proactive-advanced="">
      <summary>{t('responsibility.advanced')}</summary>
      {proactiveResponsibilities && <ResponsibilityWorkspace bot={bot} actions={proactiveResponsibilities}
        status={snapshot.status} refresh={refresh} loading={snapshot.loading} failed={!!snapshot.error} t={t} />}
      {proactiveGovernance && <GovernancePanel actions={proactiveGovernance} source={snapshot.status?.localFeedScope} refresh={refresh} t={t} />}
      {proactiveFeedback && <FeedbackWorkspace owner={owner} actions={proactiveFeedback} t={t}
        onSettings={setting => onSettings(setting === 'notifications' ? 'notifications' : setting === 'workspace' ? 'profile' : 'capabilities')} />}
    </details>}
  </>;
}
