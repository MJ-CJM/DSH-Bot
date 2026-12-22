// @vitest-environment jsdom
import { act } from 'react';
import { Context } from '@deepseek-ai/cordis';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sortBotEntries, sortGroupCandidateEntries } from '../../src/client/activity-view.js';
import type { BotsPageInjected } from '../../src/client/pages/bots-page-types.js';
import { createBotCatalog } from '../../src/client/state.js';
import type { BotStatus } from '../../src/shared/remote-contract.js';
import type { BotRecord } from '../../src/shared/schema.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { bot, button, click, mountClient } from './helpers.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ok = <T,>(value: T): RemoteResult<T> => ({ ok: true, value });
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const entryOf = (record: BotRecord) => ({
  bot: record,
  status: { id: record.id, presetId: `bot-${record.id}`, preset: { state: 'ok' as const } },
});

describe('multi-subscriber Bot catalog refresh', () => {
  it('refreshes for a newly mounted polling view even while another poller remains active, while co-mounting subscribers share one read', async () => {
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    let records: BotRecord[] = [{ ...bot({ id: 'old-bot', name: 'Old Bot' }), createdAt: 100, updatedAt: 100 }];
    const list = vi.fn(async (): Promise<RemoteResult<BotRecord[]>> => ok(records));
    const status = vi.fn(async (): Promise<RemoteResult<BotStatus[]>> =>
      ok(records.map((item) => ({ id: item.id, presetId: `bot-${item.id}`, preset: { state: 'ok' } }))),
    );
    ctx.provide('remote.dshBot', {
      list,
      status,
      catalogInfo: vi.fn(async () => ok({ presetIdPrefix: 'bot-' })),
    });

    const catalog = createBotCatalog(ctx, { pollIntervalMs: 60_000 });
    // Two co-mounting sidebar rows share the single initial read.
    const sidebarRow1 = catalog.subscribe(() => {});
    const sidebarRow2 = catalog.subscribe(() => {});
    await settle();
    expect(list).toHaveBeenCalledTimes(1);
    expect(catalog.getSnapshot().entries.map((entry) => entry.bot.id)).toEqual(['old-bot']);

    // Host commits a newly created Bot (whose auto-onboarding later fails, so no activity push arrives).
    records = [
      ...records,
      { ...bot({ id: 'fresh-bot', name: '真实测试-新成员' }), createdAt: 500, updatedAt: 500 },
    ];

    // Passive observer (e.g. conversation header badge) does not trigger a background fetch while pollers exist.
    const badge = catalog.observe(() => {});
    await settle();
    expect(list).toHaveBeenCalledTimes(1);

    // Returning to BotsPage mounts a new polling subscriber while sidebar rows remain mounted.
    const botsPage = catalog.subscribe(() => {});
    await settle();
    expect(list).toHaveBeenCalledTimes(2);
    expect(catalog.getSnapshot().entries.map((entry) => entry.bot.id)).toEqual(['old-bot', 'fresh-bot']);

    botsPage();
    badge();
    sidebarRow2();
    sidebarRow1();
  });
});

describe('group member candidate ordering vs sortBotEntries', () => {
  it('places a newly created custom Bot with failed onboarding (no activity) at the top of group candidates without breaking sortBotEntries', () => {
    const codex = { ...bot({ id: 'real-codex', name: '真实测试-Codex' }), createdAt: 100, updatedAt: 100 };
    const review = { ...bot({ id: 'real-review', name: '真实测试-复核' }), createdAt: 200, updatedAt: 200 };
    const chief: BotRecord = { ...bot({ id: 'chief', name: '总管' }), builtinRole: 'chief', createdAt: 300, updatedAt: 300 };
    const oldInactive = { ...bot({ id: 'alpha-idle', name: '测试-早期' }), createdAt: 150, updatedAt: 150 };
    const newlyFailed = { ...bot({ id: 'real-new', name: '真实测试-开场失败' }), createdAt: 2000, updatedAt: 2000 };
    const entries = [chief, codex, review, oldInactive, newlyFailed].map(entryOf);
    const activities = [
      { botId: 'real-codex', lastActivityAt: 1000, unreadCount: 0 },
      { botId: 'real-review', lastActivityAt: 900, unreadCount: 0 },
    ];

    // Existing sortBotEntries contract keeps zero-activity Bots after active ones, so newly created
    // Bots whose onboarding failed sink behind active Bots and earlier-collating inactive Bots.
    expect(sortBotEntries(entries, activities, 'zh-CN').map((e) => e.bot.id)).toEqual([
      'real-codex',
      'real-review',
      'alpha-idle',
      'real-new',
      'chief',
    ]);

    // Group candidate ordering mirrors "My Bots": newly created custom Bots rank by createdAt when no activity exists yet,
    // while built-in Bots without activity stay below active/custom Bots.
    expect(sortGroupCandidateEntries(entries, activities, 'zh-CN').map((e) => e.bot.id)).toEqual([
      'real-new',
      'real-codex',
      'real-review',
      'alpha-idle',
      'chief',
    ]);

    // After a manual message succeeds on the newly created Bot, its activity time keeps it at the top.
    const afterManualChat = [...activities, { botId: 'real-new', lastActivityAt: 5000, unreadCount: 0 }];
    expect(sortGroupCandidateEntries(entries, afterManualChat, 'zh-CN').map((e) => e.bot.id)).toEqual([
      'real-new',
      'real-codex',
      'real-review',
      'alpha-idle',
      'chief',
    ]);
  });
});

