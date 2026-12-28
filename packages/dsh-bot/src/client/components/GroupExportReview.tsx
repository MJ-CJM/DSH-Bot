import { hasOperationCode } from '../../shared/operation-errors.js';
import { useRef, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupDelivery, GroupKey, GroupRecord, GroupTurn, GroupViewDelivery } from '../../shared/groups.js';
import { groupExportReviewStatus } from '../../shared/group-export-review.js';
import { type GroupActions, unwrapGroup } from '../groups-state.js';
import { formatList } from '../format.js';
import styles from '../styles/groups.module.css';

type Preview = {
  token: string;
  deliveryRevision: number;
  flowId: string;
  groupName: string;
  recipients: { name: string }[];
  content: string;
  sourceKind?: 'private-memory' | 'local-tool';
};
export const exportStatusKey = (group: GroupRecord, turn: GroupTurn, delivery: GroupViewDelivery) => {
  if (delivery.staleExportClosedAt !== undefined) return 'groups.export.expiredClosed' as const;
  const status = groupExportReviewStatus(group, turn, delivery);
  if (status === 'stale') return 'groups.export.expiredStatus' as const;
  if (status === 'pending' && delivery.reasonCode === 'export-approval-required') return 'groups.export.pending' as const;
  switch (delivery.reasonCode) {
    case 'export-closed': return 'groups.export.closed' as const;
    case 'export-rejected': return 'groups.export.rejected' as const;
    case 'export-blocked': return 'groups.export.blocked' as const;
    case 'export-delivery-unknown': return 'groups.export.unknown' as const;
    default: return undefined;
  }
};
/** Keep a pending approval visible when a turn has results in more than one state. */
export const turnExportStatus = (group: GroupRecord, turn: GroupTurn, deliveries: readonly GroupViewDelivery[]) => {
  const keys = deliveries.map(delivery => exportStatusKey(group, turn, delivery));
  if (keys.includes('groups.export.pending')) return 'groups.export.pending' as const;
  if (keys.includes('groups.export.expiredStatus')) return 'groups.export.expiredStatus' as const;
  if (keys.includes('groups.export.expiredClosed')) return 'groups.export.expiredClosed' as const;
  // A single declined reply is a review decision. Keep mixed outcomes distinct.
  if (keys[0] && keys.every(key => key === keys[0])) return keys[0];
};
/** History and statistics can contain many turns. Join deliveries once per list. */
export function turnReviewsById(group: GroupRecord, turns: readonly GroupTurn[], deliveries: readonly GroupViewDelivery[]) {
  const byTurn = new Map<string, GroupViewDelivery[]>();
  for (const delivery of deliveries) {
    const bucket = byTurn.get(delivery.turnId) ?? [];
    bucket.push(delivery);
    byTurn.set(delivery.turnId, bucket);
  }
  return new Map(turns.map(turn => [turn.id, turnExportStatus(group, turn, byTurn.get(turn.id) ?? [])]));
}
export function GroupTurnAttention({ group, turn, deliveries, t }: {
  group: GroupRecord; turn: GroupTurn; deliveries: readonly GroupViewDelivery[];
} & PropsLocale<'dsh-bot'>) {
  const pending = deliveries.filter(row => groupExportReviewStatus(group, turn, row) === 'pending').length;
  const failed = deliveries.filter(row => row.state === 'failed' && !exportStatusKey(group, turn, row)).length;
  return <>{pending > 0 && <> · {t('groups.replies.pendingCount', { count: pending })}</>}
    {failed > 0 && <> · {t('groups.replies.failedCount', { count: failed })}</>}</>;
}
export function GroupExportReview({ group, delivery, actions, disabled, canAlwaysAllow = true, t }: {
  group: GroupKey; delivery: GroupDelivery; actions: GroupActions; disabled?: boolean; canAlwaysAllow?: boolean;
} & PropsLocale<'dsh-bot'>) {
  const [preview, setPreview] = useState<Preview>(), [busy, setBusy] = useState(false), [failed, setFailed] = useState<'changed' | 'unavailable' | 'uncertain' | 'preferenceFailed' | 'sentReceiptFailed'>();
  const lock = useRef(false);
  const identity = `${delivery.id}/${delivery.revision}/${delivery.exportFlowId}`;
  const [reviewed, setReviewed] = useState('');
  const current = reviewed === identity ? preview : undefined;
  const perform = async (work: () => Promise<void>) => {
    if (lock.current || disabled) return;
    lock.current = true; setBusy(true); setFailed(undefined);
    try { await work(); } catch (error) { setPreview(undefined); setFailed(hasOperationCode(error, 'group-export-preference-failed') ? 'preferenceFailed' : hasOperationCode(error, 'group-export-sent-receipt-failed') ? 'sentReceiptFailed' : hasOperationCode(error, 'conflict') ? 'changed' : hasOperationCode(error, 'group-data-blocked') ? 'unavailable' : 'uncertain'); }
    finally { lock.current = false; setBusy(false); }
  };
  const noticeKey = current?.sourceKind === 'private-memory'
    ? 'groups.export.noticeMemory'
    : current?.sourceKind === 'local-tool'
      ? 'groups.export.noticeLocalTool'
      : 'groups.export.notice';
  const decisions = ([true, ...(canAlwaysAllow ? ['always' as const] : []), false] as const);
  return <section className={styles.exportReview} data-group-export-review={delivery.id}>
    {!current && <button type="button" disabled={disabled || busy} onClick={() => { void perform(async () => {
      const result = unwrapGroup(await actions.remote().reviewExport(group, delivery.id));
      await actions.messageView(group).refresh();
      setPreview(result); setReviewed(`${delivery.id}/${result.deliveryRevision}/${result.flowId}`);
    }); }}>{t('groups.export.review')}</button>}
    {current && <>
      <p>{t('groups.export.scope', { group: current.groupName, members: formatList(current.recipients.map(row => row.name), t('activity.locale')) })}</p>
      <p>{t(noticeKey)}</p><p>{t('groups.export.policySettingsHint')}</p>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: The complete scrollable export must be keyboard-readable before approval. */}
      <pre className={styles.exportBody} tabIndex={0}>{current.content}</pre>
      {decisions.map(allow => <button type="button" key={String(allow)} disabled={disabled || busy} onClick={() => {
        void perform(async () => {
          // Clear before dispatch: an uncertain response must be reconciled, never resubmitted.
          setPreview(undefined);
          unwrapGroup(await actions.remote().decideExport(group, delivery.id, current.token, allow));
          await Promise.all([actions.messageView(group).refresh(), actions.catalog.refresh()]);
        });
      }}>{t(allow === 'always' ? 'groups.export.always' : allow ? 'groups.export.allow' : 'groups.export.reject')}</button>)}
      <button type="button" disabled={busy} onClick={() => setPreview(undefined)}>{t('groups.export.close')}</button>
    </>}
    {failed && <p role="alert">{t(failed === 'preferenceFailed' || failed === 'sentReceiptFailed' ? `groups.export.receipt.${failed}` : `groups.export.${failed}`)}</p>}
  </section>;
}
