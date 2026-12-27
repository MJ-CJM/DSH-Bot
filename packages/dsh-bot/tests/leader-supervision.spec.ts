import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { digest, need, Serial } from '../src/host/common/operations.js';
import { groupChild, groupInput } from '../src/host/groups/data-flow.js';
import { rememberAsset } from '../src/host/owned-skills/privacy.js';
import { GROUP_ROOT_PRESET, type GroupRecord } from '../src/shared/groups.js';
import { alpha, beta, flowFixture } from './deepening/managed-flow-fixture.js';
import { expect, it } from 'vitest';
import { canCoordinate, nextReview, obsoleteWatch, ordinaryLeaderIncomplete, remaining, reportBlocked, reportsBlocker } from '../src/host/groups/supervision.js';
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

it.each([true, false])('interprets the assigned specialist’s leading failure marker (supervised=%s)', supervised => {
  const state = { record: () => ({}) } as unknown as GroupState;
  const task = { ...turn, supervised };
  for (const marker of ['[FAIL]', '[fail]', '【失败】', '**[未通过]**', '## [FAIL]', '[BLOCKED]', '【受阻】']) {
    expect(reportBlocked(state, task, done, `\n${marker} 1 assertion failed`)).toBe(true);
    expect(reportBlocked(state, { ...task, leaderMemberId: undefined }, done, `${marker} detail`)).toBe(false);
  }
  for (const text of ['测试结果清晰显示：旧公式导致**2 个测试通过，3 个测试失败**。', '测试失败 3 个用例', '2 tests failed']) {
    expect(reportBlocked(state, task, done, text)).toBe(true);
  }
  for (const text of ['0 个测试失败', '上次 3 个用例失败，复测全部通过', 'Previously 2 tests failed', '> 3 tests failed', '`3 tests failed`', '[PASS] previous status [FAIL]', 'Done\n[FAIL] previous run', '> [FAIL]', '`[FAIL]`', '[failure rate]']) {
    expect(reportBlocked(state, task, done, text)).toBe(false);
  }
  for (const row of [{ ...done, automatic: false }, { ...done, memberId: 'lead' }, { ...done, id: 'verify:review' }]) {
    expect(reportBlocked(state, task, row, '[FAIL] detail')).toBe(false);
  }
});

it('recognizes a current failed command with evidence, never a quoted or resolved check', () => {
  const state = { record: () => ({}) } as unknown as GroupState;
  const failed = (text: string) => reportBlocked(state, turn, done, text);
  const entry = '- `[FAIL] node box23/check.cjs` - 3 失败 / 2 通过';
  const report = '实测结果显示实现仍用旧规 `Math.floor(n/6)`，测试只在 0 和 6 通过，不符合"不足一箱按一箱计"的新规。按任务要求先把实现退回原开发修改，再派测试重跑。\n\n**测试结果记录**\n'
    + entry + '\n- 旧规结果对比显示差异确认存在。';
  expect(failed(report)).toBe(true);
  expect(failed('测试结果已明确输出。根据任务要求，原样回复控制台的 [FAIL] 一行：\n\n[FAIL]')).toBe(true);
  expect(failed('实测全部通过，之前的状态是\n[FAIL]')).toBe(false);
  expect(failed('本次测试如下\n- `[FAIL] pnpm test` — 期望 10，实际 16')).toBe(true);
  expect(failed('Test results\n* `[FAIL] python check.py` - got -1, expected 0')).toBe(true);
  for (const text of [
    '实测结果\n- `[FAIL] check` - 0 失败 / 5 通过',
    '实测结果\n- `[FAIL] check` - 期望 1，实际 1.0',
    '实测结果\n- `[FAIL] check` - 无法确认',
    '实测结果\n[FAIL] previous run', `实测结果\n> ${entry}`, `实测结果\n\`\`\`\n${entry}\n\`\`\``,
    `实测结果历史回顾\n${entry}`, `实测结果\n${entry}\n修复后复测通过`,
    `[PASS] ${report}`, `${report}\n[PASS] 5/5`,
  ]) expect(failed(text), text).toBe(false);
});

it('does not use a stale worker verdict to override the latest supervised repair', () => {
  const prior = { ...done, reasonCode: 'member-reported-blocker' };
  expect(ordinaryLeaderIncomplete(turn, [prior, done])).toBe(false);
  expect(ordinaryLeaderIncomplete({ ...turn, leaderMemberId: undefined, supervised: false }, [prior])).toBe(false);
  expect(ordinaryLeaderIncomplete({ ...turn, supervised: false }, [prior, done])).toBe(true);
});

it('restores only a settled supervised review after publication and keeps its original identity', () => {
  const partial = { ...turn, state: 'partial' as const };
  const published = { ...done, outputMessageId: 'approved', outputSeq: 7, reasonCode: 'member-reported-blocker' };
  expect(nextReview(partial, [published], false)).toBe(need(nextReview(turn, [published], false)));
  expect(nextReview(partial, [done], false)).toBeUndefined();
  expect(nextReview(partial, [published, slow], true)).toBeUndefined();
  expect(nextReview(partial, [published, { ...fail, reasonCode: 'export-rejected' }], false)).toBeUndefined();
  expect(nextReview({ ...partial, supervised: false }, [published], false)).toBeUndefined();
  expect(nextReview({ ...partial, stoppedMemberIds: ['other'] }, [published], false)).toBeUndefined();
  expect(nextReview({ ...partial, continuationAllowance: 1 }, [published], false)).toBeUndefined();
  expect(nextReview({ ...partial, state: 'recovery_needed' }, [published], false)).toBeUndefined();
});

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
  for (const marker of ['[BLOCKED]', '[阻塞]', '【阻塞】', '【受阻】', '[受阻]', '**[阻塞]**', '【blocked】']) {
    expect(reportsBlocker(`${marker} awaiting input`)).toBe(true);
  }
  expect(reportsBlocker('阻塞条件已解除')).toBe(false);
  expect(reportsBlocker('复核通过，示例中有 [阻塞] 字样')).toBe(false);
  expect(reportsBlocker('本次验证通过。\n之前受阻。')).toBe(false);
  expect(nextReview(turn, [slow, { ...delivery('delivered', 'completed'), reasonCode: 'member-reported-blocker' }], true)).toMatch(/^group-watch:/);
});
