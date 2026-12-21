import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { digest, need, Serial } from '../src/host/common/operations.js';
import { groupChild, groupInput } from '../src/host/groups/data-flow.js';
import { rememberAsset } from '../src/host/owned-skills/privacy.js';
import { GROUP_ROOT_PRESET, type GroupRecord } from '../src/shared/groups.js';
import { alpha, beta, flowFixture } from './deepening/managed-flow-fixture.js';
import { expect, it } from 'vitest';
import { canCoordinate, nextReview, obsoleteWatch, remaining, reportsBlocker } from '../src/host/groups/supervision.js';
import { reservedSteps } from '../src/host/groups/task-plan.js';
import type { StepRecord } from '../src/shared/task-plan.js';
import type { GroupTurn, GroupDelivery } from '../src/shared/groups.js';
import type { GroupState } from '../src/host/groups/state.js';

const turn = { id: 'turn:1', leaderMemberId: 'lead', supervised: true, protocol: 2, state: 'running', continuationAllowance: 8 } as GroupTurn;
function delivery(id: string, state: GroupDelivery['state'], memberId = 'worker'): GroupDelivery {
  return { id, memberId, state, ordinal: 2, automatic: true } as GroupDelivery;
}
const fail = delivery('failed', 'failed');
const slow = delivery('slow', 'running', 'other');
const done = delivery('slow', 'completed', 'other');

it('protects accepted dependencies and independent checks from optional stall notices', () => {
  const limited = { ...turn, continuationAllowance: 5 };
  const steps = new Map(['a', 'b', 'c', 'd'].map((key, i) => [key, {
    key, turnId: limited.id, state: i ? 'waiting' : 'running', independent: false,
  } as StepRecord]));
  expect(nextReview(limited, [slow], true, slow.id)).toMatch(/^group-delay:/);
  expect(reservedSteps(limited, steps)).toBe(3);
  expect(nextReview(limited, [slow], true, slow.id, reservedSteps(limited, steps))).toBeUndefined();
  const worker = need(steps.get('a'));
  worker.independent = true;
  expect(reservedSteps(limited, steps)).toBe(4);
  worker.state = 'review';
  expect(reservedSteps(limited, steps)).toBe(4);
  worker.verification = { delivery: 'verify:a', version: 'version' };
  expect(reservedSteps(limited, steps)).toBe(3);
  expect(reservedSteps({ ...limited, id: 'unrelated' }, steps)).toBe(0);
});

it('discards stale notifications without charging an execution or suppressing the final review', () => {
  const id = need(nextReview(turn, [slow], true, slow.id));
  const notice = { ...delivery(id, 'pending', 'lead'), requestDigest: digest(slow.id) };
  expect(obsoleteWatch(turn, notice, [slow, notice])).toBe(false);
  expect(obsoleteWatch(turn, notice, [done, notice, delivery('other', 'running')])).toBe(true);
  const stale = { ...notice, state: 'skipped' as const, reasonCode: 'watch-obsolete' };
  expect(remaining(turn, [done, stale])).toBe(remaining(turn, [done]));
  expect(nextReview(turn, [done, stale], false)).toBe(nextReview(turn, [done], false));
  expect(remaining(turn, [done, notice])).toBe(remaining(turn, [done]) - 1);
});

it('wakes for a late blocker even when its assignment predates a delay or failure watch', () => {
  const pending = { ...delivery('peer', 'running', 'peer'), ordinal: 3 };
  const blocked = { ...pending, state: 'completed' as const, reasonCode: 'member-reported-blocker' };
  const delay = need(nextReview(turn, [slow, pending], true, slow.id));
  const watch = need(nextReview(turn, [slow, pending, fail], true));
  for (const [id, prior] of [[delay, []], [watch, [fail]]] as const) {
    const reviewed = { ...delivery(id, 'completed', 'lead'), ordinal: 4 };
    const rows = [slow, ...prior, reviewed, blocked];
    const alert = nextReview(turn, rows, true);
    expect(alert).toMatch(/^group-watch:/);
    expect(alert).not.toBe(id);
    expect(nextReview(turn, [...rows].reverse(), true)).toBe(alert);
    const notified = { ...delivery(need(alert), 'completed', 'lead'), ordinal: 5 };
    expect(nextReview(turn, [...rows, notified], true)).toBeUndefined();
  }
});

it('does not reopen earlier failures while repairs from a settled review are running', () => {
  const review = { ...delivery(need(nextReview(turn, [fail, done], false)), 'completed', 'lead'), ordinal: 3 };
  const repair = { ...slow, id: 'repair', ordinal: 4 };
  expect(nextReview(turn, [fail, done, review, repair], true)).toBeUndefined();
});

it('coalesces a failure while peers run and reviews a new frontier only after it settles', () => {
  const alert = nextReview(turn, [slow, fail], true);
  expect(alert).toMatch(/^group-watch:/);
  expect(nextReview(turn, [fail, slow], true)).toBe(alert);
  expect(nextReview(turn, [slow, fail], false)).toBeUndefined();
  expect(nextReview(turn, [slow, fail, delivery('planning', 'running', 'lead')], true)).toBeUndefined();
  const review = nextReview(turn, [fail, done], false);
  expect(review).toMatch(/^group-review:/);
  expect(nextReview(turn, [fail, done, delivery('review', 'completed', 'lead')], false)).toBe(review);
  expect(nextReview(turn, [fail, done, delivery('repair', 'completed')], false)).not.toBe(review);
  expect(nextReview(turn, [fail, done], true)).toBeUndefined();
});

