// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis';
import type { TypertRemoteNamespaceMap } from '@deepseek-ai/dsh-typert-protocol';
import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createPendingWorkSource, PendingWork, type NativeStatusHook, type PendingWorkSource, type PendingWorkRow } from '../../src/client/pending-work.js';
import { receiptRow } from '../../src/client/work-items.js';
import { createGroupActions, type GroupActions } from '../../src/client/groups-state.js';
import type { GroupSummary } from '../../src/shared/groups.js';
import type { DispatchSummaryRow } from '../../src/shared/dispatch-summary.js';
import { createPollingCatalog } from '../../src/client/state.js';
import { createFollowUpSource } from '../../src/client/proactive/follow-up-state.js';
import type { FollowUpCard, Subject } from '../../src/shared/proactive/follow-up.js';
import { botStatusSchema } from '../../src/shared/remote-contract.js';
import { workSummarySchema } from '../../src/shared/proactive/activity.js';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { requireValue } from './test-required.js';
import { bot } from './remote-double.js';
import { button, click, fill } from './helpers.js';
import { summary } from './group-fixture.js';
import zh from '../../locale/zh.json';
import en from '../../locale/en.json';

it('reads all pages of existing paused follow-ups and unknown work without mutations; native hook opens the original interaction', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context(), owner = { botId: 'alpha', botCreatedAt: 1 };
  const entries = [bot({ id: 'alpha', name: 'Alpha Display' }), bot({ id: 'beta', name: 'Beta Display' })].map(value => ({ bot: value,
    status: botStatusSchema.parse({ id: value.id, presetId: `bot-${value.id}`, mainSessionId: `${value.id}-main`, preset: { state: 'ok' } }) }));
  const bots = createPollingCatalog(ctx, { entries }, async () => ({ entries }));
  const row = (id: string, kind: 'waiting-input' | 'needs-review'): FollowUpCard => ({
    id, decisionId: `decision-${id}`, subject: { kind: 'bot', bot: owner }, revision: 1, state: 'open', title: id,
    origin: { kind: 'watch', watchId: id }, observedAt: new Date().toISOString(), condition: kind === 'waiting-input'
      ? { kind, wait: { reason: 'Format needed', request: 'Confirm format' } } : { kind },
  });
  const mutation = vi.fn();
  let betaUnavailable = false;
  const pages = vi.fn(async ({ subject, cursor }: { subject: Subject; cursor?: string }) => ({ ok: true, value:
    subject.kind === 'bot' && subject.bot.botId === 'alpha'
      ? cursor ? { rows: [row('review', 'needs-review')] } : { rows: [row('input', 'waiting-input')], next: 'next-page' } : { rows: [] } }));
  ctx.provide('remote.dshBot.proactive', { followUpPage: pages, followUpAction: mutation, followUpWatchCreate: mutation,
    followUpSummary: async (subject: Subject) => {
      if (betaUnavailable && subject.kind === 'bot' && subject.bot.botId === 'beta') throw new Error('Offline');
      return { ok: true, value: { state: 'ready', configEpoch: '00000000-0000-4000-8000-000000000001', scopeOnly: true,
      summary: { policy: { subject, revision: 2, pauseEpoch: 1, localEnabled: false, legacyCi: 'denied', observationStart: 1 }, legacyCiActive: false, rows: [] } } }; },
  } as unknown as TypertRemoteNamespaceMap['dshBot.proactive']);
  const followUp = createFollowUpSource(ctx, {}), openSession = vi.fn(async (_id: string) => {}), openBot = vi.fn();
  const unknown = workSummarySchema.parse({ ticketId: 'unknown-ticket', assignmentId: 'unknown-assignment', decisionId: 'unknown-decision', triggerId: 'unknown-trigger',
    sourceId: 'ci:test', title: 'UNKNOWN_STATE', target: { bot: owner, botUpdatedAt: 1, provider: 'fixture', model: 'fixture' },
    expiresAt: '2099-01-01T00:00:00Z', policyVersion: '1', revision: 1, generation: 1, state: 'unknown' });
  const work = vi.fn(async (target: typeof owner, cursor?: string) => ({ collection: 'work' as const,
    rows: target.botId === 'alpha' && cursor ? [unknown] : [], ...(target.botId === 'alpha' && !cursor ? { next: 'work-next' } : {}) }));
  const source = createPendingWorkSource(ctx, bots, followUp, { work, openBot, openSession }, {});
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  let status = new Map([['alpha-main', { running: true, pendingInteraction: { kind: 'approval' }, completionUnread: false }]]);
  const listeners = new Set<() => void>();
  const hook = ((selector: (value: typeof status) => unknown) => useSyncExternalStore(listener => {
    listeners.add(listener); return () => { listeners.delete(listener); };
  }, () => selector(status), () => selector(status))) as unknown as NativeStatusHook;
  const t = ((key: string, params?: { name?: string }) => params?.name ? `${key} ${params.name}` : key) as PropsLocale<'dsh-bot'>['t'];
  try {
    await source.catalog.refresh();
    expect(source.catalog.getSnapshot().rows.map(value => value.kind)).toEqual(['input', 'unknown', 'review']);
    expect(pages.mock.calls.some(([input]) => input.cursor === 'next-page')).toBe(true);
    expect(work.mock.calls.some(([, cursor]) => cursor === 'work-next')).toBe(true);
    await act(async () => root.render(<PendingWork source={source} useSessionStatus={hook} t={t} />));
    expect(container.textContent).toContain('Alpha Display');
    expect(container.querySelector('[data-pending-kind="native"]')).not.toBeNull();
    await click(button(container, 'Alpha Display · pendingWork.openNative'));
    expect(openSession).toHaveBeenCalledExactlyOnceWith('alpha-main');
    await act(async () => { status = new Map(); for (const listener of listeners) listener(); });
    expect(container.querySelector('[data-pending-kind="native"]')).toBeNull();
    await click(button(container, 'Alpha Display · pendingWork.unknown · UNKNOWN_STATE'));
    expect(openBot).toHaveBeenCalledWith(owner, 'unknown-ticket');
    betaUnavailable = true;
    await act(async () => source.catalog.refresh());
    expect(container.textContent).toContain('pendingWork.botUnavailable Beta Display');
    expect(container.querySelector('[data-work-pending-count]')).toBeNull();
    expect(container.querySelectorAll('[data-pending-bot="alpha"]')).toHaveLength(3);
    await click(button(container, 'Alpha Display · pendingWork.unknown · UNKNOWN_STATE'));
    expect(openBot).toHaveBeenCalledTimes(2);
    betaUnavailable = false;
    await click(button(container, 'actions.retry'));
    await vi.waitFor(() => expect(container.textContent).not.toContain('pendingWork.botUnavailable'));
    expect(container.querySelector('[data-work-pending-count]')?.getAttribute('data-work-pending-count')).toBe('3');
    expect(mutation).not.toHaveBeenCalled();
    expect(source.catalog.getSnapshot().rows).toHaveLength(3);
  } finally { await act(async () => root.unmount()); await ctx.fiber.dispose(); container.remove(); }
});

