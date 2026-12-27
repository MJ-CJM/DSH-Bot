import { WorkspaceNav } from './WorkspaceNav.js';
import { BuiltinPicker } from './BuiltinPicker.js';
import { PendingTaskSupport } from '../task-support.js';
import { PendingWork } from '../pending-work.js';
import { GroupsPanel } from '../components/GroupsPanel.js';
import { ManagementWorkspace } from '../components/ManagementWorkspace.js';
import { SettingsDrafts } from '../components/SettingsNavigation.js';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { RecentConversations } from './RecentConversations.js';
import { DirectoryPending } from './DirectoryPending.js';
import { Button, IconPlusOutlineRegular, Toast } from '@deepseek-ai/dsh-client-ui-primitives';
import { useStyleSheet } from '../use-style-sheet.js';
import styles from '../styles/bots.module.css';
import identityCss from '../styles/identity.module.css?inline';
import css from '../styles/bots.module.css?inline';

import type { BotsPageProps } from './bots-page-types.js';
import { useBotsPage } from './use-bots-page.js';
import { sortGroupCandidateEntries } from '../activity-view.js';
import { PageRestartContext } from '../restart-required.js';
import { BotsTab } from './BotsTab.js';
import { BotDialogs } from './BotDialogs.js';
import { TownPage } from './TownPage.js';
import { ReportIssue } from '../components/ReportIssue.js';
export type { BotsPageInjected, BotsPageProps } from './bots-page-types.js';

