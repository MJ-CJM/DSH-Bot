import { required } from './fixtures/required.js';
import { expect, test, vi } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import type { DshBotRegistry } from '../src/host/registry.js';
import type { Groups } from '../src/host/groups/service.js';
import type { SupergroupAuthority, SupergroupExpertHandler, SupergroupExpertRequest } from '../src/host/groups/supergroup-admission.js';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { Supergroup, type supergroupDomain, supergroupInputSchema } from '../src/host/supergroup/service.js';
import type { SupergroupWork } from '../src/shared/supergroup.js';
import { Config as SupergroupConfig, type SupergroupConfig as SupergroupConfigValue } from '../src/host/supergroup/config.js';
import { protectScopedCollaboration, type CollaborationScope, type CollaborationResult } from '../src/host/supergroup/collaboration.js';
import { need } from '../src/host/common/operations.js';
import { SUPERGROUP_MEMBER_LIMIT } from '../src/shared/group-limits.js';

/** Exercise the work owner's hooks without a fake native model or exposing them as product APIs. */
const collaborationHooks = (service: Supergroup) => service as unknown as {
  authorizeCollaboration(agent: Agent, targetId: string, callId: string, signal: AbortSignal, argumentDigest: string): Promise<CollaborationScope>;
  reserveCollaborationRequest(scope: CollaborationScope): Promise<void>;
  finishCollaboration(scope: CollaborationScope, result: CollaborationResult): Promise<void>;
};
const completedCollaboration = (scope: CollaborationScope, childId = 'clean-beta'): CollaborationResult => ({
  workId: scope.workId, operationId: scope.operationId, childId, status: 'completed', result: 'Clean task result',
});

async function fixture(options: { expert?: boolean; expertBot?: string; held?: boolean; rejectResult?: boolean; recovered?: SupergroupWork[]; directory?: string[]; observeDuringExpert?: boolean; disabledBot?: string; peerMessaging?: boolean } = {}) {
  const bots = (options.directory ?? ['alpha', 'beta', 'gamma']).map(id => ({ id, createdAt: 1, updatedAt: 1, name: id, tools: { deny: [] } }));
  const config = { supergroup: SupergroupConfig({ enabled: true }) };
  let messages: unknown[] = [{ type: 'user/message', seq: 1, data: { id: 'human-one', source: { kind: 'user' }, content: [{ type: 'text', text: 'Exact human task' }] } }];
  const agent = { id: 'main-alpha', session: { id: 'main-alpha', header: {}, snapshotEvents: () => messages } } as unknown as Agent;
  bindings.set(agent, { botId: 'alpha', botCreatedAt: 1 });
  const table = new Map<string, SupergroupWork>((options.recovered ?? []).map(row => [row.id, structuredClone(row)]));
  const domain = { table: () => ({ get: (id: string) => table.get(id), entries: () => [...table.entries()], put: async (id: string, value: SupergroupWork) => { table.set(id, structuredClone(value)); } }), close: async () => {} } as unknown as Domain<typeof supergroupDomain>;
  const sent: { text: string; memberIds: string[] }[] = [], flows: string[] = [], experts: unknown[] = [];
  const group = { id: 'g', createdAt: 3, revision: 1, membershipRevision: 1, name: 'Group', mode: 'natural', rootSessionId: 'group-root' };
  let members: { id: string; enabled: boolean; bot: { botId: string; botCreatedAt: number } }[] = [];
  const turns: { id: string; state: string; revision: number }[] = [], deliveries: { turnId: string; state: string }[] = [];
  const groupMessages: { authorKind: string; turnId: string; text: string }[] = [];
  let handler: SupergroupExpertHandler | undefined, createCalls = 0, editCalls = 0, refreshCalls = 0, drains = 0, released = false;
  const authorities: SupergroupAuthority[] = [];
  let unblock: (() => void) | undefined;
  const held = new Promise<void>(accept => { unblock = accept; });
  let blockedView: Promise<void> | undefined, unblockView: (() => void) | undefined, viewReached: (() => void) | undefined;
  const view = () => ({ group: { ...group }, members: structuredClone(members), turns: structuredClone(turns), deliveries: structuredClone(deliveries), messages: structuredClone(groupMessages) });
  const groups = {
    setExpertHandler: (value: SupergroupExpertHandler) => { handler = value; return () => { handler = undefined; }; },
    createSupergroup: async (value: { members: typeof members[number]['bot'][] }, authority: SupergroupAuthority) => {
      authorities.push(authority);
      await authority.check(); createCalls++;
      members = value.members.map((bot, index) => ({ bot, id: `member-${index}`, enabled: bot.botId !== options.disabledBot })); return { ...group };
    },
    refreshSupergroupAuthority: async (_key: unknown, authority: { check(): Promise<void> }) => { await authority.check(); refreshCalls++; },
    view: async () => { if (blockedView) { viewReached?.(); await blockedView; } return view(); },
    sendSupergroup: async (_key: unknown, input: { text: string; memberIds: string[] }, authority: { check(): Promise<void> }) => {
      await authority.check(); sent.push(input); const turn = { id: `turn-${sent.length}`, state: 'running', revision: 1 };
      turns.push(turn); for (const _member of input.memberIds) deliveries.push({ turnId: turn.id, state: 'running' }); return { ...turn };
    },
    waitForTurn: async (id: string) => {
      if (options.held && !released) await held;
      if (options.expert && sent.length === 1) {
        const handleExpert = required(handler);
        const request = { workId: required([...table.values()][0]).id, group: { groupId: group.id, groupCreatedAt: group.createdAt },
          botId: options.expertBot ?? 'gamma', question: 'Need specialist review', callId: 'expert-1', agent: { id: 'worker-alpha' }, binding: { turnId: id } } as SupergroupExpertRequest;
        if (options.observeDuringExpert) {
          blockedView = new Promise(resolve => { unblockView = resolve; });
          const reached = new Promise<void>(resolve => { viewReached = resolve; });
          const observation = service.catalog();
          await reached;
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([handleExpert(request), new Promise((_, reject) => {
              timer = setTimeout(() => reject(new Error('Observer held the work queue while waiting for the Groups queue')), 500);
            })]);
          } finally { clearTimeout(timer); unblockView?.(); blockedView = undefined; }
          await observation;
        }
        experts.push(...await Promise.all([handleExpert(request), handleExpert({ ...request, callId: 'expert-2', question: 'Another specialist question' })]));
        await expect(handleExpert({ ...request, question: 'Changed replay body' })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      }
      const turn = required(turns.find(row => row.id === id)); turn.state = 'idle'; turn.revision++;
      for (const delivery of deliveries.filter(row => row.turnId === id)) if (delivery.state === 'running') delivery.state = 'completed';
      groupMessages.push({ authorKind: 'bot', turnId: id, text: sent.length === 1 ? 'Initial contribution' : 'Expert contribution' });
    },
    editSupergroup: async (_key: unknown, value: { members: typeof members[number]['bot'][] }, authority: { check(): Promise<void> }) => {
      await authority.check(); editCalls++; members = value.members.map((bot, index) => ({ bot, id: `member-${index}`, enabled: true })); group.revision++; group.membershipRevision++;
    },
    cancel: async (_key: unknown, id: string) => { const turn = required(turns.find(row => row.id === id)); turn.state = 'cancelled'; },
    drain: async () => { drains++; released = true; unblock?.(); },
  } as unknown as Groups;
  const registry = { config, invalidate() {}, get: async (id: string) => { const bot = bots.find(row => row.id === id); if (!bot) throw new Error('missing'); return bot; },
    list: async () => bots, status: async () => bots.map(bot => ({ id: bot.id, preset: { state: 'ok' } })), mainSessions: { find: async () => ({ sessionId: agent.id }) },
    memoryKernel: {}, memoryOutlets: {
      draft: (_outlet: string, _owner: unknown, sessionId: string, _id: string, _target: unknown, content: string) => { flows.push(`draft:${sessionId}`); return { content, label: { readers: 'unchanged-intersection' } }; },
      admit: async () => { flows.push('admit'); if (options.rejectResult) throw new Error('Data export not approved'); return 'flow-id'; },
      inherit: async (id: string) => { flows.push(`inherit:${id}`); },
      dispatch: async (_id: string, send: () => unknown, _signal: unknown, check: () => Promise<void>) => { await check(); flows.push('dispatch'); return send(); },
    } } as unknown as DshBotRegistry;
  const ctx = { agents: { get: (id: string) => id === agent.id ? agent : undefined } } as unknown as Context;
  if (options.peerMessaging) {
    Object.assign(config, { messagingEnabled: true });
    const messaging = { provenance: () => ({ userMessageId: 'peer-input' }), isDisplayMessage: () => false,
      store: { rows: () => [] }, projectScoped: vi.fn(), finishScoped: vi.fn() };
    const services = new Map<string, unknown>([['dshBotMessaging', messaging]]);
    Object.assign(ctx, { get: (name: string) => services.get(name),
      provide: (name: string, value: unknown) => { services.set(name, value); return () => services.delete(name); },
      subagents: { getProvider: () => ({ inheritsParentContext: false, prepareContinuable() {},
        capabilities: { agentPreset: true, depthLimit: true } }) },
    });
  }
  const service = new Supergroup(ctx, registry, groups, domain); await service.start();
  return { service, table, sent, flows, experts, agent, config, authorities, ctx, registry, groups,
    requestExpert: (botId: string, callId: string) => need(handler)({ workId: need([...table.values()][0]).id,
      group: { groupId: group.id, groupCreatedAt: group.createdAt }, agent: { id: 'worker-alpha' },
      binding: { turnId: need(turns[0]).id }, botId, callId, question: 'Review the current task' } as SupergroupExpertRequest),
    get counts() { return { createCalls, editCalls, refreshCalls, drains }; },
    human: (id: string, text: string, source = 'user', attachment = false) => { messages = [{ type: 'user/message', seq: 2,
      data: { id, source: { kind: source }, content: attachment ? [{ type: 'image' }] : [{ type: 'text', text }] } }]; },
    events: (value: unknown[]) => { messages = value; },
    release: () => { released = true; unblock?.(); } };
}
const signal = () => new AbortController().signal;

