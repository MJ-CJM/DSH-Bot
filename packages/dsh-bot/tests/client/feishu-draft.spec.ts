// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { channelDraft } from '../../src/client/channel-draft.js';
import type { SyncInput, SyncRoute, SyncView } from '../../src/shared/channel-chat.js';

const first = 'a'.repeat(64);
const second = 'b'.repeat(64);
const group = 'c'.repeat(64);
const room = 'session-2c676880-ffee-4000-86e9-1328cff7cba7';
const targets = (primary: string, online = true): SyncRoute[] =>
  [first, second, group].map((id) => ({
    id,
    kind: id === group ? 'group' : 'dm',
    name: 'Same name',
    primary: id === primary,
    online: id !== first || online,
  }));
function mount(busy = false) {
  const call = vi.fn(async (_input: SyncInput): Promise<SyncView> => ({ available: true, routes: targets(first) }));
  const store = channelDraft(room, call, () => busy, vi.fn());
  const show = async (routes: SyncRoute[]) => {
    call.mockResolvedValueOnce({ available: true, routes });
    await store.refresh();
  };
  return { call, store, show };
}

it('keeps text with its exact recipient on default changes, account removal and reselection', async () => {
  const { call, store, show } = mount();
  await store.refresh();
  expect(store.get().selected).toBe(first);
  store.edit(first, 'A only');
  await show(targets(second, false));
  await store.send(first);
  expect(store.get()).toMatchObject({ selected: first, draft: { text: 'A only' } });
  await show(targets(second).slice(1));
  await store.send(first);
  await store.send(second);
  expect(call.mock.calls.map(([x]) => x.kind)).toEqual(['routes', 'routes', 'routes']);
  store.choose(second);
  expect(store.get().draft.text).toBe('');
  store.edit(second, 'B only');
  await show(targets(second));
  store.choose(first);
  expect(store.get().draft.text).toBe('A only');
  store.choose(second);
  expect(store.get().draft.text).toBe('B only');
});

it('does not turn native text, ambiguous targets, groups or offline fallbacks into outbound messages', async () => {
  const { store, show } = mount(true);
  await store.refresh();
  expect(store.get().selected).toBe('');
  const idle = mount();
  await idle.show(targets(group));
  expect(idle.store.get().selected).toBe('');
  await idle.show(targets(first).map((x) => ({ ...x, primary: true })));
  expect(idle.store.get().selected).toBe('');
  await idle.show(targets(first, false));
  expect(idle.store.get().selected).toBe(first);
  idle.store.choose(group);
  idle.store.edit(group, 'group only');
  idle.store.leave();
  expect(idle.store.get()).toMatchObject({ selected: first, draft: { text: '' } });
  idle.store.choose('');
  await idle.show(targets(second));
  expect(idle.store.get().selected).toBe('');
  await show(targets(''));
  expect(store.get().draft.text).toBe('');
});

it('coalesces double clicks and retries the same unconfirmed draft with its original idempotency key', async () => {
  const { store, call } = mount();
  await store.refresh();
  store.edit(first, ' hello ');
  call.mockRejectedValueOnce(new Error('lost receipt'));
  await Promise.all([store.send(first), store.send(first)]);
  expect(store.get().draft.failed).toBe(true);
  expect(call).toHaveBeenCalledTimes(2);
  const attempt = call.mock.calls[1]?.[0];
  expect(attempt).toEqual({
    kind: 'send',
    sessionId: room,
    route: first,
    text: 'hello',
    nonce: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
  call.mockResolvedValueOnce({ available: true, routes: targets(first), accepted: group });
  await store.send(first);
  expect(call).toHaveBeenLastCalledWith(attempt);
  expect(store.get().draft.text).toBe('');
  store.edit(first, 'different');
  await store.send(first);
  if (attempt?.kind !== 'send') throw new Error('Missing original send');
  expect(store.get().draft.token).not.toBe(attempt.nonce);
});

it('ignores late route responses and enforces the selected adapter’s text limit', async () => {
  const { store, show, call } = mount();
  let resolve!: (value: SyncView) => void;
  call.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  const slow = store.refresh();
  await show(targets(second).map((route) => ({ ...route, maxText: 3 })));
  resolve({ available: true, routes: targets(first) });
  await slow;
  expect(store.get().selected).toBe(second);
  store.edit(second, 'four');
  await store.send(second);
  expect(call).toHaveBeenCalledTimes(2);
});
