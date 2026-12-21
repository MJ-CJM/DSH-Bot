import { requestedRounds } from '../../shared/discussion-progress.js';
import type { GroupMember, GroupTurn } from '../../shared/groups.js';
import type { StepSpec } from '../../shared/task-plan.js';
import { OperationError } from '../common/operations.js';

type Discussion = NonNullable<GroupTurn['discussion']>;

export function discussionOrder(text: string, leader: string, members: GroupMember[], allowance: number): Discussion | undefined {
  const rounds = requestedRounds(text);
  if (rounds === undefined) return;
  if (rounds < 1) throw new OperationError('invalid');
  const memberIds = members.filter(m => m.enabled && m.removedAt === undefined && m.id !== leader)
    .sort((a,b) => a.order - b.order).map(m => m.id);
  if (memberIds.length < 2) throw new OperationError('invalid');
  // Reserve the leader's ruling. Never silently shorten the requested debate.
  if (rounds * memberIds.length + 1 > allowance) throw new OperationError('budget-exhausted');
  return { rounds, memberIds };
}

export function discussionSteps({ rounds, memberIds }: Discussion): StepSpec[] {
  const steps: StepSpec[] = [];
  for (let n = 1; n <= rounds; n++) {
    for (const [i, to] of memberIds.entries()) {
      const prior = steps.at(-1);
      const key = `round-${n}-speaker-${i+1}`;
      steps.push({ key, to, after: prior ? [prior.key] : [], text: key,
        criteria: 'Publish one response to the preceding speech', independent: false });
    }
  }
  return steps;
}

export function discussionInstructions(order: Discussion, ordinal: number, final: boolean): string {
  const count = order.memberIds.length;
  const common = 'Use the user language and the assigned roles. This is a live moderated discussion. The host handles all transitions automatically. Do not delegate, simulate other speakers, wait or ask the user to continue. If blocked, start with [BLOCKED] and explain why.';
  if (final) return `${common} You are the chair. All ${order.rounds} rounds have finished. Evaluate the ${order.rounds * count} currentReport speeches in sequence. Briefly compare what changed, resolve the key disagreement, then give your explicit final verdict, evidence, conditions and next step under the group playbook. Do not defer the decision.`;
  if (ordinal === 0) return `${common} You are the chair opening a NEW ${order.rounds}-round discussion. Briefly state the motion, speaking order (member IDs in order: ${JSON.stringify(order.memberIds)}, use names in your reply) and decision criteria. Open the floor to the first speaker. No verdict yet. Do not count earlier debate as part of this run.`;
  const round = Math.floor((ordinal-1)/count)+1;
  return `${common} Round ${round} of ${order.rounds}, speaker ${(ordinal-1)%count+1} of ${count}. Start with the round number and role. Give only your own speech. ${ordinal === 1 ? 'Present your opening argument.' : 'Respond directly to the preceding currentReport, addressing a specific claim or challenge with evidence.'} ${round === order.rounds ? 'Give your closing position.' : 'End with a concrete challenge for the next speaker.'} Leave the verdict to the chair.`;
}
