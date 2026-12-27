// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import { createGroupActions } from '../../src/client/groups-state.js';
import type { BotCatalog } from '../../src/client/state.js';
import { WorkspaceGroupComposer, WorkspaceMessage } from '../../src/client/workspace-group.js';
import { groupKey, type GroupView } from '../../src/shared/groups.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import { bots, summary, view } from './group-fixture.js';
import { button, click } from './helpers.js';

const t = ((name: keyof typeof en.ui) => en.ui[name]) as PropsLocale<'dsh-bot'>['t'];
const snapshot = { entries: bots.map(bot => ({ bot })), loading: false, loaded: true, pollIntervalMs: 5000 };
const botCatalog: BotCatalog = {
  getSnapshot: () => snapshot, subscribe: () => () => {}, observe: () => () => {},
  refresh: async () => {}, setPollIntervalMs() {}, dispose() {},
};
const ok = <T,>(value: T) => ({ ok: true as const, value });

function fixture() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context(), element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const list = vi.fn<GroupMethods['list']>(async () => ok([]));
  const send = vi.fn<GroupMethods['send']>();
  const historyPage = vi.fn<GroupMethods['historyPage']>(async (_, query) => ok({
    view: { ...view(), messages: [], latest: { seq: 1, at: 1 } },
    throughSeq: query.scope === 'route' ? 1 : query.throughSeq ?? 1,
  }));
  ctx.provide('remote.dshBot.groups', { list, send, historyPage } as unknown as GroupMethods);
  const actions = createGroupActions(ctx, {});
  const render = (sessionId: string) => act(async () => root.render(
    <WorkspaceGroupComposer actions={actions} matched={{ sessionId }} bots={botCatalog} onOpenSession={async () => {}} t={t} />,
  ));
  const pending = () => {
    let release!: (rows: ReturnType<typeof summary>[]) => void;
    list.mockImplementationOnce(() => new Promise(resolve => { release = rows => resolve(ok(rows)); }));
    return (rows: ReturnType<typeof summary>[]) => act(async () => release(rows));
  };
  return { ctx, element, root, render, pending, actions, list, send, historyPage,
    async close() { await act(async () => root.unmount()); element.remove(); await ctx.fiber.dispose(); } };
}

it('waits for the new root even if the directory already loaded, then opens its draft without replay', async () => {
  const f = fixture(), sessionId = summary().group.rootSessionId;
  const unsubscribe = f.actions.catalog.subscribe(() => {});
  try {
    await f.actions.catalog.refresh();
    const complete = f.pending();
    f.actions.patchDraft(sessionId, draft => ({ ...draft, text: 'Unsent' }));
    await f.render(sessionId);
    expect(f.element.querySelector('[role="status"]')?.textContent).toBe(t('groups.loading'));
    expect(f.element.textContent).not.toContain(t('groups.restoreHint'));
    expect(f.element.textContent).not.toContain(t('groups.reloadGroup'));
    expect(f.element.querySelector('textarea')?.disabled).toBe(true);
    expect(f.historyPage).not.toHaveBeenCalled();
    await complete([summary()]);
    expect(f.element.querySelector('textarea')?.value).toBe('Unsent');
    expect(f.historyPage).toHaveBeenCalledWith(groupKey(view().group), { scope: 'messages', limit: 100 });
    expect(f.send).not.toHaveBeenCalled();
  } finally { unsubscribe(); await f.close(); }
});

it('ignores a late directory after switching roots and offers retry on an unchanged empty result', async () => {
  const f = fixture(), sessionId = summary().group.rootSessionId;
  const unsubscribe = f.actions.catalog.subscribe(() => {});
  try {
    await f.actions.catalog.refresh();
    const first = f.pending();
    await f.render('group-root-previous');
    const next = f.pending();
    await f.render(sessionId);
    await first([summary()]);
    expect(f.element.textContent).toContain(t('groups.loading'));
    expect(f.historyPage).not.toHaveBeenCalled();
    await next([]);
    expect(f.element.textContent).toContain(t('groups.loading'));
    f.list.mockResolvedValueOnce(ok([summary()]));
    await click(button(f.element, t('groups.reloadGroup')));
    expect(f.element.querySelector('[data-workspace-group-composer]')).toBeTruthy();
    expect(f.send).not.toHaveBeenCalled();
  } finally { unsubscribe(); await f.close(); }
});

it('isolates paged quotes when a native chat row is reused with the same message IDs in another group', async () => {
  const f = fixture();
  const render = (row: GroupView) => act(async () => f.root.render(
    <WorkspaceMessage actions={f.actions} t={t} sessionId={row.group.rootSessionId} onOpenSession={async () => {}}
      node={{ data: { group: groupKey(row.group), message: {
        id: 'reply', seq: 2, turnId: 'turn', text: 'Response', at: 2, authorKind: 'user', replyTo: 'original',
      } } } as never} />,
  ));
  const first = view(), next = view();
  next.group = { ...next.group, id: 'group:two', rootSessionId: 'group-root-two' };
  next.members = next.members.map(row => ({ ...row, group: groupKey(next.group) }));
  let finish!: () => void;
  f.historyPage.mockImplementation(async (key, query) => {
    const page = key.groupId === first.group.id ? first : next;
    if (page === next && query.scope === 'message') await new Promise<void>(resolve => { finish = resolve; });
    return ok({ throughSeq: 2, view: { ...page, latest: { seq: 2, at: 2 }, messages: query.scope === 'message' ? [
      { id: 'original', turnId: 'prior', at: 1, seq: 1, text: page === first ? 'First quote' : 'Second quote', authorKind: 'user' },
    ] : [] } });
  });
  try {
    await render(first);
    expect(f.element.querySelector('blockquote')?.textContent).toContain('First quote');
    await render(next);
    expect(f.element.textContent).not.toContain('First quote');
    expect(f.element.textContent).toContain(t('groups.quoteLoading'));
    await act(async () => finish());
    expect(f.element.querySelector('blockquote')?.textContent).toContain('Second quote');
  } finally { await f.close(); }
});

