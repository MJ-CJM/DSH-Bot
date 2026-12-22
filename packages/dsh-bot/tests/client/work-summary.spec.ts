import { Context } from '@deepseek-ai/cordis';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createFollowUpSource, type FollowUpStatus } from '../../src/client/proactive/follow-up-state.js';
import { createPollingCatalog } from '../../src/client/state.js';
import { receiptRow, withNative } from '../../src/client/work-items.js';
import { createPendingWorkSource } from '../../src/client/work-source.js';
import { dispatchSummaryPage, type DispatchSummaryPage, type DispatchSummaryRow } from '../../src/shared/dispatch-summary.js';
import { workSummarySchema } from '../../src/shared/proactive/activity.js';
import type { FollowUpCard, FollowUpOrigin } from '../../src/shared/proactive/follow-up.js';
import { botStatusSchema } from '../../src/shared/remote-contract.js';
import { requireValue } from './test-required.js';
import { bot } from './remote-double.js';

const owner = { botId: 'alpha', botCreatedAt: 1 };
const subject = { kind: 'bot', bot: owner } as const;
const configEpoch = '00000000-0000-4000-8000-000000000001';
const ready: FollowUpStatus = { state: 'ready', configEpoch, scopeOnly: true,
  summary: { policy: { subject, revision: 2, pauseEpoch: 1, localEnabled: false, legacyCi: 'denied', observationStart: 1 },
    legacyCiActive: false, rows: [] } };
const revision = 'a'.repeat(64);
const first: DispatchSummaryRow = { id: '00000000-0000-4000-8000-000000000002', bot: owner, sessionId: 'main',
  executor: 'codex', createdAt: 12, state: 'unknown', chat: true, historical: false, timelineCommandId: 'turn-a' };
const second: DispatchSummaryRow = { ...first, id: '00000000-0000-4000-8000-000000000003', timelineCommandId: 'turn-b' };
function receipts(rows: DispatchSummaryRow[], overrides: Partial<DispatchSummaryPage> = {}) {
  return dispatchSummaryPage.parse({ kind: 'dispatchSummary', coverage: 'ready', revision, rows, total: rows.length,
    pending: rows.filter(r => r.state === 'review' || (r.state === 'unknown' && r.resolvedAt === undefined)).length, ...overrides });
}
const work = workSummarySchema.parse({
  ticketId: 'ticket', assignmentId: 'assignment', decisionId: 'decision', triggerId: 'trigger', sourceId: 'ci:test',
  title: 'Check build', target: { bot: owner, botUpdatedAt: 1, provider: 'fixture', model: 'fixture' },
  expiresAt: '2099-01-01T00:00:00Z', policyVersion: '1', revision: 2, generation: 1, state: 'unknown',
});
const origin = { kind: 'work', ticketId: work.ticketId, assignmentId: work.assignmentId } as const;
function card(id: string, origin: FollowUpOrigin): FollowUpCard {
  return { id, origin, subject, decisionId: `decision-${id}`, revision: 1, state: 'open', title: work.title,
    observedAt: '2026-01-01T00:00:00Z', condition: { kind: 'waiting-input', wait: { reason: 'Format', request: 'Confirm' } } };
}
const entry = (createdAt = 1, mainSessionId = 'main') => ({
  bot: { ...bot({ id: 'alpha', name: 'Alpha' }), createdAt, updatedAt: createdAt },
  status: botStatusSchema.parse({ id: 'alpha', presetId: 'bot-alpha', mainSessionId, preset: { state: 'ok' } }),
});
type IO = Parameters<typeof createPendingWorkSource>[3];
function fixture() {
  const ctx = new Context();
  onTestFinished(async () => { await ctx.fiber.dispose(); });
  const bots = createPollingCatalog(ctx, { entries: [entry()] }, async () => ({ entries: [entry()] }));
  const follow = createFollowUpSource(ctx, {});
  const summary = vi.spyOn(follow, 'readSummary').mockResolvedValue({ state: 'disabled', configEpoch });
  const page = vi.spyOn(follow, 'page').mockResolvedValue({ rows: [] });
  const run = vi.spyOn(follow, 'run');
  const dispatch = vi.fn<NonNullable<IO['dispatch']>>().mockResolvedValue(receipts([]));
  const activity = vi.fn<IO['work']>().mockResolvedValue({ collection: 'work', rows: [] });
  const status = vi.fn<NonNullable<IO['status']>>().mockResolvedValue('ready');
  const openReceipt = vi.fn<NonNullable<IO['openReceipt']>>().mockResolvedValue(undefined);
  const openSession = vi.fn<IO['openSession']>().mockResolvedValue(undefined);
  const openBot = vi.fn<IO['openBot']>();
  let invalidate: () => void = () => {};
  const source = createPendingWorkSource(ctx, bots, follow, {
    work: activity, status, dispatch, openReceipt, openBot, openSession,
    watchInvalidation(reset) { invalidate = reset; return () => { invalidate = () => {}; }; },
  }, {});
  return { bots, summary, page, run, activity, status, dispatch, openReceipt, openSession, openBot, source,
    invalidate: () => invalidate(),
    read: async () => { await source.catalog.refresh(); return source.catalog.getSnapshot(); } };
}