describe('New Group member list after failed onboarding & refresh flows', () => {
  it('shows a newly created Bot with failed onboarding at the top of New Group immediately and after manual conversation', async () => {
    const codex = { ...bot({ id: 'real-codex', name: '真实测试-Codex' }), createdAt: 100, updatedAt: 100 };
    const review = { ...bot({ id: 'real-review', name: '真实测试-复核' }), createdAt: 200, updatedAt: 200 };
    const chief: BotRecord = { ...bot({ id: 'chief', name: '总管' }), builtinRole: 'chief', createdAt: 300, updatedAt: 300 };
    const app = await mountClient([chief, codex, review], 'zh', (remote) => {
      remote.data.activities = [
        {
          sessionId: 's-codex',
          botId: 'real-codex',
          botCreatedAt: 100,
          updatedAt: 1000,
          unread: false,
          lastMessage: { role: 'assistant', preview: 'ready', at: 1000 },
        },
        {
          sessionId: 's-review',
          botId: 'real-review',
          botCreatedAt: 200,
          updatedAt: 900,
          unread: false,
          lastMessage: { role: 'assistant', preview: 'ready', at: 900 },
        },
      ];
    });
    cleanups.push(app.dispose);

    // Simulate creating a new Bot whose auto-onboarding fails (429 / model error -> no activity recorded).
    const page = app.main.inject?.() as unknown as BotsPageInjected;
    const operationId = '00000000-0000-4000-8000-000000000042';
    app.remote.methods.createForChat.mockImplementationOnce(async ({ bot: input }) => {
      const created: BotRecord = {
        ...bot({ id: input.id, name: input.name }),
        createdAt: 5000,
        updatedAt: 5000,
      };
      app.remote.data.records = [...app.remote.data.records, created];
      return ok(created);
    });
    app.remote.methods.startOnboarding.mockRejectedValueOnce(new Error('429 rate limited'));

    await act(async () => {
      await page.onCreateForChat?.({ id: 'real-failed-onboard', name: '真实测试-开场失败' }, operationId, 'zh');
      await page.onStartCreated?.('real-failed-onboard', operationId);
    });
    // No activity was recorded because auto-onboarding failed.
    expect(app.remote.data.activities.some((a) => a.botId === 'real-failed-onboard')).toBe(false);

    // Switch to Groups -> New Group.
    await click(button(app.container, zh.ui['groups.title']));
    await click(button(app.container, zh.ui['groups.create']));

    const form = app.container.querySelector('form');
    if (!form) throw new Error('Missing New Group form');
    const labels = [...form.querySelectorAll('fieldset label')].map((node) => node.textContent?.trim() ?? '');
    expect(labels).toEqual(['真实测试-开场失败', '真实测试-Codex', '真实测试-复核', '总管']);
    const firstCheckbox = form.querySelector<HTMLInputElement>('fieldset label input[type="checkbox"]');
    expect(firstCheckbox?.disabled).toBe(false);

    // After manual conversation succeeds, activity is recorded and Bot remains visible and at the top.
    app.remote.data.activities = [
      ...app.remote.data.activities,
      {
        sessionId: 'test-created-session',
        botId: 'real-failed-onboard',
        botCreatedAt: 5000,
        updatedAt: 9000,
        unread: false,
        lastMessage: { role: 'assistant', preview: '你好', at: 9000 },
      },
    ];
    await act(async () => {
      await page.onRefresh();
    });
    const labelsAfterManual = [...form.querySelectorAll('fieldset label')].map((node) => node.textContent?.trim() ?? '');
    expect(labelsAfterManual).toEqual(['真实测试-开场失败', '真实测试-Codex', '真实测试-复核', '总管']);
  });

  it('recovers a stale Bot catalog when remounting BotsPage behind an active sidebar poller and when clicking Refresh on Groups', async () => {
    const codex = { ...bot({ id: 'real-codex', name: '真实测试-Codex' }), createdAt: 100, updatedAt: 100 };
    const app = await mountClient([codex], 'en');
    cleanups.push(app.dispose);

    // Keep an active polling lease from a sidebar session row while BotsPage unmounts (user opened Bot chat).
    const page = app.main.inject?.() as unknown as BotsPageInjected;
    const stopSidebarPoller = page.hooks.catalog.subscribe(() => {});
    cleanups.push(stopSidebarPoller);
    await app.unmountPage();

    // A new Bot exists on Host (e.g. post-create refresh missed / created elsewhere) with failed onboarding (no activity).
    const hiddenBeforeRefresh: BotRecord = {
      ...bot({ id: 'stale-new-bot', name: 'Stale New Bot' }),
      createdAt: 4000,
      updatedAt: 4000,
    };
    app.remote.data.records = [...app.remote.data.records, hiddenBeforeRefresh];
    // Before remounting BotsPage, the shared catalog snapshot is still stale.
    expect(page.hooks.catalog.getSnapshot().entries.map((entry) => entry.bot.id)).toEqual(['real-codex']);

    // Remount BotsPage while sidebar poller is still active -> multi-subscriber refresh fetches the new Bot.
    await app.remountPage();
    await vi.waitFor(() => {
      expect(page.hooks.catalog.getSnapshot().entries.map((entry) => entry.bot.id)).toContain('stale-new-bot');
    });

    // Navigate to Groups tab.
    await click(button(app.container, en.ui['groups.title']));

    // Now add another Bot on Host while staying on Groups tab, and click the Groups Refresh button.
    const addedWhileOnGroups: BotRecord = {
      ...bot({ id: 'refresh-new-bot', name: 'Refresh New Bot' }),
      createdAt: 6000,
      updatedAt: 6000,
    };
    app.remote.data.records = [...app.remote.data.records, addedWhileOnGroups];
    const refreshButton = app.container.querySelector<HTMLButtonElement>(`button[aria-label="${en.ui['bots.refresh']}"]`);
    if (!refreshButton) throw new Error('Missing Groups directory refresh button');
    await click(refreshButton);
    await vi.waitFor(() => {
      expect(page.hooks.catalog.getSnapshot().entries.map((entry) => entry.bot.id)).toContain('refresh-new-bot');
    });

    // Open New Group -> both newly created Bots without activity appear at the top.
    await click(button(app.container, en.ui['groups.create']));
    const form = app.container.querySelector('form');
    if (!form) throw new Error('Missing New Group form');
    const labels = [...form.querySelectorAll('fieldset label')].map((node) => node.textContent?.trim() ?? '');
    expect(labels).toEqual(['Refresh New Bot', 'Stale New Bot', '真实测试-Codex']);
  });

  it('recovers when a post-create refresh transiently failed and user returns to BotsPage -> New Group', async () => {
    const codex = { ...bot({ id: 'real-codex', name: '真实测试-Codex' }), createdAt: 100, updatedAt: 100 };
    const app = await mountClient([codex], 'en');
    cleanups.push(app.dispose);

    const page = app.main.inject?.() as unknown as BotsPageInjected;
    const stopSidebarPoller = page.hooks.catalog.subscribe(() => {});
    cleanups.push(stopSidebarPoller);

    // Host commits new Bot, but post-create catalog refresh fails once transiently, leaving snapshot stale with error.
    const created: BotRecord = { ...bot({ id: 'transient-fail-bot', name: 'Transient Fail Bot' }), createdAt: 7000, updatedAt: 7000 };
    app.remote.data.records = [...app.remote.data.records, created];
    app.remote.methods.list.mockRejectedValueOnce(new Error('temporary read error'));
    await act(async () => {
      await page.onRefresh();
    });
    expect(page.hooks.catalog.getSnapshot().error).toBeDefined();
    expect(page.hooks.catalog.getSnapshot().entries.map((e) => e.bot.id)).toEqual(['real-codex']);

    // Unmount and remount BotsPage while sidebar poller stays active -> BotsPage mount retries errored snapshot.
    await app.unmountPage();
    await app.remountPage();
    await vi.waitFor(() => {
      expect(page.hooks.catalog.getSnapshot().error).toBeUndefined();
      expect(page.hooks.catalog.getSnapshot().entries.map((e) => e.bot.id)).toContain('transient-fail-bot');
    });

    await click(button(app.container, en.ui['groups.title']));
    await click(button(app.container, en.ui['groups.create']));
    const form = app.container.querySelector('form');
    if (!form) throw new Error('Missing New Group form');
    const labels = [...form.querySelectorAll('fieldset label')].map((node) => node.textContent?.trim() ?? '');
    expect(labels).toEqual(['Transient Fail Bot', '真实测试-Codex']);
  });

  it('does not issue overlapping duplicate catalog refreshes when remounting directly onto the Groups tab', async () => {
    const codex = { ...bot({ id: 'real-codex', name: '真实测试-Codex' }), createdAt: 100, updatedAt: 100 };
    const app = await mountClient([codex], 'en');
    cleanups.push(app.dispose);

    const page = app.main.inject?.() as unknown as BotsPageInjected;
    const stopSidebarPoller = page.hooks.catalog.subscribe(() => {});
    cleanups.push(stopSidebarPoller);

    await click(button(app.container, en.ui['groups.title']));
    await app.unmountPage();

    const added: BotRecord = { ...bot({ id: 'remount-group-bot', name: 'Remount Group Bot' }), createdAt: 8000, updatedAt: 8000 };
    app.remote.data.records = [...app.remote.data.records, added];
    app.remote.methods.list.mockClear();

    await app.remountPage();
    await vi.waitFor(() => {
      expect(page.hooks.catalog.getSnapshot().entries.map((entry) => entry.bot.id)).toContain('remount-group-bot');
    });
    expect(app.remote.methods.list).toHaveBeenCalledTimes(1);
  });

  it('does not double-refresh on cold mount with an existing snapshot error, nor refresh again when closing New Group modal', async () => {
    const codex = { ...bot({ id: 'real-codex', name: '真实测试-Codex' }), createdAt: 100, updatedAt: 100 };
    const app = await mountClient([codex], 'en');
    cleanups.push(app.dispose);

    const page = app.main.inject?.() as unknown as BotsPageInjected;
    // Trigger an error while mounted, then unmount completely so there are 0 active subscribers (cold mount next).
    app.remote.methods.list.mockRejectedValueOnce(new Error('transient offline'));
    await act(async () => {
      await page.onRefresh();
    });
    expect(page.hooks.catalog.getSnapshot().error).toBeDefined();
    await app.unmountPage();

    // Cold remount with pre-existing snapshot.error: createBotCatalog's mount refresh runs ONCE; BotsPage must not issue a 2nd overlapping refresh!
    app.remote.methods.list.mockClear();
    await app.remountPage();
    await vi.waitFor(() => {
      expect(page.hooks.catalog.getSnapshot().error).toBeUndefined();
    });
    expect(app.remote.methods.list).toHaveBeenCalledTimes(1);

    // Navigate to Groups -> triggers 1 refresh; entering create-group via pageNavigation -> triggers 1 refresh;
    // leaving creatingGroup while staying on Groups -> 0 extra refresh!
    app.remote.methods.list.mockClear();
    await click(button(app.container, en.ui['groups.title']));
    await vi.waitFor(() => expect(app.remote.methods.list).toHaveBeenCalledTimes(1));

    await act(async () => {
      page.pageNavigation?.open?.('groups', 'group');
    });
    await vi.waitFor(() => expect(app.remote.methods.list).toHaveBeenCalledTimes(2));

    await click(button(app.container, en.ui['groups.title']));
    await new Promise((resolveTimer) => setTimeout(resolveTimer, 20));
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);

    // Clicking "New group" inside GroupsPanel also refreshes the Bot list for the member picker!
    await click(button(app.container, en.ui['groups.create']));
    await vi.waitFor(() => expect(app.remote.methods.list).toHaveBeenCalledTimes(3));

    // Navigating to Settings (management) and returning to Groups refreshes the Bot list again.
    await click(button(app.container, en.ui['chat.settings']));
    await click(button(app.container, en.ui['navigation.returnTo'].replace('{name}', en.ui['groups.title'])));
    await vi.waitFor(() => expect(app.remote.methods.list).toHaveBeenCalledTimes(4));
  });
});
