import { engines, type GroupEngines } from '../src/host/groups/engines.js';
import { flowFixture } from './deepening/managed-flow-fixture.js';
import { executeRootSetup } from '../src/host/groups/root-guard.js';
import { mkdir } from 'node:fs/promises';
import { need } from '../src/host/common/operations.js';
import { describe, expect, it, vi } from 'vitest';
import { Session, type SessionId } from '@deepseek-ai/dsh-session';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import type { SubagentResult } from '@deepseek-ai/dsh-subagent';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import type { AgentOptions } from '@deepseek-ai/dsh-agent';
import { groupMemberModelSelectionsSchema, groupTurnSchema, groupRecordSchema, groupSetModelSchema } from '../src/shared/groups.js';
import { groupsSpec } from '../src/shared/groups-contract.js';
import { createUserMessage, MessageId, ToolCallId } from '@deepseek-ai/dsh-llm';
import { withIntegrations, alpha, beta } from './integration-support.js';
import { Config } from '../lib/host/registry.js';
import { Groups, groupsDomain } from '../src/host/groups/service.js';
import { groupKey, type GroupRecord } from '../src/shared/groups.js';
import { isOwnedGroupTool, getGroupWorkerBinding } from '../src/host/groups/worker-tool.js';
async function fixture(f: Parameters<Parameters<typeof withIntegrations>[0]>[0], groupRoundTimeoutMs = 1000) {
  const roots = new Map<string, AgentHandle>(); const persisted = new Map<string, AgentHandle>(); const sequence: string[] = [];
  const config = Config({ dataDir: `${f.root}/data`, seedExamples: false, groupRoundTimeoutMs, groupTaskTimeoutMs: groupRoundTimeoutMs });
  Object.assign(f.registry, { config, status: async () => [...f.bots.keys()].map(id => ({ id, presetId: `bot-${id}`, preset: { state: 'ok' } })) });
  const workspaces = new Map<string, { id: string; path: string; sessionIds: SessionId[]; attachSession(id: SessionId): Promise<void> }>();
  const workspaceRegistry = { create: vi.fn(async (path: string) => {
    let workspace = workspaces.get(path);
    if (!workspace) { workspace = { id: `workspace-${workspaces.size}`, path, sessionIds: [], async attachSession(id: SessionId) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id); } }; workspaces.set(path, workspace); }
    return workspace;
  }) };
  f.ctx.provide('workspaceRegistry', workspaceRegistry as never);
  Object.assign(f.registry, { ensureBotsWorkspace: async () => { const workspace = await workspaceRegistry.create(f.root); return { path: workspace.path, workspaceId: workspace.id }; } });
  f.ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'synthetic', model: 'loopback' }) } as typeof f.ctx.agentDefaultModel);
  const resolveCallConfig = vi.fn(async (selection: { provider: string; model: string; reasoningEffort?: string }) => {
    if (selection.reasoningEffort && !['low', 'high'].includes(selection.reasoningEffort)) throw new Error('Unsupported effort');
    return selection;
  });
  f.ctx.provide('llm', { listProviders: () => ['synthetic', 'alternate'].map(id => ({ id, name: id })),
    listModels: async (provider: string) => [{ provider, id: provider === 'synthetic' ? 'loopback' : 'second', name: 'Fixture' }],
    resolveCallConfig } as unknown as typeof f.ctx.llm);
  f.ctx.provide('agentPresets', { register: vi.fn(() => async () => { sequence.push('preset-dispose'); }), mount: vi.fn(async () => {}) } as unknown as typeof f.ctx.agentPresets);
  const create = vi.fn(async ({ sessionId, meta }: { sessionId: SessionId; meta?: { cwd?: string; agentPreset?: string } }) => {
    const session = Session.create(sessionId, undefined, { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false, ...meta });
    let activity = Promise.resolve();
    const agent = { id: sessionId, session, ctx: f.ctx, inbox: { nextTurn: [], nextStep: [] }, whenIdle: vi.fn(() => activity),
      followup: vi.fn((message: import('@deepseek-ai/dsh-llm').UserMessage) => {
        // Native lifecycle service double; real turn/blank/model behavior is verified by groups-workspace-profile.
        activity = (async () => {
          const turn = session.snapshotEvents().filter(event => event.type === 'turn/start').length + 1;
          session.append('turn/start', { turn });
          try {
            expect(await executeRootSetup(agent, [message], turn)).toBe(true);
            session.append('turn/end', { turn, reason: { kind: 'completed' } });
          } catch { session.append('turn/end', { turn, reason: { kind: 'blocked' } }); }
        })();
        void activity.catch(() => {});
      }),
    } as unknown as Agent;
    const h = { agent, dispose: vi.fn(async () => { sequence.push('root-dispose'); roots.delete(sessionId); }) }; roots.set(sessionId, h); persisted.set(sessionId, h); return h;
  });
  const resume = vi.fn(async ({ resumeSessionId }: { resumeSessionId: string }) => { const h = persisted.get(resumeSessionId); if (!h || roots.has(resumeSessionId)) throw new Error('ownership'); roots.set(resumeSessionId, h); return h; });
  f.ctx.provide('agents', { get: (id: string) => roots.get(id)?.agent, create, resume } as unknown as typeof f.ctx.agents);
  const flush = vi.fn(async () => true); f.ctx.provide('sessions', { flush } as unknown as typeof f.ctx.sessions);
  const rename = vi.fn(async ({ title }: { title: string }) => ({ title, renamed: true }));
  f.ctx.provide('sessionController', { rename } as unknown as typeof f.ctx.sessionController);
  const errors: unknown[] = [];
  let behavior: 'success' | 'hold' | 'partial' | 'throw' = 'success';
  const calls: { preset: string; prompt: string; signal: AbortSignal; route?: AgentOptions }[] = [];
  let onStart: ((input: { childId: SessionId; signal: AbortSignal; request: { parent: Agent; agentPreset: string; agentOptions?: AgentOptions; prompt: { text: string }[] } }, index: number) => Promise<SubagentResult>) | undefined;
  const priorInputs = new Map<string, { childId: SessionId; signal: AbortSignal; request: { parent: Agent; agentPreset: string; agentOptions?: AgentOptions; prompt: { text: string }[] } }>();
  const activeChildren = new Map<string, { dispose(): Promise<void> }>();
  const start = vi.fn(async (input: { childId: SessionId; signal: AbortSignal; request: { parent: Agent; agentPreset: string; agentOptions?: AgentOptions; prompt: { text: string }[] } }) => {
    priorInputs.set(input.childId, input);
    if (behavior === 'throw') throw new Error('sensitive-native-error');
    calls.push({ preset: input.request.agentPreset, prompt: input.request.prompt[0]?.text ?? '', signal: input.signal, route: input.request.agentOptions });
    let finish!: (r: SubagentResult) => void;
    const result = new Promise<SubagentResult>(r => { finish = r; });
    if (onStart) void onStart(input, calls.length).then(finish, error => { errors.push(error instanceof Error ? error.stack : error); finish(answer('fixture-error')); });
    else if (behavior !== 'hold') finish({ output: [{ type: 'text', text: `reply-${calls.length}` }], stopReason: behavior === 'partial' ? 'max-tokens' : 'completed' });
    const handle = { childId: input.childId, messageId: MessageId(`accepted-${input.childId}`), result, dispose: vi.fn(async () => { sequence.push('child-dispose'); finish({ output: [], stopReason: 'aborted' }); }) };
    activeChildren.set(input.childId, handle);
    void result.then(() => {
      if (activeChildren.get(input.childId) === handle) activeChildren.delete(input.childId);
    });
    return handle;
  });
  f.ctx.provide('subagents', { drainDescendants: async () => {}, getProvider: () => ({ inheritsParentContext: false, capabilities: { agentPreset: true, agentOptions: true, depthLimit: true } }), startActivation: start,
    interrupt: (id: SessionId) => { void activeChildren.get(id)?.dispose(); },
    sendMessage: async (_parent: Agent, childId: SessionId, content: { text: string }[]) => {
      const prior = need(priorInputs.get(childId));
      const runId = `fixture-${calls.length}` as import('@deepseek-ai/dsh-subagent').SubagentRunId;
      f.ctx.emit('subagent/start', { id: childId, runId, provider: 'spawn', local: true });
      const handle = await start({ ...prior, request: { ...prior.request, prompt: content } });
      void handle.result.then(result => f.ctx.emit('subagent/end', { id: childId, runId, provider: 'spawn', local: true, stopReason: result.stopReason, lastAssistantMessage: result.output }));
      return 'fixture-message';
    },
  } as unknown as typeof f.ctx.subagents);
  let domain = await f.ctx.storageDomain.open(groupsDomain); let groups = new Groups(f.ctx, f.registry, domain, () => {}); await groups.start();
  const createGroup = (op = 'create-1', mode: 'natural' | 'mention' | 'round-robin' = 'natural') => groups.create({ operationId: op, name: 'Same name', members: [alpha, beta], mode, historyConfirmed: true });
  const settle = async (g: GroupRecord) => {
    // Wait for the actual work, including member handoffs, before checking its terminal state.
    await groups.drain(groupKey(g));
    const view = await groups.view(groupKey(g));
    expect(view.turns.every(t => !['running', 'accepted'].includes(t.state))).toBe(true);
    expect(errors).toEqual([]);
    return view;
  };
  const activatePeer = async (input: Parameters<NonNullable<typeof onStart>>[0], scopes: Array<{ dispose(): void }>) => {
    const worker = f.createAgent(input.childId);
    scopes.push(worker.scope);
    worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(),
      isSeeded: false, parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
    Object.assign(worker.value, { inject: vi.fn() });
    await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
    await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
    worker.agent.session.append('turn/start', { turn: 0 });
    worker.agent.session.append('step/start', { turn: 0, step: 0 });
    return worker.agent;
  };
  return { activatePeer, get domain() { return domain; }, setOnStart(fn: NonNullable<typeof onStart>) { onStart = fn; }, get groups() { return groups; }, createGroup, settle, calls, resolveCallConfig, create, resume, flush, rename, roots, workspaces, sequence, start, setBehavior(b: typeof behavior) { behavior = b; },
    async seedUncertain(turnId: string) {
      const t = domain.table('turns').get(turnId); if (!t) throw new Error();
      await domain.table('turns').put(t.id,{...t,state:'running'});
      for (const [id,d] of domain.table('deliveries').entries()) if (d.turnId === turnId) await domain.table('deliveries').put(id,{...d,state:'running'});
    },
    async reopen() { await groups.close(); domain = await f.ctx.storageDomain.open(groupsDomain); groups = new Groups(f.ctx, f.registry, domain, () => {}); await groups.start(); }, close: () => groups.close() };
}
const answer = (text: string): SubagentResult => ({ output: [{ type: 'text', text }], stopReason: 'completed' });
function restoreBlockedInput(session: Session, turn: number, message: ReturnType<typeof createUserMessage>) {
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] });
  session.append('turn/start', { turn });
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
  session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] });
  return session.append('turn/end', { turn, reason: { kind: 'blocked' } });
}
describe('blocked group worker inbox', () => {
  it.each(['natural', 'round-robin', 'cancel'] as const)('settles one %s input without a timeout, replay or second answer', mode => withIntegrations(async f => {
    const s = await fixture(f, 30_000);
    try {
      const g = await s.createGroup('blocked-create', mode === 'cancel' ? 'natural' : mode), key = groupKey(g);
      const request = { operationId: 'blocked', text: 'hello', memberIds: [need((await s.groups.view(key)).members[0]).id], expectedMembershipRevision: 1 };
      const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] });
      const dispose = vi.fn(async () => {});
      let finish!: (value: SubagentResult) => void;
      const result = new Promise<SubagentResult>(resolve => { finish = resolve; });
      let fail!: () => void;
      s.start.mockImplementationOnce(async input => {
        const session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(),
          parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset, isSeeded: false });
        s.roots.set(input.childId, { agent: { id: input.childId, ctx: f.ctx, session } as Agent, dispose });
        restoreBlockedInput(session, 1, createUserMessage({ source: { kind: 'user' }, content: [] }));
        fail = () => f.ctx.emit('session/event', session, restoreBlockedInput(session, 2, message));
        // Also cover a denial before startActivation returns the accepted message id.
        if (mode === 'round-robin') fail();
        return { childId: input.childId, messageId: message.id, result, dispose };
      });
      const turn = await s.groups.send(key, request);
      if (mode !== 'round-robin') {
        await vi.waitFor(async () => expect((await s.groups.view(key)).deliveries[0]?.state).toBe('running'));
        expect(dispose).not.toHaveBeenCalled();
        if (mode === 'cancel') await s.groups.cancel(key, turn.id, need((await s.groups.view(key)).turns[0]).revision);
        fail();
      }
      await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
      finish(answer('too late'));
      await s.groups.send(key, request);
      const failed = await s.settle(g);
      expect(failed.turns.find(t => t.id === turn.id)?.state).toBe(mode === 'cancel' ? 'cancelled' : 'partial');
      expect(failed.deliveries).toMatchObject([mode === 'cancel' ? { state: 'cancelled' } : { state: 'failed', stopReason: 'refusal' }]);
      expect(failed.messages.map(m => m.text)).toEqual(['hello']);
      expect(s.start).toHaveBeenCalledTimes(1);
      await s.groups.send(key, { ...request, operationId: 'again', text: 'next' });
      expect((await s.settle(g)).messages.at(-1)?.text).toBe('reply-1');
    } finally { await s.close(); }
  }));
});
describe('natural groups — real ToolRuntime and persistent JSON, native activation double', () => {
  it('accepts plain text, routes replies exactly and rejects foreign references', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup();
      await s.groups.send(groupKey(g), { operationId: 'plain', text: 'Hello', expectedMembershipRevision: 1 });
      const v = await s.settle(g);
      expect(s.calls.map(c => c.preset)).toEqual(['bot-alpha', 'bot-beta']);
      const botMessage = need(v.messages.find(m => m.speaker?.bot.botId === 'alpha'));
      await s.groups.send(groupKey(g), { operationId: 'reply', text: 'Please expand', replyTo: botMessage.id, expectedMembershipRevision: 1 });
      await s.settle(g);
      expect(s.calls.at(-1)?.preset).toBe('bot-alpha');
      await expect(s.groups.send(groupKey(g), { operationId: 'bad-ref', text: 'x', replyTo: 'foreign', expectedMembershipRevision: 1 })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
    } finally { await s.close(); }
  }));
  it.each(['on-demand', 'saved', 'mention', 'minimum-context'])('owner peer collaboration supports two native request/return cycles (%s)', route => withIntegrations(async f => {
    const s = await fixture(f, 30_000), scopes: Array<{ dispose(): void }> = [];
    try {
      Object.assign(f.registry, { list: async () => [...f.bots.values()] });
      f.registry.config.groupMaxContinuations = 4;
      if (route === 'minimum-context') f.registry.config.groupContextMaxBytes = 1024;
      const g = await s.groups.create({ operationId: 'peers', name: 'Peers', mode: 'natural', onDemand: true,
        members: [beta, alpha], memberRoles: [{ bot: alpha, role: 'forecast' }], historyConfirmed: true });
      const key = groupKey(g), { members } = await s.groups.view(key);
      const a = need(members.find(m => m.bot.botId === 'alpha')).id;
      const b = need(members.find(m => m.bot.botId === 'beta')).id;
      const preferred = route === 'saved' || route === 'mention' ? { kind: 'member' as const, memberId: route === 'saved' ? a : b } : undefined;
      if (preferred) await s.groups.setReplyMode(key, { expectedRevision: g.revision, replyMode: preferred });
      const text = route === 'saved' ? 'Verify the estimate' : route === 'mention' ? '@alpha Verify the estimate' : 'Review the forecast';
      const questions = [text, 'Check the subtotal', 'Subtotal is 42', 'Recheck 42 including tax', 'Total is 45'];
      s.setOnStart(async (input, index) => {
        const agent = await s.activatePeer(input, scopes);
        expect(isOwnedGroupTool(agent, 'group_message')).toBe(true);
        if (index === 2 || index === 4) {
          // Let the sender finish to exercise resumption after both replies.
          await vi.waitFor(async () => expect((await s.groups.view(key)).deliveries.filter(d =>
            d.memberId === a && d.state === 'completed')).toHaveLength(index / 2), { timeout: 3000 });
          return answer(need(questions[index]));
        }
        if (index === 5) return answer('Final total 45');
        expect([1, 3]).toContain(index);
        const result = await agent.ctx.tools.execute({ agent, name: 'group_message',
          arguments: { action: 'send', to: b, kind: 'request', text: need(questions[index]), requestReply: true },
          callId: ToolCallId(`ask-beta-${index}`), signal: new AbortController().signal });
        expect(result.isError, JSON.stringify(result)).toBeFalsy();
        return answer(`Checking estimate ${index}`);
      });
      const turn = await s.groups.sendOwner(key, { operationId: 'two-checks', text, expectedReplyMode: preferred,
        expectedMembershipRevision: g.membershipRevision });
      const v = await s.settle(g);
      expect(turn.orderedMemberIds).toEqual([a]);
      expect(turn.leaderMemberId).toBeUndefined();
      expect(turn.routing?.reason).toBe(route === 'saved' ? 'preference' : route === 'mention' ? 'mention' : 'role-match');
      expect(v.group.replyMode).toEqual(preferred);
      expect(v.turns).toMatchObject([{ state: 'idle', continuationAllowance: 4, automaticExecutions: 4 }]);
      expect(s.calls.map(c => c.preset)).toEqual(['bot-alpha', 'bot-beta', 'bot-alpha', 'bot-beta', 'bot-alpha']);
      expect(v.messages.filter(m => m.authorKind === 'user').map(m => m.text)).toEqual([text]);
      expect(v.messages.filter(m => m.text === 'Final total 45')).toHaveLength(1);
      expect(v.deliveries.filter(d => d.id.startsWith('group-return:'))).toHaveLength(2);
      expect(v.deliveries.some(d => /^group-(?:summary|handoff):/u.test(d.id))).toBe(false);
      expect(s.calls.map(c => JSON.parse(need(c.prompt.split('\n').at(-1))).question)).toEqual(questions);
      for (const { prompt } of s.calls) {
        expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(f.registry.config.groupContextMaxBytes);
        const instructions = prompt.slice(0, prompt.lastIndexOf('\n'));
        expect(instructions).toContain('group_message');
        expect(instructions).toContain('requestReply');
        expect(instructions).not.toMatch(/reply ONLY with one line|Each member can be called once|Do not also call group_message/u);
      }
    } finally { await s.close(); for (const scope of scopes) scope.dispose(); }
  }));
  it('marks the context gap after a replacement without relaying the prior audience’s history', () => withIntegrations(async f => {
    const s = await fixture(f, 30_000), flow = await flowFixture();
    try {
      const gamma = { botId: 'gamma', botCreatedAt: 1 };
      f.bots.set('gamma', { ...need(f.bots.get('alpha')), id: 'gamma', name: 'new-peer' });
      flow.current.set(beta.botId, beta.botCreatedAt);
      flow.current.set('gamma', 1);
      Object.assign(f.registry, flow.registry(), { list: async () => [...f.bots.values()], botSnapshot: (id: string) => f.bots.get(id) });
      const original = await s.createGroup(), key = groupKey(original);
      await s.groups.sendOwner(key, { operationId: 'old', text: '@alpha PREVIOUS_AUDIENCE', expectedMembershipRevision: 1 });
      const prior = await s.settle(original);
      expect(s.calls[0]?.prompt).toContain('"earlierContentOmitted":false');
      const g = await s.groups.edit(key, { name: original.name, mode: original.mode, members: [alpha, gamma],
        expectedRevision: prior.group.revision, expectedMembershipRevision: 1, historyConfirmed: true });
      await s.groups.sendOwner(key, { operationId: 'resume', text: '@alpha 请继续', expectedMembershipRevision: g.membershipRevision });
      const current = await s.settle(g);
      expect(s.calls[1]?.prompt).toContain('"earlierContentOmitted":true');
      expect(s.calls[1]?.prompt).not.toContain('PREVIOUS_AUDIENCE');
      expect(s.calls[1]?.prompt).toContain('Never inspect local DSH storage');
      expect(current.deliveries.at(-1)?.contextTruncated).toBe(true);
    } finally { await s.close(); await flow.close(); }
  }));
  it.each(['public', 'approve', 'reject', 'blocked', 'nested'])('dispatches an owner joint request once before local reads (%s)', mode => withIntegrations(async f => {
    const s = await fixture(f, 30_000), flow = await flowFixture();
    try {
      const gamma = { botId: 'gamma', botCreatedAt: 1 };
      f.bots.set('alpha', { ...need(f.bots.get('alpha')), name: 'demo-lead' });
      f.bots.set('gamma', { ...need(f.bots.get('alpha')), id: 'gamma', name: 'field-research' });
      flow.current.set('gamma', 1);
      Object.assign(f.registry, flow.registry(), { list: async () => [...f.bots.values()], botSnapshot: (id: string) => f.bots.get(id) });
      const original = await s.createGroup(), key = groupKey(original);
      const g = await s.groups.edit(key, { name: original.name, mode: original.mode, members: [alpha, gamma],
        expectedRevision: original.revision, expectedMembershipRevision: 1, historyConfirmed: true });
      await s.groups.exportSettings.set(key, alpha, true, g.revision, g.membershipRevision);
      await flow.f.beta.save({ content: 'REMOVED_PRIVATE' });
      await flow.f.store.removeByBot('beta');
      const request = { text: '@demo-lead 你能否和 field-research 再联合调研下？',
        operationId: 'owner-joint', expectedMembershipRevision: g.membershipRevision };
      const report = mode === 'blocked' ? '[BLOCKED] Missing evidence' : mode === 'nested' ? '@demo-lead：send again' : 'Evidence 42';
      const review = mode === 'approve' || mode === 'reject';
      s.setOnStart(async (input, index) => {
        const prompt = need(input.request.prompt[0]).text;
        expect(prompt).not.toMatch(/REMOVED_PRIVATE|botId=beta/u);
        const data = JSON.parse(need(prompt.split('\n').at(-1)));
        expect(data.question).toBe(request.text);
        if (index === 1) {
          expect(prompt).toContain('named partner');
          if (review) await flow.flow.inherit(input.childId, { ...flow.flow.label(input.childId), readers: [gamma] });
          return answer(report);
        }
        expect(prompt).toContain('final synthesis');
        expect(data.history).toContainEqual(expect.objectContaining({ currentReport: true, text: report, speaker: 'field-research' }));
        return answer('Summary');
      });
      const turn = await s.groups.sendOwner(key, request);
      const before = await s.settle(g);
      if (review) {
        expect(s.calls.map(c => c.preset)).toEqual(['bot-gamma']);
        expect(before.turns[0]?.state).toBe('partial');
        expect(before.messages.map(m => m.text)).toEqual([request.text]);
        const held = need(before.deliveries.find(d => d.reasonCode === 'export-approval-required'));
        const preview = await s.groups.exportReview.review(key, held.id);
        await s.groups.exportReview.decide(key, held.id, preview.token, mode === 'approve');
        await s.groups.waitForTurn(turn.id);
        await expect(s.groups.exportReview.decide(key, held.id, preview.token, true)).rejects.toThrow();
      }
      expect((await s.groups.sendOwner(key, request)).id).toBe(turn.id);
      const v = await s.settle(g);
      expect(v.deliveries.filter(d => d.id.startsWith('group-handoff:'))).toHaveLength(1);
      expect(v.deliveries[0]?.triggerMessageId).toBe(turn.inputMessageId);
      expect(v.deliveries.filter(d => d.id.startsWith('group-summary:'))).toHaveLength(mode === 'reject' ? 0 : 1);
      expect(s.calls.map(c => c.preset)).toEqual(mode === 'reject' ? ['bot-gamma'] : ['bot-gamma', 'bot-alpha']);
      expect(v.turns[0]?.state).toBe(mode === 'reject' || mode === 'blocked' ? 'partial' : 'idle');
      expect(flow.f.kernel.blocked).toBe(true);
    } finally { await s.close(); await flow.close(); }
  }));
  it.each(['deny', 'budget', 'ordinary', 'untrusted'])('guards deterministic joint delivery (%s)', mode => withIntegrations(async f => {
    const s = await fixture(f, 30_000);
    try {
      Object.assign(f.registry, { list: async () => [...f.bots.values()] });
      const g = await s.createGroup(), key = groupKey(g);
      if (mode === 'budget') f.registry.config.groupMaxContinuations = 1;
      if (mode === 'deny') need(f.bots.get('alpha')).tools.deny = ['group_message'];
      const request = { operationId: 'joint', text: mode === 'ordinary' ? '@alpha 你了解 beta 吗？' : '@alpha 你能否和 beta 再联合调研下？',
        expectedMembershipRevision: g.membershipRevision };
      const sent = mode === 'untrusted' ? s.groups.send(key, { ...request, memberIds: [need((await s.groups.view(key)).members[0]).id] })
        : s.groups.sendOwner(key, request);
      if (mode === 'budget' || mode === 'deny') {
        await expect(sent).rejects.toThrow();
        expect((await s.settle(g)).messages).toHaveLength(0);
        expect(s.calls).toHaveLength(0);
      } else {
        await sent;
        await s.settle(g);
        expect(s.calls.map(c => c.preset)).toEqual(['bot-alpha']);
      }
    } finally { await s.close(); }
  }));
  it.each(['public', 'approve', 'reject', 'tool-approve', 'tool-reject', 'tool-no-return'])('routes one authorized handoff to a replacement member during cleanup (%s)', review => withIntegrations(async f => {
    const s = await fixture(f, 30_000), flow = await flowFixture(), scopes: Array<{ dispose(): void }> = [];
    const tool = review.startsWith('tool-'), approved = review.endsWith('approve') || review === 'tool-no-return';
    try {
      const gamma = { botId: 'gamma', botCreatedAt: 1 };
      f.bots.set('gamma', { ...need(f.bots.get('alpha')), id: 'gamma', name: 'new-peer' });
      flow.current.set('gamma', 1);
      Object.assign(f.registry, flow.registry(), { list: async () => [...f.bots.values()], botSnapshot: (id: string) => f.bots.get(id) });
      const original = await s.createGroup(), key = groupKey(original);
      const g = await s.groups.edit(key, { name: original.name, mode: original.mode, members: [alpha, gamma],
        expectedRevision: original.revision, expectedMembershipRevision: 1, historyConfirmed: true });
      await s.groups.exportSettings.set(key, alpha, true, g.revision, g.membershipRevision);
      const memberId = need((await s.groups.view(key)).members.find(m => m.bot.botId === gamma.botId)).id;
      await flow.f.beta.save({ content: 'REMOVED_PRIVATE' });
      await flow.f.store.removeByBot('beta');
      expect(flow.f.kernel.blocked).toBe(true);
      s.setOnStart(async (input, index) => {
        const prompt = need(input.request.prompt[0]).text;
        expect(prompt).not.toMatch(/REMOVED_PRIVATE|botId=beta/u);
        if (index === 1) {
          expect(prompt).toContain('group_message action=send');
          expect(prompt).toContain('requestReply=true');
          expect(prompt).toContain('before local reads, never in the same step');
          expect(prompt).toContain('After local tools');
          expect(prompt).toContain('@Exact Name：specific task');
          if (tool) {
            const agent = await s.activatePeer(input, scopes);
            const result = await agent.ctx.tools.execute({ agent, name: 'group_message',
              arguments: { action: 'send', to: memberId, kind: 'request', text: 'Check the published total', requestReply: review !== 'tool-no-return' },
              callId: ToolCallId('ask-new-peer'), signal: new AbortController().signal });
            expect(result.isError, JSON.stringify(result)).toBe(false);
            return answer('Checking now');
          }
          // Native workspace tools narrow this worker's readers to its own Bot.
          await flow.flow.inherit(input.childId, { ...flow.flow.label(input.childId), readers: [alpha] });
          return answer('@new-peer：Check the published total');
        }
        if (index === 2) {
          expect(prompt).toContain('Check the published total');
          if (review !== 'public') await flow.flow.inherit(input.childId, { ...flow.flow.label(input.childId), readers: [gamma] });
          return answer('Total is 42');
        }
        expect(prompt).toContain('Total is 42');
        return answer('Verified total is 42');
      });
      const turn = await s.groups.sendOwner(key, { text: '@alpha Please ask new-peer to check the total',
        operationId: 'handoff-after-replacement', expectedMembershipRevision: g.membershipRevision });
      if (review !== 'public') {
        const before = await s.settle(g);
        const held = need(before.deliveries.find(d => d.reasonCode === 'export-approval-required'));
        expect(s.calls).toHaveLength(2);
        expect(before.messages.map(m => m.text)).not.toContain('Total is 42');
        const preview = await s.groups.exportReview.review(key, held.id);
        await s.groups.exportReview.decide(key, held.id, preview.token, approved);
        await s.groups.waitForTurn(turn.id);
        await expect(s.groups.exportReview.decide(key, held.id, preview.token, true)).rejects.toThrow();
        if (!approved || review === 'tool-no-return') {
          const messages = (await s.settle(g)).messages.map(m => m.text);
          expect(messages.includes('Total is 42')).toBe(approved);
          expect(s.calls).toHaveLength(2);
          return;
        }
      }
      const view = await s.settle(g);
      expect(s.calls.map(c => c.preset)).toEqual(['bot-alpha', 'bot-gamma', 'bot-alpha']);
      expect(view.deliveries.filter(d => d.id.startsWith('group-handoff:'))).toHaveLength(tool ? 0 : 1);
      expect(view.deliveries.filter(d => d.id.startsWith('group-summary:'))).toHaveLength(tool ? 0 : 1);
      expect(view.deliveries.filter(d => d.id.startsWith('group-return:'))).toHaveLength(tool ? 1 : 0);
      expect(view.turns[0]?.state).toBe('idle');
      expect(flow.f.kernel.blocked).toBe(true);
    } finally { await s.close(); await flow.close(); for (const scope of scopes) scope.dispose(); }
  }));
  it.each(['plain', 'everyone', 'saved-all'])('owner peer collaboration keeps both native recipients eligible to ask peers (%s)', route => withIntegrations(async f => {
    const s = await fixture(f, 30_000), scopes: Array<{ dispose(): void }> = [];
    try {
      Object.assign(f.registry, { list: async () => [...f.bots.values()] });
      const g = await s.groups.create({ operationId: 'all', name: 'Peers', mode: 'natural', onDemand: route !== 'plain',
        members: [alpha, beta], historyConfirmed: true });
      const key = groupKey(g);
      const preferred = route === 'saved-all' ? { kind: 'all' as const } : undefined;
      if (preferred) await s.groups.setReplyMode(key, { expectedRevision: g.revision, replyMode: preferred });
      s.setOnStart(async input => {
        const agent = await s.activatePeer(input, scopes);
        expect(isOwnedGroupTool(agent, 'group_message')).toBe(true);
        expect(need(input.request.prompt[0]).text).toContain('requestReply');
        return answer('Reviewed');
      });
      const text = route === 'everyone' ? '@everyone Review the estimate' : 'Review the estimate';
      await s.groups.sendOwner(key, { operationId: 'all-peers', text, expectedReplyMode: preferred,
        expectedMembershipRevision: g.membershipRevision });
      const v = await s.settle(g);
      expect(s.calls.map(c => c.preset).sort()).toEqual(['bot-alpha', 'bot-beta']);
      expect(v.turns).toMatchObject([{ state: 'idle', automaticExecutions: 0 }]);
    } finally { await s.close(); for (const scope of scopes) scope.dispose(); }
  }));
  it('owner peer collaboration respects a denied group_message even when a member writes a handoff', () => withIntegrations(async f => {
    const s = await fixture(f), scopes: Array<{ dispose(): void }> = [];
    try {
      Object.assign(f.registry, { list: async () => [...f.bots.values()] });
      need(f.bots.get('alpha')).tools.deny.push('group_message');
      const g = await s.createGroup();
      s.setOnStart(async input => {
        const agent = await s.activatePeer(input, scopes);
        expect(isOwnedGroupTool(agent, 'group_message')).toBe(false);
        expect(need(input.request.prompt[0]).text).not.toMatch(/requestReply|group_message action=send|@Exact Member Name/u);
        return answer('@beta: Verify the estimate');
      });
      await s.groups.sendOwner(groupKey(g), { operationId: 'denied-peer', text: '@alpha Verify the estimate',
        expectedMembershipRevision: g.membershipRevision });
      const v = await s.settle(g);
      expect(s.calls.map(c => c.preset)).toEqual(['bot-alpha']);
      expect(v.deliveries).toHaveLength(1);
      expect(v.turns[0]?.automaticExecutions).toBe(0);
    } finally { await s.close(); for (const scope of scopes) scope.dispose(); }
  }));
  it.each(['normal', 'blocked', 'blocked-compat'])('A asks B through the registered tool, B replies, A resumes, without a user impersonation or deadlock (%s)', mode => withIntegrations(async f => {
    // The three activations share a deadline across durable writes. Test the handoff without expiring it mid-flight.
    const s = await fixture(f, 30_000); const scopes: Array<{ dispose(): void }> = [];
    const blocked = mode !== 'normal', drainChildren = vi.fn(async () => {}), remove = vi.fn(() => true);
    if (mode !== 'blocked-compat') Object.assign(f.ctx.subagents, { drainChildren });
    try {
      const g = await s.createGroup(), members = (await s.groups.view(groupKey(g))).members;
      const selected = { provider: 'alternate', model: 'second', reasoningEffort: 'high' };
      const memberSelected = { provider: 'synthetic', model: 'loopback', reasoningEffort: 'low' };
      await s.groups.setModel(groupKey(g), { expectedModelRevision: 0, modelSelection: selected });
      await s.groups.setModel(groupKey(g), { expectedModelRevision: 1, memberId: need(members[0]).id, modelSelection: memberSelected });
      s.setOnStart(async (input, index) => {
        const worker = f.createAgent(input.childId); scopes.push(worker.scope);
        worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(), isSeeded: false,
          parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
        expect(getGroupWorkerBinding(worker.agent)?.audience).toEqual([alpha, beta]);
        expect(getGroupWorkerBinding(worker.agent)?.modelSelection).toEqual(index === 2 ? selected : memberSelected);
        if (index === 3 && blocked) {
          Object.assign(worker.value, { inbox: { remove } });
          s.roots.set(input.childId, { agent: worker.agent, dispose: async () => {} });
          restoreBlockedInput(worker.agent.session, 2, { ...createUserMessage({ source: { kind: 'user' }, content: [] }), id: MessageId('fixture-message') });
          return new Promise<SubagentResult>(() => {});
        }
        // Match the native worker's injected services and policy-notice surface.
        Object.assign(worker.value, { inject: vi.fn() });
        await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
        await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
        worker.agent.session.append('turn/start', { turn: 0 }); worker.agent.session.append('step/start', { turn: 0, step: 0 });
        expect(isOwnedGroupTool(worker.agent, 'group_message')).toBe(true);
        if (index === 1) {
          const dispatch = () => worker.agent.ctx.tools.execute({ agent: worker.agent, name: 'group_message', arguments: {
            action: 'send', to: need(members[1]).id, text: 'B, verify the number', requestReply: true }, callId: ToolCallId('ask-b'), signal: new AbortController().signal });
          const first = await dispatch(); expect(first.isError, JSON.stringify(first)).toBeFalsy();
          expect((await dispatch()).isError).toBeFalsy();
          const latest = (await s.groups.view(groupKey(g))).group;
          await s.groups.setModel(groupKey(g), { expectedModelRevision: latest.modelRevision ?? 0, modelSelection: null });
          await s.groups.setModel(groupKey(g), { expectedModelRevision: (latest.modelRevision ?? 0) + 1, memberId: need(members[0]).id, modelSelection: selected });
          return answer('Waiting for B');
        }
        if (index === 2) { expect(input.request.prompt[0]?.text).toContain('B, verify the number'); await vi.waitFor(async () => expect((await s.groups.view(groupKey(g))).deliveries.some(d => d.memberId === members[0]?.id && d.state === 'completed')).toBe(true)); return answer('Verified: 42'); }
        expect(index).toBe(3); expect(input.request.prompt[0]?.text).toContain('Verified: 42');
        expect(JSON.parse(need(need(input.request.prompt[0]).text.split('\n').at(-1))).questionSource.authorKind).toBe('bot');
        return answer('Using B result: 42');
      });
      await s.groups.send(groupKey(g), { operationId: 'ask', text: 'Check this', memberIds: [need(members[0]).id], expectedMembershipRevision: 1 });
      const v = await s.settle(g);
      expect(s.calls.map(c => c.preset)).toEqual(['bot-alpha', 'bot-beta', 'bot-alpha']);
      expect(s.calls.map(call => call.route)).toEqual([memberSelected, selected, memberSelected]);
      expect(v.turns[0]?.memberModelSelections).toEqual([{ memberId: need(members[0]).id, modelSelection: memberSelected }]);
      expect(v.messages.filter(m => m.text === 'B, verify the number')).toHaveLength(1);
      expect(v.messages.filter(m => m.authorKind === 'user')).toHaveLength(1);
      expect(v.messages.at(-1)?.speaker?.bot).toEqual(blocked ? beta : alpha);
      expect(v.turns[0]?.state).toBe(blocked ? 'partial' : 'idle');
      expect(drainChildren).toHaveBeenCalledTimes(mode === 'blocked' ? 1 : 0);
      expect(remove).toHaveBeenCalledTimes(mode === 'blocked-compat' ? 1 : 0);
      if (mode === 'blocked-compat') expect(remove).toHaveBeenCalledWith('fixture-message');
      if (blocked) expect(v.deliveries.at(-1)).toMatchObject({ state: 'failed', stopReason: 'refusal' });
    } finally { await s.close(); for (const scope of scopes) scope.dispose(); }
  }));
  it('queued input sees predecessor output, while the predecessor cannot see future queued input', () => withIntegrations(async f => {
    const s = await fixture(f); let resolve!: (v: SubagentResult) => void;
    try {
      const g = await s.createGroup('legacy-queue', 'round-robin'), members = (await s.groups.view(groupKey(g))).members;
      s.setOnStart(async (_input, index) => index === 1 ? new Promise<SubagentResult>(r => { resolve = r; }) : answer('second'));
      await s.groups.send(groupKey(g), { operationId: 'first', text: 'first', memberIds: [need(members[0]).id], expectedMembershipRevision: 1 });
      await vi.waitFor(() => expect(s.calls).toHaveLength(1));
      await s.groups.send(groupKey(g), { operationId: 'second', text: 'future-secret', memberIds: [need(members[1]).id], expectedMembershipRevision: 1 });
      resolve(answer('late predecessor answer'));
      await s.settle(g);
      expect(s.calls[0]?.prompt).not.toContain('future-secret');
      expect(s.calls[1]?.prompt).toContain('late predecessor answer');
    } finally { await s.close(); }
  }));
});
describe('natural group safety and bounded continuation', () => {
  it('explicit skip accepts an empty completed result without a fabricated message', () => withIntegrations(async f => {
    const s = await fixture(f); const scopes: Array<{ dispose(): void }> = [];
    try {
      const g = await s.createGroup();
      s.setOnStart(async input => {
        const worker = f.createAgent(input.childId); scopes.push(worker.scope);
        worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(), isSeeded: false,
          parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
        // Match the native worker's injected services and policy-notice surface.
        Object.assign(worker.value, { inject: vi.fn() });
        await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
        await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
        const result = await worker.agent.ctx.tools.execute({ agent: worker.agent, name: 'group_message',
          arguments: { action: 'skip' }, callId: ToolCallId('skip'), signal: new AbortController().signal });
        expect(result.isError, JSON.stringify(result)).toBeFalsy();
        return { output: [], stopReason: 'completed' };
      });
      await s.groups.send(groupKey(g), { operationId: 'skip', text: 'optional question', expectedMembershipRevision: 1 });
      const v = await s.settle(g);
      expect(v.turns[0]?.state).toBe('idle'); expect(v.deliveries.map(d => d.state)).toEqual(['skipped', 'skipped']);
      expect(v.messages.map(m => m.text)).toEqual(['optional question']);
    } finally { await s.close(); for (const scope of scopes) scope.dispose(); }
  }));
  it('limits recursive requests, rejects nonmembers and removes owned-tool capability after completion', () => withIntegrations(async f => {
    const s = await fixture(f, 30_000); const workers: ReturnType<typeof f.createAgent>[] = [];
    f.registry.config.groupMaxContinuations = 2;
    try {
      const g = await s.createGroup(), members = (await s.groups.view(groupKey(g))).members;
      s.setOnStart(async (input, index) => {
        const worker = f.createAgent(input.childId); workers.push(worker);
        worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(), isSeeded: false,
          parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
        // Match the native worker's injected services and policy-notice surface.
        Object.assign(worker.value, { inject: vi.fn() });
        await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
        await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
        const send = (to: string, call: string) => worker.agent.ctx.tools.execute({ agent: worker.agent, name: 'group_message',
          arguments: { action: 'send', to, text: 'question', requestReply: true }, callId: ToolCallId(call), signal: new AbortController().signal });
        expect((await send('foreign-member', 'foreign')).isError).toBe(true);
        const next = await send(need(members.find(m => `bot-${m.bot.botId}` !== input.request.agentPreset)).id, 'next');
        expect(Boolean(next.isError), JSON.stringify({ index, next })).toBe(false);
        return answer(`answer-${index}`);
      });
      await s.groups.send(groupKey(g), { operationId: 'bounded', text: 'start', memberIds: [need(members[0]).id], expectedMembershipRevision: 1 });
      const view = await s.settle(g);
      expect(s.calls).toHaveLength(3);
      // A cancelled third worker also loses its tools. Require its actual answer before checking revocation.
      expect(view.messages.some(m => m.text === 'answer-3')).toBe(true);
      expect(workers.every(w => !isOwnedGroupTool(w.agent, 'group_message'))).toBe(true);
    } finally { await s.close(); for (const worker of workers) worker.scope.dispose(); }
  }));
  it('stop cancels a durable pending handoff and a late result cannot revive it', () => withIntegrations(async f => {
    const s = await fixture(f); f.registry.config.groupConcurrentMembers = 1; const workers: ReturnType<typeof f.createAgent>[] = [];
    // Let the user stop win before the configured deadline, independent of filesystem latency.
    const start = need(s.start.getMockImplementation());
    let ready!: (input: Parameters<typeof start>[0]) => void;
    const started = new Promise<Parameters<typeof start>[0]>(resolve => { ready = resolve; });
    let finish!: (value: SubagentResult) => void;
    const late = new Promise<SubagentResult>(resolve => { finish = resolve; });
    try {
      const g = await s.createGroup(), key = groupKey(g), members = (await s.groups.view(key)).members;
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      s.setBehavior('hold');
      s.start.mockImplementationOnce(async input => {
        const activation = await start(input);
        ready(input);
        // Simulate a provider that still produces a successful result after disposal.
        return { ...activation, result: late };
      });
      await s.groups.send(key, { operationId: 'stop', text: 'start', memberIds: [need(members[0]).id], expectedMembershipRevision: 1 });
      const input = await started;
      const worker = f.createAgent(input.childId); workers.push(worker);
      worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(), isSeeded: false,
        parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
      // Match the native worker's injected services and policy-notice surface.
      Object.assign(worker.value, { inject: vi.fn() });
      await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
      await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
      const result = await worker.agent.ctx.tools.execute({ agent: worker.agent, name: 'group_message',
        arguments: { action: 'send', to: need(members[1]).id, text: 'please answer', requestReply: true }, callId: ToolCallId('ask'), signal: new AbortController().signal });
      expect(result.isError, JSON.stringify(result)).toBeFalsy();
      const before = await s.groups.view(key);
      expect(before.deliveries).toContainEqual(expect.objectContaining({ memberId: need(members[1]).id, state: 'pending' }));
      const turn = need(before.turns[0]);
      await s.groups.cancel(key, turn.id, turn.revision);
      expect(input.signal.aborted).toBe(true);
      finish(answer('too late'));
      await vi.advanceTimersByTimeAsync(f.registry.config.groupTaskTimeoutMs + 1);
      const v = await s.settle(g);
      expect(v.turns[0]?.state).toBe('cancelled');
      expect(s.calls).toHaveLength(1);
      expect(v.messages.some(m => m.text === 'too late')).toBe(false);
      const cancelled = v.deliveries.filter(d => d.reasonCode !== 'message-published');
      expect(cancelled).toHaveLength(2);
      for (const delivery of cancelled) expect(delivery).toMatchObject({ state: 'cancelled', reasonCode: 'user-task-stop' });
    } finally {
      vi.useRealTimers();
      await s.close();
      for (const worker of workers) worker.scope.dispose();
    }
  }));
});
describe('native group attachment references', () => {
  it('preserves actual native file/image blocks into the group and the next/reply worker', () => withIntegrations(async f => {
    const s = await fixture(f);
    const attachments = [
      { type: 'file' as const, attachment: { attachmentId: 'a'.repeat(64), name: 'result.pdf', bytes: 42 } },
      { type: 'image' as const, attachment: { attachmentId: 'b'.repeat(64), mediaType: 'image/png' as const, width: 1, height: 1, bytes: 68, name: 'chart.png' } },
    ];
    const prompts: unknown[][] = [];
    try {
      const g = await s.createGroup();
      s.setOnStart(async (input, index) => {
        prompts.push(input.request.prompt);
        return index === 1 ? { output: attachments as unknown as SubagentResult['output'], stopReason: 'completed' } : answer('Read referenced artifacts');
      });
      await s.groups.send(groupKey(g), { operationId: 'artifacts', text: 'Create artifacts', expectedMembershipRevision: 1 });
      const v = await s.settle(g), result = need(v.messages.find(m => m.speaker?.bot.botId === 'alpha'));
      expect(result.attachments).toEqual(attachments);
      expect(prompts[1]?.slice(1)).toEqual([]); // First-wave peers share the admitted snapshot.
      await s.groups.send(groupKey(g), { operationId: 'artifact-reply', text: 'Use these', replyTo: result.id, expectedMembershipRevision: 1 });
      await s.settle(g); expect(prompts[2]?.slice(1)).toEqual(attachments);
      const native = need(s.roots.get(g.rootSessionId)).agent.session.snapshotEvents().find(e => e.type === 'user/message' && e.data.id === result.id);
      expect(native?.type === 'user/message' ? native.data.content : undefined).toEqual(attachments);
    } finally { await s.close(); }
  }));
  const file = { attachmentId: 'c'.repeat(64), name: 'input.txt', bytes: 9 };
  const fileBlock = { type: 'file', attachment: file };
  const imageBlock = { type: 'image', attachment: { attachmentId: 'b'.repeat(64), mediaType: 'image/png', width: 1, height: 1, bytes: 68, name: 'input.png' } };
  it.each([
    { format: 'rc.2 file ref', staged: file, block: fileBlock },
    { format: 'rc.5 file block', staged: fileBlock, block: fileBlock },
    { format: 'rc.5 image receipt', staged: { ...imageBlock, encodedBytes: 68 }, block: imageBlock },
  ])('keeps exact root-scoped attachment-only input and deduplicates $format', ({ staged, block }) => withIntegrations(async f => {
    const s = await fixture(f); const bindingDispose = vi.fn(), commit = vi.fn();
    try {
      const g = await s.createGroup();
      const resolve = vi.fn((agent: Agent, receipt: string) => agent.session.id === g.rootSessionId && receipt === 'staged-root' ? staged : undefined);
      const bindPrompt = vi.fn(() => ({ commit, [Symbol.dispose]: bindingDispose }));
      f.ctx.provide('fileUploads', { resolve, bindPrompt } as never);
      await expect(s.groups.send(groupKey(g), { operationId: 'foreign-receipt', text: '', fileReceiptIds: ['other-session'], expectedMembershipRevision: 1 })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      expect(s.start).not.toHaveBeenCalled();
      s.setOnStart(async input => { expect(input.request.prompt.slice(1)).toEqual([block]); return answer('read input'); });
      const request = { operationId: 'file-input', text: '', fileReceiptIds: ['staged-root'], expectedMembershipRevision: 1 };
      const accepted = await s.groups.send(groupKey(g), request);
      const v = await s.settle(g);
      expect((await s.groups.send(groupKey(g), request)).id).toBe(accepted.id);
      const nativeInputs = need(s.roots.get(g.rootSessionId)).agent.session.snapshotEvents().filter(e => e.type === 'user/message' && e.data.id === accepted.inputMessageId);
      expect(nativeInputs).toHaveLength(1);
      const nativeInput = need(nativeInputs[0]);
      expect(nativeInput.type === 'user/message' ? nativeInput.data : undefined)
        .toMatchObject({ source: { kind: 'user', group: groupKey(g), rpcId: accepted.id }, content: [{ type: 'text', text: '' }, block] });
      expect(v.messages[0]?.text).toBe(''); expect(v.messages[0]?.attachments).toEqual([block]);
      expect(bindPrompt).toHaveBeenCalledTimes(1); expect(commit).toHaveBeenCalledTimes(1); expect(bindingDispose).toHaveBeenCalledTimes(1);
    } finally { await s.close(); }
  }));
  it('projects the known malformed attachment history after restart without rewriting it', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      const accepted = await s.groups.send(key, { operationId: 'template', text: 'initial', expectedMembershipRevision: 1 });
      await s.settle(g);
      const session = need(s.roots.get(g.rootSessionId)).agent.session;
      const seed = async (id: string, receipt: string) => {
        const message = createUserMessage({ source: { kind: 'user', group: key, turnId: id, rpcId: receipt } as never,
          content: [{ type: 'file', attachment: fileBlock }] as never });
        const event = session.append('user/message', message, { surfaceOp: 'append' });
        await s.domain.table('turns').put(id, { ...accepted, id, operationId: id, inputMessageId: message.id, inputSeq: Number(event.seq), state: 'completed' });
        return message.id;
      };
      const legacy = await seed('turn:legacy', 'turn:legacy');
      const unbound = await seed('turn:unbound', 'turn:other');
      const prior = session.snapshotEvents().filter(e => e.type === 'user/message').map(e => JSON.stringify(e.data));
      const calls = s.calls.length;
      await s.reopen();
      const v = await s.groups.view(key);
      expect(v.messages.find(m => m.id === legacy)?.attachments).toEqual([fileBlock]);
      expect(v.messages.find(m => m.id === unbound)?.attachments).toBeUndefined();
      expect(session.snapshotEvents().filter(e => e.type === 'user/message').map(e => JSON.stringify(e.data))).toEqual(prior);
      expect(s.calls).toHaveLength(calls);
    } finally { await s.close(); }
  }));
});
describe('group attachment native opener bridge', () => {
  it('opens only a ref from the exact group message and reports unavailable providers', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), file = { attachmentId: 'd'.repeat(64), name: 'native-output.txt', bytes: 5 };
      s.setOnStart(async () => ({ output: [{ type: 'file', attachment: file }] as unknown as SubagentResult['output'], stopReason: 'completed' }));
      await s.groups.send(groupKey(g), { operationId: 'open-output', text: 'output', expectedMembershipRevision: 1 });
      const v = await s.settle(g), message = need(v.messages.find(m => m.attachments?.length));
      await expect(s.groups.openAttachment(groupKey(g), message.id, file.attachmentId)).rejects.toMatchObject({ code: 'dsh-bot/unsupported' });
      const fileHostPath = vi.fn(() => '/provider-owned/native-output.txt'), openWorkspacePath = vi.fn(async () => ({ opened: true as const }));
      f.ctx.provide('attachments', { fileHostPath } as never);
      Object.assign(need(f.ctx.get('sessionController')), { workspaceDesktop: () => ({ available: true }), openWorkspacePath });
      await expect(s.groups.openAttachment(groupKey(g), message.id, 'forged-file')).rejects.toMatchObject({ code: 'dsh-bot/not-found' });
      await expect(s.groups.openAttachment(groupKey(g), 'foreign-message', file.attachmentId)).rejects.toMatchObject({ code: 'dsh-bot/not-found' });
      expect(openWorkspacePath).not.toHaveBeenCalled();
      expect(await s.groups.openAttachment(groupKey(g), message.id, file.attachmentId)).toEqual({ opened: true });
      expect(fileHostPath).toHaveBeenCalledWith(file); expect(openWorkspacePath).toHaveBeenCalledWith({ path: '/provider-owned/native-output.txt' }, expect.any(AbortSignal));
      fileHostPath.mockReturnValueOnce(undefined as unknown as string);
      await expect(s.groups.openAttachment(groupKey(g), message.id, file.attachmentId)).rejects.toMatchObject({ code: 'dsh-bot/unsupported' });
    } finally { await s.close(); }
  }));
});

