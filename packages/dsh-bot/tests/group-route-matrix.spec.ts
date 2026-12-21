import { describe, expect, it } from 'vitest';
import { nextRoundRobinMember } from '../src/host/groups/round-robin.js';
import { selectOnDemand } from '../src/host/groups/routing.js';
import { GROUP_ROOT_PRESET, groupKey, type GroupMember, type GroupRecord, type GroupReplyMode } from '../src/shared/groups.js';

const group: GroupRecord = {
  id: 'review', operationId: 'create', createDigest: 'digest', createdAt: 1, updatedAt: 1,
  schemaVersion: 1, name: 'Review', rootSessionId: 'root', rootPresetId: GROUP_ROOT_PRESET,
  cwd: '/review', mode: 'natural', nextMemberId: 'red', membershipRevision: 1, revision: 1,
  archived: false, state: 'ready',
};
const members: GroupMember[] = ['blue', 'paused', 'red', 'gone', 'chief'].map((id, order) => ({
  id, order, group: groupKey(group), joinedAt: 1, enabled: id !== 'paused',
  bot: { botId: id, botCreatedAt: 1 }, ...(id === 'gone' ? { removedAt: 2 } : {}),
}));
const everyone = ['blue', 'red', 'chief'];
const leader = { botId: 'chief', botCreatedAt: 1 };
const quiet = { kind: 'mentions' } as const;
const blue = { kind: 'member', memberId: 'blue' } as const;
function route(rule: Partial<GroupRecord>, preference?: GroupReplyMode, mention?: string, quote?: string, round = false) {
  return selectOnDemand({ ...group, ...rule, replyMode: preference }, members, 'review', mention ? [mention] : [],
    quote, round, 3, new Map([['red', 'review']]), preference).routing;
}

describe('ordinary group recipient priority', () => {
  it.each(['natural', 'mention', 'round-robin'] as const)('honors saved choices and temporary recipients in %s', mode => {
    const rule = { mode };
    expect(route(rule, { kind: 'all' }).selectedMemberIds).toEqual(everyone);
    expect(route(rule, blue).selectedMemberIds).toEqual(['blue']);
    expect(route(rule, quiet)).toMatchObject({ selectedMemberIds: [], plannedCalls: 0 });
    expect(route(rule, quiet, undefined, 'red').selectedMemberIds).toEqual(['red']);
    expect(route(rule, blue, 'chief', 'red').selectedMemberIds).toEqual(['chief']);
    expect(() => route(rule, { kind: 'member', memberId: 'gone' })).toThrow('invalid');
  });

  it.each(['mention', 'round-robin'] as const)('starts an all-member round with a quoted reply in %s', mode => {
    expect(route({ mode }, quiet, undefined, 'red', true)).toMatchObject({
      reason: 'round', selectedMemberIds: everyone, plannedCalls: 3,
    });
    expect(() => route({ mode }, quiet, 'chief', 'red', true)).toThrow('invalid');
  });

  it('restores the group rule after clearing a saved choice', () => {
    expect(route({}).selectedMemberIds).toEqual(everyone);
    expect(route({ onDemand: true }).selectedMemberIds).toEqual(['red']);
    expect(() => route({ mode: 'mention' })).toThrow('invalid');
    const wheel = { mode: 'round-robin' } as const;
    expect(route(wheel).selectedMemberIds).toEqual(['red']);
    expect(nextRoundRobinMember(members, 'red')).toBe('chief');
    expect(nextRoundRobinMember(members, 'chief')).toBe('blue');
    const led = { leader, onDemand: true, supervision: true };
    expect(route(led, blue).selectedMemberIds).toEqual(['blue']);
    expect(route(led, undefined, undefined, 'red').selectedMemberIds).toEqual(['chief']);
    expect(route(led, undefined, 'red').selectedMemberIds).toEqual(['red']);
    expect(() => route({ leader: { ...leader, botCreatedAt: 2 } })).toThrow('leader-unavailable');
  });
});
