import type { Agent } from '@deepseek-ai/dsh-agent';
import { isAgentLoopRequest, type GenerateOptions, type UserMessage } from '@deepseek-ai/dsh-llm';
import { digest, OperationError } from '../common/operations.js';
import { isNativeAmbientSource } from '../common/native-ambient-source.js';

const pendingHeads = new WeakMap<Agent, { id: string; signal: AbortSignal }>();

/** Only the live projection may initialize a blank main. A persisted display,
 * a copied source tag, or a batch containing a human input is not a permit. */
export function pendingDisplayHead(agent: Agent, messages: readonly UserMessage[]): boolean {
  const pending = pendingHeads.get(agent);
  if (!pending || pending.signal.aborted || agent.session.header.parentSession || agent.session.header.isSeeded ||
      agent.session.snapshotEvents().some(e => e.surfaceOp || e.type === 'step/start' || e.type === 'request/header')) return false;
  const inputs = messages.filter(m => !isNativeAmbientSource(m.source.kind));
  const message = inputs[0];
  if (inputs.length !== 1 || !message || message.id !== pending.id) return false;
  const record = agent.ctx.get('dshBotMessaging')?.displayRecord(agent, message);
  return record?.delivery === 'delivering' && !!record.execution;
}

/** No model, tool, or reply is needed to display a projection. The memory
 * guards can run before the preset's stream hook, so share the same test. */
export function displayOnlyRequest(agent: Agent, options: GenerateOptions): boolean {
  if (options.sessionId !== agent.id || options.purpose || !isAgentLoopRequest(options)) return false;
  const events = agent.session.snapshotEvents();
  const step = events.findLastIndex(e => e.type === 'step/start' || e.type === 'step/end' || e.type === 'turn/end');
  if (events[step]?.type !== 'step/start') return false;
  const input = events.slice(step + 1).filter(e => e.type === 'user/message' && !isNativeAmbientSource(e.data.source.kind));
  const messaging = agent.ctx.get('dshBotMessaging');
  return !!input.length && !!messaging && input.every(e =>
    e.type === 'user/message' && messaging.isDisplayMessage(agent, e.data));
}

/** A blank main chat needs its native system head before its first display record. */
export function registerDisplayTurn(agent: Agent): () => void {
  return agent.ctx.on('llm/stream', async function* (options, next) {
    if (displayOnlyRequest(agent, options)) {
      yield { type: 'finish', reason: { kind: 'stop' } };
      return;
    }
    yield* next();
  });
}

export async function appendDisplay(agent: Agent, message: UserMessage, signal: AbortSignal) {
  signal.throwIfAborted();
  if (agent.session.surface.nodes.length) return agent.session.append('user/message', message, { surfaceOp: 'append' }).seq;
  // When a human has already woken this chat, wait only for its first system head;
  // the caller may be waiting on this delivery inside another Bot's tool execution.
  const busy = agent.status !== 'idle' || agent.inbox.nextTurn.length > 0 || agent.inbox.nextStep.length > 0;
  let off: (() => void) | undefined;
  try {
    await new Promise<void>((accept, reject) => {
      const onAbort = () => reject(signal.reason);
      const remove = agent.ctx.on('session/event', (session, event) => {
        if (session !== agent.session) return;
        if (busy ? event.type === 'system/message' : event.type === 'user/message' && event.data.id === message.id) accept();
        else if (event.type === 'turn/end') reject(new OperationError('recovery-needed'));
      }, { global: true });
      signal.addEventListener('abort', onAbort, { once: true });
      off = () => { remove(); signal.removeEventListener('abort', onAbort); };
      if (!busy) {
        pendingHeads.set(agent, { id: message.id, signal });
        agent.followup(message);
      }
    });
    signal.throwIfAborted();
    if (busy) return agent.session.append('user/message', message, { surfaceOp: 'append' }).seq;
    const displayed = agent.session.snapshotEvents().find(event => event.type === 'user/message' && event.data.id === message.id);
    if (displayed?.type !== 'user/message' || digest(displayed.data) !== digest(message)) throw new OperationError('conflict');
    return displayed.seq;
  } finally {
    if (!busy && pendingHeads.get(agent)?.id === message.id) pendingHeads.delete(agent);
    off?.();
  }
}