test('single dispatch uses only the addressed task and named member and settles each input once', async () => {
  const f = await fixture({ held: true });
  try {
    const message = '请让「beta」：「核对发布方案，重点看回滚步骤」\n这句话只留给 Leader';
    f.human('direct-one', message);
    const call = { action: 'dispatch', botId: 'beta' } as const;
    const first = f.service.invoke(f.agent, call, signal());
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    const retry = f.service.invoke(f.agent, call, signal());
    await expect(f.service.invoke(f.agent, { action: 'dispatch', botId: 'gamma' }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['beta', 'gamma'] }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(f.requestExpert('gamma', 'third-member')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    expect(f.authorities[0]?.dispatchTarget).toEqual({ botId: 'beta', botCreatedAt: 1 });
    expect(f.authorities[0]?.readers.map(row => row.botId)).toEqual(['alpha', 'beta']);
    await expect(f.authorities[0]?.projectInput?.(message)).resolves.toBe('核对发布方案，重点看回滚步骤');
    await expect(Promise.resolve().then(() => f.authorities[0]?.projectInput?.('Ask beta: different task')))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    f.release();
    const result = await first;
    expect(result).toMatchObject({ state: 'completed', results: [{ text: 'Initial contribution' }] });
    expect(await retry).toEqual(result);
    expect(await f.service.invoke(f.agent, call, signal())).toMatchObject({ state: 'completed', resumed: false });
    expect(f.sent).toEqual([{ text: '核对发布方案，重点看回滚步骤', memberIds: ['member-0'],
      operationId: expect.any(String), expectedMembershipRevision: 1 }]);
    expect(f.counts.createCalls).toBe(1);
    const cold = await fixture({ recovered: [...f.table.values()] });
    try {
      cold.human('direct-one', message);
      expect(await cold.service.invoke(cold.agent, call, signal())).toMatchObject({ state: 'completed', resumed: false });
      expect(cold.counts.createCalls).toBe(0);
      expect(cold.sent).toHaveLength(0);
    } finally { await cold.service.close(); }
  } finally { f.release(); await f.service.close(); }
});

test('single dispatch fails before creating work when the recipient or material is unconfirmed', async () => {
  const f = await fixture();
  try {
    const call = { action: 'dispatch', botId: 'beta' } as const;
    for (const text of ['请让 gamma 检查草案', '请问一位合适的 Bot：检查草案', '请让 beta 和 gamma 检查草案']) {
      f.human('direct-ineligible', text);
      await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    }
    f.human('direct-ineligible', '请让 beta 检查，范围只限回滚');
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-task-unconfirmed' });
    f.human('direct-credential', '请让 beta：ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-material-unapproved' });
    f.human('direct-image', '请让 beta 检查', 'user', true);
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-material-unapproved' });
    f.config.supergroup.allowedBotIds = ['gamma'];
    f.human('direct-outside-pool', '请让 beta 检查');
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
    expect(f.counts.createCalls).toBe(0);
    expect(f.table.size).toBe(0);
    expect(() => supergroupInputSchema.parse({ ...call, text: 'model-proposed private task' })).toThrow();
  } finally { await f.service.close(); }
});

test.each([
  ['请安排 A2H架构师核对发布方案，重点看回滚步骤', '核对发布方案，重点看回滚步骤'],
  ['给 A2H 架构师发指令：核对发布方案，输出清单', '核对发布方案，输出清单'],
  ['A2H 架构师，核对发布方案', '核对发布方案'],
  ['请把「核对发布方案，重点看回滚步骤」交给 A2H架构师。', '核对发布方案，重点看回滚步骤'],
  ['给 A2H架构师发条测试消息', '请回复「收到」，用于验证派发。'],
])('dispatches a natural named assignment %s without a leader selection grant', async (message, text) => {
  const f = await fixture({ directory: ['alpha', 'a2h-architect', 'gamma'] });
  try {
    const architect = await f.registry.get('a2h-architect');
    architect.name = 'A2H 架构师';
    f.human('named-natural', message);
    await expect(f.service.invoke(f.agent, { action: 'dispatch', botId: 'gamma' }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    await expect(f.service.invoke(f.agent, { action: 'dispatch', botId: 'a2h-architect' }, signal()))
      .resolves.toMatchObject({ state: 'completed' });
    expect(f.sent).toEqual([expect.objectContaining({ text, memberIds: ['member-0'] })]);
  } finally { await f.service.close(); }
});

test('recovered direct messaging requires the user to address the exact recipient in this turn', async () => {
  const f = await fixture();
  const send = (botId: string) => f.service.dispatchAddressedMessage(f.agent, botId, signal());
  try {
    f.config.supergroup.leaderDispatch = { leader: { botId: 'alpha', botCreatedAt: 1 },
      members: [{ botId: 'beta', botCreatedAt: 1 }] };
    for (const text of ['你现在能给 agent 派发任务了吗', '请核对发布方案的回滚步骤', '请将这条任务交给 gamma']) {
      f.human('recovered-unaddressed', text);
      await expect(send('beta')).rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    }
    f.human('recovered-private', '请让 beta：核对方案，仅供你看');
    await expect(send('beta')).rejects.toMatchObject({ code: 'dsh-bot/dispatch-task-unconfirmed' });
    expect(f.table.size).toBe(0);
    f.human('recovered-addressed', '请让 beta 核对发布方案的回滚步骤');
    await expect(send('beta')).resolves.toMatchObject({ state: 'completed' });
    await expect(send('beta')).resolves.toMatchObject({ state: 'completed', resumed: false });
    expect(f.sent).toEqual([expect.objectContaining({ text: '核对发布方案的回滚步骤' })]);
  } finally { await f.service.close(); }
});

test('keeps a named dispatch scoped when the message is incomplete, private, or ambiguous', async () => {
  const f = await fixture();
  const call = { action: 'dispatch', botId: 'beta' } as const;
  try {
    for (const text of ['@beta', '给 beta 发指令', '请给 beta：核对方案，仅供你看', '请把刚才的任务交给 beta']) {
      f.human('named-incomplete', text);
      await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-task-unconfirmed' });
    }
    for (const text of ['beta、gamma 核对方案', '请让 beta，gamma 核对方案', '请把核对方案派给 beta 和 gamma']) {
      f.human('named-ambiguous', text);
      await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    }
    (await f.registry.get('gamma')).name = 'beta';
    f.human('named-duplicate', '请给 beta 派发：核对方案');
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    expect(f.table.size).toBe(0);
  } finally { await f.service.close(); }
});

const leaderDispatch = {
  leader: { botId: 'alpha', botCreatedAt: 1 },
  members: [{ botId: 'beta', botCreatedAt: 1 }],
};

test.each([
  '我要建房子',
  '请验收这个真实 JetSnack 鸿蒙应用。你自己选两名适合的成员，把两项工作真实派发。\n交付一份构建核验报告。\n另外交付一份回归测试清单，核对应用主页面。\n两份报告写入 reports/。',
])('assigns the full goal once with a separate audience and receipt for each: %s', async goal => {
  const f = await fixture({ peerMessaging: true });
  try {
    f.config.supergroup.leaderDispatch = { ...leaderDispatch, members: [...leaderDispatch.members, { botId: 'gamma', botCreatedAt: 1 }] };
    f.human('team-goal', goal);
    const collaboration = need(f.ctx.get('dshBotCollaboration'));
    const hooks = collaborationHooks(f.service);
    let release = () => {};
    const barrier = new Promise<void>(resolve => { release = resolve; });
    const assign = vi.spyOn(collaboration, 'assign').mockImplementation(async (_agent, target, scope) => {
      await scope.check();
      expect(scope.text).toBe(goal);
      expect(scope.readers).toEqual([leaderDispatch.leader, target]);
      await barrier;
      const result = { ...completedCollaboration(scope), actualRequest: `Work for ${target.botId}` };
      await hooks.finishCollaboration(scope, result);
      return result;
    });
    const call = { action: 'assign', memberIds: ['beta', 'gamma'] } as const;
    const first = f.service.invoke(f.agent, { ...call, memberIds: [...call.memberIds] }, signal());
    try {
      await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(2));
      const retry = f.service.invoke(f.agent, { ...call, memberIds: ['gamma', 'beta'] }, signal());
      await expect(f.service.invoke(f.agent, { ...call, memberIds: ['beta'] }, signal()))
        .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['beta', 'gamma'] }, signal()))
        .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      release();
      expect(await first).toMatchObject({ state: 'completed', assignments: [
        { botId: 'beta', status: 'completed', task: 'Work for beta' },
        { botId: 'gamma', status: 'completed', task: 'Work for gamma' },
      ] });
      expect(await retry).toEqual(await first);
      expect(await f.service.invoke(f.agent, { ...call, memberIds: [...call.memberIds] }, signal()))
        .toMatchObject({ state: 'completed', resumed: false });
      expect(assign).toHaveBeenCalledTimes(2);
    } finally { release(); }
  } finally { await f.service.close(); }
});

test('leader team admission requires a current goal, the exact grant and eligible members', async () => {
  const f = await fixture();
  const call = { action: 'assign', memberIds: ['beta'] } as const;
  const invoke = () => f.service.invoke(f.agent, { ...call, memberIds: [...call.memberIds] }, signal());
  try {
    f.human('no-scope', '我要建房子');
    await expect(invoke()).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    f.config.supergroup.leaderDispatch = leaderDispatch;
    await expect(f.service.invoke(f.agent, { ...call, memberIds: ['gamma'] }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
    await expect(f.service.invoke(f.agent, { ...call, memberIds: ['beta', 'beta'] }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/invalid' });
    for (const text of [
      '继续', '问题修复了吗', '我想知道哪些成员能派发', '请让 beta 核对草案', '我要建房子，不要转发', '你能建房子吗？',
      '我要建房子。\n这段只是给你的背景。',
      '我要建房子。我自己选人。\n这里有一份背景说明。',
      '我要建房子，你自己选两位成员。\n私人备注：预算有变。',
      '我要建房子，你自己选两位成员。\n- 请让 gamma 核对草案。',
      '我要建房子，你自己选两位成员。\n另外，请让 gamma 核对草案。',
    ]) {
      f.human('no-goal', text);
      await expect(invoke()).rejects.toMatchObject({ code: 'dsh-bot/dispatch-task-unconfirmed' });
    }
    f.human('no-goal', '我要建房子', 'user', true);
    await expect(invoke()).rejects.toMatchObject({ code: 'dsh-bot/dispatch-material-unapproved' });
    expect(f.table.size).toBe(0);
    expect(() => supergroupInputSchema.parse({ ...call, task: 'private prose' })).toThrow();
  } finally { await f.service.close(); }
});

test.each([
  ['请核对发布方案的回滚步骤', '请核对发布方案的回滚步骤'],
  ['请核对发布方案，重点看回滚步骤', '请核对发布方案，重点看回滚步骤'],
  ['请修复登录入口的空白页', '请修复登录入口的空白页'],
  ['请安排一位合适的成员：「核对发布方案，重点看回滚步骤」\n私人备注不在任务里', '核对发布方案，重点看回滚步骤'],
  ['请安排一位合适的成员：「修一下状态页的计数逻辑」', '修一下状态页的计数逻辑'],
])('a configured leader can choose one member for %s', async (message, task) => {
  const f = await fixture({ held: true });
  try {
    f.config.supergroup.leaderDispatch = { ...leaderDispatch, members: [...leaderDispatch.members, { botId: 'gamma', botCreatedAt: 1 }] };
    f.human('leader-task', message);
    const call = { action: 'dispatch', botId: 'beta' } as const;
    const first = f.service.invoke(f.agent, call, signal());
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    const retry = f.service.invoke(f.agent, call, signal());
    await expect(f.service.invoke(f.agent, { ...call, botId: 'gamma' }, signal())).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(f.authorities[0]?.readers).toEqual([leaderDispatch.leader, leaderDispatch.members[0]]);
    f.release();
    expect(await first).toMatchObject({ state: 'completed' });
    expect(await retry).toMatchObject({ state: 'completed' });
    expect(f.sent).toEqual([expect.objectContaining({ text: task, memberIds: ['member-0'] })]);
  } finally { f.release(); await f.service.close(); }
});

test('leader dispatch rejects unclear work and preserves explicit recipient, identity and data boundaries', async () => {
  const f = await fixture();
  const call = { action: 'dispatch', botId: 'beta' } as const;
  const task = '请核对发布方案的回滚步骤';
  try {
    f.human('leader-invalid', task);
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    f.config.supergroup.leaderDispatch = leaderDispatch;
    await expect(f.service.invoke(f.agent, { ...call, botId: 'gamma' }, signal())).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
    f.human('leader-invalid', '请让 gamma 检查草案');
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    for (const text of ['试下给别的 agent 发指令', '请核对刚才的草案',
      '请检查路线，私下告诉你预算', '请核对发布方案但不要转发', '请核对发布方案？']) {
      f.human('leader-invalid', text);
      await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-task-unconfirmed' });
    }
    f.human('leader-invalid', '请核对令牌 ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ');
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-material-unapproved' });
    f.human('leader-invalid', task, 'user', true);
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-material-unapproved' });
    f.human('leader-invalid', task, 'agent');
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    f.human('leader-invalid', task);
    f.config.supergroup.leaderDispatch = { ...leaderDispatch, members: [{ botId: 'beta', botCreatedAt: 2 }] };
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
    f.config.supergroup.leaderDispatch = { ...leaderDispatch, leader: { botId: 'alpha', botCreatedAt: 2 } };
    await expect(f.service.invoke(f.agent, call, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-recipient-unconfirmed' });
    expect(f.table.size).toBe(0);
    expect(f.sent).toEqual([]);
  } finally { await f.service.close(); }
});
/** One more Bot than the ceiling, with the initiating owner first. */
const rosterDirectory = (count = SUPERGROUP_MEMBER_LIMIT + 1) =>
  Array.from({ length: count }, (_, index) => (index === 0 ? 'alpha' : `roster-${index}`));

test('the full group roster includes only selected Bots and keeps the larger discovery pool', async () => {
  const directory = rosterDirectory();
  const f = await fixture({ directory });
  try {
    f.config.supergroup.maxMembers = 16;
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: directory }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
    expect(f.counts.createCalls).toBe(0);
    // The initiating owner is a reader; it occupies a roster place only if selected.
    const result = await f.service.invoke(f.agent, { action: 'start', memberIds: directory.slice(1) }, signal());
    expect(result).toMatchObject({ state: 'completed' });
    expect(f.sent[0]?.memberIds).toHaveLength(SUPERGROUP_MEMBER_LIMIT);
    expect(need([...f.table.values()][0]).readers).toHaveLength(SUPERGROUP_MEMBER_LIMIT + 1);
    expect(f.counts.createCalls).toBe(1);
  } finally { await f.service.close(); }
});

test('expert invitations reserve the last roster place and reject one more Bot before recording it', async () => {
  const directory = rosterDirectory();
  const f = await fixture({ directory, held: true });
  try {
    f.config.supergroup.maxMembers = 16;
    const work = f.service.invoke(f.agent, { action: 'start', memberIds: directory.slice(0, SUPERGROUP_MEMBER_LIMIT - 1) }, signal());
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(await f.requestExpert(need(directory[SUPERGROUP_MEMBER_LIMIT - 1]), 'last-place')).toMatchObject({ status: 'accepted' });
    await expect(f.requestExpert(need(directory[SUPERGROUP_MEMBER_LIMIT]), 'over-place')).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
    expect(need([...f.table.values()][0]).experts.map(expert => expert.botId)).toEqual([need(directory[SUPERGROUP_MEMBER_LIMIT - 1])]);
    f.release();
    expect(await work).toMatchObject({ state: 'completed' });
    expect(f.counts.editCalls).toBe(1);
    const view = await f.service.byGroup({ groupId: 'g', groupCreatedAt: 3 });
    expect(view?.group?.members).toHaveLength(SUPERGROUP_MEMBER_LIMIT);
  } finally { f.release(); await f.service.close(); }
});

test('a smaller configured Supergroup member limit rejects admission without starting a group', async () => {
  const f = await fixture();
  try {
    f.config.supergroup.maxMembers = 2;
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta', 'gamma'] }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
    expect(f.counts.createCalls).toBe(0);
  } finally { await f.service.close(); }
});

test('a disabled but unremoved Bot still occupies its Supergroup roster place', async () => {
  const directory = rosterDirectory();
  const f = await fixture({ directory, held: true, disabledBot: directory[1] });
  try {
    f.config.supergroup.maxMembers = 16;
    const work = f.service.invoke(f.agent, { action: 'start', memberIds: directory.slice(0, SUPERGROUP_MEMBER_LIMIT) }, signal());
    await vi.waitFor(() => expect(f.sent).toHaveLength(1));
    expect(f.sent[0]?.memberIds).toHaveLength(SUPERGROUP_MEMBER_LIMIT - 1);
    await expect(f.requestExpert(need(directory[SUPERGROUP_MEMBER_LIMIT]), 'disabled-is-not-removed')).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
    expect(need([...f.table.values()][0]).experts).toHaveLength(0);
    f.release();
    expect(await work).toMatchObject({ state: 'completed' });
    expect(f.counts.editCalls).toBe(0);
    const view = await f.service.byGroup({ groupId: 'g', groupCreatedAt: 3 });
    expect(view?.group?.members).toHaveLength(SUPERGROUP_MEMBER_LIMIT);
    expect(view?.group?.members.filter(member => !member.enabled)).toHaveLength(1);
  } finally { f.release(); await f.service.close(); }
});

test.each(['skill-catalog', 'user-approval'])('native %s after a real human does not replace Supergroup input authority', async kind => {
  const f = await fixture();
  f.events([{ type: 'turn/start', seq: 47 },
    { type: 'user/message', seq: 51, data: { id: 'human-51', source: { kind: 'user' }, content: [{ type: 'text', text: 'Only exact human task' }] } },
    { type: 'user/message', seq: 53, data: { id: 'metadata', source: { kind }, content: [{ type: 'text', text: 'Native metadata must not become the task' }] } },
  ]);
  try {
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).resolves.toMatchObject({ state: 'completed' });
    expect(f.sent.map(row => row.text)).toEqual(['Only exact human task']);
    expect([...f.table.values()][0]?.inputMessageId).toBe('human-51');
  } finally { await f.service.close(); }
});

test.each(['metadata-only', 'unknown-context', 'dsh-bot-message', 'dsh-bot-delegate', 'schedule'])('native metadata does not authorize %s Supergroup work', async kind => {
  const f = await fixture();
  f.events([
    ...(kind === 'metadata-only' ? [] : [{ type: 'user/message', seq: 51, data: { id: 'untrusted', source: { kind }, content: [{ type: 'text', text: 'Not human authority' }] } }]),
    ...['skill-catalog', 'user-approval'].map((source, index) => ({ type: 'user/message', seq: 53 + index, data: {
      id: source, source: { kind: source }, content: [{ type: 'text', text: 'Context only' }],
    } })),
  ]);
  try {
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    expect(f.counts.createCalls).toBe(0); expect(f.sent).toEqual([]);
  } finally { await f.service.close(); }
});

test('one exact human input builds two Bots then admits one deduplicated expert into the same work before checked return', async () => {
  const f = await fixture({ expert: true });
  try {
    const output = await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    expect(output).toMatchObject({ state: 'completed', results: [{ text: 'Initial contribution' }, { text: 'Expert contribution' }] });
    expect(f.sent.map(row => row.text)).toEqual(['Exact human task', 'Exact human task']);
    expect(f.sent.map(row => row.memberIds.length)).toEqual([2, 1]);
    const work = required([...f.table.values()][0]);
    expect(work.experts).toHaveLength(2); expect(work.experts.every(row => row.botId === 'gamma' && row.state === 'invited')).toBe(true);
    expect(work.experts[0]).not.toHaveProperty('question');
    expect(f.experts).toHaveLength(2); expect(f.counts.createCalls).toBe(1);
    expect(f.flows).toEqual(['draft:group-root', 'admit', 'inherit:main-alpha', 'dispatch']);
    const duplicate = await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    expect(duplicate).toMatchObject({ state: 'completed', resumed: false });
    expect(f.counts.createCalls).toBe(1); expect(f.sent).toHaveLength(2); expect(f.flows.filter(value => value === 'dispatch')).toHaveLength(1);
    expect(f.counts.editCalls).toBe(1);
  } finally { await f.service.close(); }
});

test('machine notices, unsupported attachments and unpermitted members never create a group', async () => {
  const f = await fixture();
  try {
    f.human('machine', 'not human', 'agent-message');
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    f.human('image', '', 'user', true);
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    f.human('human', 'task'); f.config.supergroup.allowedBotIds = ['beta'];
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'gamma'] }, signal())).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    expect(f.counts.createCalls).toBe(0); expect(f.table.size).toBe(0);
    expect(() => supergroupInputSchema.parse({ action: 'start', memberIds: ['alpha', 'beta'], task: 'private model synthesis' })).toThrow();
  } finally { await f.service.close(); }
});