describe('native workspace root opening and ownership', () => {
  it('attaches new roots to their own per-group workspace and serializes concurrent open/send without a new root', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup();
      expect(g.cwd).not.toBe(f.root);
      expect(g.cwd).toContain('/dsh-bot/groups/');
      const workspace = need(s.workspaces.get(g.cwd)); expect(workspace.sessionIds).toContain(g.rootSessionId);
      const [opened, again] = await Promise.all([s.groups.open(groupKey(g)), s.groups.open(groupKey(g)),
        s.groups.send(groupKey(g), { operationId: 'open-send', text: 'workspace question', expectedMembershipRevision: 1 })]);
      expect(opened).toEqual({ sessionId: g.rootSessionId, workspaceId: workspace.id }); expect(again).toEqual(opened);
      expect(workspace.sessionIds.filter(id => id === g.rootSessionId)).toHaveLength(1);
      expect(s.create).toHaveBeenCalledTimes(1); await s.settle(g);
    } finally { await s.close(); }
  }));
  it('borrows an exact Controller-restored root, sends through it, and never disposes it at plugin shutdown', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(); await s.close();
      const controllerRoot = await s.resume({ resumeSessionId: g.rootSessionId });
      const borrowedDisposer = vi.spyOn(controllerRoot, 'dispose'), before = borrowedDisposer.mock.calls.length;
      await s.reopen(); expect(s.groups.lifecycle().ownedRoots).toBe(0);
      expect((await s.groups.open(groupKey(g))).sessionId).toBe(g.rootSessionId);
      await s.groups.send(groupKey(g), { operationId: 'borrowed', text: 'borrowed root question', expectedMembershipRevision: 1 }); await s.settle(g);
      await s.close(); expect(controllerRoot.dispose).toHaveBeenCalledTimes(before);
      expect(s.roots.get(g.rootSessionId)?.agent).toBe(controllerRoot.agent);
      await controllerRoot.dispose();
    } finally { await s.close(); }
  }));
  it('keeps legacy cwd when opening and rejects an unrelated live Agent without disposing it', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const cwd = `${f.root}/legacy-group`; await mkdir(cwd);
      const g = await s.groups.create({ operationId: 'legacy', name: 'Legacy group', members: [alpha, beta], mode: 'mention', historyConfirmed: true, cwd });
      const opened = await s.groups.open(groupKey(g)); expect(need(s.workspaces.get(cwd)).id).toBe(opened.workspaceId);
      expect((await s.groups.view(groupKey(g))).group.cwd).toBe(cwd);
      await s.close();
      const foreignId = g.rootSessionId as SessionId;
      const agent = { id: foreignId, session: Session.create(foreignId, undefined, { version: 4, id: foreignId, createdAt: Date.now(), isSeeded: false, agentPreset: 'dsh-bot-group-root', cwd: f.root }) } as Agent;
      const dispose = vi.fn(async () => {}); s.roots.set(foreignId, { agent, dispose }); await s.reopen();
      await expect(s.groups.open(groupKey(g))).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      expect((await s.groups.view(groupKey(g))).reason).toBe('root-owned-elsewhere'); expect(dispose).not.toHaveBeenCalled();
    } finally { await s.close(); }
  }));
});

