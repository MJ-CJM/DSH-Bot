import { groupKey, type GroupDelivery, type GroupTurn, type GroupView } from '../shared/groups.js';
import { sameBot } from '../shared/identity.js';
import { checkedGroupView, type GroupActions, unwrapGroup } from './groups-state.js';

/** Other members starting can advance the turn while its menu is open. The
 * Host stops a member for the entire turn, so never transfer that intent to a
 * replacement delivery. Submit once and let the Host reject any later race. */
export async function stopDisplayedMember(actions: GroupActions, view: GroupView, turn: GroupTurn, delivery: GroupDelivery) {
  const remote = actions.remote(), key = groupKey(view.group);
  let revision = turn.revision;
  if (delivery.state === 'running') {
    const current = checkedGroupView(key, unwrapGroup(await remote.view(key, {})));
    const latest = current.turns.find(row => row.id === turn.id);
    const member = current.members.find(row => row.id === delivery.memberId);
    // Follow-up messages can already be queued for this worker. Only another
    // running delivery makes the member's active execution ambiguous.
    const active = current.deliveries.filter(row => row.turnId === turn.id && row.memberId === delivery.memberId && row.state === 'running');
    const target = active[0];
    if (current.group.archived || current.group.state !== 'ready' || current.group.rootSessionId !== view.group.rootSessionId ||
        current.group.membershipRevision !== view.group.membershipRevision ||
        !latest || latest.protocol !== 2 || latest.createdAt !== turn.createdAt || latest.inputMessageId !== turn.inputMessageId ||
        latest.membershipRevision !== turn.membershipRevision || latest.revision < turn.revision ||
        !['accepted', 'running', 'paused'].includes(latest.state) || latest.stoppedMemberIds?.includes(delivery.memberId) ||
        !member || member.removedAt !== undefined || !sameBot(member.bot, delivery.bot) ||
        !target || active.length !== 1 || target.id !== delivery.id || target.joinedDeliveryId !== undefined ||
        !sameBot(target.bot, delivery.bot) || target.childSessionId !== delivery.childSessionId ||
        target.nativeRunId !== delivery.nativeRunId || target.startedAt !== delivery.startedAt)
      throw new Error('Group member execution changed');
    revision = latest.revision;
  }
  return unwrapGroup(await remote.stopMember(key, turn.id, delivery.memberId, revision));
}