it('recovers a late Remote then a temporarily empty directory, preserving the unsent draft', async () => {
  vi.useFakeTimers();
  const f = fixture(), id = summary().group.rootSessionId;
  try {
    f.list.mockRejectedValueOnce(Object.assign(Error(), { code: 'gateway/service-unavailable' }))
      .mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([summary()]));
    f.actions.patchDraft(id, draft => ({ ...draft, text: 'Still local' }));
    await f.render(id);
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.element.textContent).not.toContain(t('groups.restoreHint'));
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(f.list).toHaveBeenCalledTimes(2);
    expect(f.element.textContent).not.toContain(t('groups.restoreHint'));
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(f.list).toHaveBeenCalledTimes(3);
    expect(f.element.querySelector('textarea')?.value).toBe('Still local');
    expect(f.historyPage.mock.calls.map(([, q]) => q.scope)).toEqual(['messages', 'activity']);
    expect(f.send).not.toHaveBeenCalled();
  } finally { await f.close(); vi.useRealTimers(); }
});

it('recovers a delayed message read without refreshing the directory or sending', async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    f.list.mockResolvedValue(ok([summary()]));
    f.historyPage.mockRejectedValueOnce(Object.assign(Error(), { code: 'gateway/context-unavailable' }));
    await f.render(summary().group.rootSessionId);
    expect(f.historyPage).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(f.historyPage.mock.calls.map(([, q]) => q.scope)).toEqual(['messages', 'messages', 'activity']);
    expect(f.element.querySelector('[data-workspace-group-composer]')).toBeTruthy();
    expect(f.list).toHaveBeenCalledTimes(1);
    expect(f.send).not.toHaveBeenCalled();
  } finally { await f.close(); vi.useRealTimers(); }
});

it.each([
  ['dsh-bot/approval-denied', 1, 'groups.restoreHint'],
  ['gateway/definition-unavailable', 2, 'errors.restartRequired'],
  ['gateway/service-unavailable', 3, 'groups.restoreHint'],
  ['', 3, 'groups.restoreHint'],
] as const)('bounds recovery before regular polling for %s and cancels on unmount', async (code, attempts, hint) => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    if (code) f.list.mockRejectedValue(Object.assign(Error(), { code }));
    await f.render(summary().group.rootSessionId);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await act(() => vi.advanceTimersByTimeAsync(3950));
    expect(f.list).toHaveBeenCalledTimes(attempts);
    expect(f.element.textContent).toContain(t(hint));
    expect(f.send).not.toHaveBeenCalled();
  } finally { await f.close(); vi.useRealTimers(); }
});

it('drops a scheduled retry when changing the native group root', async () => {
  vi.useFakeTimers();
  const f = fixture();
  try {
    f.list.mockResolvedValueOnce(ok([])).mockResolvedValueOnce(ok([summary()]));
    await f.render('group-root-before');
    await f.render(summary().group.rootSessionId);
    await act(() => vi.advanceTimersByTimeAsync(3950));
    expect(f.list).toHaveBeenCalledTimes(2);
    expect(f.element.querySelector('[data-workspace-group-composer]')).toBeTruthy();
    expect(f.send).not.toHaveBeenCalled();
  } finally { await f.close(); vi.useRealTimers(); }
});

it('does not request message pages while the native root is mounting ahead of the group directory', async () => {
  vi.useFakeTimers();
  const f = fixture();
  const status = vi.fn().mockResolvedValueOnce(ok({ state: 'starting' })).mockResolvedValue(ok({ state: 'ready' }));
  f.ctx.provide('remote.dshBot.automation', { status } as unknown as import('../../src/shared/automation-contract.js').AutomationRemoteMethods<'dshBot.automation'>);
  const viewLease = f.actions.messageView(groupKey(summary().group)).subscribe(() => {});
  try {
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(f.historyPage).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(f.historyPage.mock.calls.map(([, q]) => q.scope)).toEqual(['messages', 'activity']);
    expect(f.send).not.toHaveBeenCalled();
  } finally { viewLease(); await f.close(); vi.useRealTimers(); }
});

it('rechecks a pre-mounted missing page once the restored directory actually confirms this root', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.historyPage.mockRejectedValueOnce(Object.assign(Error(), { code: 'dsh-bot/not-found' }));
  f.list.mockResolvedValue(ok([summary()]));
  const release = f.actions.messageView(groupKey(summary().group)).subscribe(() => {});
  try {
    await act(() => vi.advanceTimersByTimeAsync(1));
    await f.render(summary().group.rootSessionId);
    expect(f.element.textContent).not.toContain(t('groups.restoreHint'));
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(f.element.querySelector('[data-workspace-group-composer]')).toBeTruthy();
    expect(f.historyPage.mock.calls.map(([, q]) => q.scope)).toEqual(['messages', 'messages', 'activity']);
    expect(f.send).not.toHaveBeenCalled();
  } finally { release(); await f.close(); vi.useRealTimers(); }
});