describe('root title persistence failure ownership cleanup', () => {
  it.each(['rename', 'flush'] as const)('releases a resumed owned root on %s failure and really retries persistence on the next open', failure => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(); await s.close();
      if (failure === 'rename') s.rename.mockRejectedValueOnce(new Error('Synthetic rename failure'));
      else s.flush.mockResolvedValueOnce(false);
      await s.reopen();
      expect(s.roots.has(g.rootSessionId)).toBe(false); expect(s.groups.lifecycle().ownedRoots).toBe(0);
      const attempts = s.rename.mock.calls.length;
      expect((await s.groups.open(groupKey(g))).sessionId).toBe(g.rootSessionId);
      expect(s.rename.mock.calls.length).toBeGreaterThan(attempts); expect(s.resume).toHaveBeenCalledTimes(2);
      expect(s.groups.lifecycle().ownedRoots).toBe(1);
    } finally { await s.close(); }
  }));
  it('retains a failed owned disposer for shutdown and does not clear its persistence error without retrying', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(); await s.close(); const resume = need(s.resume.getMockImplementation());
      s.resume.mockImplementationOnce(async input => { const handle = await resume(input); vi.spyOn(handle, 'dispose').mockRejectedValueOnce(new Error('Synthetic teardown failure')); return handle; });
      s.rename.mockRejectedValueOnce(new Error('Synthetic rename failure'));
      await s.reopen(); expect(s.groups.lifecycle().ownedRoots).toBe(1);
      const attempts = s.rename.mock.calls.length;
      await s.groups.open(groupKey(g)); expect(s.rename.mock.calls.length).toBeGreaterThan(attempts);
      expect(s.resume).toHaveBeenCalledTimes(1);
    } finally { await s.close(); }
  }));
  it('forgets a failed borrowed reference without disposing Controller ownership and retries the title on open', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(); await s.close();
      const controllerRoot = await s.resume({ resumeSessionId: g.rootSessionId }), disposer = vi.spyOn(controllerRoot, 'dispose');
      const before = disposer.mock.calls.length; s.rename.mockRejectedValueOnce(new Error('Synthetic borrowed rename failure'));
      await s.reopen(); expect(s.groups.lifecycle().ownedRoots).toBe(0); expect(disposer).toHaveBeenCalledTimes(before);
      expect(s.roots.get(g.rootSessionId)?.agent).toBe(controllerRoot.agent);
      const attempts = s.rename.mock.calls.length;
      await s.groups.open(groupKey(g)); expect(s.rename.mock.calls.length).toBeGreaterThan(attempts);
      await s.close(); expect(disposer).toHaveBeenCalledTimes(before); await controllerRoot.dispose();
    } finally { await s.close(); }
  }));
  it('cleans a borrowed reference after a Controller acquisition race followed by rename failure', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(); await s.close();
      const resume = need(s.resume.getMockImplementation());
      s.resume.mockImplementationOnce(async input => { await resume(input); throw new Error('Controller won restore race'); });
      s.rename.mockRejectedValueOnce(new Error('Synthetic raced rename failure'));
      await s.reopen(); const controllerRoot = need(s.roots.get(g.rootSessionId));
      const disposer = vi.spyOn(controllerRoot, 'dispose'), before = disposer.mock.calls.length, attempts = s.rename.mock.calls.length;
      await s.groups.open(groupKey(g)); expect(s.rename.mock.calls.length).toBeGreaterThan(attempts);
      expect(s.groups.lifecycle().ownedRoots).toBe(0);
      await s.close(); expect(disposer).toHaveBeenCalledTimes(before); await controllerRoot.dispose();
    } finally { await s.close(); }
  }));
});


