import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage, markAgentLoopRequest, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset, type SessionHeader } from '@deepseek-ai/dsh-session';
import { describe, expect, it, vi } from 'vitest';
import { BOT_NOT_ATTACHED, MemoryAdmission } from '../../src/host/memory/admission.js';
import type { MemoryKernel } from '../../src/host/memory/op-log.js';
import { fixture as nativeFixture, input } from './fixtures.js';
import { v2Fixture } from './v2-fixtures.js';

const id = SessionId('native-root');
const userInput = () => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello?' }] });
type Listener = (request: GenerateOptions, next: () => AsyncIterable<StreamChunk>) => AsyncIterable<StreamChunk>;

function fixture(header: Partial<SessionHeader> = {}, forgotten = ['forgotten-memory']) {
  const session = Session.create(id, [], { id, version: 4, createdAt: 1, isSeeded: false, agentPreset: 'standard', ...header }, SessionLogOffset(0));
  const agentCtx = { effect: (setup: () => () => void) => setup(), on: () => () => {}, tools: { guard: () => () => {} } };
  const agent = { id, session, ctx: agentCtx, inbox: { nextStep: [], nextTurn: [] } } as unknown as Agent;
  const state = { live: true, preset: 'standard', bound: [] as string[], blocked: false, epoch: 1 };
  const tables = new Map<string, Map<string, unknown>>();
  function table(name: string) {
    let rows = tables.get(name);
    if (!rows) { rows = new Map(); tables.set(name, rows); }
    return rows;
  }
  const targets = ['forgotten-memory'];
  const job = { id: 'deletion', targets, epoch: 1, revision: 2, choice: 'stop', phase: 'verified', sessionIds: ['other-bot'] };
  const barrier = { id: job.id, targets, epoch: 1, state: 'verified', scope: 'private', affectedSessionIds: [] };
  const old = { memoryId: targets[0], versionId: 'old-version', scope: 'private', ownerBotKey: { botId: 'other', botCreatedAt: 1 } };
  table('ops').set('old-save', { kind: 'accept', seq: 1, versions: [old] });
  table('ops').set(job.id, { opId: job.id, kind: 'forget', seq: 3, subjectIds: targets, versions: [], forgetEpoch: 1 });
  table('forget_jobs').set(job.id, job);
  table('barriers').set(job.id, barrier);
  const kernel = {
    get epoch() { return state.epoch; }, listeners: new Set(), get blocked() { return state.blocked; },
    snapshot: { forgotten: new Set(forgotten), versions: new Map() },
    assertReadable() {}, assertOwnership() {}, domain: { table },
    serial: (fn: () => unknown) => fn(),
  } as unknown as MemoryKernel;
  const listeners = new Map<string, Listener>();
  const services: Record<string, unknown> = {
    agents: { get: (key: string) => state.live && key === id ? agent : undefined },
    agentPresets: { composedPreset: () => state.preset },
    dshBots: { mainSessions: { boundSessionIds: () => state.bound } },
  };
  const ctx = {
    effect: (fn: () => unknown) => fn(),
    on: (event: string, listener: Listener) => { listeners.set(event, listener); return () => listeners.delete(event); },
    get: (name: string) => services[name],
  } as unknown as Context;
  const admission = new MemoryAdmission(ctx);
  const adapter = vi.fn(async function* (): AsyncIterable<StreamChunk> { yield { type: 'finish', reason: { kind: 'stop' } }; });
  function input() {
    session.append('turn/start', { turn: 1 });
    session.append('user/message', userInput(), { surfaceOp: 'append' });
  }
  function request(patch: Partial<GenerateOptions> = {}, native = true) {
    const options = Object.freeze({ provider: 'mock', model: 'mock', sessionId: id,
      messages: session.deriveMessages(), toolHistory: session.toolHistory(), ...patch });
    return native ? markAgentLoopRequest(options) : options;
  }
  function prepare(options: GenerateOptions) {
    const listener = listeners.get('llm/stream');
    if (!listener) throw new Error('Missing final admission listener');
    const stream = listener(options, adapter);
    return async () => { for await (const _chunk of stream) { /* drain the lazy stream */ } };
  }
  const dispatch = (options: GenerateOptions) => prepare(options)();
  async function rejected(options = request()) {
    await expect(dispatch(options)).rejects.toThrow(/memory admission|stale memory|not connected to its Bot/i);
    expect(adapter).not.toHaveBeenCalled();
  }
  return { admission, adapter, agent, kernel, state, session, job, barrier, old, input, table, request, prepare, dispatch, rejected };
}

