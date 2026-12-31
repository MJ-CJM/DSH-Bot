// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupDelivery, GroupMessage, GroupTurn } from '../../src/shared/groups.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import type { BotCatalog } from '../../src/client/state.js';
import type { ExecutionBridge } from '../../src/client/group-execution.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import { WorkspaceMessage } from '../../src/client/workspace-group.js';
import { GroupTurnExecution } from '../../src/client/components/GroupTurnExecution.js';
import {
  deliveryDotState,
  deliveryElapsedMs,
  deliveryReasonKey,
  deliveryStatusKey,
  deliveryStepPhase,
  formatDeliveryDuration,
  hasLiveDeliveryTimer,
  roundMemberSummaries,
  turnWorkerDeliveries,
} from '../../src/client/group-turn-status.js';
import { bots, summary, view } from './group-fixture.js';
import { click } from './helpers.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`Missing expected ${label}`);
  return value;
}

function makeT(language: 'en' | 'zh' = 'en'): PropsLocale<'dsh-bot'>['t'] {
  const dict = (language === 'en' ? en : zh).ui;
  return ((key: keyof typeof en.ui, params?: Record<string, unknown>) =>
    dict[key].replace(/\{(\w+)\}/g, (_match, name) => String(params?.[name] ?? `{${name}}`))) as PropsLocale<'dsh-bot'>['t'];
}

function makeDelivery(overrides: Partial<GroupDelivery> = {}): GroupDelivery {
  return {
    id: 'del-0',
    turnId: 'turn-1',
    memberId: 'member:alpha',
    ordinal: 0,
    bot: { botId: 'alpha', botCreatedAt: 1 },
    botRevision: 1,
    presetId: 'bot-alpha',
    contextOutputMessageIds: [],
    contextTruncated: false,
    state: 'pending',
    ...overrides,
  };
}

async function flushFrames(count = 3) {
  await act(async () => {
    for (let i = 0; i < count; i++) {
      await new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); });
    }
  });
}