describe('bounded independent natural work and exact supplements', () => {
  it('runs two independent turns, queues a third, supplements exactly once and cancels only the selected chain', () => withIntegrations(async f => {
    // This asserts targeted cancellation, not deadline expiry. Full-suite JSON I/O can exceed one second.
    const s = await fixture(f, 30_000); f.registry.config.groupConcurrentMembers = 2; const prompt = vi.fn(async () => ({ messageId: 'native-followup' }));
    Object.assign(f.ctx.subagents, { prompt });
    try {
      s.setBehavior('hold'); const g = await s.createGroup(), key = groupKey(g), members = (await s.groups.view(key)).members;
      const originalRoute = { provider: 'alternate', model: 'second', reasoningEffort: 'high' };
      await s.groups.setModel(key, { expectedModelRevision: 0, memberId: need(members[1]).id, modelSelection: originalRoute });
      const first = await s.groups.send(key, {operationId:'parallel-a',text:'WORK_A',memberIds:[need(members[0]).id],expectedMembershipRevision:1});
      const second = await s.groups.send(key, {operationId:'parallel-b',text:'WORK_B',memberIds:[need(members[1]).id],expectedMembershipRevision:1});
      await vi.waitFor(() => expect(s.calls).toHaveLength(2));
      const third = await s.groups.send(key, {operationId:'parallel-c',text:'FUTURE_C',memberIds:[need(members[0]).id],expectedMembershipRevision:1});
      expect(s.calls).toHaveLength(2); expect(s.calls.every(c=>!c.prompt.includes('FUTURE_C'))).toBe(true);
      const v = await s.groups.view(key), d = need(v.deliveries.find(d=>d.turnId===second.id));
      await s.groups.setModel(key, { expectedModelRevision: 1, memberId: need(members[1]).id, modelSelection: { provider: 'synthetic', model: 'loopback', reasoningEffort: 'low' } });
      const input = {operationId:'supplement-b',text:'EXACT_B',expectedMembershipRevision:1,followup:{turnId:second.id,deliveryId:d.id}};
      const accepted = await s.groups.send(key,input); expect(accepted.followups?.[0]?.state).toBe('accepted');
      expect(s.calls).toHaveLength(2); expect(s.calls[1]?.route).toEqual(originalRoute); expect(s.calls[1]?.signal.aborted).toBe(false);
      expect(accepted.memberModelSelections).toEqual(second.memberModelSelections);
      await s.groups.send(key,input); expect(prompt).toHaveBeenCalledTimes(1);
      expect(prompt).toHaveBeenCalledWith(expect.objectContaining({childSessionId:d.childSessionId,delivery:'steer',content:[{type:'text',text:'EXACT_B'}]}),expect.any(AbortSignal));
      expect((await s.groups.view(key)).messages.filter(m=>m.text==='EXACT_B')).toHaveLength(1);
      await expect(s.groups.send(key,{...input,text:'changed'})).rejects.toMatchObject({code:'dsh-bot/conflict'});
      await expect(s.groups.send(key,{...input,operationId:'wrong-target',followup:{turnId:first.id,deliveryId:d.id}})).rejects.toMatchObject({code:'dsh-bot/unavailable'});
      await s.groups.cancel(key, second.id, need((await s.groups.view(key)).turns.find(t=>t.id===second.id)).revision);
      await vi.waitFor(()=>expect(s.calls).toHaveLength(3));
      expect(s.calls[0]?.signal.aborted).toBe(false); expect(s.calls[2]?.prompt).toContain('FUTURE_C');
      for(const id of [first.id,third.id]) await s.groups.cancel(key,id,need((await s.groups.view(key)).turns.find(t=>t.id===id)).revision);
      await s.settle(g);
    } finally {await s.close();}
  }));
  it('persists an unknown prompt outcome and never repeats it on retry or cold reopen', () => withIntegrations(async f => {
    // This verifies durable unknown-outcome deduplication, not the wall-clock deadline.
    const s=await fixture(f, 30_000);const prompt=vi.fn(async()=>{throw new Error('unknown native acceptance');});Object.assign(f.ctx.subagents,{prompt});
    try {
      s.setBehavior('hold');const g=await s.createGroup(),key=groupKey(g),members=(await s.groups.view(key)).members;
      const t=await s.groups.send(key,{operationId:'unknown-turn',text:'start',memberIds:[need(members[0]).id],expectedMembershipRevision:1});
      await vi.waitFor(()=>expect(s.calls).toHaveLength(1));const d=need((await s.groups.view(key)).deliveries[0]);
      const input={operationId:'unknown-supplement',text:'supplement',expectedMembershipRevision:1,followup:{turnId:t.id,deliveryId:d.id}};
      await expect(s.groups.send(key,input)).rejects.toMatchObject({code:'dsh-bot/recovery-needed'});
      await expect(s.groups.send(key,input)).rejects.toMatchObject({code:'dsh-bot/recovery-needed'});expect(prompt).toHaveBeenCalledTimes(1);
      await s.reopen();await expect(s.groups.send(key,input)).rejects.toMatchObject({code:'dsh-bot/recovery-needed'});expect(prompt).toHaveBeenCalledTimes(1);
    } finally {await s.close();}
  }));
});


