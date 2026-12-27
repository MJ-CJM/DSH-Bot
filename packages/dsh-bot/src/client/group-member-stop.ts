import { groupKey, type GroupDelivery, type GroupTurn, type GroupView } from '../shared/groups.js';
import { hasOperationCode } from '../shared/operation-errors.js';
import { sameBot } from '../shared/identity.js';
import { readGroupPage } from './group-history.js';
import { type GroupActions, unwrapGroup } from './groups-state.js';

/** Other members starting can advance the turn while its menu is open. The
 * Host stops a member for the entire turn, so never transfer that intent to a
 * replacement delivery. Submit once and let the Host reject any later race. */
export async function stopDisplayedMember(actions: GroupActions, view: GroupView, turn: GroupTurn, delivery: GroupDelivery) {
  const remote = actions.remote(), key = groupKey(view.group);
  let revision = turn.revision;
  if (delivery.state === 'running') {
    const current = await readGroupPage(remote, key, { scope: 'turn', turnId: turn.id });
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

/** Starting a member advances the turn revision even while the same question
 * is on screen. Only retry an explicit version conflict on that exact run. */
export async function stopDisplayedTurn(actions: GroupActions, view: GroupView, turn: GroupTurn) {
  const remote = actions.remote(), key = groupKey(view.group);
  let failedRevision: number | undefined;
  for (;;) {
    const current = await readGroupPage(remote, key, { scope: 'turn', turnId: turn.id });
    const matches = current.turns.filter(row => row.id === turn.id);
    const latest = matches[0];
    if (current.group.archived || current.group.state !== 'ready' || current.group.rootSessionId !== view.group.rootSessionId ||
        current.group.membershipRevision !== view.group.membershipRevision || matches.length !== 1 || !latest ||
        latest.group.groupId !== key.groupId || latest.group.groupCreatedAt !== key.groupCreatedAt ||
        latest.createdAt !== turn.createdAt || latest.operationId !== turn.operationId || latest.inputMessageId !== turn.inputMessageId ||
        latest.protocol !== turn.protocol || latest.membershipRevision !== turn.membershipRevision || latest.revision < turn.revision)
      throw new Error('Group turn changed');
    if (!['accepted', 'running', 'paused'].includes(latest.state)) return;
    if ((turn.state === 'paused') !== (latest.state === 'paused') || latest.continuationAllowance !== turn.continuationAllowance ||
        (failedRevision !== undefined && latest.revision <= failedRevision)) throw new Error('Group execution changed');
    try {
      return unwrapGroup(await remote.cancel(key, turn.id, latest.revision));
    } catch (error) {
      // A lost response may have committed. Never replay transport failures.
      if (failedRevision !== undefined || !hasOperationCode(error, 'conflict')) throw error;
      failedRevision = latest.revision;
    }
  }
}