describe('ordinary native session admission after a Bot memory has been forgotten', () => {
  it.each([false, true])('allows the live standard root, including a blank-session preset switch: %s', async switched => {
    const f = fixture(); f.admission.start(f.kernel);
    if (switched) {
      f.session.append('agent-preset/selected', { agentPreset: 'bot-Scout' });
      f.session.append('agent-preset/selected', { agentPreset: 'standard' });
    }
    f.input();
    await f.dispatch(f.request());
    expect(f.adapter).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['original Bot preset', { agentPreset: 'bot-removed' }],
    ['group root', { agentPreset: 'dsh-bot-group-root' }],
    ['fork parent', { parentSession: SessionId('parent') }],
    ['inherited history', { isSeeded: true }],
    ['subagent', { origin: 'subagent' as const }],
    ['delegated child', { delegationDepth: 1 }],
  ] as const)('keeps %s closed', async (_name, header) => {
    const f = fixture(header); f.admission.start(f.kernel); f.input(); await f.rejected();
  });

  it('requires a live Agent and current unrelated preset even when the original preset was standard', async () => {
    const f = fixture(); f.admission.start(f.kernel); f.input();
    f.state.live = false;
    await f.rejected();
    f.state.live = true;
    f.state.preset = 'bot-Scout';
    await f.rejected();
  });

  it('rejects a direct request with the same fields, a missing session ID, or a stale model-facing surface', async () => {
    const f = fixture(); f.admission.start(f.kernel); f.input();
    await f.rejected(f.request({}, false));
    await f.rejected(f.request({ sessionId: undefined }));
    await f.rejected(f.request({ messages: [] }));
    await f.rejected(f.request({ toolHistory: undefined }));
  });

  it('honors a main-session binding even when the Bot no longer appears in the current preset', async () => {
    const f = fixture(); f.admission.start(f.kernel); f.input();
    f.state.bound.push(id);
    await f.rejected();
  });

  it.each([
    ['receipts', 'read-1', { sessionId: id, state: 'read', versionIds: [] }],
    ['forget_jobs', 'job-1', { sessionIds: [id], phase: 'verified' }],
    ['barriers', 'barrier-1', { affectedSessionIds: [id], state: 'verified' }],
    ['flow_sessions', id, { sessionId: id, label: { sourceVersions: [] } }],
  ] as const)('preserves durable ownership evidence from %s', async (name, key, row) => {
    const f = fixture(); f.admission.start(f.kernel); f.input();
    f.table(name).set(key, row);
    await f.rejected();
  });

  it('allows an unrelated native root while a private Bot deletion remains stopped', async () => {
    const f = fixture(); f.admission.start(f.kernel); f.input();
    const job = { ...f.job, phase: 'stopped' };
    const barrier = { ...f.barrier, state: 'blocked' };
    f.table('forget_jobs').set(job.id, job);
    f.table('barriers').set(job.id, barrier);
    f.state.blocked = true;
    await f.dispatch(f.request());
    expect(f.adapter).toHaveBeenCalledTimes(1);

    f.adapter.mockClear();
    f.table('forget_jobs').set(job.id, { ...job, sessionIds: [id] });
    await f.rejected();
    f.table('forget_jobs').set(job.id, job);
    f.table('barriers').set(job.id, { ...barrier, affectedSessionIds: [id] });
    await f.rejected();
    f.table('barriers').set(job.id, { ...barrier, scope: 'shared' });
    await f.rejected();
    f.table('barriers').delete(job.id);
    await f.rejected();
    f.table('barriers').set(job.id, barrier);
    // Older releases also stamped 'private' on barriers for forgotten shared memories.
    f.table('ops').set('old-save', { kind: 'accept', seq: 1, versions: [{ ...f.old, scope: 'shared' }] });
    await f.rejected();
    f.table('ops').delete('old-save');
    await f.rejected();
  });

  it('refuses a previous epoch when the native stream is first iterated', async () => {
    const f = fixture(); f.admission.start(f.kernel); f.input();
    const dispatch = f.prepare(f.request());
    f.state.epoch++;
    await expect(dispatch()).rejects.toThrow(/memory admission|stale memory/i);
    expect(f.adapter).not.toHaveBeenCalled();
  });

  it.each([false, true])('releases an exited blank Bot guard only without receipts: prior read=%s', async read => {
    const f = fixture(); f.admission.start(f.kernel);
    f.state.preset = 'bot-Scout';
    f.admission.protect(f.agent);
    if (read) f.table('receipts').set('read', { sessionId: id, state: 'read', versionIds: [] });
    f.state.preset = 'standard';
    await f.admission.releaseBlank(f.agent);
    expect(f.admission.sessions().includes(f.agent)).toBe(read);
    if (!read) {
      f.input();
      await f.dispatch(f.request());
      expect(f.adapter).toHaveBeenCalledTimes(1);
    }
  });

  it('keeps the startup and shutdown barriers intact', async () => {
    const f = fixture(); f.input();
    await f.rejected();
    f.admission.start(f.kernel);
    await f.admission.close();
    await f.rejected();
  });

  it('restores an already loaded workspace child as archive-only when a new Host activation starts', async () => {
    const f = fixture({ parentSession: SessionId('old-parent'), origin: 'subagent', delegationDepth: 1 }, []);
    f.table('workspace_children').set(id, { parentId: 'old-parent', childCreatedAt: 1, callId: 'old-call' });
    f.admission.start(f.kernel);
    expect(f.admission.sessions()).toContain(f.agent);
    expect(f.admission.offersToolDuringCleanup(f.agent, 'read')).toBe(false);
    expect(() => f.admission.assertToolAllowed({ agent: f.agent, callId: 'new-call', name: 'read' })).toThrow(/expired/);
    f.input(); await f.rejected();
  });
});

