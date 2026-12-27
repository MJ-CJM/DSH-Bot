import { useId } from 'react';
import { PendingWork } from '../pending-work.js';
import type { BotsPageProps } from './bots-page-types.js';
import type { BotsPageModel } from './use-bots-page.js';
import type { BotsSection } from './page-navigation.js';
import styles from '../styles/bots.module.css';

/** All workspace destinations remain reachable from the same navigation row. */
export function WorkspaceNav({ page, model, creatingGroup, closeCreate }: {
  page: BotsPageProps; model: BotsPageModel; creatingGroup: boolean; closeCreate(): void;
}) {
  const { t, groups, pendingWork, useSessionStatus } = page;
  const pendingId = useId();
  const { tab, settings, setTab, setShowDetail, showDetail } = model;
  const go = (key: BotsSection) => {
    if (tab === key && !creatingGroup && !showDetail) return;
    settings.leave(() => {
      setTab(key);
      closeCreate();
      setShowDetail(false);
    });
  };
  const withBadge = pendingWork && tab !== 'pending' && !model.restartError;
  if (showDetail && tab !== 'management') return null;
  return <nav className={styles.workspaceNavigation} aria-label={t('navigation.sections')}>
    <button type="button" aria-current={tab === 'recent' ? 'page' : undefined} onClick={() => go('recent')}>
      {t('chat.recent')}
    </button>
    <button type="button" aria-label={t('navigation.inbox')} aria-describedby={withBadge ? pendingId : undefined} aria-current={tab === 'pending' ? 'page' : undefined} onClick={() => go('pending')}>
      {t('navigation.inbox')}
      {withBadge && pendingWork && <span id={pendingId}><PendingWork mode="badge" source={pendingWork}
        groups={groups} useSessionStatus={useSessionStatus} t={t} /></span>}
    </button>
    {(['bots', 'groups', 'town'] as const).filter(key => key !== 'groups' || groups).map(key =>
      <button type="button" key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => go(key)}>
        {t(key === 'bots' ? 'navigation.myBots' : key === 'groups' ? 'groups.title' : 'navigation.town')}
      </button>)}
  </nav>;
}
