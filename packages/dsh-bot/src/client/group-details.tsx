import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from '@deepseek-ai/cordis';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client';
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives';
import { groupKey, type GroupSummary } from '../shared/groups.js';
import type { BotRecord } from '../shared/schema.js';
import type { ExecutionBridge } from './group-execution.js';
import type { GroupActions } from './groups-state.js';
import type { BotCatalog } from './state.js';
import { loadErrorKey, requiresRestart } from './restart-required.js';
import { GroupAvatar } from './components/GroupAvatar.js';
import { GroupOverview, GroupTabs, type GroupOverviewSection } from './components/GroupOverview.js';
import { GroupMaterialsList } from './components/GroupMaterials.js';
import { SettingsDrafts, useSettingsNavigation } from './components/SettingsNavigation.js';
import { WorkMaterials, type WorkMaterialsActions } from './work-materials.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/groups.module.css?inline';
import styles from './styles/groups.module.css';

const tabId = 'dsh-bot.group-details';
const tabKind = 'dsh-bot-group-details';
declare module '@deepseek-ai/dsh-client-ui-sidebar-right/client' {
  interface SidebarRightTabParamsMap { 'dsh-bot-group-details': { id: string; createdAt: number } }
}
type Dependencies = {
  actions: GroupActions;
  bots: BotCatalog;
  executionBridge?: ExecutionBridge;
  work: WorkMaterialsActions;
  openOrigin(group: GroupSummary): Promise<void>;
  stopWork(group: GroupSummary): Promise<void>;
  openBot(bot: BotRecord): Promise<void>;
};

const emptyMaterialsSnapshot: ReturnType<ReturnType<GroupActions['createView']>['getSnapshot']> = {
  loading: true,
  loaded: false,
  pollIntervalMs: 0,
};
const subscribeNoMaterials = () => () => {};
const getEmptyMaterials = () => emptyMaterialsSnapshot;

function GroupMaterials({ summary, actions, t }: { summary: GroupSummary; actions: GroupActions } & PropsLocale<'dsh-bot'>) {
  const { id: groupId, createdAt: groupCreatedAt } = summary.group;
  const [owned, setOwned] = useState<{ id: string; createdAt: number; source: ReturnType<GroupActions['createView']> }>();
  useEffect(() => {
    const source = actions.createView({ groupId, groupCreatedAt });
    setOwned({ id: groupId, createdAt: groupCreatedAt, source });
    return () => source.dispose();
  }, [actions, groupId, groupCreatedAt]);
  const catalog = owned?.id === groupId && owned.createdAt === groupCreatedAt ? owned.source : undefined;
  const { view, error } = useSyncExternalStore(catalog?.subscribe ?? subscribeNoMaterials, catalog?.getSnapshot ?? getEmptyMaterials, catalog?.getSnapshot ?? getEmptyMaterials);
  const key = groupKey(summary.group);
  if (error) return <p role="alert">{t(loadErrorKey(error, 'groups.disconnected'))}{!requiresRestart(error) && <> <button type="button" onClick={() => { void catalog?.refresh(); }}>{t('bots.refresh')}</button></>}</p>;
  if (!view) return <p role="status">{t('groups.loading')}</p>;
  if (view.group.id !== key.groupId || view.group.createdAt !== key.groupCreatedAt || view.group.rootSessionId !== summary.group.rootSessionId)
    return <p role="alert">{t('groups.disconnected')}</p>;
  return <GroupMaterialsList view={view} actions={actions} t={t} />;
}
function GroupDetails({ summary, initialSection, revision, actions, bots, work, executionBridge, openOrigin, stopWork, openBot, close, t }: Dependencies &
  { summary: GroupSummary; initialSection: 'settings' | 'members'; revision: number; close(): void } & PropsLocale<'dsh-bot'>) {
  useStyleSheet('groups', css);
  const botState = useSyncExternalStore(bots.subscribe, bots.getSnapshot);
  const [section, setSection] = useState<GroupOverviewSection>(initialSection);
  const navigation = useSettingsNavigation(t);
  const opened = useRef(revision);
  useEffect(() => {
    if (opened.current === revision) return;
    opened.current = revision;
    if (initialSection !== section) navigation.leave(() => setSection(initialSection));
  }, [revision, initialSection, section, navigation.leave]);
  const [stopping, setStopping] = useState(false);
  const stopLock = useRef(false);
  const [failed, setFailed] = useState(false);
  const uid = useId();
  const records = botState.entries.map(row => row.bot);
  const { group, members } = summary;
  return <SettingsDrafts.Provider value={navigation.registry}><section className={`${styles.panel} ${styles.overview} ${styles.groupDetails}`} data-group-details={group.id} aria-label={t('botMode.detailsAndMaterials')}>
    <header className={styles.overviewHeader}><GroupAvatar size={40} members={members.filter(member => member.removedAt === undefined)} bots={records} />
      <div className={styles.overviewIdentity}><h3>{group.name}</h3><p>{t('navigation.memberCount', { count: members.filter(member => member.removedAt === undefined).length })}</p></div>
      <Button variant="ghost" size="sm" onClick={() => navigation.leave(close)}>{t('actions.close')}</Button>
    </header>
    <p className={styles.groupDetailsStatus} data-group-details-status=""><StateDot state={summary.running ? 'ongoing' : group.archived ? 'idle' : 'done'} />{t(group.archived ? 'groups.archived' : summary.running ? 'groups.running' : 'groups.ready')}</p>
    {group.supergroup && <>
      <p className={styles.modeHint}>{t('botMode.groupScope')}</p>
      <Button variant="ghost" onClick={() => { setFailed(false); void openOrigin(summary).catch(() => setFailed(true)); }}>{t('taskSupport.openOrigin')}</Button>
    </>}
    <GroupTabs uid={uid} compact section={section} t={t} onChange={next => {
      if (next !== section) navigation.leave(() => { setSection(next); });
    }} />
    {failed && <p role="alert">{t('activity.openError')}</p>}
    {group.supergroup && summary.running && <Button variant="ghost" disabled={stopping} onClick={() => {
      if (stopLock.current) return;
      stopLock.current = true;
      setStopping(true);
      setFailed(false);
      void stopWork(summary).catch(() => setFailed(true)).finally(() => { stopLock.current = false; setStopping(false); });
    }}>{t('supergroup.stop')}</Button>}
    {section === 'materials' ? <div id={`${uid}-materials-panel`} role="tabpanel" aria-labelledby={`${uid}-materials`}>
        <p className={styles.modeHint}>{t('botMode.materialScope')}</p>
        {group.supergroup && <WorkMaterials scope={{ group: groupKey(group) }} sessionId={group.rootSessionId} actions={work} bots={records} t={t} />}
        <GroupMaterials summary={summary} actions={actions} t={t} />
    </div> : <GroupOverview summary={summary} actions={actions} bots={records}
        section={section} tabPrefix={uid} onSectionChange={setSection} showHeader={false} showTabs={false} compactSettings executionBridge={executionBridge}
        onOpenBot={bot => { setFailed(false); void openBot(bot).catch(() => setFailed(true)); }} onDeleted={close} t={t} />}
    {navigation.confirmation}
  </section></SettingsDrafts.Provider>;
}

