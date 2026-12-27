import { supportsHistory, unavailableMethod } from './group-history.js';
import type { GroupMethods } from '../shared/groups-contract.js';
import { operationReceiptSchema, type GroupOperationReceipt } from '../shared/group-history.js';
import { groupViewSchema, type GroupKey, type GroupSend } from '../shared/groups.js';

/** An old Host may lack the endpoint. A failed read on a supporting Host
 * must never degrade to "absent", even when the local history looks empty. */
export async function checkGroupOperation(
  remote: GroupMethods, key: GroupKey, input: GroupSend, signal: AbortSignal, confirmLegacy = false,
): Promise<GroupOperationReceipt | undefined> {
  const ref = { group: key, operationId: input.operationId };
  const unknown = { ...ref, status: 'unknown' as const };
  if (signal.aborted) return unknown;
  let cancel: (() => void) | undefined;
  const aborted = new Promise<undefined>(resolve => {
    cancel = () => resolve(undefined);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    if (typeof remote.operationReceipt === 'function') {
      const result = await Promise.race([remote.operationReceipt(key, input), aborted]);
      if (!result || signal.aborted) return unknown;
      if (result.ok) {
        const row = operationReceiptSchema.parse(result.value);
        if (row.group.groupId !== key.groupId || row.group.groupCreatedAt !== key.groupCreatedAt ||
            row.operationId !== input.operationId) return unknown;
        if (row.status === 'accepted' && (row.deliveryId !== input.followup?.deliveryId ||
            (input.followup && input.followup.turnId !== row.turnId))) return unknown;
        return row;
      }
      if (!unavailableMethod(result.error, 'operationReceipt')) return unknown;
    }
    if (supportsHistory(remote)) return unknown;
    // Legacy Hosts expose the full turn ledger in view(). Use it solely to
    // confirm absence after a rejection, never to assert a matching digest.
    if (!confirmLegacy) return;
    const result = await Promise.race([remote.view(key, {}), aborted]);
    if (!result?.ok || signal.aborted) return unknown;
    const view = groupViewSchema.parse(result.value);
    const { group } = view;
    if (group.id !== key.groupId || group.createdAt !== key.groupCreatedAt || group.supergroup ||
      group.state !== 'ready' || view.reason || view.turns.some(turn => turn.operationId === input.operationId ||
        turn.followups?.some(row => row.operationId === input.operationId))) return unknown;
    const target = input.followup;
    const turn = target && view.turns.find(row => row.id === target.turnId);
    const delivery = target && view.deliveries.find(row => row.id === target.deliveryId && row.turnId === target.turnId);
    return { ...ref, status: 'absent', membershipRevision: group.membershipRevision, replyMode: group.replyMode,
      ...(target && { targetEnded: !turn || !delivery || delivery.state !== 'running' || !!delivery.skipped ||
        !['accepted', 'running', 'paused'].includes(turn.state) }) };
  } catch {
    return unknown;
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}