describe('group-turn-status pure helpers', () => {
  it('maps authoritative delivery and export states to StateDot without inferring from reply text', () => {
    expect(deliveryDotState({ state: 'pending' })).toBe('idle');
    expect(deliveryDotState({ state: 'starting' })).toBe('ongoing');
    expect(deliveryDotState({ state: 'running' })).toBe('ongoing');
    expect(deliveryDotState({ state: 'completed' })).toBe('done');
    const held = { state:'completed', reasonCode:'plan-rejected' } as const;
    expect(deliveryDotState(held)).toBe('warning');
    expect(deliveryStatusKey(held)).toBe('execution.coordinationIncomplete');
    expect(deliveryStatusKey(held, 'groups.export.pending')).toBe('groups.export.pending');
    expect(deliveryReasonKey(held)).toBeUndefined();
    expect(deliveryDotState({ state: 'completed', reasonCode: 'member-reported-blocker' })).toBe('warning');
    expect(deliveryDotState({ state: 'completed', reviewVerdict: 'fail' })).toBe('warning');
    expect(deliveryDotState({ state: 'failed' })).toBe('error');
    expect(deliveryDotState({ state: 'cancelled' })).toBe('idle');
    expect(deliveryDotState({ state: 'skipped' })).toBe('idle');
    expect(deliveryDotState({ state: 'unknown' })).toBe('warning');
    expect(deliveryDotState({ state: 'failed' }, 'groups.export.pending')).toBe('warning');
    expect(deliveryDotState({ state: 'failed' }, 'groups.export.closed')).toBe('idle');
    expect(deliveryDotState({ state: 'failed' }, 'groups.export.expiredClosed')).toBe('idle');
  });

  it('derives Leader step phases strictly from Host turn and delivery metadata without mislabeling verify or group-return', () => {
    const leaderTurn = { leaderMemberId: 'member:chief' };
    expect(deliveryStepPhase(leaderTurn, { id: 't:0', memberId: 'member:chief' })).toBe('groups.tasks.lead');
    expect(deliveryStepPhase(leaderTurn, { id: 'work:1', memberId: 'member:sidekick', automatic: true })).toBe('groups.tasks.execute');
    expect(deliveryStepPhase(leaderTurn, { id: 'verify:abc', memberId: 'member:sidekick', automatic: true })).toBe('groups.tasks.verify');
    expect(deliveryStepPhase(leaderTurn, { id: 'group-delay:abc', memberId: 'member:chief', automatic: true })).toBe('groups.tasks.delay');
    expect(deliveryStepPhase(leaderTurn, { id: 'group-watch:abc', memberId: 'member:chief', automatic: true })).toBe('groups.tasks.watch');
    expect(deliveryStepPhase(leaderTurn, { id: 'group-review:abc', memberId: 'member:chief', automatic: true })).toBe('groups.tasks.review');
    expect(deliveryStepPhase(leaderTurn, { id: 'group-review:abc', memberId: 'member:chief', automatic: true, outputMessageId: 'msg-1' })).toBe('groups.tasks.summary');
    expect(deliveryStepPhase(leaderTurn, { id: 'group-summary:abc', memberId: 'member:chief', automatic: true, outputMessageId: 'msg-2' })).toBe('groups.tasks.summary');
    expect(deliveryStepPhase(leaderTurn, { id: 'group-return:abc', memberId: 'member:chief', automatic: true })).toBeUndefined();
    expect(deliveryStepPhase(leaderTurn, { id: 'group-return:abc', memberId: 'member:chief', automatic: true, outputMessageId: 'msg-3' })).toBeUndefined();
    expect(deliveryStepPhase({}, { id: 't:0', memberId: 'member:chief' })).toBeUndefined();
  });

  it('produces truthful status and secondary reason keys for blocker, review fail, and export review states', () => {
    expect(deliveryStatusKey({ state: 'completed' })).toBe('groups.completed');
    expect(deliveryStatusKey({ state: 'completed', reasonCode: 'member-reported-blocker' })).toBe('execution.reportedBlocker');
    const expectationReview = {inputsDigest:'1'.repeat(64),expectedDigest:'2'.repeat(64),artifact:'3'.repeat(64)};
    expect(deliveryStatusKey({state:'completed',reasonCode:'member-reported-blocker',expectationReview})).toBe('execution.testsFailed');
    expect(deliveryStatusKey({state:'failed',reasonCode:'native-approval-denied',expectationReview})).toBe('execution.nativeDenied');
    expect(deliveryStatusKey({ state: 'completed', reviewVerdict: 'fail' })).toBe('execution.reviewNotPassed');
    expect(deliveryStatusKey({ state: 'failed' }, 'groups.export.pending')).toBe('groups.export.pending');
    expect(deliveryStatusKey({ state: 'failed' }, 'groups.export.closed')).toBe('groups.export.closed');
    expect(deliveryReasonKey({ state: 'completed', reasonCode: 'member-reported-blocker' })).toBeUndefined();
    expect(deliveryReasonKey({ state: 'failed', reasonCode: 'configured-timeout' })).toBe('execution.timeout');
    expect(deliveryReasonKey({ state: 'failed', reasonCode: 'export-approval-required' }, 'groups.export.pending')).toBeUndefined();
    const denied = { state: 'failed', reasonCode: 'native-approval-denied' } as const;
    expect(deliveryReasonKey(denied)).toBe('execution.nativeDenied');
    expect(deliveryStatusKey(denied)).toBe('execution.nativeDenied');
    expect(deliveryReasonKey(denied, 'groups.export.pending')).toBeUndefined();
    expect(deliveryReasonKey({ state: 'failed', reasonCode: 'model-error' })).toBe('execution.failed');
    expect(deliveryReasonKey({ state: 'completed', reasonCode: 'other-note' })).toBeUndefined();
  });

  it.each(['en', 'zh'] as const)('%s computes and formats only real Host durations without fabricating missing timestamps', language => {
    const t = makeT(language);
    // Pending or cancelled-before-start has no startedAt -> never fabricate duration
    expect(deliveryElapsedMs({ state: 'pending' }, 10_000)).toBeUndefined();
    expect(deliveryElapsedMs({ state: 'cancelled', endedAt: 5_000 }, 10_000)).toBeUndefined();
    expect(deliveryElapsedMs({ state: 'completed', startedAt: 1_000 }, 10_000)).toBeUndefined();
    expect(deliveryElapsedMs({ state: 'completed', startedAt: 5_000, endedAt: 4_000 }, 10_000)).toBeUndefined();
    // Settled durations
    expect(formatDeliveryDuration({ state: 'completed', startedAt: 1_000, endedAt: 1_450 }, 10_000, t)).toBe(t('execution.durationSubSecond'));
    expect(formatDeliveryDuration({ state: 'completed', startedAt: 1_000, endedAt: 13_400 }, 20_000, t)).toBe(t('timeline.elapsed', { seconds: 12 }));
    expect(formatDeliveryDuration({ state: 'completed', startedAt: 1_000, endedAt: 126_000 }, 200_000, t)).toBe(t('execution.durationMinutes', { minutes: 2, seconds: 5 }));
    expect(formatDeliveryDuration({ state: 'completed', startedAt: 0, endedAt: 3_900_000 }, 4_000_000, t)).toBe(t('execution.durationHours', { hours: 1, minutes: 5 }));
    // Live running duration uses now
    expect(formatDeliveryDuration({ state: 'running', startedAt: 10_000 }, 17_200, t)).toBe(t('timeline.elapsed', { seconds: 7 }));
    expect(hasLiveDeliveryTimer([{ state: 'running', startedAt: 10_000 }])).toBe(true);
    expect(hasLiveDeliveryTimer([{ state: 'running' }])).toBe(false);
    expect(hasLiveDeliveryTimer([{ state: 'completed', startedAt: 10_000, endedAt: 12_000 }])).toBe(false);
  });

  it('selects live or latest delivery per member and preserves jumpDelivery when a later step has no output', () => {
    const data = view();
    const turn: GroupTurn = {
      id: 'turn-1', group: { groupId: data.group.id, groupCreatedAt: data.group.createdAt },
      operationId: 'op-1', requestDigest: 'digest', inputMessageId: 'q-1',
      createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1, membershipRevision: 1,
      orderedMemberIds: ['member:alpha'], mode: 'natural', leaderMemberId: 'member:alpha',
      contextThroughSeq: 0, protocol: 2, state: 'running', automaticExecutions: 2, continuationAllowance: 16,
    };
    const lead = makeDelivery({ id: 'turn-1:0', memberId: 'member:alpha', ordinal: 0, state: 'completed' });
    const worker = makeDelivery({ id: 'work:1', memberId: 'member:beta', bot: { botId: 'beta', botCreatedAt: 1 }, ordinal: 1, state: 'completed', outputMessageId: 'msg-beta' });
    const summaryRunning = makeDelivery({ id: 'group-summary:1', memberId: 'member:alpha', ordinal: 2, automatic: true, state: 'running', startedAt: 100 });
    const chosen = roundMemberSummaries(data.group, turn, [lead, worker, summaryRunning]);
    expect(chosen.map(({ delivery }) => [delivery.memberId, delivery.id, delivery.state])).toEqual([
      ['member:alpha', 'group-summary:1', 'running'],
      ['member:beta', 'work:1', 'completed'],
    ]);

    // When Leader already published a summary and later runs a no-output group-delay check, jumpDelivery preserves the summary link
    const publishedSummary = makeDelivery({ id: 'group-review:half', memberId: 'member:alpha', ordinal: 2, automatic: true, state: 'completed', outputMessageId: 'msg-sum', outputSeq: 3 });
    const delayCheck = makeDelivery({ id: 'group-delay:check', memberId: 'member:alpha', ordinal: 3, automatic: true, state: 'completed', startedAt: 200, endedAt: 1200 });
    const afterDelay = roundMemberSummaries(data.group, turn, [lead, publishedSummary, delayCheck]);
    expect(afterDelay[0]?.delivery.id).toBe('group-delay:check');
    expect(afterDelay[0]?.jumpDelivery?.id).toBe('group-review:half');
    expect(afterDelay[0]?.jumpDelivery?.outputMessageId).toBe('msg-sum');

    // turnWorkerDeliveries keeps multiple steps that reuse the same childSessionId while excluding receipts/joined rows
    const reused1 = makeDelivery({ id: 'step:1', memberId: 'member:beta', ordinal: 0, childSessionId: 'shared-child', state: 'completed', outputMessageId: 'msg-1', outputSeq: 2 });
    const reused2 = makeDelivery({ id: 'group-return:2', memberId: 'member:beta', ordinal: 1, childSessionId: 'shared-child', state: 'cancelled' });
    const receipt = makeDelivery({ id: `group-message:${'a'.repeat(64)}`, memberId: 'member:beta', ordinal: 2, reasonCode: 'message-published', state: 'completed' });
    const incomplete = { ...reused1, outputMessageId: undefined, outputSeq: undefined, state: 'failed' as const, reasonCode: 'export-approval-required' };
    expect(roundMemberSummaries(data.group, turn, [incomplete, reused2])[0]?.delivery).toBe(reused2);
    const stale = { ...incomplete, exportFlowId: 'e8c887e1-617e-4679-85c0-19bb73cd3d69', staleExportClosedAt: 123 };
    expect(roundMemberSummaries(data.group, turn, [stale, reused2])[0]?.delivery).toBe(reused2);
    const allWorkers = turnWorkerDeliveries({ deliveries: [reused1, reused2, receipt] }, 'turn-1');
    expect(allWorkers.map(d => d.id)).toEqual(['step:1', 'group-return:2']);
    const reusedSummary = roundMemberSummaries(data.group, turn, allWorkers);
    expect(reusedSummary[0]?.delivery.id).toBe('group-return:2');
    expect(reusedSummary[0]?.jumpDelivery?.outputMessageId).toBe('msg-1');
  });
});