it('distinguishes startup from an unavailable coordinator while keeping independent failures', async () => {
  const f = fixture();
  f.status.mockResolvedValueOnce('starting').mockResolvedValueOnce('unavailable');
  f.summary.mockRejectedValueOnce(new Error('offline'));
  const starting = await f.read();
  expect(starting.waitingForSource).toBe(true);
  expect(starting.unavailable).toEqual([expect.objectContaining({ source: 'follow', owner })]);
  const offline = await f.read();
  expect(offline.waitingForSource).toBeFalsy();
  expect(offline.unavailable).toEqual([{ source: 'work' }]);
  expect(f.activity).not.toHaveBeenCalled();
  expect((await f.read()).unavailable).toEqual([]);
  expect(f.activity).toHaveBeenCalledOnce();
});

it('discards a late failure for a retired owner when the directory refresh wins the race', async () => {
  const f = fixture();
  const off = f.source.catalog.subscribe(() => {});
  try {
    await f.read();
    let reject!: (error: Error) => void;
    const late = new Promise<never>((_, fail) => { reject = fail; });
    f.summary.mockReturnValueOnce(late);
    const refresh = f.read();
    await vi.waitFor(() => expect(f.summary.mock.results.at(-1)?.value).toBe(late));
    f.bots.reset({ entries: [] });
    await refresh;
    await vi.waitFor(() => expect(f.source.catalog.getSnapshot().waitingForSource).toBe(true));
    reject(new Error('retired'));
    await f.bots.refresh();
    await vi.waitFor(() => expect(f.source.catalog.getSnapshot()).toMatchObject({ loaded: true, unavailable: [] }));
    expect(f.source.catalog.getSnapshot().waitingForSource).toBeFalsy();
  } finally { off(); }
});

it('keeps existing work and receipt reads independent of disabled follow-up and isolated source errors', async () => {
  const f = fixture();
  f.activity.mockResolvedValue({ collection: 'work', rows: [work] });
  f.dispatch.mockResolvedValue(receipts([first]));
  const initial = await f.read();
  expect(initial.unavailable).toEqual([]);
  expect(initial.rows.map(r => r.source).sort()).toEqual(['chat', 'work']);
  expect(f.page).not.toHaveBeenCalled();
  f.summary.mockRejectedValueOnce(new Error('offline'));
  const failedFollow = await f.read();
  expect(failedFollow.rows).toEqual(initial.rows);
  expect(failedFollow.unavailable).toEqual([expect.objectContaining({ source: 'follow', owner })]);
  f.summary.mockResolvedValue(ready);
  f.page.mockResolvedValue({ rows: [card('watch-card', { kind: 'watch', watchId: 'watch' })] });
  f.activity.mockRejectedValueOnce(new Error('work offline'));
  f.dispatch.mockRejectedValueOnce(new Error('receipts offline'));
  const failedWork = await f.read();
  expect(failedWork.rows.map(r => r.source)).toEqual(['follow']);
  expect(failedWork.unavailable.map(p => p.source).sort()).toEqual(['dispatch', 'work']);
  expect((await f.read()).rows).toHaveLength(3);
  f.status.mockResolvedValue('disabled');
  f.activity.mockClear();
  expect((await f.read()).rows.map(r => r.source)).toEqual(['follow', 'chat']);
  expect(f.activity).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
  expect(f.openReceipt).not.toHaveBeenCalled();
  expect(f.openBot).not.toHaveBeenCalled();
  expect(f.openSession).not.toHaveBeenCalled();
  expect(f.dispatch.mock.calls.every(([request]) => request.action === 'dispatchSummary')).toBe(true);
});

