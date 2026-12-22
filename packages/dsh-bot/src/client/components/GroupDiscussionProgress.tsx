import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { completedSpeeches, discussionComplete } from '../../shared/discussion-progress.js';
import type { GroupTurn, GroupView } from '../../shared/groups.js';
import type { BotRecord } from '../../shared/schema.js';
import { deliveryBotInfo, disambiguatedName, turnWorkerDeliveries } from '../group-turn-status.js';
import styles from '../styles/groups.module.css';

/** The plan says who is next. Only a live delivery says who is working. */
export function GroupDiscussionProgress({ view, turn, bots, t }: {
  view: GroupView; turn: GroupTurn; bots: readonly BotRecord[];
} & PropsLocale<'dsh-bot'>) {
  if (!turn.discussion || !turn.leaderMemberId) return null;
  const { memberIds, rounds } = turn.discussion;
  const total = rounds * memberIds.length;
  const workers = turnWorkerDeliveries(view, turn.id);
  const completed = completedSpeeches(turn, workers);
  const round = Math.min(rounds, Math.floor(completed / memberIds.length) + 1);
  const peers = view.members.map(member => ({ delivery: member, ...deliveryBotInfo(view, turn, bots, member) }));
  const nameOf = (memberId: string | undefined) => {
    const member = peers.find(row => row.delivery.id === memberId);
    return member ? disambiguatedName(member.delivery, member.baseName, peers) : t('groups.unknownBot');
  };
  const leader = nameOf(turn.leaderMemberId);
  const active = turn.state === 'accepted' || turn.state === 'running';
  const current = active && workers.find(row => row.state === 'running' || row.state === 'starting');
  const next = (index: number) => index < total
    ? t('execution.discussion.nextSpeaker', { name: nameOf(memberIds[index % memberIds.length]) })
    : t('execution.discussion.nextDecision', { name: leader });
  let now: string | undefined;
  let upcoming: string | undefined;
  if (current && current.memberId === turn.leaderMemberId) {
    now = t(current.automatic ? 'execution.discussion.deciding' : 'execution.discussion.opening', { name: leader });
    if (!current.automatic) upcoming = next(0);
  } else if (current) {
    now = t('execution.discussion.speaking', { name: nameOf(current.memberId) });
    if (current.memberId === memberIds[completed % memberIds.length]) upcoming = next(completed + 1);
  } else if (completed === total && discussionComplete(turn, workers)) {
    now = t('execution.discussion.decided', { name: leader });
  } else if (active) {
    upcoming = !workers.length || workers.some(row => row.ordinal === 0 && row.state === 'pending')
      ? t('execution.discussion.nextOpening', { name: leader }) : next(completed);
  } else {
    now = completed < total ? t('execution.discussion.outstanding', { count: total - completed })
      : t('execution.discussion.noDecision');
  }
  const count = t('execution.discussion.count', { completed, total });
  return <section className={styles.discussionProgress} data-group-discussion-progress="" role="status" aria-atomic="true">
    <div>
      <strong>{t('execution.discussion.round', { round, rounds })}</strong>
      <span>{count}</span>
    </div>
    <progress value={completed} max={total} aria-label={count} />
    <div>
      {now && <span data-group-discussion-current="">{now}</span>}
      {upcoming && <span data-group-discussion-next="">{upcoming}</span>}
    </div>
  </section>;
}
