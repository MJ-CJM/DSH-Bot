import { ComputerPanel } from './ComputerPanel.js';
import { ChannelsPanel } from './ChannelsPanel.js';
import { EngineManager } from './EngineManager.js';
import type { DispatchActions } from './ExternalDispatch.js';
import { RetainedPanel } from './RetainedPanel.js';
import { useId, useState, useSyncExternalStore } from 'react';
import { SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives';
import { SettingsBotContext, useBotSelection } from './SettingsBotContext.js';
import { SettingsDrafts, useSettingsNavigation } from './SettingsNavigation.js';
import { ManagementHeader } from './ManagementHeader.js';
import { Statistics } from './WorkspaceStatistics.js';
import css from '../styles/settings.module.css?inline';
import settingsStyles from '../styles/settings.module.css';
import { useStyleSheet } from '../use-style-sheet.js';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotRecord } from '../../shared/schema.js';
import type { BotsPageInjected } from '../pages/BotsPage.js';
import type { IntegrationActions } from '../integrations-state.js';
import { ManagementPanel } from './ManagementPanel.js';
import { ConnectorsPanel } from './ConnectorsPanel.js';
import { NotificationsPanel } from './NotificationsPanel.js';
import { CollaborationPanel, ImPanel } from './CollaborationPanel.js';
import { RoutinePanel } from './RoutinePanel.js';
import { WhaleGlyph } from './WhaleGlyph.js';
function NotificationLabel({ actions, t }: { actions: IntegrationActions } & PropsLocale<'dsh-bot'>) {
  const snapshot = useSyncExternalStore(actions.catalog.subscribe, actions.catalog.getSnapshot, actions.catalog.getSnapshot);
  return <>{t('notifications.notifications')}{snapshot.unread > 0 && <span role="status" aria-label={t('settings.unreadAllBots')} title={t('settings.unreadAllBots')}><WhaleGlyph size={14} />{snapshot.unread}</span>}</>;
}

