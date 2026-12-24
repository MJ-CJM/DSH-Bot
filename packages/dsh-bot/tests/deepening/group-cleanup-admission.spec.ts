import { expect, it, vi } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, createAssistantMessage, createToolResultMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { need, Serial } from '../../src/host/common/operations.js';
import { MemoryAdmission } from '../../src/host/memory/admission.js';
import { bindings } from '../../src/host/data-flow/agent-binding.js';
import { protectDataFlow } from '../../src/host/data-flow/tool-guard.js';
import { GroupExportReview } from '../../src/host/groups/export-review.js';
import type { GroupRoots } from '../../src/host/groups/roots.js';
import { groupChild, groupInput, groupResult } from '../../src/host/groups/data-flow.js';
import { beginMemberStep, cleanMember, cleanMemberTool } from '../../src/host/groups/cleanup-admission.js';
import type { GroupState } from '../../src/host/groups/state.js';
import type { GroupTurnRunner } from '../../src/host/groups/turn-runner.js';
import { installWorkerTools, isAdmittedGroupInput, promptGroupFollowup, workerReservations, type WorkerBinding } from '../../src/host/groups/worker-tool.js';
import { assertWorkerExecution } from '../../src/host/groups/worker-capabilities.js';
import { GROUP_ROOT_PRESET, type GroupDelivery, type GroupRecord } from '../../src/shared/groups.js';
import { withIntegrations } from '../integration-support.js';
import { alpha, beta, flowFixture } from './managed-flow-fixture.js';

const gamma = { botId: 'gamma', botCreatedAt: 3 };
async function setup(files: UserMessage['content'] = []) {
  const x = await flowFixture();
  x.current.set('gamma', 3);
  await x.f.beta.save({ content: 'FORGOTTEN_PRIVATE' });
  await x.f.store.removeByBot('beta');
  const readers = [alpha, gamma], key = { groupId: 'ordinary', groupCreatedAt: 1 };
  const g = { id: key.groupId, createdAt: key.groupCreatedAt, rootSessionId: 'group-root-fixture', membershipRevision: 1, state: 'ready',
    exportApprovals: [{ bot: alpha, members: readers, membershipRevision: 1, enabledAt: 1 }] } as GroupRecord;
  let current = g;
  const events: { type: 'user/message'; data: UserMessage }[] = [];
  const root = { session: { id: g.rootSessionId, header: { agentPreset: GROUP_ROOT_PRESET, isSeeded: false }, snapshotEvents: () => events } } as unknown as Agent;
  const turn = { id: 'turn', group: key, membershipRevision: 1, state: 'running' };
  const deliveries = new Map([['delivery', { id: 'delivery', turnId: turn.id, memberId: 'member', state: 'starting', bot: alpha, botRevision: 1,
    presetId: 'bot-alpha' } as GroupDelivery]]);
  const members = () => readers.map((bot, i) => ({ id: String(i), bot, enabled: true }));
  const state = { registry: Object.assign(x.registry(), { botSnapshot: () => ({ updatedAt: 1 }) }),
    closedExportReviews: () => new Map(), bot: (key: typeof alpha) => ({ name: key.botId }),
    record: () => current, turns: () => [turn], queue: new Serial(), members, roots: new Map([[g.id, { agent: root }]]),
    workers: new Map(), cancelledTurns: new Set(), table: (name: string) => name === 'groups' ? new Map([[g.id, current]])
      : name === 'turns' ? new Map([[turn.id, turn]]) : deliveries,
    putDelivery: async (row: GroupDelivery) => { deliveries.set(row.id, row); } } as unknown as GroupState;
  const input = createUserMessage({ source: { kind: 'user' as const, group: key, turnId: turn.id }, content: [{ type: 'text', text: 'hello' }, ...files] });
  const start = () => groupInput(state, g, root, JSON.stringify(input), turn.id);
  const signal = new AbortController().signal;
  const launch = async () => {
    const id = need(await start());
    await x.flow.persist(id, () => Promise.resolve());
    await x.flow.dispatch(id, () => events.push({ type: 'user/message', data: input }));
    const result = need(await groupChild(state, g, root, alpha, 'PROJECTED', 'delivery', signal, [input.id]));
    await x.flow.dispatch(result.id, async () => true);
    const binding: WorkerBinding = { turnId: turn.id, deliveryId: 'delivery', childId: result.childId, rootId: g.rootSessionId,
      presetId: 'bot-alpha', audience: readers, isActive: () => true };
    state.workers.set(result.childId, binding);
    return binding;
  };
  return { x, launch, state, root, g, key, readers, start, signal, changeMembers: () => { current = { ...g, membershipRevision: 2 }; } };
}