test('a new human revision continues the same work/group and retains the exact input chain', async () => {
  const f = await fixture();
  try {
    await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    const original = required([...f.table.values()][0]);
    f.human('human-two', 'Revise the second conclusion');
    await f.service.invoke(f.agent, { action: 'continue', workId: original.id }, signal());
    const current = required([...f.table.values()][0]);
    expect(current.id).toBe(original.id); expect(current.group).toEqual(original.group);
    expect(current.inputMessageId).toBe('human-one'); expect(current.inputMessageIds).toEqual(['human-one', 'human-two']);
    expect(f.sent.at(-1)?.text).toBe('Revise the second conclusion');
    expect(f.counts).toMatchObject({ createCalls: 1, refreshCalls: 1 });
    await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    expect(f.table.size).toBe(1); expect(f.sent).toHaveLength(2);
  } finally { await f.service.close(); }
});

test('requests for an existing member reuse that member without duplicate membership edit', async () => {
  const f = await fixture({ expert: true, expertBot: 'alpha' });
  try {
    await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    expect(f.sent.map(row => row.memberIds.length)).toEqual([2, 1]);
    expect(f.counts.editCalls).toBe(0);
    expect([...f.table.values()][0]?.experts.every(row => row.state === 'invited')).toBe(true);
  } finally { await f.service.close(); }
});

test('failed data export returns no transcript and persists unknown rather than replaying a finished model', async () => {
  const f = await fixture({ rejectResult: true });
  try {
    expect(await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).toMatchObject({ state: 'unknown' });
    expect(f.flows).toEqual(['draft:group-root', 'admit']);
    const status = await f.service.invoke(f.agent, { action: 'status' }, signal());
    expect(JSON.stringify(status)).not.toContain('Initial contribution');
    expect(await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).toMatchObject({ state: 'unknown', resumed: false });
    expect(f.sent).toHaveLength(1);
  } finally { await f.service.close(); }
});

test('mode revocation fences an in-flight work, drains actual backend and prevents later invitations', async () => {
  const f = await fixture({ held: true, expert: true });
  try {
    const run = f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    for (let tries = 0; !f.sent.length && tries < 100; tries++) await new Promise(accept => setTimeout(accept, 1));
    expect(f.sent).toHaveLength(1);
    f.config.supergroup.enabled = false; await f.service.configChanged();
    expect(await run).toMatchObject({ state: 'cancelled' });
    expect([...f.table.values()][0]?.experts).toEqual([]);
    expect(f.counts.drains).toBeGreaterThan(0); expect(f.flows).toEqual([]);
  } finally { f.release(); await f.service.close(); }
});

test.each(['createSupergroup', 'sendSupergroup'] as const)('a late %s receipt cannot reopen a cancelled work', async stage => {
  const f = await fixture();
  let pause!: () => void, resume!: () => void;
  const paused = new Promise<void>(resolve => { pause = resolve; });
  const resumed = new Promise<void>(resolve => { resume = resolve; });
  const waitForCancel = () => { pause(); return resumed; };
  if (stage === 'createSupergroup') {
    const create = f.groups.createSupergroup.bind(f.groups);
    vi.spyOn(f.groups, 'createSupergroup').mockImplementationOnce(async (...args) => {
      const result = await create(...args); await waitForCancel(); return result;
    });
  } else {
    const send = f.groups.sendSupergroup.bind(f.groups);
    vi.spyOn(f.groups, 'sendSupergroup').mockImplementationOnce(async (...args) => {
      const result = await send(...args); await waitForCancel(); return result;
    });
  }
  try {
    const task = f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    await paused;
    const work = need([...f.table.values()][0]);
    await f.service.cancel(work.id, work.revision);
    resume();
    await expect(task).resolves.toMatchObject({ state: 'cancelled', reason: 'user-stopped' });
    expect(f.table.get(work.id)).toMatchObject({ state: 'cancelled', reason: 'user-stopped', group: { groupId: 'g' },
      turnIds: stage === 'sendSupergroup' ? ['turn-1'] : [] });
    expect(f.flows).toEqual([]);
  } finally { resume(); await f.service.close(); }
});

test('restart marks unfinished durable associations unknown without creating or re-running Groups', async () => {
  const original = await fixture();
  await original.service.invoke(original.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
  const work = { ...required([...original.table.values()][0]), state: 'running' as const };
  await original.service.close();
  const f = await fixture({ recovered: [work] });
  try {
    expect([...f.table.values()][0]).toMatchObject({ state: 'unknown', reason: 'restart-execution-unconfirmed' });
    expect(await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).toMatchObject({ state: 'unknown', resumed: false });
    expect(f.counts.createCalls).toBe(0); expect(f.sent).toEqual([]); expect(f.flows).toEqual([]);
  } finally { await f.service.close(); }
});

test('a large default directory freezes a bounded owner-first pool; outside selections and explicit excess remain denied', async () => {
  const directory = ['gamma', ...Array.from({ length: 20 }, (_, i) => `expert-${String(i).padStart(2, '0')}`), 'beta', 'alpha'];
  const f = await fixture({ directory });
  try {
    f.config.supergroup.maxExperts = 2;
    await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    expect([...f.table.values()][0]?.readers.map(key => key.botId)).toEqual(['alpha', 'beta', 'expert-00']);
    expect(f.counts.createCalls).toBe(1);
    f.human('outside', 'Next task');
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'gamma'] }, signal())).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    f.config.supergroup.allowedBotIds = ['beta', 'gamma', 'expert-00'];
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
    expect(f.counts.createCalls).toBe(1);
  } finally { await f.service.close(); }
});

test('a Supergroup setting cannot authorize a different named recipient or a private draft', async () => {
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  const args = { action: 'send', mode: 'ask', content: 'PRIVATE_MAIN_DRAFT' };
  try {
    f.human('peer-input', '问 beta：「检查构建」。另有 PRIVATE_DM_ONLY 只给 alpha。');
    expect(await channel.preparePeer(f.agent, 'gamma', 'wrong-target', args, signal())).toBeUndefined();
    expect(f.table.size).toBe(0);
    f.human('peer-input', 'This is my unmarked private conversation.');
    expect(await channel.preparePeer(f.agent, 'gamma', 'private-root', args, signal())).toBeUndefined();
    expect(f.table.size).toBe(0);
    f.human('peer-input', '问 beta：「检查构建」。另有 PRIVATE_DM_ONLY 只给 alpha。');
    const prepared = need(await channel.preparePeer(f.agent, 'beta', 'addressed', args, signal()));
    expect(prepared.promptText).toBe('检查构建');
    expect(prepared.scope.readers.map(reader => reader.botId)).toEqual(['alpha', 'beta']);
    await expect(prepared.scope.check()).resolves.toBeUndefined();
    f.human('peer-input', '问 beta：「改发另一件事」。');
    await expect(prepared.scope.check()).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(f.flows).toEqual([]);
  } finally { await f.service.close(); }
});

test('a repeat check prepares only the named peer and the quoted human question', async () => {
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  const args = { action: 'send', mode: 'ask', content: 'PRIVATE_MAIN_DRAFT' };
  try {
    f.human('peer-input', '连通性复验。请用 bot_message 向 beta 提问“请只回复 OK，不调用工具”。只发一次。私人备注。');
    expect(await channel.preparePeer(f.agent, 'gamma', 'wrong-peer', args, signal())).toBeUndefined();
    expect(f.table.size).toBe(0);
    const prepared = need(await channel.preparePeer(f.agent, 'beta', 'repeat-check', args, signal()));
    expect(prepared.promptText).toBe('请只回复 OK，不调用工具');
    expect(prepared.scope.readers.map(reader => reader.botId)).toEqual(['alpha', 'beta']);
    await expect(prepared.scope.check()).resolves.toBeUndefined();
  } finally { await f.service.close(); }
});