type Payload = Parameters<PendingWorkSource['catalog']['reset']>[0];
const user = { name: '研究员', owner: { botId: 'alpha', botCreatedAt: 1 } };
const pendingNative = { ...user, id: 'main' };
const receipt = (id: string, state: DispatchSummaryRow['state'], data: Partial<DispatchSummaryRow> = {}) =>
  receiptRow(user.name, { id, state, bot: user.owner, sessionId: 'main', executor: 'codex',
    createdAt: 12345, chat: false, historical: false, messageId: `message-${id}`, ...data });
const question: PendingWorkRow = { ...user, source: 'follow', id: 'input', title: 'Format', section: 'pending',
  kind: 'input', condition: 'waiting-input', reason: 'Choose file type' };
const unknown = receipt('unknown', 'unknown');
const completed = receipt('done', 'completed');
const getCount = (node: ParentNode) => node.querySelector('[data-work-pending-count]')?.getAttribute('data-work-pending-count');
const ids = (node: ParentNode) => [...node.querySelectorAll<HTMLElement>('[data-bot-work-row]')].map(r => r.dataset.botWorkRow);
const rowButton = (node: ParentNode, id: string) => requireValue(node.querySelector<HTMLButtonElement>(`[data-bot-work-row="${id}"]`));

async function mountReview(mode: 'global' | 'overview' | 'tasks', rows: PendingWorkRow[], options: {
  groups?: GroupSummary[]; native?: 'missing' | 'pending'; locale?: typeof en; more?: boolean;
} = {}) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context();
  const host = document.createElement('section');
  host.setAttribute(mode === 'global' ? 'data-bots-page' : 'data-bot-panel', '');
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    await ctx.fiber.dispose(); host.remove();
  });
  const data: Payload = { rows, native: options.native ? [pendingNative] : [],
    more: !!options.more, extraPending: 0, unavailable: [] };
  const catalog = createPollingCatalog(ctx, data, async () => ({ ...data }));
  const open = vi.fn<PendingWorkSource['open']>().mockResolvedValue(undefined);
  const more = vi.fn<PendingWorkSource['more']>().mockResolvedValue(undefined);
  const listeners = new Set<() => void>();
  let statuses = new Map([['main', { pendingInteraction: { kind: 'input' } }]]);
  const source: PendingWorkSource = { catalog, open, more, forOwner: () => source,
    statuses: options.native !== 'pending' ? undefined : {
      getSnapshot: () => statuses, subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    } };
  const onShowAll = vi.fn();
  const openGroup = vi.fn<GroupActions['open']>().mockResolvedValue(undefined);
  const remote = vi.fn<GroupActions['remote']>();
  const loadGroups = vi.fn(async () => ({ groups: options.groups ?? [] }));
  const groups: GroupActions | undefined = options.groups ? {
    ...createGroupActions(ctx, {}), catalog: createPollingCatalog(ctx, { groups: [] as GroupSummary[] }, loadGroups),
    open: openGroup, remote,
  } : undefined;
  const ui = (options.locale ?? zh).ui;
  const t = ((key: keyof typeof ui, params?: Record<string, unknown>) =>
    ui[key].replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? name))) as PropsLocale<'dsh-bot'>['t'];
  const render = (removing?: typeof user.owner) => act(async () => root.render(<PendingWork source={source} mode={mode} t={t} groups={groups}
    removing={removing}
    onShowAll={mode === 'overview' ? onShowAll : undefined} />));
  await render();
  expect(host.querySelector('[data-bot-work-list]')?.getAttribute('data-bot-work-list')).toBe(mode);
  return { host, open, more, openGroup, remote, loadGroups, onShowAll, ui, render,
    resetGroups: () => act(async () => requireValue(groups).catalog.reset({ groups: [] })),
    update: (patch: Partial<Payload>) => act(async () => { Object.assign(data, patch); await catalog.refresh(); }),
    answer: () => act(async () => { statuses = new Map(); for (const listener of listeners) listener(); }),
    refreshGroups: () => act(async () => { await requireValue(groups).catalog.refresh(); }) };
}

