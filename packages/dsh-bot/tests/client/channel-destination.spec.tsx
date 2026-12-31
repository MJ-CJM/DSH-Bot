// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { Destination, LocalDestination } from '../../src/client/channel-destination.js';
import { channelDraft } from '../../src/client/channel-draft.js';
import type { SyncInput, SyncRoute, SyncView } from '../../src/shared/channel-chat.js';
import { requireValue } from './test-required.js';

const channel = {
  id: 'a'.repeat(32),
  platform: 'sample',
  name: { zh: '示例平台', en: 'Example' },
  account: 'QA',
};
const dm: SyncRoute = { id: 'a'.repeat(64), kind: 'dm', channel, primary: true };
const group: SyncRoute = { id: 'b'.repeat(64), kind: 'group', channel, primary: false };
const topic: SyncRoute = { id: 'c'.repeat(64), kind: 'topic', channel, primary: false };

async function mount(routes: SyncRoute[], language: 'zh' | 'en' = 'en') {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ui = language === 'zh' ? zh.ui : en.ui;
  const t = ((key: keyof typeof en.ui, args?: { name?: string }) =>
    ui[key].replace('{name}', args?.name ?? '')) as PropsLocale<'dsh-bot'>['t'];
  const call = vi.fn(async (_input: SyncInput): Promise<SyncView> => ({ available: true, routes }));
  const store = channelDraft('test', call, () => false, vi.fn());
  const onSettings = vi.fn();
  const container = document.createElement('main');
  document.body.append(container);
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
    expect(document.querySelector('[data-dsh-bot-style="channel-composer"]')).toBeNull();
  });
  function Bar() {
    const { selected } = useSyncExternalStore(store.subscribe, store.get);
    return (
      <>
        <LocalDestination store={store} t={t} onSettings={onSettings} />
        {selected && <Destination store={store} t={t} onSettings={onSettings} />}
      </>
    );
  }
  const refresh = async (next: SyncRoute[]) => {
    call.mockResolvedValueOnce({ available: true, routes: next });
    await act(() => store.refresh());
  };
  await store.refresh();
  await act(async () => root.render(<Bar />));
  const trigger = () => requireValue(container.querySelector<HTMLButtonElement>('[data-channel-destination]'));
  const choice = (kind: string) =>
    requireValue(container.querySelector<HTMLElement>(`[data-channel-choice="${kind}"]`));
  const click = async (el: HTMLElement) => act(async () => el.click());
  const open = () => click(trigger());
  return { container, ui, store, onSettings, call, refresh, trigger, choice, open, click };
}

it.each(['zh', 'en'] as const)(
  '%s explains each audience and separates the current choice from the saved DM',
  async (language) => {
    const { container, ui, open, choice, trigger, store, call, onSettings, click } = await mount([group, dm], language);
    expect(trigger().getAttribute('aria-label')).toContain(channel.name[language]);
    expect(trigger().textContent).toContain(ui['channels.destination']);
    expect(container.textContent).toContain(ui['channels.shareDM']);
    await open();
    expect(container.querySelector('[data-menu-label]')?.textContent).toBe(`${channel.name[language]} · QA`);
    expect(choice('group').textContent).not.toContain(group.id.slice(-6));
    expect(choice('group').textContent).toContain(ui['channels.shareGroup']);
    expect(choice('dm').getAttribute('aria-current')).toBe('true');
    await click(choice('local'));
    expect(store.get().selected).toBe('');
    expect(container.querySelectorAll('[data-channel-destination]')).toHaveLength(1);
    expect(trigger().getAttribute('aria-expanded')).toBe('false');
    expect(container.textContent).toContain(ui['channels.localHint']);
    await open();
    expect(choice('local').closest('button')?.hasAttribute('data-menu-selected')).toBe(true);
    expect(choice('dm').textContent).toContain(ui['channels.primary']);
    expect(choice('dm').getAttribute('aria-current')).toBe('false');
    await click(requireValue(container.querySelector<HTMLButtonElement>('[data-menu-footer] button')));
    expect(onSettings).toHaveBeenCalledTimes(1);
    expect(store.get().selected).toBe('');
    expect(call.mock.calls.map(([q]) => q.kind)).toEqual(['routes']);
  }
);

