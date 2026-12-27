import type { GroupOperationReceipt } from '../../shared/group-history.js';
import { groupKeySchema, groupSendSchema, type GroupKey, type GroupTurn } from '../../shared/groups.js';
import { digest, parse } from '../common/operations.js';
import type { GroupState } from './state.js';

// Preserve the original pre-upload digest format for existing groups and retries.
export function sendDigest(input: ReturnType<typeof groupSendSchema.parse>, context: object = {}) {
  return digest({ ...input, ...(input.fileReceiptIds.length ? {} : { fileReceiptIds: undefined }), ...context });
}

/** Never infer absence from a page, a missing index entry or a partially recovered group. */
export function operationReceipt(state: GroupState, key: GroupKey, raw: unknown, owner: boolean): Promise<GroupOperationReceipt> {
  const group = parse(groupKeySchema, key);
  const input = parse(groupSendSchema, raw);
  const ref = { group, operationId: input.operationId };
  const unknown = { ...ref, status: 'unknown' as const };
  return state.queue.run(async (): Promise<GroupOperationReceipt> => {
    const g = state.record(group);
    if (g.supergroup || g.state !== 'ready' || state.reasons.has(g.id) || state.repairing.has(g.rootSessionId)) return unknown;

    // Follow-ups live in their parent, so the direct turn key alone cannot
    // prove absence. Check the durable records against the rebuildable index.
    const indexed = new Map(state.turns(g).map(t => [t.id, t.revision]));
    let found: { turn: GroupTurn; supplement?: NonNullable<GroupTurn['followups']>[number] } | undefined;
    for (const [id, turn] of state.table('turns').entries()) {
      if (turn.group.groupId !== group.groupId || turn.group.groupCreatedAt !== group.groupCreatedAt) continue;
      if (id !== turn.id || indexed.get(id) !== turn.revision || !indexed.delete(id)) return unknown;
      if (turn.operationId === input.operationId) {
        if (found) return unknown;
        found = { turn };
      }
      for (const supplement of turn.followups ?? []) {
        if (supplement.operationId !== input.operationId) continue;
        if (found) return unknown;
        found = { turn, supplement };
      }
    }
    if (indexed.size) return unknown;
    if (!found) {
      const target = input.followup;
      const turn = target && state.table('turns').get(target.turnId);
      const delivery = target && state.table('deliveries').get(target.deliveryId);
      return { ...ref, status: 'absent', membershipRevision: g.membershipRevision, replyMode: g.replyMode,
        ...(target && { targetEnded: !turn || turn.group.groupId !== g.id || turn.group.groupCreatedAt !== g.createdAt ||
          !delivery || delivery.turnId !== target.turnId || delivery.state !== 'running' || !!delivery.skipped ||
          !['accepted', 'running', 'paused'].includes(turn.state) }) };
    }
    const { turn, supplement } = found;
    if (turn.proactive || turn.ownerFollowUp || (!owner && turn.guestQuestion)) return unknown;
    if ((supplement ?? turn).requestDigest !== sendDigest(input) || !!input.followup !== !!supplement ||
      (supplement && (input.followup?.turnId !== turn.id || input.followup.deliveryId !== supplement.deliveryId)))
      return { ...ref, status: 'conflict' };
    if (turn.state === 'recovery_needed' || turn.inputSeq === undefined || (supplement && supplement.state !== 'accepted')) return unknown;
    return { ...ref, status: 'accepted', turnId: turn.id, ...(supplement && { deliveryId: supplement.deliveryId }) };
  }).catch(() => unknown);
}
