import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { need } from '../../src/host/common/operations.js';
import { guestDeliveryKey } from '../../src/host/groups/guest-question.js';
import { Groups } from '../../src/host/groups/service.js';
import type { FlowRecord } from '../../src/shared/managed-flow.js';

function fixture() {
  const owner = { botId: 'guest', botCreatedAt: 1 }, bot = { botId: 'member', botCreatedAt: 2 };
  const via = { memberId: 'via', bot, botRevision: 3, presetId: 'bot-member' };
  const group = { id: 'group', createdAt: 4, rootSessionId: 'root' };
  const first = { id: 't:0', turnId: 't', ordinal: 0, bot: owner, memberId: guestDeliveryKey(owner),
    state: 'completed', stopReason: 'completed', acceptedAt: 7, answeredAt: 8, relayAnswerFlowId: randomUUID(),
    inputFlowSessionId: 'guest-question', inputFlowId: randomUUID(), childSessionId: 'guest-worker', childMessageId: 'ask' };
  const member = { ...via, id: 't:1', turnId: 't', ordinal: 1, state: 'completed', stopReason: 'completed',
    inputFlowSessionId: 'group-context', inputFlowId: randomUUID(), acceptedAt: 9, childMessageId: 'relay',
    childSessionId: 'relay-worker', outputMessageId: 'reply', outputSeq: 12 };
  const turn = { id: 't', state: 'idle', group: { groupId: group.id, groupCreatedAt: group.createdAt },
    inputSeq: 5, inputMessageId: 'original', inputFlowId: randomUUID(), inputFlowSessionId: 'human',
    guestQuestion: { bot: owner, via }, orderedMemberIds: [first.memberId, member.memberId] };
  const tables = { groups: new Map([[group.id, group]]), turns: new Map([[turn.id, turn]]),
    deliveries: new Map<string, typeof first | typeof member>([[first.id, first], [member.id, member]]) };
  const target = { kind: 'group' as const, ...turn.group, members: [bot] };
  const common = { userScope: randomUUID(), epoch: 1, policyRevision: 1, sourceVersions: [], sourceRefs: [] };
  const label = { readers: [owner], originTrust: 'candidate' as const, sourceVersions: [], restrictions: [], grants: [] };
  const content = { get content(): string { throw new Error('unexpected payload read'); } };
  const input: FlowRecord = { id: turn.inputFlowId, state: 'delivered', envelope: {
    outlet: 'group-input', label, get content() { return content.content; },
    binding: { ...common, bot, target, invocation: 'human/t', payloadVersion: randomUUID() } } };
  const handoff: FlowRecord = { id: first.relayAnswerFlowId, state: 'delivered', grantUse: randomUUID(), envelope: {
    outlet: 'group-result', label, get content() { return content.content; },
    binding: { ...common, bot: owner, target: { kind: 'bot', bot }, invocation: 'guest-worker/t:0:result', payloadVersion: randomUUID() } } };
  const post: FlowRecord = { id: randomUUID(), state: 'delivered', grantUse: randomUUID(), envelope: {
    outlet: 'group-result', label: { ...label, groupCopies: [input.id] }, get content() { return content.content; },
    binding: { ...common, bot, target: structuredClone(target), invocation: 'relay-worker/t:1:result', payloadVersion: randomUUID() } } };
  const flows = new Map([[input.id, input]]);
  const state = { table: (name: keyof typeof tables) => tables[name], deliveries: () => [...tables.deliveries.values()],
    registry: { memoryKernel: { domain: { table: () => flows } } } };
  const groups = Object.assign(Object.create(Groups.prototype), { state }) as Groups;
  const valid = (session = 'private-main') => groups.isWorkerGroupPost(post, handoff, owner, new Set([session]));
  return { groups, group, turn, first, member, post, handoff, input, target, valid };
}

it('proves a delivered guest handoff and reply using only historical routing receipts', () => {
  const f = fixture();
  expect(f.groups.workerGroupHandoff(f.post)).toBe(f.handoff.id);
  expect(f.valid()).toBe(true);
  for (const id of ['guest-worker', 'relay-worker', 'root', 'guest-question', 'group-context', 'human'])
    expect(f.valid(id)).toBe(false);
  for (const invocation of ['relay-worker/t:0:result', 'relay-worker/t:1:result/', 'relay-worker/other:1:result']) {
    need(f.post.envelope).binding.invocation = invocation;
    expect(f.groups.workerGroupHandoff(f.post)).toBeUndefined();
  }
});

it('rejects a changed route, uncertain delivery, or unbound group output', () => {
  const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
    f => { f.handoff.state = 'awaiting-approval'; }, f => { f.post.state = 'unknown'; },
    f => { f.input.state = 'cancelled'; }, f => { f.group.createdAt++; }, f => { f.target.members = []; },
    f => { f.turn.state = 'running'; }, f => { f.first.relayAnswerFlowId = randomUUID(); },
    f => { f.handoff.grantUse = undefined; }, f => { f.member.botRevision++; },
    f => { f.member.state = 'failed'; }, f => { f.member.childSessionId = f.first.childSessionId; },
    f => { f.member.outputMessageId = f.turn.inputMessageId; }, f => { f.member.outputSeq = f.turn.inputSeq; },
    f => { need(f.post.envelope).label.groupCopies = []; }, f => { need(f.post.envelope).binding.userScope = randomUUID(); },
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    expect(f.valid(), String(change)).toBe(false);
  }
});