it('keeps duplicate audiences distinct, with codes only for actual collisions inside a binding', async () => {
  const next = {
    ...channel,
    id: 'b'.repeat(32),
    name: { zh: '另一平台', en: 'Other' },
    platform: 'other',
    alias: 'Studio',
    shortId: 'abcdef',
  };
  const one = { ...group, name: 'Sam' };
  const two = { ...one, id: `${'d'.repeat(58)}bbbbbb` };
  const other = { ...one, id: 'e'.repeat(64), channel: next };
  const { open, container, trigger, store, click } = await mount([one, two, other, topic]);
  await open();
  const groups = Array.from(container.querySelectorAll<HTMLElement>('[data-channel-choice="group"]'));
  expect(groups.map((x) => x.textContent)).toEqual([
    expect.stringContaining('Reply to Sam · #bbbbbbb'),
    expect.stringContaining('Reply to Sam · #dbbbbbb'),
    expect.stringContaining('Other · Studio · abcdef'),
  ]);
  expect(groups[2]?.textContent).not.toContain('#');
  await click(requireValue(groups[2]));
  expect(store.get().selected).toBe(other.id);
  expect(trigger().textContent).toContain('Studio');
  expect(trigger().textContent).toContain('Other');
  expect(trigger().textContent).not.toContain('Example');
});

it('keeps the binding visible and opens its own settings before sibling apps receive messages', async () => {
  const app = { ...channel, alias: 'Studio', shortId: 'bad012' };
  const { trigger, open, container, click, onSettings, call } = await mount([{ ...dm, channel: app }]);
  expect(trigger().textContent).toContain('Studio');
  expect(trigger().getAttribute('aria-label')).toContain(app.shortId);
  await open();
  await click(requireValue(container.querySelector<HTMLButtonElement>('[data-menu-footer] button')));
  expect(onSettings).toHaveBeenCalledWith(app.id);
  expect(call.mock.calls.map(([q]) => q.kind)).toEqual(['routes']);
});

it('does not label groups or ambiguous DMs as defaults, and hides controls when there are no recipients', async () => {
  const { open, container, ui, refresh, store } = await mount([]);
  expect(container.textContent).toBe('');
  await refresh([{ ...group, primary: true }, dm, { ...dm, id: 'd'.repeat(64), name: 'Other' }]);
  await open();
  expect(store.get().selected).toBe('');
  expect(container.textContent).not.toContain(ui['channels.primary']);
  await refresh([]);
  expect(container.querySelector('[data-channel-destination]')).toBeNull();
  await refresh([topic]);
  expect(container.querySelector('[role="menu"]')).toBeNull();
});

it('keeps a withdrawn recipient’s draft unavailable and never relabels it as a group or a local message', async () => {
  const { store, ui, trigger, refresh, container, open, choice, click, call } = await mount([dm, topic]);
  await act(async () => store.edit(dm.id, 'private'));
  await refresh([{ ...dm, online: false }, topic]);
  expect(container.textContent).toContain(ui['channels.unavailable']);
  await open();
  expect(choice('dm').textContent).toContain(ui['channels.disconnected']);
  await refresh([topic]);
  expect(trigger().textContent).toContain(ui['channels.lostTarget']);
  expect(trigger().title).not.toContain(ui['channels.shareGroup']);
  await act(() => store.send(dm.id));
  await click(choice('topic'));
  expect(store.get().draft.text).toBe('');
  expect(container.textContent).toContain(ui['channels.shareGroup']);
  expect(call.mock.calls.every(([q]) => q.kind === 'routes')).toBe(true);
});