it('dispatches an unrelated clean group with saved grants while refusing private output, stale audiences and replay', async () => {
  const { x, state, root, g, key, launch, start, signal, changeMembers } = await setup();
  try {
    expect(x.f.kernel.blocked).toBe(true);
    const binding = await launch();
    const reply = JSON.stringify({ source: { kind: 'dsh-bot-group', group: key, turnId: 'turn', memberId: 'member', speaker: { bot: alpha }, childSessionId: binding.childId },
      content: [{ type: 'text', text: 'clean reply' }] });
    const send = vi.fn(() => 'appended');
    await expect(groupResult(state, g, alpha, binding.childId, root, reply, 'answer', send, signal)).resolves.toBe('appended');
    expect(x.f.kernel.snapshot.grantUses.size).toBe(0);
    const delivery = need(state.table('deliveries').get(binding.deliveryId));
    await state.putDelivery({ ...delivery, inputFlowSessionId: 'stale' });
    await expect(groupResult(state, g, alpha, binding.childId, root, reply, 'stale', send, signal)).rejects.toThrow();
    await state.putDelivery(delivery);
    const answer = need([...x.f.kernel.domain.table('flows').entries()].find(([, row]) => row.envelope?.outlet === 'group-result')?.[1].envelope);
    await expect(x.flow.admit(answer)).rejects.toThrow();
    await x.flow.inherit(binding.childId, x.flow.label('private'));
    await expect(groupResult(state, g, alpha, binding.childId, root, reply, 'private', send, signal)).rejects.toThrow();
    const pending = need(await start());
    changeMembers();
    await expect(x.flow.dispatch(pending, send)).rejects.toThrow();
    expect(send).toHaveBeenCalledOnce();
  } finally { await x.close(); }
});

it('refuses an affected member, invalid barrier and pending verification without the matching receipt', async () => {
  const { x, start, readers } = await setup();
  try {
    readers[1] = beta;
    await expect(start()).rejects.toThrow();
    readers[1] = gamma;
    const kernel = x.f.kernel, job = need([...kernel.domain.table('forget_jobs').entries()][0]?.[1]);
    const barrier = need(kernel.domain.table('barriers').get(job.id));
    await kernel.domain.table('barriers').put(job.id, { ...barrier, epoch: barrier.epoch + 1 });
    await expect(start()).rejects.toThrow();
    await kernel.domain.table('barriers').put(job.id, barrier);
    await kernel.domain.table('forget_jobs').put(job.id, { ...job, phase: 'verified' });
    await expect(start()).rejects.toThrow();
  } finally { await x.close(); }
});

