import type { Agent } from '@deepseek-ai/dsh-agent';
import { expect, it, vi } from 'vitest';
import { need, Serial } from '../src/host/common/operations.js';
import { GroupExportReview } from '../src/host/groups/export-review.js';
import type { GroupMessages } from '../src/host/groups/messages.js';
import type { GroupRoots } from '../src/host/groups/roots.js';
import type { GroupState } from '../src/host/groups/state.js';
import { GroupTurnRunner } from '../src/host/groups/turn-runner.js';
import type { WorkerBinding } from '../src/host/groups/worker-tool.js';
import type { GroupDelivery, GroupTurn } from '../src/shared/groups.js';

// Exercise the real dispatch queue and settlement logic without starting agents.
function fixture() {
  const key = { groupId: 'team', groupCreatedAt: 1 };
  const turn = { id: 'task', group: key, inputMessageId: 'request', state: 'running',
    leaderMemberId: 'lead', supervised: false, protocol: 2, continuationAllowance: 8, membershipRevision: 1 } as GroupTurn;
  const turns = new Map([[turn.id, turn]]);
  const lead = { id: 'first', turnId: turn.id, memberId: 'lead', bot: { botId: 'lead', botCreatedAt: 1 },
    ordinal: 0, state: 'running' } as GroupDelivery;
  const rows = new Map([[lead.id, lead]]);
  const members = ['lead', 'dev', 'qa'].map(id => ({ id, enabled: true, bot: { botId: id, botCreatedAt: 1 } }));
  const posts: { id: string; text: string; replyTo?: string }[] = [];
  const append = (_type: string, msg: { id: string; source: { replyTo?: string }; content: [{ text: string }] }) =>
    posts.push({ id: msg.id, text: msg.content[0].text, replyTo: msg.source.replyTo });
  const agent = { session: { id: 'child' } } as Agent;
  const binding: WorkerBinding = { turnId: turn.id, deliveryId: lead.id, childId: agent.session.id, isActive: () => true,
    presetId: 'lead', rootId: 'root', audience: members.map(member => member.bot) };
  const state = {
    registry: { config: { groupTaskTimeoutMs: 0 }, status: async () => members }, queue: new Serial(),
    table: (name: string) => name === 'turns' ? turns : rows,
    record: () => ({ id: key.groupId, membershipRevision: 1 }), members: () => members,
    workers: new Map([[agent.session.id, binding]]), roots: new Map([[key.groupId, { agent: { session: { append } } }]]),
    cancelledTurns: new Set(), reasons: new Map(), wakeTurns: new Map(), closedExportReviews: () => new Map(),
    bot: async ({ botId }: { botId: string }) => ({ id: botId, name: botId }),
    deliveries: () => [...rows.values()],
    putDelivery: async (d: GroupDelivery) => { rows.set(d.id, d); return d; },
    putTurn: async (t: GroupTurn) => { turns.set(t.id, t); return t; },
  } as unknown as GroupState;
  const roots = { flush: async () => {} } as unknown as GroupRoots;
  const runner = new GroupTurnRunner(state, roots, { messages: () => posts } as unknown as GroupMessages);
  const assign = (id: string, targets: string[], text: string, replyTo?: string) =>
    runner.groupMessage(agent, binding, { action: 'send', targets, text, requestReply: true, replyTo }, id, new AbortController().signal);
  return { state, key, turn, turns, lead, roots, runner, rows, posts, assign };
}

it('keeps repeated ordinary leader calls out of the public transcript and worker queue', async () => {
  const { assign, rows, posts } = fixture();
  const first = await assign('one', ['dev'], 'Compute total');
  expect(await assign('one', ['dev'], 'Compute total')).toEqual(first);
  expect(await assign('two', ['dev'], 'Compute total')).toMatchObject({ status: 'duplicate' });
  await expect(assign('mixed', ['dev', 'qa'], 'Compute total')).rejects.toThrow('conflict');
  expect(posts).toHaveLength(1);
  const started = need([...rows.values()].find(row => row.automatic));
  for (const state of ['running', 'completed'] as const) {
    rows.set(started.id, { ...started, state });
    expect(await assign(state, ['dev'], 'Compute total')).toMatchObject({ status: 'duplicate' });
  }
  await assign('other-worker', ['qa'], 'Compute total');
  await assign('other-task', ['dev'], 'Check bounds');
  await assign('other-source', ['dev'], 'Compute total', need(posts.at(-1)).id);
  expect(posts).toHaveLength(4);
  expect([...rows.values()].filter(row => row.automatic).map(row => row.memberId)).toEqual(['dev', 'qa', 'dev', 'dev']);
});

it.each([true, false])('settles a published ordinary assignment after one summary (blocked=%s)', async blocked => {
  const { runner, lead, rows, turns, turn } = fixture();
  lead.state = 'completed';
  rows.set('work', { ...lead, id: 'work', memberId: 'dev', ordinal: 1, automatic: true,
    outputMessageId: 'answer', reasonCode: blocked ? 'member-reported-blocker' : undefined });
  rows.set('summary', { ...lead, id: 'summary', ordinal: 2, automatic: true, outputMessageId: 'final' });
  await runner.execute(turn.id);
  expect(turns.get(turn.id)?.state).toBe(blocked ? 'partial' : 'idle');
  expect(rows.size).toBe(3);
});

it.each([true, false])('preserves ordinary export semantics when the only report is rejected (has leader=%s)', async managed => {
  const { state, key, lead, rows, turn, turns, runner, roots } = fixture();
  lead.state = 'completed';
  turn.state = 'partial';
  if (!managed) turn.leaderMemberId = undefined;
  rows.set('work', { ...lead, id: 'work', memberId: 'qa', ordinal: 1, revision: 1, automatic: true, state: 'failed',
    stopReason: 'completed', reasonCode: 'export-approval-required', exportFlowId: 'held' });
  const rejectReview = vi.fn(), resume = vi.fn();
  Object.assign(state.registry, { memoryKernel: {}, memoryOutlets: { rejectReview } });
  const review = new GroupExportReview(state, roots, resume, t => runner.queueLeaderSummary(t, state.deliveries(t.id)));
  await review.discard(key, 'work', 1);
  expect(rejectReview).toHaveBeenCalledExactlyOnceWith('held');
  expect(rows.get('work')?.reasonCode).toBe('export-rejected');
  expect(turns.get(turn.id)?.state).toBe(managed ? 'partial' : 'idle');
  expect(resume).not.toHaveBeenCalled();
  expect(rows.size).toBe(2);
});
