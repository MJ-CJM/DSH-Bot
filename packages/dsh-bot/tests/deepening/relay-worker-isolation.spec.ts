import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { expect, it } from 'vitest';
import { bindings } from '../../src/host/data-flow/agent-binding.js';
import { guestDeliveryKey } from '../../src/host/groups/guest-question.js';
import { Groups } from '../../src/host/groups/service.js';
import { independentMemoryOwner } from '../../src/host/memory/cleanup-scope.js';
import { alpha } from './managed-flow-fixture.js';
import { v2Fixture } from './v2-fixtures.js';

function handoff() {
  const guest = { botId: 'visitor', botCreatedAt: 3 };
  const via = { memberId: 'member', bot: alpha, botRevision: 4, presetId: 'bot-alpha' };
  const group = { id: 'group', createdAt: 5, rootSessionId: 'group-root' };
  const first = { id: 'turn:0', turnId: 'turn', ordinal: 0, bot: guest, memberId: guestDeliveryKey(guest), state: 'completed',
    childSessionId: randomUUID(), acceptedAt: 1, answeredAt: 2, relayAnswerFlowId: randomUUID(),
    inputFlowSessionId: 'guest-question-source', inputFlowId: randomUUID() };
  const turn = { id: 'turn', group: { groupId: group.id, groupCreatedAt: group.createdAt }, guestQuestion: { bot: guest, via },
    orderedMemberIds: [first.memberId, via.memberId] };
  const row = { ...via, id: 'turn:1', turnId: turn.id, ordinal: 1, inputFlowId: randomUUID(),
    inputFlowSessionId: 'group-context-source', childSessionId: randomUUID(), acceptedAt: 3 };
  const tables = { groups: new Map([[group.id, group]]), turns: new Map([[turn.id, turn]]),
    deliveries: new Map<string, typeof first | typeof row>([[first.id, first], [row.id, row]]) };
  const groups = Object.assign(Object.create(Groups.prototype), { state: { table: (name: keyof typeof tables) => tables[name] } }) as Groups;
  return { groups, group, turn, first, row };
}

it('separates the relay member’s own worker input from the private main during another Bot’s memory stop', async () => {
  const f = await v2Fixture();
  try {
    await f.beta.save({ content: 'unrelated' });
    await f.store.removeByBot('beta');
    expect(f.kernel.blocked).toBe(true);
    const { groups, row } = handoff();
    const id = SessionId('alpha-root');
    const session = Session.create(id, [], { id, version: 4, createdAt: 3, isSeeded: false, agentPreset: 'bot-alpha' }, SessionLogOffset(0));
    const agent = { id, session, ctx: {} } as unknown as Agent;
    bindings.set(agent, alpha);
    const ctx = { get: (name: string) => name === 'dshBotGroups' ? groups : name === 'agentPresets' ? { composedPreset: () => 'bot-alpha' }
      : { botSnapshot: () => alpha, mainSessions: { isBoundLiveMain: () => true } } } as unknown as Context;
    const owner = () => independentMemoryOwner(ctx, agent, f.kernel, 'bot-', []);
    const label = { readers: [alpha], originTrust: 'candidate' as const, sourceVersions: [], grants: [], restrictions: [] };
    await f.kernel.domain.table('flow_sessions').put(id, { sessionId: id, label });
    const envelope = { outlet: 'group-input' as const, content: 'relay prompt',
      label: { ...label, groupCopies: [randomUUID()], restrictions: ['no-egress' as const] },
      binding: { userScope: f.kernel.scope.scope.id, bot: alpha, target: { kind: 'bot' as const, bot: alpha },
        invocation: row.inputFlowSessionId + '/' + row.id, payloadVersion: randomUUID(), epoch: f.kernel.epoch,
        policyRevision: f.kernel.policyRevision, sourceVersions: [], sourceRefs: [] } };
    const put = (value: typeof envelope) => f.kernel.domain.table('flows').put(row.inputFlowId,
      { id: row.inputFlowId, state: 'delivered', envelope: value });
    await put(envelope);
    expect(owner()).toEqual(alpha);
    await put({ ...envelope, binding: { ...envelope.binding, invocation: row.inputFlowSessionId + '/turn:0' } });
    expect(owner()).toBeUndefined();
    await put(envelope);
    Object.assign(row, { childSessionId: id });
    expect(owner()).toBeUndefined();
  } finally { await f.close(); }
});

it('requires the exact guest answer, relay member generation and distinct worker destinations', () => {
  const { groups, group, turn, first, row } = handoff();
  const isolated = (...ids: string[]) => groups.isWorkerInput(row.inputFlowId, row.inputFlowSessionId, row.id, alpha, new Set(ids));
  expect(isolated('main')).toBe(true);
  for (const id of [group.rootSessionId, row.childSessionId, row.inputFlowSessionId, first.childSessionId]) expect(isolated(id)).toBe(false);
  expect(groups.isWorkerInput(first.inputFlowId, first.inputFlowSessionId, first.id, first.bot, new Set())).toBe(false);
  expect(groups.isWorkerInput(randomUUID(), row.inputFlowSessionId, row.id, alpha, new Set())).toBe(false);
  expect(groups.isWorkerInput(row.inputFlowId, 'other-source', row.id, alpha, new Set())).toBe(false);
  for (const change of [{ ordinal: 0 }, { memberId: 'other' }, { botRevision: row.botRevision + 1 },
    { childSessionId: first.childSessionId }, { childSessionId: group.rootSessionId }]) {
    const previous = { ...row };
    Object.assign(row, change);
    expect(isolated('main')).toBe(false);
    Object.assign(row, previous);
  }
  first.state = 'unknown';
  expect(isolated('main')).toBe(false);
  first.state = 'completed';
  turn.guestQuestion.via.bot = { ...alpha, botCreatedAt: 42 };
  expect(isolated('main')).toBe(false);
});
