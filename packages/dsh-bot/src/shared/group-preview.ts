import { z } from 'zod';
import { GROUP_MEMBER_LIMIT } from './group-limits.js';
import { groupDecisionSchema, groupKeySchema, type GroupView } from './groups.js';
import { resourceId } from './identity.js';

export const groupPreviewSchema = z.strictObject({
  group: groupKeySchema,
  operationId: resourceId,
  decision: groupDecisionSchema,
  memberIds: z.array(resourceId).max(GROUP_MEMBER_LIMIT),
  partnerId: resourceId.optional(),
  maxTurns: z.number().int().positive(),
});
export type GroupPreview = z.output<typeof groupPreviewSchema>;

// Project only the routing and permission settings. Ordinary messages advance
// revision and nextMemberId too, but only round robin uses that cursor.
export function sendScope({ group: g, members, engines }: Pick<GroupView, 'group' | 'members' | 'engines'>) {
  return JSON.stringify([
    g.id, g.createdAt, g.rootSessionId, g.cwd, g.membershipRevision, g.mode, g.replyMode, g.onDemand, g.leader,
    g.supervision, g.playbook, g.memberRoles, g.mode === 'round-robin' ? g.nextMemberId : undefined,
    g.modelRevision, g.modelSelection, g.memberModelSelections, g.relayApprovals, g.exportApprovals,
    members.filter(m => m.removedAt === undefined).map(m => [m.id, m.bot, m.order, m.enabled]),
    (engines ?? []).map(r => [r.memberId, r.engine, r.inherited, r.scope, r.directory, r.writable,
      r.access?.write, r.access?.instructions, r.rememberable, r.hostReview?.writable]),
  ]);
}
