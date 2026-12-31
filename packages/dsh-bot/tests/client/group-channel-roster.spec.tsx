// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { refreshChannelRoutes } from '../../src/client/channel-refresh.js';
import { GroupChannelBadge } from '../../src/client/components/GroupChannelBadge.js';
import { GroupMessageCard } from '../../src/client/components/GroupTimeline.js';
import { view } from './group-fixture.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import type { ChannelMethods } from '../../src/shared/channel-contract.js';
import { required } from '../fixtures/required.js';

const bot = { id: 'iris', createdAt: 1, name: 'Same' };
const link = { bot: { botId: bot.id, botCreatedAt: bot.createdAt }, platform: 'feishu', count: 1,
  name: { zh: '飞书', en: 'Feishu' } };
const strings = (ui: typeof en.ui) => ((key: keyof typeof ui, params?: Record<string, unknown>) =>
  ui[key].replace(/\{(\w+)\}/g, (_, name) => String(params?.[name] ?? name))) as PropsLocale<'dsh-bot'>['t'];

it('resolves a single owner-only catalog for all visible badges, scoped by generation and locale', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context(), element = document.createElement('div'), root = createRoot(element);
  const roster = vi.fn<ChannelMethods['roster']>(async () => ({ ok: true, value: [link] }));
  ctx.provide('remote.dshBot.channels', { roster } as unknown as ChannelMethods);
  const source = required(createGroupActions(ctx, {}).channelRoster);
  const show = (ui: typeof en.ui) => act(async () => root.render(
    [bot, { ...bot, createdAt: 2 }, { ...bot, id: 'river' }].map(person =>
      <div key={person.id + person.createdAt}><GroupChannelBadge bot={person} source={source} t={strings(ui)} /></div>
    )
  ));
  try {
    refreshChannelRoutes();
    expect(roster).not.toHaveBeenCalled();
    await show(en.ui);
    expect(element.firstChild?.textContent).toBe('Linked to Feishu');
    expect(element.querySelectorAll('small')).toHaveLength(1);
    expect(element.querySelector('small')?.title).toContain('Group messages stay here');
    await show(zh.ui);
    await act(async () => refreshChannelRoutes('irrelevant-session'));
    expect(element.textContent).toBe('已绑定飞书');
    expect(roster).toHaveBeenCalledTimes(1);
    roster.mockResolvedValueOnce({ ok: true, value: [{ ...link, count: 2 }, { ...link, platform: 'demo', name: { zh: '演示', en: 'Demo' } }] });
    await act(async () => refreshChannelRoutes());
    expect(element.textContent).toContain('飞书 ×2');
    expect(element.textContent).toContain('演示');
    expect(element.querySelector('small')?.title).toContain('本群消息不会自动同步');
    expect(roster).toHaveBeenCalledTimes(2);
    roster.mockRejectedValueOnce(new Error('private diagnostic'));
    await act(async () => refreshChannelRoutes());
    expect(element.textContent).toBe('');
    await act(async () => source.refresh());
    expect(element.textContent).toBe('已绑定飞书');
    await act(async () => root.render(null));
    expect(source.getSnapshot().rows).toEqual([]);
    refreshChannelRoutes();
    expect(roster).toHaveBeenCalledTimes(4);
    roster.mockResolvedValueOnce({ ok: true, value: [] });
    await show(en.ui);
    expect(element.textContent).toBe('');
    expect(roster).toHaveBeenCalledTimes(5);
  } finally {
    await act(async () => root.unmount());
    await ctx.fiber.dispose();
  }
});

it('ignores a late roster after closing the last picker, including repeated cleanup and absent service', async () => {
  const ctx = new Context();
  const source = required(createGroupActions(ctx, {}).channelRoster);
  try {
    await source.refresh();
    expect(source.getSnapshot()).toMatchObject({ loaded: true, rows: [] });
    let complete!: () => void;
    const pending = new Promise<void>(resolve => { complete = resolve; });
    const roster = vi.fn<ChannelMethods['roster']>(async () => ({ ok: true, value: [] }));
    roster.mockImplementationOnce(async () => { await pending; return { ok: true, value: [link] }; });
    ctx.provide('remote.dshBot.channels', { roster } as unknown as ChannelMethods);
    const stop = source.subscribe(() => {});
    stop();
    stop();
    complete();
    await pending;
    expect(source.getSnapshot().loaded).toBe(false);
    const leave = source.subscribe(() => {});
    refreshChannelRoutes();
    expect(roster).toHaveBeenCalledTimes(3);
    leave();
  } finally {
    await ctx.fiber.dispose();
  }
});

it('shows the current channel only on a member’s own reply and keeps the published author and body unchanged', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context(), element = document.createElement('div'), root = createRoot(element);
  const { members, messages } = view();
  const author = required(members[1]).bot;
  const roster = vi.fn<ChannelMethods['roster']>(async () => ({ ok: true, value: [{ ...link, bot: author }] }));
  ctx.provide('remote.dshBot.channels', { roster } as unknown as ChannelMethods);
  const channelRoster = required(createGroupActions(ctx, {}).channelRoster);
  const base = { ...required(messages[0]), authorKind: 'bot' as const,
    speaker: { ...required(messages[0]?.speaker), bot: author } };
  const render = (extra: Partial<typeof messages[number]> = {}, rows = members) => act(async () => {
    root.render(<GroupMessageCard message={{ ...base, ...extra }} channelRoster={channelRoster} members={rows}
      onReply={() => {}} onOpenSession={async () => {}} onOpenAttachment={async () => {}}
      labels={{ code: { copyLabel: 'Copy', copiedLabel: 'Copied' }, footnotes: 'Footnotes' }} t={strings(en.ui)} />);
  });
  try {
    await render({ guestReply: true });
    expect(element.querySelector('[data-group-linked-channels]')).toBeNull();
    await render({ relayReply: true });
    expect(element.querySelector('[data-group-linked-channels]')).toBeNull();
    await render({ authorKind: 'user' });
    await render({}, members.map(row => ({ ...row, removedAt: 10 })));
    await render({ speaker: { ...base.speaker, bot: { ...author, botCreatedAt: author.botCreatedAt + 1 } } });
    expect(roster).not.toHaveBeenCalled();
    await render();
    expect(element.querySelector('[data-group-linked-channels]')?.textContent).toBe('Linked to Feishu');
    expect(element.querySelector('strong')?.textContent).toBe('Original beta');
    expect(element.textContent).toContain('Historic reply');
    await render({}, []);
    expect(element.querySelector('[data-group-linked-channels]')).toBeNull();
    expect(element.textContent).toContain('Historic reply');
  } finally {
    await act(async () => root.unmount());
    await ctx.fiber.dispose();
  }
});
