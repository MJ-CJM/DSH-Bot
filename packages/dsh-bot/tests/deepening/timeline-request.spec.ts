import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, markAgentLoopRequest, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import { appendPluginRecord, Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { describe, expect, it } from 'vitest';
import { removalNotice } from '../../src/host/memory/history.js';
import { TimelineRequests } from '../../src/host/memory/timeline-request.js';

const reportId = 'report-1234567890abcdef';
const row = { start: new Date(0).toISOString(), end: new Date(10).toISOString(), summary: { progress: ['confirmed'] } };
const record = appendPluginRecord as (session: Session, type: string, data: unknown) => unknown;
function setup() {
  const sessionId = SessionId('timeline');
  const session = Session.create(sessionId, [], { id: sessionId, version: 4, createdAt: 1, isSeeded: false }, SessionLogOffset(0));
  const agent = { session } as Agent;
  session.append('turn/start', { turn: 1 });
  session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'verify' }] }), { surfaceOp: 'append' });
  const gate = new TimelineRequests();
  const route = { sessionId, provider: 'local', model: 'fixture' };
  const prefix = session.deriveMessages();
  const contextSeq = session.seq - 1;
  const loop = markAgentLoopRequest({ ...route, messages: prefix, toolHistory: session.toolHistory() });
  gate.admitted(agent, loop, 4, contextSeq);
  const controller = new AbortController();
  function complete(id: string, level = 0, children: string[] = []) {
    record(session, 'plugin:timeline/report', { version: 1, sessionId, report: {
      id, level, policy: 'test', children, contextSeq, start: 0, end: 10, summary: row.summary,
    } });
  }
  function report(kind: 'base' | 'repair' | 'rollup' = 'base', patch: Record<string, unknown> = {}, rows = [row], model = route.model) {
    const text = kind === 'repair' ? 'Repair the draft' : kind === 'rollup'
      ? 'Combine reports\n' + JSON.stringify(rows) : 'Write a Timeline report';
    const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text }] }];
    const request = { ...route, model, purpose: 'timeline-report', messages, maxTokens: 4096,
      ...(kind === 'base' ? {} : { system: 'Summary style' }) };
    const input = kind === 'base' ? prefix : [];
    record(session, 'plugin:timeline/request', { version: 1, id: reportId, sessionId, prefixLength: input.length, contextSeq, request, ...patch });
    return { ...request, messages: [...input, ...messages], signal: controller.signal } as GenerateOptions;
  }
  return { session, agent, gate, loop, controller, report, complete, contextSeq };
}

