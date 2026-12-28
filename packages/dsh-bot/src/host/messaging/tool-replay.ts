import type { Agent } from '@deepseek-ai/dsh-agent';
import { isAgentLoopRequest, type GenerateOptions, type RequestMessage, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { nativeMessageSchema } from '../../shared/messaging.js';
import { timelineRequest } from '../memory/timeline-request.js';

function isExchange(message: RequestMessage, sessionId: string) {
  if (message.role !== 'user' || !message.source ||
      (message.source.kind !== 'dsh-bot-message-sent' && message.source.kind !== 'dsh-bot-message')) return false;
  const record = nativeMessageSchema.safeParse(message);
  if (!record.success) return false;
  const source = record.data.source;
  return (source.kind === 'dsh-bot-message-sent' ? source.fromSessionId : source.toSessionId) === sessionId;
}

/** Bot correspondence can be displayed in the session while a tool is still running.
 * A user-role message ends the tool batch for some providers, which then synthesize
 * missing results before the real ones. Only partition complete, unambiguous batches.
 * Keep every message by identity, including the display records, in the request. */
export function pairedHistory(messages: RequestMessage[], sessionId: string): RequestMessage[] {
  let output: RequestMessage[] | undefined;
  for (let i = 0; i < messages.length; i++) {
    const assistant = messages[i];
    if (assistant?.role !== 'assistant') continue;
    const calls = assistant.content.filter(b => b.type === 'tool-call');
    if (!calls.length) continue;
    const pending = new Set(calls.map(b => b.id));
    if (pending.size !== calls.length) continue;
    const receipts: RequestMessage[] = [], results: RequestMessage[] = [];
    let changed = false, valid = true;
    for (let j = i + 1; j < messages.length; j++) {
      const message = messages[j];
      if (!message) break;
      if (message.role === 'tool') {
        if (!pending.delete(message.toolCallId)) { valid = false; break; }
        if (receipts.length) changed = true;
        results.push(message);
      } else if (isExchange(message, sessionId)) receipts.push(message);
      else break;
    }
    if (!valid || !changed || pending.size) continue;
    output ??= messages.slice();
    for (const result of results) output[++i] = result;
    for (const receipt of receipts) output[++i] = receipt;
  }
  return output ?? messages;
}

export type RequestProjection = (options: GenerateOptions) => Pick<GenerateOptions, 'messages' | 'tools'> | undefined;

interface Admission {
  agent: Agent;
  recheck: () => void;
}

/** The host's loop request and its messages are frozen. Run the ordinary waterfall
 * on the original first, including local-only responses and tool guards. At the
 * end of the Bot's chain a corrected request can reuse that live admission once.
 * The nested call still passes through the public runtime and provider adapter. */
export class ToolReplay {
  private readonly active = new WeakMap<GenerateOptions, Admission>();
  private readonly copies = new WeakMap<GenerateOptions, () => void>();

  async *admitted(options: GenerateOptions, agent: Agent, recheck: () => void, next: () => AsyncIterable<StreamChunk>) {
    if (!isAgentLoopRequest(options) && !timelineRequest(options) && options.purpose !== 'compaction') {
      yield* next(); return;
    }
    this.active.set(options, { agent, recheck });
    try { yield* next(); }
    finally { this.active.delete(options); }
  }

  resume(options: GenerateOptions): boolean {
    const recheck = this.copies.get(options);
    if (!recheck) return false;
    this.copies.delete(options);
    recheck();
    return true;
  }

  register(agent: Agent, projectQuestion?: RequestProjection) {
    const replay = this;
    // A nested public stream prepares the provider again. Do not project a
    // question across a provider registration change on this worker.
    let changed = false;
    const offUpdates = projectQuestion ? agent.ctx.on('llm/adapters-updated', () => { changed = true; }) : undefined;
    const offStream = agent.ctx.on('llm/stream', async function* (options, next) {
      const admission = replay.active.get(options);
      if (admission?.agent !== agent || options.sessionId !== agent.session.id) { yield* next(); return; }
      const ordered = pairedHistory(options.messages, agent.session.id);
      const projection = projectQuestion && !changed && ordered === options.messages &&
        options.purpose === undefined && isAgentLoopRequest(options) ? projectQuestion(options) : undefined;
      const messages = projection?.messages ?? ordered;
      if (messages === options.messages) { yield* next(); return; }
      options.signal?.throwIfAborted();
      Object.freeze(messages);
      // Timeline identifies the original loop call by signal identity. Forward
      // cancellation without replacing that snapshot with a reordered prefix.
      // A supplemental reminder leaves the original catalog in place. Clear
      // historical declarations only when replacing that catalog.
      const request = Object.freeze({ ...options, messages,
        ...(projection && projection.tools !== options.tools && { tools: projection.tools, toolHistory: undefined }),
        ...(options.signal ? { signal: AbortSignal.any([options.signal]) } : {}) });
      replay.copies.set(request, !projection ? admission.recheck : () => {
        if (changed) throw new Error('Model adapter changed during group dispatch');
        admission.recheck();
      });
      try { yield* this.stream(request); }
      finally { replay.copies.delete(request); }
    });
    return () => { offStream(); offUpdates?.(); };
  }
}