type Tab = 'engines' | 'records' | 'connectors' | 'notifications' | 'routines' | 'collaboration' | 'im' | 'computer' | 'channels';
const noSubscribe = () => () => {};
export function ManagementWorkspace({
  engines,
  management,
  integrations,
  routines,
  collaboration,
  bots,
  initialBot,
  createMemoryPanel,
  onOpenSession,
  t,
}: Pick<
  BotsPageInjected,
  'management' | 'integrations' | 'routines' | 'collaboration' | 'createMemoryPanel' | 'onOpenSession'
> & { engines?:DispatchActions['engines']; bots: BotRecord[]; initialBot?: BotRecord } & PropsLocale<'dsh-bot'>) {
  const selection = useBotSelection(bots, initialBot);
  const imInstalled = useSyncExternalStore(
    collaboration?.im.subscribe ?? noSubscribe,
    () => Boolean(collaboration?.im.getSnapshot().installed),
    () => false,
  );
  const navigation = useSettingsNavigation(t);
  const enginesNavigation = useSettingsNavigation(t);
  const uid = useId();
  const identity = selection.bot ? `${selection.bot.id}:${selection.bot.createdAt}` : 'none';
  const guardedSelection = {
    bot: selection.bot,
    select(id: string) {
      if (id === selection.bot?.id) return;
      navigation.leave(() => selection.select(id));
    },
  };
  const [selectedTab, setTab] = useState<Tab>(
    integrations ? 'connectors' : management ? 'records' : routines ? 'routines' : collaboration ? 'collaboration' : 'engines',
  );
  const labels = {
    engines:'engine.settings',
    records: 'manage.memoryTools',
    connectors: 'connectors.connectors',
    notifications: 'notifications.notifications',
    routines: routines ? 'routine.title' : 'manage.statistics',
    collaboration: 'team.title',
    im: 'im.title',
    computer: 'pc.tab',
    channels: 'channels.tab',
  } as const;
  const tabs: Tab[] = [
    ...(management ? (['records'] as const) : []),
    ...(integrations ? (['connectors', 'notifications'] as const) : []),
    ...(management?.computer ? (['computer'] as const) : []),
    ...(management?.channels ? (['channels'] as const) : []),
    ...(engines ? (['engines'] as const) : []),
    ...(routines || management ? (['routines'] as const) : []),
    ...(collaboration ? (['collaboration'] as const) : []),
    // IM is only a status page until a compatible dsh-im is installed; hide it otherwise.
    ...(collaboration && imInstalled ? (['im'] as const) : []),
  ];
  useStyleSheet('settings', css, tabs.length > 0);
  const tab = tabs.includes(selectedTab) ? selectedTab : tabs[0];
  if (!tab) return <p>{t('native.unavailable')}</p>;
  // If a service disappears, stay on the fallback page even if it reconnects later.
  if (tab !== selectedTab) setTab(tab);
  const global = tab === 'engines' || tab === 'routines' || tab === 'im';
  return (
    <SettingsDrafts.Provider value={navigation.registry}>
    <section aria-label={t('manage.navigation')} className={settingsStyles.workspace}
      data-management-scope={global ? 'global' : tab === 'connectors' ? 'mixed' : 'bot'}>
      <div className={settingsStyles.tabStrip}>
        <SegmentedTabs label={t('manage.navigation')} value={tab} onChange={value => {
          // Only the global engine editor unmounts on a tab change. Retained editors
          // clear secret inputs on blur while keeping their non-secret drafts.
          if (tab === 'engines' && value !== tab) enginesNavigation.leave(() => setTab(value));
          else setTab(value);
        }}
          items={tabs.map(key => ({ value: key, id: `${uid}-${key}`, panelId: `${uid}-${key}-panel`,
            label: key === 'notifications' && integrations ? <NotificationLabel actions={integrations} t={t} /> : t(labels[key]),
          })) as [import('@deepseek-ai/dsh-client-ui-primitives').SegmentedTab<Tab>, ...import('@deepseek-ai/dsh-client-ui-primitives').SegmentedTab<Tab>[]]} />
      </div>
      {engines && tab==='engines'&&<div role="tabpanel" id={`${uid}-engines-panel`} aria-labelledby={`${uid}-engines`}>
        <SettingsDrafts.Provider value={enginesNavigation.registry}>
          <EngineManager request={engines} t={t} />
        </SettingsDrafts.Provider>
        {enginesNavigation.confirmation}
      </div>}
      <SettingsBotContext.Provider value={guardedSelection}>
        {!global && (
          <div className={settingsStyles.scope}>
            {bots.length > 0 && <ManagementHeader title={t('settings.botContext')} contextSelector
              selector={{ bots, value: selection.bot?.id ?? '', onChange: selection.select }} t={t} />}
            {!selection.bot && <p role="status">{t(bots.length ? 'settings.botUnavailable' : 'settings.noBots')}</p>}
            {tab === 'notifications' && <p>{t('settings.notificationScope')}</p>}
          </div>
        )}
        <div key={identity} data-settings-bot={identity} hidden={global}>
          {management?.computer && selection.bot && (
            <RetainedPanel active={tab === 'computer'} id={`${uid}-computer-panel`} labelledBy={`${uid}-computer`}>
              <ComputerPanel bot={selection.bot} request={management.computer} t={t} active={tab==='computer'} />
            </RetainedPanel>
          )}
          {management?.channels && selection.bot && (
            <RetainedPanel active={tab === 'channels'} id={`${uid}-channels-panel`} labelledBy={`${uid}-channels`}>
              <ChannelsPanel onOpenSession={onOpenSession} bot={selection.bot} request={management.channels} imPanel={management.imPanel} t={t} active={tab==='channels'} />
            </RetainedPanel>
          )}
          {management && (
            <RetainedPanel active={tab === 'records'} id={`${uid}-records-panel`} labelledBy={`${uid}-records`}>
              <ManagementPanel bots={bots} actions={management} createMemoryPanel={createMemoryPanel} active={tab === 'records'} t={t} />
            </RetainedPanel>
          )}
          {integrations && (
            <>
              <RetainedPanel active={tab === 'connectors'} id={`${uid}-connectors-panel`} labelledBy={`${uid}-connectors`}>
                <ConnectorsPanel
                  actions={integrations}
                  active={tab === 'connectors'}
                  bots={bots}
                  onOpenSession={onOpenSession}
                  t={t}
                />
              </RetainedPanel>
              <RetainedPanel active={tab === 'notifications'} id={`${uid}-notifications-panel`} labelledBy={`${uid}-notifications`}>
                <NotificationsPanel actions={integrations} bots={bots} onOpenSession={onOpenSession} t={t} />
              </RetainedPanel>
            </>
          )}
          {collaboration && (
            <RetainedPanel active={tab === 'collaboration'} id={`${uid}-collaboration-panel`} labelledBy={`${uid}-collaboration`}>
              <CollaborationPanel actions={collaboration} bots={bots} onOpenSession={onOpenSession} t={t} />
            </RetainedPanel>
          )}
        </div>
      </SettingsBotContext.Provider>
      {/* Global panels keep their own state even if the selected Bot is replaced. */}
      {(routines || management) && (
        <RetainedPanel active={tab === 'routines'} id={`${uid}-routines-panel`} labelledBy={`${uid}-routines`}>
          <p className={settingsStyles.scope}>{t(routines && management ? 'settings.allBots' : routines ? 'settings.allRoutines' : 'settings.allStatistics')}</p>
          {routines && <RoutinePanel actions={routines} bots={bots} onOpenSession={onOpenSession} t={t} />}
          {management && <Statistics actions={management} t={t} />}
        </RetainedPanel>
      )}
      {collaboration && imInstalled && (
        <RetainedPanel active={tab === 'im'} id={`${uid}-im-panel`} labelledBy={`${uid}-im`}>
          <p className={settingsStyles.scope}>{t('settings.globalScope')}</p>
          <ImPanel actions={collaboration} t={t} />
        </RetainedPanel>
      )}
      {navigation.confirmation}
    </section>
    </SettingsDrafts.Provider>
  );
}
