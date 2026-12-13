import { randomUUID } from 'node:crypto';
import type { GroupDelivery, GroupRecord, GroupTurn } from '../../shared/groups.js';
import { sameBot, sameGroupReaders, type BotKey } from '../../shared/identity.js';
import { need, OperationError } from '../common/operations.js';
import { assertRelayHistory } from './cleanup-admission.js';
import { groupReaders } from './supergroup-admission.js';
import type { GroupState } from './state.js';

/** An owner preference for one route. It is never an egress grant or a right to read the original. */
export function relayPreference(state: GroupState, group: GroupRecord, guest: GroupTurn['guestQuestion']) {
  const via = guest?.via;
  if (!guest || !via || !group.relayApprovals?.length || group.archived || group.supergroup || group.state !== 'ready') return;
  const readers = groupReaders(state, group);
  return group.relayApprovals.find(row => row.group.groupId === group.id && row.group.groupCreatedAt === group.createdAt &&
    row.membershipRevision === group.membershipRevision && row.viaMemberId === via.memberId &&
    sameBot(row.guest, guest.bot) && sameBot(row.via, via.bot) && sameGroupReaders(row.members, readers));
}

function route(state: GroupState, g: GroupRecord, t: GroupTurn, d: GroupDelivery) {
  if (!t.guestQuestion?.via || t.proactive || t.ownerFollowUp || t.memoryStatusOnly || t.state === 'cancelled' ||
      state.cancelledTurns.has(t.id) || state.reasons.has(g.id) || state.table('pending_renames').get(g.id) ||
      d.acceptedAt === undefined || d.id !== `${t.id}:${d.ordinal}` || (d.ordinal !== 0 && d.ordinal !== 1)) return;
  const first = need(state.table('deliveries').get(`${t.id}:0`));
  if (state.registry.botSnapshot(first.bot.botId, first.bot.botCreatedAt)?.updatedAt !== first.botRevision ||
      (d.ordinal === 1 && (first.state !== 'completed' || !first.relayAnswerFlowId || first.answeredAt === undefined))) return;
  const via = assertRelayHistory(state, g, t, first, d.ordinal === 1 ? d : undefined);
  return { guest: first.bot, via: via.bot, viaMemberId: via.memberId, members: groupReaders(state, g) };
}

export async function relayPreview(state: GroupState, g: GroupRecord, t: GroupTurn, d: GroupDelivery) {
  // A stale route must not turn a one-time decision into a standing preference.
  if (!t.guestQuestion?.via || d.stopReason !== 'completed') return;
  try {
    const target = route(state, g, t, d);
    if (!target) return;
    const party = async (bot: BotKey) => ({ bot, name: (await state.bot(bot)).name });
    const readers = await Promise.all(target.members.map(party));
    const via = need(readers.find(reader => sameBot(reader.bot, target.via)));
    return { guest: await party(target.guest), via, readers };
  } catch { return; }
}

export async function rememberRelay(state: GroupState, reviewed: GroupRecord, t: GroupTurn, d: GroupDelivery, toolsOnly: boolean) {
  const current = state.record(t.group);
  const target = route(state, current, t, d);
  if (!target || current.revision !== reviewed.revision) throw new OperationError('conflict');
  const at = Date.now();
  const others = (current.relayApprovals ?? []).filter(row => !sameBot(row.guest, target.guest) || !sameBot(row.via, target.via));
  await state.putGroup({ ...current, revision: current.revision + 1, updatedAt: at, relayApprovals: [...others, {
    ...target, ...(toolsOnly ? { toolsOnly: true as const } : { includeActivity: true as const }), id: randomUUID(), group: t.group,
    membershipRevision: t.membershipRevision, approvedTurnId: t.id, enabledAt: at,
  }] });
}

export function usesPrivateActivity(state: GroupState, turn: GroupTurn) {
  return !!turn.guestQuestion && state.table('deliveries').get(turn.id + ':0')?.privateActivity === true;
}

/** Snapshot the preference at turn creation and recheck it at both deliveries. The only
 * exception is the second leg of the exact turn the owner just approved. */
export function activeRelayApproval(state: GroupState, t: GroupTurn, d: GroupDelivery, sourceVersions: readonly string[]) {
  const current = state.record(t.group);
  const row = relayPreference(state, current, t.guestQuestion);
  // Check the actual source lineage on each leg, including memory added by the intermediary.
  if (!row || d.state !== 'running' || (row.toolsOnly && sourceVersions.length > 0)) return;
  // Neither tools-only consent nor a legacy memory preference covered the
  // guest's main-session activity. This applies to both hops, even after restart.
  if ((row.toolsOnly || !row.includeActivity) && usesPrivateActivity(state, t)) return;
  const approvedHandoff = row.approvedTurnId === t.id && d.ordinal === 1;
  if ((!approvedHandoff && row.id !== t.relayApprovalId) || !route(state, current, t, d)) return;
  return row.id;
}
