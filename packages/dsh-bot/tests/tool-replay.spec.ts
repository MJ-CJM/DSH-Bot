import {
  createAssistantMessage, createToolResultMessage, createUserMessage, isAgentLoopRequest, markAgentLoopRequest,
  ToolCallId, type GenerateOptions, type RequestMessage, type StreamChunk,
} from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { describe, expect, it } from 'vitest';
import { ForgetPreviews } from '../src/host/memory/forget-preview.js';
import { ForgetRunner } from '../src/host/memory/forget-runner.js';
import { MemoryAdmission } from '../src/host/memory/admission.js';
import { pairedHistory } from '../src/host/messaging/tool-replay.js';
import { fixture, input } from './deepening/fixtures.js';
import { v2Fixture } from './deepening/v2-fixtures.js';

const id = SessionId('root');
function exchange(incoming = false) {
  const alpha = { botId: 'alpha', botCreatedAt: 1 }, beta = { botId: 'beta', botCreatedAt: 2 };
  return createUserMessage({
    source: {
      ...(incoming ? { kind: 'dsh-bot-message' as const, form: 'relay' as const, mode: 'reply' as const, replyTo: 'request' }
        : { kind: 'dsh-bot-message-sent' as const, form: 'notice' as const, mode: 'ask' as const }),
      messageId: incoming ? 'response' : 'request', threadId: 'thread', hop: 1, priority: 'normal',
      from: incoming ? beta : alpha, to: incoming ? alpha : beta,
      fromSessionId: incoming ? 'peer' : id, toSessionId: incoming ? id : 'peer',
      displaySnapshots: { from: { name: 'Sender' }, to: { name: 'Receiver' } },
    },
    content: [{ type: 'text', text: incoming ? 'response' : 'request' }],
  });
}
const assistant = (...ids: string[]) => createAssistantMessage({
  source: { provider: 'previous', model: 'original' },
  content: ids.map((key, i) => ({ type: 'tool-call', name: i ? 'web_search' : 'bot_delegate',
    id: ToolCallId(key), arguments: '{}' })),
});
const result = (key: string, isError = false) => createToolResultMessage({
  callId: ToolCallId(key), content: [{ type: 'text', text: key }], isError,
});
const [sent, reply, human] = [exchange(), exchange(true), input('hello?')] as const;
const batch = assistant('a', 'b'), first = result('a'), second = result('b', true);
const history = [batch, sent, reply, first, second, human];
const corrected = [batch, first, second, sent, reply, human];