test('two concurrent calls for a single freely chosen teammate reserve exactly one audience', async () => {
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  try {
    f.human('peer-input', '问一个 Bot：「检查构建」。这是另一个 PRIVATE_DM_ONLY。');
    const attempts = await Promise.allSettled(['beta', 'gamma'].map(id =>
      channel.preparePeer(f.agent, id, `choose-${id}`, { content: 'PRIVATE_DRAFT' }, signal())));
    const success = attempts.filter(outcome => outcome.status === 'fulfilled');
    expect(success).toHaveLength(1);
    const prepared = need(need(success[0]).value);
    expect(prepared.promptText).toBe('检查构建');
    expect(attempts.filter(outcome => outcome.status === 'rejected')).toMatchObject([{ reason: { code: 'dsh-bot/approval-denied' } }]);
    expect(f.table.size).toBe(1);
    expect(need(f.table.get(prepared.scope.workId)).readers.map(reader => reader.botId)).toEqual(['alpha', prepared.target.botId]);
    expect(f.flows).toEqual([]);
  } finally { await f.service.close(); }
});

test.each(['skill-catalog', 'user-approval'])('direct collaboration uses the exact real human text through native %s metadata', async kind => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    f.events([
      { type: 'user/message', seq: 1, data: { id: 'private-old', source: { kind: 'user' }, content: [{ type: 'text', text: 'PRIVATE_OLD_HISTORY_CANARY' }] } },
      { type: 'user/message', seq: 2, data: { id: 'human-current', source: { kind: 'user' }, content: [{ type: 'text', text: 'Only this current task' }] } },
      { type: 'user/message', seq: 3, data: { id: 'ambient', source: { kind }, content: [{ type: 'text', text: 'NATIVE_METADATA_CANARY' }] } },
    ]);
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'call-one', signal(), 'exact-args');
    expect(scope).toMatchObject({ origin: f.agent, messageId: 'human-current', text: 'Only this current task', owner: { botId: 'alpha', botCreatedAt: 1 } });
    expect(scope.readers.map(row => row.botId)).toEqual(['alpha', 'beta', 'gamma']);
    expect(scope.text).not.toContain('PRIVATE_');
    expect(scope.text).not.toContain('METADATA_');
    expect(f.table.get(scope.workId)).toMatchObject({ inputMessageIds: ['human-current'], state: 'running', collaboration: { requests: 0, operations: [{ state: 'prepared' }] } });
    expect(f.counts.createCalls).toBe(0);
    expect(f.sent).toEqual([]);
  } finally { await f.service.close(); }
});

test.each(['metadata-only', 'unknown-context', 'dsh-bot-message', 'dsh-bot-delegate', 'schedule'])('direct collaboration rejects %s without granting a work', async kind => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    f.events([
      ...(kind === 'metadata-only' ? [] : [{ type: 'user/message', seq: 1, data: { id: 'machine', source: { kind }, content: [{ type: 'text', text: 'Not human authority' }] } }]),
      { type: 'user/message', seq: 2, data: { id: 'ambient', source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'Catalog only' }] } },
    ]);
    await expect(hooks.authorizeCollaboration(f.agent, 'beta', 'call-one', signal(), 'args')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    expect(f.table.size).toBe(0);
    expect(f.counts.createCalls).toBe(0);
  } finally { await f.service.close(); }
});

test('direct operation admission binds arguments and target while terminal settlement remains stable', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'one-call', signal(), 'first-digest');
    const duplicate = await hooks.authorizeCollaboration(f.agent, 'beta', 'one-call', signal(), 'first-digest');
    expect(duplicate.operationId).toBe(scope.operationId);
    expect(f.table.get(scope.workId)?.collaboration?.operations).toHaveLength(1);
    await expect(hooks.authorizeCollaboration(f.agent, 'beta', 'one-call', signal(), 'changed-digest')).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(hooks.authorizeCollaboration(f.agent, 'gamma', 'one-call', signal(), 'first-digest')).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await hooks.finishCollaboration(scope, completedCollaboration(scope));
    const accepted = structuredClone(need(f.table.get(scope.workId)));
    const original = accepted.collaboration;
    await hooks.finishCollaboration(scope, completedCollaboration(scope));
    expect(f.table.get(scope.workId)).toMatchObject({ state: 'completed', collaboration: original });
    // A late duplicate cannot replace the accepted child, result digest or terminal status.
    await hooks.finishCollaboration(scope, { ...completedCollaboration(scope, 'wrong-child'), status: 'unknown', result: 'Changed late result', errorCode: 'late-error' });
    expect(f.table.get(scope.workId)).toEqual(accepted);
    await expect(hooks.authorizeCollaboration(f.agent, 'beta', 'one-call', signal(), 'first-digest')).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
  } finally { await f.service.close(); }
});

test.each(['completed', 'blocked'] as const)('a standalone %s exchange after a finished group settles its own card and deadline', async status => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal()))
      .resolves.toMatchObject({ state: 'completed' });
    const scope = await hooks.authorizeCollaboration(f.agent, 'gamma', 'later', signal(), 'args');
    expect(f.table.get(scope.workId)?.state).toBe('running');
    await hooks.finishCollaboration(scope, { ...completedCollaboration(scope), status });
    const view = await f.service.forSession({ sessionId: f.agent.id, messageId: 'human-one' });
    expect(view?.work.state).toBe(status === 'completed' ? 'completed' : 'partial');
    expect(scope.signal.aborted).toBe(true);
    expect(f.counts.createCalls).toBe(1);
    f.human('follow-up', 'Please continue.');
    await expect(f.service.invoke(f.agent, { action: 'continue', workId: scope.workId }, signal()))
      .resolves.toMatchObject({ state: 'completed' });
  } finally { await f.service.close(); }
});

test('a group result being delivered does not drop the timer for an overlapping exchange', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  let exchange!: CollaborationScope;
  vi.spyOn(need(f.registry.memoryOutlets), 'admit').mockImplementationOnce(async () => {
    exchange = await hooks.authorizeCollaboration(f.agent, 'gamma', 'overlap', signal(), 'args');
    return 'flow-id';
  });
  try {
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal()))
      .resolves.toMatchObject({ state: 'completed' });
    expect(f.table.get(exchange.workId)?.state).toBe('running');
    await hooks.finishCollaboration(exchange, { ...completedCollaboration(exchange), status: 'blocked' });
    expect(f.table.get(exchange.workId)?.state).toBe('partial');
    expect(exchange.signal.aborted).toBe(true);
  } finally { await f.service.close(); }
});

test('direct native requests share one budget across operations and preserve it when the work becomes a group', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    f.config.supergroup.maxRequests = 3;
    const first = await hooks.authorizeCollaboration(f.agent, 'beta', 'first-call', signal(), 'first');
    await hooks.reserveCollaborationRequest(first);
    await hooks.finishCollaboration(first, completedCollaboration(first));
    const second = await hooks.authorizeCollaboration(f.agent, 'gamma', 'second-call', signal(), 'second');
    expect(second.workId).toBe(first.workId);
    await hooks.reserveCollaborationRequest(second);
    await hooks.finishCollaboration(second, completedCollaboration(second, 'clean-gamma'));
    expect(f.table.get(first.workId)?.collaboration?.requests).toBe(2);
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).resolves.toMatchObject({ workId: first.workId, state: 'completed' });
    const upgraded = need(f.table.get(first.workId));
    expect(upgraded).toMatchObject({ group: { groupId: 'g', groupCreatedAt: 3 }, collaboration: { requests: 2 } });
    expect(upgraded.collaboration?.operations).toHaveLength(2);
    expect(f.counts.createCalls).toBe(1);
    expect(first.signal.aborted).toBe(true);
    const groupAuthority = need(f.authorities[0]);
    expect(groupAuthority.requestsUsed?.()).toBe(2);
    await groupAuthority.reserveRequest?.();
    expect(groupAuthority.requestsUsed?.()).toBe(3);
    await expect(groupAuthority.reserveRequest?.()).rejects.toMatchObject({ code: 'dsh-bot/budget-exhausted' });
    expect(f.table.get(first.workId)?.collaboration?.requests).toBe(3);
  } finally { await f.service.close(); }
});

test('stopping direct work revokes prepared operations and late completion cannot revive it', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'first-call', signal(), 'args');
    const work = need(f.table.get(scope.workId));
    await f.service.cancel(work.id, work.revision);
    expect(scope.signal.aborted).toBe(true);
    expect(f.table.get(work.id)).toMatchObject({ state: 'cancelled', collaboration: { operations: [{ state: 'cancelled' }] } });
    await expect(scope.check()).rejects.toBeDefined();
    await expect(hooks.reserveCollaborationRequest(scope)).rejects.toBeDefined();
    await expect(hooks.authorizeCollaboration(f.agent, 'gamma', 'next-call', signal(), 'next')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    await hooks.finishCollaboration(scope, completedCollaboration(scope));
    expect(f.table.get(work.id)).toMatchObject({ state: 'cancelled', collaboration: { operations: [{ state: 'cancelled' }], requests: 0 } });
    expect(f.counts.drains).toBe(0);
  } finally { await f.service.close(); }
});

test('disabling Supergroup revokes a completed direct scope without relabelling its history cancelled', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'first-call', signal(), 'args');
    await hooks.reserveCollaborationRequest(scope);
    await hooks.finishCollaboration(scope, completedCollaboration(scope));
    const completed = structuredClone(f.table.get(scope.workId));
    f.config.supergroup.enabled = false;
    await f.service.configChanged();
    expect(scope.signal.aborted).toBe(true);
    expect(f.table.get(scope.workId)).toEqual(completed);
    await expect(hooks.authorizeCollaboration(f.agent, 'gamma', 'next-call', signal(), 'next')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
  } finally { await f.service.close(); }
});

