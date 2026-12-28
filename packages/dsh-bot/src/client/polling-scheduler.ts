import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection/client';
import { sharedChangeStream } from './change-stream.js';

export const DEFAULT_POLL_INTERVAL_MS = 5_000;
export const DEFAULT_MAX_POLL_INTERVAL_MS = 30_000;
export const MIN_POLL_INTERVAL_MS = 1_000;
export const MAX_POLL_INTERVAL_MS = 60_000;
export interface PollingOptions {
  pollIntervalMs?: number;
  maxPollIntervalMs?: number;
}
export function validatePollInterval(value: number): void {
  if (!Number.isInteger(value) || value < MIN_POLL_INTERVAL_MS || value > MAX_POLL_INTERVAL_MS) {
    throw new RangeError(`pollIntervalMs must be an integer from ${MIN_POLL_INTERVAL_MS} to ${MAX_POLL_INTERVAL_MS}`);
  }
}

/** Why a source is asked to refetch:
 * - `poll`: a timer boundary; only polling sources, and a slow read is left to finish.
 * - `push`: a Host change notification; every source, coalesced behind a read in flight.
 * - `supersede`: focus, visibility or reconnect; every source, replacing a read in flight.
 */
export type RefreshReason = 'poll' | 'push' | 'supersede';
interface Source {
  refresh(reason: RefreshReason): Promise<boolean | undefined>;
  polling: boolean;
  activeWhileHidden?(): boolean;
}
interface Scheduler {
  register(source: Source): () => void;
  reschedule(): void;
  interact(): void;
  changed(): void;
  setPollIntervalMs(value: number): void;
}
const schedulers = new WeakMap<Context, Scheduler>();

/** One timer and one set of browser listeners per Client context. Every source
 * lease is released by its catalog's Cordis effect, including passive observers.
 */