it('selects the newest ticket revision over repeated pages and restores a hidden task when its linked question closes', async () => {
  const f = fixture();
  f.activity.mockImplementation(async (_, cursor) => cursor
    ? { collection: 'work', rows: [{ ...work, revision: 1, state: 'delivered' }, work] }
    : { collection: 'work', rows: [work], next: 'next-work' });
  f.summary.mockResolvedValue(ready);
  const question = card('question', origin);
  const stale = card('prior-assignment', { ...origin, assignmentId: 'prior' });
  const separate = card('same-title', { kind: 'watch', watchId: 'watch' });
  f.page.mockImplementation(async ({ cursor }) => cursor
    ? { rows: [question, stale] } : { rows: [separate, question], next: 'next-question' });
  const active = await f.read();
  expect(f.activity).toHaveBeenCalledWith(owner, 'next-work');
  expect(f.page).toHaveBeenCalledWith({ subject, cursor: 'next-question' });
  expect(active.rows.map(row => row.id).sort()).toEqual(['question', 'same-title']);
  const link = requireValue(active.rows.find(row => row.id === question.id));
  await f.source.open(link);
  expect(f.openBot).toHaveBeenCalledExactlyOnceWith(owner, work.ticketId);
  f.page.mockResolvedValue({ rows: [{ ...question, state: 'closed' }, stale] });
  expect((await f.read()).rows).toMatchObject([{ source: 'work', kind: 'unknown', revision: work.revision }]);
  f.activity.mockResolvedValue({ collection: 'work', rows: [{ ...work, state: 'accepted', revision: 3,
    notice: { operationId: 'notice', state: 'unknown' } }] });
  expect((await f.read()).rows).toMatchObject([{ section: 'pending', kind: 'unknown' }]);
  expect(f.run).not.toHaveBeenCalled();
});

it('gives an active native question precedence only for its exact Bot and child, then restores the follow-up', async () => {
  const f = fixture();
  f.summary.mockResolvedValue(ready);
  const child = { kind: 'native-subagent', sessionId: 'main', childSessionId: 'child', turn: 1 } as const;
  f.page.mockResolvedValue({ rows: [card('child-question', child), card('different-child', { ...child, childSessionId: 'other' })] });
  const { rows, native } = await f.read();
  const otherOwner = { ...requireValue(rows[0]), id: 'different-bot', origin: child, owner: { ...owner, botCreatedAt: 2 } };
  const active = withNative([...rows, otherOwner], native, new Map([['child', { pendingInteraction: {} }]]));
  expect(active.map(r => r.id).sort()).toEqual(['child', 'different-bot', 'different-child']);
  expect(active[0]).toMatchObject({ source: 'native', kind: 'native', owner });
  expect(withNative(rows, native, new Map())).toEqual(rows);
  f.bots.reset({ entries: [entry(1, 'replacement-main')] });
  await expect(f.source.open(requireValue(active[0]), true)).rejects.toThrow();
  expect(f.openSession).not.toHaveBeenCalled();
});

it('keeps unknown results pending until manual resolution, without implying the operation succeeded', async () => {
  const f = fixture();
  f.dispatch.mockResolvedValue(receipts([first, { ...second, chat: false, state: 'review' }]));
  const unresolved = await f.read();
  expect(unresolved.rows).toMatchObject([{ source: 'dispatch', kind: 'approval' }, { source: 'chat', kind: 'unknown' }]);
  f.dispatch.mockResolvedValue(receipts([{ ...first, resolvedAt: 30 }, { ...second, state: 'completed' }]));
  const resolved = await f.read();
  expect(resolved.rows).toHaveLength(2);
  expect(resolved.rows.every(row => row.section === 'recent')).toBe(true);
  expect(resolved.rows.find(row => row.id === first.id)?.receipt).toMatchObject({ state: 'unknown', resolvedAt: 30 });
  for (const state of ['accepted', 'running', 'stopping'] as const)
    expect(receiptRow('Alpha', { ...first, state }).section).toBe('running');
});