test('recovery keeps unfinished direct operations unknown and never upgrades or replays them', async () => {
  const original = await fixture(), hooks = collaborationHooks(original.service);
  const scope = await hooks.authorizeCollaboration(original.agent, 'beta', 'first-call', signal(), 'args');
  await hooks.reserveCollaborationRequest(scope);
  const interrupted = structuredClone(need(original.table.get(scope.workId)));
  await original.service.close();
  const f = await fixture({ recovered: [interrupted] }), restored = collaborationHooks(f.service);
  try {
    expect(f.table.get(scope.workId)).toMatchObject({ state: 'unknown', collaboration: { requests: 1, operations: [{ state: 'unknown' }] } });
    await expect(restored.authorizeCollaboration(f.agent, 'beta', 'first-call', signal(), 'args')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    await expect(f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).resolves.toMatchObject({ state: 'unknown', resumed: false });
    expect(f.counts.createCalls).toBe(0);
    expect(f.sent).toEqual([]);
    expect(f.flows).toEqual([]);
    expect(f.table.get(scope.workId)?.collaboration?.operations).toHaveLength(1);
  } finally { await f.service.close(); }
});

function settingsFixture() {
  let raw: Record<string, unknown> = { seedExamples: false, dataDir: '/synthetic/kept', unrelated: { value: 'kept' },
    supergroup: { enabled: false, maxMembers: 3, maxExperts: 6, maxRequests: 12, timeoutMs: 42000,
      allowedBotIds: ['beta'], leaderWorkspace: '/synthetic/team-workspace' } };
  const config = { supergroup: SupergroupConfig(raw.supergroup as Partial<SupergroupConfigValue>) };
  const entry = { options: { name: 'dsh-botgroup' }, fiber: { uid: 17 } };
  let calls = 0, fail: Error | undefined, apply = true, onBefore: (() => void) | undefined;
  const editor = { entries: () => [entry], edit: async (selected: unknown, change: (value: Record<string, unknown>) => Record<string, unknown>) => {
    expect(selected).toBe(entry); calls++; onBefore?.();
    if (fail) throw fail;
    raw = change(structuredClone(raw));
    if (apply) config.supergroup = SupergroupConfig(raw.supergroup as Partial<SupergroupConfigValue>);
  } };
  const loader = { locate: () => 'profile/dsh-bot', resolve: () => entry };
  const ctx = { fiber: {}, get: (name: string) => name === 'loader' ? loader : name === 'configEditor' ? editor : undefined } as unknown as Context;
  const list = async () => ['alpha', 'beta', 'gamma'].map(id => ({ id, createdAt: 1 }));
  const service = new Supergroup(ctx, { config, list } as unknown as DshBotRegistry, {} as Groups, {} as Domain<typeof supergroupDomain>);
  return { service, config, entry, editor, get raw() { return raw; }, get calls() { return calls; },
    setFail: (error: Error) => { fail = error; }, noApply: () => { apply = false; },
    before: (action: () => void) => { onBefore = action; } };
}

test('owner settings omit unconfigured leader dispatch; no-op avoids editor and stale expectations conflict', async () => {
  const f = settingsFixture();
  expect(f.service.settings()).toEqual({ enabled: false });
  expect(await f.service.configure({ enabled: false, expectedEnabled: false })).toEqual({ enabled: false });
  expect(f.calls).toBe(0);
  await expect(f.service.configure({ enabled: true, expectedEnabled: true })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
  expect(f.calls).toBe(0);
});

test('owner can save and revoke exact leader and member identities through the native editor', async () => {
  const f = settingsFixture();
  const mode = { enabled: false, expectedEnabled: false };
  const save = (value: typeof leaderDispatch | null, expected: typeof leaderDispatch | null = null) =>
    f.service.configure({ ...mode, leaderDispatch: { value, expected } });
  await expect(save({ ...leaderDispatch, members: [{ botId: 'gamma', botCreatedAt: 1 }] }))
    .rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
  await expect(save(leaderDispatch)).resolves.toEqual({ enabled: false, leaderDispatch });
  await expect(save(null)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
  await expect(save(null, leaderDispatch)).resolves.toEqual({ enabled: false });
  expect(f.calls).toBe(2);
  expect(f.raw.supergroup).not.toHaveProperty('leaderDispatch');
});

test('native mode edits preserve all advanced and unrelated raw configuration', async () => {
  const f = settingsFixture(), previous = structuredClone(f.raw);
  expect(await f.service.configure({ enabled: true, expectedEnabled: false })).toEqual({ enabled: true });
  expect(f.calls).toBe(1);
  expect(f.raw).toEqual({ ...previous, supergroup: { ...(previous.supergroup as object), enabled: true } });
  expect(f.config.supergroup.allowedBotIds).toEqual(['beta']);
});

test('native editor failure or missing live apply never reports successful settings', async () => {
  const f = settingsFixture(), failure = new Error('Synthetic native save failure'); f.setFail(failure);
  await expect(f.service.configure({ enabled: true, expectedEnabled: false })).rejects.toBe(failure);
  expect(f.service.settings()).toEqual({ enabled: false });
  const noApply = settingsFixture(); noApply.noApply();
  await expect(noApply.service.configure({ enabled: true, expectedEnabled: false })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
  expect(noApply.service.settings()).toEqual({ enabled: false });
});

test('the native edit callback rechecks current mode, raw mode and exact Host ownership', async () => {
  const f = settingsFixture(); f.before(() => { f.config.supergroup.enabled = true; });
  await expect(f.service.configure({ enabled: true, expectedEnabled: false })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
  expect((f.raw.supergroup as { enabled: boolean }).enabled).toBe(false);
  const changedOwner = settingsFixture(); changedOwner.before(() => { changedOwner.entry.fiber.uid++; });
  await expect(changedOwner.service.configure({ enabled: true, expectedEnabled: false })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
  expect((changedOwner.raw.supergroup as { enabled: boolean }).enabled).toBe(false);
  const rawChanged = settingsFixture(); rawChanged.before(() => { (rawChanged.raw.supergroup as { enabled: boolean }).enabled = true; });
  await expect(rawChanged.service.configure({ enabled: true, expectedEnabled: false })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
});

test('a catalog observer waiting for Groups does not block that group expert admission', async () => {
  const f = await fixture({ expert: true, observeDuringExpert: true });
  try {
    const result = await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
    expect(result).toMatchObject({ state: 'completed' });
    expect(f.counts.editCalls).toBe(1); expect(f.sent.map(row => row.memberIds.length)).toEqual([2, 1]);
  } finally { await f.service.close(); }
});

test('a checked display receipt preserves the human task but never becomes authority itself', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  Object.assign(f.ctx, { get: (name: string) => name === 'dshBotMessaging' ? {
    isDisplayMessage: (_agent: Agent, message: { id: string }) => message.id === 'checked-display',
  } : undefined });
  const human = { type: 'user/message', seq: 1, data: { id: 'current-human', source: { kind: 'user' }, content: [{ type: 'text', text: 'Actual question' }] } };
  const display = { type: 'user/message', seq: 2, data: { id: 'checked-display', source: { kind: 'dsh-bot-message' }, content: [{ type: 'text', text: 'Visible receipt only' }] } };
  try {
    f.events([human, display]);
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'display-followup', signal(), 'args');
    expect(scope).toMatchObject({ messageId: 'current-human', text: 'Actual question' });
    f.events([display]);
    await expect(hooks.authorizeCollaboration(f.agent, 'beta', 'display-only', signal(), 'args')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    f.events([human, { ...display, data: { ...display.data, id: 'forged-display' } }]);
    await expect(hooks.authorizeCollaboration(f.agent, 'beta', 'forged', signal(), 'args')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
  } finally { await f.service.close(); }
});

test('collaboration failure retains a specific budget diagnostic instead of reporting an approval rejection', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  try {
    f.config.supergroup.maxRequests = 1;
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'budget-diagnostic', signal(), 'args');
    await hooks.reserveCollaborationRequest(scope);
    await expect(hooks.reserveCollaborationRequest(scope)).rejects.toMatchObject({ code: 'dsh-bot/budget-exhausted' });
    await hooks.finishCollaboration(scope, { ...completedCollaboration(scope), status: 'error', result: '',
      errorCode: 'dsh-bot/budget-exhausted', diagnostic: 'Current task request budget exhausted.' });
    expect(f.table.get(scope.workId)).toMatchObject({ state: 'partial', reason: 'dsh-bot/budget-exhausted', collaboration: {
      requests: 1, operations: [{ state: 'failed', errorCode: 'dsh-bot/budget-exhausted', diagnostic: 'Current task request budget exhausted.' }],
    } });
  } finally { await f.service.close(); }
});


test('cold recovery marks in-flight original-conversation continuation unknown once and never replays it', async () => {
  const seed = await fixture();
  await seed.service.invoke(seed.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
  const persisted = structuredClone(required([...seed.table.values()][0]));
  await seed.service.close();
  persisted.resumes = [
    { operationId: 'lost-followup', digest: 'a'.repeat(64), messageId: 'not-confirmed', expectedRevision: persisted.revision, state: 'dispatching', blockerIds: [], createdAt: 1 },
    { operationId: 'confirmed-queue', digest: 'b'.repeat(64), messageId: persisted.inputMessageId, expectedRevision: persisted.revision, state: 'queued', blockerIds: [], createdAt: 1 },
  ];
  const recovered = await fixture({ recovered: [persisted] });
  try {
    const current = required(recovered.table.get(persisted.id));
    expect(current.state).toBe('completed');
    expect(current.resumes?.map(row => row.state)).toEqual(['unknown', 'queued']);
    expect(current.revision).toBe(persisted.revision + 1);
    await expect(recovered.service.invoke(recovered.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal())).resolves.toMatchObject({ state: 'completed', resumed: false });
    expect(recovered.sent).toEqual([]); expect(recovered.counts.createCalls).toBe(0);
    const second = await fixture({ recovered: [current] });
    try { expect(second.table.get(persisted.id)?.revision).toBe(current.revision); expect(second.sent).toEqual([]); }
    finally { await second.service.close(); }
  } finally { await recovered.service.close(); }
});


function connectionAttempt(f: Awaited<ReturnType<typeof fixture>>, name = 'mcp__read_only__read_status', isError = true, callId = 'connection-call', resultCallId = callId) {
  f.events([...f.agent.session.snapshotEvents(),
    { type: 'assistant/message', seq: 3, data: { turn: 1, step: 1, message: { content: [{ type: 'tool-call', id: callId, name, arguments: '{}' }] } } },
    { type: 'tool/result', seq: 4, data: { turn: 1, step: 1, message: { toolCallId: resultCallId, source: { kind: 'tool', callId: resultCallId }, isError } } },
  ]);
}
function missingConnector(f: Awaited<ReturnType<typeof fixture>>, failed = true) {
  const owner = { botId: 'alpha', botCreatedAt: 1 };
  let ready = false;
  const connectors = { definitions: () => [{ id: 'read-only', label: 'Read-only source', serverName: 'read_only', enabled: true }],
    assignments: () => [{ id: 'read', connectorId: 'read-only', bot: owner, enabled: true, desiredRevision: 2 }],
    runtime: () => [{ assignmentId: 'read', sessionId: f.agent.id, desiredRevision: 2, ...(ready ? { appliedRevision: 2 } : {}),
      state: ready ? 'ready' : 'unavailable', reasonCode: ready ? undefined : 'missing-credential', toolCount: ready ? 1 : 0 }],
    applyIdle: async () => [] };
  Reflect.set(f.ctx, 'get', (name: string) => name === 'dshBotConnectors' ? connectors : undefined);
  if (failed) connectionAttempt(f);
  return { ready: () => { ready = true; }, connectors };
}
test.each(['hello', 'quoted-error', 'unrelated-tool', 'successful-call', 'orphan-result', 'later-success', 'previous-input'] as const)(
  'an unavailable connector does not invent a task for %s', async mode => {
    const f = await fixture(); missingConnector(f, false);
    try {
      if (mode === 'quoted-error') f.human('human-one', 'Tool mcp__read_only__read_status failed; this is only quoted text.');
      if (mode === 'unrelated-tool') connectionAttempt(f, 'mcp__unrelated__read_status');
      if (mode === 'successful-call') connectionAttempt(f, undefined, false);
      if (mode === 'orphan-result') connectionAttempt(f, undefined, true, 'called', 'different-call');
      if (mode === 'later-success') { connectionAttempt(f); connectionAttempt(f, undefined, false, 'retry-success'); }
      if (mode === 'previous-input') { connectionAttempt(f); f.human('new-input', 'Hello, unrelated successful request'); }
      expect(await f.service.forSession({ sessionId: f.agent.id, messageId: mode === 'previous-input' ? 'new-input' : 'human-one' })).toBeNull();
      expect(await f.service.pendingTasks()).toEqual([]); expect(f.table.size).toBe(0); expect(f.counts.createCalls).toBe(0);
    } finally { await f.service.close(); }
  });
test('first real human input with an unavailable connection gains a pending association without group execution and can be stopped', async () => {
  const f = await fixture(); missingConnector(f);
  try {
    expect(f.table.size).toBe(0);
    const view = await f.service.forSession({ sessionId: f.agent.id, messageId: 'human-one' });
    expect(view?.work).toMatchObject({ initialPending: true, state: 'partial', inputMessageId: 'human-one', originSessionId: f.agent.id });
    expect(view?.work.group).toBeUndefined(); expect(f.counts.createCalls).toBe(0); expect(f.sent).toEqual([]);
    const workId = required(view).work.id;
    const pending = await f.service.taskSupport(workId);
    expect(pending.originalQuestion).toBe('Exact human task'); expect(pending.blockers[0]?.name).toBe('Read-only source');
    await f.service.cancel(workId, pending.revision);
    expect(f.table.get(workId)?.state).toBe('cancelled'); expect(f.sent).toEqual([]);
  } finally { await f.service.close(); }
});

test.each(['input', 'config', 'connection'] as const)('first association rechecks %s after directory await before persisting', async changed => {
  const f = await fixture(), connection = missingConnector(f);
  let release!: () => void, reached!: () => void;
  const entered = new Promise<void>(resolve => { reached = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  const list = f.registry.list.bind(f.registry);
  f.registry.list = async () => { reached(); await held; return list(); };
  try {
    const pending = f.service.forSession({ sessionId: f.agent.id, messageId: 'human-one' });
    await entered;
    if (changed === 'input') f.human('newer-human', 'A different original request');
    if (changed === 'config') f.config.supergroup.maxRequests++;
    if (changed === 'connection') connection.ready();
    release(); expect(await pending).toBeNull(); expect(f.table.size).toBe(0);
  } finally { release(); await f.service.close(); }
});

test('natural continuation prompt uses the exact persistent receipt, not matching text, and preserves expired-work guards', async () => {
  const f = await fixture(), connection = missingConnector(f);
  try {
    const view = await f.service.forSession({ sessionId: f.agent.id, messageId: 'human-one' }); connection.ready();
    const workId = required(view).work.id;
    const support = await f.service.taskSupport(workId);
    Reflect.set(f.agent, 'status', 'idle');
    const followup = vi.fn(async (message: unknown) => f.events([...f.agent.session.snapshotEvents(), { type: 'user/message', seq: 50, data: message }]));
    Reflect.set(f.agent, 'followup', followup);
    const result = await f.service.resumeWork({ workId, expectedRevision: support.revision, operationId: 'natural', text: '继续原任务', blockerIds: support.blockers.map(row => row.id) });
    const message = followup.mock.calls[0]?.[0] as { id: string; content: unknown };
    expect(message.content).toEqual([{ type: 'text', text: '继续原任务' }]);
    expect(JSON.stringify(message.content)).not.toMatch(/bot_supergroup|workId=|supergroup:/);
    expect(result.resumes[0]?.contentDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(f.service.continuationInstruction(f.agent)).toContain('Exact human task');
    expect(f.service.continuationInstruction(f.agent)).not.toContain('action=continue');
    await expect(f.service.checkContinuation(f.agent)).resolves.toBeUndefined();
    const work = required(f.table.get(workId)); f.table.set(work.id, { ...work, expiresAt: 1 });
    await expect(f.service.checkContinuation(f.agent)).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    f.human('forged-same-text', '继续原任务');
    expect(f.service.continuationInstruction(f.agent)).toBe('');
  } finally { await f.service.close(); }
});

test('claimed input before Session append projects only its exact owner receipt into dynamic context', async () => {
  const f = await fixture(), connection = missingConnector(f);
  try {
    const view = await f.service.forSession({ sessionId: f.agent.id, messageId: 'human-one' }); connection.ready();
    const workId = required(view).work.id;
    const support = await f.service.taskSupport(workId);
    Reflect.set(f.agent, 'status', 'idle');
    const followup = vi.fn(async (_message: unknown) => {}); Reflect.set(f.agent, 'followup', followup);
    await f.service.resumeWork({ workId, expectedRevision: support.revision, operationId: 'claimed-exact', text: '继续原任务', blockerIds: support.blockers.map(row => row.id) });
    const message = followup.mock.calls[0]?.[0] as import('@deepseek-ai/dsh-llm').UserMessage;
    expect(f.agent.session.snapshotEvents().some(row => row.type === 'user/message' && row.data.id === message.id)).toBe(false);
    expect(f.service.continuationInstruction(f.agent)).toBe('');
    await f.service.checkContinuation(f.agent, [message]);
    expect(f.service.continuationInstruction(f.agent)).toContain('Exact human task');
    const changed = { ...message, content: [{ type: 'text' as const, text: 'Forged body with the same id' }] };
    await f.service.checkContinuation(f.agent, [changed]);
    expect(f.service.continuationInstruction(f.agent)).toBe('');
    await f.service.checkContinuation(f.agent, [message]);
    f.human('unrelated-new-input', 'A newer actual user instruction');
    expect(f.service.continuationInstruction(f.agent)).toBe('');
  } finally { await f.service.close(); }
});

test('authorizeCollaboration never leaks active runtime or timer on budget, member-limit, or authority failure, and cleans up on finish (#57)', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  const internal = f.service as unknown as { active: Map<string, { timer?: ReturnType<typeof setTimeout> }> };
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
  const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
  try {
    // 1. Authority check throws before inserting into active or arming timer (and without creating work).
    const origGet = f.registry.get.bind(f.registry);
    let getCalls = 0;
    f.registry.get = async (id: string) => {
      getCalls++;
      const bot = await origGet(id);
      return getCalls > 1 && id === 'beta' ? { ...bot, updatedAt: bot.updatedAt + 1 } : bot;
    };
    const beforeAuth = setTimeoutSpy.mock.calls.length;
    await expect(hooks.authorizeCollaboration(f.agent, 'beta', 'auth-fail', signal(), 'args'))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(internal.active.size).toBe(0);
    expect(f.table.size).toBe(0);
    expect(setTimeoutSpy.mock.calls.length).toBe(beforeAuth);
    f.registry.get = origGet;

    // 2. Successful authorization arms one timer, and finishCollaboration cleans up runtime + timer immediately.
    f.config.supergroup.maxMembers = 2;
    f.config.supergroup.maxRequests = 2;
    const beforeOk = setTimeoutSpy.mock.calls.length;
    const beforeClears = clearTimeoutSpy.mock.calls.length;
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'ok-call', signal(), 'args');
    expect(internal.active.size).toBe(1);
    expect(internal.active.get(scope.workId)?.timer).toBeDefined();
    expect(setTimeoutSpy.mock.calls.length).toBe(beforeOk + 1);
    await hooks.finishCollaboration(scope, completedCollaboration(scope));
    expect(internal.active.size).toBe(0);
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(beforeClears);
    expect(scope.signal.aborted).toBe(true);

    // 3. Member limit exceeded on next call after finish: zero leaked runtime, zero new timers.
    const beforeMember = setTimeoutSpy.mock.calls.length;
    await expect(hooks.authorizeCollaboration(f.agent, 'gamma', 'over-members', signal(), 'args'))
      .rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
    expect(internal.active.size).toBe(0);
    expect(setTimeoutSpy.mock.calls.length).toBe(beforeMember);

    // 4. Budget exhausted on subsequent call after finish: zero leaked runtime, zero new timers.
    const second = await hooks.authorizeCollaboration(f.agent, 'beta', 'second-call', signal(), 'args');
    await hooks.finishCollaboration(second, completedCollaboration(second));
    expect(internal.active.size).toBe(0);
    const beforeBudget = setTimeoutSpy.mock.calls.length;
    await expect(hooks.authorizeCollaboration(f.agent, 'beta', 'over-budget', signal(), 'args'))
      .rejects.toMatchObject({ code: 'dsh-bot/budget-exhausted' });
    expect(internal.active.size).toBe(0);
    expect(setTimeoutSpy.mock.calls.length).toBe(beforeBudget);
  } finally {
    setTimeoutSpy.mockRestore();
    clearTimeoutSpy.mockRestore();
    await f.service.close();
  }
});

test('collaboration deadline timer guards missing work without throwing uncaught exceptions (#57)', async () => {
  vi.useFakeTimers();
  const f = await fixture(), hooks = collaborationHooks(f.service);
  const warn = vi.fn();
  Object.assign(f.ctx, { logger: { warn } });
  const internal = f.service as unknown as { active: Map<string, unknown> };
  try {
    f.config.supergroup.timeoutMs = 1000;
    const scope = await hooks.authorizeCollaboration(f.agent, 'beta', 'deadline-missing', signal(), 'args');
    expect(internal.active.size).toBe(1);
    // Simulate missing work record when deadline fires.
    f.table.delete(scope.workId);
    await vi.advanceTimersByTimeAsync(1100);
    expect(internal.active.size).toBe(0);
    expect(scope.signal.aborted).toBe(true);
    expect(warn).toHaveBeenCalledWith('[dsh-bot] Supergroup collaboration deadline check failed', {
      workId: scope.workId, phase: 'collaboration-deadline', errorCode: 'dsh-bot/not-found', errorName: 'RemoteError',
    });
  } finally {
    vi.useRealTimers();
    await f.service.close();
  }
});

test('configChanged uses Promise.allSettled to isolate per-work cancellation errors and still invalidates registry (#57)', async () => {
  const f = await fixture(), hooks = collaborationHooks(f.service);
  const warn = vi.fn();
  Object.assign(f.ctx, { logger: { warn } });
  let invalidations = 0;
  f.registry.invalidate = () => { invalidations++; };
  const internal = f.service as unknown as {
    active: Map<string, unknown>;
    cancelCurrent: (id: string, reason: string, expectedRevision?: number) => Promise<void>;
  };
  try {
    const first = await hooks.authorizeCollaboration(f.agent, 'beta', 'work-one', signal(), 'a');
    f.human('human-two', 'Second independent task');
    const second = await hooks.authorizeCollaboration(f.agent, 'beta', 'work-two', signal(), 'b');
    expect(internal.active.size).toBe(2);

    const sentinel = 'CONFIG-CHANGED-POISONED-SENTINEL';
    const poisoned = Object.assign(new Error(`cancel failed: ${sentinel}`), {
      name: `Poisoned-${sentinel}`,
      code: `POISONED-${sentinel}`,
    });
    const origCancel = internal.cancelCurrent.bind(f.service);
    vi.spyOn(internal, 'cancelCurrent').mockImplementation(async (id, reason, expected) => {
      if (id === first.workId) throw poisoned;
      return origCancel(id, reason, expected);
    });

    const beforeInvalidations = invalidations;
    f.config.supergroup.enabled = false;
    await expect(f.service.configChanged()).resolves.toBeUndefined();
    expect(second.signal.aborted).toBe(true);
    expect(f.table.get(second.workId)?.state).toBe('cancelled');
    expect(invalidations).toBeGreaterThan(beforeInvalidations);
    expect(warn).toHaveBeenCalledWith('[dsh-bot] Supergroup work cancellation failed during config update', {
      workId: first.workId, phase: 'config-changed', errorName: 'unknown',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(sentinel);
  } finally { await f.service.close(); }
});

async function realCollaborationFixture(options: { peerMessaging?: boolean } = {}) {
  const f = await fixture({ peerMessaging: true });
  const internal = f.service as unknown as {
    active: Map<string, { timer?: ReturnType<typeof setTimeout>; detach(): void }>;
  };
  const detachSpies = new Map<string, ReturnType<typeof vi.fn>>();
  const bots = await f.registry.list();
  Object.assign(f.registry, {
    status: async () => bots.map(bot => ({ id: bot.id, presetId: `bot-${bot.id}`, preset: { state: 'ok' } })),
    memoryOutlets: {
      ...(f.registry as unknown as { memoryOutlets: Record<string, unknown> }).memoryOutlets,
      checker: { check: vi.fn() },
    },
  });
  const projectScoped = vi.fn(async (input: { kind: string; operationId: string; workId: string }) => ({
    messageId: `${input.operationId}:${input.kind}`,
    threadId: input.workId,
    fromSessionId: 'main-alpha',
    toSessionId: 'main-beta',
  }));
  const finishScoped = vi.fn(async () => {});
  const exclusiveTarget = vi.fn(async (_target: unknown, run: () => Promise<unknown>) => run());
  const existingMessaging = f.ctx.get('dshBotMessaging') as unknown as Record<string, unknown>;
  Object.assign(existingMessaging, {
    provenance: () => ({ userMessageId: options.peerMessaging ? 'peer-input' : 'human-one' }),
    projectScoped,
    finishScoped,
    exclusiveTarget,
  });
  const dispose = vi.fn(async () => {});
  const startActivation = vi.fn(async (spec: { childId: string; request: { parent: Agent; agentPreset: string; prompt: { text: string }[] } }) => {
    for (const [workId, runtime] of internal.active.entries()) {
      if (!detachSpies.has(workId)) {
        const origDetach = runtime.detach.bind(runtime);
        const spy = vi.fn(() => origDetach());
        runtime.detach = spy;
        detachSpies.set(workId, spy);
      }
    }
    const target = spec.request.agentPreset.slice(4);
    const bot = { botId: target, botCreatedAt: 1 };
    const listeners = new Map<string, (...args: unknown[]) => unknown>();
    const childContext = {
      effect: (setup: () => () => void) => setup(),
      on: (event: string, listener: (...args: unknown[]) => unknown) => {
        listeners.set(event, listener);
        return () => listeners.delete(event);
      },
      tools: { guard: () => () => {} },
      get: (name: string) => f.ctx.get(name as never),
    };
    const child = {
      id: spec.childId,
      ctx: childContext,
      session: {
        id: spec.childId,
        header: { parentSession: spec.request.parent.session.id, agentPreset: spec.request.agentPreset },
      },
    } as unknown as Agent;
    bindings.set(child, bot);
    protectScopedCollaboration(child, bot, 'startup');
    await (listeners.get('agent/request') as ((p: unknown, next: () => Promise<unknown>) => Promise<unknown>))?.({}, async () => ({}));
    const protocol = JSON.parse(required(spec.request.prompt[0]).text);
    return {
      childId: spec.childId,
      result: Promise.resolve({
        stopReason: 'completed' as const,
        output: [{ type: 'text' as const, text: protocol.kind === 'dsh-bot-message-draft' ? 'Clean question for beta' : 'Clean answer from beta' }],
      }),
      dispose,
    };
  });
  Object.assign(f.ctx.subagents, { startActivation });
  return {
    ...f,
    internal,
    detachSpies,
    projectScoped,
    finishScoped,
    startActivation,
    dispose,
    channel: need(f.ctx.get('dshBotCollaboration')),
  };
}

// Review on #92: an exchange of a running shared Supergroup work dropped the answers the Bot named in answerIds,
// although the exchange completed. The draft must get them with the shared task, and only those.
test('an exchange of a running shared work carries the card answers the Bot names into the draft (#92 review)', async () => {
  const f = await realCollaborationFixture();
  const outer = new AbortController();
  const ask = (callId: string, questions: unknown) => ({ type: 'tool/call', seq: 0, data: { turn: 1, step: 1, callId, name: 'ask_user_question', arguments: JSON.stringify({ questions }) } });
  const answer = (callId: string, value: unknown) => ({ type: 'tool/result', seq: 0, data: { turn: 1, step: 1,
    message: { role: 'tool', toolCallId: callId, isError: false, content: [{ type: 'text', text: JSON.stringify(value) }] } } });
  try {
    const delegateArgs = { targetBotId: 'beta', task: 'Prepare a release report' };
    const prepared = await f.channel.prepare(f.agent, 'beta', 'delegate-call', delegateArgs, outer.signal);
    f.events([
      { type: 'user/message', seq: 1, data: { id: 'human-one', source: { kind: 'user' }, content: [{ type: 'text', text: 'Exact human task' }] } },
      ask('report', [{ id: 'audience', question: '报告给谁看？' }]), answer('report', { answers: [{ id: 'audience', selected: ['工程师'] }] }),
      ask('private', [{ id: 'reminder', question: '提醒你复诊的时间？' }]), answer('private', { answers: [{ id: 'reminder', selected: ['PRIVATE_REMINDER_CANARY'] }] }),
    ]);
    const msgArgs = { action: 'send', to: 'beta', mode: 'ask', priority: 'normal', content: 'Follow up', answerIds: ['audience'] };
    const shared = need(await f.channel.preparePeer(f.agent, 'beta', 'shared-msg', msgArgs, outer.signal));
    expect(shared.scope.workId).toBe(prepared.scope.workId);
    await f.channel.execute(prepared, delegateArgs, outer.signal);
    expect((await f.channel.execute(shared, msgArgs, outer.signal)).status).toBe('completed');
    const drafts = f.startActivation.mock.calls.map(([spec]) => JSON.parse(need(spec.request.prompt[0]).text) as { kind: string; userTask?: string })
      .filter(packet => packet.kind === 'dsh-bot-message-draft');
    const userTask = need(drafts.at(-1)?.userTask);
    expect(JSON.parse(userTask)).toEqual({ request: 'Exact human task', userAnswers: [{ question: '报告给谁看？', answer: '工程师' }] });
    expect(userTask).not.toMatch(/PRIVATE_REMINDER|复诊/);
    // Without answerIds the shared draft keeps the task as it was.
    expect(drafts[0]?.userTask).toBe('Exact human task');
  } finally { await f.service.close(); }
});

test('real Supergroup + ScopedCollaboration preserves idempotent same-callId receipt read after peer completion while cleaning runtime resources (#57)', async () => {
  const f = await realCollaborationFixture({ peerMessaging: true });
  const hooks = collaborationHooks(f.service);
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
  const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
  const outer = new AbortController();
  const args = { action: 'send', to: 'beta', mode: 'ask', priority: 'normal', content: 'PRIVATE_DRAFT' };
  try {
    f.human('peer-input', '问 beta：「检查构建」。另有 PRIVATE_DM_ONLY 只给 alpha。');
    const beforeSet = setTimeoutSpy.mock.calls.length;
    const beforeClear = clearTimeoutSpy.mock.calls.length;
    const prepared = need(await f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, outer.signal));
    expect(f.internal.active.size).toBe(1);
    expect(setTimeoutSpy.mock.calls.length).toBe(beforeSet + 1);

    const firstResult = await f.channel.execute(prepared, args, outer.signal);
    expect(firstResult).toMatchObject({
      workId: prepared.scope.workId,
      operationId: prepared.scope.operationId,
      status: 'completed',
      actualRequest: 'Clean question for beta',
      result: 'Clean answer from beta',
    });
    expect(f.startActivation).toHaveBeenCalledTimes(2);
    expect(f.projectScoped).toHaveBeenCalledTimes(2);
    expect(f.dispose).toHaveBeenCalledTimes(2);

    // Runtime, timer, and outer listener are cleaned up immediately; execution signal is aborted.
    expect(f.internal.active.size).toBe(0);
    expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(beforeClear);
    expect(f.detachSpies.get(prepared.scope.workId)).toHaveBeenCalledOnce();
    expect(prepared.scope.signal.aborted).toBe(true);
    expect(outer.signal.aborted).toBe(false);
    // Execution-time checks and request reservations remain fenced off after completion.
    await expect(prepared.scope.check()).rejects.toBe('completed');
    await expect(hooks.reserveCollaborationRequest(prepared.scope)).rejects.toBe('completed');

    // Same Agent + same callId/args retry succeeds and returns cached receipt with zero re-dispatch.
    const timersBeforeRetry = setTimeoutSpy.mock.calls.length;
    const retried = need(await f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, outer.signal));
    expect(retried).toBe(prepared);
    const secondResult = await f.channel.execute(retried, args, outer.signal);
    expect(secondResult).toEqual(firstResult);
    expect(f.startActivation).toHaveBeenCalledTimes(2);
    expect(f.projectScoped).toHaveBeenCalledTimes(2);
    expect(f.internal.active.size).toBe(0);
    expect(setTimeoutSpy.mock.calls.length).toBe(timersBeforeRetry);

    // Changed arguments with same callId still conflict.
    await expect(f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', { ...args, content: 'CHANGED' }, outer.signal))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });

    // Aborted outer native signal rejects receipt replay.
    const aborted = new AbortController();
    aborted.abort('outer-aborted');
    await expect(f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, aborted.signal))
      .rejects.toBe('outer-aborted');

    // Invalidated authority (changed text, new human messageId, updated reader bot, or disabled messaging) rejects receipt replay.
    f.human('peer-input-2', '问 beta：「另一个问题」。');
    await expect(f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, outer.signal))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });

    f.human('peer-input-2', '问 beta：「检查构建」。另有 PRIVATE_DM_ONLY 只给 alpha。');
    await expect(f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, outer.signal))
      .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });

    f.human('peer-input', '问 beta：「检查构建」。另有 PRIVATE_DM_ONLY 只给 alpha。');
    const betaBot = await f.registry.get('beta');
    betaBot.updatedAt += 1;
    await expect(f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, outer.signal))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    betaBot.updatedAt -= 1;
    expect(await f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, outer.signal)).toBe(prepared);

    Object.assign(f.config, { messagingEnabled: false });
    await expect(f.channel.preparePeer(f.agent, 'beta', 'peer-call-1', args, outer.signal))
      .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
  } finally {
    setTimeoutSpy.mockRestore();
    clearTimeoutSpy.mockRestore();
    await f.service.close();
  }
});

