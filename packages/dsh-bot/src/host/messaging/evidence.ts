import type { SessionEvent } from '@deepseek-ai/dsh-session';
import type { MessageRecord } from '../../shared/messaging.js';
import { digest } from '../common/operations.js';
import { isSidekickRefusal, SIDEKICK_MODEL_CODE } from './peer-failure.js';
/** Replay the complete durable log, never a compressed context window. */
export function messageEvidence(record: MessageRecord, events: readonly SessionEvent[]) {
  const queues: { 'next-turn': string[]; 'next-step': string[] } = {
    'next-turn': [],
    'next-step': [],
  };
  const expected = record.nativeInput;
  const id = expected?.id ?? record.nativeRef?.messageId;
  let inserted = false,
    canceled = false,
    claimed = false,
    seq: number | undefined,
    turn: number | undefined,
    currentTurn: number | undefined,
    ended = false,
    interrupted = false,
    crashClosed = false,
    failure: string | undefined,
    assistant = false;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!e || Number(e.seq) !== i) throw Error('Incomplete session log');
    if (e.type === 'turn/start') currentTurn = e.data.turn;
    if (e.type === 'agent/inbox/spliced') {
      const s = e.data,
        q = queues[s.target];
      if (s.start < 0 || s.start > q.length || s.start + (s.removedCount ?? 0) > q.length)
        throw Error('Invalid inbox history');
      for (const m of s.inserted)
        if (m.id === id) {
          inserted = true;
          if (expected && digest(m) !== digest(expected)) throw Error('Message identity conflict');
        }
      const removed = q.splice(s.start, s.removedCount ?? 0, ...s.inserted.map((m) => m.id));
      if (id && removed.includes(id)) {
        if (s.outcome === 'canceled') canceled = true;
        else claimed = true;
      }
    }
    if (e.type === 'user/message' && e.data.id === id) {
      if (expected && digest(e.data) !== digest(expected)) throw Error('Message identity conflict');
      seq = Number(e.seq);
      turn = currentTurn;
    }
    if (turn !== undefined && currentTurn === turn && e.type === 'assistant/message') assistant = true;
    if (e.type === 'turn/end' && turn !== undefined && e.data.turn === turn) {
      ended = true;
      interrupted = e.data.reason.kind !== 'completed';
      crashClosed = e.data.reason.kind === 'interrupted';
      // Only a machine code leaves the recipient's chat: the kind, plus a short error code.
      const reason = e.data.reason;
      const error = reason.kind === 'error' ? (reason as { error?: { code?: unknown; message?: unknown } }).error : undefined;
      const code = typeof error?.message === 'string' && isSidekickRefusal(error.message) ? SIDEKICK_MODEL_CODE
        : typeof error?.code === 'string' && /^[A-Za-z0-9_./-]{1,64}$/u.test(error.code) ? error.code : 'unknown';
      failure = reason.kind === 'completed' ? undefined : reason.kind === 'error' ? `turn:error:${code}` : `turn:${reason.kind}`;
    }
  }
  return {
    inserted,
    canceled,
    claimed,
    pending: Boolean(id && (queues['next-turn'].includes(id) || queues['next-step'].includes(id))),
    seq,
    turn,
    ended,
    interrupted,
    crashClosed,
    failure,
    assistant,
  };
}