it('checks live child calls, then keeps the workspace usable and closes public channels after private reads', () => withIntegrations(async f => {
  type AttachmentId = Extract<UserMessage['content'][number], { type: 'file' }>['attachment']['attachmentId'];
  const file = { type: 'file' as const, attachment: { attachmentId: 'copied' as AttachmentId, name: 'hello.txt', bytes: 20 } };
  const { x, launch, state, g } = await setup([file]);
  Object.assign(state, { ctx: f.ctx, bot: () => f.registry.get('alpha') });
  const stop = installWorkerTools(state, {} as GroupTurnRunner);
  try {
    const binding = await launch(), child = f.createAgent(binding.childId), agent = child.agent;
    const native = defineTool({ name: 'web_search', description: 'lookup', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: async () => 'fixture' });
    f.ctx.tools.register(native);
    const local = vi.fn(async () => 'local');
    f.ctx.tools.register(defineTool({ name: 'bash', description: 'workspace fixture', parameters: {},
      output: { schema: { type: 'string' }, render: () => [] }, execute: local }));
    f.ctx.tools.register(defineTool({ name: 'read', description: 'workspace fixture', parameters: { file_path: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: () => [] }, execute: local }));
    child.value.session = Session.create(agent.id, undefined, { version: 4, id: agent.id, createdAt: 4, origin: 'subagent',
      isSeeded: false, parentSession: SessionId(g.rootSessionId), agentPreset: binding.presetId });
    const parent = f.createAgent(g.rootSessionId);
    f.ctx.provide('agents', new Map([[parent.agent.id, parent.agent], [agent.id, agent]]) as unknown as typeof f.ctx.agents);
    Object.assign(child.value, { inbox: { nextStep: [], nextTurn: [] }, inject: vi.fn(), cancel: vi.fn() });
    await child.scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { child.value.ctx = ctx; } }).await();
    workerReservations.set(agent.id, binding);
    bindings.set(agent, alpha);
    try {
      await f.ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' });
      const admission = new MemoryAdmission(f.ctx);
      Object.assign(state.registry, { memoryAdmission: admission });
      admission.start(x.f.kernel); admission.protect(agent);
      protectDataFlow(agent, alpha, state.registry);
      const input = (text: string, attachmentId = 'copied') => createUserMessage({ source: { kind: 'user' },
        content: [{ type: 'text', text }, { ...file, attachment: { ...file.attachment, attachmentId: attachmentId as AttachmentId } }] });
      expect(beginMemberStep(x.f.kernel, agent, [], [input('substituted')], 1, 1)).toBeUndefined();
      expect(beginMemberStep(x.f.kernel, agent, [], [input('PROJECTED', 'private')], 1, 1)).toBeUndefined();
      expect(beginMemberStep(x.f.kernel, agent, [], [input('PROJECTED')], 1, 1)?.owner).toEqual(alpha);
      expect(cleanMemberTool(agent, 'web_search', false)).toBe(true);
      expect(cleanMemberTool(agent, 'group_message', false)).toBe(true);
      expect(cleanMemberTool(agent, 'bash', false)).toBe(true);
      expect(cleanMemberTool(agent, 'bot_memory_search', false)).toBe(false);
      expect(cleanMember(x.f.kernel, agent, ['private-read'])).toBeUndefined();
      const message = input('PROJECTED'), signal = new AbortController().signal;
      const step = (messages: UserMessage[], step: number) => f.ctx.waterfall(scopeTarget(agent, agent), 'agent/pre-step',
        { agent, turn: 1, step, messages, signal }, async () => ({ kind: 'enter' as const, messages }));
      expect((await step([message], 1)).kind).toBe('enter');
      const callId = ToolCallId('lookup'), name = 'web_search';
      expect(admission.offersToolDuringCleanup(agent, name)).toBe(true);
      expect(admission.offersToolDuringCleanup(agent, 'bash')).toBe(true);
      agent.session.append('step/start', { turn: 1, step: 1 });
      agent.session.append('user/message', message, { surfaceOp: 'append' });
      agent.session.append('assistant/message', { turn: 1, step: 1, stream: [], message: createAssistantMessage({
        source: { provider: 'mock', model: 'mock' }, content: [{ type: 'tool-call', id: callId, name, arguments: '{}' }],
      }) }, { surfaceOp: 'append' });
      const call = agent.session.append('tool/call', { turn: 1, step: 1, name, callId, arguments: '{}' });
      const search = () => f.ctx.tools.execute({ agent, name, arguments: {}, callId, signal });
      expect((await search()).isError).toBe(false);
      expect((await search()).isError).toBe(true);
      agent.session.append('tool/result', { turn: 1, step: 1, message: createToolResultMessage({ callId, isError: false,
        content: [{ type: 'text', text: 'fixture' }] }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
      expect((await step([], 2)).kind).toBe('enter');
      const run = ToolCallId('pwd');
      const args = { file_path: '/workspace/docs/方案.md' };
      const read = { type: 'tool-call' as const, id: ToolCallId('doc'), name: 'read', arguments: JSON.stringify(args) };
      agent.session.append('step/start', { turn: 1, step: 2 });
      agent.session.append('assistant/message', { turn: 1, step: 2, stream: [], message: createAssistantMessage({
        source: { provider: 'mock', model: 'mock' }, content: [{ type: 'tool-call', id: run, name: 'bash', arguments: '{}' }, read],
      }) }, { surfaceOp: 'append' });
      const command = agent.session.append('tool/call', { turn: 1, step: 2, name: 'bash', callId: run, arguments: '{}' });
      expect((await f.ctx.tools.execute({ agent, name: 'bash', arguments: {}, callId: run, signal })).isError).toBe(false);
      expect(local).toHaveBeenCalledOnce();
      // A native shell call exceeded the foreground timeout. Its later notice
      // belongs to this private worker, not the group or any sibling session.
      const job = { owner: agent.session.id, kind: 'bash', label: 'pwd', startedAt: Date.now(),
        jobId: 'bash-1' as SessionEvent<'job/registered'>['data']['jobId'], toolCall: { callId: run, rootCallId: run } };
      agent.session.append('job/registered', job);
      agent.session.append('tool/result', { turn: 1, step: 2, message: createToolResultMessage({ callId: run, isError: false,
        content: [{ type: 'text', text: '[still running after 120000ms; moved to background job bash-1]' }] }) },
        { surfaceOp: 'append', sourceEventSeqs: [command.seq] });
      const readCall = agent.session.append('tool/call', { turn: 1, step: 2, name: read.name, callId: read.id, arguments: read.arguments });
      expect((await f.ctx.tools.execute({ agent, name: read.name, arguments: args, callId: read.id, signal })).isError).toBe(false);
      expect(local).toHaveBeenCalledTimes(2);
      agent.session.append('tool/result', { turn: 1, step: 2, message: createToolResultMessage({ callId: read.id, isError: false,
        content: [{ type: 'text', text: 'local' }] }) }, { surfaceOp: 'append', sourceEventSeqs: [readCall.seq] });
      agent.session.append('job/settled', { ...job, finishedAt: Date.now(), cause: 'producer', status: 'completed', producerReported: true });
      const notice = createUserMessage({ source: { kind: 'tool-jobs', form: 'notice', summary: 'bash pwd [status: completed]' } as unknown as UserMessage['source'],
        content: [{ type: 'text', text: 'background job bash-1 (bash: pwd) finished [status: completed]. Output:\nlocal' }] });
      agent.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, inserted: [notice] });
      agent.session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: 1, inserted: [] });
      expect(isAdmittedGroupInput(agent, { ...notice, content: [{ type: 'text', text: 'substituted' }] })).toBe(false);
      expect((await step([notice], 3)).kind).toBe('enter');
      expect(x.flow.label(agent.id).readers).toEqual([alpha]);
      expect(admission.offersToolDuringCleanup(agent, 'bash')).toBe(true);
      expect(admission.offersToolDuringCleanup(agent, 'web_search')).toBe(false);
      expect(admission.offersToolDuringCleanup(agent, 'group_message')).toBe(false);
      expect(() => assertWorkerExecution(agent, 'web_search')).toThrow();
      agent.session.append('step/start', { turn: 1, step: 3 });
      agent.session.append('user/message', notice, { surfaceOp: 'append' });
      const again = { ...read, id: ToolCallId('continued') };
      agent.session.append('assistant/message', { turn: 1, step: 3, stream: [], message: createAssistantMessage({
        source: { provider: 'mock', model: 'mock' }, content: [again],
      }) }, { surfaceOp: 'append' });
      const follow = agent.session.append('tool/call', { turn: 1, step: 3, name: again.name, callId: again.id, arguments: again.arguments });
      expect((await f.ctx.tools.execute({ agent, name: again.name, arguments: args, callId: again.id, signal })).isError).toBe(false);
      const continued = { turn: 1, step: 3, message: createToolResultMessage({ callId: again.id, isError: false, content: [{ type: 'text', text: 'continued' }] }) };
      agent.session.append('tool/result', continued, { surfaceOp: 'append', sourceEventSeqs: [follow.seq] });
      expect((await step([], 4)).kind).toBe('enter');
      const supplement = (rpcId: string, text = 'approved note') => createUserMessage({
        source: { kind: 'user', rpcId }, content: [{ type: 'text', text }],
      });
      const note = supplement('send:owner');
      expect(isAdmittedGroupInput(agent, note)).toBe(false);
      await promptGroupFollowup(binding, 'send:owner', note.content, async () => {
        expect(isAdmittedGroupInput(agent, supplement('send:owner', 'changed'))).toBe(false);
        expect(isAdmittedGroupInput(agent, supplement('send:other'))).toBe(false);
        expect((await step([note], 4)).kind).toBe('enter');
        return { messageId: note.id };
      });
      expect(isAdmittedGroupInput(agent, note)).toBe(true);
      expect(isAdmittedGroupInput(agent, supplement('send:owner'))).toBe(false);
      expect(isAdmittedGroupInput(agent, { ...note, content: input('private').content })).toBe(false);
      expect(x.flow.label(agent.id).readers).toEqual([alpha]);
      expect(admission.offersToolDuringCleanup(agent, 'group_message')).toBe(false);
      const refused = supplement('send:refused');
      await expect(promptGroupFollowup(binding, 'send:refused', refused.content, async () => {
        throw new Error('prompt failed');
      })).rejects.toThrow('prompt failed');
      expect(isAdmittedGroupInput(agent, refused)).toBe(false);
      const mismatch = supplement('send:mismatch');
      await expect(promptGroupFollowup(binding, 'send:mismatch', mismatch.content, async () => {
        expect(isAdmittedGroupInput(agent, mismatch)).toBe(true);
        return { messageId: note.id };
      })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      expect(isAdmittedGroupInput(agent, mismatch)).toBe(false);
      expect((await step([input('substituted')], 4)).kind).toBe('reject');
      agent.session.append('user/message', input('unadmitted'), { surfaceOp: 'append' });
      agent.session.append('tool/result', continued, { surfaceOp: 'append', sourceEventSeqs: [follow.seq] });
      expect((await step([], 4)).kind).toBe('reject');
      workerReservations.delete(agent.id);
      expect(isAdmittedGroupInput(agent, notice)).toBe(false);
      expect(cleanMember(x.f.kernel, agent, [])).toBeUndefined();
    } finally { bindings.delete(agent); workerReservations.delete(agent.id); child.scope.dispose(); parent.scope.dispose(); }
  } finally { stop(); await x.close(); }
}));