it('keeps a pending user input once and explains a detached Bot after the original memory domain closes', async () => {
  const native = await nativeFixture(), memory = await v2Fixture();
  try {
    const bot = await native.harness.create(SessionId('retained-main'), { provider: 'dp-fixture', model: 'mock' });
    const admission = new MemoryAdmission(native.ctx);
    const old = memory.kernel;
    admission.start(old);
    admission.protect(bot);
    await admission.close();
    await memory.reopen();
    expect(old.stopped).toBe(true);
    const human = input('follow up after reload');
    bot.followup(human);
    await bot.whenIdle();
    expect(bot.inbox.nextTurn.map(m => m.id)).toEqual([human.id]);
    expect(bot.inbox.nextStep).toHaveLength(0);
    expect(native.adapter.requests).toHaveLength(0);
    const events = bot.session.snapshotEvents();
    expect(events.filter(e => e.type === 'user/message')).toHaveLength(0);
    const end = events.findLast(e => e.type === 'turn/end');
    expect(JSON.stringify(end)).toContain(JSON.stringify(BOT_NOT_ATTACHED).slice(1, -1));
    expect(old.blocked).toBe(true);
  } finally { await native.close(); await memory.close(); }
});

it('keeps another live Bot guarded while an ordinary Agent sends after same-process Bot memory deletion', async () => {
  const native = await nativeFixture(), memory = await v2Fixture();
  try {
    const model = { provider: 'dp-fixture', model: 'mock' };
    const plainMeta = { cwd: native.root, agentPreset: 'standard' };
    const plain = await native.harness.create(id, model, plainMeta);
    const bot = await native.harness.create(SessionId('protected-bot'), model);
    native.ctx.provide('agentPresets', { composedPreset: () => 'standard' } as unknown as Context['agentPresets']);
    native.ctx.provide('dshBots', { mainSessions: { boundSessionIds: () => [bot.session.id] } } as unknown as Context['dshBots']);
    const admission = new MemoryAdmission(native.ctx);
    admission.start(memory.kernel); admission.protect(bot);
    const row = await memory.alpha.save({ content: 'private text for deletion' });
    expect(await memory.store.removeByBot('alpha')).toBe(1);
    const jobs = [...memory.kernel.domain.table('forget_jobs').entries()];
    expect(jobs.map(([, job]) => [job.targets, job.choice, job.phase])).toEqual([[[row.id], 'stop', 'stopped']]);
    expect(memory.kernel.blocked).toBe(true);

    const human = input('protected Bot input');
    bot.followup(human); await bot.whenIdle();
    expect(bot.inbox.nextTurn.map(message => message.id)).toContain(human.id);
    const call = await native.ctx.llm.prepareCall(model);
    await expect(async () => { for await (const _ of call.stream({ ...call.config, messages: [] })) {} }).rejects.toThrow(/memory admission/i);
    expect(native.adapter.requests).toHaveLength(0);
    plain.followup(input('hello?')); await plain.whenIdle();
    expect(native.adapter.requests.map(request => request.sessionId)).toEqual([id]);
    await admission.close();
  } finally { await native.close(); await memory.close(); }
});
