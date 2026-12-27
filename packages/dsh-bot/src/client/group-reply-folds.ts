import type { GroupKey, GroupTurn, GroupViewDelivery } from '../shared/groups.js';
import { isJointAssignment } from '../shared/group-joint-request.js';

/** Collapse only the partner's committed evidence after the final review is also published. */
export function completedJointReport(turn: GroupTurn | undefined, deliveries: readonly GroupViewDelivery[]) {
  if (!turn?.mentionHandoff || turn.leaderMemberId || (turn.state !== 'idle' && turn.state !== 'completed')) return;
  const rows = deliveries.filter(row => row.turnId === turn.id);
  if (rows.length !== 2 || rows.some(row => row.state !== 'completed' || !row.outputMessageId || row.reasonCode || row.failure || row.skipped ||
    (row.stopReason && row.stopReason !== 'completed'))) return;
  const report = rows.find(row => isJointAssignment(turn, row));
  const review = rows.find(row => row.id.startsWith('group-summary:') && row.memberId === turn.orderedMemberIds[0]);
  if (report && review && report.memberId !== review.memberId && report.outputMessageId !== review.outputMessageId)
    return report.outputMessageId;
}

/** Session-local presentation state. No message bodies or private drafts are retained. */
export class RoundReplyFolds {
  readonly replies = new Map<string, { seq: number; defaultOpen: boolean }>();
  private readonly choices = new Map<string, boolean>();
  private batch?: { open: boolean; through: number };
  private revision = 0;
  private processOpen = false;
  readonly showProcess = () => this.processOpen;
  toggleProcess() {
    this.processOpen = !this.processOpen;
    this.changed();
  }
  private readonly listeners = new Set<() => void>();
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  readonly getRevision = () => this.revision;

  observe(id: string, seq: number, defaultOpen: boolean) {
    const previous = this.replies.get(id);
    if (previous?.seq === seq && previous.defaultOpen === defaultOpen) return;
    this.replies.set(id, { seq, defaultOpen });
    this.changed();
  }
  expanded(id: string, seq: number, defaultOpen: boolean, reply: boolean) {
    const individual = this.choices.get(id);
    if (individual !== undefined) return individual;
    if (reply && this.batch && seq <= this.batch.through) return this.batch.open;
    return defaultOpen;
  }
  toggle(id: string, seq: number, defaultOpen: boolean, reply: boolean) {
    this.choices.set(id, !this.expanded(id, seq, defaultOpen, reply));
    this.changed();
  }
  expand(id: string) {
    if (this.choices.get(id) === true) return;
    this.choices.set(id, true);
    this.changed();
  }
  setAll(open: boolean, through: number) {
    for (const [id, reply] of this.replies) {
      if (reply.seq <= through) this.choices.delete(id);
    }
    this.batch = { open, through };
    this.changed();
  }
  private changed() {
    this.revision++;
    for (const listener of this.listeners) listener();
  }
}

export function autoFoldLongReplies(turn?: GroupTurn) {
  return Boolean(turn && !turn.guestQuestion && !turn.memoryStatusOnly && turn.orderedMemberIds.length > 1);
}

export class GroupReplyFolds {
  private readonly rounds = new Map<string, RoundReplyFolds>();
  forTurn(group: GroupKey, turn?: GroupTurn, turnId = turn?.id) {
    if (!turnId || (turn && (turn.id !== turnId || turn.group.groupId !== group.groupId ||
      turn.group.groupCreatedAt !== group.groupCreatedAt))) return;
    const key = JSON.stringify([group.groupId, group.groupCreatedAt, turnId]);
    let state = this.rounds.get(key);
    if (!state) { state = new RoundReplyFolds(); this.rounds.set(key, state); }
    return state;
  }
  clear() { this.rounds.clear(); }
}