it('preserves stop, uncertain effects, denied export, approvals and budget boundaries', () => {
  for (const blocked of [delivery('cancel', 'cancelled'), delivery('unknown', 'unknown'),
    ...['export-blocked','export-approval-required','dsh-bot/group-data-blocked'].map(reasonCode => ({ ...fail, reasonCode }))]) {
    expect(nextReview(turn, [blocked, done], false)).toBeUndefined();
    expect(nextReview(turn, [blocked, slow, fail], true)).toBeUndefined();
  }
  expect(nextReview({ ...turn, stoppedMemberIds: ['worker'] }, [fail], false)).toBeUndefined();
  expect(nextReview({ ...turn, state: 'cancelled' }, [fail], false)).toBeUndefined();
  expect(nextReview({ ...turn, continuationAllowance: 2 }, [fail, done], false)).toBeUndefined();
  expect(nextReview({ ...turn, continuationAllowance: 3 }, [fail, slow], true)).toBeUndefined();
  expect(remaining(turn, [done, { ...fail, automatic: undefined }])).toBe(7);
});

it('restricts review dispatch to the configured leader and reserves the final response', () => {
  const state = { record: () => ({ leader: { botId: 'team' } }), registry: { config: { selfSkillBotIds: ['team'] } },
    deliveries: () => [fail, done] } as unknown as GroupState;
  const review = delivery('group-review:1', 'running', 'lead');
  expect(canCoordinate(state, turn, review)).toBe(true);
  expect(canCoordinate(state, turn, { ...review, memberId: 'other' })).toBe(false);
  expect(canCoordinate(state, turn, { ...review, id: 'group-summary:1' })).toBe(false);
  expect(canCoordinate(state, { ...turn, continuationAllowance: 3 }, review)).toBe(false);
  expect(canCoordinate(state, { ...turn, stoppedMemberIds: ['lead'] }, review)).toBe(false);
});

it('accepts a published task even when it matches the recipient’s private fingerprint, without granting export or changing readers', async () => {
  const x = await flowFixture();
  try {
    const group = { id: 'g', createdAt: 1, state: 'ready', rootSessionId: 'root', membershipRevision: 1 } as GroupRecord;
    const key = { groupId: group.id, groupCreatedAt: group.createdAt };
    const sharedPath = 'shared-project-marker-123456789';
    rememberAsset(x.f.kernel, beta, sharedPath);
    const input = createUserMessage({ source: { kind: 'user', group: key, turnId: 'turn' }, content: [{ type: 'text', text: sharedPath }] });
    const events: {type: 'user/message'; seq: number; data: typeof input}[] = [];
    const root = { session: { id: group.rootSessionId, header: { agentPreset: GROUP_ROOT_PRESET, isSeeded: false },
      snapshotEvents: () => events } } as unknown as Agent;
    const readers = [alpha, beta];
    const state = { registry: x.registry(), record: () => group, queue: new Serial(), table: () => new Map(),
      members: () => readers.map(bot => ({ bot, enabled: true })), turns: () => [] } as unknown as GroupState;
    const signal = new AbortController().signal;
    const posted = need(await groupInput(state, group, root, JSON.stringify(input), 'turn'));
    await x.flow.dispatch(posted, () => events.push({ type: 'user/message', seq: 1, data: input }));
    const received = need(await groupChild(state, group, root, beta, sharedPath, 'assignment', signal, [input.id]));
    await x.flow.dispatch(received.id, () => true);
    const target = { kind: 'group' as const, ...key, members: readers };
    expect(() => x.flow.draft('group-result', beta, received.childId, 'out', target, sharedPath)).toThrow('Private Bot knowledge');
    await expect(groupChild(state, group, root, beta, sharedPath, 'forgery', signal, ['missing'])).rejects.toThrow();
    readers.push({ botId: 'unapproved', botCreatedAt: 3 });
    x.current.set('unapproved', 3);
    await expect(groupChild(state, group, root, beta, sharedPath, 'changed', signal, [input.id])).rejects.toThrow();
  } finally { await x.close(); }
});

it('schedules one bounded review per stalled worker and treats an explicit blocked report as incomplete', () => {
  const alert = nextReview(turn, [slow, delivery('peer', 'completed')], true, slow.id);
  expect(alert).toMatch(/^group-delay:/);
  expect(nextReview(turn, [delivery('peer', 'completed'), slow], true, slow.id)).toBe(alert);
  expect(nextReview(turn, [done], true, done.id)).toBeUndefined();
  expect(reportsBlocker('**回执：受阻，产物未创建**')).toBe(true);
  expect(reportsBlocker('[BLOCKED] awaiting input')).toBe(true);
  expect(reportsBlocker('本次验证通过。\n之前受阻。')).toBe(false);
  expect(nextReview(turn, [slow, { ...delivery('delivered', 'completed'), reasonCode: 'member-reported-blocker' }], true)).toMatch(/^group-watch:/);
});