test('real Supergroup + ScopedCollaboration preserves delegate and shared-work bot_message retries while enforcing post-completion revocations (#57)', async () => {
  // 1. Direct prepare (bot_delegate path) + shared-work preparePeer (bot_message path) + cancel revocation.
  {
    const f = await realCollaborationFixture();
    const outer = new AbortController();
    const delegateArgs = { targetBotId: 'beta', task: 'Analyze build' };
    try {
      const prepared = await f.channel.prepare(f.agent, 'beta', 'delegate-call-1', delegateArgs, outer.signal);
      // While the direct supergroup work is active, an unaddressed bot_message can share it via hasSharedWork.
      const msgArgs = { action: 'send', to: 'beta', mode: 'ask', priority: 'normal', content: 'Follow up' };
      const sharedPrepared = need(await f.channel.preparePeer(f.agent, 'beta', 'shared-msg-1', msgArgs, outer.signal));
      expect(sharedPrepared.scope.workId).toBe(prepared.scope.workId);

      const first = await f.channel.execute(prepared, delegateArgs, outer.signal);
      const second = await f.channel.execute(sharedPrepared, msgArgs, outer.signal);
      expect(first.status).toBe('completed');
      expect(second.status).toBe('completed');
      expect(f.startActivation).toHaveBeenCalledTimes(4);
      expect(f.internal.active.size).toBe(0);
      expect(f.detachSpies.get(prepared.scope.workId)).toHaveBeenCalledOnce();
      expect(prepared.scope.signal.aborted).toBe(true);

      // Both delegate prepare and shared-work preparePeer hit their cached receipts without re-dispatching.
      expect(await f.channel.prepare(f.agent, 'beta', 'delegate-call-1', delegateArgs, outer.signal)).toBe(prepared);
      expect(await f.channel.execute(prepared, delegateArgs, outer.signal)).toEqual(first);
      expect(await f.channel.preparePeer(f.agent, 'beta', 'shared-msg-1', msgArgs, outer.signal)).toBe(sharedPrepared);
      expect(await f.channel.execute(sharedPrepared, msgArgs, outer.signal)).toEqual(second);
      expect(f.startActivation).toHaveBeenCalledTimes(4);

      // Explicit work cancel revokes post-completion receipt reads.
      const work = need(f.table.get(prepared.scope.workId));
      await f.service.cancel(work.id, work.revision);
      await expect(f.channel.prepare(f.agent, 'beta', 'delegate-call-1', delegateArgs, outer.signal))
        .rejects.toBe('user-stopped');
    } finally { await f.service.close(); }
  }

  // 2. configChanged (even after toggling back enabled) revokes post-completion receipt reads.
  {
    const f = await realCollaborationFixture();
    const outer = new AbortController();
    const args = { targetBotId: 'beta', task: 'Config revocation test' };
    try {
      const prepared = await f.channel.prepare(f.agent, 'beta', 'config-call', args, outer.signal);
      await f.channel.execute(prepared, args, outer.signal);
      expect(await f.channel.prepare(f.agent, 'beta', 'config-call', args, outer.signal)).toBe(prepared);

      f.config.supergroup.enabled = false;
      await f.service.configChanged();
      f.config.supergroup.enabled = true;
      await expect(f.channel.prepare(f.agent, 'beta', 'config-call', args, outer.signal))
        .rejects.toBe('mode-or-scope-changed');
    } finally { await f.service.close(); }
  }

  // 3. Group handoff and deadline expiry revoke post-completion receipt reads.
  {
    const f = await realCollaborationFixture();
    const outer = new AbortController();
    const args = { targetBotId: 'beta', task: 'Handoff test' };
    try {
      const prepared = await f.channel.prepare(f.agent, 'beta', 'handoff-call', args, outer.signal);
      await f.channel.execute(prepared, args, outer.signal);
      expect(await f.channel.prepare(f.agent, 'beta', 'handoff-call', args, outer.signal)).toBe(prepared);

      await f.service.invoke(f.agent, { action: 'start', memberIds: ['alpha', 'beta'] }, signal());
      await expect(f.channel.prepare(f.agent, 'beta', 'handoff-call', args, outer.signal))
        .rejects.toBe('group-handoff');
    } finally { await f.service.close(); }
  }

  {
    const f = await realCollaborationFixture();
    const outer = new AbortController();
    const args = { targetBotId: 'beta', task: 'Deadline expiry test' };
    try {
      const prepared = await f.channel.prepare(f.agent, 'beta', 'expiry-call', args, outer.signal);
      await f.channel.execute(prepared, args, outer.signal);
      expect(await f.channel.prepare(f.agent, 'beta', 'expiry-call', args, outer.signal)).toBe(prepared);

      const work = need(f.table.get(prepared.scope.workId));
      f.table.set(work.id, { ...work, expiresAt: Date.now() - 1 });
      await expect(f.channel.prepare(f.agent, 'beta', 'expiry-call', args, outer.signal))
        .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    } finally { await f.service.close(); }
  }
});

