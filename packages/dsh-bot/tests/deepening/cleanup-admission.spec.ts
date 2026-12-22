import { describe, expect, it, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import { createSystemMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import { MemoryAdmission } from '../../src/host/memory/admission.js';
import { contaminatedHeads } from '../../src/host/memory/history-proof.js';
import { fixture, input } from './fixtures.js';
import { v2Fixture } from './v2-fixtures.js';
import { ForgetPreviews } from '../../src/host/memory/forget-preview.js';
import { ForgetRunner } from '../../src/host/memory/forget-runner.js';
import { MemoryForgetting } from '../../src/host/memory/forget-service.js';
import type { DshBotRegistry } from '../../src/host/registry.js';

describe('B4 production cleanup admission and provenance', () => {
  it('captures the complete native request with zero adapter calls, while ordinary calls and tools remain blocked', async () => {
    const f = await fixture(), v = await v2Fixture();
    try {
      const row = await v.alpha.save({ content: 'UNIQUE_TARGET' });
      const agent = await f.harness.create(SessionId('b4-audit'), { provider: 'dp-fixture', model: 'mock' });
      const admission = new MemoryAdmission(f.ctx); admission.start(v.kernel); admission.protect(agent);
      const previews = new ForgetPreviews(v.kernel, async () => ({ sessionIds: [], historyNodes: 0, summaries: 0,
        copies: 0, pendingMessages: 0, conservative: true, rootInstructions: false, stamp: 1 }));
      const prepared = await f.ctx.llm.prepareCall({ provider: 'dp-fixture', model: 'mock' });
      const stale = prepared.stream({ ...prepared.config, sessionId: agent.session.id, messages: [input('STALE_TARGET')] });
      const p = await previews.create({ memoryId: row.id, mode: 'version' });
      const runner = new ForgetRunner(v.kernel, previews, { drain: async () => {}, history: async () => [],
        copies: async () => {}, verifyInventory: async () => [] });
      const stopped = await runner.choose({ previewRevision: p.previewRevision, choice: 'stop' });
      const request = await admission.verifyRequest(agent);
      expect(request.sessionId).toBe(agent.session.id); expect(request.messages).toEqual(agent.session.deriveMessages());
      expect(request).toHaveProperty('toolHistory'); expect(f.adapter.requests).toHaveLength(0);
      const human = input('ORDINARY_BLOCKED');
      agent.followup(human); await agent.whenIdle();
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([human.id]);
      const steering = input('STEERING_PRESERVED'); agent.inbox.append('next-step', steering);
      agent.followup(input('SECOND_BLOCKED')); await agent.whenIdle();
      expect(agent.inbox.nextTurn[0]?.id).toBe(human.id);
      expect(agent.inbox.nextTurn).toHaveLength(2);
      expect(agent.inbox.nextStep.map(message => message.id)).toEqual([steering.id]);
      agent.inbox.clear();
      let entered!: () => void, release!: () => void;
      const waiting = new Promise<void>(resolve => { entered = resolve; });
      const gate = new Promise<void>(resolve => { release = resolve; });
      const off = agent.ctx.on('agent/pre-step', async (payload, next) => {
        entered(); await gate; payload.signal.throwIfAborted(); return next();
      }, { prepend: true });
      const cancelled = input('CANCELLED_BEFORE_COMMIT'); agent.followup(cancelled); await waiting;
      agent.cancel({ kind: 'hook', reason: 'Synthetic cancellation before admission' }, { keepInbox: true });
      release(); await agent.whenIdle(); off();
      expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([cancelled.id]);
      // Test-only explicit input cancellation, after proving durable preservation. Production never clears human input.
      agent.inbox.clear();
      expect(f.adapter.requests).toHaveLength(0);
      expect(() => admission.assertToolAllowed({ name: 'read', agent, callId: 'outside' })).toThrow();
      await admission.cleanupRead(agent, 'read-once', async () => {
        expect(() => admission.assertToolAllowed({ name: 'mcp__bot_memory_graph__read_graph', agent, callId: 'read-once' }))
          .not.toThrow();
        expect(() => admission.assertToolAllowed({ name: 'bash', agent, callId: 'read-once' })).toThrow();
      });
      expect(() => admission.assertToolAllowed({ name: 'mcp__bot_memory_graph__read_graph', agent, callId: 'read-once' })).toThrow();
      await runner.resume(stopped.id);
      expect(v.kernel.blocked).toBe(false);
      await expect((async () => { for await (const _ of stale) {} })()).rejects.toThrow(/epoch|surface/i);
      expect(f.adapter.requests).toHaveLength(0);
      expect(() => admission.assertToolAllowed({ name: 'bash', agent, callId: 'after-release' })).toThrow(/restricted/i);
      await admission.close();
    } finally { await f.close(); await v.close(); }
  });
  it('records only a genuinely contaminated system head, separating dynamic context from legacy sections', async () => {
    const f = await fixture(), v = await v2Fixture();
    try {
      const row = await v.alpha.save({ content: 'TARGET_SYSTEM_CONTENT' });
      const agent = await f.harness.create(SessionId('b4-head-source'), { provider: 'dp-fixture', model: 'mock' });
      const preview = { targets: [row.id] } as Parameters<typeof contaminatedHeads>[1];
      const heads = () => [{ header: agent.session.header,
        head: agent.session.snapshotEvents().find(e => e.seq === agent.session.surface.nodes[0]) }];
      agent.ctx.effect(() => agent.ctx.systemPrompt.context({ name: 'dynamic', order: 300, text: 'TARGET_SYSTEM_CONTENT', required: true }));
      agent.followup(input('safe')); await agent.whenIdle();
      expect(contaminatedHeads(v.kernel, preview, heads())).toEqual([]);
      agent.ctx.effect(() => agent.ctx.systemPrompt.section({ name: 'legacy', order: 301, text: 'TARGET_SYSTEM_CONTENT' }));
      agent.followup(input('safe')); await agent.whenIdle();
      expect(contaminatedHeads(v.kernel, preview, heads())).toEqual([agent.session.id]);
    } finally { await f.close(); await v.close(); }
  });

  it('captures live and archived child heads without opening interactive channels or accepting another session’s surface', async () => {
    const f = await fixture(), v = await v2Fixture();
    try {
      const memory = await v.alpha.save({ content: 'PRIVATE_COLD_HEAD_SAMPLE' });
      const live = await f.harness.create(SessionId('b4-running-worker'), { provider: 'dp-fixture', model: 'mock' });
      const cold = { ...live.session.header, id: SessionId('b4-archived-child'), parentSession: live.id, origin: 'subagent' };
      const readSurface = vi.fn().mockResolvedValue({ session: live.session.header, events: [] });
      f.ctx.provide('sessionQuery', { listSessions: async () => [{ header: cold }], readSurface } as unknown as Context['sessionQuery']);
      const protect = vi.fn();
      const service = new MemoryForgetting(f.ctx, { memoryKernel: v.kernel, memoryAdmission: { sessions: () => [live], protect },
        config: { presetIdPrefix: 'bot-' }, directorySnapshot: () => [] } as unknown as DshBotRegistry);
      vi.spyOn(service, 'roots').mockResolvedValue({ root: v.root, files: [] });
      const preview = await service.previews.create({ memoryId: memory.id, mode: 'version' });
      const choice = { previewRevision: preview.previewRevision, choice: 'stop' as const };
      await expect(service.choose(choice)).rejects.toThrow('History unavailable');
      expect(v.kernel.snapshot.forgotten.size).toBe(0);
      readSurface.mockResolvedValue({ session: cold, events: [{ type: 'system/message', data: {
        message: createSystemMessage('Private system instructions: PRIVATE_COLD_HEAD_SAMPLE'),
      } }] });
      const status = await service.choose(choice);
      expect(status.stopped).toBe(true); expect(protect).toHaveBeenCalledWith(live);
      expect(v.kernel.domain.table('forget_jobs').get(status.id)?.blockedHeads).toEqual([cold.id]);
      expect(readSurface.mock.calls.every(([id]) => id === cold.id)).toBe(true);
      await service.runner.close();
    } finally { await f.close(); await v.close(); }
  });

  it.each([false, true])('runs native maintenance on the recorded archive and preserves a contaminated system head (head=%s)', async contaminated => {
    const f = await fixture(), v = await v2Fixture();
    try {
      const id = SessionId('archived-reader'), parentSession = SessionId('owning-bot'), sample = 'TEST_PRIVATE_MEMORY_7dac';
      const handle = await f.ctx.agents.create({ sessionId: id, meta: { parentSession, origin: 'subagent', delegationDepth: 1, agentPreset: 'bot-beta' },
        agentOptions: { provider: 'dp-fixture', model: 'mock' } });
      const agent = handle.agent;
      if (contaminated) agent.ctx.effect(() => agent.ctx.systemPrompt.section({ name: 'test-private-head', order: 100, text: sample }));
      agent.followup(input('Inspect synthetic files')); await agent.whenIdle();
      f.adapter.requests.length = 0;
      const memory = await v.alpha.save({ content: sample });
      await v.kernel.domain.table('workspace_children').put(id, { owner: { botId: 'beta', botCreatedAt: 2 }, parentId: parentSession,
        parentCreatedAt: 1, childCreatedAt: agent.session.header.createdAt, callId: 'original-call' });
      const admission = new MemoryAdmission(f.ctx); admission.start(v.kernel);
      // The native loop, tool pairing, surface cleanup and final request assembly
      // run normally; only the archive storage/handle acquisition is simulated here.
      vi.spyOn(f.ctx.agents, 'get').mockReturnValue(undefined);
      const release = vi.fn(async () => {});
      const restore = vi.spyOn(f.ctx.agents, 'resume').mockImplementation(async options => {
        expect(options.resumeSessionId).toBe(id);
        await options.setup?.(agent.ctx, agent);
        return { agent, dispose: release };
      });
      vi.spyOn(f.ctx.sessions, 'flush').mockResolvedValue(true);
      f.ctx.provide('sessionQuery', { listSessions: async () => [{ header: agent.session.header }],
        readSurface: async () => ({ session: agent.session.header, events: agent.session.surface.nodes.map(seq => agent.session.eventAt(seq)) }) } as unknown as Context['sessionQuery']);
      f.ctx.provide('sessionPersistence', { open: async () => ({ id, header: agent.session.header,
        inheritedEventCount: agent.session.inheritedEventCount, read: async () => ({ events: structuredClone(agent.session.snapshotEvents()) }),
        close: async () => {} }) } as unknown as Context['sessionPersistence']);
      f.ctx.provide('dshBotReferenceMemory', { forgetCleanup: async () => {}, forgetInventory: async () => ({ count: 0 }) } as unknown as Context['dshBotReferenceMemory']);
      const cleanBotFileReferences = vi.fn(async () => {});
      const service = new MemoryForgetting(f.ctx, { cleanBotFileReferences, memoryKernel: v.kernel, memoryAdmission: admission, config: { presetIdPrefix: 'bot-' },
        directorySnapshot: () => [] } as unknown as DshBotRegistry);
      vi.spyOn(service, 'roots').mockResolvedValue({ root: v.root, files: [] });
      const preview = await service.previews.create({ memoryId: memory.id, mode: 'version' });
      const status = await service.choose({ previewRevision: preview.previewRevision, choice: 'clean' });
      expect(status.strong).toBe(!contaminated);
      if (!contaminated) expect(cleanBotFileReferences).toHaveBeenCalledExactlyOnceWith(preview.targets);
      expect(status.reasons.includes('system-head')).toBe(contaminated);
      expect(restore).toHaveBeenCalledTimes(contaminated ? 1 : 2);
      expect(release).toHaveBeenCalledTimes(restore.mock.calls.length);
      expect(f.adapter.requests).toHaveLength(0);
      await service.runner.close(); await admission.close(); await handle.dispose();
    } finally { await f.close(); await v.close(); }
  });
});