it('waits only for a retiring Bot generation and restores retry if removal fails', async () => {
  const f = await mountReview('global', []);
  const retiring = { ...user, source: 'follow' as const };
  await f.render(user.owner);
  await f.update({ unavailable: [retiring] });
  expect(f.host.textContent).toContain(f.ui['workReview.quiet']);
  expect(f.host.textContent).not.toContain(f.ui['actions.retry']);
  expect(f.host.textContent).not.toContain(f.ui['workReview.empty']);
  expect(getCount(f.host)).toBeUndefined();
  await f.update({ unavailable: [retiring, { source: 'work', name: 'New owner', owner: { ...user.owner, botCreatedAt: 2 } }] });
  expect(f.host.textContent).toContain('New owner');
  expect(f.host.textContent).not.toContain(user.name);
  expect(button(f.host, f.ui['actions.retry'])).toBeTruthy();
  await f.update({ unavailable: [retiring] });
  await f.render();
  expect(f.host.textContent).toContain(user.name);
  expect(button(f.host, f.ui['actions.retry'])).toBeTruthy();
  await f.update({ unavailable: [] });
  expect(getCount(f.host)).toBe('0');
});

it('waits for the initial group read without claiming zero and reports an actual failure', async () => {
  const f = await mountReview('global', [], { groups: [] });
  await f.resetGroups();
  expect(f.host.textContent).toContain(f.ui['workReview.quiet']);
  expect(f.host.textContent).not.toContain(f.ui['actions.retry']);
  expect(f.host.textContent).not.toContain(f.ui['workReview.empty']);
  expect(getCount(f.host)).toBeUndefined();
  f.loadGroups.mockRejectedValueOnce(new Error('offline'));
  await f.refreshGroups();
  expect(f.host.textContent).toContain(f.ui['workReview.partial']);
  await click(button(f.host, f.ui['actions.retry']));
  expect(getCount(f.host)).toBe('0');
});

