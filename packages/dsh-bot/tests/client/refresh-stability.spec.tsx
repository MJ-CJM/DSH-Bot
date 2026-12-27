import { openBotChats, openHistory } from './bot-ui-helpers.js';
// @vitest-environment jsdom
import { act } from 'react';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import type { SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotsPageInjected } from '../../src/client/pages/BotsPage.js';
import { DEFAULT_POLL_INTERVAL_MS, MIN_POLL_INTERVAL_MS } from '../../src/client/polling-scheduler.js';
import { readBotsLayout } from '../../scripts/screenshot-support.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { bot, button, click, field, fill, mountClient } from './helpers.js';
import { requireValue } from './test-required.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});
async function mount(language: 'en' | 'zh' = 'en') {
  const app = await mountClient([bot()], language, undefined, {}, undefined, true);
  cleanups.push(app.dispose);
  return app;
}

describe('background refresh across mounted Bot surfaces', () => {
  it('waits for Host startup before the first group list, even with the Bot directory online', async () => {
    vi.useFakeTimers();
    try {
      const app = await mountClient([bot()], 'zh', remote => {
        remote.automation.status.mockResolvedValueOnce({ ok: true, value: { state: 'starting' } });
      });
      cleanups.push(app.dispose);
      expect(app.remote.groups.list).not.toHaveBeenCalled();
      await click(button(app.container, zh.ui['navigation.inbox']));
      expect(app.container.textContent).toContain(zh.ui['workReview.quiet']);
      expect(app.container.textContent).not.toContain(zh.ui['groups.disconnected']);
      expect(app.container.textContent).not.toContain(zh.ui['workReview.queue']);
      expect(app.container.querySelector('[data-work-pending-count]')).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(MIN_POLL_INTERVAL_MS));
      expect(app.remote.groups.list).toHaveBeenCalledTimes(1);
      expect(app.container.textContent).not.toContain(zh.ui['workReview.quiet']);
      expect(app.remote.groups.send).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('does not strand the group directory if the optional startup probe stops responding', async () => {
    vi.useFakeTimers();
    try {
      const app = await mountClient([bot()], 'en', remote => {
        remote.automation.status.mockImplementation(() => new Promise(() => {}));
        remote.groups.list.mockResolvedValue({ ok: false, error: new RemoteError('dsh-bot/approval-denied', 'denied', {}) });
      }, { pollIntervalMs: DEFAULT_POLL_INTERVAL_MS * 2 });
      cleanups.push(app.dispose);
      expect(app.remote.groups.list).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(DEFAULT_POLL_INTERVAL_MS));
      expect(app.remote.groups.list).toHaveBeenCalledTimes(1);
      await click(button(app.container, en.ui['navigation.inbox']));
      expect(app.container.textContent).toContain(en.ui['groups.disconnected']);
      expect(app.remote.groups.send).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('releases a pending startup check on unmount without issuing a late group read', async () => {
    vi.useFakeTimers();
    try {
      const app = await mountClient([bot()], 'en', remote => {
        remote.automation.status.mockResolvedValue({ ok: true, value: { state: 'starting' } });
      });
      await app.dispose();
      await vi.advanceTimersByTimeAsync(DEFAULT_POLL_INTERVAL_MS * 2);
      expect(app.remote.automation.status).toHaveBeenCalledTimes(1);
      expect(app.remote.groups.list).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it('recovers one failed initial group read on the Bots page without replaying a write', async () => {
    const app = await mountClient([bot()], 'zh', remote => {
      remote.groups.list.mockRejectedValueOnce(new Error('Remote not registered'));
    });
    cleanups.push(app.dispose);
    expect(app.remote.groups.list).toHaveBeenCalledTimes(2);
    expect(app.container.textContent).not.toContain(zh.ui['groups.disconnected']);
    expect(app.container.textContent).not.toContain(zh.ui['workReview.queue']);
    await click(button(app.container, zh.ui['navigation.inbox']));
    // The shared mock has no dispatch summary. Its independent error must
    // remain visible until that source actually answers, even after recovery.
    expect(app.container.textContent).toContain(zh.ui['workReview.dispatch']);
    expect(app.container.querySelector('[data-work-pending-count]')).toBeNull();
    const service = requireValue(app.ctx.get('remote.dshBot.capabilities'));
    const read = vi.spyOn(service, 'request').mockResolvedValue({
      ok: true, value: { kind: 'dispatchSummary', coverage: 'ready', revision: 'a'.repeat(64), rows: [], total: 0, pending: 0 },
    });
    await click(button(requireValue(app.container.querySelector<HTMLElement>('[data-bot-work-list]')), zh.ui['actions.retry']));
    expect(read).toHaveBeenCalledWith({ action: 'dispatchSummary' });
    expect(app.remote.groups.list).toHaveBeenCalledTimes(2);
    expect(app.container.textContent).not.toContain(zh.ui['workReview.partial']);
    expect(app.container.querySelector('[data-work-pending-count]')?.getAttribute('data-work-pending-count')).toBe('0');
    expect(app.remote.groups.send).not.toHaveBeenCalled();
    expect(app.remote.groups.create).not.toHaveBeenCalled();
  });

  it('preserves withdrawal evidence when both cold group reads lose their gateway definition', async () => {
    const app = await mountClient([bot()], 'en', remote => {
      remote.groups.list.mockImplementation(async () => ({
        ok: false, error: new RemoteError('gateway/definition-unavailable', 'withdrawn', { endpoint: 'dshBot.groups/list' }),
      }));
    });
    cleanups.push(app.dispose);
    expect(app.remote.groups.list).toHaveBeenCalledTimes(2);
    expect(app.container.querySelector('[data-restart-required]')).not.toBeNull();
    expect(app.container.textContent).not.toContain(en.ui['groups.disconnected']);
    expect(app.remote.groups.send).not.toHaveBeenCalled();
  });

  it('waits for a cold gateway service read without offering retry or an empty count', async () => {
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    const app = await mountClient([bot()], 'en', remote => {
      remote.groups.list.mockResolvedValueOnce({
        ok: false, error: new RemoteError('gateway/service-unavailable', 'starting', { endpoint: 'dshBot.groups/list' }),
      }).mockImplementationOnce(async () => { await ready; return { ok: true, value: [] }; });
    });
    cleanups.push(app.dispose);
    expect(app.remote.groups.list).toHaveBeenCalledTimes(2);
    await click(button(app.container, en.ui['navigation.inbox']));
    expect(app.container.textContent).toContain(en.ui['workReview.quiet']);
    expect(app.container.textContent).not.toContain(en.ui['groups.disconnected']);
    expect(app.container.textContent).not.toContain(en.ui['workReview.queue']);
    expect(app.container.querySelector('[data-work-pending-count]')).toBeNull();
    await act(async () => release());
    expect(app.container.textContent).not.toContain(en.ui['workReview.quiet']);
    expect(app.remote.groups.list).toHaveBeenCalledTimes(2);
    expect(app.remote.groups.send).not.toHaveBeenCalled();
  });

  it('leaves repeated startup failures actionable and skips automatic recovery for denied reads', async () => {
    for (const [code, attempts] of [['dsh-bot/unavailable', 2], ['dsh-bot/approval-denied', 1]] as const) {
      const app = await mountClient([bot()], 'en', remote => {
        remote.groups.list.mockImplementation(async () => ({ ok: false, error: new RemoteError(code, 'failed', {}) }));
      });
      cleanups.push(app.dispose);
      expect(app.remote.groups.list).toHaveBeenCalledTimes(attempts);
      await click(button(app.container, en.ui['navigation.inbox']));
      expect(app.container.textContent).toContain(en.ui['groups.disconnected']);
      expect(app.container.querySelector('[data-work-pending-count]')).toBeNull();
      app.remote.groups.list.mockResolvedValueOnce({ ok: true, value: [] });
      await click(button(requireValue(app.container.querySelector<HTMLElement>('[data-bot-work-list]')), en.ui['actions.retry']));
      expect(app.remote.groups.list).toHaveBeenCalledTimes(attempts + 1);
      expect(app.container.textContent).not.toContain(en.ui['groups.disconnected']);
    }
  });

  it.each(['en', 'zh'] as const)('waits for the independent initial native session list, then retains history nodes/attributes on equal refresh (%s)', async (language) => {
    const copy = language === 'zh' ? zh.ui : en.ui;
    const sessions = ['old', 'new'].map((id, index) => ({ id, title: `Conversation ${id}`, running: false,
      blank: false, updatedAt: Date.now() - (2 - index) * 1000, retainedBy: {},
      projectionValues: { agentPreset: 'host-selected/alpha-bot' } }) as unknown as SessionSummary);
    const app = await mountClient([bot()], language, (remote) => {
      remote.data.activities = sessions.map((session) => ({ sessionId: session.id, botId: 'alpha-bot', title: session.title,
        updatedAt: session.updatedAt, unread: true, lastMessage: { role: 'assistant', preview: 'Mock reply', at: session.updatedAt } }));
    }, {}, undefined, false, { phase: 'pending' });
    cleanups.push(app.dispose);
    await openHistory(app, language);
    // This is the old script's race: Bot preview + detail already exist while
    // the native list's first response has not arrived. No row lost its ID.
    expect(app.container.querySelector('li > [data-bot-id]')?.textContent).toContain('Alpha Bot');
    expect(readBotsLayout()).toMatchObject({ detailBotId: 'alpha-bot', sessionIds: [], detailStatuses: [copy['activity.loading']] });
    const actions = app.main.inject?.() as unknown as BotsPageInjected;
    await act(async () => actions.onRefresh());
    expect(readBotsLayout().sessionIds).toEqual([]);
    await app.setSessions({ phase: 'ready', ids: sessions.map((session) => session.id),
      byId: Object.fromEntries(sessions.map((session) => [session.id, session])) });
    expect(readBotsLayout()).toMatchObject({ sessionIds: ['new'], detailStatuses: [] });
    const rows = [...app.container.querySelectorAll('[data-bot-detail] [data-session-id]')];
    const commits = app.renderCount();
    const mutations: MutationRecord[] = [];
    const observer = new MutationObserver((records) => mutations.push(...records));
    observer.observe(app.container, { childList: true, subtree: true, attributes: true, characterData: true });
    try {
      await act(async () => actions.onRefresh());
      await act(async () => actions.onRefresh());
      expect(app.renderCount()).toBe(commits);
      expect(readBotsLayout()).toMatchObject({ sessionIds: ['new'], detailStatuses: [] });
      const nextRows = [...app.container.querySelectorAll('[data-bot-detail] [data-session-id]')];
      nextRows.forEach((row, index) => { expect(row).toBe(rows[index]); });
      expect([...mutations, ...observer.takeRecords()]).toEqual([]);
    } finally { observer.disconnect(); }
  });

  it('does not commit another render, replace DOM, toggle loading or lose focus/scroll/expansion on equal refreshes', async () => {
    const app = await mount();
    const right = await app.mountRightTab();
    const sidebar = await app.mountSidebar();
    await openBotChats(sidebar);
    const toggle = sidebar.querySelector<HTMLButtonElement>('[aria-expanded][aria-label^="Toggle"]')
      ?? sidebar.querySelector<HTMLButtonElement>('section[data-bot-id] button[aria-expanded]');
    if (!toggle) throw new Error('Missing Bot group');
    await click(toggle);
    const list = right.querySelector<HTMLElement>('[role="listbox"]');
    if (!list) throw new Error('Missing right list');
    list.scrollTop = 71;
    list.focus();
    const roots = [app.container, right, sidebar];
    const nodes = roots.map((root) => [...root.querySelectorAll('*')]);
    const html = roots.map((root) => root.innerHTML);
    const entries = [app.main, app.core.entries('sidebar.footer.action')[0], app.core.entries('sidebar.right.pane.tab')[0]];
    const counts = entries.map((entry) => entry ? app.renderCount(entry) : 0);
    const actions = app.main.inject?.() as unknown as BotsPageInjected;
    let resolve!: () => void;
    const load = app.remote.methods.list.getMockImplementation();
    if (!load) throw new Error('Missing list');
    app.remote.methods.list.mockImplementationOnce(async () => { await new Promise<void>((done) => { resolve = done; }); return load(); });
    let pending!: Promise<void>;
    await act(async () => { pending = actions.onRefresh(); });
    expect(roots.map((root) => root.innerHTML)).toEqual(html);
    await act(async () => { resolve(); await pending; });
    await act(async () => { await actions.onRefresh(); });
    expect(entries.map((entry) => entry ? app.renderCount(entry) : 0)).toEqual(counts);
    expect(roots.map((root) => root.innerHTML)).toEqual(html);
    roots.forEach((root, index) => {
      const next = [...root.querySelectorAll('*')];
      expect(next.length).toBe(nodes[index]?.length);
      next.forEach((node, offset) => { expect(node).toBe(nodes[index]?.[offset]); });
    });
    expect(document.activeElement).toBe(list);
    expect(list.scrollTop).toBe(71);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it.each(['en', 'zh'] as const)('keeps old rows through inline errors and removes the error on recovery in %s', async (language) => {
    const app = await mount(language);
    const copy = language === 'zh' ? zh.ui : en.ui;
    const actions = app.main.inject?.() as unknown as BotsPageInjected;
    const row = app.container.querySelector('li > [data-bot-id="alpha-bot"]');
    expect(app.container.querySelector('[data-bot-detail]')).toBeNull();
    app.remote.methods.list.mockResolvedValueOnce({ ok: false, error: new RemoteError('store/unavailable', '', {}) });
    await act(async () => actions.onRefresh());
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain(copy['errors.load']);
    expect(app.container.querySelector('li > [data-bot-id="alpha-bot"]')).toBe(row);
    await act(async () => actions.onRefresh());
    expect(app.container.querySelector('[role="alert"]')).toBeNull();
    expect(app.container.querySelector('li > [data-bot-id="alpha-bot"]')).toBe(row);
    expect(app.container.querySelector('[data-bot-detail] header [role="status"]')).toBeNull();
  });

  const withdrawn = (endpoint: string) => ({ ok: false as const, error: new RemoteError('gateway/definition-unavailable',
    `typert gateway: ${endpoint}: its strict definition was withdrawn and SRC fallback is forbidden`, { endpoint }) });
  const notices = (root: ParentNode) => [...root.querySelectorAll('[role="alert"]')];

  it.each(['en', 'zh'] as const)('treats one withdrawn read as passing and recovers on its own (%s)', async (language) => {
    // An in-process plugin reload withdraws and re-registers the definitions between two reads (#86 review).
    const app = await mount(language);
    const copy = language === 'zh' ? zh.ui : en.ui;
    const actions = app.main.inject?.() as unknown as BotsPageInjected;
    const right = await app.mountRightTab();
    const sidebar = await app.mountSidebar();
    await openBotChats(sidebar, language);
    app.remote.methods.list.mockResolvedValueOnce(withdrawn('dshBot/list'));
    await act(async () => actions.onRefresh());
    for (const root of [app.container, right, sidebar]) {
      expect(root.querySelector('[data-restart-required]')).toBeNull();
      expect(root.textContent).not.toContain(copy['errors.restartRequired']);
    }
    expect(notices(app.container)[0]?.textContent).toContain(copy['errors.load']);
    await act(async () => actions.onRefresh());
    for (const root of [app.container, right, sidebar]) expect(notices(root)).toEqual([]);
  });

  it.each(['en', 'zh'] as const)('asks for a restart once the withdrawal lasts, keeps drafts readable and pauses saving (%s)', async (language) => {
    const app = await mount(language);
    const copy = language === 'zh' ? zh.ui : en.ui;
    const actions = app.main.inject?.() as unknown as BotsPageInjected;
    const row = app.container.querySelector('li > [data-bot-id="alpha-bot"]');
    await click(button(app.container, copy['bots.create']));
    const dialog = requireValue(app.container.querySelector<HTMLElement>('dialog,[role="dialog"]'));
    await fill(field(dialog, copy['editor.name']), 'Draft Bot');
    const load = requireValue(app.remote.methods.list.getMockImplementation());
    const message = withdrawn('dshBot/list').error.message;
    app.remote.methods.list.mockImplementation(async () => withdrawn('dshBot/list'));
    await act(async () => actions.onRefresh());
    await act(async () => actions.onRefresh());
    const notice = requireValue(app.container.querySelector('[data-bots-page] > div > div > [data-restart-required]'));
    expect(notice.getAttribute('role')).toBe('alert');
    expect(notice.querySelector(':scope > p')?.textContent).toBe(copy['errors.restartRequired']);
    expect(notice.querySelector('summary')?.textContent).toBe(copy['errors.technicalDetails']);
    expect(notice.querySelector('details')?.textContent).toContain('gateway/definition-unavailable');
    expect(notice.querySelector('details')?.textContent).toContain(message);
    // No refresh button: the only controls are the issue report entry.
    expect([...notice.querySelectorAll('button')].filter(control => !control.closest('[data-report-issue]'))).toEqual([]);
    const report = new URL(requireValue(notice.querySelector<HTMLAnchorElement>('[data-report-issue] a')).href).searchParams;
    expect(report.get('title')).toBe('Bug: gateway/definition-unavailable');
    expect(report.get('body')).not.toContain(message);
    expect(app.container.textContent).not.toContain(copy['errors.load']);
    // Nothing is hidden: the list and the open editor stay readable, and the draft can still be copied.
    expect(row?.isConnected && row.closest('[hidden]')).toBeNull();
    const name = field(dialog, copy['editor.name']) as HTMLInputElement;
    expect(name.value).toBe('Draft Bot');
    expect(name.disabled).toBe(false);
    expect(dialog.querySelector('[data-restart-required]')?.textContent).toBe(copy['errors.restartRequired']);
    const save = requireValue(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
    expect(save.disabled).toBe(true);
    await act(async () => { save.form?.requestSubmit(); });
    expect(app.remote.methods.createForChat).not.toHaveBeenCalled();
    app.remote.methods.list.mockImplementation(load);
    await act(async () => actions.onRefresh());
    expect(app.container.querySelector('[data-restart-required]')).toBeNull();
    expect(save.disabled).toBe(false);
    expect((field(dialog, copy['editor.name']) as HTMLInputElement).value).toBe('Draft Bot');
  });

  it.each(['both', 'activity'] as const)('shows one restart notice and no retry in each sidebar when %s reads stay withdrawn', async (which) => {
    const app = await mount();
    const actions = app.main.inject?.() as unknown as BotsPageInjected;
    const right = await app.mountRightTab();
    const sidebar = await app.mountSidebar();
    await openBotChats(sidebar);
    const loads = [app.remote.methods.list, app.remote.methods.activity.list] as const;
    const originals = loads.map((method) => requireValue(method.getMockImplementation()));
    app.remote.methods.activity.list.mockImplementation(async () => withdrawn('dshBot.activity/list'));
    if (which === 'both') app.remote.methods.list.mockImplementation(async () => withdrawn('dshBot/list'));
    await act(async () => actions.onRefresh());
    await act(async () => actions.onRefresh());
    for (const root of [right, sidebar]) {
      const alerts = notices(root);
      expect(alerts.map((alert) => alert.textContent)).toEqual([en.ui['errors.restartRequired']]);
      expect(alerts[0]?.querySelector('button')).toBeNull();
      expect(root.textContent).not.toContain(en.ui['errors.load']);
      expect(root.textContent).not.toContain(en.ui['activity.loadError']);
      expect([...root.querySelectorAll('button')].map((node) => node.textContent?.trim())).not.toContain(en.ui['actions.retry']);
    }
    expect(app.container.querySelector('[data-restart-required]')?.textContent).toContain(en.ui['errors.restartRequired']);
    loads.forEach((method, index) => { method.mockImplementation(originals[index] as never); });
    await act(async () => actions.onRefresh());
    for (const root of [app.container, right, sidebar]) expect(notices(root)).toEqual([]);
  });

  it('asks for a restart on the Groups page when only the group list stays withdrawn, keeping the new-group draft', async () => {
    const app = await mount();
    const actions = app.main.inject?.() as unknown as BotsPageInjected & { groups: { catalog: { refresh(): Promise<void> } } };
    await click(button(app.container, en.ui['groups.title']));
    await click(button(app.container, en.ui['groups.create']));
    await fill(field(app.container, en.ui['groups.name']), 'Unsaved team');
    const load = requireValue(app.remote.groups.list.getMockImplementation());
    app.remote.groups.list.mockImplementation(async () => withdrawn('dshBot.groups/list'));
    await act(async () => actions.groups.catalog.refresh());
    expect(app.container.querySelector('[data-restart-required]')).toBeNull();
    expect(app.container.textContent).toContain(en.ui['groups.disconnected']);
    await act(async () => actions.groups.catalog.refresh());
    expect(app.container.querySelectorAll('[data-bots-page] > div > div > [data-restart-required]')).toHaveLength(1);
    expect(app.container.textContent).not.toContain(en.ui['groups.disconnected']);
    expect([...app.container.querySelectorAll('[role="alert"] button')].filter(control => !control.closest('[data-report-issue]'))).toEqual([]);
    const name = field(app.container, en.ui['groups.name']) as HTMLInputElement;
    expect(name.value).toBe('Unsaved team');
    expect(name.closest('[hidden]')).toBeNull();
    expect(requireValue(name.form?.querySelector<HTMLButtonElement>('button[type="submit"]')).disabled).toBe(true);
    app.remote.groups.list.mockImplementation(load);
    await act(async () => actions.groups.catalog.refresh());
    expect(app.container.querySelector('[data-restart-required]')).toBeNull();
    expect((field(app.container, en.ui['groups.name']) as HTMLInputElement).value).toBe('Unsaved team');
  });

  it('pauses only the writes of the withdrawn service: a withdrawn group list keeps Bot saving, withdrawn activity keeps group creation', async () => {
    const app = await mount();
    const actions = app.main.inject?.() as unknown as BotsPageInjected & { groups: { catalog: { refresh(): Promise<void> } } };
    const groupsLoad = requireValue(app.remote.groups.list.getMockImplementation());
    app.remote.groups.list.mockImplementation(async () => withdrawn('dshBot.groups/list'));
    await act(async () => actions.groups.catalog.refresh());
    await act(async () => actions.groups.catalog.refresh());
    expect(app.container.querySelectorAll('[data-bots-page] > div > div > [data-restart-required]')).toHaveLength(1);
    await click(button(app.container, en.ui['bots.create']));
    const dialog = requireValue(app.container.querySelector<HTMLElement>('dialog,[role="dialog"]'));
    await fill(field(dialog, en.ui['editor.name']), 'Still saved');
    expect(dialog.querySelector('[data-restart-required]')).toBeNull();
    const save = requireValue(dialog.querySelector<HTMLButtonElement>('button[type="submit"]'));
    expect(save.disabled).toBe(false);
    await act(async () => { save.form?.requestSubmit(); });
    await vi.waitFor(() => expect(app.remote.methods.createForChat).toHaveBeenCalledOnce());
    expect(app.remote.methods.createForChat.mock.calls[0]?.[0]).toMatchObject({ bot: { name: 'Still saved' } });
    app.remote.groups.list.mockImplementation(groupsLoad);
    await act(async () => actions.groups.catalog.refresh());

    const activityLoad = requireValue(app.remote.methods.activity.list.getMockImplementation());
    app.remote.methods.activity.list.mockImplementation(async () => withdrawn('dshBot.activity/list'));
    await act(async () => actions.onRefresh());
    await act(async () => actions.onRefresh());
    expect(app.container.querySelector('[data-restart-required]')?.textContent).toContain(en.ui['errors.restartRequired']);
    await click(button(app.container, en.ui['groups.title']));
    await click(button(app.container, en.ui['groups.create']));
    const name = field(app.container, en.ui['groups.name']) as HTMLInputElement;
    expect(name.form?.querySelector('[data-restart-required]')).toBeNull();
    app.remote.methods.activity.list.mockImplementation(activityLoad);
  });

  it('drops the memory-count retry in the delete dialog only once the Bot service is confirmed withdrawn', async () => {
    const app = await mount();
    const actions = app.main.inject?.() as unknown as BotsPageInjected;
    app.remote.methods.memory.removalScope.mockResolvedValue(withdrawn('dshBot.memory/removalScope'));
    await click(button(app.container, `${en.ui['card.more']} Alpha Bot`));
    await click(button(app.container, en.ui['actions.delete']));
    const dialog = requireValue(app.container.querySelector<HTMLElement>('dialog'));
    await vi.waitFor(() => expect(dialog.textContent).toContain(en.ui['delete.countError']));
    // One failed count can be a reload in progress: the retry stays.
    expect(button(dialog, en.ui['actions.retry'])).toBeTruthy();
    const load = requireValue(app.remote.methods.list.getMockImplementation());
    app.remote.methods.list.mockImplementation(async () => withdrawn('dshBot/list'));
    await act(async () => actions.onRefresh());
    await act(async () => actions.onRefresh());
    expect(dialog.querySelector('[data-restart-required]')?.textContent).toBe(en.ui['errors.restartRequired']);
    expect(dialog.textContent).toContain(en.ui['delete.countError']);
    expect([...dialog.querySelectorAll('button')].map(node => node.textContent?.trim())).not.toContain(en.ui['actions.retry']);
    const calls = app.remote.methods.memory.removalScope.mock.calls.length;
    expect(button(dialog, en.ui['actions.delete']).disabled).toBe(true);
    expect(app.remote.methods.memory.removalScope).toHaveBeenCalledTimes(calls);
    app.remote.methods.list.mockImplementation(load);
  });

  it.each(['en', 'zh'] as const)('uses localized new-conversation fallback and omits empty preview in page and dialog (%s)', async (language) => {
    const app = await mount(language);
    await openHistory(app, language);
    const copy = language === 'zh' ? zh.ui : en.ui;
    const session = { id: 'untitled', displayTitle: 'pod_0814', cwd: '/projects/pod_0814', running: false,
      blank: false, updatedAt: Date.now(), retainedBy: {}, projectionValues: { agentPreset: 'host-selected/alpha-bot' } } as unknown as SessionSummary;
    await app.setSessions({ ids: [session.id], byId: { [session.id]: session } });
    const sidebar = await app.mountSidebar();
    await openBotChats(sidebar, language);
    for (const root of [app.container, sidebar]) {
      const row = root.querySelector('[data-session-id="untitled"]');
      expect(row?.textContent).toContain(copy['sidebar.untitled']);
      expect(row?.textContent).not.toContain('pod_0814');
      expect(row?.querySelector('[data-activity-preview]')).toBeNull();
      expect(row?.textContent).not.toContain(copy['activity.noPreview']);
    }
    await app.setSessions({ byId: { [session.id]: { ...session, title: 'Actual renamed conversation' } } });
    expect(app.container.querySelector('[data-session-id="untitled"]')?.textContent).toContain('Actual renamed conversation');
    expect(sidebar.querySelector('[data-session-id="untitled"]')?.textContent).toContain('Actual renamed conversation');
  });
});
