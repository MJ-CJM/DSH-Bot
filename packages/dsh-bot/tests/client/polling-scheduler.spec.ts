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