async function mountWorkspace(language: 'en' | 'zh' = 'en') {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context();
  const data = view();
  const firstBot = must(bots[0], 'first fixture bot');
  const secondBot = must(bots[1], 'second fixture bot');
  const extraBots = [
    ...bots,
    { ...firstBot, id: 'gamma', name: 'Gamma', createdAt: 1 },
    { ...secondBot, id: 'delta', name: 'Delta', createdAt: 1 },
    { ...firstBot, id: 'epsilon', name: 'Epsilon', createdAt: 1 },
  ];
  data.members = extraBots.map((record, order) => ({
    id: `member:${record.id}`,
    group: { groupId: data.group.id, groupCreatedAt: data.group.createdAt },
    bot: { botId: record.id, botCreatedAt: record.createdAt },
    order,
    joinedAt: 1,
    enabled: true,
  }));
  const key = { groupId: data.group.id, groupCreatedAt: data.group.createdAt };
  const loadThrough = vi.fn(async () => {});
  const remote = {
    view: vi.fn(async () => ({ ok: true, value: structuredClone(data) })),
    list: vi.fn(async () => ({ ok: true, value: [summary()] })),
    open: vi.fn(async () => ({ ok: true, value: { sessionId: data.group.rootSessionId, workspaceId: 'bots' } })),
    cancel: vi.fn(async () => ({ ok: true, value: true })),
    stopMember: vi.fn(async () => ({ ok: true, value: true })),
  };
  ctx.provide('remote.dshBot.groups', remote as unknown as GroupMethods);
  ctx.provide('sessions', { binding: () => ({ session: { loadThrough } }) } as never);
  const actions = createGroupActions(ctx, {});
  const botSnapshot = { entries: extraBots.map(record => ({ bot: record })) };
  const catalog = { subscribe: () => () => {}, getSnapshot: () => botSnapshot } as unknown as BotCatalog;
  const bridge = { ctx, open: vi.fn() } as unknown as ExecutionBridge;
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const t = makeT(language);

  const render = async (messages: GroupMessage[]) => {
    await act(async () => {
      root.render(
        messages.map(message => (
          <WorkspaceMessage
            key={message.id}
            node={{ data: { group: key, message } } as never}
            sessionId={data.group.rootSessionId}
            actions={actions}
            bots={catalog}
            executionBridge={bridge}
            onOpenSession={async () => {}}
            t={t}
          />
        )),
      );
    });
  };

  return {
    data,
    key,
    extraBots,
    actions,
    catalog,
    bridge,
    element,
    t,
    loadThrough,
    render,
    async refresh() {
      await act(async () => actions.messageView(key).refresh());
    },
    async close() {
      await act(async () => root.unmount());
      await ctx.fiber.dispose();
      element.remove();
    },
  };
}

