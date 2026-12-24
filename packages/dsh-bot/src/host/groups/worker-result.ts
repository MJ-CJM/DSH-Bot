import { isDeepStrictEqual } from 'node:util';
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type { SubagentResult } from '@deepseek-ai/dsh-subagent';
import { digest } from '../common/operations.js';
import { untilAbort } from './recall-sessions.js';
import type { GroupState } from './state.js';

/** A retained input prevents native settlement. Only match the latest terminal
 * turn, and only if that turn claimed the exact accepted input and put it back. */
function blockedInputs(events: readonly SessionEvent[]) {
  const last = events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end');
  if (last?.type !== 'turn/end' || last.data.reason.kind !== 'blocked') return [];
  const queues: Record<'next-step' | 'next-turn', UserMessage[]> = { 'next-step': [], 'next-turn': [] };
  const claimed = new Map<string, UserMessage>();
  let current = false;
  for (const e of events) {
    if (e.type === 'turn/start') { current = e.data.turn === last.data.turn; claimed.clear(); }
    if (e.type === 'step/start') claimed.clear(); // The preceding claim was admitted.
    if (e.type === 'turn/end') current = false;
    if (e.type !== 'agent/inbox/spliced') continue;
    const { target, start, removedCount = 0, inserted, outcome } = e.data;
    const queue = queues[target];
    if (start < 0 || start + removedCount > queue.length) return [];
    for (const message of queue.splice(start, removedCount, ...inserted)) {
      if (current && outcome !== 'canceled') claimed.set(message.id, message);
      else claimed.delete(message.id);
    }
  }
  return [...queues['next-turn'], ...queues['next-step']].filter(m => isDeepStrictEqual(claimed.get(m.id), m));
}

/** DSH can finish a turn as blocked yet keep the activation open while its inbox
 * is nonempty. Keep native results authoritative for all other termination paths. */
export async function workerResult(state: GroupState, childId: string, inputId: string | undefined,
  result: Promise<SubagentResult>, signal: AbortSignal, admission: AbortController) {
  const worker = state.workers.get(childId);
  const agent = inputId && worker ? state.ctx.agents.get(SessionId(childId)) : undefined;
  if (admission.signal.aborted || !agent || !worker || !inputId || (worker.agent && worker.agent !== agent) ||
      agent.session.id !== childId || agent.session.header.parentSession !== worker.rootId ||
      agent.session.header.agentPreset !== worker.presetId) return untilAbort(() => result, signal);
  const refusal: SubagentResult = { output: [], stopReason: 'refusal' };
  const deliveryId = worker.deliveryId;
  const owns = (message: UserMessage) => {
    if (message.id === inputId) return true;
    const source = message.source;
    if (source.kind !== 'user' || !('rpcId' in source) || !source.rpcId || !message.id) return false;
    const pending = worker.followupInputs?.get(source.rpcId);
    if (!pending || (pending.id && pending.id !== message.id) || pending.digest !== digest(message.content)) return false;
    // The native step can run before prompt returns its receipt. The group
    // persisted the exact operation and destination before dispatching it.
    return state.table('turns').get(worker.turnId)?.followups?.some(row =>
      row.operationId === source.rpcId && row.deliveryId === deliveryId &&
      (row.state === 'dispatching' || (row.state === 'accepted' && row.childMessageId === message.id)));
  };
  let retained: UserMessage[] = [];
  let refuse!: () => void;
  const blocked = new Promise<SubagentResult>(resolve => { refuse = () => resolve(refusal); });
  const check = () => {
    if (signal.aborted || admission.signal.aborted || state.workers.get(childId) !== worker ||
        worker.deliveryId !== deliveryId || state.ctx.agents.get(agent.id) !== agent) return;
    retained = blockedInputs(agent.session.snapshotEvents()).filter(owns);
    if (retained.length) {
      admission.abort();
      refuse();
    }
  };
  const off = agent.ctx.effect(() => agent.ctx.on('session/event', (session, e) => {
    if (session === agent.session && (e.type === 'turn/end' && e.data.reason.kind === 'blocked' ||
        e.type === 'agent/inbox/spliced' && e.data.inserted.length)) check();
  }), 'dsh-bot: exact blocked group input');
  try {
    check(); // A pre-step hook can reject before startActivation returns.
    const value = await untilAbort(() => Promise.race([result, blocked]), signal);
    // A resumed worker has no activation handle. Hosts without drainChildren
    // can release it by cancelling only the exact, already refused delivery.
    if (value === refusal && worker.resumeAllowed && typeof state.ctx.subagents.drainChildren !== 'function' &&
        state.ctx.agents.get(agent.id) === agent && state.workers.get(childId) === worker && worker.deliveryId === deliveryId) {
      for (const message of retained) agent.inbox.remove(message.id);
    }
    return value;
  } finally { off(); }
}