describe('tool-call correspondence in Bot history', () => {
  it('keeps immutable native messages and stable result/receipt order across batches, including reused IDs', () => {
    const another = assistant('a', 'b');
    const before = [...history, another, second, reply, first];
    Object.freeze(before);
    const after = pairedHistory(before, id);
    const expected = [...corrected, another, second, first, reply];
    expect(after).toHaveLength(expected.length);
    for (const [i, message] of after.entries()) expect(message).toBe(expected[i]);
    expect(pairedHistory(after, id)).toBe(after);
  });

  it('leaves other sessions, user inputs, non-Bot items and ambiguous or partial batches alone', () => {
    expect(pairedHistory(history, 'different')).toBe(history);
    const cases: RequestMessage[][] = [
      [batch, sent, first], [batch, reply, first, first], [batch, sent, first, second, first],
      [batch, human, first, second], [batch, reply, first, human, second],
      [batch, sent, first, assistant('c'), second], [batch, sent, first, result('unexpected')],
      [assistant('a', 'a'), reply, first, first], [batch, { role: 'user', content: [] }, first, second],
      [batch, { ...sent, source: { ...sent.source, form: 'relay' as const } }, first, second],
    ];
    for (const messages of cases) expect(pairedHistory(messages, id)).toBe(messages);
  });

  it('runs the native guards once and sends one corrected request under the live read lease', async () => {
    const f = await fixture(), v = await v2Fixture();
    const admission = new MemoryAdmission(f.ctx);
    try {
      admission.start(v.kernel);
      const agent = await f.harness.create(id, { provider: 'dp-fixture', model: 'current' });
      admission.protect(agent);
      let loops = 0;
      agent.ctx.on('llm/stream', async function* (request, next) {
        if (isAgentLoopRequest(request)) {
          loops++;
          expect(request.messages).toEqual(history);
        }
        yield* next();
      });
      const off = admission.registerToolReplay(agent);
      const signal = new AbortController();
      const options = markAgentLoopRequest(Object.freeze({
        sessionId: id, provider: 'dp-fixture', model: 'current', messages: history,
        maxTokens: 128, signal: signal.signal,
      }));
      const stream = async (request: GenerateOptions) => {
        const chunks: StreamChunk[] = [];
        for await (const chunk of f.ctx.llm.stream(request)) chunks.push(chunk);
        return chunks;
      };
      f.adapter.onRequest = () => expect(admission.inFlight).toBe(1);
      expect((await stream(options)).at(-1)).toMatchObject({ type: 'finish', reason: { kind: 'stop' } });
      expect(f.adapter.requests).toHaveLength(1);
      const [delivered] = f.adapter.requests;
      expect(delivered).toMatchObject({ messages: corrected, provider: 'dp-fixture', model: 'current', maxTokens: 128 });
      expect(loops).toBe(1);
      expect(admission.inFlight).toBe(0);
      expect([...v.kernel.domain.table('receipts').entries()].length).toBe(1);
      expect(options.messages).toEqual(history);
      signal.abort();
      expect(delivered?.signal?.aborted).toBe(true);
      await stream({ ...options, signal: new AbortController().signal });
      expect(f.adapter.requests[1]?.messages).toEqual(history);
      off();
      await stream(markAgentLoopRequest({ ...options, signal: new AbortController().signal }));
      expect(f.adapter.requests[2]?.messages).toEqual(history);
    } finally {
      await admission.close(); await f.close(); await v.close();
    }
  });

  it('keeps local-only responses local and stops if admission closes before the projected dispatch', async () => {
    const f = await fixture(), v = await v2Fixture();
    const admission = new MemoryAdmission(f.ctx);
    try {
      admission.start(v.kernel);
      const agent = await f.harness.create(id, { provider: 'dp-fixture', model: 'current' });
      admission.protect(agent);
      const local = agent.ctx.on('llm/stream', async function* (request, next) {
        if (isAgentLoopRequest(request)) { yield { type: 'finish', reason: { kind: 'stop' } }; return; }
        yield* next();
      });
      const off = admission.registerToolReplay(agent);
      const send = async () => {
        const request = markAgentLoopRequest(Object.freeze({
          sessionId: id, provider: 'dp-fixture', model: 'current', messages: history,
        }));
        for await (const _chunk of f.ctx.llm.stream(request)) {}
      };
      await send();
      expect(f.adapter.requests).toHaveLength(0);
      local();
      let closing: Promise<void> | undefined;
      const stop = f.ctx.on('llm/stream', (request, next) => {
        if (!isAgentLoopRequest(request)) closing = admission.close();
        return next();
      }, { prepend: true });
      await expect(send()).rejects.toThrow(/memory admission blocked/i);
      await closing;
      expect(admission.inFlight).toBe(0);
      expect(f.adapter.requests).toHaveLength(0);
      stop(); off();
    } finally {
      await admission.close(); await f.close(); await v.close();
    }
  });

  it('replays an actual agent turn after cleanup, without accepting a replayed copy or editing its session', async () => {
    const f = await fixture(), v = await v2Fixture();
    const admission = new MemoryAdmission(f.ctx);
    try {
      const row = await v.beta.save({ content: 'unrelated' });
      const previews = new ForgetPreviews(v.kernel, async () => ({ sessionIds: [], historyNodes: 0, summaries: 0,
        copies: 0, pendingMessages: 0, conservative: true, rootInstructions: false, stamp: 1 }));
      const preview = await previews.create({ memoryId: row.id, mode: 'version' });
      const runner = new ForgetRunner(v.kernel, previews, { drain: async () => {}, history: async () => [],
        copies: async () => {}, verifyInventory: async () => [] });
      const stopped = await runner.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
      await runner.resume(stopped.id);
      expect(v.kernel.snapshot.forgotten.size).toBeGreaterThan(0);
      admission.start(v.kernel);
      const agent = await f.harness.create(id, { provider: 'dp-fixture', model: 'current' });
      admission.protect(agent);
      const off = admission.registerToolReplay(agent);
      const { session } = agent;
      agent.followup(input('First turn'));
      await agent.whenIdle();
      const turn = 2, step = 1;
      session.append('turn/start', { turn });
      session.append('step/start', { turn, step });
      session.append('assistant/message', { turn, step, stream: [], message: batch }, { surfaceOp: 'append' });
      for (const message of [first, second]) {
        const name = message === first ? 'bot_delegate' : 'web_search';
        const call = session.append('tool/call', { turn, step, name, callId: message.toolCallId, arguments: '{}' });
        if (message === first) {
          session.append('user/message', sent, { surfaceOp: 'append' });
          session.append('user/message', reply, { surfaceOp: 'append' });
        }
        session.append('tool/result', { turn, step, message }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
      }
      session.append('step/end', { turn, step });
      session.append('turn/end', { turn, reason: { kind: 'completed' } });
      const prefix = session.deriveMessages();
      expect(prefix.slice(-5)).toEqual(history.slice(0, 5));
      let copy: GenerateOptions | undefined;
      agent.ctx.on('llm/stream', (request, next) => {
        if (request.sessionId === id && !isAgentLoopRequest(request)) copy = request;
        return next();
      });
      agent.followup(human);
      await agent.whenIdle();
      expect(session.snapshotEvents().at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } });
      expect(session.deriveMessages().slice(0, prefix.length)).toEqual(prefix);
      expect(f.adapter.requests).toHaveLength(2);
      expect(f.adapter.requests[1]?.messages.slice(prefix.length - 5, prefix.length)).toEqual(corrected.slice(0, 5));
      if (!copy) throw new Error('No projected request');
      const stolen = f.ctx.llm.stream(copy);
      await expect((async () => { for await (const _ of stolen) {} })()).rejects.toThrow(/stale memory/i);
      expect(f.adapter.requests).toHaveLength(2);
      off();
    } finally {
      await admission.close(); await f.close(); await v.close();
    }
  });
});