describe('supplement admission closes independently of result persistence', () => {
  it.each(['validation', 'flush', 'native-lock'] as const)('does not accept a supplement when result settles during %s', phase => withIntegrations(async f => {
    const s = await fixture(f);
    let release!: () => void, reached!: () => void, complete!: (result: SubagentResult) => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { reached = resolve; });
    let nativeSignal: AbortSignal | undefined;
    const prompt = vi.fn(async (_request: unknown, signal: AbortSignal) => {
      nativeSignal = signal;
      if (phase === 'native-lock') { reached(); await held; }
      signal.throwIfAborted();
      return { messageId: 'must-not-be-accepted' };
    });
    Object.assign(f.ctx.subagents, { prompt });
    try {
      s.setOnStart(() => new Promise<SubagentResult>(resolve => { complete = resolve; }));
      const g = await s.createGroup(), key = groupKey(g), members = (await s.groups.view(key)).members;
      const turn = await s.groups.send(key, { operationId: `race-${phase}`, text: 'original work', memberIds: [need(members[0]).id], expectedMembershipRevision: 1 });
      await vi.waitFor(() => expect(s.calls).toHaveLength(1));
      const delivery = need((await s.groups.view(key)).deliveries[0]);
      if (phase === 'validation') {
        const status = f.registry.status.bind(f.registry);
        vi.spyOn(f.registry, 'status').mockImplementationOnce(async () => { reached(); await held; return status(); });
      } else if (phase === 'flush') {
        s.flush.mockImplementationOnce(async () => { reached(); await held; return true; });
      }
      const input = { operationId: `late-${phase}`, text: 'late supplement', expectedMembershipRevision: 1, followup: { turnId: turn.id, deliveryId: delivery.id } };
      // Attach the rejection handler before opening either barrier.
      const pending = s.groups.send(key, input).then(value => ({ value }), error => ({ error }));
      await entered;
      complete(answer('original work completed'));
      // Drain native-result microtasks while the public validation/flush/lock remains held.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(s.calls[0]?.signal.aborted).toBe(false);
      if (phase === 'native-lock') expect(nativeSignal?.aborted).toBe(true);
      release();
      expect(await pending).toMatchObject({ error: { code: phase === 'validation' ? 'dsh-bot/unavailable' : 'dsh-bot/recovery-needed' } });
      const view = await s.settle(g), current = need(view.turns.find(t => t.id === turn.id));
      expect(current.state).toBe('idle');
      expect(view.deliveries[0]?.state).toBe('completed');
      expect(view.messages.some(m => m.text === 'original work completed')).toBe(true);
      expect(current.followups?.find(row => row.operationId === input.operationId)?.state).toBe(phase === 'validation' ? undefined : 'unknown');
      expect(prompt).toHaveBeenCalledTimes(phase === 'native-lock' ? 1 : 0);
      await expect(s.groups.send(key, input)).rejects.toMatchObject({ code: phase === 'validation' ? 'dsh-bot/unavailable' : 'dsh-bot/recovery-needed' });
      expect(prompt).toHaveBeenCalledTimes(phase === 'native-lock' ? 1 : 0);
    } finally { release(); await s.close(); }
  }));
});