it('keeps known tasks visible during startup without losing independent retry actions', async () => {
  const f = await mountReview('global', [unknown]);
  await f.update({ waitingForSource: true });
  expect(ids(f.host)).toEqual(['unknown']);
  expect(getCount(f.host)).toBeUndefined();
  expect(f.host.textContent).toContain(f.ui['workReview.quiet']);
  expect(f.host.textContent).not.toContain(f.ui['actions.retry']);
  await f.update({ unavailable: [{ source: 'dispatch' }] });
  expect(button(f.host, f.ui['actions.retry'])).toBeTruthy();
  await f.update({ waitingForSource: false, unavailable: [] });
  expect(getCount(f.host)).toBe('1');
  expect(f.host.textContent).not.toContain(f.ui['workReview.quiet']);
});

it('shows pending decisions, group queues and posts in distinct units and hides incomplete totals', async () => {
  const queue = { ...summary(), exportPendingCount: 2 };
  const archived = { ...queue, group: { ...queue.group, id: 'old', archived: true } };
  const global = await mountReview('global', [completed, unknown], { groups: [queue, archived], native: 'pending' });
  const local = await mountReview('overview', [completed, unknown], { native: 'pending' });
  expect(getCount(global.host)).toBe('2');
  expect(global.host.textContent).toContain(zh.ui['workReview.summaryCounts'].replace('{count}', '2').replace('{groups}', '1').replace('{reports}', '2'));
  expect(getCount(local.host)).toBe('2');
  expect(ids(global.host)).toEqual(['main', 'unknown']);
  expect(global.host.querySelectorAll('[data-directory-pending-group]')).toHaveLength(1);
  const group = requireValue(global.host.querySelector<HTMLButtonElement>('[data-directory-pending-group]'));
  expect(group.textContent).toContain(zh.ui['groups.export.queueCount'].replace('{count}', '2'));
  await click(group);
  expect(global.openGroup).toHaveBeenCalledExactlyOnceWith({ groupId: queue.group.id, groupCreatedAt: queue.group.createdAt }, expect.any(AbortSignal));
  expect(global.remote).not.toHaveBeenCalled();
  await click(rowButton(global.host, 'unknown'));
  expect(global.host.textContent).toContain(zh.ui['receipt.unknown']);
  expect(global.open).not.toHaveBeenCalled();
  await click(button(global.host, `‹ ${zh.ui['workReview.back']}`));
  expect(getCount(global.host)).toBe('2');
  expect(global.host.textContent).toContain(zh.ui['workReview.summaryCounts'].replace('{count}', '2').replace('{groups}', '1').replace('{reports}', '2'));
  await global.answer(); await local.answer();
  expect(getCount(global.host)).toBe('1');
  expect(getCount(local.host)).toBe('1');
  global.loadGroups.mockRejectedValueOnce(new Error('offline'));
  await global.refreshGroups();
  expect(getCount(global.host)).toBeUndefined();
  expect(global.host.textContent).toContain(zh.ui['workReview.partial']);
  expect(global.host.querySelector('[data-directory-pending-group]')).toBeNull();
  expect(ids(global.host)).toEqual(['unknown']);
  expect(getCount(local.host)).toBe('1');
  await click(button(global.host, zh.ui['actions.retry']));
  expect(getCount(global.host)).toBe('1');
  expect(global.host.textContent).toContain(zh.ui['workReview.summaryCounts'].replace('{count}', '1').replace('{groups}', '1').replace('{reports}', '2'));
  global.loadGroups.mockResolvedValueOnce({ groups: [{ ...queue, exportPendingCount: undefined }] });
  await global.refreshGroups();
  expect(getCount(global.host)).toBeUndefined();
  expect(global.host.textContent).toContain(zh.ui['workReview.queue']);
  expect(global.host.textContent).not.toContain(zh.ui['workReview.empty']);
});

