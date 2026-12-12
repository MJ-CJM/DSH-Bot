import type { GroupRecord, GroupTurn } from '../../shared/groups.js';
import { groupExportReviewStatus } from '../../shared/group-export-review.js';
import { outlets } from '../data-flow/tool-guard.js';
import type { GroupState } from './state.js';

/** A missing count means the queue couldn't be checked. A group without any
 * eligible deliveries is empty even when the optional memory service is off. */
export function countPendingGroupExports(state: GroupState, group: GroupRecord, turns?: GroupTurn[]): number | undefined {
  if (group.archived) return 0;
  try {
    let count = 0, flow: ReturnType<typeof outlets>;
    for (const turn of turns ?? state.turns(group)) {
      if (turn.membershipRevision !== group.membershipRevision) continue;
      for (const delivery of state.deliveries(turn.id)) {
        if (groupExportReviewStatus(group, turn, delivery) !== 'pending' ||
          !delivery.exportFlowId || !delivery.revision || delivery.revision < 1) continue;
        if (!flow) {
          flow = outlets(state.registry);
          if (!flow || flow.kernel.blocked) return;
          flow.kernel.assertReadable();
          flow.kernel.assertOwnership();
        }
        const row = flow.kernel.domain.table('flows').get(delivery.exportFlowId);
        // rejectReview also accepts a redacted, discard-only receipt. Do not
        // load the reply, ask for a preview or reconstruct the old delivery.
        if (row?.state === 'awaiting-approval' || row?.state === 'cancelled' &&
          row.redactedAt !== undefined && !row.envelopeDigest && !row.envelope) count++;
      }
    }
    return count;
  } catch {
    // Never publish a partial tally or fail the other groups in the directory.
    return undefined;
  }
}
