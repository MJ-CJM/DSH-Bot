import type { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset, type SessionHeader } from '@deepseek-ai/dsh-session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readMainActivity } from '../../src/host/groups/recall-sessions.js';
import { guestActivity } from '../../src/host/groups/guest-activity.js';

const id = SessionId('private-main');
const binding = { sessionId: id, botCreatedAt: 12, presetId: 'bot-alpha' };
const budget = { maxSessionEvents: 500, maxSessionBytes: 50000 };
const header: SessionHeader = { version: 4, createdAt: 15, id, isSeeded: false, agentPreset: binding.presetId };
const secret = 'PRIVATE /home/person/project token=never-return-this';
const content = [{ type: 'text' as const, text: secret }];
const model = { provider: 'fixture', model: 'private-model' };

function fixture(patch: Partial<SessionHeader> = {}, cold = false) {
  const session = Session.create(id, [], { ...header, ...patch }, SessionLogOffset(0));
  const workspaceRegistry = { archivedSessionIds: [] as SessionId[] };
  const close = vi.fn(), read = vi.fn(async () => ({ events: session.snapshotEvents() }));
  const open = vi.fn(async () => ({ id, header: session.header, inheritedEventCount: SessionLogOffset(0), read, close }));
  const services: Record<string, unknown> = {
    sessions: { get: () => cold ? undefined : session }, workspaceRegistry,
    sessionPersistence: { stat: async () => ({ header: session.header, eventCount: session.seq, sizeBytes: 2048 }), open },
  };
  const ctx = { get: (name: string) => services[name] } as unknown as Context;
  const query = (signal = new AbortController().signal, limits = budget) => readMainActivity(ctx, binding, limits, signal);
  let turn = 0;
  function add(options: {
    tools?: string[]; source?: UserMessage['source']; interrupted?: true; reason?: 'blocked' | 'completed';
    error?: boolean; empty?: boolean; omitCall?: boolean; toolError?: boolean; ambient?: boolean;
  } = {}) {
    turn++;
    let step = 1;
    session.append('turn/start', { turn });
    session.append('step/start', { turn, step });
    const input = session.append('user/message', createUserMessage({ source: options.source ?? { kind: 'user' }, content }),
      { surfaceOp: 'append' });
    if (options.ambient) for (const kind of ['agent-instructions', 'runtime-context', 'skill-catalog', 'time-context'])
      session.append('user/message', createUserMessage({ source: { kind } as UserMessage['source'], content }), { surfaceOp: 'append' });
    for (const name of options.tools ?? []) {
      const callId = ToolCallId(`private-${turn}-${step}`);
      const block = { type: 'tool-call' as const, id: callId, name, arguments: JSON.stringify({ path: secret }) };
      session.append('assistant/message', { turn, step, stream: [], message: createAssistantMessage({ source: model, content: [block] }) },
        { surfaceOp: 'append' });
      if (!options.omitCall) {
        const call = session.append('tool/call', { turn, step, callId, name, arguments: block.arguments });
        const message = createToolResultMessage({ callId, content, isError: !!options.toolError });
        session.append('tool/result', { turn, step, message }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
      }
      session.append('step/end', { turn, step });
      session.append('step/start', { turn, step: ++step });
    }
    const answer = session.append('assistant/message', { turn, step, stream: [], ...(options.interrupted && { interrupted: true }),
      message: createAssistantMessage({ source: model, content: options.empty ? [] : content }) }, { surfaceOp: 'append' });
    session.append('step/end', { turn, step });
    const end = session.append('turn/end', { turn, reason: options.error ? { kind: 'error', error: { message: secret, code: 'UNKNOWN' } }
      : { kind: options.reason ?? 'completed' } });
    return { input, answer, at: end.time };
  }
  return { ctx, session, services, add, query, open, close, read, workspaceRegistry };
}

describe('private main activity projection', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['verified', 'no evidence', 'changed owner', 'withdrawn', 'rebound during transfer'] as const)(
    'checks durable legacy inbox evidence without activating a private main (%s)', async scenario => {
      const f = fixture({ cwd: '/before' }, true);
      const bot = { botId: 'alpha', botCreatedAt: binding.botCreatedAt };
      const input = createUserMessage({ source: { kind: 'working-directory' },
        content: [{ type: 'text', text: 'The working directory changed from "/before" to "/after".' }] });
      if (scenario !== 'no evidence') {
        f.session.append('workspace-root/change' as 'working-directory/change', { cwd: '/after' });
        f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [input] });
        f.session.append('turn/start', { turn: 0 });
        f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] });
        f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [input] });
        f.session.append('turn/end', { turn: 0, reason: { kind: 'blocked' } });
      }
      f.add({ tools: ['read'] });
      const label = { readers: [], originTrust: 'candidate', sourceVersions: [], restrictions: ['no-egress'], grants: [] };
      const tables: Record<string, Map<string, unknown>> = {
        flow_sessions: new Map([[id, { label }]]),
        receipts: new Map([['proof', { state: 'read', sessionId: id, epoch: 1, versionIds: [] }]]),
        forget_jobs: new Map([['job', { targets: ['gone'], choice: 'stop', phase: 'stopped', epoch: 1 }]]),
        ops: new Map([['job', { opId: 'job', kind: 'forget', subjectIds: ['gone'], forgetEpoch: 1, versions: [
          { memoryId: 'gone', scope: 'private', ownerBotKey: scenario === 'withdrawn' ? bot : { botId: 'other' }, sourceRefs: [] },
        ] }]]),
        barriers: new Map([['job', { targets: ['gone'], scope: 'private', state: 'blocked', epoch: 1, affectedSessionIds: [] }]]),
      };
      const kernel = { assertReadable() {}, assertOwnership() {}, domain: { table: (key: string) => tables[key] ?? new Map() },
        blocked: true, snapshot: { forgotten: new Set(['gone']), retired: new Set() }, epoch: 1, policyRevision: 1 };
      const bound = { sessionId: id };
      const inherit = vi.fn(async () => { if (scenario === 'rebound during transfer') bound.sessionId = SessionId('other'); });
      const registry = {
        memoryKernel: kernel, memoryAdmission: {}, config: { presetIdPrefix: 'bot-', groupRecall: { ...budget, timeoutMs: 5000 } },
        memoryOutlets: { kernel, inherit, label: () => label },
        mainSessions: { boundMainSnapshot: () => bound },
        botSnapshot: () => ({ updatedAt: 4, memory: { enabled: true }, tools: { deny: [] } }),
      };
      const resolveAgent = vi.fn();
      Object.assign(f.services, { dshBots: registry, agents: new Map(), sessionController: { resolveAgent } });
      const state = { ctx: f.ctx, registry, cancelledTurns: new Set() };
      const delivery = { ordinal: 0, bot: scenario === 'changed owner' ? { ...bot, botId: 'beta' } : bot,
        botRevision: 4, presetId: binding.presetId };
      const result = guestActivity(state as unknown as Parameters<typeof guestActivity>[0],
        delivery as Parameters<typeof guestActivity>[1], 'child', 'root', new AbortController().signal);
      if (scenario === 'verified') {
        const projection = await result;
        expect(projection).toContain('"activities":["read"]');
        expect(projection).not.toContain(secret);
        expect(inherit).toHaveBeenCalledOnce();
      } else if (scenario === 'rebound during transfer') await expect(result).rejects.toThrow('Private activity scope changed');
      else {
        await expect(result).resolves.toBeUndefined();
        expect(inherit).not.toHaveBeenCalled();
      }
      expect(resolveAgent).not.toHaveBeenCalled();
      expect(f.close).toHaveBeenCalledTimes(f.open.mock.calls.length);
    });

  it('does not hand activity to the model if its main session is archived while narrowing the worker', async () => {
    const f = fixture();
    f.add();
    const bot = { botId: 'alpha', botCreatedAt: binding.botCreatedAt };
    const kernel = { assertReadable() {}, assertOwnership() {}, domain: { table: () => new Map() } };
    const inherit = vi.fn(async () => { f.workspaceRegistry.archivedSessionIds.push(id); });
    const registry = {
      memoryKernel: kernel, memoryAdmission: {}, config: { groupRecall: { ...budget, timeoutMs: 5000 } },
      memoryOutlets: { kernel, inherit, label: () => ({ readers: [bot], grants: [], restrictions: [], sourceVersions: [] }) },
      mainSessions: { boundMainSnapshot: () => binding },
      botSnapshot: () => ({ updatedAt: 4, memory: { enabled: true }, tools: { deny: [] } }),
    };
    const state = { ctx: f.ctx, registry, cancelledTurns: new Set() };
    const delivery = { ordinal: 0, bot, botRevision: 4, presetId: binding.presetId };
    await expect(guestActivity(state as unknown as Parameters<typeof guestActivity>[0],
      delivery as Parameters<typeof guestActivity>[1], 'child', 'root', new AbortController().signal))
      .rejects.toThrow('Private activity scope changed');
    expect(inherit).toHaveBeenCalledOnce();
  });

  it.each([false, true])('returns only the latest three completed human turns and closed categories (cold %s)', async cold => {
    const f = fixture({}, cold);
    f.add({ tools: ['write'] });
    const first = f.add({ tools: ['read', 'read_image', 'glob', 'grep'] });
    const second = f.add();
    const third = f.add({ tools: ['bash', 'apply_patch', 'subagent', `mcp__${secret}`, 'constructor'], toolError: true });
    f.session.append('turn/start', { turn: 5 });
    expect(await f.query()).toEqual([
      { at: third.at, activities: ['command', 'edit', 'delegate'] },
      { at: second.at, activities: ['conversation'] },
      { at: first.at, activities: ['read', 'search'] },
    ]);
    if (cold) expect(f.open).toHaveBeenCalledWith(id, 'read', expect.anything());
    else expect(f.open).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledTimes(cold ? 1 : 0);
  });

  it('never recovers replaced history or includes unsuccessful, interrupted, synthetic or tool-proposal-only turns', async () => {
    const f = fixture();
    const { input, answer } = f.add();
    f.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content }), {
      surfaceOp: { op: 'replace', startSeq: input.seq, endSeq: answer.seq }, sourceEventSeqs: [input.seq, answer.seq],
    });
    f.add({ reason: 'blocked' });
    f.add({ error: true });
    f.add({ interrupted: true });
    f.add({ empty: true });
    f.add({ source: { kind: 'time-context' } as unknown as UserMessage['source'] });
    f.add({ source: { kind: 'dsh-bot-message' } as UserMessage['source'] });
    f.add({ source: { kind: 'user', group: 'private' } as UserMessage['source'] });
    f.add({ tools: ['write'], omitCall: true });
    expect(await f.query()).toEqual([]);
  });

  it('recognizes desktop and web RPC inputs without treating a group upload as a private user turn', async () => {
    const f = fixture({}, true);
    const source = { kind: 'user' as const, rpcId: 'fixture', clientTimeZone: 'America/Los_Angeles' };
    const { at } = f.add({ source, tools: ['read'] });
    const web = f.add({ source: { kind: 'user', rpcId: 'web' } as UserMessage['source'], ambient: true });
    f.add({ source: { ...source, turnId: source.rpcId, group: 'other' } as UserMessage['source'] });
    expect(await readMainActivity(f.ctx, binding, undefined, new AbortController().signal)).toEqual([]);
    expect(f.open).not.toHaveBeenCalled();
    expect(await f.query()).toEqual([{ at: web.at, activities: ['conversation'] }, { at, activities: ['read'] }]);
  });

  it.each([false, true])('retains the latest earlier action only when three chats would hide it (earlier action %s)', async earlier => {
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => ++now);
    const f = fixture();
    if (earlier) f.add({ tools: ['read'] });
    const action = f.add({ tools: earlier ? ['bash'] : [] });
    f.add({ tools: ['edit'], reason: 'blocked' });
    f.add();
    const third = f.add(), second = f.add(), first = f.add();
    expect(await f.query()).toEqual([
      { at: first.at, activities: ['conversation'] },
      { at: second.at, activities: ['conversation'] },
      earlier ? { at: action.at, activities: ['command'] } : { at: third.at, activities: ['conversation'] },
    ]);
  });

  it.each<Partial<SessionHeader>>([
    { agentPreset: 'bot-other' }, { createdAt: 11 }, { parentSession: SessionId('parent') },
    { origin: 'subagent' }, { delegationDepth: 1 }, { isSeeded: true },
  ])('rejects a different generation, preset, child or inherited session %j', async patch => {
    const f = fixture(patch);
    await expect(f.query()).rejects.toThrow('identity');
  });

  it('rejects historical preset switches even after a switch back, and checks archive status after close', async () => {
    const live = fixture();
    live.add();
    live.session.append('agent-preset/selected', { agentPreset: 'standard' });
    live.session.append('agent-preset/selected', { agentPreset: binding.presetId });
    expect(await live.query()).toEqual([]);
    const cold = fixture({}, true);
    cold.add();
    cold.close.mockImplementation(() => { cold.workspaceRegistry.archivedSessionIds.push(id); });
    expect(await cold.query()).toEqual([]);
    expect(await cold.query()).toEqual([]);
    expect(cold.open).toHaveBeenCalledOnce();
  });

  it('respects cancellation and read limits before opening a cold session', async () => {
    const f = fixture({}, true);
    f.add();
    await expect(f.query(AbortSignal.abort())).rejects.toThrow();
    for (const limits of [{ ...budget, maxSessionEvents: 1 }, { ...budget, maxSessionBytes: 1 }])
      await expect(f.query(undefined, limits)).rejects.toThrow('budget');
    expect(f.open).not.toHaveBeenCalled();
  });

  it('does not treat a new archive with the same preset and session ID as the preflighted one', async () => {
    const f = fixture({}, true);
    f.add();
    f.open.mockResolvedValueOnce({ id, header: { ...header, createdAt: 16 }, inheritedEventCount: SessionLogOffset(0),
      close: f.close, read: f.read });
    await expect(f.query()).rejects.toThrow('identity');
    expect(f.read).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledOnce();
  });
});