export function sharedPollingScheduler(ctx: Context, options: PollingOptions): Scheduler {
  const interval = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const maximum = options.maxPollIntervalMs ?? DEFAULT_MAX_POLL_INTERVAL_MS;
  validatePollInterval(interval);
  validatePollInterval(maximum);
  const existing = schedulers.get(ctx);
  if (existing) return existing;
  let base = interval;
  let delay = base;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextFireAt: number | undefined;
  let streamAllowed = false;
  let revision = 0;
  let refreshing = false;
  let interactedDuringRefresh = false;
  let unsubscribeReset: (() => void) | undefined;
  const sources = new Set<Source>();
  const page = typeof document === 'undefined' ? undefined : document;
  const view = typeof window === 'undefined' ? undefined : window;
  let focused = page?.hasFocus?.() ?? true;
  const visible = () => page?.visibilityState !== 'hidden';
  const foreground = () => visible() && focused;
  // Electron can report an occluded desktop window as hidden for a whole
  // delivery. Follow only subscribed, running conversations at the slow cadence.
  const eligible = (source: Source) => source.polling && (visible() || source.activeWhileHidden?.());
  const polling = () => [...sources].some(eligible);
  const sharedStream = sharedChangeStream(ctx);
  const stream = sharedStream.lease(() => {
    interact();
    void refresh('push');
  });
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    nextFireAt = undefined;
  };
  const arm = (waitMs: number) => {
    const needed = polling();
    if (!needed || !visible()) {
      streamAllowed = false;
      void stream.stop();
    }
    if (!needed) return clear();
    if (visible() && !streamAllowed) {
      streamAllowed = true;
      stream.start();
    }
    const clamped = Math.max(0, foreground() ? waitMs : Math.max(waitMs, maximum));
    // Compare the actual deadline after applying the unfocused interval. Reads
    // and subscriptions in a busy view must never postpone another view's poll.
    const target = Date.now() + clamped;
    if (nextFireAt !== undefined && nextFireAt <= target) return;
    clear();
    nextFireAt = target;
    // Retry a disconnected stream only at a polling boundary, never in an
    // immediate opening -> refetch -> failed-stream -> opening loop.
    timer = setTimeout(() => {
      timer = undefined;
      nextFireAt = undefined;
      if (streamAllowed && visible()) stream.start();
      void refresh('poll');
    }, clamped);
  };
  const schedule = () => {
    arm(delay);
  };
  const refresh = async (reason: RefreshReason) => {
    clear();
    const current = ++revision;
    refreshing = true;
    interactedDuringRefresh = false;
    const selected = [...sources].filter((source) => reason !== 'poll' || eligible(source));
    const settled = await Promise.allSettled(
      selected.map((source) => Promise.resolve().then(() => source.refresh(reason))),
    );
    if (current !== revision) return;
    refreshing = false;
    const results = settled.map((entry) => (entry.status === 'fulfilled' ? entry.value : undefined));
    if (reason !== 'poll' || interactedDuringRefresh || results.some((changed) => changed === true)) delay = base;
    else if (results.some((changed) => changed === false)) delay = Math.min(Math.max(base, maximum), delay + base);
    interactedDuringRefresh = false;
    schedule();
  };
  const reset = () => {
    revision++;
    refreshing = false;
    interactedDuringRefresh = false;
    delay = base;
    schedule();
  };
  const interact = () => {
    delay = base;
    if (refreshing && polling()) {
      interactedDuringRefresh = true;
      return;
    }
    arm(base);
  };
  const wake = () => {
    if (!visible()) {
      reset();
      return;
    }
    // A visible window can still lack focus. Replace reads started before it
    // was hidden, then let arm() choose the cadence for the restored window.
    interact();
    void refresh('supersede');
  };
  const onVisibility = () => {
    focused = page?.hasFocus?.() ?? focused;
    wake();
  };
  const onFocus = () => {
    focused = true;
    wake();
  };
  const onBlur = () => {
    if (!focused) return;
    focused = false;
    clear();
    reset();
  };
  let lastWake = -Infinity;
  const onInput = () => {
    // Native accessibility actions may produce a click without a focus or
    // visibility event. Recover on interaction even if timers were suspended.
    if ((!visible() || (nextFireAt !== undefined && Date.now() - nextFireAt >= base)) &&
        Date.now() - lastWake >= base) {
      lastWake = Date.now();
      void refresh('supersede');
    } else interact();
  };
  const start = () => {
    focused = page?.hasFocus?.() ?? true;
    page?.addEventListener('visibilitychange', onVisibility);
    view?.addEventListener('focus', onFocus);
    view?.addEventListener('blur', onBlur);
    page?.addEventListener('pointerdown', onInput, true);
    page?.addEventListener('click', onInput, true);
    page?.addEventListener('keydown', onInput, true);
    // Reconnection is an explicit invalidation, including for passive stores.
    unsubscribeReset = ctx.on('connection/reset', () => {
      void sharedStream.restart();
      interact();
      void refresh('supersede');
    });
  };
  const stop = () => {
    revision++;
    refreshing = false;
    interactedDuringRefresh = false;
    clear();
    streamAllowed = false;
    void stream.stop();
    unsubscribeReset?.();
    unsubscribeReset = undefined;
    page?.removeEventListener('visibilitychange', onVisibility);
    view?.removeEventListener('focus', onFocus);
    view?.removeEventListener('blur', onBlur);
    page?.removeEventListener('pointerdown', onInput, true);
    page?.removeEventListener('click', onInput, true);
    page?.removeEventListener('keydown', onInput, true);
  };
  const scheduler: Scheduler = {
    register(source) {
      sources.add(source);
      if (sources.size === 1) start();
      schedule();
      return () => {
        sources.delete(source);
        if (sources.size) schedule();
        else stop();
      };
    },
    reschedule: schedule,
    interact,
    changed: reset,
    setPollIntervalMs(value) {
      validatePollInterval(value);
      base = value;
      clear();
      reset();
    },
  };
  schedulers.set(ctx, scheduler);
  return scheduler;
}