it('orders approval, reply, unknown, review, running, waiting and history in overview, with history folded initially', async () => {
  const waiting: PendingWorkRow = { ...question, id: 'wait', section: 'waiting', kind: 'tracking', condition: 'tracking' };
  const review: PendingWorkRow = { ...question, id: 'review', kind: 'review', condition: 'failed', reason: undefined };
  const f = await mountReview('overview', [waiting, review, completed, receipt('run', 'accepted'),
    unknown, question, receipt('approve', 'review')], { native: 'pending', locale: en });
  expect(getCount(f.host)).toBe('5');
  expect(ids(f.host)).toEqual(['approve', 'main', 'input', 'unknown', 'review', 'run', 'wait']);
  expect(f.host.querySelectorAll('select')).toHaveLength(0);
  const recent = requireValue(f.host.querySelector<HTMLButtonElement>('[data-work-section="recent"] > button'));
  expect(recent.getAttribute('aria-expanded')).toBe('false');
  await click(recent);
  expect(ids(f.host).at(-1)).toBe('done');
  await click(rowButton(f.host, 'done'));
  expect(f.host.textContent).toContain(en.ui['receipt.noEvidence']);
  expect(f.open).not.toHaveBeenCalled();
  await click(button(f.host, en.ui['workReview.locate']));
  expect(f.open).toHaveBeenCalledExactlyOnceWith(completed, false, expect.any(AbortSignal));
  await click(button(f.host, `‹ ${en.ui['workReview.back']}`));
  expect(document.activeElement).toBe(rowButton(f.host, 'done'));
  await click(button(f.host, `${en.ui['workReview.focus']} ›`));
  expect(f.onShowAll).toHaveBeenCalledOnce();
});