export function registerGroupDetails(ctx: Context, deps: Dependencies) {
  let ready = false;
  ctx.inject(['sidebarRight', 'sidebarRightTabs'], scope => {
    const t = scope.locale.bind('dsh-bot');
    scope.effect(() => {
      const release = scope.sidebarRightTabs.register({ id: tabId, kind: tabKind, title: () => t('botMode.detailsAndMaterials') });
      ready = true;
      return () => { ready = false; release(); };
    }, 'dsh-bot: group details tab');
    scope.effect(() => scope.slots.inject('sidebar.right.pane.tab', () => scope.slots.register({
      name: 'sidebar.right.pane.tab', key: tabId, locale: 'dsh-bot',
    }, (props: PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'dsh-bot'>) => {
      const { visible, navigation } = props.useTabInfo().tab;
      const catalog = useSyncExternalStore(deps.actions.catalog.subscribe, deps.actions.catalog.getSnapshot);
      const target = navigation.params as { id?: string; createdAt?: number; section?: string } | undefined;
      const summary = catalog.groups.find(({ group }) => group.rootSessionId === props.sessionId &&
        (!target || group.id === target.id && group.createdAt === target.createdAt));
      if (!visible) return null;
      if (!summary) return <p role="status">{props.t(catalog.error ? loadErrorKey(catalog.error, 'groups.disconnected') : catalog.loaded ? 'navigation.targetMissing' : 'groups.loading')}</p>;
      return <GroupDetails key={JSON.stringify([summary.group.id, summary.group.createdAt])}
        initialSection={target?.section === 'settings' ? 'settings' : 'members'} revision={navigation.revision} summary={summary} {...deps} close={() => { if (scope.sidebarRight.isExpanded()) scope.sidebarRight.toggleExpanded(); }} t={props.t} />;
    })), 'dsh-bot: group details body');
  });
  return (summary: GroupSummary, section?: 'settings') => {
    const sidebar = ctx.get('sidebarRight');
    const { id, createdAt, rootSessionId } = summary.group;
    if (!ready || sidebar?.mounted.getSnapshot() !== rootSessionId as SessionId) return false;
    try { sidebar.openTab(tabKind, { params: { id, createdAt, ...(section ? { section } : {}) } }); return true; }
    catch { return false; }
  };
}