// Live run 2026-12-09 (#92): the clean draft dropped the person's answers, and the shared window cancelled a later exchange.
test('the clean draft carries the answers the Bot names for the task, and no other card answer (#92)', async () => {
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  const ask = (callId: string, questions: unknown) => ({ type: 'tool/call', seq: 0, data: { turn: 1, step: 1, callId, name: 'ask_user_question', arguments: JSON.stringify({ questions }) } });
  const answer = (callId: string, value: unknown, isError = false) => ({ type: 'tool/result', seq: 0, data: { turn: 1, step: 1,
    message: { role: 'tool', toolCallId: callId, isError, content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] } } });
  try {
    f.events([
      ask('old', [{ id: 'old', question: 'An earlier question' }]), answer('old', { answers: [{ id: 'old', selected: ['OLD_ANSWER_CANARY'] }] }),
      { type: 'user/message', seq: 2, data: { id: 'peer-input', source: { kind: 'user' }, content: [{ type: 'text', text: '问 beta：「写个报告」' }] } },
      ask('scope', [{ id: 'audience', header: '读者', question: '报告给谁看？' }, { id: 'length', header: '篇幅' }]),
      answer('scope', { answers: [{ id: 'audience', selected: ['技术人员（推荐）'] }, { id: 'length', selected: [], custom: '约 3 千字' }] }),
      // A private matter for the main Bot alone, settled with a card in the same turn (review on #92).
      ask('private', [{ id: 'reminder', question: '提醒你复诊的时间？' }]),
      answer('private', { answers: [{ id: 'reminder', selected: ['PRIVATE_REMINDER_CANARY'] }] }),
      ask('failed', [{ id: 'x', question: 'Unanswered' }]), answer('failed', 'dismissed', true),
      { type: 'tool/call', seq: 0, data: { turn: 1, step: 1, callId: 'other', name: 'other_tool', arguments: '{}' } },
      answer('other', { answers: [{ id: 'x', selected: ['NOT_A_NATIVE_QUESTION'] }] }),
    ]);
    // Only the answers the Bot names for this task go with it; the private one and unknown ids stay out.
    const prepared = need(await channel.preparePeer(f.agent, 'beta', 'scoped', { action: 'send', mode: 'ask', content: 'PRIVATE_MAIN_DRAFT',
      answerIds: ['audience', 'length', 'x', 'old', 'missing'] }, signal()));
    expect(JSON.parse(prepared.scope.text)).toEqual({ request: '写个报告', userAnswers: [
      { question: '报告给谁看？', answer: '技术人员（推荐）' }, { question: '篇幅', answer: '约 3 千字' }] });
    expect(prepared.scope.text).not.toMatch(/OLD_ANSWER_CANARY|NOT_A_NATIVE_QUESTION|PRIVATE_MAIN_DRAFT|PRIVATE_REMINDER|复诊/);
    // Without named answers no card answer leaves the conversation.
    const unnamed = need(await channel.preparePeer(f.agent, 'beta', 'unnamed', { action: 'send', mode: 'ask', content: 'x' }, signal()));
    expect(unnamed.scope.text).toBe('写个报告');
    // Two cards that both used the id `time` (a team review and a private reminder): the id cannot say which card
    // it means, so neither answer goes; a unique id still does (review on #92).
    f.events([
      { type: 'user/message', seq: 2, data: { id: 'two-cards', source: { kind: 'user' }, content: [{ type: 'text', text: '问 beta：「排评审」' }] } },
      ask('review', [{ id: 'time', question: '团队评审定在什么时候？' }, { id: 'room', question: '评审用哪个会议室？' }]),
      answer('review', { answers: [{ id: 'time', selected: ['周三下午'] }, { id: 'room', selected: ['301'] }] }),
      ask('reminder', [{ id: 'time', question: '什么时候提醒你吃药？' }]),
      answer('reminder', { answers: [{ id: 'time', selected: ['PRIVATE_TIME_CANARY'] }] }),
    ]);
    const shared = need(await channel.preparePeer(f.agent, 'beta', 'two-cards', { action: 'send', mode: 'ask', content: 'x',
      answerIds: ['time', 'room'] }, signal()));
    expect(JSON.parse(shared.scope.text)).toEqual({ request: '排评审', userAnswers: [{ question: '评审用哪个会议室？', answer: '301' }] });
    expect(shared.scope.text).not.toMatch(/PRIVATE_TIME_CANARY|吃药|周三下午/);
    // One card answered, the other closed: the closed card still used `time`, so the private answer stays out.
    f.events([
      { type: 'user/message', seq: 2, data: { id: 'one-closed', source: { kind: 'user' }, content: [{ type: 'text', text: '问 beta：「排评审」' }] } },
      ask('reminder', [{ id: 'time', question: '什么时候提醒你吃药？' }]),
      answer('reminder', { answers: [{ id: 'time', selected: ['19:00'] }] }),
      ask('review', [{ id: 'time', question: '团队评审定在什么时候？' }]), answer('review', 'closed by the person', true),
    ]);
    const closed = need(await channel.preparePeer(f.agent, 'beta', 'one-closed', { action: 'send', mode: 'ask', content: 'x',
      answerIds: ['time'] }, signal()));
    expect(closed.scope.text).toBe('排评审');
    // Without answers the task stays the person's exact words.
    f.human('next-input', '问 beta：「检查构建」');
    expect(need(await channel.preparePeer(f.agent, 'beta', 'plain', { content: 'x' }, signal())).scope.text).toBe('检查构建');
  } finally { await f.service.close(); }
});