describe('independent native Timeline request', () => {
  it('matches the authorized prefix plus the exact recorded suffix once, even with later appended activity', () => {
    const f = setup(), call = f.report();
    f.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    expect(f.gate.matches(f.agent, call, 4, false)).toBe(true);
    expect(f.gate.matches(f.agent, call, 4, true)).toBe(true);
    expect(f.gate.matches(f.agent, call, 4, true)).toBe(false);
    expect(f.gate.matches(f.agent, f.report('repair'), 4, true)).toBe(true);
    expect(f.gate.matches(f.agent, f.report('repair'), 4, true)).toBe(false);
  });

  it('accepts a rollup of current reports, not a summary preceding a history erasure', () => {
    const f = setup();
    expect(f.gate.matches(f.agent, f.report('rollup'), 4, true)).toBe(false);
    f.complete('other');
    expect(f.gate.matches(f.agent, f.report('rollup'), 4, true)).toBe(true);
    f.session.append('user/message', removalNotice(), { surfaceOp: 'append' });
    expect(f.gate.matches(f.agent, f.report('base', { id: 'report-0000000000000000' }), 4, true)).toBe(false);
  });

  it('finishes a rollup logged before the next loop step without reopening its old snapshot', () => {
    const f = setup();
    f.complete('prior');
    const pending = f.report('rollup');
    f.session.append('user/message', createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: 'next step' }] }), { surfaceOp: 'append' });
    const next = markAgentLoopRequest({ ...f.loop, messages: f.session.deriveMessages() });
    f.gate.admitted(f.agent, next, 4, f.session.seq - 1);
    expect(f.gate.matches(f.agent, pending, 4, true)).toBe(true);
    expect(f.gate.matches(f.agent, f.report('repair'), 4, true)).toBe(true);
    expect(f.gate.matches(f.agent, f.report('rollup', { id: 'report-1111111111111111' }), 4, true)).toBe(false);
  });

  it('binds slow multi-level rollups to the admitted check across multiple new steps', () => {
    const f = setup(), nextId = 'report-2222222222222222', lastId = 'report-3333333333333333';
    expect(f.gate.matches(f.agent, f.report(), 4, true)).toBe(true);
    for (let i = 0; i < 5; i++) {
      f.session.append('user/message', createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'text', text: String(i) }] }), { surfaceOp: 'append' });
      f.gate.admitted(f.agent, markAgentLoopRequest({ ...f.loop, messages: f.session.deriveMessages() }), 4, f.session.seq - 1);
    }
    expect(f.gate.matches(f.agent, f.report('repair'), 4, true)).toBe(true);
    expect(f.gate.matches(f.agent, f.report('rollup', { id: nextId }), 4, true)).toBe(false);
    f.complete(reportId);
    const changed = [{ ...row, summary: { progress: ['unrelated'] } }];
    expect(f.gate.matches(f.agent, f.report('rollup', { id: nextId }, changed), 4, true)).toBe(false);
    expect(f.gate.matches(f.agent, f.report('rollup', { id: nextId }, [row], 'other'), 4, true)).toBe(false);
    Object.assign(f.agent, { model: { current: () => ({ provider: 'local', model: 'other' }) } });
    const call = f.report('rollup', { id: nextId }, [row], 'other');
    expect(f.gate.matches(f.agent, call, 4, false)).toBe(true);
    expect(f.gate.matches(f.agent, call, 4, true)).toBe(true);
    expect(f.gate.matches(f.agent, call, 4, true)).toBe(false);
    f.complete(nextId, 1, [reportId]);
    expect(f.gate.matches(f.agent, f.report('rollup', { id: lastId }, [row], 'other'), 4, true)).toBe(true);
    expect(f.gate.matches(f.agent, f.report('repair', { id: lastId }, [row], 'other'), 5, true)).toBe(false);
  });

  it('does not infer permission from a purpose, a second agent, or an old report record', () => {
    const f = setup(), call = f.report();
    expect(new TimelineRequests().matches(f.agent, call, 4, true)).toBe(false);
    expect(f.gate.matches({ session: f.session } as Agent, call, 4, true)).toBe(false);
    expect(f.gate.matches(f.agent, call, 5, true)).toBe(false);
    record(f.session, 'plugin:timeline/failure', { id: reportId });
    expect(f.gate.matches(f.agent, call, 4, true)).toBe(false);
  });

  it.each([{ contextSeq: 0 }, { prefixLength: 0 }, { sessionId: 'another' }, { request: {} }, { version: 2 }])(
    'rejects mismatched evidence %o', patch => {
      const f = setup();
      expect(f.gate.matches(f.agent, f.report('base', patch), 4, true)).toBe(false);
    },
  );

  it('revalidates the envelope, cancellation and visible history before dispatch', () => {
    const f = setup(), call = f.report();
    for (const patch of [{ messages: [call.messages.at(-1), call.messages.at(-1)] },
      { messages: [...call.messages.slice(0, -1), call.messages[0]] }, { tools: [] }, { toolHistory: {} },
      { system: 'extra' }, { model: 'other' }, { provider: 'remote' }, { maxTokens: 5 }]) {
      expect(f.gate.matches(f.agent, { ...call, ...patch } as GenerateOptions, 4, true)).toBe(false);
    }
    expect(f.gate.matches(f.agent, call, 4, false)).toBe(true);
    f.controller.abort();
    expect(f.gate.matches(f.agent, call, 4, true)).toBe(false);
  });
});