describe('group-local model selection and admission snapshots', () => {
  it('uses a strict CAS API, persists model CAS separately from group progress revisions, and rejects invalid routes', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      expect(groupSetModelSchema.safeParse({ expectedRevision: 1, modelSelection: null }).success).toBe(false);
      expect(groupSetModelSchema.safeParse({ expectedModelRevision: -1, modelSelection: null }).success).toBe(false);
      expect(groupSetModelSchema.safeParse({ expectedModelRevision: 0, modelSelection: null, global: true }).success).toBe(false);
      expect(groupSetModelSchema.safeParse({ expectedModelRevision: 0, modelSelection: { provider: 'alternate', model: 'second', secret: 'x' } }).success).toBe(false);
      expect(groupsSpec.methods['dshBot.groups/setModel'].parameters[1].codec.decode({ expectedModelRevision: 0, modelSelection: null })).toEqual({ expectedModelRevision: 0, modelSelection: null });
      await expect(s.groups.setModel(key, { expectedModelRevision: 2, modelSelection: null })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: { provider: 'missing', model: 'x' } })).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: { provider: 'alternate', model: 'missing' } })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: { provider: 'alternate', model: 'second', reasoningEffort: 'invalid' } })).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
      const selection = { provider: 'alternate', model: 'second', reasoningEffort: 'high' };
      const changed = await s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: selection });
      expect(changed).toMatchObject({ modelSelection: selection, revision: 2, modelRevision: 1, membershipRevision: 1 });
      expect(s.calls).toHaveLength(0);
      expect(f.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'synthetic', model: 'loopback' });
      await s.reopen();
      expect((await s.groups.view(key)).group.modelSelection).toEqual(selection);
      const cleared = await s.groups.setModel(key, { expectedModelRevision: 1, modelSelection: null });
      expect(cleared).toMatchObject({ revision: 3, modelRevision: 2, membershipRevision: 1 });
      expect(Object.hasOwn(cleared, 'modelSelection')).toBe(false);
    } finally { await s.close(); }
  }));
  it('treats legacy records without modelRevision as zero across cold reopen and background completion', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      expect(Object.hasOwn(g, 'modelRevision')).toBe(false);
      await s.groups.send(key, { operationId: 'legacy-background', text: 'complete first', expectedMembershipRevision: 1 });
      const completed = (await s.settle(g)).group;
      expect(completed.revision).toBeGreaterThan(g.revision);
      expect(Object.hasOwn(completed, 'modelRevision')).toBe(false);
      await s.reopen();
      expect(Object.hasOwn((await s.groups.view(key)).group, 'modelRevision')).toBe(false);
      const selected = await s.groups.setModel(key, { expectedModelRevision: g.modelRevision ?? 0,
        modelSelection: { provider: 'alternate', model: 'second' } });
      expect(selected.modelRevision).toBe(1);
      expect(selected.revision).toBe(completed.revision + 1);
    } finally { await s.close(); }
  }));
  it('ignores background group revisions but strictly rejects concurrent model choices and ABA', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      const a = { provider: 'alternate', model: 'second' }, b = { provider: 'synthetic', model: 'loopback' };
      const initial = await s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: a });
      await s.groups.send(key, { operationId: 'model-background', text: 'complete first', expectedMembershipRevision: 1 });
      const completed = (await s.settle(g)).group;
      expect(completed.revision).toBeGreaterThan(initial.revision);
      expect(completed.modelRevision).toBe(initial.modelRevision);
      const cleared = await s.groups.setModel(key, { expectedModelRevision: initial.modelRevision, modelSelection: null });
      expect(cleared.modelRevision).toBe(2);
      const raced = await Promise.allSettled([
        s.groups.setModel(key, { expectedModelRevision: 2, modelSelection: a }),
        s.groups.setModel(key, { expectedModelRevision: 2, modelSelection: b }),
      ]);
      expect(raced.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(raced.find(result => result.status === 'rejected')).toMatchObject({ status: 'rejected', reason: { code: 'dsh-bot/conflict' } });
      const winner = (await s.groups.view(key)).group;
      expect(winner.modelRevision).toBe(3);
      const other = winner.modelSelection?.provider === a.provider ? b : a;
      const changed = await s.groups.setModel(key, { expectedModelRevision: 3, modelSelection: other });
      const restored = await s.groups.setModel(key, { expectedModelRevision: changed.modelRevision, modelSelection: winner.modelSelection });
      expect(restored.modelSelection).toEqual(winner.modelSelection);
      expect(restored.modelRevision).toBe(5);
      await expect(s.groups.setModel(key, { expectedModelRevision: winner.modelRevision, modelSelection: null })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      expect((await s.groups.view(key)).group).toEqual(restored);
    } finally { await s.close(); }
  }));
  it('keeps admitted and queued work on its snapshot while later work uses the changed override', () => withIntegrations(async f => {
    const s = await fixture(f);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    try {
      f.registry.config.groupConcurrentMembers = 1;
      const g = await s.createGroup('snapshot', 'mention'), key = groupKey(g);
      const selection = { provider: 'alternate', model: 'second', reasoningEffort: 'high' };
      await s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: selection });
      s.setOnStart(async (_input, index) => { if (index === 1) await gate; return answer('model fixture'); });
      const first = await s.groups.send(key, { operationId: 'active-model', text: 'first', round: true, expectedMembershipRevision: 1 });
      await vi.waitFor(() => expect(s.calls).toHaveLength(1));
      const queued = await s.groups.send(key, { operationId: 'queued-model', text: 'queued', round: true, expectedMembershipRevision: 1 });
      expect(first.modelSelection).toEqual(selection); expect(queued.modelSelection).toEqual(selection);
      const latest = (await s.groups.view(key)).group;
      await s.groups.setModel(key, { expectedModelRevision: latest.modelRevision ?? 0, modelSelection: { provider: 'synthetic', model: 'loopback' } });
      expect(s.calls[0]?.signal.aborted).toBe(false);
      release(); await s.settle(g);
      expect(s.calls).toHaveLength(4);
      expect(s.calls.every(call => JSON.stringify(call.route) === JSON.stringify(selection))).toBe(true);
      const next = await s.groups.send(key, { operationId: 'new-model', text: 'new', round: true, expectedMembershipRevision: 1 });
      await s.settle(g);
      expect(next.modelSelection).toEqual({ provider: 'synthetic', model: 'loopback' });
      expect(s.calls.at(-1)?.route).toEqual({ provider: 'synthetic', model: 'loopback', reasoningEffort: undefined });
      expect(Object.hasOwn(s.calls.at(-1)?.route ?? {}, 'reasoningEffort')).toBe(true);
    } finally { release?.(); await s.close(); }
  }));
});


describe('per-member group model overrides', () => {
  const a = { provider: 'alternate', model: 'second', reasoningEffort: 'high' };
  const b = { provider: 'synthetic', model: 'loopback', reasoningEffort: 'low' };
  it('strictly bounds unique member IDs and roundtrips the public record, turn and request codecs', () => {
    const row = { memberId: 'member-a', modelSelection: a };
    expect(groupMemberModelSelectionsSchema.parse([row])).toEqual([row]);
    for (const rows of [[row, row], [{ ...row, botId: 'alpha' }], [{ ...row, modelSelection: { ...a, secret: 'x' } }],
      Array.from({ length: 17 }, (_, index) => ({ ...row, memberId: `member-${index}` }))])
      expect(groupMemberModelSelectionsSchema.safeParse(rows).success).toBe(false);
    expect(groupSetModelSchema.safeParse({ expectedModelRevision: 0, memberId: '', modelSelection: null }).success).toBe(false);
    const method = groupsSpec.methods['dshBot.groups/setModel'];
    const input = { expectedModelRevision: 0, memberId: row.memberId, modelSelection: a };
    const decoded = method.parameters[1].codec.decode(input);
    expect(method.parameters[1].strictCodec.decode(method.parameters[1].strictCodec.encode(decoded))).toEqual(input);
    expect(groupRecordSchema.shape.memberModelSelections.safeParse([row, row]).success).toBe(false);
    expect(groupTurnSchema.shape.memberModelSelections.safeParse([row, row]).success).toBe(false);
  });
  it('gives stable member IDs independent models and efforts above group, Bot and DSH defaults without mutating them', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      for (const [id, bot] of f.bots) f.bots.set(id, { ...bot, name: 'Identical name', model: b });
      const botsBefore = structuredClone([...f.bots]), g = await s.createGroup(), key = groupKey(g);
      const members = (await s.groups.view(key)).members;
      const alphaId = need(members[0]).id, betaId = need(members[1]).id;
      await s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: a });
      await s.groups.setModel(key, { expectedModelRevision: 1, memberId: alphaId, modelSelection: b });
      await s.groups.send(key, { operationId: 'priority-group', text: 'same names', expectedMembershipRevision: 1 });
      await s.settle(g);
      expect(s.calls.map(call => call.route)).toEqual([b, a]);
      const changed = await s.groups.setModel(key, { expectedModelRevision: 2, memberId: betaId, modelSelection: a });
      expect(changed.memberModelSelections).toEqual([{ memberId: alphaId, modelSelection: b }, { memberId: betaId, modelSelection: a }]);
      const clearedDefault = await s.groups.setModel(key, { expectedModelRevision: 3, modelSelection: null });
      expect(clearedDefault.modelSelection).toBeUndefined(); expect(clearedDefault.memberModelSelections).toEqual(changed.memberModelSelections);
      const clearedMember = await s.groups.setModel(key, { expectedModelRevision: 4, memberId: alphaId, modelSelection: null });
      expect(clearedMember.memberModelSelections).toEqual([{ memberId: betaId, modelSelection: a }]);
      await s.groups.send(key, { operationId: 'priority-bot', text: 'Bot fallback', expectedMembershipRevision: 1 }); await s.settle(g);
      expect(s.calls.slice(-2).map(call => call.route)).toEqual([b, a]);
      const bot = need(f.bots.get('alpha')); const { model: _model, ...withoutModel } = bot; f.bots.set('alpha', withoutModel);
      await s.groups.send(key, { operationId: 'priority-dsh', text: 'DSH fallback', expectedMembershipRevision: 1 }); await s.settle(g);
      expect(s.calls.at(-2)?.route).toEqual({ provider: 'synthetic', model: 'loopback' });
      f.bots.set('alpha', bot);
      expect([...f.bots]).toEqual(botsBefore);
      expect(f.ctx.agentDefaultModel.currentSelection()).toEqual({ provider: 'synthetic', model: 'loopback' });
      await s.reopen(); expect((await s.groups.view(key)).group.memberModelSelections).toEqual(clearedMember.memberModelSelections);
      await s.groups.setModel(key, { expectedModelRevision: 5, modelSelection: b });
      const lastCleared = await s.groups.setModel(key, { expectedModelRevision: 6, memberId: betaId, modelSelection: null });
      expect(lastCleared.modelSelection).toEqual(b); expect(lastCleared.memberModelSelections).toBeUndefined();
    } finally { await s.close(); }
  }));
  it('shares one CAS across members and default, ignores background progress and detects member ABA', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g), members = (await s.groups.view(key)).members;
      const alphaId = need(members[0]).id, betaId = need(members[1]).id;
      const raced = await Promise.allSettled([
        s.groups.setModel(key, { expectedModelRevision: 0, memberId: alphaId, modelSelection: a }),
        s.groups.setModel(key, { expectedModelRevision: 0, memberId: betaId, modelSelection: b }),
      ]);
      expect(raced.filter(row => row.status === 'fulfilled')).toHaveLength(1);
      expect(raced.find(row => row.status === 'rejected')).toMatchObject({ reason: { code: 'dsh-bot/conflict' } });
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, modelSelection: null })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      await s.groups.send(key, { operationId: 'progress', text: 'progress', expectedMembershipRevision: 1 }); await s.settle(g);
      const changed = await s.groups.setModel(key, { expectedModelRevision: 1, memberId: alphaId, modelSelection: b });
      const restored = await s.groups.setModel(key, { expectedModelRevision: changed.modelRevision, memberId: alphaId, modelSelection: a });
      expect(restored.modelRevision).toBe(3);
      await expect(s.groups.setModel(key, { expectedModelRevision: 1, memberId: alphaId, modelSelection: null })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    } finally { await s.close(); }
  }));
  it('rejects unknown, disabled and recreated members and drops removed overrides before a fresh membership', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g), member = need((await s.groups.view(key)).members[0]);
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, memberId: 'unknown', modelSelection: a })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      const domain = s.domain;
      await domain.table('members').put(member.id, { ...member, enabled: false });
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, memberId: member.id, modelSelection: a })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      await domain.table('members').put(member.id, member);
      const bot = need(f.bots.get('alpha')); f.bots.set('alpha', { ...bot, createdAt: 2 });
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, memberId: member.id, modelSelection: a })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      f.bots.set('alpha', bot);
      s.resolveCallConfig.mockImplementationOnce(async selection => { f.bots.set('alpha', { ...bot, createdAt: 2 }); return selection; });
      await expect(s.groups.setModel(key, { expectedModelRevision: 0, memberId: member.id, modelSelection: a })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      expect((await s.groups.view(key)).group.modelRevision).toBeUndefined();
      f.bots.set('alpha', bot); f.bots.set('gamma', { ...bot, id: 'gamma' });
      const configured = await s.groups.setModel(key, { expectedModelRevision: 0, memberId: member.id, modelSelection: a });
      const removed = await s.groups.edit(key, { name: g.name, mode: g.mode, members: [beta, { botId: 'gamma', botCreatedAt: 1 }],
        expectedRevision: configured.revision, expectedMembershipRevision: 1, historyConfirmed: true });
      expect(removed.memberModelSelections).toBeUndefined(); expect(removed.modelRevision).toBe(2);
      await expect(s.groups.setModel(key, { expectedModelRevision: 2, memberId: member.id, modelSelection: null })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      const added = await s.groups.edit(key, { name: g.name, mode: g.mode, members: [alpha, beta],
        expectedRevision: removed.revision, expectedMembershipRevision: removed.membershipRevision, historyConfirmed: true });
      const replacement = need((await s.groups.view(key)).members.find(row => row.bot.botId === 'alpha' && row.removedAt === undefined));
      expect(replacement.id).not.toBe(member.id); expect(added.memberModelSelections).toBeUndefined(); expect(added.modelRevision).toBe(3);
      await expect(s.groups.setModel(key, { expectedModelRevision: 2, memberId: replacement.id, modelSelection: b })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    } finally { await s.close(); }
  }));
  it('freezes every member override at admission for queued work while active workers keep their route', () => withIntegrations(async f => {
    const s = await fixture(f, 30_000); let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
    try {
      f.registry.config.groupConcurrentMembers = 1;
      const g = await s.createGroup('member-snapshot', 'mention'), key = groupKey(g), members = (await s.groups.view(key)).members;
      const alphaId = need(members[0]).id, betaId = need(members[1]).id;
      await s.groups.setModel(key, { expectedModelRevision: 0, memberId: alphaId, modelSelection: a });
      await s.groups.setModel(key, { expectedModelRevision: 1, memberId: betaId, modelSelection: b });
      s.setOnStart(async (_input, index) => { if (index === 1) await gate; return answer('member snapshot'); });
      const first = await s.groups.send(key, { operationId: 'active', text: 'first', round: true, expectedMembershipRevision: 1 });
      await vi.waitFor(() => expect(s.calls).toHaveLength(1));
      const queued = await s.groups.send(key, { operationId: 'queued', text: 'queued', round: true, expectedMembershipRevision: 1 });
      expect(queued.memberModelSelections).toEqual(first.memberModelSelections);
      await s.groups.setModel(key, { expectedModelRevision: 2, memberId: alphaId, modelSelection: b });
      await s.groups.setModel(key, { expectedModelRevision: 3, memberId: betaId, modelSelection: a });
      expect(s.calls[0]?.signal.aborted).toBe(false); release(); await s.settle(g);
      expect(s.calls.map(call => call.route)).toEqual([a, b, a, b]);
      await s.groups.send(key, { operationId: 'new', text: 'new', round: true, expectedMembershipRevision: 1 }); await s.settle(g);
      expect(s.calls.slice(-2).map(call => call.route)).toEqual([b, a]);
    } finally { release?.(); await s.close(); }
  }));
});