// Review on #92: with approvals off (Full access), Chief handing Sidekick a request of several clauses cannot get the
// forwarded text confirmed. It must say so and how to quote it, not fail as a bare approval rejection.
test('a multi-clause dispatch to the helper Bot with approvals off asks for quoted text, not an approval (#92)', async () => {
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  const bots = await f.registry.list() as unknown as Array<{ id: string; builtinRole?: string; model?: unknown }>;
  Object.assign(need(bots.find(bot => bot.id === 'alpha')), { builtinRole: 'chief' });
  Object.assign(need(bots.find(bot => bot.id === 'beta')), { builtinRole: 'sidekick', model: { provider: 'p', model: 'm' } });
  let policy = 'never';
  const request = vi.fn(async () => 'rejected');
  Object.assign(f.agent, { ctx: { get: (name: string) => name === 'approval' ? { overrideOf: () => undefined, config: { get policy() { return policy; } }, request } : undefined } });
  try {
    f.human('peer-input', '让beta检查构建，随后按模块汇总');
    await expect(channel.preparePeer(f.agent, 'beta', 'clauses', { content: 'x' }, signal())).rejects.toMatchObject({ code: 'dsh-bot/dispatch-scope' });
    expect(request).not.toHaveBeenCalled();
    // The quoted form names the exact text, so nothing needs confirming.
    f.human('quoted-input', '让beta：「检查构建，随后按模块汇总」');
    expect(need(await channel.preparePeer(f.agent, 'beta', 'quoted', { content: 'x' }, signal())).scope.text).toBe('检查构建，随后按模块汇总');
    // With approvals on, the person still confirms the range; declining stays an approval rejection.
    policy = 'on-request';
    f.human('asked-input', '让beta检查构建，随后按模块汇总');
    await expect(channel.preparePeer(f.agent, 'beta', 'asked', { content: 'x' }, signal())).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    expect(request).toHaveBeenCalledOnce();
  } finally { await f.service.close(); }
});

test('each exchange for the same human message gets a full window, and an ended work says so', async () => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  const hooks = collaborationHooks(f.service);
  try {
    f.human('peer-input', '问 beta：「检查构建」');
    const first = need(await channel.preparePeer(f.agent, 'beta', 'first', { content: 'one' }, signal()));
    await vi.advanceTimersByTimeAsync(240_000);
    // Asking the person in between must not use up the second exchange's time.
    const second = need(await channel.preparePeer(f.agent, 'beta', 'second', { content: 'two' }, signal()));
    expect(second.scope.workId).toBe(first.scope.workId);
    expect(second.scope.expiresAt).toBe(1_000_000 + 240_000 + 300_000);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(need(f.table.get(first.scope.workId)).state).toBe('running');
    await hooks.finishCollaboration(first.scope, completedCollaboration(first.scope));
    await hooks.finishCollaboration(second.scope, completedCollaboration(second.scope));
    expect(need(f.table.get(first.scope.workId)).state).toBe('completed');
    // A settled work whose window passed still admits a new exchange for the same message.
    await vi.advanceTimersByTimeAsync(600_000);
    const third = need(await channel.preparePeer(f.agent, 'beta', 'third', { content: 'three' }, signal()));
    expect(third.scope.expiresAt).toBe(Date.now() + 300_000);
    expect(need(f.table.get(first.scope.workId))).toMatchObject({ state: 'running' });
    // An exchange that outlives its own window is cancelled, and the work then reports that it ended.
    await vi.advanceTimersByTimeAsync(300_001);
    expect(need(f.table.get(first.scope.workId))).toMatchObject({ state: 'cancelled', reason: 'deadline' });
    await expect(channel.preparePeer(f.agent, 'beta', 'fourth', { content: 'four' }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/exchange-closed' });
  } finally { await f.service.close(); vi.useRealTimers(); }
});

test('a deadline queued while the renewal is being saved cannot cancel the new exchange', async () => {
  vi.useFakeTimers({ now: 1_000_000, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  try {
    f.human('peer-input', '问 beta：「检查构建」');
    const first = need(await channel.preparePeer(f.agent, 'beta', 'first', { content: 'one' }, signal()));
    vi.advanceTimersByTime(299_999);
    const internal = f.service as unknown as { put(work: SupergroupWork): Promise<SupergroupWork> };
    const put = internal.put.bind(f.service);
    vi.spyOn(internal, 'put').mockImplementationOnce(work => {
      vi.advanceTimersByTime(2);
      return put(work);
    });
    const next = need(await channel.preparePeer(f.agent, 'beta', 'next', { content: 'two' }, signal()));
    expect(next.scope.signal.aborted).toBe(false);
    expect(f.table.get(first.scope.workId)?.state).toBe('running');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(f.table.get(first.scope.workId)).toMatchObject({ state: 'cancelled', reason: 'deadline' });
  } finally { await f.service.close(); vi.useRealTimers(); }
});

test('a follow-up that references a stopped exchange says the exchange ended', async () => {
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  try {
    Object.assign(need(f.ctx.get('dshBotMessaging')), { peerResult: async () => ({ status: 'closed', requestId: 'scoped:old' }) });
    f.human('peer-input', '问 beta：「按确认的口径开工」');
    await expect(channel.preparePeer(f.agent, 'beta', 'follow-up', { content: 'x', inReplyToContext: 'scoped:old' }, signal()))
      .rejects.toMatchObject({ code: 'dsh-bot/exchange-closed' });
    expect(f.table.size).toBe(0);
  } finally { await f.service.close(); }
});

test('a reference back to the teammate\'s last answer brings that answer into the draft (#92)', async () => {
  const f = await fixture({ peerMessaging: true }), channel = need(f.ctx.get('dshBotCollaboration'));
  const messaging = need(f.ctx.get('dshBotMessaging'));
  const turn = (earlier: string, current: string) => {
    f.events([
      { type: 'user/message', seq: 1, data: { id: earlier, source: { kind: 'user' }, content: [{ type: 'text', text: '让 beta 写个大纲' }] } },
      { type: 'user/message', seq: 2, data: { id: current, source: { kind: 'user' }, content: [{ type: 'text', text: '让 beta 把上述内容写到 md 文件里' }] } },
    ]);
    Object.assign(f.agent.session, { surface: { nodes: [1, 2] } });
    const ask = { envelope: { id: `scoped:${earlier}`, fromSessionId: f.agent.id, mode: 'ask', to: { botId: 'beta', botCreatedAt: 1 },
      origin: { sessionId: f.agent.id, userMessageId: earlier } } };
    Object.assign(messaging, { store: { rows: () => [ask] } });
  };
  try {
    // Live run 2026-12-09: "上述内容" reached the clean recipient without the outline it meant.
    turn('earlier', 'peer-input');
    const peerResult = vi.fn(async () => ({ status: 'completed', requestId: 'scoped:earlier', question: 'Write an outline',
      content: 'OUTLINE_BODY', scoped: true }));
    Object.assign(messaging, { peerResult });
    const prepared = need(await channel.preparePeer(f.agent, 'beta', 'md', { content: 'x' }, signal()));
    expect(JSON.parse(prepared.scope.text)).toEqual({ followUp: '把上述内容写到 md 文件里',
      previousQuestion: 'Write an outline', previousAnswer: 'OUTLINE_BODY' });
    expect(peerResult).toHaveBeenCalledWith(f.agent, 'beta', 'scoped:earlier', true, false);
    // An earlier answer that cannot be used adds nothing, and does not block the request.
    turn('earlier-2', 'next-input');
    Object.assign(messaging, { peerResult: async () => ({ status: 'pending', requestId: 'scoped:earlier-2' }) });
    expect(need(await channel.preparePeer(f.agent, 'beta', 'md-2', { content: 'x' }, signal())).scope.text)
      .toBe('把上述内容写到 md 文件里');
  } finally { await f.service.close(); }
});

test.each([false, true])('a peer receives the exact response constraint even when a clean draft drops it (cleanup %s)', async blocked => {
  const f = await realCollaborationFixture({ peerMessaging: true });
  const args = { action: 'send', to: 'beta', mode: 'ask', priority: 'normal', content: 'PRIVATE_DRAFT' };
  try {
    if (blocked) {
      Object.assign(need(f.registry.memoryKernel), { blocked: true, epoch: 1 });
      Object.assign(need(f.registry.memoryOutlets), { kernel: f.registry.memoryKernel });
      Object.assign(f.registry, { memoryAdmission: { canServeExchange: () => true } });
    }
    const directive = '请只回复 确认，不用其他工具。';
    f.human('peer-input', `请问 beta：${directive}`);
    const prepared = need(await f.channel.preparePeer(f.agent, 'beta', 'format', args, signal()));
    const result = await f.channel.execute(prepared, args, signal());
    const packets = f.startActivation.mock.calls.map(([spec]) => JSON.parse(need(spec.request.prompt[0]).text));
    expect(packets).toMatchObject([
      { kind: 'dsh-bot-message-draft', userTask: directive },
      { kind: 'dsh-bot-message-request', question: directive },
    ]);
    expect(JSON.stringify(packets)).not.toContain('PRIVATE_DRAFT');
    expect(f.projectScoped).toHaveBeenNthCalledWith(1, expect.objectContaining({ kind: 'request', content: directive }));
    expect(result).toMatchObject({ actualRequest: directive, result: 'Clean answer from beta', status: 'completed' });
  } finally { await f.service.close(); }
});
