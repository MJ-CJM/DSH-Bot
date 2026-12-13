import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import { MessageId } from '@deepseek-ai/dsh-llm';
import type { SubagentResult } from '@deepseek-ai/dsh-subagent';
import { untilAbort } from './recall-sessions.js';
import type { GroupState } from './state.js';

/** A retained input prevents native settlement. Only match the latest terminal
 * turn, and only if that turn claimed the exact accepted input and put it back. */
function blockedInput(events: readonly SessionEvent[], id: string) {
  const last = events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end');
  if (last?.type !== 'turn/end' || last.data.reason.kind !== 'blocked') return false;
  const queues: Record<'next-step' | 'next-turn', string[]> = { 'next-step': [], 'next-turn': [] };
  let claimed = false, current = false;
  for (const e of events) {
    if (e.type === 'turn/start') { current = e.data.turn === last.data.turn; claimed = false; }
    if (e.type === 'turn/end') current = false;
    if (e.type !== 'agent/inbox/spliced') continue;
    const { target, start, removedCount = 0, inserted, outcome } = e.data;
    const queue = queues[target];
    if (start < 0 || start + removedCount > queue.length) return false;
    if (queue.splice(start, removedCount, ...inserted.map(m => m.id)).includes(id))
      claimed = current && outcome !== 'canceled';
  }
  return claimed && (queues['next-turn'].includes(id) || queues['next-step'].includes(id));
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
  let refuse!: () => void;
  const blocked = new Promise<SubagentResult>(resolve => { refuse = () => resolve(refusal); });
  const check = () => {
    if (!signal.aborted && !admission.signal.aborted && state.workers.get(childId) === worker &&
        blockedInput(agent.session.snapshotEvents(), inputId)) {
      admission.abort();
      refuse();
    }
  };
  const off = agent.ctx.effect(() => agent.ctx.on('session/event', (session, e) => {
    if (session === agent.session && (e.type === 'turn/end' && e.data.reason.kind === 'blocked' ||
        e.type === 'agent/inbox/spliced' && e.data.inserted.some(m => m.id === inputId))) check();
  }), 'dsh-bot: exact blocked group input');
  try {
    check(); // A pre-step hook can reject before startActivation returns.
    const value = await untilAbort(() => Promise.race([result, blocked]), signal);
    // A resumed worker has no activation handle. Hosts without drainChildren
    // can release it by cancelling only the exact, already refused delivery.
    if (value === refusal && worker.resumeAllowed && typeof state.ctx.subagents.drainChildren !== 'function' &&
        state.ctx.agents.get(agent.id) === agent) agent.inbox.remove(MessageId(inputId));
    return value;
  } finally { off(); }
}
