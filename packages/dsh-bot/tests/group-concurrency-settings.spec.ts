import { describe, expect, test } from 'vitest';
import type { Context } from '@deepseek-ai/cordis';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import { Config } from '../src/host/registry-config.js';
import { GroupState } from '../src/host/groups/state.js';
import type { groupsDomain } from '../src/host/groups/model.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { GROUP_ROOT_PRESET, groupRecordSchema, groupViewSchema } from '../src/shared/groups.js';
import { GROUP_CONCURRENT_MEMBERS, effectiveConcurrentMembers, groupSetConcurrencySchema, parseConcurrentMembers } from '../src/shared/group-concurrency.js';

/** A group record exactly as stored before `concurrentMembers` existed. */
const legacyRecord = { id: 'group-legacy', operationId: 'op-legacy', createDigest: 'digest', createdAt: 1, updatedAt: 1, schemaVersion: 1 as const,
  name: 'Legacy', rootSessionId: 'root-legacy', rootPresetId: GROUP_ROOT_PRESET, cwd: '/fixture', mode: 'natural' as const,
  membershipRevision: 1, revision: 1, archived: false, state: 'ready' as const };

describe('bounds', () => {
  test('plugin default is 4 and the config accepts only whole numbers from 1 to 16', () => {
    expect(GROUP_CONCURRENT_MEMBERS).toEqual({ min: 1, max: 16, default: 4 });
    expect(Config({}).groupConcurrentMembers).toBe(4);
    expect(Config({ groupConcurrentMembers: 1 }).groupConcurrentMembers).toBe(1);
    expect(Config({ groupConcurrentMembers: 16 }).groupConcurrentMembers).toBe(16);
    for (const value of [0, 17, -1, 2.5, Number.NaN]) expect(() => Config({ groupConcurrentMembers: value })).toThrow();
  });
  test('a group value and its Remote input accept 1–16 or null, nothing else', () => {
    for (const concurrentMembers of [1, 6, 16, null]) {
      expect(groupSetConcurrencySchema.safeParse({ concurrentMembers, expectedConcurrentMembers: null }).success).toBe(true);
    }
    for (const concurrentMembers of [0, 17, 2.5, -1, '6', undefined]) {
      expect(groupSetConcurrencySchema.safeParse({ concurrentMembers, expectedConcurrentMembers: null }).success).toBe(false);
    }
    expect(groupSetConcurrencySchema.safeParse({ concurrentMembers: 6 }).success).toBe(false);
    expect(groupSetConcurrencySchema.safeParse({ concurrentMembers: 6, expectedConcurrentMembers: 17 }).success).toBe(false);
    expect(groupSetConcurrencySchema.safeParse({ concurrentMembers: 6, expectedConcurrentMembers: null, extra: 1 }).success).toBe(false);
    for (const concurrentMembers of [1, 16]) expect(groupRecordSchema.parse({ ...legacyRecord, concurrentMembers }).concurrentMembers).toBe(concurrentMembers);
    for (const concurrentMembers of [0, 17, 2.5, null]) expect(() => groupRecordSchema.parse({ ...legacyRecord, concurrentMembers })).toThrow();
  });
  test('UI text parsing uses the same range', () => {
    expect(['1', ' 6 ', '16'].map(parseConcurrentMembers)).toEqual([1, 6, 16]);
    for (const text of ['', '0', '17', '2.5', '-1', '6e0', '0x6', 'six']) expect(parseConcurrentMembers(text)).toBeUndefined();
  });
});

describe('older records', () => {
  test('a stored record without the field still loads and uses the plugin default', () => {
    const parsed = groupRecordSchema.parse(legacyRecord);
    expect(parsed).not.toHaveProperty('concurrentMembers');
    expect(effectiveConcurrentMembers(parsed, 4)).toBe(4);
    expect(effectiveConcurrentMembers(parsed, 2)).toBe(2);
    expect(effectiveConcurrentMembers({ ...parsed, concurrentMembers: 6 }, 4)).toBe(6);
    // A deleted or missing record also falls back rather than blocking admission.
    expect(effectiveConcurrentMembers({}, 4)).toBe(4);
  });
  test('views from older Hosts may omit the reported default; a reported one stays in range', () => {
    const field = groupViewSchema.shape.concurrentMembersDefault;
    expect(field.safeParse(undefined).success).toBe(true);
    expect(field.safeParse(4).success).toBe(true);
    for (const value of [0, 17, 2.5]) expect(field.safeParse(value).success).toBe(false);
  });
});

describe('scheduler', () => {
  test('a raised limit admits queued members as soon as the lane is pumped; lowering never interrupts', async () => {
    const ctx = { effect: (run: () => () => void) => run(), on: () => () => {} } as unknown as Context;
    const domain = { name: 'groups', table: () => ({ entries: () => [] }) } as unknown as Domain<typeof groupsDomain>;
    const state = new GroupState(ctx, { config: Config({}) } as unknown as DshBotRegistry, domain, () => {});
    let limit = 4;
    const started: number[] = [], releases: (() => void)[] = [];
    const tick = async () => { for (let i = 0; i < 4; i++) await Promise.resolve(); };
    const jobs = Array.from({ length: 6 }, (_, index) => state.schedule('members:g', () => limit,
      () => new Promise<void>(resolve => { started.push(index); releases.push(resolve); })));
    await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    limit = 6; state.pumpScheduling('members:other'); await tick();
    expect(started).toEqual([0, 1, 2, 3]);
    state.pumpScheduling('members:g'); await tick();
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    limit = 1;
    const late = state.schedule('members:g', () => limit, async () => { started.push(6); });
    for (const release of releases.splice(0, 5)) release();
    await Promise.all(jobs.slice(0, 5)); await tick();
    expect(started).not.toContain(6);
    releases.splice(0)[0]?.();
    await Promise.all([...jobs, late]);
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});
