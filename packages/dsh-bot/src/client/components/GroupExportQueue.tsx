import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupDelivery, GroupView } from '../../shared/groups.js';
import { sameGroupReaders } from '../../shared/identity.js';
import { groupKey } from '../../shared/groups.js';
import { groupExportReviewStatus } from '../../shared/group-export-review.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { GroupMethods } from '../../shared/groups-contract.js';
import type { BotRecord } from '../../shared/schema.js';
import { type GroupActions, unwrapGroup } from '../groups-state.js';
import { formatList } from '../format.js';
import { GroupRelayApproval, relayApprovalFor } from './GroupRelayApproval.js';
import styles from '../styles/groups.module.css';

type Preview = Extract<Awaited<ReturnType<GroupMethods['reviewExport']>>, { ok: true }>['value'];
type Receipt = 'sent' | 'rejected' | 'changed' | 'unavailable' | 'previewFailed' | 'uncertain' | 'preferenceFailed' | 'sentReceiptFailed';
type Item = { identity: string; delivery: GroupDelivery; preview?: Preview; selected?: boolean; later?: boolean; receipt?: Receipt; relaySaved?: boolean; processing?: 'preview' | 'decision' };
type StaleResult = { closed: number } | 'conflict' | 'failed';
type ReviewList = { ids: string[]; batch: boolean };
const identity = (delivery: GroupDelivery, membershipRevision: number) => JSON.stringify([delivery.id, delivery.revision, delivery.exportFlowId, membershipRevision]);
function matchesReaders(view: GroupView, delivery: GroupDelivery, preview: Preview) {
  const via = delivery.ordinal === 0 && view.turns.find(turn => turn.id === delivery.turnId)?.guestQuestion?.via;
  const readers = via ? [via.bot] : view.group.supergroup?.readers ?? view.members.filter(m => m.enabled && m.removedAt === undefined).map(m => m.bot);
  return readers.length > 0 && sameGroupReaders(readers, preview.recipients.map(recipient => recipient.bot));
}
const failure = (error: unknown): Receipt => hasOperationCode(error, 'group-export-preference-failed') ? 'preferenceFailed'
  : hasOperationCode(error, 'group-export-sent-receipt-failed') ? 'sentReceiptFailed'
  : hasOperationCode(error, 'conflict') ? 'changed' : hasOperationCode(error, 'group-data-blocked') ? 'unavailable' : 'uncertain';
const finished = (receipt?: Receipt) => receipt === 'sent' || receipt === 'rejected' || receipt === 'preferenceFailed' || receipt === 'sentReceiptFailed';

/** History carries a locator, while the only decision controls live by input. */
export function GroupExportQueueLink({ view, actions, stale, t }: { view: GroupView; actions: GroupActions; stale?: boolean } & PropsLocale<'dsh-bot'>) {
  const [failed, setFailed] = useState(false);
  const focus = () => {
    const target = [...document.querySelectorAll<HTMLElement>('[data-group-export-queue]')].find(node => node.dataset.groupExportQueue === view.group.id);
    if (!target) return false;
    if (!stale) (target.querySelector<HTMLButtonElement>('button[data-review-round]') ?? target.querySelector<HTMLButtonElement>('button[data-export-queue-toggle][aria-expanded="false"],button[data-other-replies]'))?.click();
    target.scrollIntoView?.({ block: 'nearest' }); target.focus({ preventScroll: true });
    return true;
  };
  return <><button type="button" onClick={() => {
    if (focus()) return;
    setFailed(false);
    void actions.open(groupKey(view.group)).then(() => requestAnimationFrame(focus)).catch(() => setFailed(true));
  }}>{t(stale ? 'groups.export.openExpired' : 'groups.export.openQueue')}</button>{failed && <p role="alert">{t('groups.disconnected')}</p>}</>;
}

/** One owner-only queue in the composer seat. Selection never grants authority;
 * every dispatch still carries its own exact Host-issued preview token. */
