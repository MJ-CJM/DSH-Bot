import { randomUUID } from 'node:crypto';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { registerWorkerCapability } from '../../src/host/groups/worker-capabilities.js';
import type { Context } from '@deepseek-ai/cordis';
import { createAssistantMessage, createSystemMessage, createToolResultMessage, createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { describe, expect, it, vi } from 'vitest';
import * as jobNotices from '../../src/host/common/workspace-job-notice.js';
import * as workspaceChildren from '../../src/host/delegate/workspace-child.js';
import { recordWorkspaceChild } from '../../src/host/delegate/workspace-child-proof.js';
import { bindings } from '../../src/host/data-flow/agent-binding.js';
import { digest } from '../../src/host/common/operations.js';
import { MemoryAdmission } from '../../src/host/memory/admission.js';
import { registerMemoryContext } from '../../src/host/memory/context.js';
import { independentMemoryOwner, independentSurface } from '../../src/host/memory/cleanup-scope.js';
import { beginWorkspaceStep, matchesStoppedStep, matchesWorkspaceCall } from '../../src/host/memory/stopped-chat.js';
import { command, v2Fixture } from './v2-fixtures.js';

const owner = { botId: 'alpha', botCreatedAt: 1 };
function main(cwd?: string) {
  const id = SessionId('alpha-root');
  const session = Session.create(id, [], { id, version: 4, createdAt: 3, isSeeded: false, agentPreset: 'bot-alpha', ...(cwd ? { cwd } : {}) }, SessionLogOffset(0));
  let contextText: (() => string) | undefined;
  const hooks = { effect: (fn: () => unknown) => fn(), on: () => () => {} };
  const agent = { id, session, inbox: { nextStep: [], nextTurn: [] }, cancel() {},
    ctx: { ...hooks, tools: { guard: () => () => {} }, systemPrompt: { context(input: { text: () => string }) {
      contextText = input.text; return () => { contextText = undefined; };
    } } } } as unknown as Agent;
  bindings.set(agent, owner);
  const ctx = { ...hooks, get: (name: string) => name === 'agentPresets' ? { composedPreset: () => 'bot-alpha' }
    : { botSnapshot: () => owner, mainSessions: { isBoundLiveMain: () => true } } } as unknown as Context;
  return { agent, session, ctx, id, text: () => contextText?.() };
}

describe('workspace calls during or after an unrelated private memory stop', () => {
  it('previews owned tools before a first input binds its label, without granting access to the model or invocation', async () => {
    const v = await v2Fixture(), f = main();
    try {
      const definitions = new Map<string, ToolDefinition>();
      Object.assign(f.agent.ctx.tools, { get: (name: string) => definitions.get(name),
        register: (def: ToolDefinition) => { definitions.set(def.name, def); return () => definitions.delete(def.name); } });
      registerWorkerCapability(f.agent, { name: 'bot_message' } as ToolDefinition);
      await v.beta.save({ content: 'unrelated' });
      await v.store.removeByBot('beta');
      const jobs = v.kernel.domain.table('forget_jobs');
      for (const [key, job] of jobs.entries()) await jobs.put(key, { ...job, sessionIds: [f.id] });
      const admission = new MemoryAdmission(f.ctx); admission.start(v.kernel); admission.protect(f.agent);
      expect(admission.offersToolDuringCleanup(f.agent, 'bot_message')).toBe(true);
      expect(admission.memoryFilterDuringCleanup(f.agent)).toBeUndefined();
      expect(independentMemoryOwner(f.ctx, f.agent, v.kernel, 'bot-', [])).toBeUndefined();
      expect(() => admission.assertToolAllowed({ agent: f.agent, callId: 'proposal', name: 'bot_message' })).toThrow();
      expect(v.kernel.domain.table('flow_sessions').get(f.id)).toBeUndefined();
      f.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [] }), { surfaceOp: 'append' });
      expect(admission.offersToolDuringCleanup(f.agent, 'bot_message')).toBe(false);
      await admission.close();
    } finally { await v.close(); }
  });
  it('retains owned exchange tools across verification, with no access from incomplete receipts or substituted definitions', async () => {
    const v = await v2Fixture(), f = main();
    try {
      const definitions = new Map<string, ToolDefinition>();
      Object.assign(f.agent.ctx.tools, { get: (name: string) => definitions.get(name),
        register: (def: ToolDefinition) => { definitions.set(def.name, def); return () => definitions.delete(def.name); } });
      const tools = ['bot_message', 'bot_delegate', 'bot_notify'];
      for (const name of tools) registerWorkerCapability(f.agent, { name } as ToolDefinition);
      await v.beta.save({ content: 'unrelated' });
      await v.store.removeByBot('beta');
      await v.kernel.domain.table('flow_sessions').put(f.id, { sessionId: f.id, label: {
        readers: [owner], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: [] } });
      const admission = new MemoryAdmission(f.ctx); admission.start(v.kernel); admission.protect(f.agent);
      const visible = () => tools.filter(name => admission.offersToolDuringCleanup(f.agent, name));
      const [job] = [...v.kernel.domain.table('forget_jobs').entries()].map(([, row]) => row);
      const barrier = job && v.kernel.domain.table('barriers').get(job.id);
      if (!job || !barrier) throw new Error('Missing stop');
      expect(visible()).toEqual(['bot_message', 'bot_delegate']);
      await v.kernel.domain.table('forget_jobs').put(job.id, { ...job, phase: 'verified' });
      await v.kernel.domain.table('barriers').put(job.id, { ...barrier, state: 'verified' });
      expect(visible()).toEqual([]);
      const id = randomUUID();
      await v.kernel.domain.table('receipts').put(id, { id, epoch: job.epoch, state: 'verified', sessionId: '', versionIds: [] });
      await v.kernel.domain.table('forget_jobs').put(job.id, { ...job, phase: 'verified', verificationReceipt: id });
      await v.kernel.domain.table('barriers').put(job.id, { ...barrier, state: 'verified', receipts: [id] });
      expect(v.kernel.blocked).toBe(false);
      expect(visible()).toEqual(['bot_message', 'bot_delegate']);
      definitions.set('bot_message', { name: 'bot_message' } as ToolDefinition);
      expect(visible()).toEqual(['bot_delegate']);
    } finally { await v.close(); }
  });
  it('accepts the exact legacy send rejection and directory listing but rejects unverified history', async () => {
    const v = await v2Fixture();
    try {
      const transcript = (name: string, args: object, text: string, isError = false) => {
        const f = main(), turn = 1, step = 1, callId = ToolCallId('historical');
        const block = { type: 'tool-call' as const, id: callId, name, arguments: JSON.stringify(args) };
        f.session.append('step/start', { turn, step });
        f.session.append('assistant/message', { turn, step, stream: [], message: createAssistantMessage({
          source: { provider: 'mock', model: 'mock' }, content: [block],
        }) }, { surfaceOp: 'append' });
        const call = f.session.append('tool/call', { turn, step, name, callId, arguments: block.arguments });
        const message = createToolResultMessage({ callId, isError, content: [{ type: 'text', text }] });
        f.session.append('tool/result', { turn, step, message }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
        return independentSurface(f.ctx, f.agent, owner, [], false, v.kernel);
      };
      // v0.7.10 recorded this exact Zod error for a send with a stray title.
      const args = { action: 'send', to: 'plugin', mode: 'ask', content: 'hello', title: 'extra' };
      const keys = ['mode', 'content', 'title'];
      const unknown = { code: 'unrecognized_keys', keys, path: [], message: 'Unrecognized keys: "mode", "content", "title"' };
      const expected = (v: string) => ({ code: 'invalid_value', values: [v], path: ['action'], message: `Invalid input: expected "${v}"` });
      const error = `Error: ${JSON.stringify([{ code: 'invalid_union', errors: [
        [{ code: 'unrecognized_keys', keys: ['title'], path: [], message: 'Unrecognized key: "title"' }],
        [expected('result'), unknown],
        [expected('query'), { code: 'invalid_value', values: ['capabilities', 'progress', 'previous-result'],
          path: ['topic'], message: 'Invalid option: expected one of "capabilities"|"progress"|"previous-result"' }, unknown],
      ], path: [], message: 'Invalid input' }], null, 2)}`;
      expect(transcript('bot_message', args, error, true)).toBe(true);
      expect(transcript('bot_message', args, error)).toBe(false);
      expect(transcript('bot_message', { ...args, extra: 1 }, error, true)).toBe(false);
      expect(transcript('bot_message', args, `${error} extra`, true)).toBe(false);
      expect(transcript('bot_delegate', args, error, true)).toBe(false);
      const listed = 'Found 0 Bot(s).\n{"action":"list","bots":[]}';
      expect(transcript('bot_manage', { action: 'list' }, listed)).toBe(true);
      expect(transcript('bot_manage', { action: 'get', id: 'alpha' }, listed)).toBe(false);
      expect(transcript('bot_manage', { action: 'list' }, listed.replace('0 Bot', '1 Bot'))).toBe(false);
      expect(transcript('bot_manage', { action: 'list' }, listed.replace('"bots":[]', '"bots":[],"other":1'))).toBe(false);
      expect(transcript('bot_group_recall', { query: 'example' }, '{"items":[],"incomplete":false}')).toBe(true);
      expect(transcript('bot_group_recall', { query: 'example' }, '{"items":["unknown"],"incomplete":false}')).toBe(false);
      expect(transcript('bot_delegate', { targetBotId: 'beta' }, '{"status":"completed"}')).toBe(false);
      expect(transcript('web_fetch', { url: 'https://example.org' }, 'Fetched https://other.example (HTTP 200)')).toBe(false);
    } finally { await v.close(); }
  });
  it('requires the exact claimed and committed job for legacy recovery, even with a clean read receipt', async () => {
    const v = await v2Fixture();
    try {
      await v.beta.save({ content: 'stopped memory' });
      await v.store.removeByBot('beta');
      const job = createUserMessage({ source: { kind: 'tool-jobs', form: 'notice', summary: 'completed' } as unknown as Parameters<typeof createUserMessage>[0]['source'], content: [] });
      vi.spyOn(jobNotices, 'isWorkspaceJobNotice').mockImplementation((_agent, message) => message.id === job.id);
      const label = { readers: [], originTrust: 'candidate' as const, restrictions: ['no-egress' as const], grants: [], sourceVersions: [] };
      const id = main().id, receipt = randomUUID();
      await v.kernel.domain.table('flow_sessions').put(id, { sessionId: id, label });
      await v.kernel.domain.table('receipts').put(receipt, { id: receipt, sessionId: id, epoch: v.kernel.epoch, state: 'read', versionIds: [] });
      for (const mode of ['committed', 'canceled', 'unclaimed', 'modified', 'replayed']) {
        const f = main();
        const check = () => independentMemoryOwner(f.ctx, f.agent, v.kernel, 'bot-', []);
        f.session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 0, inserted: [job] });
        if (mode !== 'unclaimed') f.session.append('agent/inbox/spliced', {
          target: 'next-turn', start: 0, removedCount: 1, inserted: [], ...(mode === 'canceled' ? { outcome: 'canceled' as const } : {}),
        });
        expect(check()).toBeUndefined();
        f.session.append('user/message', mode === 'modified' ? { ...job, content: [{ type: 'text', text: 'changed' }] } : job, { surfaceOp: 'append' });
        if (mode === 'replayed') f.session.append('user/message', job, { surfaceOp: 'append' });
        expect(check()).toEqual(mode === 'committed' ? owner : undefined);
      }
    } finally { vi.restoreAllMocks(); await v.close(); }
  });
  it('recovers a blocked 0.3 directory switch only from the exact authenticated next-step batch', async () => {
    const v = await v2Fixture();
    try {
      await v.beta.save({ content: 'unrelated stop' });
      await v.store.removeByBot('beta');
      const label = { readers: [], originTrust: 'candidate' as const, restrictions: ['no-egress' as const], grants: [], sourceVersions: [] };
      const id = main().id;
      await v.kernel.domain.table('flow_sessions').put(id, { sessionId: id, label });
      const notice = (from: string, to: string) => createUserMessage({ source: { kind: 'working-directory' },
        content: [{ type: 'text', text: `The working directory changed from "${from}" to "${to}".` }] });
      const first = notice('/a', '/b'), second = notice('/b', '/c');
      const human = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] });
      for (const mode of ['real', 'forged', 'unclaimed', 'canceled', 'partial', 'wrong-target', 'substituted', 'reversed',
        'new-id', 'another-turn', 'not-blocked', 'entered-step']) {
        const f = main('/a');
        const check = () => independentMemoryOwner(f.ctx, f.agent, v.kernel, 'bot-', []);
        const batch = [first, second];
        const splice = (target: 'next-step' | 'next-turn', inserted: UserMessage[], removedCount = 0, start = 0) =>
          f.session.append('agent/inbox/spliced', { target, start, removedCount, inserted,
            ...(mode === 'canceled' && removedCount ? { outcome: 'canceled' as const } : {}) });
        // The pinned 0.2 SessionEventMap predates the 0.3 event name.
        if (mode !== 'forged') f.session.append('workspace-root/change' as 'working-directory/change', { cwd: '/b' });
        splice('next-step', [first]);
        f.session.append('workspace-root/change' as 'working-directory/change', { cwd: '/c' });
        splice('next-step', [second], 0, 1);
        splice('next-turn', [human]);
        f.session.append('turn/start', { turn: 1 });
        if (mode !== 'unclaimed') splice('next-step', [], mode === 'partial' ? 1 : 2);
        splice('next-turn', [], 1);
        if (mode === 'entered-step') f.session.append('step/start', { turn: 1, step: 1 });
        const restored = mode === 'reversed' ? [second, first] : mode === 'partial' ? [first] :
          mode === 'substituted' ? [{ ...first, content: second.content }, second] :
          mode === 'new-id' ? [notice('/a', '/b'), second] : batch;
        splice(mode === 'wrong-target' ? 'next-turn' : 'next-step', restored);
        splice('next-turn', [human]);
        expect(check(), mode).toBeUndefined();
        f.session.append('turn/end', { turn: mode === 'another-turn' ? 2 : 1,
          reason: { kind: mode === 'not-blocked' ? 'completed' : 'blocked' } });
        expect(check(), mode).toEqual(mode === 'real' ? owner : undefined);
        if (mode === 'real') {
          await v.reopen();
          expect(check()).toEqual(owner);
          const proof = beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [...batch, human], 2, 1);
          expect([...proof?.inputs.keys() ?? []]).toEqual([human.id]);
          expect(v.kernel.domain.table('flow_sessions').get(id)?.label).toEqual(label);
        }
      }
    } finally { await v.close(); }
  });
  it('recovers a completed 0.3 switch before a later stop only from its exact claimed and committed notices', async () => {
    const v = await v2Fixture();
    try {
      const label = { readers: [], originTrust: 'candidate' as const, restrictions: ['no-egress' as const], grants: [], sourceVersions: [] };
      const id = main().id, receipt = randomUUID();
      await v.kernel.domain.table('flow_sessions').put(id, { sessionId: id, label });
      await v.kernel.domain.table('receipts').put(receipt, { id: receipt, sessionId: id, epoch: v.kernel.epoch, state: 'read', versionIds: [] });
      await v.beta.save({ content: 'unrelated stop' });
      await v.store.removeByBot('beta');
      const notices = ['/b', '/c'].map((cwd, i) => createUserMessage({ source: { kind: 'working-directory' },
        content: [{ type: 'text', text: `The working directory changed from "${i ? '/b' : '/a'}" to "${cwd}".` }] }));
      for (const mode of ['real', 'single', 'mid-turn', 'old-host', 'unclaimed', 'canceled', 'partial', 'wrong-turn', 'before-step',
        'mutated', 'reversed', 'missing', 'replayed', 'another-step']) {
        const f = main('/a');
        const batch = notices.slice(0, mode === 'single' ? 1 : 2);
        const check = () => independentMemoryOwner(f.ctx, f.agent, v.kernel, 'bot-', []);
        if (mode === 'mid-turn') {
          f.session.append('turn/start', { turn: 1 });
          f.session.append('step/start', { turn: 1, step: 1 });
        }
        for (const [index, notice] of batch.entries()) {
          f.session.append((mode === 'old-host' ? 'working-directory/change' : 'workspace-root/change') as 'working-directory/change',
            { cwd: index ? '/c' : '/b' });
          f.session.append('agent/inbox/spliced', { target: 'next-step', start: index, inserted: [notice] });
        }
        if (mode === 'mid-turn') f.session.append('step/end', { turn: 1, step: 1 });
        else f.session.append('turn/start', { turn: 1 });
        if (mode !== 'unclaimed') f.session.append('agent/inbox/spliced', { target: 'next-step', start: 0,
          removedCount: mode === 'partial' ? 1 : batch.length, inserted: [], ...(mode === 'canceled' ? { outcome: 'canceled' as const } : {}) });
        expect(check(), mode).toBeUndefined();
        const step = { turn: mode === 'wrong-turn' ? 2 : 1, step: mode === 'mid-turn' ? 2 : 1 };
        if (mode !== 'before-step') f.session.append('step/start', step);
        if (mode === 'another-step') {
          f.session.append('step/end', step);
          f.session.append('step/start', { turn: 1, step: 2 });
        }
        const committed = mode === 'reversed' ? batch.reverse() : mode === 'missing' ? batch.slice(0, 1) :
          mode === 'replayed' ? [...batch, ...batch] : batch;
        for (const notice of committed) f.session.append('user/message',
          mode === 'mutated' ? { ...notice, content: [{ type: 'text', text: 'injected' }] } : notice, { surfaceOp: 'append' });
        f.session.append('step/end', step);
        f.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
        expect(check(), mode).toEqual(['real', 'single', 'mid-turn'].includes(mode) ? owner : undefined);
      }
    } finally { await v.close(); }
  });
  it('ties a new child of a recovered parent to the verified launch and its input boundary', async () => {
    const v = await v2Fixture(), f = main();
    try {
      await v.beta.save({ content: 'stopped memory' });
      await v.store.removeByBot('beta');
      const job = createUserMessage({ source: { kind: 'tool-jobs', form: 'notice', summary: 'completed' } as unknown as Parameters<typeof createUserMessage>[0]['source'], content: [] });
      vi.spyOn(jobNotices, 'isWorkspaceJobNotice').mockImplementation((_agent, message) => message.id === job.id);
      const splice = (inserted: typeof job[], removedCount: number) => f.session.append('agent/inbox/spliced',
        { target: 'next-step', start: 0, removedCount, inserted });
      splice([job], 0); splice([], 1); splice([job], 0);
      f.session.append('turn/end', { turn: 1, reason: { kind: 'blocked' } });
      const callId = ToolCallId('fresh-reader'), args = JSON.stringify({ prompt: 'read' });
      f.session.append('step/start', { turn: 2, step: 1 });
      f.session.append('assistant/message', { turn: 2, step: 1, stream: [], message: createAssistantMessage({
        source: { provider: 'mock', model: 'fixture' }, content: [{ type: 'tool-call', id: callId, name: 'subagent', arguments: args }],
      }) }, { surfaceOp: 'append' });
      f.session.append('tool/call', { turn: 2, step: 1, name: 'subagent', callId, arguments: args });
      const id = SessionId('new-child');
      const child = { id, session: Session.create(id, [], { ...f.session.header, id, createdAt: 4, parentSession: f.id }, SessionLogOffset(0)) } as Agent;
      const lease = { agent: child, parent: f.agent, owner, callId, root: '/project' };
      vi.spyOn(workspaceChildren, 'workspaceChildOf').mockImplementation(agent => agent === child ? lease : undefined);
      vi.spyOn(workspaceChildren, 'workspaceChildIsLive').mockImplementation(agent => agent === child);
      const check = () => independentMemoryOwner(f.ctx, child, v.kernel, 'bot-', []);
      const label = { readers: [], originTrust: 'candidate' as const, restrictions: ['no-egress' as const], grants: [], sourceVersions: [] };
      for (const key of [f.id, id]) await v.kernel.domain.table('flow_sessions').put(key, { sessionId: key, label });
      const receipt = randomUUID();
      await v.kernel.domain.table('receipts').put(receipt, { id: receipt, sessionId: f.id, epoch: v.kernel.epoch, state: 'read', versionIds: [] });
      expect(check()).toBeUndefined();
      await recordWorkspaceChild(v.kernel, child, lease);
      expect(check()).toEqual(owner);
      const unverified = { ...job, id: randomUUID() } as typeof job;
      splice([unverified], 0);
      expect(check()).toEqual(owner);
      expect(independentMemoryOwner(f.ctx, f.agent, v.kernel, 'bot-', [])).toBeUndefined();
      f.session.append('user/message', unverified, { surfaceOp: 'append' });
      expect(check()).toBeUndefined();
    } finally { vi.restoreAllMocks(); await v.close(); }
  });
  it('admits a first human request, then prior own reads in the preview inventory and after recovery; denies affected versions, heads and copies', async () => {
    const v = await v2Fixture();
    try {
      const f = main(), prior = await v.alpha.save({ content: 'my own memory' }), stopped = await v.beta.save({ content: 'other owner' });
      const mine = v.kernel.snapshot.versions.get(prior.id), other = v.kernel.snapshot.versions.get(stopped.id);
      if (!mine || !other) throw new Error('Missing versions');
      const derivative = command(v, 'derived private note'), derived = derivative.versions[0];
      if (!derived) throw new Error('Missing derivative');
      derived.sourceRefs = [{ parentVersionId: other.versionId }];
      await v.kernel.commit(derivative);
      const label = { readers: [owner], originTrust: 'candidate' as const, sourceVersions: [], restrictions: [], grants: [] };
      await v.kernel.domain.table('flow_sessions').put(f.id, { sessionId: f.id, label });
      const check = (seen: string[] = []) => independentMemoryOwner(f.ctx, f.agent, v.kernel, 'bot-', seen);
      expect(await v.store.removeByBot('beta')).toBe(1);
      expect(check()).toEqual(owner);
      f.session.append('step/start', { turn: 1, step: 1 });
      expect(check()).toBeUndefined(); // no read provenance for the historical step
      expect(independentMemoryOwner(f.ctx, f.agent, v.kernel, 'bot-', [], undefined, 0)).toEqual(owner); // already-admitted blank prefix
      const r = randomUUID();
      await v.kernel.domain.table('receipts').put(r, { id: r, sessionId: f.id, epoch: 0, state: 'read', versionIds: [mine.versionId] });
      const [job] = [...v.kernel.domain.table('forget_jobs').entries()].map(([, row]) => row);
      if (!job) throw new Error('Missing stop');
      await v.kernel.domain.table('forget_jobs').put(job.id, { ...job, sessionIds: [f.id] });
      expect(check()).toEqual(owner);
      expect(check([other.versionId])).toBeUndefined();
      expect(check([randomUUID()])).toBeUndefined();
      expect(check([derived.versionId])).toBeUndefined();
      const flowId = randomUUID();
      await v.kernel.domain.table('flows').put(flowId, {
        id: flowId, state: 'delivered', envelope: {
          outlet: 'message', content: 'synthetic pending copy', label,
          binding: { userScope: v.kernel.scope.scope.id, bot: { botId: 'beta', botCreatedAt: 2 }, target: { kind: 'bot', bot: owner },
            invocation: 'copy', payloadVersion: randomUUID(), sourceVersions: [other.versionId], sourceRefs: [], epoch: 0, policyRevision: 1 },
        },
      });
      expect(check()).toBeUndefined();
      await v.kernel.domain.table('flows').delete(flowId);
      await v.kernel.domain.table('forget_jobs').put(job.id, { ...job, blockedHeads: [f.id] });
      expect(check()).toBeUndefined();
      const barrier = v.kernel.domain.table('barriers').get(job.id);
      if (!barrier) throw new Error('Missing barrier');
      await v.kernel.domain.table('forget_jobs').put(job.id, { ...job, phase: 'verified' });
      await v.kernel.domain.table('barriers').put(job.id, { ...barrier, state: 'verified' });
      expect(check()).toBeUndefined();
      const receiptId = randomUUID();
      await v.kernel.domain.table('receipts').put(receiptId, { id: receiptId, epoch: job.epoch, state: 'verified', sessionId: '', versionIds: [] });
      await v.kernel.domain.table('forget_jobs').put(job.id, { ...job, phase: 'verified', verificationReceipt: receiptId });
      await v.kernel.domain.table('barriers').put(job.id, { ...barrier, state: 'verified', receipts: [receiptId] });
      expect(check()).toEqual(owner);
      await v.reopen();
      expect(check()).toEqual(owner);
      await v.kernel.domain.table('flow_sessions').put(f.id, { sessionId: f.id, label: { ...label, groupCopies: [randomUUID()] } });
      expect(check()).toBeUndefined();
      await v.kernel.domain.table('flow_sessions').put(f.id, { sessionId: f.id, label: { ...label, readers: [], restrictions: ['no-egress'] } });
      expect(check()).toBeUndefined();
    } finally { await v.close(); }
  });

  it('projects unread own private memory in an independent main and keeps an unknown audience text-only', async () => {
    const v = await v2Fixture(), f = main();
    try {
      await v.alpha.save({ content: 'ALPHA_LOCAL_PREFERENCE' });
      const foreign = command(v, 'ALPHA_OTHER_SESSION'), version = foreign.versions[0];
      if (!version) throw new Error('Missing version');
      version.sourceRefs = [{ sessionId: 'another-session' }];
      await v.kernel.commit(foreign);
      await v.beta.save({ content: 'BETA_PRIVATE_TARGET' });
      await v.store.removeByBot('beta');
      const label = { readers: [owner], originTrust: 'candidate' as const, sourceVersions: [], restrictions: [], grants: [] };
      await v.kernel.domain.table('flow_sessions').put(f.id, { sessionId: f.id, label });
      const admission = new MemoryAdmission(f.ctx); admission.start(v.kernel); admission.protect(f.agent);
      const off = registerMemoryContext(f.agent, owner, v.kernel, admission, {
        memorySectionOrder: 175, maxInjectChars: 4000, privateShare: 0.6, journalShare: 0.2, journalDays: 7,
      }, 20);
      expect(f.text()).toContain('ALPHA_LOCAL_PREFERENCE');
      expect(f.text()).not.toContain('ALPHA_OTHER_SESSION');
      expect(f.text()).not.toContain('BETA_PRIVATE_TARGET');
      expect(admission.isStoppedChat(f.agent)).toBe(false);
      const pending = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello?' }] });
      Object.assign(f.agent.inbox, { nextTurn: [pending] });
      expect(admission.hasBlockedInput(f.id)).toBe(false);
      admission.observed(f.id, [version.versionId]);
      expect(admission.isStoppedChat(f.agent)).toBe(true);
      expect(admission.hasBlockedInput(f.id)).toBe(true);
      expect(admission.hasBlockedInput('other-main')).toBe(false);
      Object.assign(f.agent.inbox, { nextTurn: [] });
      expect(admission.hasBlockedInput(f.id)).toBe(false);
      expect(f.text()).toBe('');
      off(); await admission.close();
      const newAdmission = new MemoryAdmission(f.ctx); newAdmission.start(v.kernel); newAdmission.protect(f.agent);
      await v.kernel.domain.table('flow_sessions').put(f.id, { sessionId: f.id, label: { ...label, readers: [], restrictions: ['no-egress'] } });
      expect(newAdmission.isStoppedChat(f.agent)).toBe(true);
      await newAdmission.close();
    } finally { await v.close(); }
  });

  it('accepts a late native PTC reset on a resumed main, including replay, without allowing tool payloads', async () => {
    const v = await v2Fixture();
    try {
      const f = main(), human = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '问下额度总管有啥要求吗？' }] });
      await v.beta.save({ content: 'unrelated' });
      await v.store.removeByBot('beta');
      expect(v.kernel.blocked).toBe(true);
      const notice = createUserMessage({ source: { kind: 'ptc-mode' }, content: [{ type: 'text', text:
        '<system-reminder>\nThis session has a fresh persistent PTC environment for `cua_run_code`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>' }] });
      const begin = (turn: number) => beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [human], turn, 1);
      const proof = begin(4);
      if (!proof) throw new Error('Missing user step');
      f.session.append('step/start', { turn: 4, step: 1 });
      for (const message of [human, notice]) f.session.append('user/message', message, { surfaceOp: 'append' });
      expect(matchesStoppedStep(f.agent, proof)).toBe(true);
      expect(independentSurface(f.ctx, f.agent, owner, [])).toBe(true);
      f.session.append('step/end', { turn: 4, step: 1 });
      expect(begin(5)).toBeDefined();
      const result = createUserMessage({ source: { kind: 'ptc-mode' }, content: [{ type: 'text', text: 'result' }] });
      f.session.append('user/message', result, { surfaceOp: 'append' });
      expect(begin(5)).toBeUndefined();
    } finally { await v.close(); }
  });

  it('admits a native prompt refresh on upgrade and keeps replacements of user history blocked', async () => {
    const v = await v2Fixture();
    try {
      const f = main(), user = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Inspect the directory' }] });
      const old = f.session.append('system/message', { turn: 1, step: 1, message: createSystemMessage('old tools') }, { surfaceOp: 'append' });
      const proof = beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [user], 2, 1);
      if (!proof) throw new Error('No admitted workspace step');
      f.session.append('step/start', { turn: 2, step: 1 });
      const update = { turn: 2, step: 1, message: createSystemMessage('current tools') };
      f.session.append('system/message', update, { surfaceOp: { op: 'replace', startSeq: old.seq, endSeq: old.seq }, sourceEventSeqs: [old.seq] });
      const input = f.session.append('user/message', user, { surfaceOp: 'append' });
      expect(matchesStoppedStep(f.agent, proof)).toBe(true);
      expect(independentSurface(f.ctx, f.agent, owner, [])).toBe(true);
      f.session.append('system/message', update, { surfaceOp: { op: 'replace', startSeq: input.seq, endSeq: input.seq }, sourceEventSeqs: [input.seq] });
      expect(matchesStoppedStep(f.agent, proof)).toBe(false);
      expect(independentSurface(f.ctx, f.agent, owner, [])).toBe(false);
    } finally { await v.close(); }
  });

  it('honors direct native calls, their linked rc.7 denial and a genuine zero-input followup, and rejects substituted arguments or result provenance', async () => {
    const v = await v2Fixture();
    try {
      const f = main(), human = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'list this project' }] });
      const proof = beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [human], 1, 1);
      if (!proof) throw new Error('No native step');
      f.session.append('step/start', { turn: 1, step: 1 });
      f.session.append('user/message', human, { surfaceOp: 'append' });
      const callId = ToolCallId('read-project'), args = { command: 'pwd && ls -la' };
      const block = { type: 'tool-call' as const, id: callId, name: 'bash', arguments: JSON.stringify(args) };
      f.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
        source: { provider: 'mock', model: 'mock' }, content: [block],
      }) }, { surfaceOp: 'append' });
      const call = f.session.append('tool/call', { turn: 1, step: 1, name: 'bash', callId, arguments: block.arguments });
      const token = Symbol('registry') as import('@deepseek-ai/dsh-tools').ToolExecutionToken;
      const invocation = { callId, rootCallId: callId, name: 'bash', arguments: args, token };
      expect(matchesWorkspaceCall(f.agent, proof, invocation)).toBe(true);
      expect(matchesWorkspaceCall(f.agent, proof, { ...invocation, arguments: {} })).toBe(false);
      expect(matchesWorkspaceCall(f.agent, proof, { ...invocation, parent: token })).toBe(false);
      const message = createToolResultMessage({ callId, isError: true, content: [{ type: 'text', text: 'Error: Memory cleanup pending; tool access blocked' }] });
      f.session.append('tool/result', { turn: 1, step: 1, message }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
      expect(matchesWorkspaceCall(f.agent, proof, invocation)).toBe(false);
      expect(beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [], 1, 2)).toBeDefined();
      expect(beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [], 2, 1)).toBeUndefined();
      f.session.append('tool/result', { turn: 1, step: 1, message }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
      expect(independentSurface(f.ctx, f.agent, owner, [])).toBe(false);
    } finally { await v.close(); }
  });

  it('checks a native subagent call, its exact result and its settled message against the owning parent, including after reopen', async () => {
    const v = await v2Fixture();
    try {
      const f = main(), callId = ToolCallId('local-reader'), childId = SessionId('reader-1');
      const check = (pending = false) => independentSurface(f.ctx, f.agent, owner, [], pending, v.kernel);
      const block = { type: 'tool-call' as const, id: callId, name: 'subagent',
        arguments: JSON.stringify({ name: 'reader', prompt: 'Inspect the sample manifest' }) };
      f.session.append('step/start', { turn: 1, step: 1 });
      f.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
        source: { provider: 'mock', model: 'mock' }, content: [block],
      }) }, { surfaceOp: 'append' });
      const call = f.session.append('tool/call', { turn: 1, step: 1, callId, name: block.name, arguments: block.arguments });
      expect(check(true)).toBe(true); expect(check()).toBe(false);
      // The desktop adds the native display name to the public catalog event.
      const catalog = { version: 0 as const, mode: 'continuable' as const, childId, childCreatedAt: 7, label: 'reader', name: 'reader' };
      f.session.append('subagent/catalog', catalog);
      f.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
        callId, isError: false, content: [{ type: 'text', text: 'started subagent reader' }],
      }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
      expect(check()).toBe(false);
      const row = { owner, parentId: f.id, parentCreatedAt: f.session.header.createdAt, childCreatedAt: 7, callId };
      await v.kernel.domain.table('workspace_children').put(childId, { ...row, parentCreatedAt: 99 });
      expect(check()).toBe(false);
      await v.kernel.domain.table('workspace_children').put(childId, row);
      expect(check()).toBe(true);
      const report = createUserMessage({ source: { kind: 'subagent-settled', form: 'notice', senderSessionId: childId, summary: 'done' },
        content: [{ type: 'text', text: 'summary from the assigned reader' }] });
      expect(independentSurface(f.ctx, f.agent, owner, [report], false, v.kernel)).toBe(false);
      await v.kernel.domain.table('workspace_children').put(childId, { ...row, notice: { id: report.id, digest: digest(report) } });
      f.session.append('user/message', report, { surfaceOp: 'append' });
      expect(check()).toBe(true);
      await v.reopen(); expect(check()).toBe(true);
      expect(independentSurface(f.ctx, f.agent, owner, [
        { ...report, content: [{ type: 'text', text: 'same id with substituted bytes' }] },
      ], false, v.kernel)).toBe(false);
    } finally { await v.close(); }
  });

  it('lets a read proceed beside an unapproved sibling, then requires a verified result or an exact historical denial before continuing', async () => {
    const v = await v2Fixture();
    try {
      for (const [reason, authentic] of [
        ['Error: Data export blocked: unaudited tool boundary', true],
        ['Error: This Bot can start a fresh reader in its current workspace only', true],
        ['Error: This Bot can start a fresh reader in its current workspace only: unverified content', false],
      ] as const) {
        const f = main(), callId = ToolCallId('old-or-unsupported'), readId = ToolCallId('read-manifest');
        const block = { type: 'tool-call' as const, id: callId, name: 'subagent', arguments: JSON.stringify({ prompt: 'inspect', cwd: '/outside' }) };
        const read = { type: 'tool-call' as const, id: readId, name: 'read', arguments: JSON.stringify({ file_path: 'manifest' }) };
        const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Read the sample manifest' }] });
        const step = beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [input], 1, 1);
        if (!step) throw new Error('Missing native step');
        f.session.append('step/start', { turn: 1, step: 1 });
        f.session.append('user/message', input, { surfaceOp: 'append' });
        f.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
          source: { provider: 'mock', model: 'mock' }, content: [block, read],
        }) }, { surfaceOp: 'append' });
        const call = f.session.append('tool/call', { turn: 1, step: 1, callId, name: block.name, arguments: block.arguments });
        const safe = f.session.append('tool/call', { turn: 1, step: 1, callId: readId, name: read.name, arguments: read.arguments });
        expect(independentSurface(f.ctx, f.agent, owner, [], true, v.kernel)).toBe(true);
        const token = Symbol('native execution') as import('@deepseek-ai/dsh-tools').ToolExecutionToken;
        expect(matchesWorkspaceCall(f.agent, step, { name: read.name, callId: readId, rootCallId: readId, arguments: { file_path: 'manifest' }, token })).toBe(true);
        expect(independentSurface(f.ctx, f.agent, owner, [], false, v.kernel)).toBe(false);
        f.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
          callId: readId, isError: false, content: [{ type: 'text', text: 'the manifest' }],
        }) }, { surfaceOp: 'append', sourceEventSeqs: [safe.seq] });
        f.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({
          callId, isError: true, content: [{ type: 'text', text: reason }],
        }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
        expect(!!beginWorkspaceStep(f.ctx, f.agent, v.kernel, owner, [], 1, 2)).toBe(authentic);
      }
    } finally { await v.close(); }
  });
});
