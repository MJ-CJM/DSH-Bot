import type { Agent } from '@deepseek-ai/dsh-agent';
import { CompactionId } from '@deepseek-ai/dsh-compaction';
import { createSystemMessage, createUserMessage, markAgentLoopRequest, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { expect, it } from 'vitest';
import { matchesNativeAuxiliary } from '../../src/host/memory/native-auxiliary.js';

const route = { provider: 'native', model: 'test' };
function setup() {
  const session = Session.create(SessionId('native-aux'));
  session.append('request/header', { reason: 'initial', header: { config: route, tools: [
    { name: 'read', description: 'Read', parameters: { type: 'object' } },
  ] } });
  session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('System') }, { surfaceOp: 'append' });
  const inputs = ['first', 'second', 'third'].map(text => {
    const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
    return { seq: session.append('user/message', user, { surfaceOp: 'append' }).seq, text };
  });
  return { session, agent: { session } as Agent, inputs };
}

function title(forged = false) {
  const { agent, session, inputs } = setup();
  const text = `Generate the session title from this JSON array of human messages:\n${JSON.stringify(inputs)}`;
  const messages = [createUserMessage({ source: { kind: 'dsh-session-title-llm' } as never,
    content: [{ type: 'text', text: forged ? `${text}!` : text }] })];
  const system = 'Generate a title', maxTokens = 100;
  const call: GenerateOptions = { ...route, purpose: 'session-title', sessionId: session.id,
    signal: new AbortController().signal, system, messages, maxTokens };
  const record = { titleProvider: 'session-title-all-prompts-llm', route, messages, maxTokens, system,
    messageSeqs: inputs.map(i => i.seq) };
  // The title LLM extension owns this log-only event, not the base title service.
  const publish = () => (session.append as (kind: string, data: unknown) => unknown)('session/title-llm-request', record);
  return { agent, session, call, publish };
}

it('requires a new title record, its exact model envelope and currently visible human input', () => {
  const { agent, session, call, publish } = title();
  expect(matchesNativeAuxiliary(agent, call)).toBe(false);
  publish();
  expect(matchesNativeAuxiliary(agent, call)).toBe(true);
  for (const edit of [{ system: 'extra' }, { provider: 'another' }, { tools: [] }, { sessionId: SessionId('foreign') },
    { signal: AbortSignal.abort() }, { messages: [] }]) {
    expect(matchesNativeAuxiliary(agent, { ...call, ...edit })).toBe(false);
  }
  const replay = Session.create(session.id, session.snapshotEvents());
  expect(matchesNativeAuxiliary({ session: replay } as Agent, call)).toBe(false);
  expect(matchesNativeAuxiliary(agent, call, true)).toBe(true);
  expect(matchesNativeAuxiliary(agent, call)).toBe(false);
  const forged = title(true);
  forged.publish();
  expect(matchesNativeAuxiliary(forged.agent, forged.call)).toBe(false);
});

it('rejects a title if the contributing user message is replaced before dispatch', () => {
  const { agent, session, call, publish } = title();
  publish();
  const seq = session.surface.nodes[1];
  if (seq === undefined) throw new Error('Missing title input');
  session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'replacement' }] }),
    { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] });
  expect(matchesNativeAuxiliary(agent, call)).toBe(false);
});

// Native 0.3.0-rc.1 compaction fixture, including the terminal newline.
const instruction = [
  'You are performing a CONTEXT CHECKPOINT COMPACTION. Create a handoff summary for another LLM that will resume the task.',
  '', 'Include:', '- Current progress and key decisions made', '- Important context, constraints, or user preferences',
  '- What remains to be done (clear next steps)', '- Any critical data, examples, or references needed to continue',
  '', 'Be concise, structured, and focused on helping the next LLM seamlessly continue the work.', '',
  '- Output only the checkpoint text: do not call any tool.',
  '- If the conversation contains an earlier <compacted-summary> block, preserve facts that are still true and merge newer information into this summary instead of copying it forward.',
  '',
].join('\n');

it('accepts one native compaction of a contiguous span only during its open transaction', () => {
  const { agent, session } = setup();
  const [system, first, second, third] = session.deriveMessages();
  if (!system || !first || !second || !third) throw new Error('Missing compaction input');
  const last = { role: 'user' as const, content: [{ type: 'text' as const, text: instruction }] };
  const call: GenerateOptions = { ...route, sessionId: session.id, purpose: 'compaction', maxTokens: 1024,
    messages: [system, second, third, last], toolHistory: session.toolHistory(), tools: session.requestHeader()?.tools };
  const transaction = { turn: null, compactionId: CompactionId('compact') };
  expect(matchesNativeAuxiliary(agent, call)).toBe(false);
  session.append('compaction/start', transaction);
  expect(matchesNativeAuxiliary(agent, call)).toBe(true);
  expect(matchesNativeAuxiliary(agent, markAgentLoopRequest({ ...call }))).toBe(false);
  for (const edit of [{ system: 'extra' }, { toolHistory: undefined }, { tools: [] }, { model: 'elsewhere' },
    { messages: [system, first, third, last] }, { messages: [first, last] },
    { messages: [system, first, { role: 'user' as const, content: [{ type: 'text' as const, text: `${instruction}!` }] }] }]) {
    expect(matchesNativeAuxiliary(agent, { ...call, ...edit })).toBe(false);
  }
  session.append('compaction/end', transaction);
  expect(matchesNativeAuxiliary(agent, call)).toBe(false);
  session.append('compaction/start', { turn: null, compactionId: CompactionId('new') });
  expect(matchesNativeAuxiliary(agent, call, true)).toBe(true);
  expect(matchesNativeAuxiliary(agent, call)).toBe(false);
});