it.each(['saved', 'review', 'stale'] as const)('requires exact owner authorization for local group replies (%s)', async mode => {
  const { x, launch, state, g, key, root, signal } = await setup();
  try {
    if (mode !== 'saved') g.exportApprovals = [];
    const worker = await launch();
    await x.flow.inherit(worker.childId, { ...x.flow.label(worker.childId), readers: [alpha] });
    const reply = JSON.stringify({ source: { kind: 'dsh-bot-group', group: key, turnId: 'turn', memberId: 'member',
      speaker: { bot: alpha }, childSessionId: worker.childId }, content: [{ type: 'text', text: 'LOCAL_OUTPUT' }] });
    const send = vi.fn(() => 'sent');
    await expect(groupResult(state, g, alpha, worker.childId, root, reply, 'interim', send, signal)).rejects.toThrow();
    const final = groupResult(state, g, alpha, worker.childId, root, reply, 'delivery:result', send, signal, true);
    if (mode === 'saved') {
      await expect(final).resolves.toBe('sent');
      expect(send).toHaveBeenCalledOnce();
    } else {
      await expect(final).rejects.toMatchObject({ reasonCode: 'export-approval-required' });
      expect(send).not.toHaveBeenCalled();
      const held = need([...x.f.kernel.domain.table('flows').entries()].find(([, row]) => row.state === 'awaiting-approval')?.[0]);
      state.workers.delete(worker.childId);
      const delivery = need(state.table('deliveries').get(worker.deliveryId));
      await state.putDelivery({ ...delivery, reasonCode: 'export-approval-required', exportFlowId: held, state: 'failed' });
      const append = vi.fn(() => ({ seq: 3 }));
      Object.assign(root.session, { append });
      const review = new GroupExportReview(state, { flush: async () => {} } as unknown as GroupRoots, vi.fn());
      const pending = await review.review(key, worker.deliveryId, signal);
      expect(pending).toMatchObject({ sourceKind: 'local-tool', content: 'LOCAL_OUTPUT' });
      await expect(review.decide(key, worker.deliveryId, 'wrong-token', true, signal)).rejects.toThrow();
      expect(append).not.toHaveBeenCalled();
      if (mode === 'stale') {
        await x.flow.inherit(worker.childId, x.flow.label('private'));
        await expect(review.decide(key, worker.deliveryId, pending.token, true, signal)).rejects.toThrow();
        expect(append).not.toHaveBeenCalled();
        expect(x.f.kernel.snapshot.grantUses.size).toBe(0);
        return;
      }
      await expect(review.decide(key, worker.deliveryId, pending.token, true, signal)).resolves.toBe(true);
      expect(append).toHaveBeenCalledOnce();
    }
    expect(x.f.kernel.snapshot.grantUses.size).toBe(1);
    expect(x.flow.label(worker.childId).readers).toEqual([alpha]);
  } finally { await x.close(); }
});
