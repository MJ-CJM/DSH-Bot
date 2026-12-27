import { expect, it, vi } from 'vitest';
import { GroupMembers } from '../src/host/groups/members.js';
import { groupsDomain } from '../src/host/groups/model.js';
import { GroupRoots } from '../src/host/groups/roots.js';
import { GroupState } from '../src/host/groups/state.js';
import { Config } from '../src/host/registry-config.js';
import { GROUP_ROOT_PRESET, groupKey, groupRecordSchema, groupSendSchema, type GroupReplyMode } from '../src/shared/groups.js';
import { groupsSpec } from '../src/shared/groups-contract.js';
import { alpha, beta, withIntegrations } from './integration-support.js';

const group = groupRecordSchema.parse({
  id: 'group', operationId: 'op', createDigest: 'digest', createdAt: 1, updatedAt: 1, schemaVersion: 1,
  name: 'Research', rootSessionId: 'root', rootPresetId: GROUP_ROOT_PRESET, cwd: '/group',
  mode: 'natural', onDemand: true, membershipRevision: 1, revision: 1, archived: false, state: 'ready',
});
const key = groupKey(group);
const chosen = { kind: 'member', memberId: 'member:alpha' } as const;
const third = { botId: 'third', botCreatedAt: 1 };

async function fixture(f: Parameters<Parameters<typeof withIntegrations>[0]>[0]) {
  Object.assign(f.registry, { config: Config({ dataDir: f.root }),
    status: async () => [...f.bots.keys()].map(id => ({ id, preset: { state: 'ok' } })) });
  const domain = await f.ctx.storageDomain.open(groupsDomain);
  const changed = vi.fn();
  const state = new GroupState(f.ctx, f.registry, domain, changed);
  await domain.table('groups').put(group.id, group);
  for (const [order, bot] of [alpha, beta, third].entries()) {
    const id = `member:${bot.botId}`;
    await domain.table('members').put(id, { id, group: key, bot, order, joinedAt: 1, enabled: true });
  }
  const members = new GroupMembers(state, new GroupRoots(state));
  const save = (expectedRevision: number, replyMode: GroupReplyMode | null) =>
    members.setReplyMode(key, { expectedRevision, replyMode });
  return { state, members, changed, save, async close() { state.closeIndex(); await domain.close(); } };
}

it('accepts only strict reply preferences and leaves older groups and sends unchanged', () => {
  const codec = groupsSpec.methods['dshBot.groups/setReplyMode'].parameters[1].codec;
  for (const replyMode of [chosen, { kind: 'all' }, { kind: 'mentions' }, null])
    expect(codec.decode({ expectedRevision: 1, replyMode })).toEqual({ expectedRevision: 1, replyMode });
  for (const replyMode of [{ kind: 'member' }, { kind: 'all', memberId: 'alpha' }, { kind: 'invalid' }, undefined])
    expect(() => codec.decode({ expectedRevision: 1, replyMode })).toThrow();
  expect(() => codec.decode({ replyMode: chosen })).toThrow();
  const send = { operationId: 'send', expectedMembershipRevision: 1, text: 'Hello' };
  expect(group).not.toHaveProperty('replyMode');
  expect(groupSendSchema.parse(send)).not.toHaveProperty('expectedReplyMode');
  expect(groupSendSchema.parse({ ...send, expectedReplyMode: chosen }).expectedReplyMode).toEqual(chosen);
});

it('switches a legacy group to automatic selection and clears the previous override in one revision', () => withIntegrations(async f => {
  const s = await fixture(f);
  const codec = groupsSpec.methods['dshBot.groups/setReplyMode'].parameters[1].codec;
  const request = { expectedRevision: 1, replyMode: null, automatic: true };
  try {
    expect(codec.decode(request)).toEqual(request);
    expect(() => codec.decode({ ...request, replyMode: chosen })).toThrow();
    expect(() => codec.decode({ ...request, automatic: false })).toThrow();
    await s.state.putGroup({ ...group, mode: 'round-robin', onDemand: false, replyMode: chosen, playbook: 'Keep roles' });
    const next = await s.members.setReplyMode(key, request);
    expect(next).toMatchObject({ mode: 'natural', onDemand: true, membershipRevision: 1, revision: 2, playbook: 'Keep roles' });
    expect(next).not.toHaveProperty('replyMode');
    await expect(s.members.setReplyMode(key, request)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect((await s.members.setReplyMode(key, { ...request, expectedRevision: 2 })).revision).toBe(2);
    await s.state.putGroup({ ...next, leader: alpha, supervision: true });
    await expect(s.members.setReplyMode(key, { ...request, expectedRevision: 2 })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(s.state.record(key)).toMatchObject({ revision: 2, leader: alpha, supervision: true });
  } finally { await s.close(); }
}));

it('persists exactly one concurrent choice and clears it without changing group routing or membership', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const [winner, stale] = await Promise.allSettled([s.save(1, chosen), s.save(1, { kind: 'all' })]);
    expect(winner).toMatchObject({ status: 'fulfilled', value: { revision: 2, replyMode: chosen } });
    expect(stale).toMatchObject({ status: 'rejected', reason: { code: 'dsh-bot/conflict' } });
    expect(s.state.record(key).replyMode).toEqual(chosen);
    await s.save(2, chosen);
    expect(s.changed).toHaveBeenCalledOnce();
    await s.save(2, { kind: 'all' });
    expect(s.state.record(key).replyMode).toEqual({ kind: 'all' });
    await s.save(3, null);
    expect(s.state.record(key)).not.toHaveProperty('replyMode');
    expect(s.state.record(key)).toMatchObject({ mode: 'natural', onDemand: true, membershipRevision: 1, revision: 4 });
  } finally { await s.close(); }
}));

it('retains the chosen membership through reordering and falls back to mentions when it leaves', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    await s.save(1, chosen);
    const reorder = await s.members.edit(key, { expectedRevision: 2, expectedMembershipRevision: 1,
      name: group.name, mode: group.mode, members: [third, beta, alpha] });
    expect(reorder.replyMode).toEqual(chosen);
    const edit = await s.members.editMembers(key, { operationId: 'remove', expectedRevision: reorder.revision,
      expectedMembershipRevision: reorder.membershipRevision, members: [beta, third] });
    expect(edit.group?.replyMode).toEqual({ kind: 'mentions' });
    await expect(s.save(s.state.record(key).revision, chosen)).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
    expect(s.state.record(key).replyMode).toEqual({ kind: 'mentions' });
  } finally { await s.close(); }
}));

it('rejects absent or replaced Bots, archived groups, and automatic work groups', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    await expect(s.save(1, { kind: 'member', memberId: 'other' })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
    await expect(s.save(1, { kind: 'member', memberId: 'member:third' })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    const original = await f.registry.get(alpha.botId);
    f.bots.set(alpha.botId, { ...original, createdAt: 2 });
    await expect(s.save(1, chosen)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await s.state.putGroup({ ...group, archived: true });
    await expect(s.save(1, { kind: 'all' })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await s.state.putGroup({ ...group, supergroup: { workId: 'work', originSessionId: 'origin',
      originMessageId: 'message', owner: alpha, readers: [alpha, beta], expiresAt: 99 } });
    await expect(s.save(1, { kind: 'all' })).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    expect(s.state.record(key)).not.toHaveProperty('replyMode');
  } finally { await s.close(); }
}));