it('rechecks the exact source before navigating and rejects revoked history, changed bindings and replacement Bots', async () => {
  const f = fixture();
  const history = { ...first, historical: true, sessionId: 'old', messageId: 'message' };
  const row = receiptRow('Alpha', history);
  f.dispatch.mockResolvedValue(receipts([{ ...history, resolvedAt: 123 }]));
  await f.source.open(row);
  expect(f.dispatch).toHaveBeenCalledExactlyOnceWith({ action: 'dispatchSummary', bot: owner, id: history.id });
  expect(f.openReceipt.mock.calls[0]?.[0].receipt?.resolvedAt).toBe(123);
  f.openReceipt.mockClear();
  for (const changed of [[], [{ ...history, historical: false }], [{ ...history, sessionId: 'other' }],
    [{ ...history, timelineCommandId: 'different' }], [{ ...history, messageId: 'different' }],
    [{ ...history, bot: { ...owner, botCreatedAt: 2 } }]]) {
    f.dispatch.mockResolvedValueOnce(receipts(changed));
    await expect(f.source.open(row)).rejects.toThrow();
  }
  const pending = f.source.open(row);
  f.bots.reset({ entries: [entry(2)] });
  await expect(pending).rejects.toThrow();
  f.dispatch.mockClear();
  await expect(f.source.open(row)).rejects.toThrow();
  expect(f.dispatch).not.toHaveBeenCalled();
  expect(f.openReceipt).not.toHaveBeenCalled();
  expect(f.openSession).not.toHaveBeenCalled();
  expect(f.openBot).not.toHaveBeenCalled();
  expect(f.run).not.toHaveBeenCalled();
});

it('counts unloaded pending receipts, pages on demand and retries a stale revision without mixing snapshots', async () => {
  const f = fixture();
  const next = `${revision}:1`;
  const firstPage = receipts([first], { total: 2, pending: 2, next });
  const nextPage = receipts([second], { total: 2, pending: 2 });
  f.dispatch.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(firstPage)
    .mockResolvedValueOnce(receipts([], { coverage: 'stale' }))
    .mockResolvedValueOnce(receipts([{ ...first, createdAt: 100 }], { total: 2, pending: 2, next }))
    .mockResolvedValueOnce(nextPage);
  expect(await f.read()).toMatchObject({ extraPending: 1, more: true });
  await f.source.more();
  expect(f.source.catalog.getSnapshot()).toMatchObject({ extraPending: 0, more: false,
    rows: [{ id: first.id, at: 100 }, { id: second.id }] });
  await f.source.more();
  expect(f.dispatch.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, undefined, next, undefined, next]);
  const scoped = f.source.forOwner(owner);
  f.dispatch.mockResolvedValueOnce(receipts([{ ...first, state: 'completed' }], { total: 2, next }))
    .mockResolvedValueOnce(receipts([{ ...first, state: 'completed' }], { total: 2, next }))
    .mockResolvedValueOnce(receipts([{ ...second, state: 'stopped' }], { total: 2 }));
  await scoped.catalog.refresh();
  expect(scoped.catalog.getSnapshot()).toMatchObject({ more: true, extraPending: 0 });
  await scoped.more();
  expect(scoped.catalog.getSnapshot().rows).toHaveLength(2);
  expect(f.dispatch.mock.calls.slice(-3).every(([request]) => request.bot?.botId === owner.botId)).toBe(true);
  expect(f.run).not.toHaveBeenCalled();
});

it('clears visible history synchronously on revocation and ignores a late lookup after navigation is cancelled', async () => {
  const f = fixture();
  const history = { ...first, historical: true, sessionId: 'old' };
  f.dispatch.mockResolvedValue(receipts([history]));
  const scoped = f.source.forOwner(owner);
  const off = scoped.catalog.subscribe(() => {});
  try {
    await scoped.catalog.refresh();
    const row = requireValue(scoped.catalog.getSnapshot().rows[0]);
    expect(row.receipt).toEqual(history);
    const controller = new AbortController();
    const navigation = scoped.open(row, false, controller.signal);
    controller.abort();
    f.dispatch.mockResolvedValue(receipts([]));
    f.invalidate();
    expect(scoped.catalog.getSnapshot()).toMatchObject({ rows: [], loaded: false });
    await expect(navigation).rejects.toThrow();
    await vi.waitFor(() => expect(scoped.catalog.getSnapshot()).toMatchObject({ rows: [], loaded: true }));
    expect(f.openReceipt).not.toHaveBeenCalled();
    expect(f.run).not.toHaveBeenCalled();
  } finally { off(); }
});
