import { useEffect, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { hasOperationCode } from '../../shared/operation-errors.js';
import { canRecoverGroupRead } from '../group-read-recovery.js';
import { DEFAULT_POLL_INTERVAL_MS, MIN_POLL_INTERVAL_MS } from '../polling-scheduler.js';
import { requiresRestart } from '../restart-required.js';
import type { CatalogError, PollingSnapshot } from '../state.js';
import styles from '../styles/groups.module.css';

interface ReadSource {
  getSnapshot(): PollingSnapshot;
  refresh(): Promise<void>;
  isRefreshing?(): boolean;
}

// Mounted only while the exact native root or its first message page is missing.
// Borrow the interval before the regular poll. Never start a second scheduler,
// supersede an in-flight read, reset withdrawal evidence or touch a send receipt.
export function GroupReadNotice({ catalog, error, knownRoot, t }: {
  catalog: ReadSource; error?: CatalogError; knownRoot?: boolean;
} & PropsLocale<'dsh-bot'>) {
  const [refreshing, setRefreshing] = useState(false);
  const [finished, setFinished] = useState(false);
  // A visible group and a missing page can briefly coexist while the root
  // session is being restored. A missing directory alone proves no membership.
  const recovering = !finished && (canRecoverGroupRead(error) || (knownRoot === true && hasOperationCode(error, 'not-found')));
  useEffect(() => {
    if (!recovering) return;
    let live = true;
    const mayRead = () => {
      const { error: failure, loaded } = catalog.getSnapshot();
      // The page can already be valid before React commits its next tree.
      if (knownRoot && loaded && !failure) return false;
      return canRecoverGroupRead(failure) || (knownRoot && hasOperationCode(failure, 'not-found'));
    };
    const interval = Math.min(catalog.getSnapshot().pollIntervalMs, DEFAULT_POLL_INTERVAL_MS);
    let delay = knownRoot ? 0 : MIN_POLL_INTERVAL_MS;
    let elapsed = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (!live) return;
      elapsed += delay;
      if (elapsed >= interval || !mayRead()) {
        setFinished(true);
        return;
      }
      timer = setTimeout(async () => {
        if (!live) return;
        if (!catalog.isRefreshing?.() && mayRead()) {
          try { await catalog.refresh(); } catch { /* The catalog publishes the read diagnostic. */ }
          if (!live) return;
        }
        delay = delay ? delay * 2 : MIN_POLL_INTERVAL_MS;
        schedule();
      }, delay);
    };
    schedule();
    return () => { live = false; clearTimeout(timer); };
  }, [catalog, recovering, knownRoot]);
  const restart = requiresRestart(error);
  return <>
    <p role="status" className={styles.fallbackMessage}>{t(restart ? 'errors.restartRequired' :
      recovering || refreshing ? 'groups.loading' : 'groups.restoreHint')}</p>
    {!restart && <div>
      <Button type="button" variant="outline" size="sm" disabled={refreshing} onClick={() => {
        if (catalog.isRefreshing?.()) return;
        setFinished(true);
        setRefreshing(true);
        void catalog.refresh().then(() => setRefreshing(false), () => setRefreshing(false));
      }}>{t('groups.reloadGroup')}</Button>
    </div>}
  </>;
}