it('member-only removal aborts precisely its active worker and cancels its pending work while retained workers continue', () => withIntegrations(async f => {
  const s = await fixture(f, 30_000);
  try {
    const base = need(f.bots.get('alpha'));
    f.bots.set('gamma', { ...base, id: 'gamma', name: 'Gamma' });
    f.bots.set('delta', { ...base, id: 'delta', name: 'Delta' });
    f.registry.config.groupConcurrentMembers = 2;
    const gamma = { botId: 'gamma', botCreatedAt: 1 }, delta = { botId: 'delta', botCreatedAt: 1 };
    const g = await s.groups.create({ operationId: 'member-removal-running', name: 'Running', mode: 'mention',
      members: [alpha, beta, gamma, delta], historyConfirmed: true }), key = groupKey(g);
    s.setBehavior('hold');
    const turn = await s.groups.send(key, { operationId: 'four-running', text: 'All work', round: true, expectedMembershipRevision: 1 });
    await vi.waitFor(() => expect(s.calls).toHaveLength(2));
    const originalBots = structuredClone([...f.bots.values()]);
    const result = await s.groups.editMembers(key, { operationId: 'remove-running-and-pending',
      expectedRevision: g.revision, expectedMembershipRevision: g.membershipRevision, members: [beta, delta] });
    expect(result.status).toBe('saved');
    expect(s.calls.find(call => call.preset === 'bot-alpha')?.signal.aborted).toBe(true);
    expect(s.calls.find(call => call.preset === 'bot-beta')?.signal.aborted).toBe(false);
    expect(s.calls.some(call => call.preset === 'bot-gamma')).toBe(false);
    const view = await s.groups.view(key);
    expect(view.deliveries.find(delivery => delivery.turnId === turn.id && delivery.bot.botId === 'gamma'))
      .toMatchObject({ state: 'cancelled', reasonCode: 'member-removed' });
    expect(view.turns.some(row => row.id === turn.id)).toBe(true);
    expect(view.messages.some(message => message.text === 'All work')).toBe(true);
    expect([...f.bots.values()]).toEqual(originalBots);
    expect(view.members.filter(member => member.removedAt === undefined).map(member => member.bot)).toEqual([beta, delta]);
  } finally { await s.close(); }
}));

describe('group diagnostics and older message lookup (#54)', () => {
  it('hasMessage finds earlier root messages beyond a small view page and returns false for unknown ids', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      await s.groups.send(key, { operationId: 'first-msg', text: 'first message', expectedMembershipRevision: 1 });
      await s.settle(g);
      await s.groups.send(key, { operationId: 'second-msg', text: 'second message', expectedMembershipRevision: 1 });
      await s.settle(g);
      const full = await s.groups.view(key);
      const earliest = need(full.messages[0]);
      const paged = await s.groups.view(key, { limit: 1 });
      expect(paged.hasEarlier).toBe(true);
      expect(paged.messages.some(message => message.id === earliest.id)).toBe(false);
      await expect(s.groups.hasMessage(key, earliest.id)).resolves.toBe(true);
      await expect(s.groups.hasMessage(key, 'nonexistent-message')).resolves.toBe(false);
    } finally { await s.close(); }
  }));
  it('logs strictly redacted metadata without leaking sensitive error messages, names, or codes on recovery-needed', () => withIntegrations(async f => {
    const s = await fixture(f, 30_000);
    const warn = vi.spyOn(f.ctx.logger, 'warn');
    const prompt = vi.fn(async () => ({ messageId: 'unused' }));
    Object.assign(f.ctx.subagents, { prompt });
    try {
      s.setBehavior('hold');
      const g = await s.createGroup(), key = groupKey(g), members = (await s.groups.view(key)).members;
      const t = await s.groups.send(key, { operationId: 'log-turn', text: 'start', memberIds: [need(members[0]).id], expectedMembershipRevision: 1 });
      await vi.waitFor(() => expect(s.calls).toHaveLength(1));
      const d = need((await s.groups.view(key)).deliveries[0]);
      const sentinel = 'PRIVATE-DRAFT-token-review-sentinel';
      const poisoned = Object.assign(new Error(`flush failed for ${sentinel} /Users/private/secret`), {
        name: `PoisonedName-${sentinel}`,
        code: `POISONED-CODE-${sentinel}`,
      });
      s.flush.mockRejectedValueOnce(poisoned);
      await expect(s.groups.send(key, {
        operationId: 'log-followup',
        text: sentinel,
        expectedMembershipRevision: 1,
        followup: { turnId: t.id, deliveryId: d.id },
      })).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      const matching = warn.mock.calls.find(call => String(call[0]).includes('Group follow-up dispatch failed'));
      expect(matching).toBeTruthy();
      expect(matching?.[1]).toEqual({ groupId: g.id, turnId: t.id, deliveryId: d.id, phase: 'flush', errorName: 'unknown' });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(sentinel);
    } finally { await s.close(); }
  }));
});

