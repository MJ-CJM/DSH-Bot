import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { describe, expect, it } from 'vitest';
import { bindings } from '../../src/host/data-flow/agent-binding.js';
import { independentMemoryOwner } from '../../src/host/memory/cleanup-scope.js';
import { reserveExchangeSource } from '../../src/host/memory/exchange-lease.js';
import { beginWorkspaceStep, matchesWorkspaceCall } from '../../src/host/memory/stopped-chat.js';
import { alpha, beta, flowFixture } from './managed-flow-fixture.js';
import { v2Fixture } from './v2-fixtures.js';

function main() {
  const id = SessionId('alpha-root');
  const session = Session.create(id, [], { id, version: 4, createdAt: 3, isSeeded: false, agentPreset: 'bot-alpha' }, SessionLogOffset(0));
  const agent = { id, session, ctx: {} } as unknown as Agent;
  bindings.set(agent, alpha);
  const ctx = { get: (name: string) => name === 'agentPresets' ? { composedPreset: () => 'bot-alpha' }
    : { botSnapshot: () => alpha, mainSessions: { isBoundLiveMain: () => true } } } as unknown as Context;
  const invoke = (name: string, args: object, step: number) => {
    const turn = 1, callId = ToolCallId(randomUUID());
    const block = { type: 'tool-call' as const, id: callId, name, arguments: JSON.stringify(args) };
    session.append('step/start', { turn, step });
    session.append('assistant/message', { turn, step, stream: [], message: createAssistantMessage({
      source: { provider: 'mock', model: 'mock' }, content: [block],
    }) }, { surfaceOp: 'append' });
    return session.append('tool/call', { turn, step, name, callId, arguments: block.arguments });
  };
  return { ctx, agent, session, invoke };
}