export function GroupExportQueue({ view, bots, actions, autoPreviewLatest = false, t }: {
  view: GroupView; bots: readonly BotRecord[]; actions: GroupActions; autoPreviewLatest?: boolean;
} & PropsLocale<'dsh-bot'>) {
  const [items, setItems] = useState<Record<string, Item>>({});
  const [list, setList] = useState<ReviewList>(), [showLater, setShowLater] = useState(false), [busy, setBusy] = useState(false);
  const [batchSending, setBatchSending] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [confirmClear, setConfirmClear] = useState<string[]>();
  const [staleResult, setClosure] = useState<StaleResult>();
  const lock = useRef(false), alive = useRef(true), region = useRef<HTMLElement>(null), autoOpenedTurn = useRef<string>(), listId = useId();
  const [focus, requestFocus] = useState<{ trigger: Element | null } & (
    { kind: 'stale' | 'batch' } | { kind: 'preview' | 'receipt'; delivery: string }
  )>();
  useLayoutEffect(() => {
    // A pending frame from an old preview could steal focus while the next
    // button was disabled. Focus once on the matching commit, never on refresh.
    const root = region.current;
    if (!root || !focus) return;
    const doc = root.ownerDocument;
    if (doc.activeElement !== focus.trigger && doc.activeElement !== doc.body) return;
    let target: HTMLElement | null | undefined;
    if (focus.kind === 'preview') {
      const row = [...root.querySelectorAll<HTMLElement>('[data-group-export-review]')]
        .find(node => node.dataset.groupExportReview === focus.delivery);
      target = row?.querySelector('pre');
    } else if (focus.kind === 'receipt') {
      target = [...root.querySelectorAll<HTMLElement>('[data-export-receipt]')]
        .find(node => node.dataset.exportReceipt === focus.delivery);
    } else {
      target = root.querySelector(focus.kind === 'batch' ? '[data-export-batch-summary]' : '[data-stale-exports-result]');
    }
    target?.focus({ preventScroll: true });
  }, [focus]);
  const currentView = useRef(view); currentView.current = view;
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => {
    setItems(previous => {
      let changed = false;
      const next = Object.fromEntries(Object.entries(previous).map(([id, item]) => {
        const delivery = view.deliveries.find(row => row.id === id);
        if (!item.preview || delivery && item.identity === identity(delivery, view.group.membershipRevision)) return [id, item];
        changed = true;
        return [id, { ...item, preview: undefined, selected: false }];
      }));
      return changed ? next : previous;
    });
  }, [view.deliveries, view.group.membershipRevision]);
  const key = groupKey(view.group);
  const turnsById = new Map(view.turns.map(turn => [turn.id, turn]));
  const statuses = new Map(view.deliveries.map(delivery => [delivery.id, groupExportReviewStatus(view.group, turnsById.get(delivery.turnId), delivery)]));
  const pendingRows = view.deliveries.filter(delivery => statuses.get(delivery.id) === 'pending');
  const currentDeliveries = new Map(view.deliveries.map(delivery => [delivery.id, delivery]));
  const reconciled = (item: Item) => {
    if (item.receipt !== 'uncertain') return item;
    const before = item.delivery, row = currentDeliveries.get(before.id);
    if (!row || row.turnId !== before.turnId || row.memberId !== before.memberId ||
        row.bot.botId !== before.bot.botId || row.bot.botCreatedAt !== before.bot.botCreatedAt ||
        (row.revision ?? 0) <= (before.revision ?? 0)) return item;
    if (row.outputMessageId && row.outputSeq !== undefined || turnsById.get(row.turnId)?.guestQuestion?.via && row.ordinal === 0 && row.answeredAt !== undefined)
      return { ...item, delivery: row, receipt: 'sent' as const };
    if (!row.exportFlowId && row.reasonCode === 'export-rejected')
      return { ...item, delivery: row, receipt: 'rejected' as const };
    return item;
  };
  const receiptRows = Object.values(items).map(reconciled).filter(item => currentDeliveries.get(item.delivery.id)?.reasonCode !== 'export-closed' && statuses.get(item.delivery.id) !== 'pending'
    && (finished(item.receipt) || item.receipt === 'uncertain' || item.receipt === 'changed'));
  const clearableReceipts = receiptRows.filter(item => finished(item.receipt) || item.receipt === 'changed');
  const rows = [...pendingRows, ...receiptRows.map(item => item.delivery)];
  const staleCount = view.deliveries.filter(delivery => statuses.get(delivery.id) === 'stale').length;
  const current = (delivery: GroupDelivery) => {
    const item = items[delivery.id];
    // Confirmed and uncertain decisions are receipts, not reusable authority.
    // A later membership update must never turn them back into a send control.
    if (item && (finished(item.receipt) || item.receipt === 'uncertain')) return reconciled(item);
    const expected = identity(delivery, view.group.membershipRevision);
    if (item?.identity === expected) return item;
    if (item?.receipt === 'changed') return { ...item, identity: expected, delivery, preview: undefined, selected: false };
    return { identity: expected, delivery };
  };
  const patch = (delivery: GroupDelivery, value: Partial<Item>) => setItems(previous => {
    const expected = identity(delivery, currentView.current.group.membershipRevision), before = previous[delivery.id];
    return { ...previous, [delivery.id]: { ...(before?.identity === expected ? before : {}), identity: expected, delivery, ...value } };
  });
  const nameOf = (delivery: GroupDelivery) => bots.find(bot => bot.id === delivery.bot.botId && bot.createdAt === delivery.bot.botCreatedAt)?.name ?? delivery.bot.botId;
  const handoff = (delivery: GroupDelivery) => delivery.ordinal === 0 ? turnsById.get(delivery.turnId)?.guestQuestion?.via : undefined;
  const select = (delivery: GroupDelivery, checked: boolean) => setItems(previous => {
    const scoped = checked ? Object.fromEntries(Object.entries(previous).map(([id, item]) => [id,
      item.delivery.turnId === delivery.turnId ? item : { ...item, selected: false }])) : previous;
    const expected = identity(delivery, view.group.membershipRevision), before = scoped[delivery.id];
    return { ...scoped, [delivery.id]: { ...(before?.identity === expected ? before : {}), identity: expected, delivery, selected: checked } };
  });
  const selected = pendingRows.filter(delivery => { const item = current(delivery); return list?.ids.includes(delivery.id) && !handoff(delivery) && item.preview && item.selected && !item.receipt; });
  const pending = pendingRows.filter(delivery => !finished(current(delivery).receipt));
  const pendingCount = pending.length;
  const laterCount = pendingRows.filter(delivery => current(delivery).later && !current(delivery).receipt).length;
  const refresh = async () => { await Promise.allSettled([actions.messageView(key).refresh(), actions.catalog.refresh()]); };
  const loadPreview = async (delivery: GroupDelivery, batch: boolean, checking = false) => {
    const membership = view.group.membershipRevision;
    const original = identity(delivery, membership);
    patch(delivery, { processing: 'preview', selected: false });
    try {
      const preview = unwrapGroup(await actions.remote().reviewExport(key, delivery.id));
      if (!alive.current) return;
      const latest = currentView.current, row = latest.deliveries.find(item => item.id === delivery.id);
      const reviewed = JSON.stringify([delivery.id, preview.deliveryRevision, preview.flowId, membership]);
      // Only individual review can reconcile a pre-queue legacy delivery into a new held revision.
      const latestIdentity = row && identity(row, membership);
      const exact = original === reviewed && latestIdentity === original;
      const legacy = !batch && !delivery.exportFlowId && (latestIdentity === reviewed || latestIdentity === original);
      if (!row || latest.group.id !== key.groupId || latest.group.createdAt !== key.groupCreatedAt ||
          latest.group.membershipRevision !== membership ||
          groupExportReviewStatus(latest.group, latest.turns.find(turn => turn.id === row.turnId), row) !== 'pending' ||
          (!exact && !legacy) || !matchesReaders(latest, row, preview))
        throw { code: 'dsh-bot/conflict' };
      patch(delivery, { identity: reviewed, preview, selected: batch, receipt: undefined, later: false, processing: undefined });
    } catch (error) {
      if (alive.current) patch(delivery, { preview: undefined, selected: false, processing: undefined,
        receipt: checking ? 'uncertain' : hasOperationCode(error, 'conflict') ? 'changed' : hasOperationCode(error, 'group-data-blocked') ? 'unavailable' : 'previewFailed' });
    }
  };
  const review = async (delivery: GroupDelivery, checking = false) => {
    if (lock.current || view.group.archived || statuses.get(delivery.id) !== 'pending') return;
    const trigger = document.activeElement;
    lock.current = true; setBusy(true);
    try {
      await loadPreview(delivery, false, checking);
      await refresh();
      if (alive.current) requestFocus({ kind: 'preview', delivery: delivery.id, trigger });
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const reviewRound = async (candidates: GroupDelivery[], minCount = 2) => {
    if (lock.current || view.group.archived || candidates.length < minCount) return;
    const batch = candidates.length > 1;
    lock.current = true; setBusy(true); setAnnouncement('');
    setList({ ids: candidates.map(row => row.id), batch });
    setItems(previous => Object.fromEntries(Object.entries(previous).map(([id, item]) => [id, { ...item, selected: false }])));
    try {
      await Promise.all(candidates.map(row => loadPreview(row, batch)));
      await refresh();
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const decide = async (deliveries: GroupDelivery[], allow: Parameters<GroupMethods['decideExport']>[3]) => {
    if (lock.current || view.group.archived) return;
    const saveRelay = allow === 'relay-always' || allow === 'relay-tools';
    const decisions = deliveries.flatMap(delivery => {
      const item = current(delivery);
      return item.preview && !item.receipt ? [{ delivery, preview: item.preview, identity: item.identity }] : [];
    });
    if (!decisions.length) return;
    const trigger = document.activeElement;
    lock.current = true; setBusy(true); setBatchSending(Boolean(allow));
    let completed = 0;
    for (const decision of decisions) {
      if (!alive.current) break;
      const { delivery, preview } = decision;
      // Discard the token before dispatch. Ambiguous acceptance can never reuse it.
      patch(delivery, { preview: undefined, selected: false, processing: 'decision' });
      let receipt: Receipt;
      try {
        const latest = currentView.current;
        const row = latest.deliveries.find(candidate => candidate.id === delivery.id);
        if (!row || identity(row, latest.group.membershipRevision) !== decision.identity || !matchesReaders(latest, row, preview) ||
          (saveRelay && (deliveries.length !== 1 || list?.batch || !relayApprovalFor(latest, row, preview))) ||
          (allow === 'relay-tools' && preview.sourceKind !== 'local-tool') ||
          groupExportReviewStatus(latest.group, latest.turns.find(turn => turn.id === row.turnId), row) !== 'pending') throw { code: 'dsh-bot/conflict' };
        unwrapGroup(await actions.remote().decideExport(key, delivery.id, preview.token, allow));
        receipt = allow ? 'sent' : 'rejected';
      } catch (error) { receipt = failure(error); }
      if (alive.current) patch(delivery, { receipt, processing: undefined, relaySaved: receipt === 'sent' && saveRelay });
      completed++;
      await refresh();
    }
    lock.current = false;
    if (alive.current) {
      setBusy(false); setBatchSending(false); setAnnouncement(t('groups.export.batchFinished', { count: completed }));
      requestFocus(decisions.length === 1 && decisions[0]
        ? { kind: 'receipt', delivery: decisions[0].delivery.id, trigger } : { kind: 'batch', trigger });
    }
  };
  const discard = async (delivery: GroupDelivery) => {
    if (lock.current || view.group.archived || statuses.get(delivery.id) !== 'pending' || !delivery.exportFlowId || delivery.revision === undefined) return;
    const trigger = document.activeElement;
    lock.current = true; setBusy(true); patch(delivery, { preview: undefined, selected: false, processing: 'decision' });
    try { unwrapGroup(await actions.remote().discardExport(key, delivery.id, delivery.revision)); patch(delivery, { receipt: 'rejected', processing: undefined }); }
    catch (error) { patch(delivery, { receipt: failure(error), processing: undefined }); }
    finally {
      await refresh(); lock.current = false;
      if (alive.current) { setBusy(false); requestFocus({ kind: 'receipt', delivery: delivery.id, trigger }); }
    }
  };
  // A confirmation covers exactly the visible group's original delivery revisions,
  // including deferred rounds. Never reuse a send token, or retry an uncertain send.
  const clearable = pending.filter(row => row.exportFlowId && row.revision && current(row).receipt !== 'uncertain');
  useEffect(() => {
    if (!pendingCount || view.group.archived) setConfirmClear(undefined);
  }, [pendingCount, view.group.archived]);
  const clearPending = async () => {
    if (lock.current || !confirmClear || view.group.archived) return;
    lock.current = true;
    setBusy(true);
    setAnnouncement('');
    const removed = new Set<string>();
    const targets = new Set(confirmClear);
    try {
      for (const candidate of clearable) {
        if (!alive.current) break;
        const original = identity(candidate, view.group.membershipRevision);
        if (!targets.has(original)) continue;
        const latest = currentView.current;
        const row = latest.deliveries.find(d => d.id === candidate.id);
        if (latest.group.archived || latest.group.id !== key.groupId || latest.group.createdAt !== key.groupCreatedAt ||
            !row?.revision || identity(row, latest.group.membershipRevision) !== original ||
            groupExportReviewStatus(latest.group, latest.turns.find(t => t.id === row.turnId), row) !== 'pending') continue;
        try {
          unwrapGroup(await actions.remote().discardExport(key, row.id, row.revision));
          removed.add(row.id);
        } catch {
          // Refresh the host receipt, without replaying any decision.
        }
      }
      await refresh();
    } finally {
      lock.current = false;
      if (alive.current) {
        setBusy(false);
        setConfirmClear(undefined);
        setItems(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !removed.has(id))));
        setList(undefined);
        if (removed.size !== targets.size) setAnnouncement(t('groups.export.clearIncomplete', { count: targets.size - removed.size }));
      }
    }
  };
  const closeStale = async () => {
    if (lock.current || view.group.archived || !staleCount) return;
    const trigger = document.activeElement;
    lock.current = true; setBusy(true); setClosure(undefined);
    let result: StaleResult;
    try { result = unwrapGroup(await actions.remote().closeStaleExports(key, view.group.membershipRevision)); }
    catch (error) { result = hasOperationCode(error, 'conflict') ? 'conflict' : 'failed'; }
    await refresh();
    lock.current = false;
    if (!alive.current) return;
    setBusy(false); setClosure(result); requestFocus({ kind: 'stale', trigger });
  };
  const orderedRows = [...rows].sort((a, b) => (turnsById.get(b.turnId)?.createdAt ?? 0) - (turnsById.get(a.turnId)?.createdAt ?? 0) || a.ordinal - b.ordinal);
  const openAll = () => setList({ ids: orderedRows.map(row => row.id), batch: false });
  const candidatesFor = (turnId: string) => pendingRows.filter(row => row.turnId === turnId && !handoff(row) &&
    row.exportFlowId && row.revision !== undefined && !current(row).receipt && !current(row).later);
  const latestBatch = candidatesFor(orderedRows[0]?.turnId ?? '');
  // Preserve row order and scroll position while new replies arrive. Only an explicit review opens them.
  const byId = new Map(rows.map(row => [row.id, row]));
  const listed = list?.ids.flatMap(id => byId.get(id) ?? []) ?? [];
  const latestTurnId = orderedRows[0]?.turnId;
  const latestCandidateKey = latestBatch.map(row => `${row.id}:${row.revision ?? ''}`).join(',');
  const hasOpenPending = Boolean(list?.ids.some((id) => {
    const row = byId.get(id);
    return Boolean(row && statuses.get(id) === 'pending' && !finished(current(row).receipt));
  }));
  // biome-ignore lint/correctness/useExhaustiveDependencies: Only turn/candidate identity gates auto-open so unrelated parent re-renders never cancel the timer.
  useEffect(() => {
    if (!autoPreviewLatest || confirmClear || view.group.archived || hasOpenPending || !latestTurnId) return;
    if (autoOpenedTurn.current === latestTurnId) return;
    const candidates = candidatesFor(latestTurnId);
    if (!candidates.length || lock.current) return;
    const timer = setTimeout(() => {
      if (!alive.current || lock.current) return;
      autoOpenedTurn.current = latestTurnId;
      void reviewRound(candidates, 1);
    }, 0);
    return () => clearTimeout(timer);
  }, [autoPreviewLatest, view.group.archived, hasOpenPending, latestTurnId, latestCandidateKey, confirmClear]);
  if (!rows.length && !staleCount && !staleResult) return null;
  const turns = [...new Set(listed.map(row => row.turnId))];
  const outsideCount = list ? pendingRows.filter(row => !list.ids.includes(row.id) && !finished(current(row).receipt)).length : 0;
  const batchButton = (candidates: GroupDelivery[]) => candidates.length > 1 &&
    <button type="button" className={styles.exportQueuePill} data-review-round={candidates[0]?.turnId} disabled={busy || view.group.archived}
      onClick={() => { void reviewRound(candidates); }}>{t('groups.export.reviewRound', { count: candidates.length })}</button>;
  const batchPreview = selected[0] && current(selected[0]).preview;
  const batchHasGuest = selected.some(row => Boolean(turnsById.get(row.turnId)?.guestQuestion));
  const queueLabel = !pendingCount ? t('groups.export.receiptCount', { count: rows.length })
    : t(pending.every(handoff) ? 'groups.relay.handoffCount' : 'groups.export.queueCount', { count: pendingCount });
  const showMemberHint = !list?.batch && listed.some(row => statuses.get(row.id) === 'pending' && !current(row).receipt)
    && listed.every(row => !turnsById.get(row.turnId)?.guestQuestion);
  return <section ref={region} tabIndex={-1} className={styles.exportQueue} aria-label={t('groups.export.queue')} data-group-export-queue={view.group.id}>
    {rows.length > 0 && <>
      <div className={styles.exportQueueHeader} data-export-queue-header="">
        <button type="button" className={styles.exportQueueToggle} data-export-queue-toggle="" aria-expanded={Boolean(list && !confirmClear)} aria-controls={listId} disabled={busy}
          onClick={() => {
            setConfirmClear(undefined);
            if (confirmClear) return;
            if (list) { autoOpenedTurn.current = latestTurnId; setList(undefined); }
            else if (autoPreviewLatest && latestBatch.length > 0 && latestBatch.length === pendingCount) void reviewRound(latestBatch, 1);
            else openAll();
          }}>{queueLabel}</button>
        {!list && !confirmClear && batchButton(latestBatch)}
        {list && !confirmClear && outsideCount > 0 && <button type="button" className={styles.exportQueuePill} data-other-replies="" disabled={busy} onClick={openAll}>{t('groups.export.showOtherPending', { count: outsideCount })}</button>}
        {!confirmClear && clearable.length > 0 && !view.group.archived && <button type="button" className={styles.exportSecondaryBtn}
          data-clear-pending="" disabled={busy} onClick={() => {
            autoOpenedTurn.current = latestTurnId;
            setConfirmClear(clearable.map(row => identity(row, view.group.membershipRevision)));
          }}>{t('groups.export.clearPending', { count: clearable.length })}</button>}
      </div>
      {confirmClear && <fieldset className={styles.exportPolicyConfirm} disabled={busy || view.group.archived}>
        <p>{t('groups.export.clearPrompt', { count: confirmClear.length })}</p>
        <button type="button" className={styles.exportSecondaryBtn} onClick={() => setConfirmClear(undefined)}>{t('groups.export.policyCancel')}</button>
        <button type="button" className={styles.exportSecondaryBtn} data-confirm-clear-pending="" onClick={() => { void clearPending(); }}>{t('groups.export.confirmClear')}</button>
      </fieldset>}
      <span tabIndex={-1} role="status" aria-live="polite" data-export-batch-summary="" className={announcement ? styles.exportQueueSummary : styles.srOnly}>{announcement}</span>
    </>}
    {staleCount > 0 && <div className={styles.exportQueueExpired} data-group-expired-exports="" data-expired-count={staleCount}>
      <div className={styles.exportQueueExpiredCopy}><strong>{t('groups.export.expiredCount', { count: staleCount })}</strong><p>{t('groups.export.expiredReason')}</p></div>
      <button type="button" className={styles.exportSecondaryBtn} data-close-stale-exports="" disabled={busy || view.group.archived} onClick={() => { void closeStale(); }}>{t('groups.export.closeExpired')}</button>
    </div>}
    {staleResult && <div className={styles.exportQueueHeader}><p tabIndex={-1} role={typeof staleResult === 'string' ? 'alert' : 'status'} data-stale-exports-result=""
      data-closed-count={typeof staleResult === 'string' ? undefined : staleResult.closed}>
      {typeof staleResult === 'string' ? t(`groups.export.closeExpiredResult.${staleResult}`) : t('groups.export.closeExpiredResult.closed', { count: staleResult.closed })}
    </p><button type="button" className={styles.exportSecondaryBtn} onClick={() => setClosure(undefined)}>{t('groups.close')}</button></div>}
    {!confirmClear && list && listed.length > 0 && <div id={listId} className={styles.exportQueueList}>
      {showMemberHint && <p className={styles.exportQueueMeta}>{t('groups.export.batchHint')}</p>}
      {turns.map(turnId => {
        const turn = turnsById.get(turnId);
        const question = view.messages.find(message => message.id === turn?.inputMessageId)?.text;
        const turnRows = listed.filter(row => row.turnId === turnId);
        const commonPreviews = list.batch ? turnRows.flatMap(row => {
          const itemPreview = current(row).preview;
          return itemPreview ? [itemPreview] : [];
        }) : [];
        const common = commonPreviews[0];
        const reportNotice = (previews: Preview[]) => {
          // A relay can inherit restrictions from an answer without calling tools itself.
          const guest = turn?.guestQuestion;
          if (guest?.via) return t('groups.relay.reportNotice', { guest: guest.name });
          if (previews.some(p => p.sourceKind === 'private-memory')) return t('groups.export.noticeMemory');
          return t(previews.some(p => p.sourceKind === 'local-tool') ? 'groups.export.noticeLocalTool' : 'groups.export.notice');
        };
        return <section key={turnId} className={styles.exportQueueTurn} aria-label={t('groups.export.round', { round: view.turns.findIndex(row => row.id === turnId) + 1 })}>
          <div className={styles.exportQueueHeader}><h4>{t('groups.export.round', { round: view.turns.findIndex(row => row.id === turnId) + 1 })}</h4>
            {!list.batch && batchButton(candidatesFor(turnId).filter(row => list.ids.includes(row.id)))}</div>
          {question && <p className={styles.exportQueueQuestion}>{question}</p>}
          {common && <><p className={styles.exportQueueMeta}>{t('groups.export.scope', { group: common.groupName, members: formatList(common.recipients.map(reader => reader.name), t('activity.locale')) })}</p>
            <p className={styles.exportQueueMeta}>{reportNotice(commonPreviews)}</p></>}
          {turnRows.map(delivery => {
            const item = current(delivery), preview = item.preview, receipt = item.receipt;
            const recipient = handoff(delivery);
            const relay = !list.batch && !receipt && preview && matchesReaders(view, delivery, preview)
              ? relayApprovalFor(view, delivery, preview) : undefined;
            const reviewLabel = recipient ? t('groups.relay.reviewHandoff', { sender: recipient.name }) : t('groups.export.review');
            const showUnpreviewedReview = !receipt && !preview && !item.processing;
            const canActPending = !item.processing && statuses.get(delivery.id) === 'pending' && (!list.batch || !preview) &&
              (!receipt || receipt === 'changed' || receipt === 'unavailable' || receipt === 'previewFailed');
            if (item.later && !showLater && !receipt) return null;
            return <section key={delivery.id} className={styles.exportQueueItem} data-group-export-review={delivery.id}>
              <div className={styles.exportQueueHeader}>
                <strong>{nameOf(delivery)}</strong>
                {!receipt && !recipient && Boolean(preview) && <label><input type="checkbox" checked={Boolean(item.selected)} disabled={busy || view.group.archived}
                  onChange={event => select(delivery, event.currentTarget.checked)} />{t('groups.export.select')}</label>}
              </div>
              {receipt && <p tabIndex={-1} role="status" data-export-receipt={delivery.id}>
                {receipt === 'preferenceFailed' && turn?.guestQuestion?.via
                  ? t(recipient ? 'groups.relay.handoffSaveFailed' : 'groups.relay.reportSaveFailed')
                  : recipient && receipt === 'sent' ? t('groups.relay.handoffApproved', { sender: recipient.name }) : t(`groups.export.receipt.${receipt}`)}
                {item.relaySaved && <> {t('groups.relay.alwaysSaved')}</>}
              </p>}
              {receipt === 'uncertain' && <div className={styles.exportQueueActions}><button type="button" className={styles.exportSecondaryBtn} disabled={busy} onClick={() => {
                // A read-only fresh preview may restore the controls for a still-held reply.
                // Lost or already-dispatched operations never retry their old decision.
                if (statuses.get(delivery.id) === 'pending' && delivery.exportFlowId &&
                    item.identity === identity(delivery, view.group.membershipRevision)) void review(delivery, true);
                else void refresh();
              }}>{t('groups.export.checkReceipt')}</button></div>}
              {!receipt && item.processing && <p role="status">{t(item.processing === 'preview' ? 'groups.export.itemPreviewing' : 'groups.export.itemProcessing')}</p>}
              {!receipt && preview && <>
                {!list.batch && <><p className={styles.exportQueueMeta}>{recipient ? t('groups.relay.handoffScope', { sender: preview.recipients[0]?.name }) :
                  t('groups.export.scope', { group: preview.groupName, members: formatList(preview.recipients.map(row => row.name), t('activity.locale')) })}</p>
                <p className={styles.exportQueueMeta}>{recipient ? t('groups.relay.handoffNotice', { sender: recipient.name }) : reportNotice([preview])}</p></>}
                {/* biome-ignore lint/a11y/noNoninteractiveTabindex: Complete private reply is keyboard-readable plain text, never Markdown. */}
                <pre tabIndex={0} className={styles.exportBody}>{preview.content}</pre>
                {!list.batch && <div className={styles.exportQueueActions}>
                  <button type="button" className={styles.exportPrimaryBtn} data-send-one="" disabled={busy || view.group.archived} onClick={() => { void decide([delivery], true); }}>{recipient ? t('groups.relay.approveHandoff', { sender: recipient.name }) : t('groups.export.sendToGroup', { group: preview.groupName, readers: preview.recipients.length })}</button>
                  {!recipient && !turn?.guestQuestion && <button type="button" className={styles.exportAccentBtn} data-send-always="" disabled={busy || view.group.archived} onClick={() => { void decide([delivery], 'always'); }}>{t('groups.export.always')}</button>}
                  {canActPending && <>
                    <button type="button" className={styles.exportSecondaryBtn} disabled={busy || view.group.archived} onClick={() => { void decide([delivery], false); }}>{t('groups.export.reject')}</button>
                    <button type="button" className={styles.exportSecondaryBtn} disabled={busy || view.group.archived} onClick={() => patch(delivery, { preview: undefined, selected: false, later: true, receipt: undefined })}>{t('groups.export.close')}</button>
                  </>}
                  {relay && <GroupRelayApproval key={preview.token} relay={relay} group={preview.groupName} disabled={busy || view.group.archived}
                    sourceKind={preview.sourceKind} onConfirm={choice => { void decide([delivery], choice); }} t={t} />}
                </div>}
                {!list.batch && !recipient && !turn?.guestQuestion && <p className={styles.exportQueueHint}>{t('groups.export.policySettingsHint')}</p>}
              </>}
              {!(!receipt && preview) && (showUnpreviewedReview || canActPending) && <div className={styles.exportQueueActions}>
                {showUnpreviewedReview && <button type="button" className={styles.exportAccentBtn} data-review-item="" disabled={busy || view.group.archived} onClick={() => { void review(delivery); }}>{reviewLabel}</button>}
                {canActPending && <>
                  <button type="button" className={styles.exportSecondaryBtn} disabled={busy || view.group.archived || !preview && (!delivery.exportFlowId || delivery.revision === undefined)} onClick={() => { if (preview) void decide([delivery], false); else void discard(delivery); }}>{t('groups.export.reject')}</button>
                  <button type="button" className={styles.exportSecondaryBtn} disabled={busy || view.group.archived} onClick={() => patch(delivery, { preview: undefined, selected: false, later: true, receipt: undefined })}>{t('groups.export.close')}</button>
                  {receipt && <button type="button" className={styles.exportSecondaryBtn} disabled={busy || view.group.archived} onClick={() => { void review(delivery); }}>{reviewLabel}</button>}
                </>}
              </div>}
            </section>;
          })}
        </section>;
      })}
      {laterCount > 0 && <button type="button" className={`${styles.exportSecondaryBtn} ${styles.exportQueueLaterBtn}`} onClick={() => setShowLater(value => !value)}>{t(showLater ? 'groups.export.hideLater' : 'groups.export.showLater', { count: laterCount })}</button>}
    </div>}
    {!confirmClear && list && rows.length > 0 && (Boolean(batchPreview) || clearableReceipts.length > 0) && <div className={styles.exportQueueActions}>
      {batchPreview && <>
        <button type="button" className={styles.exportPrimaryBtn} data-send-selection={selected.length} disabled={busy || view.group.archived} onClick={() => { void decide(selected, true); }}>
          {t(batchSending ? 'groups.export.batchSending' : 'groups.export.sendSelection', { count: selected.length, group: batchPreview.groupName, readers: batchPreview.recipients.length })}</button>
        {!batchHasGuest && <button type="button" className={styles.exportAccentBtn} data-send-selection-always={selected.length} disabled={busy || view.group.archived} onClick={() => { void decide(selected, 'always'); }}>
          {t('groups.export.sendSelectionAlways', { count: selected.length })}</button>}
        <button type="button" className={styles.exportSecondaryBtn} data-reject-selection={selected.length} disabled={busy || view.group.archived} onClick={() => { void decide(selected, false); }}>
          {t('groups.export.rejectSelection', { count: selected.length })}</button>
      </>}
      {clearableReceipts.length > 0 && <button type="button" className={styles.exportSecondaryBtn} disabled={busy} onClick={() => {
        const ids = new Set(clearableReceipts.map(item => item.delivery.id));
        if (!listed.some(row => !ids.has(row.id))) setList(undefined);
        setItems(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => !ids.has(id))));
        setAnnouncement('');
      }}>{t('groups.export.clearReceipts')}</button>}
    </div>}
  </section>;
}
