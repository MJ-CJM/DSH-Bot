import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { expect, it } from 'vitest';
import { bindings } from '../../src/host/data-flow/agent-binding.js';
import { MemoryLineage } from '../../src/host/data-flow/lineage.js';
import { need } from '../../src/host/common/operations.js';
import { guestDeliveryKey } from '../../src/host/groups/guest-question.js';
import { Groups } from '../../src/host/groups/service.js';
import { independentMemoryOwner } from '../../src/host/memory/cleanup-scope.js';
import { alpha, flowFixture } from './managed-flow-fixture.js';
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
  return { groups, group, turn, first, row, deliveries: tables.deliveries };
}

function privateMain(groups: Groups, f: Awaited<ReturnType<typeof v2Fixture>>) {
  const id = SessionId('alpha-root');
  const session = Session.create(id, [], { id, version: 4, createdAt: 3, isSeeded: false, agentPreset: 'bot-alpha' }, SessionLogOffset(0));
  const agent = { id, session, ctx: {} } as unknown as Agent;
  bindings.set(agent, alpha);
  const ctx = { get: (name: string) => name === 'dshBotGroups' ? groups : name === 'agentPresets' ? { composedPreset: () => 'bot-alpha' }
    : { botSnapshot: () => alpha, mainSessions: { isBoundLiveMain: () => true } } } as unknown as Context;
  return { id, owner: () => independentMemoryOwner(ctx, agent, f.kernel, 'bot-', []) };
}

it('separates the relay member’s own worker input from the private main during another Bot’s memory stop', async () => {
  const f = await v2Fixture();
  try {
    await f.beta.save({ content: 'unrelated' });
    await f.store.removeByBot('beta');
    expect(f.kernel.blocked).toBe(true);
    const { groups, row } = handoff();
    const { id, owner } = privateMain(groups, f);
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

it.each(['shared', 'private'] as const)('keeps a proven %s guest handoff out of the member’s private main', async kind => {
  const x = await flowFixture();
  try {
    const { groups, first, row, deliveries } = handoff();
    const { id, owner } = privateMain(groups, x.f);
    const guest = first.bot;
    x.current.set(guest.botId, guest.botCreatedAt);
    await x.f.bots.create({ id: guest.botId, name: 'Guest' }, guest.botCreatedAt);
    const memory = kind === 'shared' ? x.sharedId : (await x.f.store.add({ botId: guest.botId, content: 'Guest only' })).id;
    const version = need(x.f.kernel.snapshot.versions.get(memory)).versionId;
    await x.f.beta.save({ content: 'unrelated' });
    await x.f.store.removeByBot('beta');
    expect(x.f.kernel.blocked).toBe(true);
    const label = { readers: [alpha], originTrust: 'candidate' as const, sourceVersions: [], grants: [], restrictions: ['no-egress' as const] };
    await x.flow.inherit(id, label);
    await x.flow.inherit(first.childSessionId, { ...label, readers: [alpha, guest] });
    const lineage = new MemoryLineage(x.f.kernel);
    await lineage.record(first.childSessionId, [version]);
    const envelope = x.flow.draft('group-result', guest, first.childSessionId, `${first.id}:result`,
      { kind: 'bot', bot: alpha }, 'guest answer');
    const answer = first.relayAnswerFlowId, flows = x.f.kernel.domain.table('flows');
    const grantUse = kind === 'private' ? randomUUID() : undefined;
    if (grantUse) {
      const original = { ...first };
      deliveries.delete(row.id);
      Object.assign(first, { state: 'failed', reasonCode: 'export-approval-required', exportFlowId: answer,
        relayAnswerFlowId: undefined, answeredAt: undefined });
      await flows.put(answer, { id: answer, state: 'awaiting-approval', envelope });
      expect(owner()).toEqual(alpha);
      Object.assign(first, { exportFlowId: randomUUID() });
      expect(owner()).toBeUndefined();
      Object.assign(first, original, { reasonCode: undefined, exportFlowId: undefined });
      deliveries.set(row.id, row);
      await x.f.kernel.commit({ opId: answer, kind: 'cleanup', subjectIds: [],
        expectedRevision: x.f.kernel.seq, forgetEpoch: x.f.kernel.epoch, grantUse });
    }
    await flows.put(answer, { id: answer, state: 'delivered', envelope, grantUse });
    await x.flow.inherit(row.childSessionId, label);
    await x.flow.inherit(row.childSessionId, envelope.label);
    expect(lineage.seen(row.childSessionId)).toEqual([version]);
    expect(lineage.seen(id)).toEqual([]);
    expect(owner()).toEqual(alpha);
    const delivered = x.flow.get(answer);
    await flows.put(answer, { ...delivered, envelope: { ...envelope,
      binding: { ...envelope.binding, epoch: x.f.kernel.epoch - 1 } } });
    expect(owner()).toEqual(alpha);
    await flows.put(answer, { ...delivered, envelope: { ...envelope,
      binding: { ...envelope.binding, epoch: x.f.kernel.epoch + 1 } } });
    expect(owner()).toBeUndefined();
    if (grantUse) {
      await flows.put(answer, { ...delivered, grantUse: undefined });
      expect(owner()).toBeUndefined();
      await flows.put(answer, { ...delivered, grantUse: randomUUID() });
      expect(owner()).toBeUndefined();
    }
    await flows.put(answer, { ...delivered, state: 'unknown' });
    expect(owner()).toBeUndefined();
    await flows.put(answer, { ...delivered, envelope: { ...envelope,
      binding: { ...envelope.binding, sourceRefs: [{ sessionId: id }] } } });
    expect(owner()).toBeUndefined();
    await flows.put(answer, { ...delivered, envelope: { ...envelope,
      binding: { ...envelope.binding, invocation: `${first.childSessionId}/other:0:result` } } });
    expect(owner()).toBeUndefined();
    await flows.put(answer, { ...delivered, envelope: { ...envelope, outlet: 'message' } });
    expect(owner()).toBeUndefined();
    await flows.put(answer, delivered);
    first.relayAnswerFlowId = randomUUID();
    expect(owner()).toBeUndefined();
    first.relayAnswerFlowId = answer;
    const child = row.childSessionId;
    Object.assign(row, { childSessionId: id });
    expect(owner()).toBeUndefined();
    row.childSessionId = child;
    expect(owner()).toEqual(alpha);
    await x.reopen();
    expect(owner()).toEqual(alpha);
    await new MemoryLineage(x.f.kernel).record(id, [version]);
    expect(owner()).toBeUndefined();
  } finally { await x.close(); }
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
