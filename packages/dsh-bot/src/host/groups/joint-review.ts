import type { GroupMessage, GroupRecord } from '../../shared/groups.js';
import { reportsBlocker } from '../../shared/group-report.js';
import { sameBot } from '../../shared/identity.js';
import { digest, OperationError } from '../common/operations.js';
import type { GroupState } from './state.js';

export interface JointReview {
  question: GroupMessage;
  answers: GroupMessage[];
  fingerprint: string;
}

/** Follow the published turn receipt, never quote chains, display names or proximity in history. */
export async function jointReviewSource(state: GroupState, group: GroupRecord, replyTo: string,
  allMessages: GroupMessage[], readable: ReadonlySet<string>, throughSeq: number): Promise<JointReview> {
  const deny = (): never => { throw new OperationError('group-data-blocked'); };
  const messages = new Map<string, GroupMessage>();
  const duplicates = new Set<string>();
  for (const message of allMessages) {
    if (messages.has(message.id)) duplicates.add(message.id);
    messages.set(message.id, message);
  }
  const read = (id: string) => {
    const message = messages.get(id);
    if (!message || duplicates.has(id) || !readable.has(id) || message.seq > throughSeq || !message.text.trim() ||
        message.hasNonText || message.attachments?.length || message.failure || message.guestReply || message.relayReply)
      return deny();
    return message;
  };
  const target = read(replyTo);
  const source = state.turns(group).find(turn => turn.id === target.turnId);
  if (!source || source.group.groupId !== group.id || source.group.groupCreatedAt !== group.createdAt ||
      source.guestQuestion || source.memoryStatusOnly || source.proactive || source.ownerFollowUp || source.followups?.length ||
      (source.state !== 'idle' && source.state !== 'completed')) return deny();
  const question = read(source.inputMessageId);
  if (question.turnId !== source.id || question.authorKind !== 'user' || question.speaker || source.inputSeq !== question.seq)
    return deny();
  const members = state.members(group).filter(member => member.enabled && member.removedAt === undefined);
  const rows = state.deliveries(source.id).filter(row => row.state === 'completed' && !!row.outputMessageId &&
    (target.id === question.id || row.outputMessageId === target.id));
  if (!rows.length || (target.id !== question.id && rows.length !== 1)) return deny();
  const answers = rows.map(row => {
    const answer = read(row.outputMessageId ?? '');
    if (reportsBlocker(answer.text) || row.turnId !== source.id || row.reasonCode || row.skipped || answer.turnId !== source.id ||
        answer.authorKind !== 'bot' || answer.seq !== row.outputSeq || answer.seq <= question.seq ||
        (answer.stopReason && answer.stopReason !== 'completed') || !answer.speaker || !sameBot(answer.speaker.bot, row.bot) ||
        !members.some(member => member.id === row.memberId && sameBot(member.bot, row.bot))) return deny();
    return answer;
  }).sort((a, b) => a.seq - b.seq);
  if (new Set(answers.map(answer => answer.id)).size !== answers.length) return deny();
  await state.validateMembers([...new Map(rows.map(row => [row.memberId, row.bot])).values()]);
  // Recheck on every delivery, including delayed approval. No private output or draft is persisted.
  const fingerprint = digest([source.id, replyTo, ...[question, ...answers].map(message =>
    [message.id, message.seq, message.text, message.speaker?.bot, message.speaker?.name])]);
  return { question, answers, fingerprint };
}
