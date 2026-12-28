import { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPollingCatalog } from '../../src/client/state.js';
import { sharedPollingScheduler } from '../../src/client/polling-scheduler.js';

const contexts: Context[] = [];
const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
function setup(focused = true, remote?: object) {
  vi.useFakeTimers();
  class Page extends EventTarget {
    visibilityState = 'visible';
    focused = focused;
    hasFocus() { return this.focused; }
  }
  const page = new Page();
  const view = new EventTarget();
  vi.stubGlobal('document', page);
  vi.stubGlobal('window', view);
  const ctx = new Context(); contexts.push(ctx);
  if (remote) ctx.provide('remote.dshBot', remote);
  const load = vi.fn(async () => ({ records: [{ id: 'alpha', value: 1 }] }));
  const otherLoad = vi.fn(async () => ({ records: [{ id: 'beta', value: 1 }] }));
  const catalog = createPollingCatalog(ctx, { records: [] as { id: string; value: number }[] }, load);
  const other = createPollingCatalog(ctx, { records: [] as { id: string; value: number }[] }, otherLoad);
  catalog.subscribe(() => {}); other.subscribe(() => {});
  return { ctx, page, view, load, otherLoad, catalog, other };
}
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('one foreground polling scheduler per Client context', () => {
  it('uses one timer and backs unchanged stores off to 30 seconds, then resets on change', async () => {
    const { load, otherLoad } = setup(); await settle();
    expect(vi.getTimerCount()).toBe(1);
    for (const delay of [5_000, 10_000, 15_000, 20_000, 25_000, 30_000, 30_000]) {
      const calls = load.mock.calls.length;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(load).toHaveBeenCalledTimes(calls);
      await vi.advanceTimersByTimeAsync(1);
      expect(load).toHaveBeenCalledTimes(calls + 1);
      expect(otherLoad).toHaveBeenCalledTimes(calls + 1);
      expect(vi.getTimerCount()).toBe(1);
    }
    otherLoad.mockResolvedValue({ records: [{ id: 'beta', value: 2 }] });
    await vi.advanceTimersByTimeAsync(30_000);
    const calls = load.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).toHaveBeenCalledTimes(calls + 1);
  });

  it('slows to the longest interval without focus, stops only while hidden, and refreshes on focus/visibility', async () => {
    // Desktop 2026-12-02: a visible but unfocused window kept a group "running" forever.
    const { page, view, load, otherLoad } = setup(false); await settle();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999); expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(load).toHaveBeenCalledTimes(2);
    page.focused = true; view.dispatchEvent(new Event('focus')); await settle();
    expect(load).toHaveBeenCalledTimes(3); expect(otherLoad).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000); expect(load).toHaveBeenCalledTimes(4);
    page.focused = false; view.dispatchEvent(new Event('blur')); await settle();
    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(29_999); expect(load).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1); expect(load).toHaveBeenCalledTimes(5);
    page.visibilityState = 'hidden'; page.dispatchEvent(new Event('visibilitychange')); await settle();
    expect(vi.getTimerCount()).toBe(0);
    page.focused = true; view.dispatchEvent(new Event('focus')); await settle();
    expect(load).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(60_000); expect(load).toHaveBeenCalledTimes(5);
    page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange')); await settle();
    expect(load).toHaveBeenCalledTimes(6); expect(otherLoad).toHaveBeenCalledTimes(6);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(load).toHaveBeenCalledTimes(7);
  });

  it.each([false, true])('keeps an unfocused group polling while another catalog refreshes every second (changed: %s)', async (changed) => {
    const { load, other, otherLoad } = setup(false); await settle();
    for (let second = 1; second <= 120; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      if (changed) otherLoad.mockResolvedValue({ records: [{ id: 'beta', value: second + 1 }] });
      await other.refresh();
    }
    expect(load).toHaveBeenCalledTimes(5);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('keeps the existing deadline while other rows repeatedly subscribe and unsubscribe', async () => {
    const { load, other } = setup(); await settle();
    for (let second = 1; second < 5; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      const release = other.subscribe(() => {});
      release();
    }
    expect(load).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('replaces a stalled read when a hidden window becomes visible without focus', async () => {
    const { page, load, catalog, otherLoad } = setup(false); await settle();
    load.mockImplementationOnce(() => new Promise<never>(() => {}));
    const pending = catalog.refresh();
    page.visibilityState = 'hidden'; page.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
    load.mockResolvedValue({ records: [{ id: 'alpha', value: 2 }] });
    page.visibilityState = 'visible'; page.dispatchEvent(new Event('visibilitychange')); await settle();
    expect(catalog.getSnapshot().records[0]?.value).toBe(2);
    expect(otherLoad).toHaveBeenCalledTimes(2);
    await pending;
    await vi.advanceTimersByTimeAsync(29_999); expect(load).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1); expect(load).toHaveBeenCalledTimes(4);
  });

  it('follows an occluded delivery until idle and recovers on a native click without focus', async () => {
    const { ctx, page, load } = setup(false);
    const read = vi.fn(async () => ({ running: true }));
    const group = createPollingCatalog(ctx, { running: false }, read, {}, data => data.running);
    group.subscribe(() => {});
    await settle();
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledTimes(1);
    read.mockResolvedValue({ running: false });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(group.getSnapshot().running).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    page.dispatchEvent(new Event('pointerdown'));
    page.dispatchEvent(new Event('click'));
    await settle();
    expect(read).toHaveBeenCalledTimes(4);
    expect(load).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('returns to 5 seconds on user interaction and refreshes explicit mutations immediately even in the background', async () => {
    const { page, view, load, catalog } = setup(); await settle();
    await vi.advanceTimersByTimeAsync(30_000);
    const calls = load.mock.calls.length;
    page.dispatchEvent(new Event('pointerdown'));
    await vi.advanceTimersByTimeAsync(4_999); expect(load).toHaveBeenCalledTimes(calls);
    await vi.advanceTimersByTimeAsync(1); expect(load).toHaveBeenCalledTimes(calls + 1);
    page.dispatchEvent(new Event('keydown'));
    await vi.advanceTimersByTimeAsync(5_000); expect(load).toHaveBeenCalledTimes(calls + 2);
    page.focused = false; view.dispatchEvent(new Event('blur'));
    await catalog.refresh(); expect(load).toHaveBeenCalledTimes(calls + 3);
    // Without focus only the slow fallback timer remains.
    expect(vi.getTimerCount()).toBe(1);
  });

  it('shares one change stream, refreshes both catalogs immediately and cancels it only while hidden', async () => {
    const runs: { signal: AbortSignal; push(): void; stopped: boolean }[] = [];
    const watch = vi.fn((signal: AbortSignal) => {
      let queued = 1; let wake: (() => void) | undefined;
      const run = { signal, stopped: false, push() { queued++; wake?.(); } }; runs.push(run);
      const iterable = (async function* () {
        const abort = () => wake?.(); signal.addEventListener('abort', abort, { once: true });
        try {
          while (!signal.aborted) {
            if (queued) { queued--; yield { revision: 0 }; continue; }
            await new Promise<void>((resolve) => { wake = resolve; });
          }
        } finally { run.stopped = true; signal.removeEventListener('abort', abort); }
      })();
      return Object.assign(iterable, { dispose() { wake?.(); } });
    });
    const { page, view, load, otherLoad, ctx } = setup(true, { watch }); await settle();
    expect(watch).toHaveBeenCalledTimes(1);
    const calls = load.mock.calls.length;
    runs[0]?.push(); await settle();
    expect(load).toHaveBeenCalledTimes(calls + 1); expect(otherLoad).toHaveBeenCalledTimes(calls + 1);
    expect(vi.getTimerCount()).toBe(1);
    // A visible window without focus still follows Host pushes.
    page.focused = false; view.dispatchEvent(new Event('blur')); await settle();
    expect(runs[0]?.signal.aborted).toBe(false);
    const blurred = load.mock.calls.length;
    runs[0]?.push(); await settle();
    expect(load).toHaveBeenCalledTimes(blurred + 1); expect(otherLoad).toHaveBeenCalledTimes(blurred + 1);
    expect(vi.getTimerCount()).toBe(1);
    page.focused = true; view.dispatchEvent(new Event('focus')); await settle();
    expect(watch).toHaveBeenCalledTimes(1);
    page.visibilityState = 'hidden'; page.dispatchEvent(new Event('visibilitychange')); await settle();
    expect(runs[0]?.signal.aborted).toBe(true); expect(runs[0]?.stopped).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await ctx.fiber.dispose(); expect(vi.getTimerCount()).toBe(0);
  });

  it('does not retry an opening stream that immediately closes until the next polling boundary', async () => {
    const watch = vi.fn(() => Object.assign((async function* () { yield { revision: 0 }; })(), { dispose() {} }));
    setup(true, { watch }); await settle();
    expect(watch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4_999); expect(watch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1); expect(watch).toHaveBeenCalledTimes(2);
  });

  it('does not starve a 5s periodic poll during continuous keystrokes or clicks every 1s', async () => {
    const { page, load } = setup(); await settle();
    const initialCalls = load.mock.calls.length;
    for (let second = 1; second <= 4; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      page.dispatchEvent(new Event(second % 2 === 0 ? 'pointerdown' : 'keydown'));
    }
    expect(load).toHaveBeenCalledTimes(initialCalls);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(initialCalls + 1);
    // After poll #1 backs off to 10s, the first keystroke at +1s pulls it forward
    // to +6s (5s from that keystroke), and continued 1s keystrokes do not postpone it.
    for (let second = 1; second <= 5; second++) {
      await vi.advanceTimersByTimeAsync(1_000);
      page.dispatchEvent(new Event('keydown'));
    }
    expect(load).toHaveBeenCalledTimes(initialCalls + 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(initialCalls + 2);
  });

  it('isolates rejecting and throwing sources with Promise.allSettled so healthy sources keep polling', async () => {
    const { ctx, load } = setup(); await settle();
    const scheduler = sharedPollingScheduler(ctx, {});
    const rejectingSource = {
      polling: true,
      refresh: vi.fn(async () => { throw new Error('boom async'); }),
    };
    const throwingSource = {
      polling: true,
      refresh: vi.fn(() => { throw new Error('boom sync'); }),
    };
    const releaseRejecting = scheduler.register(rejectingSource);
    const releaseThrowing = scheduler.register(throwingSource);
    try {
      const initialCalls = load.mock.calls.length;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(rejectingSource.refresh).toHaveBeenCalledTimes(1);
      expect(throwingSource.refresh).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledTimes(initialCalls + 1);
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(rejectingSource.refresh).toHaveBeenCalledTimes(2);
      expect(throwingSource.refresh).toHaveBeenCalledTimes(2);
      expect(load).toHaveBeenCalledTimes(initialCalls + 2);
      expect(vi.getTimerCount()).toBe(1);
    } finally {
      releaseRejecting();
      releaseThrowing();
    }
  });
});

// #79: a running group pushes a change per group/turn/delivery write, faster than one
// groups.view round trip. Every push used to cancel the read in flight, so no read ever
// finished: a saved concurrency limit stayed on "default (4)" and a newly opened group
// stayed on "loading" until the pushes stopped.
describe('Host push bursts faster than one read', () => {
  const READ_MS = 120, PUSH_MS = 55;
  function pushHarness() {
    let queued = 1; let wake: (() => void) | undefined;
    const watch = vi.fn((signal: AbortSignal) => Object.assign((async function* () {
      const abort = () => wake?.(); signal.addEventListener('abort', abort, { once: true });
      try {
        while (!signal.aborted) {
          if (queued) { queued--; yield { revision: 0 }; continue; }
          await new Promise<void>((resolve) => { wake = resolve; });
        }
      } finally { signal.removeEventListener('abort', abort); }
    })(), { dispose() { wake?.(); } }));
    const env = setup(true, { watch });
    const push = () => { queued++; wake?.(); };
    let burst: ReturnType<typeof setInterval> | undefined;
    return {
      ...env, watch, push,
      startBurst() { burst = setInterval(push, PUSH_MS); },
      stopBurst() { clearInterval(burst); },
    };
  }
  /** A group view whose Host value changes when the user saves; each read takes READ_MS. */
  function slowView(ctx: Context, host: { concurrentMembers?: number }) {
    const reads = { started: 0, finished: 0, aborted: 0 };
    const load = vi.fn(async (signal: AbortSignal) => {
      reads.started++;
      const value = host.concurrentMembers;
      signal.addEventListener('abort', () => { reads.aborted++; }, { once: true });
      await new Promise((resolve) => setTimeout(resolve, READ_MS));
      reads.finished++;
      return { view: { concurrentMembers: value } };
    });
    const view = createPollingCatalog(ctx, {} as { view?: { concurrentMembers?: number } }, load);
    return { view, load, reads };
  }

  it('shows a saved value, then the plugin default, on the open page while pushes keep arriving', async () => {
    const env = pushHarness(); await settle();
    const host: { concurrentMembers?: number } = {};
    const { view, reads } = slowView(env.ctx, host);
    view.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(view.getSnapshot().view).toEqual({ concurrentMembers: undefined });
    env.startBurst();
    await vi.advanceTimersByTimeAsync(1_000);

    host.concurrentMembers = 6; // setConcurrency committed on the Host
    let saved = false; void view.refresh().then(() => { saved = true; });
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(saved).toBe(true);
    expect(view.getSnapshot().view?.concurrentMembers).toBe(6);

    delete host.concurrentMembers; // "Use default"
    let restored = false; void view.refresh().then(() => { restored = true; });
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(restored).toBe(true);
    expect(view.getSnapshot().view?.concurrentMembers).toBeUndefined();

    // Pushes coalesce behind the read in flight: one read per round trip, not one per push.
    const before = { ...reads };
    await vi.advanceTimersByTimeAsync(8_000);
    expect(reads.finished - before.finished).toBeGreaterThanOrEqual(Math.floor(8_000 / READ_MS) - 2);
    expect(reads.started - before.started).toBeLessThanOrEqual(Math.ceil(8_000 / READ_MS) + 1);
    // Only the two saves replaced a read (pre-mutation data); pushes never do.
    expect(reads.aborted - before.aborted).toBe(0);
    expect(before.aborted).toBe(2);
    env.stopBurst();
  });

  it('loads a group opened during a push burst, and again after switching away and back', async () => {
    const env = pushHarness(); await settle();
    env.startBurst();
    await vi.advanceTimersByTimeAsync(500);
    const first = slowView(env.ctx, { concurrentMembers: 3 });
    let release = first.view.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(first.view.getSnapshot()).toMatchObject({ loaded: true, view: { concurrentMembers: 3 } });

    release(); first.view.dispose();
    const other = slowView(env.ctx, {});
    const releaseOther = other.view.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(other.view.getSnapshot()).toMatchObject({ loaded: true, view: { concurrentMembers: undefined } });

    releaseOther(); other.view.dispose();
    const back = slowView(env.ctx, { concurrentMembers: 3 });
    release = back.view.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(back.view.getSnapshot()).toMatchObject({ loaded: true, view: { concurrentMembers: 3 } });
    release();
    env.stopBurst();
  });

  it('follows pushes that arrive during a read with exactly one read that starts after them', async () => {
    const env = pushHarness(); await settle();
    const host: { concurrentMembers?: number } = {};
    const { view, load } = slowView(env.ctx, host);
    view.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    const calls = load.mock.calls.length;
    env.push(); await settle();
    expect(load).toHaveBeenCalledTimes(calls + 1);
    host.concurrentMembers = 6;
    env.push(); env.push(); await settle();
    expect(load).toHaveBeenCalledTimes(calls + 1);
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(load).toHaveBeenCalledTimes(calls + 2);
    expect(view.getSnapshot().view?.concurrentMembers).toBeUndefined();
    await vi.advanceTimersByTimeAsync(READ_MS); await settle();
    expect(view.getSnapshot().view?.concurrentMembers).toBe(6);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(load).toHaveBeenCalledTimes(calls + 2);
  });

  it('still replaces a read that hangs on the old carrier when the connection resets', async () => {
    const env = pushHarness(); await settle();
    let hang = true;
    const load = vi.fn(async (signal: AbortSignal) => {
      if (hang) { hang = false; return new Promise<{ n: number }>((_, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); }); }
      return { n: 1 };
    });
    const store = createPollingCatalog(env.ctx, { n: 0 }, load);
    store.subscribe(() => {}); await settle();
    env.push(); await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().loaded).toBe(false);
    env.ctx.emit('connection/reset'); await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toMatchObject({ loaded: true, n: 1 });
  });
});