const noPageRequest = () => undefined;
const noPageSubscription = () => () => {};
export function BotsPage(page: BotsPageProps) {
  const { management, groups, routines, integrations, collaboration, createMemoryPanel, onOpenSession, onRefresh, t } =
    page;
  const model = useBotsPage(page);
  const { settings } = model;
  const [creatingGroup, setCreatingGroup] = useState(() => {
    if (page.pageNavigation?.create !== 'group') return false;
    delete page.pageNavigation.create;
    return true;
  });
  const request = useSyncExternalStore(page.pageNavigation?.subscribe ?? noPageSubscription, page.pageNavigation?.getRequest ?? noPageRequest);
  const handledRequest = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!request || handledRequest.current === request.sequence) return;
    handledRequest.current = request.sequence;
    page.pageNavigation?.consume?.(request.sequence);
    settings.leave(() => {
      model.setTab(request.section); model.setShowDetail(false);
      setCreatingGroup(request.create === 'group');
      if (request.create === 'bot') model.open({ kind: 'create' });
    });
  }, [request, page.pageNavigation, settings, model]);
  const text = (key: string) => t(key as Parameters<typeof t>[0]);
  const { snapshot, pageElement, compact, tab, setTab, section, busy, open, entries, unavailable, restartRequired, toast, setToast } = model;
  const cannotCreate = busy || model.navigating || !snapshot.loaded;
  const removing = busy && model.dialog?.kind === 'delete' ? model.dialog.bot : undefined;
  const refreshRef = useRef(onRefresh);
  refreshRef.current = onRefresh;
  const getCatalogSnapshotRef = useRef(page.getCatalogSnapshot);
  getCatalogSnapshotRef.current = page.getCatalogSnapshot;
  const isCatalogRefreshingRef = useRef(page.isCatalogRefreshing);
  isCatalogRefreshingRef.current = page.isCatalogRefreshing;
  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;
  const prevNavRef = useRef<{ tab: typeof tab; section: typeof section; creatingGroup: boolean } | null>(null);
  useEffect(() => {
    const prev = prevNavRef.current;
    prevNavRef.current = { tab, section, creatingGroup };
    if (!prev) {
      const latest = getCatalogSnapshotRef.current?.() ?? snapshotRef.current;
      if (latest.error && !isCatalogRefreshingRef.current?.()) void refreshRef.current();
      return;
    }
    const enteredGroups = section === 'groups' && (prev.section !== 'groups' || (prev.tab === 'management' && tab !== 'management'));
    if (enteredGroups || (creatingGroup && !prev.creatingGroup)) {
      void refreshRef.current();
    }
  }, [tab, section, creatingGroup]);
  const groupBots = sortGroupCandidateEntries(snapshot.entries, model.activity.bots, model.locale).map((entry) => entry.bot);
  const selectedGroup = groups?.catalog.getSnapshot().groups.find(row => row.group.id === model.selectedGroup?.id && row.group.createdAt === model.selectedGroup.createdAt);
  const sectionLabel = section === 'pending' ? t('navigation.inbox') : section === 'bots' ? t('navigation.myBots') : section === 'groups' ? (selectedGroup?.group.name ?? t('groups.title')) : section === 'town' ? t('town.title') : t('chat.recent');
  useStyleSheet('bots', css);
  useStyleSheet('identity', identityCss);
  return (
    <SettingsDrafts.Provider value={settings.registry}><section
      ref={pageElement}
      className={`${styles.page} ${compact ? styles.compact : styles.wide}`}
      data-bots-page=""
      aria-label={t('bots.title')}
    >
      <div className={styles.pageScroll} ref={model.scrollElement} onScroll={event => model.rememberScroll(event.currentTarget.scrollTop)}>
        <div className={styles.pageContent}>
          <header hidden={model.showDetail && tab !== 'management'} className={styles.header}>
            <div className={styles.heading}>
              <h1 className={styles.title}>{t(tab === 'management' ? 'chat.settings' : 'bots.title')}</h1>
              {tab === 'management' && <p className={styles.subtitle}>{t('navigation.settingsFrom', { name: sectionLabel })}</p>}
            </div>
            {tab !== 'management' && !creatingGroup && (
              <div className={styles.creationActions}>
                <Button variant="primary" size="sm" icon={<IconPlusOutlineRegular size={14} />}
                  className={styles.createButton} data-bots-create-cta="" disabled={cannotCreate || model.pageRestart.bots}
                  onClick={() => settings.leave(() => {
                    if (section === 'groups') setTab('bots');
                    open({ kind: 'create' });
                  })}>{t('bots.create')}</Button>
                {groups && section !== 'groups' && (
                  <Button variant="outline" size="sm" icon={<IconPlusOutlineRegular size={14} />}
                    className={styles.createButton} disabled={cannotCreate || model.pageRestart.groups}
                    onClick={() => settings.leave(() => { setTab('groups'); setCreatingGroup(true); })}>
                    {t('groups.create')}
                  </Button>
                )}
              </div>
            )}
            <div className={styles.actions}>
              <ReportIssue t={t} />
              <button type="button" ref={model.settingsButton} className={styles.button} data-settings-navigation="" onClick={() => settings.leave(() => { if (tab === 'management') model.returnFromSettings(); else { setCreatingGroup(false); setTab('management'); } })}>{tab === 'management' ? t('navigation.returnTo', { name: sectionLabel }) : text('chat.settings')}</button>
            </div>
          </header>
          <WorkspaceNav page={page} model={model} creatingGroup={creatingGroup} closeCreate={() => setCreatingGroup(false)} />
          {model.restartError && (
            <div role="alert" className={styles.error} data-restart-required="">
              <p>{t('errors.restartRequired')}</p>
              <details>
                <summary>{t('errors.technicalDetails')}</summary>
                <p>{model.restartError.code}</p>
                {model.restartError.message && <p>{model.restartError.message}</p>}
              </details>
              <ReportIssue feature="bots" code={model.restartError.code} t={t} />
            </div>
          )}
          {/* Sections stay readable so unsaved drafts can be copied; they drop their own load notices and pause Host writes. */}
          <PageRestartContext.Provider value={model.pageRestart}>
          {tab === 'management' && (<>
            <p className={styles.subtitle}>{t('simple.settingsHint')}</p>
            <SettingsDrafts.Provider value={settings.registry}>
            <ManagementWorkspace
              engines={page.materialsWorkspace?.dispatch?.engines}
              management={management}
              integrations={integrations}
              routines={routines}
              collaboration={collaboration}
              bots={entries.map((entry) => entry.bot)}
              initialBot={section === 'bots' && model.showDetail ? model.selected?.bot : undefined}
              createMemoryPanel={createMemoryPanel}
              onOpenSession={onOpenSession}
              t={t}
            />
            </SettingsDrafts.Provider>
          </>)}
          <div hidden={tab === 'management' || model.showDetail}>
          {tab === 'pending' && model.directoryVisible && groups && !page.pendingWork && <DirectoryPending groups={groups} t={t} />}
          {tab === 'pending' && model.directoryVisible && page.taskSupport && page.openPendingTask && <PendingTaskSupport actions={page.taskSupport} open={page.openPendingTask} t={t} />}
          {tab === 'pending' && model.directoryVisible && page.pendingWork && <PendingWork source={page.pendingWork} groups={groups}
            removing={removing && { botId: removing.id, botCreatedAt: removing.createdAt }}
            useSessionStatus={page.useSessionStatus} t={t} />}
          {tab === 'pending' && !page.pendingWork && !groups && !page.taskSupport &&
            <p className={styles.hint}>{t('workReview.partial')}</p>}
          {section === 'bots' && page.onInstallBuiltin && snapshot.loaded &&
            <BuiltinPicker compact={entries.length > 0} bots={entries.map(entry => entry.bot)} install={page.onInstallBuiltin} t={t} />}
          {(section === 'bots' || section === 'recent') && <RecentConversations key={section} page={page} model={model} mode={section} />}
          {section === 'town' && (
            <TownPage
              bots={entries.map((entry) => entry.bot)}
              groups={groups?.catalog.getSnapshot().groups ?? []}
              town={page.town}
              onOpenBotChat={(bot) => {
                void model.navigate((signal) => (page.onStartExact ? page.onStartExact(bot, signal) : page.onStart(bot.id, signal)), 'errors.start');
              }}
              onOpenGroup={(group) => {
                model.setSelectedGroup({ id: group.id, createdAt: group.createdAt });
                if (groups) {
                  void groups.open({ groupId: group.id, groupCreatedAt: group.createdAt }).catch(() => {
                    setTab('groups');
                  });
                } else {
                  setTab('groups');
                }
              }}
              onNotice={(text, error) => setToast({ text, error: Boolean(error) })}
              t={t}
            />
          )}
          {groups && section === 'groups' && (
            <GroupsPanel
              key={creatingGroup ? 'create' : 'manage'}
              initialCreate={creatingGroup}
              visible={tab !== 'management' && !model.showDetail}
              selectedGroup={model.selectedGroup}
              onSelectGroup={model.setSelectedGroup}
              onOpenBot={model.showBot}
              onCreateFinished={() => setCreatingGroup(false)}
              onRefreshBots={() => { void refreshRef.current(); }}
              onNotice={(text, error) => setToast({ text, error: Boolean(error) })}
              actions={groups}
              bots={groupBots}
              workspaces={model.workspaces.items}
              onPickDirectory={page.onPickDirectory}
              t={t}
              onOpenSession={onOpenSession}
            />
          )}
          {snapshot.error && !restartRequired && (
            <div role="alert" className={styles.error}>
              <p>{t(unavailable ? 'errors.unavailable' : 'errors.load')}</p>
              {snapshot.error.code && <p>{snapshot.error.code}</p>}
              {snapshot.error.message && <p>{snapshot.error.message}</p>}
              <button
                type="button"
                className={styles.button}
                onClick={() => {
                  void onRefresh();
                }}
              >
                {t('actions.retry')}
              </button>
            </div>
          )}
          {!snapshot.loaded && snapshot.loading && (
            <p className={styles.loading} role="status">
              {t('bots.loading')}
            </p>
          )}
          {section === 'bots' && snapshot.loaded && !snapshot.error && snapshot.entries.length === 0 && (
            <div className={styles.empty}>
              <h2>{t('bots.empty')}</h2>
              <p>{t('bots.emptyHint')}</p>
            </div>
          )}
          </div>
          {model.showDetail && <BotsTab key={`${model.selected?.bot.id}:${model.selected?.bot.createdAt}`} page={page} model={model} />}
          </PageRestartContext.Provider>
        </div>
      </div>
      <PageRestartContext.Provider value={model.pageRestart}><BotDialogs page={page} model={model} /></PageRestartContext.Provider>
      {settings.confirmation}
      {toast && !toast.error && <Toast key={toast.text} text={toast.text} tone="success" onDone={() => setToast(undefined)} />}
      {toast?.error && (
        <div className={styles.error} role={toast.error ? 'alert' : 'status'}>
          <span>{toast.text}</span>
          {toast.recoveryPath && <p>{t('delete.homeRecoveryPath')} <code>{toast.recoveryPath}</code></p>}
          <button type="button" className={styles.button} onClick={() => setToast(undefined)}>
            {t('actions.dismiss')}
          </button>
        </div>
      )}
    </section></SettingsDrafts.Provider>
  );
}