describe('workspace recovery after failed teammate calls', () => {
  it('keeps an independently delivered group prompt out of the private main only with matching worker evidence', async () => {
    const v = await v2Fixture(), { ctx, agent } = main();
    try {
      await v.beta.save({ content: 'unrelated' });
      await v.store.removeByBot('beta');
      const label = { readers: [alpha], originTrust: 'candidate' as const, sourceVersions: [], grants: [], restrictions: [] };
      await v.kernel.domain.table('flow_sessions').put(agent.id, { sessionId: agent.id, label });
      const owner = () => independentMemoryOwner(ctx, agent, v.kernel, 'bot-', []);
      const id = randomUUID(), source = 'group-context-123';
      const envelope = { outlet: 'group-input' as const, content: 'member prompt',
        label: { ...label, groupCopies: [randomUUID()], restrictions: ['no-egress' as const] },
        binding: { userScope: v.kernel.scope.scope.id, bot: alpha, target: { kind: 'bot' as const, bot: alpha },
          invocation: `${source}/call`, payloadVersion: randomUUID(), epoch: v.kernel.epoch,
          policyRevision: v.kernel.policyRevision, sourceVersions: [], sourceRefs: [] } };
      const rows = v.kernel.domain.table('flows');
      await rows.put(id, { id, state: 'delivered', envelope });
      expect(owner()).toBeUndefined();
      const get = ctx.get.bind(ctx);
      Object.assign(ctx, { get: (name: string) => name === 'dshBotGroups' ? {
        isWorkerInput: (receipt: string, session: string, call: string) => receipt === id && session === source && call === 'call',
      } : get(name as 'dshBots') });
      expect(owner()).toEqual(alpha);
      await rows.put(id, { id, state: 'delivered', envelope: { ...envelope,
        binding: { ...envelope.binding, invocation: `${source}/other` } } });
      expect(owner()).toBeUndefined();
      await rows.put(id, { id, state: 'delivered', envelope: { ...envelope, outlet: 'message' } });
      expect(owner()).toBeUndefined();
    } finally { await v.close(); }
  });
  it('continues from exact native refusals but never treats unverified tool data as a refusal', async () => {
    const v = await v2Fixture();
    try {
      await v.beta.save({ content: 'unrelated' });
      await v.store.removeByBot('beta');
      const next = (name: string, args: object, error: string, linked = true, isError = true) => {
        const { ctx, agent, session, invoke } = main();
        const call = invoke(name, args, 1);
        const message = createToolResultMessage({ callId: call.data.callId, isError,
          content: [{ type: 'text', text: `Error: ${error}` }] });
        session.append('tool/result', { turn: 1, step: 1, message }, { surfaceOp: 'append', ...(linked ? { sourceEventSeqs: [call.seq] } : {}) });
        const proof = beginWorkspaceStep(ctx, agent, v.kernel, alpha, [], 1, 2);
        const user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'run pwd' }] });
        expect(!!beginWorkspaceStep(ctx, agent, v.kernel, alpha, [user], 2, 1)).toBe(!!proof);
        if (!proof) return false;
        const command = { command: 'pwd' }, { data: { callId } } = invoke('bash', command, 2);
        return matchesWorkspaceCall(agent, proof, { callId, rootCallId: callId, name: 'bash', arguments: command,
          token: Symbol('registry') as import('@deepseek-ai/dsh-tools').ToolExecutionToken });
      };
      const valid = { targetBotId: 'beta', task: 'status' }, invalid = { ...valid, mode: 'ask' };
      expect(next('bot_delegate', invalid, 'Invalid delegate arguments')).toBe(true);
      expect(next('bot_delegate', valid, 'Invalid delegate arguments')).toBe(false);
      for (const error of ['Native spawn is unavailable', 'Native delegation unavailable',
        'Background notices cannot start another delegation chain', 'Delegate request could not be accepted',
        'the user rejected tool "bot_delegate"', 'DSH-Bot: not-found']) {
        expect(next('bot_delegate', valid, error), error).toBe(true);
        expect(next('bot_delegate', valid, `${error}\nprivate data`)).toBe(false);
      }
      const send = { action: 'send', to: 'beta', content: 'status', mode: 'ask' };
      expect(next('bot_message', send, 'approval for tool "bot_message" was cancelled')).toBe(true);
      expect(next('bot_message', send, 'the user rejected tool "bot_delegate"')).toBe(false);
      expect(next('bot_message', send, 'Native spawn is unavailable')).toBe(false);
      expect(next('bot_delegate', valid, 'Native spawn is unavailable', false)).toBe(false);
      expect(next('bot_delegate', valid, 'Native spawn is unavailable', true, false)).toBe(false);
      expect(next('unknown_tool', {}, 'Native spawn is unavailable')).toBe(false);
    } finally { await v.close(); }
  });

  it('keeps an isolated worker startup failure unknown without blocking the main session', async () => {
    const v = await flowFixture(), { ctx, agent } = main();
    try {
      await v.f.beta.save({ content: 'unrelated' });
      await v.f.store.removeByBot('beta');
      const label = { originTrust: 'candidate' as const, grants: [], restrictions: [], sourceVersions: [], readers: [alpha] };
      await v.flow.inherit(agent.session.id, label);
      const source = randomUUID(), readers = [alpha, beta];
      await v.flow.inherit(source, { ...label, readers });
      const owner = () => independentMemoryOwner(ctx, agent, v.f.kernel, 'bot-', []);
      expect(owner()).toEqual(alpha);
      const release = reserveExchangeSource(source, v.f.kernel, { workId: 'work', operationId: 'a'.repeat(64),
        from: alpha, to: beta, phase: 'draft' }, () => true);
      const input = v.flow.draft('delegate-input', alpha, source, `${'a'.repeat(64)}:draft`, { kind: 'bot', bot: alpha }, '[]');
      let id: string;
      try {
        id = await v.flow.admit(input);
        await expect(v.flow.dispatch(id, async () => { throw new Error('spawn failed'); })).rejects.toThrow('spawn failed');
      } finally { release(); }
      const flows = v.f.kernel.domain.table('flows');
      expect(flows.get(id)?.state).toBe('unknown');
      expect(owner()).toEqual(alpha);
      await expect(v.flow.admit(input)).rejects.toThrow();
      for (const envelope of [{ ...input, outlet: 'message' as const },
        { ...input, outlet: 'delegate-result' as const },
        { ...input, binding: { ...input.binding, bot: beta, invocation: input.binding.invocation.replace(':draft', ':reply') } },
        { ...input, binding: { ...input.binding, invocation: `${source}/ordinary` } },
        { ...input, label: { ...input.label, restrictions: ['no-egress' as const] } }]) {
        await flows.put(id, { id, state: 'unknown', envelope });
        expect(owner()).toBeUndefined();
      }
      await flows.put(id, { id, state: 'unknown', envelope: input });
      const receiptId = randomUUID();
      await v.f.kernel.domain.table('receipts').put(receiptId, { id: receiptId, sessionId: source,
        state: 'read', epoch: v.f.kernel.epoch, versionIds: [randomUUID()] });
      expect(owner()).toBeUndefined();
    } finally { await v.close(); }
  });
});
