import { useEffect, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { RelayDetails as Detail, RelayDetailsRequest } from '../../shared/group-relay-details.js';
import type { GroupTurn, GroupView } from '../../shared/groups.js';
import { unwrapGroup, type GroupActions } from '../groups-state.js';
import { useStyleSheet } from '../use-style-sheet.js';
import styles from '../styles/relay-details.module.css';
import css from '../styles/relay-details.module.css?inline';

/** Both group views fetch on expansion and invalidate the same permission-sensitive projection. */
export function GroupRelayDetails({ actions, view, turn, deliveries, t }: {
  actions: GroupActions; view: GroupView; turn: GroupTurn; deliveries: GroupView['deliveries'];
} & PropsLocale<'dsh-bot'>) {
  if (!turn.guestQuestion?.via) return null;
  const group = { groupId: view.group.id, groupCreatedAt: view.group.createdAt };
  return <RelayDetails actions={actions} request={{ kind: 'group', group, turnId: turn.id }}
    answerReceipt={deliveries.some(d => d.ordinal === 1 && d.acceptedAt !== undefined && !d.relayMarker)}
    revision={JSON.stringify([view.group.membershipRevision, turn.revision, ...deliveries.map(d => d.revision)])} t={t} />;
}

/** Mounted only for an open disclosure. A new view or changed membership drops the previous result immediately. */
export function RelayDetails({ actions, request, revision = '', answerReceipt = false, t }: {
  actions: GroupActions; request: RelayDetailsRequest; revision?: string; answerReceipt?: boolean;
} & PropsLocale<'dsh-bot'>) {
  const [attempt, setAttempt] = useState(0);
  const serialized = JSON.stringify(request), scope = JSON.stringify([serialized, revision, attempt]);
  const [loaded, setLoaded] = useState<{ scope: string; detail?: Detail }>();
  useEffect(() => {
    let current = 0, disposed = false, timer: number | undefined;
    const input = JSON.parse(serialized) as RelayDetailsRequest;
    const read = async () => {
      window.clearTimeout(timer);
      const version = ++current;
      if (document.hidden || disposed) { if (!disposed) setLoaded(undefined); return; }
      try {
        const result = unwrapGroup(await actions.remote().getRelayDetails(input));
        if (!disposed && current === version) setLoaded({ scope, detail: result });
      } catch { if (!disposed && current === version) setLoaded({ scope }); }
      finally {
        if (!disposed && current === version) timer = window.setTimeout(read, actions.catalog.getSnapshot().pollIntervalMs);
      }
    };
    const refresh = () => { setLoaded(undefined); void read(); };
    void read();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { disposed = true; current++; window.clearTimeout(timer);
      window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [actions, serialized, scope]);
  const detail = loaded?.scope === scope ? loaded.detail : undefined;
  useStyleSheet('relay-details', css);
  const retry = <button type="button" className={styles.retry} onClick={() => setAttempt(n => n + 1)}>{t('actions.retry')}</button>;
  if (!detail) return <div className={styles.status} data-group-relay-details="">
    <span role="status">{t(loaded?.scope === scope ? 'groups.relay.unavailable' : 'groups.loading')}</span>
    {loaded?.scope === scope && retry}
  </div>;
  return <div data-group-relay-details=""><dl className={styles.relayDetails}>
    {(['question', 'answer', 'report'] as const).map(key => {
      const part = detail[key];
      if (!part) return null;
      return <div key={key} data-relay-part={key} data-relay-state={part.state}>
        <dt>{t(`groups.relay.detail.${key}`, { sender: detail.sender, guest: detail.guest })}</dt>
        <dd>{part.state === 'readable' ? part.text
          : key === 'answer' && part.state === 'restricted' && answerReceipt
            ? t('groups.relay.privateAnswer', { sender: detail.sender, guest: detail.guest })
            : t(`groups.relay.${part.state}`)}</dd>
      </div>;
    })}
  </dl>
    {[detail.question, detail.answer, detail.report].some(part => part?.state === 'unavailable') && retry}
  </div>;
}
