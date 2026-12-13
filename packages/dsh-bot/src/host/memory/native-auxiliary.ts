import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction';
import { isAgentLoopRequest, type GenerateOptions, type Message } from '@deepseek-ai/dsh-llm';
import type { Session, SessionEvent, SessionSeq } from '@deepseek-ai/dsh-session';

// Unlike the title provider, basic compaction records no prompt before dispatch.
// Pin the final instruction of the two verified native implementations. Unknown
// instructions cannot authorize the export of a conversation after cleanup.
const checkpointInstructions = new Set([
  '3b7aa71f525b9a82afc2f1747c4434ceb7b3bc1fadf8b64c37c4e97db70d074b', // 0.2.1-rc.2
  '1ae7e26f69afaf696dc64931ef12b99a0dc0be0cbce6a50e251e9cf0e6e0d57e', // 0.3.0-rc.1
]);

function matchesCompaction(session: Session, call: GenerateOptions): boolean {
  const header = session.requestHeader();
  const { signal: _signal, messages, maxTokens, ...rest } = call;
  if (!header || !isDeepStrictEqual(rest, {
    provider: header.config.provider, model: header.config.model, sessionId: session.id, purpose: 'compaction',
    toolHistory: session.toolHistory(), ...(header.tools === undefined ? {} : { tools: header.tools }),
  })) return false;
  const instruction = messages.at(-1), block = instruction?.content[0];
  if (block?.type !== 'text' || typeof block.text !== 'string' ||
      !isDeepStrictEqual(instruction, { role: 'user', content: [{ type: 'text', text: block.text }] }) ||
      !checkpointInstructions.has(createHash('sha256').update(block.text).digest('hex'))) return false;

  // The optional leading system head is protected. The remaining messages
  // must be a single range of the current projection with balanced tool cuts.
  const nodes = session.surface.nodes, firstSeq = nodes[0];
  const head = firstSeq === undefined ? undefined : session.eventAt(firstSeq);
  if (!head) return false;
  const hasHead = head.type === 'system/message';
  const system = hasHead && session.deriveEventMessage(head);
  if (system && !isDeepStrictEqual(system, messages[0])) return false;
  const region = messages.slice(system ? 1 : 0, -1);
  if (!region.length) return false;
  const visible: { seq: SessionSeq; message: Message }[] = [];
  for (const seq of nodes.slice(hasHead ? 1 : 0)) {
    const event = session.eventAt(seq);
    if (!event) return false;
    const message = session.deriveEventMessage(event);
    if (message) visible.push({ seq, message });
  }
  const start = visible.findIndex(item => isDeepStrictEqual(item.message, region[0]));
  const first = visible[start], last = visible[start + region.length - 1];
  return !!first && !!last && region.every((m, i) => isDeepStrictEqual(m, visible[start + i]?.message)) &&
    toolPairingBalancedBefore(session, first.seq) && toolPairingBalancedAfter(session, last.seq);
}

interface TitleRecord {
  titleProvider: string;
  messageSeqs: number[];
}

function matchesTitle(session: Session, call: GenerateOptions, event: SessionEvent, events: readonly SessionEvent[]): boolean {
  const { titleProvider, messageSeqs } = event.data as unknown as TitleRecord;
  const first = titleProvider === 'session-title-first-prompt-llm';
  if ((!first && titleProvider !== 'session-title-all-prompts-llm') || !Array.isArray(messageSeqs) ||
      messageSeqs.length === 0 || (first && messageSeqs.length !== 1) || !call.signal || !call.system) return false;
  const { provider, model, system, messages, reasoningEffort, maxTokens, signal: _signal, ...rest } = call;
  if (!isDeepStrictEqual(rest, { purpose: 'session-title', sessionId: session.id }) ||
      !isDeepStrictEqual(event.data, { titleProvider, messageSeqs, route: { provider, model }, system, messages, maxTokens,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }) })) return false;

  const visible = new Set<number>(session.surface.nodes);
  const inputs: { seq: number; text: string }[] = [];
  for (const seq of messageSeqs) {
    const source = events[seq];
    if (!visible.has(seq) || seq >= event.seq || seq <= (inputs.at(-1)?.seq ?? -1) ||
        source?.type !== 'user/message' || source.data.source.kind !== 'user') return false;
    const projected = session.deriveEventMessage(source);
    const text = projected?.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    if (!text?.trim()) return false;
    inputs.push({ seq, text });
  }
  const title = events.findLast(e => e.type === 'session/title');
  const previous = !first && title?.data.source.kind === 'provider' ? title.data : undefined;
  if (previous && !previous.messageSeqs.every(seq => messageSeqs.includes(seq))) return false;
  const text = previous
    ? `Update the session title from this JSON object:\n${JSON.stringify({ currentTitle: previous.title, messages: inputs })}`
    : `Generate the session title from this JSON array of human messages:\n${JSON.stringify(inputs)}`;
  const message = messages[0];
  return !!message && 'id' in message && !!message.id && isDeepStrictEqual(messages, [{
    id: message.id, role: 'user', source: { kind: 'dsh-session-title-llm' }, content: [{ type: 'text', text }],
  }]);
}

const dispatched = new WeakMap<Session, Partial<Record<'session-title' | 'compaction', number>>>();

/** Check the live native transaction again after asynchronous admission.
 * Consume only immediately before dispatch. No message bodies are cached. */
export function matchesNativeAuxiliary(agent: Agent, call: GenerateOptions, consume = false): boolean {
  const { session } = agent, { purpose } = call;
  if ((purpose !== 'session-title' && purpose !== 'compaction') || call.sessionId !== session.id ||
      isAgentLoopRequest(call) || call.signal?.aborted || !call.provider || !call.model ||
      call.maxTokens === undefined || !Number.isSafeInteger(call.maxTokens) || call.maxTokens <= 0) return false;
  const events = session.snapshotEvents(), prior = dispatched.get(session);
  const record = purpose === 'session-title' ? 'session/title-llm-request' : 'compaction/start';
  const event = events.findLast(e => String(e.type) === record);
  if (!event || !(event.seq >= session.firstLiveSeq) || event.seq <= (prior?.[purpose] ?? -1)) return false;
  for (const e of events.slice(event.seq + 1)) {
    if (e.surfaceOp || e.type === 'session/end-seed' ||
        (purpose === 'session-title' ? e.type === 'session/title' : e.type === 'compaction/end' || e.type === 'compaction/summary')) return false;
  }
  if (purpose === 'session-title' ? !matchesTitle(session, call, event, events) :
    event.type !== 'compaction/start' || !event.data.compactionId || !matchesCompaction(session, call)) return false;
  if (consume) dispatched.set(session, { ...prior, [purpose]: event.seq });
  return true;
}