describe('GroupTurnExecution per-member real status & reply correlation', () => {
  it.each(['en', 'zh'] as const)('%s renders real queued/running/completed/failed/cancelled states, real durations, and jumps to folded replies', async language => {
    const f = await mountWorkspace(language);
    try {
      const turn: GroupTurn = {
        id: 'broadcast-1',
        group: f.key,
        operationId: 'op-broadcast',
        requestDigest: 'digest',
        inputMessageId: 'q-broadcast',
        createdAt: 1_000,
        updatedAt: 20_000,
        revision: 1,
        schemaVersion: 1,
        membershipRevision: 1,
        orderedMemberIds: f.data.members.map(m => m.id),
        mode: 'natural',
        contextThroughSeq: 0,
        protocol: 2,
        state: 'running',
        automaticExecutions: 0,
        continuationAllowance: 16,
      };
      const question: GroupMessage = { id: 'q-broadcast', seq: 1, at: 1_000, text: 'Broadcast question', turnId: turn.id, authorKind: 'user' };
      const longCompletedReply: GroupMessage = {
        id: 'reply-alpha',
        seq: 2,
        at: 5_000,
        turnId: turn.id,
        authorKind: 'bot',
        replyTo: question.id,
        speaker: { bot: { botId: 'alpha', botCreatedAt: 1 }, name: 'Same name' },
        text: `${'Detailed analysis line.\n'.repeat(25)}Final line from Alpha.`,
      };
      // Partial output on a failed delivery must STILL show Failed status (never inferred completed from text!).
      const failedPartialReply: GroupMessage = {
        id: 'reply-delta',
        seq: 3,
        at: 9_000,
        turnId: turn.id,
        authorKind: 'bot',
        replyTo: question.id,
        speaker: { bot: { botId: 'delta', botCreatedAt: 1 }, name: 'Delta' },
        text: 'Completed everything successfully!',
        stopReason: 'max-tokens',
      };
      f.data.group.memberRoles = [{ bot: { botId: 'alpha', botCreatedAt: 1 }, role: 'Architect' }];
      f.data.turns = [turn];
      f.data.messages = [question, longCompletedReply, failedPartialReply];
      f.data.deliveries = [
        makeDelivery({
          id: 'del-alpha', turnId: turn.id, memberId: 'member:alpha', ordinal: 0,
          contextTruncated: true,
          bot: { botId: 'alpha', botCreatedAt: 1 }, state: 'completed',
          startedAt: 1_000, endedAt: 5_000, outputMessageId: 'reply-alpha', outputSeq: 2, childSessionId: 'child-alpha',
        }),
        makeDelivery({
          id: 'del-beta', turnId: turn.id, memberId: 'member:beta', ordinal: 1,
          bot: { botId: 'beta', botCreatedAt: 1 }, state: 'running',
          startedAt: Date.now() - 3_000, childSessionId: 'child-beta',
        }),
        makeDelivery({
          id: 'del-gamma', turnId: turn.id, memberId: 'member:gamma', ordinal: 2,
          bot: { botId: 'gamma', botCreatedAt: 1 }, state: 'pending',
        }),
        makeDelivery({
          id: 'del-delta', turnId: turn.id, memberId: 'member:delta', ordinal: 3,
          bot: { botId: 'delta', botCreatedAt: 1 }, state: 'failed',
          startedAt: 1_000, endedAt: 9_000, outputMessageId: 'reply-delta', outputSeq: 3,
          stopReason: 'max-tokens', reasonCode: 'partial-output', childSessionId: 'child-delta',
        }),
        makeDelivery({
          id: 'del-epsilon', turnId: turn.id, memberId: 'member:epsilon', ordinal: 4,
          bot: { botId: 'epsilon', botCreatedAt: 1 }, state: 'cancelled',
          endedAt: 6_000, reasonCode: 'user-member-stop',
        }),
      ];

      await f.render(f.data.messages);
      await vi.waitFor(() => expect(f.element.querySelector('[data-group-member-statuses]')).not.toBeNull());

      const statusList = must(f.element.querySelector('[data-group-member-statuses]'), 'status list');
      expect(statusList.getAttribute('aria-label')).toBe(f.t('execution.memberStatuses'));

      // Alpha: completed + disambiguated duplicate name + real 4s duration + clickable jump button
      const alphaRow = must(statusList.querySelector('[data-group-member-status="del-alpha"]'), 'alpha status');
      expect(alphaRow.getAttribute('data-group-delivery-state')).toBe('completed');
      expect(alphaRow.querySelector('[data-state-dot]')?.getAttribute('data-state-dot')).toBe('done');
      expect(alphaRow.textContent).toContain('Same name · alpha');
      expect(alphaRow.textContent).toContain(f.t('groups.completed'));
      expect(alphaRow.querySelector('[data-group-delivery-duration="del-alpha"]')?.textContent).toBe(f.t('timeline.elapsed', { seconds: 4 }));
      const alphaJump = must(alphaRow.querySelector<HTMLButtonElement>('button[data-group-jump-reply="reply-alpha"]'), 'alpha jump');

      // Beta: running + disambiguated duplicate name + ongoing dot + direct execution access (no reply yet)
      const betaRow = must(statusList.querySelector('[data-group-member-status="del-beta"]'), 'beta status');
      expect(betaRow.getAttribute('data-group-delivery-state')).toBe('running');
      expect(betaRow.querySelector('[data-state-dot]')?.getAttribute('data-state-dot')).toBe('ongoing');
      expect(betaRow.textContent).toContain('Same name · beta');
      expect(betaRow.textContent).toContain(f.t('groups.running'));
      expect(betaRow.querySelector('[data-group-jump-reply]')).toBeNull();
      expect(betaRow.querySelectorAll('button')).toHaveLength(2);
      const details = must(betaRow.querySelector<HTMLButtonElement>('button[data-group-worker-details="del-beta"]'));
      expect(details.textContent).toBe(f.t('execution.inspectWorker'));
      await act(async () => details.click());
      expect(f.bridge.open).toHaveBeenCalledExactlyOnceWith('child-beta');
      expect(betaRow.querySelector('button[data-group-stop-member="del-beta"]')?.getAttribute('aria-label'))
        .toBe(f.t('execution.stopNamed', { name: 'Same name · beta' }));
      expect(betaRow.querySelector('[data-group-delivery-duration="del-beta"]')).not.toBeNull();

      // Gamma: unique name (no raw botId) + pending (queued) + idle dot + NO fabricated duration + NO jump button
      const gammaRow = must(statusList.querySelector('[data-group-member-status="del-gamma"]'), 'gamma status');
      expect(gammaRow.getAttribute('data-group-delivery-state')).toBe('pending');
      expect(gammaRow.querySelector('[data-state-dot]')?.getAttribute('data-state-dot')).toBe('idle');
      expect(gammaRow.textContent).toContain('Gamma');
      expect(gammaRow.textContent).not.toContain('gamma');
      expect(gammaRow.textContent).toContain(f.t('groups.pending'));
      expect(gammaRow.querySelector('[data-group-delivery-duration]')).toBeNull();
      expect(gammaRow.querySelector('button')).toBeNull();

      // Delta: failed even though reply text says "Completed everything successfully!" + error dot + jump to partial reply
      const deltaRow = must(statusList.querySelector('[data-group-member-status="del-delta"]'), 'delta status');
      expect(deltaRow.getAttribute('data-group-delivery-state')).toBe('failed');
      expect(deltaRow.querySelector('[data-state-dot]')?.getAttribute('data-state-dot')).toBe('error');
      expect(deltaRow.textContent).toContain(f.t('groups.failed'));
      expect(deltaRow.textContent).not.toContain(f.t('groups.completed'));
      expect(deltaRow.querySelector('button[data-group-jump-reply="reply-delta"]')).not.toBeNull();

      // Epsilon: cancelled before start (endedAt only, no startedAt) -> idle dot + NO fabricated duration + NO button
      const epsilonRow = must(statusList.querySelector('[data-group-member-status="del-epsilon"]'), 'epsilon status');
      expect(epsilonRow.getAttribute('data-group-delivery-state')).toBe('cancelled');
      expect(epsilonRow.querySelector('[data-state-dot]')?.getAttribute('data-state-dot')).toBe('idle');
      expect(epsilonRow.textContent).toContain(f.t('groups.cancelled'));
      expect(epsilonRow.querySelector('[data-group-delivery-duration]')).toBeNull();
      expect(epsilonRow.querySelector('button')).toBeNull();

      // Clicking Alpha's jump button unfolds Alpha's auto-folded long reply first, then aligns its start (header) into view
      const alphaMessageEl = must(f.element.querySelector<HTMLElement>('[data-workspace-group-message="reply-alpha"]'), 'alpha message');
      expect(alphaMessageEl.querySelector('[data-group-reply-toggle]')?.getAttribute('aria-expanded')).toBe('false');
      expect(alphaMessageEl.querySelector('strong')?.textContent).toBe('Same name · alpha');
      let expandedBeforeScroll = false;
      const scrollSpy = vi.fn(() => {
        expandedBeforeScroll = alphaMessageEl.querySelector('[data-group-reply-toggle]')?.getAttribute('aria-expanded') === 'true';
      });
      alphaMessageEl.scrollIntoView = scrollSpy;
      await click(alphaJump);
      await flushFrames(5);
      expect(scrollSpy).toHaveBeenCalledWith({ block: 'start', behavior: 'smooth' });
      expect(expandedBeforeScroll).toBe(true);
      expect(alphaMessageEl.querySelector('[data-group-reply-toggle]')?.getAttribute('aria-expanded')).toBe('true');
      expect(document.activeElement).toBe(alphaMessageEl);

      // Expand details: collapsed strip hides, per-delivery cards show role, StateDot, duration, and Jump to reply button
      const toggle = must(f.element.querySelector<HTMLButtonElement>('[data-group-turn="broadcast-1"] > button[aria-expanded]'), 'turn toggle');
      expect(f.element.textContent).not.toContain(f.t('groups.historyOmitted'));
      await click(toggle);
      expect(f.element.textContent).toContain(f.t('groups.historyOmitted'));
      expect(f.element.querySelector('[data-group-member-statuses]')).toBeNull();
      const alphaCard = must(f.element.querySelector('[data-group-execution-card="del-alpha"]'), 'alpha card');
      expect(alphaCard.getAttribute('data-group-delivery-state')).toBe('completed');
      expect(alphaCard.textContent).toContain('Architect');
      expect(alphaCard.querySelector('[data-group-delivery-duration="del-alpha"]')?.textContent).toBe(f.t('timeline.elapsed', { seconds: 4 }));
      expect(alphaCard.querySelector('button[data-group-jump-reply="reply-alpha"]')?.textContent).toBe(f.t('execution.jumpToReply'));
    } finally {
      await f.close();
    }
  });

  it('counts natural delegation participants, correlates return updates and keeps distinct earlier links', async () => {
    const f = await mountWorkspace('zh');
    try {
      const turn: GroupTurn = {
        id: 'turn-1', group: f.key, operationId: 'fan-out', requestDigest: 'digest', inputMessageId: 'q',
        createdAt: 1, updatedAt: 8, revision: 2, schemaVersion: 1, membershipRevision: 1,
        orderedMemberIds: ['member:alpha'], mode: 'natural', contextThroughSeq: 0, protocol: 2,
        state: 'idle', automaticExecutions: 4, continuationAllowance: 16,
      };
      const asker = 'member:alpha';
      const work = (id: string, ordinal: number, botId: string, fields: Partial<GroupDelivery>) => makeDelivery({
        id, ordinal, memberId: `member:${botId}`, bot: { botId, botCreatedAt: 1 },
        childSessionId: `child-${botId}`, state: 'completed', ...fields,
      });
      f.data.turns = [turn];
      f.data.messages = [{ id: 'q', seq: 1, at: 1, text: '请协作', turnId: turn.id, authorKind: 'user' }];
      f.data.deliveries = [
        work('lead', 0, 'alpha', {}),
        work('worker', 1, 'beta', { returnMemberId: asker, outputMessageId: 'b', outputSeq: 2 }),
        work('joined', 2, 'beta', { returnMemberId: asker, joinedDeliveryId: 'worker', state: 'skipped', reasonCode: 'inbox-accepted' }),
        work('other', 3, 'gamma', { returnMemberId: asker, outputMessageId: 'c', outputSeq: 3 }),
        work('group-return:other', 4, 'gamma', { triggerMessageId: 'b', outputMessageId: 'unrelated', outputSeq: 4 }),
        work('group-return:first', 5, 'alpha', { triggerMessageId: 'b', outputMessageId: 'first', outputSeq: 5 }),
        work('group-return:second', 6, 'alpha', { triggerMessageId: 'b', outputMessageId: 'second', outputSeq: 6 }),
      ];
      await f.render(f.data.messages);
      await vi.waitFor(() => expect(f.element.querySelector('[data-group-member-statuses]')).not.toBeNull());
      const header = must(f.element.querySelector<HTMLButtonElement>('[data-group-turn="turn-1"] > button[aria-expanded]'));
      expect(header.textContent).toContain('3 位成员');
      expect(f.element.querySelectorAll('[data-group-member-status]')).toHaveLength(3);
      expect(f.element.querySelector('[data-group-reply-progress]')?.textContent).toBe(f.t('execution.replyProgress', { replied: 2, total: 2 }));
      const strip = must(f.element.querySelector('[data-group-member-statuses]'));
      const second = f.t('execution.returnNumber', { number: 2 });
      expect(strip.querySelectorAll('[data-group-summary-version]')).toHaveLength(1);
      expect(strip.querySelector('[data-group-summary-version]')?.textContent).toBe(second);
      expect(strip.querySelector('[data-group-jump-reply="second"]')?.getAttribute('aria-label')).toContain(second);
      expect(f.element.querySelector('[data-group-execution-card="group-return:other"] [data-group-summary-version]')).toBeNull();
      await click(header);
      const prior = must(f.element.querySelector('[data-group-prior-step="group-return:first"]'));
      expect(prior.querySelector('[data-group-summary-version]')?.textContent).toBe(f.t('execution.returnNumber', { number: 1 }));
      expect(prior.querySelector('[data-group-jump-reply="first"]')).not.toBeNull();
      expect(f.element.querySelector('[data-group-jump-reply="second"]')).not.toBeNull();
    } finally {
      await f.close();
    }
  });

  it('tracks Leader delegation from 1/2 partial report to late worker completion and automatic summary update, revealing hidden coordination replies on jump', async () => {
    const f = await mountWorkspace('zh');
    try {
      const turn: GroupTurn = {
        id: 'leader-turn-1',
        group: f.key,
        operationId: 'op-leader',
        requestDigest: 'digest',
        inputMessageId: 'q-leader',
        createdAt: 1_000,
        updatedAt: 10_000,
        revision: 1,
        schemaVersion: 1,
        membershipRevision: 1,
        orderedMemberIds: ['member:alpha'],
        leaderMemberId: 'member:alpha',
        supervised: true,
        mode: 'natural',
        contextThroughSeq: 0,
        protocol: 2,
        state: 'running',
        automaticExecutions: 3,
        continuationAllowance: 16,
      };
      const question: GroupMessage = { id: 'q-leader', seq: 1, at: 1_000, text: '请分工核查', turnId: turn.id, authorKind: 'user' };
      const betaReport: GroupMessage = {
        id: 'msg-beta', seq: 2, at: 4_000, turnId: turn.id, authorKind: 'bot', replyTo: question.id,
        speaker: { bot: { botId: 'beta', botCreatedAt: 1 }, name: 'Beta' }, text: 'Beta 核查结果',
      };
      const summaryOne: GroupMessage = {
        id: 'msg-summary-1', seq: 3, at: 6_000, turnId: turn.id, authorKind: 'bot', replyTo: question.id,
        speaker: { bot: { botId: 'alpha', botCreatedAt: 1 }, name: 'Alpha' }, text: '阶段汇总 1/2',
      };
      f.data.turns = [turn];
      f.data.messages = [question, betaReport, summaryOne];
      f.data.deliveries = [
        makeDelivery({
          id: 'leader-turn-1:0', turnId: turn.id, memberId: 'member:alpha', ordinal: 0,
          bot: { botId: 'alpha', botCreatedAt: 1 }, state: 'completed',
          startedAt: 1_000, endedAt: 2_000, childSessionId: 'child-lead-0',
        }),
        makeDelivery({
          id: 'work:beta', turnId: turn.id, memberId: 'member:beta', ordinal: 1, automatic: true,
          bot: { botId: 'beta', botCreatedAt: 1 }, state: 'completed',
          startedAt: 2_000, endedAt: 4_000, outputMessageId: 'msg-beta', outputSeq: 2, childSessionId: 'child-beta',
        }),
        makeDelivery({
          id: 'work:gamma', turnId: turn.id, memberId: 'member:gamma', ordinal: 2, automatic: true,
          bot: { botId: 'gamma', botCreatedAt: 1 }, state: 'running',
          startedAt: 2_000, childSessionId: 'child-gamma',
        }),
        makeDelivery({
          id: 'group-review:half', turnId: turn.id, memberId: 'member:alpha', ordinal: 3, automatic: true,
          bot: { botId: 'alpha', botCreatedAt: 1 }, state: 'completed',
          startedAt: 4_500, endedAt: 6_000, outputMessageId: 'msg-summary-1', outputSeq: 3, childSessionId: 'child-lead-1',
        }),
      ];

      await f.render(f.data.messages);
      await vi.waitFor(() => expect(f.element.querySelector('[data-group-member-statuses]')).not.toBeNull());

      expect(f.element.querySelector('[data-group-reply-progress]')?.textContent).toBe(f.t('execution.replyProgress', { replied: 1, total: 2 }));
      expect(f.element.querySelector('[data-group-summary-version]')).toBeNull();
      // Stage 1: Leader reported 1/2, Beta done (hidden behind coordination fold), Gamma still running
      expect(f.element.querySelector('[data-group-member-status="group-review:half"]')?.textContent).toContain(f.t('execution.leaderTag'));
      expect(f.element.querySelector('[data-group-member-status="work:beta"]')?.getAttribute('data-group-delivery-state')).toBe('completed');
      expect(f.element.querySelector('[data-group-member-status="work:gamma"]')?.getAttribute('data-group-delivery-state')).toBe('running');
      expect(f.element.querySelector('[data-workspace-group-message="msg-beta"]')).toBeNull();

      // Stage 2: Late reply from Gamma arrives; Leader automatically updates final summary
      const gammaReport: GroupMessage = {
        id: 'msg-gamma', seq: 4, at: 12_000, turnId: turn.id, authorKind: 'bot', replyTo: question.id,
        speaker: { bot: { botId: 'gamma', botCreatedAt: 1 }, name: 'Gamma' }, text: 'Gamma 迟到回帖',
      };
      const summaryTwo: GroupMessage = {
        id: 'msg-summary-2', seq: 5, at: 15_000, turnId: turn.id, authorKind: 'bot', replyTo: question.id,
        speaker: { bot: { botId: 'alpha', botCreatedAt: 1 }, name: 'Alpha' }, text: '最终汇总 2/2',
      };
      f.data.turns[0] = { ...turn, state: 'idle', revision: 2, updatedAt: 15_000 };
      const gammaDelivery = must(f.data.deliveries[2], 'gamma delivery');
      f.data.deliveries[2] = {
        ...gammaDelivery,
        state: 'completed',
        endedAt: 12_000,
        outputMessageId: 'msg-gamma',
        outputSeq: 4,
      };
      f.data.deliveries.push(
        makeDelivery({
          id: 'group-summary:final', turnId: turn.id, memberId: 'member:alpha', ordinal: 4, automatic: true,
          bot: { botId: 'alpha', botCreatedAt: 1 }, state: 'completed',
          startedAt: 12_500, endedAt: 15_000, outputMessageId: 'msg-summary-2', outputSeq: 5, childSessionId: 'child-lead-2',
        }),
      );
      f.data.messages = [question, betaReport, summaryOne, gammaReport, summaryTwo];
      await f.refresh();
      await f.render(f.data.messages);

      expect(f.element.querySelector('[data-group-reply-progress]')?.textContent).toBe(f.t('execution.replyProgress', { replied: 2, total: 2 }));
      expect(f.element.querySelector('[data-group-member-status="group-summary:final"] [data-group-summary-version="2"]')?.textContent)
        .toBe(f.t('execution.summaryNumber', { number: 2 }));
      // Collapsed strip now links Leader to the updated summary (msg-summary-2) and Gamma to msg-gamma
      expect(f.element.querySelector('[data-group-member-status="group-summary:final"] button[data-group-jump-reply="msg-summary-2"]')).not.toBeNull();
      const gammaJump = must(f.element.querySelector<HTMLButtonElement>('[data-group-member-status="work:gamma"] button[data-group-jump-reply="msg-gamma"]'), 'gamma jump');

      // Clicking Gamma's jump reveals hidden coordination details locally without calling loadThrough
      await click(gammaJump);
      await flushFrames(4);
      const gammaMessage = must(f.element.querySelector('[data-workspace-group-message="msg-gamma"]'), 'gamma message');
      expect(document.activeElement).toBe(gammaMessage);
      expect(f.loadThrough).not.toHaveBeenCalled();

      // Expanding execution details clearly labels each Leader/Worker step phase
      await click(must(f.element.querySelector<HTMLButtonElement>('[data-group-turn="leader-turn-1"] > button[aria-expanded]'), 'leader toggle'));
      expect(f.element.querySelector('[data-group-execution-card="group-review:half"] [data-group-summary-version="1"]')).not.toBeNull();
      expect(f.element.querySelector('[data-group-execution-card="leader-turn-1:0"] [data-group-delivery-phase="groups.tasks.lead"]')?.textContent).toBe(f.t('groups.tasks.lead'));
      expect(f.element.querySelector('[data-group-execution-card="work:beta"] [data-group-delivery-phase="groups.tasks.execute"]')?.textContent).toBe(f.t('groups.tasks.execute'));
      expect(f.element.querySelector('[data-group-execution-card="group-summary:final"] [data-group-delivery-phase="groups.tasks.summary"]')?.textContent).toBe(f.t('groups.tasks.summary'));
      expect(f.element.querySelector('[data-group-execution-card="group-review:half"] button[data-group-jump-reply="msg-summary-1"]')).not.toBeNull();
      expect(f.element.querySelector('[data-group-execution-card="group-summary:final"] button[data-group-jump-reply="msg-summary-2"]')).not.toBeNull();
    } finally {
      await f.close();
    }
  });

  it('renders non-misleading tone and labels for export review, blocker, review fail, reused childSession, and Leader delay phase', async () => {
    const f = await mountWorkspace('zh');
    try {
      f.data.members = f.extraBots.map((b, order) => ({
        id: `member:${b.id}`, group: f.key, bot: { botId: b.id, botCreatedAt: b.createdAt }, order, joinedAt: 1, enabled: true,
      }));
      const turn: GroupTurn = {
        id: 't-edge', group: f.key, operationId: 'op-edge', requestDigest: 'digest',
        inputMessageId: 'q-edge', createdAt: 1_000, updatedAt: 10_000, revision: 1, schemaVersion: 1, membershipRevision: 1,
        orderedMemberIds: ['member:alpha'], leaderMemberId: 'member:alpha', supervised: true,
        mode: 'natural', contextThroughSeq: 0, protocol: 2, state: 'running', automaticExecutions: 4, continuationAllowance: 16,
      };
      f.data.turns = [turn];
      f.data.messages = [
        { id: 'q-edge', seq: 1, at: 1_000, text: '核对边缘态', turnId: turn.id, authorKind: 'user' },
      ];
      f.data.deliveries = [
        // Leader published summary earlier, then ran a 1s group-delay check (no output)
        makeDelivery({
          id: 'group-review:s1', turnId: turn.id, memberId: 'member:alpha', ordinal: 0, automatic: true,
          bot: { botId: 'alpha', botCreatedAt: 1 }, state: 'completed',
          startedAt: 1_000, endedAt: 3_000, outputMessageId: 'msg-leader-s1', outputSeq: 2, childSessionId: 'child-a1',
        }),
        makeDelivery({
          id: 'group-delay:chk', turnId: turn.id, memberId: 'member:alpha', ordinal: 5, automatic: true,
          bot: { botId: 'alpha', botCreatedAt: 1 }, state: 'completed',
          startedAt: 8_000, endedAt: 9_000, childSessionId: 'child-a2',
        }),
        // Beta: export-approval-required (persisted state='failed', must render warning tone, NOT error!)
        makeDelivery({
          id: 'work:export-pending', turnId: turn.id, memberId: 'member:beta', ordinal: 1, automatic: true,
          bot: { botId: 'beta', botCreatedAt: 1 }, state: 'failed', reasonCode: 'export-approval-required', exportFlowId: 'e8c887e1-617e-4679-85c0-19bb73cd3d69',
          startedAt: 1_000, endedAt: 2_000, childSessionId: 'child-beta-reused',
        }),
        // Beta reused same childSessionId in a later cancelled follow-up -> pending export must still win in collapsed strip!
        makeDelivery({
          id: 'group-return:beta', turnId: turn.id, memberId: 'member:beta', ordinal: 6, automatic: true,
          bot: { botId: 'beta', botCreatedAt: 1 }, state: 'cancelled', childSessionId: 'child-beta-reused',
        }),
        // Gamma: completed + member-reported-blocker (warning tone + 报告阻塞, never 失败)
        makeDelivery({
          id: 'work:blocker', turnId: turn.id, memberId: 'member:gamma', ordinal: 2, automatic: true,
          bot: { botId: 'gamma', botCreatedAt: 1 }, state: 'completed', reasonCode: 'member-reported-blocker',
          startedAt: 1_000, endedAt: 4_000, childSessionId: 'child-gamma',
        }),
        // Delta: verify: step completed with reviewVerdict='fail' (warning tone + 复核未通过 + 复测 phase)
        makeDelivery({
          id: 'verify:delta', turnId: turn.id, memberId: 'member:delta', ordinal: 3, automatic: true,
          bot: { botId: 'delta', botCreatedAt: 1 }, state: 'completed', reviewVerdict: 'fail',
          startedAt: 2_000, endedAt: 5_000, childSessionId: 'child-delta',
        }),
        // Epsilon: export closed (persisted state='failed', must render idle tone, NOT error!)
        makeDelivery({
          id: 'work:export-closed', turnId: turn.id, memberId: 'member:epsilon', ordinal: 4, automatic: true,
          bot: { botId: 'epsilon', botCreatedAt: 1 }, state: 'failed', reasonCode: 'export-closed',
          startedAt: 2_000, endedAt: 3_000, childSessionId: 'child-eps',
        }),
      ];

      const container = document.createElement('div');
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            <GroupTurnExecution
              view={f.data}
              turn={turn}
              actions={f.actions}
              bots={f.catalog}
              onOpenExecution={vi.fn()}
              onJumpToReply={vi.fn(() => true)}
              t={f.t}
            />,
          );
        });
        // Leader collapsed chip shows phase "进度检查" (not plain 已完成) AND keeps jump button to earlier summary
        const leaderChip = must(container.querySelector('[data-group-member-status="group-delay:chk"]'), 'leader delay chip');
        expect(leaderChip.querySelector('[data-group-delivery-phase="groups.tasks.delay"]')?.textContent).toBe(f.t('groups.tasks.delay'));
        expect(leaderChip.querySelector('button[data-group-jump-reply="msg-leader-s1"]')).not.toBeNull();

        // Export pending on reused childSessionId wins over later cancelled step & uses warning tone (not error)
        const betaChip = must(container.querySelector('[data-group-member-status="work:export-pending"]'), 'export pending chip');
        expect(betaChip.getAttribute('data-group-delivery-tone')).toBe('warning');
        expect(betaChip.textContent).toContain(f.t('groups.export.pending'));

        // Export closed uses idle tone (not error)
        const epsChip = must(container.querySelector('[data-group-member-status="work:export-closed"]'), 'export closed chip');
        expect(epsChip.getAttribute('data-group-delivery-tone')).toBe('idle');
        expect(epsChip.textContent).toContain(f.t('groups.export.closed'));

        // Blocker & review fail show warning tone + truthful label
        const gammaChip = must(container.querySelector('[data-group-member-status="work:blocker"]'), 'blocker chip');
        expect(gammaChip.getAttribute('data-group-delivery-tone')).toBe('warning');
        expect(gammaChip.textContent).toContain(f.t('execution.reportedBlocker'));

        const deltaChip = must(container.querySelector('[data-group-member-status="verify:delta"]'), 'review fail chip');
        expect(deltaChip.getAttribute('data-group-delivery-tone')).toBe('warning');
        expect(deltaChip.textContent).toContain(f.t('execution.reviewNotPassed'));

        // Expand and verify blocker does NOT render contradictory execution.failed, and verify: shows 复测
        await click(must(container.querySelector<HTMLButtonElement>('[data-group-turn="t-edge"] > button[aria-expanded]'), 'edge toggle'));
        const pendingCard = must(container.querySelector('[data-group-prior-step="work:export-pending"]'));
        expect(pendingCard.getAttribute('data-group-delivery-tone')).toBe('warning');
        expect(pendingCard.textContent).toContain(f.t('groups.export.pending'));
        expect(container.querySelector('[data-group-execution-card="group-return:beta"]')?.textContent).toContain(f.t('groups.cancelled'));
        const gammaCard = must(container.querySelector('[data-group-execution-card="work:blocker"]'), 'gamma expanded');
        expect(gammaCard.getAttribute('data-group-delivery-tone')).toBe('warning');
        expect(gammaCard.textContent).toContain(f.t('execution.reportedBlocker'));
        expect(gammaCard.textContent).not.toContain(f.t('execution.failed'));

        const deltaCard = must(container.querySelector('[data-group-execution-card="verify:delta"]'), 'delta expanded');
        expect(deltaCard.querySelector('[data-group-delivery-phase="groups.tasks.verify"]')?.textContent).toBe(f.t('groups.tasks.verify'));
        expect(deltaCard.textContent).toContain(f.t('execution.reviewNotPassed'));
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    } finally {
      await f.close();
    }
  });

  it('guards against rapid jump race conditions, ticks live duration with fake timers, and disambiguates single participant against group-wide duplicate names', async () => {
    const f = await mountWorkspace('en');
    try {
      const firstBot = must(f.extraBots[0], 'first bot');
      const dupBotA = { ...firstBot, id: 'dup-a', name: 'Shared Name', createdAt: 1 };
      const dupBotB = { ...firstBot, id: 'dup-b', name: 'Shared Name', createdAt: 1 };
      const dupSnapshot = { entries: [{ bot: dupBotA }, { bot: dupBotB }] };
      const dupCatalog = { subscribe: () => () => {}, getSnapshot: () => dupSnapshot } as unknown as BotCatalog;
      f.data.members = [
        { id: 'member:dup-a', group: f.key, bot: { botId: 'dup-a', botCreatedAt: 1 }, order: 0, joinedAt: 1, enabled: true },
        { id: 'member:dup-b', group: f.key, bot: { botId: 'dup-b', botCreatedAt: 1 }, order: 1, joinedAt: 1, enabled: true },
      ];
      const turn: GroupTurn = {
        id: 't-race', group: f.key, operationId: 'op-race', requestDigest: 'digest',
        inputMessageId: 'q-race', createdAt: 1, updatedAt: 2, revision: 1, schemaVersion: 1, membershipRevision: 1,
        orderedMemberIds: ['member:dup-a', 'member:beta'], mode: 'natural', contextThroughSeq: 0, protocol: 2, state: 'running',
      };
      f.data.turns = [turn];

      // 1) Race-condition check: first jump resolves slow & false, second resolves fast & true -> no stale error banner
      f.data.deliveries = [
        makeDelivery({ id: 'd-1', turnId: turn.id, memberId: 'member:dup-a', ordinal: 0, bot: { botId: 'dup-a', botCreatedAt: 1 }, state: 'completed', startedAt: 1_000, endedAt: 2_000, outputMessageId: 'm-1', outputSeq: 2 }),
        makeDelivery({ id: 'd-2', turnId: turn.id, memberId: 'member:beta', ordinal: 1, bot: { botId: 'beta', botCreatedAt: 1 }, state: 'completed', startedAt: 1_000, endedAt: 3_000, outputMessageId: 'm-2', outputSeq: 3 }),
      ];
      let resolveFirst!: (ok: boolean) => void;
      const onJump = vi.fn((delivery: GroupDelivery) => {
        if (delivery.outputMessageId === 'm-1') {
          return new Promise<boolean>(resolve => { resolveFirst = resolve; });
        }
        return Promise.resolve(true);
      });
      const container = document.createElement('div');
      document.body.append(container);
      const root = createRoot(container);
      try {
        await act(async () => {
          root.render(
            <GroupTurnExecution
              view={f.data}
              turn={turn}
              actions={f.actions}
              bots={dupCatalog}
              onOpenExecution={vi.fn()}
              onJumpToReply={onJump}
              t={f.t}
            />,
          );
        });
        // Even though only dup-a participated in this turn, group-wide duplicate name disambiguates it
        expect(container.querySelector('[data-group-member-status="d-1"]')?.textContent).toContain('Shared Name · dup-a');

        await click(must(container.querySelector<HTMLButtonElement>('[data-group-jump-reply="m-1"]'), 'first jump'));
        await click(must(container.querySelector<HTMLButtonElement>('[data-group-jump-reply="m-2"]'), 'second jump'));
        await act(async () => { resolveFirst(false); await Promise.resolve(); });
        expect(container.querySelector('[data-group-reply-unavailable]')).toBeNull();

        // 2) Fake timers verify live 1s interval ticks and stops on settle
        vi.useFakeTimers();
        try {
          vi.setSystemTime(10_000);
          f.data.deliveries = [
            makeDelivery({ id: 'd-live', turnId: turn.id, memberId: 'member:dup-a', ordinal: 0, bot: { botId: 'dup-a', botCreatedAt: 1 }, state: 'running', startedAt: 8_000 }),
          ];
          await act(async () => {
            root.render(
              <GroupTurnExecution
                view={{ ...f.data }}
                turn={turn}
                actions={f.actions}
                bots={dupCatalog}
                onOpenExecution={vi.fn()}
                t={f.t}
              />,
            );
          });
          expect(container.querySelector('[data-group-delivery-duration="d-live"]')?.textContent).toBe(f.t('timeline.elapsed', { seconds: 2 }));
          await act(async () => { vi.advanceTimersByTime(3_000); });
          expect(container.querySelector('[data-group-delivery-duration="d-live"]')?.textContent).toBe(f.t('timeline.elapsed', { seconds: 5 }));
        } finally {
          vi.useRealTimers();
        }
      } finally {
        await act(async () => root.unmount());
        container.remove();
      }
    } finally {
      await f.close();
    }
  });

  it('omits reply jump buttons when onJumpToReply is absent and reports unavailable reply cleanly when target is not in DOM', async () => {
    const f = await mountWorkspace('en');
    try {
      const turn: GroupTurn = {
        id: 't-isolated', group: f.key, operationId: 'op-iso', requestDigest: 'digest',
        inputMessageId: 'q-iso', createdAt: 1, updatedAt: 2, revision: 1, schemaVersion: 1, membershipRevision: 1,
        orderedMemberIds: ['member:alpha'], mode: 'natural', contextThroughSeq: 0, protocol: 2, state: 'idle',
      };
      f.data.turns = [turn];
      f.data.deliveries = [
        makeDelivery({
          id: 'del-iso', turnId: turn.id, memberId: 'member:alpha', ordinal: 0,
          bot: { botId: 'alpha', botCreatedAt: 1 }, state: 'completed',
          startedAt: 1_000, endedAt: 3_000, outputMessageId: 'missing-msg', outputSeq: 99,
        }),
      ];

      // 1) Without onJumpToReply (e.g. SupergroupWorkCard in main chat): no jump button rendered
      const container = document.createElement('div');
      document.body.append(container);
      const standalone = createRoot(container);
      try {
        await act(async () => {
          standalone.render(
            <GroupTurnExecution
              view={f.data}
              turn={turn}
              actions={f.actions}
              bots={f.catalog}
              onOpenExecution={vi.fn()}
              t={f.t}
            />,
          );
        });
        expect(container.querySelector('[data-group-jump-reply]')).toBeNull();

        // 2) With onJumpToReply returning false: shows clean status alert without throwing
        await act(async () => {
          standalone.render(
            <GroupTurnExecution
              view={f.data}
              turn={turn}
              actions={f.actions}
              bots={f.catalog}
              onOpenExecution={vi.fn()}
              onJumpToReply={() => false}
              t={f.t}
            />,
          );
        });
        await click(must(container.querySelector<HTMLButtonElement>('[data-group-jump-reply="missing-msg"]'), 'missing reply jump'));
        await vi.waitFor(() => expect(container.querySelector('[data-group-reply-unavailable]')?.textContent).toBe(f.t('execution.replyUnavailable')));
      } finally {
        await act(async () => standalone.unmount());
        container.remove();
      }
    } finally {
      await f.close();
    }
  });
});