it('keeps the unfiltered count, selected filters, keyboard focus and scroll position when leaving task details', async () => {
  const f = await mountReview('tasks', [question, unknown, completed, receipt('approve', 'review'),
    receipt('running', 'running', { chat: true })], { more: true });
  const state = () => requireValue(f.host.querySelector<HTMLSelectElement>(`select[aria-label="${f.ui['workReview.any']}"]`));
  const source = () => requireValue(f.host.querySelector<HTMLSelectElement>(`select[aria-label="${f.ui['workReview.source']}"]`));
  await fill(state(), 'pending'); await fill(source(), 'dispatch');
  expect(getCount(f.host)).toBe('3');
  expect(ids(f.host)).toEqual(['approve', 'unknown']);
  f.host.scrollTop = 87;
  await click(rowButton(f.host, 'approve'));
  expect(document.activeElement).toBe(f.host.querySelector('h3'));
  expect(button(f.host, f.ui['workReview.previous']).disabled).toBe(true);
  await click(button(f.host, f.ui['workReview.next']));
  expect(f.host.querySelector('[data-bot-work-detail]')?.getAttribute('data-bot-work-detail')).toBe('unknown');
  expect(button(f.host, f.ui['workReview.next']).disabled).toBe(true);
  f.host.scrollTop = 0;
  await act(async () => { requireValue(document.activeElement).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' })); });
  expect(f.host.scrollTop).toBe(87);
  expect(document.activeElement).toBe(rowButton(f.host, 'approve'));
  expect(state().value).toBe('pending');
  expect(source().value).toBe('dispatch');
  await fill(source(), 'chat');
  expect(f.host.textContent).toContain(f.ui['workReview.filtered']);
  expect(getCount(f.host)).toBe('3');
  await click(button(f.host, f.ui['workReview.moreHistory']));
  expect(f.more).toHaveBeenCalledOnce();
  expect(f.open).not.toHaveBeenCalled();
});

it('offers a session fallback for historical chat and removes withdrawn details after failed navigation', async () => {
  const old = receipt('old', 'stopped', { chat: true, messageId: undefined, historical: true });
  const f = await mountReview('tasks', [old]);
  await click(rowButton(f.host, 'old'));
  expect(f.host.textContent).toContain(f.ui['workReview.old']);
  expect(f.host.textContent).toContain(f.ui['workReview.noAnchor']);
  expect(f.host.textContent).toContain(f.ui['receipt.interrupted']);
  f.open.mockRejectedValueOnce(new Error('denied'));
  await click(button(f.host, f.ui['workReview.fallback']));
  expect(f.host.querySelector('[role="alert"]')?.textContent).toContain(f.ui['workReview.changed']);
  await f.update({ rows: [] });
  expect(f.host.querySelector('[data-bot-work-locate]')).toBeNull();
  expect(f.host.textContent).not.toContain('Codex');
  expect(f.host.textContent).not.toContain('denied');
  await click(button(f.host, `‹ ${f.ui['workReview.back']}`));
  expect(f.host.textContent).toContain(f.ui['workReview.emptyTasks']);
});

it('never displays zero or an empty state when native status cannot be read', async () => {
  const f = await mountReview('global', [], { native: 'missing' });
  expect(getCount(f.host)).toBeUndefined();
  expect(f.host.textContent).toContain(f.ui['workReview.native']);
  expect(f.host.textContent).toContain(f.ui['workReview.partial']);
  expect(f.host.textContent).not.toContain(f.ui['workReview.empty']);
});

it('shows five and six items in full, folds seven, and keeps approvals visible', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => ({ ...question, id: `q${i}` }));
  const f = await mountReview('overview', rows.slice(0, 5));
  expect(ids(f.host)).toHaveLength(5);
  await f.update({ rows: rows.slice(0, 6) });
  expect(ids(f.host)).toHaveLength(6);
  await f.update({ rows });
  expect(ids(f.host)).toHaveLength(5);
  expect(getCount(f.host)).toBe('7');
  await click(button(f.host, f.ui['workReview.more']));
  expect(ids(f.host)).toHaveLength(7);
  await click(button(f.host, f.ui['workReview.less']));
  const approvals = Array.from({ length: 6 }, (_, i) => receipt(`p${i}`, 'review'));
  await f.update({ rows: [...rows, ...approvals] });
  expect(ids(f.host)).toEqual(approvals.map(r => r.id));
});

it('keeps the focused overview row visible when a refresh moves it past the fold and when returning from its details', async () => {
  const rows = Array.from({ length: 6 }, (_, i) => ({ ...question, id: `q${i}` }));
  const f = await mountReview('overview', rows);
  const focused = rowButton(f.host, 'q5');
  await act(async () => focused.focus());
  expect(document.activeElement).toBe(focused);
  await f.update({ rows: [receipt('approval', 'review'), ...rows] });
  expect(ids(f.host)).toContain('approval');
  expect(ids(f.host)).toContain('q5');
  expect(document.activeElement).toBe(focused);
  await click(focused);
  expect(f.host.textContent).toContain(question.reason);
  await click(button(f.host, `‹ ${f.ui['workReview.back']}`));
  expect(ids(f.host)).toContain('q5');
  expect(document.activeElement).toBe(rowButton(f.host, 'q5'));
});

it('counts a ticket with two blockers once and includes the secondary reason in its details', async () => {
  const origin = { kind: 'work', ticketId: 'build', assignmentId: 'build-1' } as const;
  const primary: PendingWorkRow = { ...user, id: 'build-1', title: 'Build', source: 'work', origin,
    section: 'pending', workState: 'unknown', kind: 'unknown' };
  const secondary: PendingWorkRow = { ...user, id: 'build-failed', title: 'Build follow-up', source: 'follow', origin,
    section: 'pending', condition: 'failed', kind: 'review' };
  const f = await mountReview('overview', [secondary, primary]);
  expect(getCount(f.host)).toBe('1');
  expect(ids(f.host)).toEqual([primary.id]);
  await click(rowButton(f.host, primary.id));
  expect(f.host.textContent).toContain(f.ui['workReview.unknown']);
  expect(f.host.textContent).toContain(f.ui['workReview.blocked']);
  expect(f.host.textContent).toContain(f.ui['workReview.failed']);
  expect(f.open).not.toHaveBeenCalled();
});