it('a group with its own simultaneous-member limit runs that many, while a group without one keeps the plugin default', () => withIntegrations(async f => {
  const s = await fixture(f, 30_000);
  try {
    const base = need(f.bots.get('alpha'));
    for (const id of ['gamma', 'delta', 'epsilon', 'zeta', 'eta']) f.bots.set(id, { ...base, id, name: id });
    const bot = (botId: string) => ({ botId, botCreatedAt: 1 });
    f.registry.config.groupConcurrentMembers = 2;
    const ownIds = ['alpha', 'beta', 'gamma', 'delta'], defaultIds = ['epsilon', 'zeta', 'eta'];
    const own = await s.groups.create({ operationId: 'own-limit', name: 'Own limit', mode: 'mention',
      members: [alpha, beta, bot('gamma'), bot('delta')], historyConfirmed: true });
    const fallback = await s.groups.create({ operationId: 'default-limit', name: 'Default limit', mode: 'mention',
      members: defaultIds.map(bot), historyConfirmed: true });
    // New and older records carry no value of their own until the owner sets one.
    expect(own).not.toHaveProperty('concurrentMembers');
    for (const concurrentMembers of [0, 17, 2.5]) {
      await expect(s.groups.setConcurrency(groupKey(own), { concurrentMembers, expectedConcurrentMembers: null })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
    }
    await expect(s.groups.setConcurrency(groupKey(own), { concurrentMembers: 3, expectedConcurrentMembers: 4 })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    const saved = await s.groups.setConcurrency(groupKey(own), { concurrentMembers: 3, expectedConcurrentMembers: null });
    expect(saved.concurrentMembers).toBe(3);
    expect(saved.modelRevision ?? 0).toBe(own.modelRevision ?? 0);
    await s.reopen();
    expect((await s.groups.view(groupKey(own))).group.concurrentMembers).toBe(3);
    expect((await s.groups.view(groupKey(fallback))).concurrentMembersDefault).toBe(2);
    s.setBehavior('hold');
    const count = (ids: string[]) => s.calls.filter(call => ids.some(id => call.preset === `bot-${id}`)).length;
    await s.groups.send(groupKey(own), { operationId: 'own-wave', text: 'All work', round: true, expectedMembershipRevision: 1 });
    await s.groups.send(groupKey(fallback), { operationId: 'default-wave', text: 'All work', round: true, expectedMembershipRevision: 1 });
    await vi.waitFor(() => { expect(count(ownIds)).toBe(3); expect(count(defaultIds)).toBe(2); });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect([count(ownIds), count(defaultIds)]).toEqual([3, 2]);
    // Raising this group's own value admits its queued member at once; the other group is unaffected.
    await s.groups.setConcurrency(groupKey(own), { concurrentMembers: 4, expectedConcurrentMembers: 3 });
    await vi.waitFor(() => expect(count(ownIds)).toBe(4));
    expect(count(defaultIds)).toBe(2);
    const cleared = await s.groups.setConcurrency(groupKey(own), { concurrentMembers: null, expectedConcurrentMembers: 4 });
    expect(cleared).not.toHaveProperty('concurrentMembers');
    expect((await s.groups.view(groupKey(own))).group).not.toHaveProperty('concurrentMembers');
    for (const g of [own, fallback]) for (const turn of (await s.groups.view(groupKey(g))).turns) {
      await s.groups.cancel(groupKey(g), turn.id, turn.revision).catch(() => {});
    }
  } finally { await s.close(); }
}));

describe('per-group flexible leader routing', () => {
  it('persists a leader, gives it quotes and role hits, honors direct mentions and supports opt-out', () => withIntegrations(async f => {
    const s = await fixture(f, 30_000);
    try {
      Object.assign(f.registry, { list: async () => [...f.bots.values()] });
      const request = { operationId: 'flexible', name: 'Team', members: [alpha, beta], mode: 'natural' as const,
        memberRoles: [{ bot: alpha, role: 'UI 迁移' }], onDemand: true, historyConfirmed: true };
      const group = await s.groups.create(request), key = groupKey(group);
      const edit = async (leader: typeof beta | null) => {
        const { group: g } = await s.groups.view(key);
        return s.groups.edit(key, { expectedMembershipRevision: 1, expectedRevision: g.revision,
          name: g.name, members: [alpha, beta], mode: 'natural', leader });
      };
      await expect(edit({ ...beta, botCreatedAt: 999 })).rejects.toMatchObject({ code: 'dsh-bot/leader-unavailable' });
      await edit(beta);
      await s.reopen();
      const current = await s.groups.view(key);
      expect(current.group.leader).toEqual(beta);
      const primary = need(current.members.find(member => member.bot.botId === beta.botId));
      const other = need(current.members.find(member => member.bot.botId === alpha.botId));
      const send = async (text: string, replyTo?: string) => {
        const turn = await s.groups.sendOwner(key, { operationId: crypto.randomUUID(), text, replyTo, expectedMembershipRevision: 1 });
        await s.settle(group);
        return turn;
      };
      const direct = await send('@alpha 你好');
      expect(direct.orderedMemberIds).toEqual([other.id]);
      expect(direct.leaderMemberId).toBeUndefined();
      const forwarded = await send('@alpha 这是我给 beta 发的内容：@beta 你来主导，等他给你派发任务');
      expect(forwarded.orderedMemberIds).toEqual([other.id]);
      expect(forwarded.leaderMemberId).toBeUndefined();
      const asked=await send('问一下 alpha：当前状态如何？');
      expect(asked.orderedMemberIds).toEqual([other.id]);
      expect(asked.leaderMemberId).toBeUndefined();
      const quote = need((await s.groups.view(key)).messages.find(m => m.turnId === direct.id && m.speaker));
      for (const text of ['刚才是已经执行了一次完整的迁移吗', '为什么是直接发给了A2H UI迁移@A2H-leader', '请让 alpha 检查 UI 迁移']) {
        const turn = await send(text, text.startsWith('刚才') ? quote.id : undefined);
        expect(turn.routing?.reason).toBe('leader');
        expect(turn.leaderMemberId).toBe(primary.id);
        expect(turn.orderedMemberIds).toEqual([primary.id]);
      }
      expect((await send('@beta 请安排一次检查')).leaderMemberId).toBe(primary.id);
      expect((await send('@everyone hello')).orderedMemberIds).toEqual([other.id, primary.id]);
      const quiet = { kind: 'mentions' as const };
      const setPreference = async (replyMode: typeof quiet | null) => s.groups.setReplyMode(key, {
        expectedRevision: (await s.groups.view(key)).group.revision, replyMode,
      });
      await setPreference(quiet);
      const silent = await s.groups.sendOwner(key, { operationId: crypto.randomUUID(), text: 'A note',
        expectedMembershipRevision: 1, expectedReplyMode: quiet });
      expect(silent.orderedMemberIds).toEqual([]);
      expect(silent.leaderMemberId).toBeUndefined();
      await setPreference(null);
      expect((await send('Continue after clearing preference')).leaderMemberId).toBe(primary.id);
      await edit(null);
      expect((await send('看看 UI 迁移')).orderedMemberIds).toEqual([other.id]);
      await edit(beta);
      const old = need(f.bots.get('beta'));
      f.bots.set('beta', { ...old, createdAt: 999 });
      await expect(send('UI 迁移')).rejects.toMatchObject({ code: 'dsh-bot/leader-unavailable' });
    } finally { await s.close(); }
  }));

  it.each(['codex','claude-code'] as const)('delegates to %s only with an owner grant and records its real thread receipt',engine=>withIntegrations(async f=>{
    const s=await fixture(f,30000), scopes:Array<{dispose():void}>=[], flow=await flowFixture();
    try {
      flow.current.set(beta.botId,beta.botCreatedAt);
      Object.assign(f.registry,flow.registry(),{list:async()=>[...f.bots.values()]});
      const g=await s.groups.create({operationId:'team',name:'Team',members:[alpha,beta],mode:'natural',
        leader:alpha,supervision:true,historyConfirmed:true});
      const key=groupKey(g),memberId=need((await s.groups.view(key)).members.find(m=>m.bot.botId===beta.botId)).id;
      const run=vi.fn<GroupEngines['run']>(async (_state,_g,_bot,grant,_id,text,_signal,publish)=>{
        expect(grant).toMatchObject({engine,memberId,write:false,once:false});
        expect(text).toContain('External check');
        await publish('ENGINE_OK','thread-123',async()=>{});
      });
      engines.set(f.registry,{inherits:(bot:typeof beta)=>bot.botId===beta.botId,
        options:()=>[{memberId,inherited:true,engine,scope:'route',directory:f.root,writable:true}],
        approved:(scope:string,proof:string)=>scope==='route' && proof==='fresh',invalidate:async()=>{},close:async()=>{},run} as never);
      const grant={memberId,engine,scope:'fresh',write:false,instructions:false,delegate:true};
      const req={expectedMembershipRevision:1,text:'Check engine',operationId:'grant'};
      for (const denied of [{write:true},{scope:'stale'}]) {
        await expect(s.groups.sendOwner(key,{...req,engines:[{...grant,...denied}]})).rejects.toThrow('approval-denied');
      }
      f.registry.config.selfSkillBotIds=[beta.botId];
      await expect(s.groups.sendOwner(key,{...req,engines:[grant]})).rejects.toThrow('approval-denied');
      f.registry.config.selfSkillBotIds=[];
      s.setOnStart(async(input,index)=>{
        const worker = f.createAgent(input.childId); scopes.push(worker.scope);
        worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(), isSeeded: false,
          parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
        Object.assign(worker.value, { inject: vi.fn() });
        await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
        await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
        expect(input.request.agentPreset).toBe('bot-alpha');
        if (index===1) {
          const result=await worker.agent.ctx.tools.execute({agent:worker.agent,name:'group_message',
            arguments:{action:'send',text:'External check',to:memberId,kind:'request'},callId:ToolCallId('assign'),signal:new AbortController().signal});
          expect(result.isError,JSON.stringify(result)).toBe(false);
          return answer('PRELIMINARY');
        }
        return answer('FINAL');
      });
      await s.groups.sendOwner(key,{...req,engines:[grant]});
      const v=await s.settle(g);
      expect(run).toHaveBeenCalledOnce();
      const delivery=need(v.deliveries.find(d=>d.memberId===memberId));
      expect(s.domain.table('deliveries').get(delivery.id)).toMatchObject({state:'completed',codexThread:'thread-123'});
      expect(delivery.codexThread).toBeUndefined();
      expect(v.turns[0]?.delegatedEngines).toBeUndefined();
      expect(v.turns[0]?.state).toBe('idle');
      expect((await s.groups.view(key,{},true)).taskIndex?.rows[0]?.plan?.[0]?.state).toBe('submitted');
    } finally { engines.delete(f.registry);await s.close();for (const scope of scopes) await scope.dispose();await flow.close(); }
  }));

  it.each(['accept','repair','invalid'])('runs supervised work through an independent reviewer (%s)', scenario=>withIntegrations(async f=>{
    const s=await fixture(f,30_000), scopes:Array<{dispose():void}>=[];
    try {
      Object.assign(f.registry,{list:async()=>[...f.bots.values()]});
      f.bots.set('gamma',{...need(f.bots.get('beta')),id:'gamma',name:'Gamma'});
      const g=await s.groups.create({operationId:'plan',name:'Team',members:[alpha,beta,{...beta,botId:'gamma'}],
        mode:'natural',leader:alpha,supervision:true,historyConfirmed:true});
      const key=groupKey(g),members=(await s.groups.view(key)).members;
      const writer=need(members.find(m=>m.bot.botId==='beta')).id, reviewer=need(members.find(m=>m.bot.botId==='gamma')).id;
      let reviews=0,attempt=0,successors=0;
      s.setOnStart(async(input,index)=>{
        const prompt=need(input.request.prompt[0]).text;
        const worker = f.createAgent(input.childId); scopes.push(worker.scope);
        worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(), isSeeded: false,
          parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
        Object.assign(worker.value, { inject: vi.fn() });
        await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
        await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
        if (input.request.agentPreset==='bot-alpha') {
          if (index>1 && (scenario!=='repair'||reviews!==1)) return answer('FINAL');
          const spec={key:'draft',to:writer,reviewer,independent:true,text:index===1?'Write proof':'Repair proof',criteria:'evidence'};
          const plan=index===1?[spec,{key:'release',to:writer,text:'Release',after:['draft'],criteria:'publish'}]:[{...spec,replaces:1}];
          const result=await worker.agent.ctx.tools.execute({agent:worker.agent,name:'group_message',
            arguments:{action:'plan',text:JSON.stringify(plan)},callId:ToolCallId(`plan-${index}`),signal:new AbortController().signal});
          expect(result.isError,JSON.stringify(result)).toBe(false);
          return answer('PRELIMINARY');
        }
        if (input.request.agentPreset==='bot-gamma') {
          expect(prompt).toContain('independent reviewer');
          expect(prompt).toContain(`EVIDENCE_${attempt}`);
          reviews++;
          return answer(scenario==='invalid'?'yes':scenario==='repair'&&reviews===1?'[FAIL] missing example':'[PASS] checked example');
        }
        if (prompt.includes('[release] Release')) {
          successors++;
          expect(prompt).toContain(`EVIDENCE_${attempt}`);
          return answer('RELEASED');
        }
        return answer(`EVIDENCE_${++attempt}`);
      });
      const request={operationId:'controlled',expectedMembershipRevision:1,text:'Build a project'};
      await s.groups.sendOwner(key,request);
      const v=await s.settle(g);
      const steps=(await s.groups.view(key,{},true)).taskIndex?.rows.flatMap(r=>r.plan??[])??[];
      expect(reviews,JSON.stringify([steps,v.deliveries.map(d=>[d.state,d.reasonCode])])).toBe(scenario==='repair'?2:1);
      expect(successors).toBe(scenario==='invalid'?0:1);
      if (scenario==='repair') expect(steps[0]?.verification?.verdict).toBe('fail');
      expect(steps.findLast(row=>row.key==='draft')?.state).toBe(scenario==='invalid'?'blocked':'submitted');
      expect(v.turns[0]?.state).toBe(scenario==='invalid'?'partial':'idle');
      expect(v.messages.filter(m=>m.text==='FINAL')).toHaveLength(scenario==='invalid'?0:1);
      const count=s.calls.length;
      await s.groups.sendOwner(key,request);
      expect(s.calls).toHaveLength(count);
    } finally { await s.close(); for (const scope of scopes) await scope.dispose(); }
  }));

  it.each(['completed', 'blocked', 'cancelled'] as const)('isolates a new plan after a %s plan using the same member and step keys', outcome => withIntegrations(async f => {
    const s = await fixture(f, 30_000), scopes: Array<{ dispose(): void }> = [];
    try {
      Object.assign(f.registry, { list: async () => [...f.bots.values()] });
      const g = await s.groups.create({ operationId: 'reuse', name: 'Team', members: [alpha, beta],
        mode: 'natural', leader: alpha, supervision: true, historyConfirmed: true });
      const key = groupKey(g);
      const to = need((await s.groups.view(key)).members.find(m => m.bot.botId === 'beta')).id;
      const plan = [
        { key: 'draft', to, text: 'Prepare evidence', criteria: 'source' },
        { key: 'check', to, text: 'Check evidence', criteria: 'verdict', after: ['draft'] },
      ];
      for (const project of ['first', 'second']) {
        const result = project === 'first' ? outcome : 'completed';
        const stages: string[] = [];
        let opening = true, summaries = 0;
        s.setOnStart(async input => {
          const prompt = need(input.request.prompt[0]).text;
          const data: { question: string; history: Array<{ currentReport?: boolean; text: string }> } = JSON.parse(need(prompt.split('\n').at(-1)));
          if (input.request.agentPreset === 'bot-beta') {
            if (data.question.includes('[draft] Prepare evidence')) {
              stages.push('draft');
              if (result === 'cancelled') {
                await new Promise<void>(resolve => input.signal.addEventListener('abort', () => resolve(), { once: true }));
                return answer('LATE');
              }
              return answer(result === 'blocked' ? '[BLOCKED] Missing source' : `SOURCE_${project}`);
            }
            expect(data.question).toContain('[check] Check evidence');
            expect(data.history.map(m => m.text)).toContain(`SOURCE_${project}`);
            stages.push('check');
            return answer(`CHECKED_${project}`);
          }
          if (!opening) {
            summaries++;
            if (result === 'completed') {
              expect(data.history.filter(m => m.currentReport).map(m => m.text))
                .toEqual([`SOURCE_${project}`, `CHECKED_${project}`]);
            }
            return answer(`FINAL_${project}`);
          }
          opening = false;
          const worker = f.createAgent(input.childId); scopes.push(worker.scope);
          worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(),
            isSeeded: false, parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
          Object.assign(worker.value, { inject: vi.fn() });
          await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
          await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
          const receipt = await worker.agent.ctx.tools.execute({ agent: worker.agent, name: 'group_message',
            arguments: { action: 'plan', text: JSON.stringify(plan) }, callId: ToolCallId(`plan-${project}`), signal: input.signal });
          expect(receipt.isError, JSON.stringify(receipt)).toBe(false);
          return answer('PRELIMINARY');
        });
        const turn = await s.groups.sendOwner(key, { operationId: project, expectedMembershipRevision: 1, text: `New task: ${project}` });
        if (result === 'cancelled') {
          await vi.waitFor(() => expect(stages).toEqual(['draft']));
          await s.groups.cancel(key, turn.id, need((await s.groups.view(key)).turns.find(t => t.id === turn.id)).revision);
        }
        const view = await s.settle(g);
        expect(stages).toEqual(result === 'completed' ? ['draft', 'check'] : ['draft']);
        expect(summaries).toBe(result === 'cancelled' ? 0 : 1);
        expect(view.messages.filter(m => m.turnId === turn.id && m.text === `FINAL_${project}`)).toHaveLength(result === 'completed' ? 1 : 0);
        expect(view.messages.some(m => m.text === 'LATE' || m.text === 'PRELIMINARY')).toBe(false);
        const row = need((await s.groups.view(key, {}, true)).taskIndex?.rows.find(r => r.turnId === turn.id));
        expect(row.root).toBe(turn.id);
        expect(row.plan?.map(step => step.state)).toEqual(result === 'completed' ? ['submitted', 'submitted'] : [result, result]);
        if (result === 'completed') expect(row.plan?.[1]?.inputs).toEqual([{ key: 'draft', version: row.plan?.[0]?.version }]);
      }
    } finally { await s.close(); for (const scope of scopes) await scope.dispose(); }
  }));

  it.each([1, 3])('waits for the whole team and publishes exactly one summary with concurrency %s', concurrency => withIntegrations(async f => {
    const s = await fixture(f, 30_000), scopes: Array<{ dispose(): void }> = [];
    try {
      Object.assign(f.registry, { list: async () => [...f.bots.values()] });
      f.registry.config.groupConcurrentMembers = concurrency;
      f.bots.set('gamma', { ...need(f.bots.get('beta')), id: 'gamma', name: 'Gamma' });
      const g = await s.groups.create({ operationId: 'lead-team', name: 'Team', members: [alpha, beta, { ...beta, botId: 'gamma' }],
        mode: 'natural', leader: alpha, historyConfirmed: true });
      const key = groupKey(g), members = (await s.groups.view(key)).members;
      const done = new Set<string>();
      s.setOnStart(async (input, index) => {
        const prompt = need(input.request.prompt[0]).text;
        const worker = f.createAgent(input.childId); scopes.push(worker.scope);
        worker.value.session = Session.create(input.childId, undefined, { version: 4, id: input.childId, createdAt: Date.now(), isSeeded: false,
          parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
        Object.assign(worker.value, { inject: vi.fn() });
        await worker.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { worker.value.ctx = ctx; } }).await();
        await f.ctx.serial(scopeTarget(worker.agent, worker.agent), 'agent/created', { agent: worker.agent, source: 'startup' });
        if (index === 1) {
          expect(prompt).toContain('You are the group leader');
          const call = { agent: worker.agent, name: 'group_message', arguments: { action: 'send',
            targets: members.slice(1).map(m => m.id), text: 'Verify evidence', requestReply: true },
            callId: ToolCallId('assign'), signal: new AbortController().signal };
          const result = await worker.agent.ctx.tools.execute(call);
          expect(result.isError, JSON.stringify(result)).toBe(false);
          return answer('PRELIMINARY');
        }
        expect(isOwnedGroupTool(worker.agent, 'group_message')).toBe(false);
        if (input.request.agentPreset === 'bot-alpha') {
          expect(done.size).toBe(2);
          expect(prompt).toContain('final summary');
          expect(prompt).toContain('REPORT_bot-beta');
          expect(prompt).toContain('REPORT_bot-gamma');
          return answer('FINAL');
        }
        expect(prompt).toContain('specialist reporting');
        if (input.request.agentPreset === 'bot-beta') await new Promise(resolve => setTimeout(resolve, 20));
        done.add(input.request.agentPreset);
        return answer(`REPORT_${input.request.agentPreset}`);
      });
      const request = { operationId: 'verify', expectedMembershipRevision: 1, text: 'Check and summarize' };
      await s.groups.sendOwner(key, request);
      const v = await s.settle(g);
      expect(v.turns[0]?.state).toBe('idle');
      expect(v.messages.at(-1)?.text).toBe('FINAL');
      expect(v.messages.some(m => m.text === 'PRELIMINARY')).toBe(false);
      expect(v.deliveries.filter(d => d.id.startsWith('group-summary:'))).toHaveLength(1);
      await s.groups.sendOwner(key, request);
      expect(s.calls).toHaveLength(4);
    } finally { await s.close(); for (const scope of scopes) await scope.dispose(); }
  }));
});
