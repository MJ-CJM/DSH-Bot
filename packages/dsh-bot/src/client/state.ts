import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-api-gateway/client';
import type {} from '@deepseek-ai/dsh-client-connection/client';
import type { BotStatus, DshBotRemoteMethods } from '../shared/remote-contract.js';
import type { BotRecord } from '../shared/schema.js';
import {
  DEFAULT_POLL_INTERVAL_MS,
  sharedPollingScheduler,
  validatePollInterval,
  type PollingOptions,
  type RefreshReason,
} from './polling-scheduler.js';
import { structuralEqual } from './structural-equal.js';
export {
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_MAX_POLL_INTERVAL_MS,
  MIN_POLL_INTERVAL_MS,
  MAX_POLL_INTERVAL_MS,
} from './polling-scheduler.js';

export type BotPresetStatus = BotStatus;
export interface BotCatalogEntry {
  bot: BotRecord;
  status?: BotPresetStatus;
}
export interface CatalogError {
  code?: string;
  message: string;
  /** Consecutive failed reads ending with this same code, capped so repeated failures stay structurally equal. */
  failures?: number;
}
const MAX_COUNTED_FAILURES = 3;
/** Count a failed read against the previous failure, so callers can tell a passing fault from a lasting one. */
function failedRead(error: unknown, previous: CatalogError | undefined): CatalogError {
  const next = diagnostic(error);
  const failures = next.code !== undefined && previous?.code === next.code
    ? Math.min((previous.failures ?? 1) + 1, MAX_COUNTED_FAILURES) : 1;
  return failures > 1 ? { ...next, failures } : next;
}
export interface CatalogSnapshot extends PollingSnapshot {
  readonly entries: readonly BotCatalogEntry[];
  readonly presetIdPrefix?: string;
}
export interface PollingSnapshot {
  readonly loading: boolean;
  /** A failed refresh retains the last successful entries and this diagnostic. */
  readonly error?: CatalogError;
  readonly loaded: boolean;
  readonly pollIntervalMs: number;
}
export interface BotCatalog {
  subscribe(listener: () => void): () => void;
  observe(listener: () => void): () => void;
  /** Passive notification without acquiring a polling or refresh lease. */
  watch?(listener: () => void): () => void;
  getSnapshot(): CatalogSnapshot;
  /** Always supersedes older reads, including reads started before a mutation. */
  refresh(): Promise<void>;
  /** Whether a catalog read is currently in flight. */
  isRefreshing?(): boolean;
  setPollIntervalMs(value: number): void;
  dispose(): void;
}
export interface BotCatalogOptions extends PollingOptions {
  /** Refresh on additional polling subscriptions when no read is in flight or errored. */
  refreshOnMount?: boolean;
}

function diagnostic(error: unknown): CatalogError {
  if (typeof error === 'object' && error !== null) {
    const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
    const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
    return { message, ...(code ? { code } : {}) };
  }
  return { message: typeof error === 'string' ? error : '' };
}

const ABORTED = Symbol('aborted');

/** The unary Remote contract has no cancellation argument. Abort stops local
 * waiting, and epoch checks discard late carrier responses without claiming to
 * cancel a Host operation. Both success and failure handlers remain attached.
 */
function untilAborted<T>(pending: Promise<T>, signal: AbortSignal): Promise<T | typeof ABORTED> {
  return new Promise((resolve, reject) => {
    const abort = () => resolve(ABORTED);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    pending.then(
      (result) => {
        signal.removeEventListener('abort', abort);
        resolve(result);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

/** Framework-independent catalog; its active resources follow the first/last
 * subscriber, while the owning Cordis effect permanently disposes the store.
 * Mutation callers await refresh() to supersede reads predating their writes.
 */
export interface PollingCatalog<Payload> {
  subscribe(listener: () => void): () => void;
  observe(listener: () => void): () => void;
  watch?(listener: () => void): () => void;
  getSnapshot(): Payload & PollingSnapshot;
  refresh(): Promise<void>;
  isRefreshing?(): boolean;
  setPollIntervalMs(value: number): void;
  reset(value: Payload): void;
  dispose(): void;
}

export function createPollingCatalog<Payload>(
  ctx: Context,
  initial: Payload,
  load: (signal: AbortSignal) => Promise<Payload>,
  options: BotCatalogOptions = {},
  activeWhileHidden?: (value: Payload) => boolean,
): PollingCatalog<Payload> {
  let pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  validatePollInterval(pollIntervalMs);
  const scheduler = sharedPollingScheduler(ctx, options);
  let snapshot: Payload & PollingSnapshot = { ...initial, loading: true, loaded: false, pollIntervalMs };
  const listeners = new Set<() => void>();
  const pollers = new Set<() => void>();
  const watchers = new Set<() => void>();
  let epoch = 0;
  let disposed = false;
  let controller: AbortController | undefined;
  /** A Host push arrived while a read was in flight; read again once it settles. */
  let stale = false;
  let releaseScheduler: (() => void) | undefined;
  const waiters = new Set<{ epoch: number; resolve: () => void }>();
  const flushWaiters = (upToEpoch?: number) => {
    for (const waiter of [...waiters]) {
      if (upToEpoch === undefined || waiter.epoch <= upToEpoch) {
        waiters.delete(waiter);
        waiter.resolve();
      }
    }
  };
  const publish = (next: Payload & PollingSnapshot) => {
    if (structuralEqual(snapshot, next)) return false;
    snapshot = next;
    for (const listener of listeners) listener();
    for (const watcher of watchers) watcher();
    return true;
  };
  const cancelRead = () => {
    epoch++;
    stale = false;
    controller?.abort();
    controller = undefined;
  };
  const read = async (fromRefresh = false): Promise<boolean | undefined> => {
    if (disposed) return undefined;
    cancelRead();
    const current = epoch;
    const request = new AbortController();
    controller = request;
    // Background fetches leave successful data and its UI state untouched.
    if (!snapshot.loaded && !snapshot.error) publish({ ...snapshot, loading: true });
    try {
      if (request.signal.aborted || disposed) return;
      const result = await untilAborted(load(request.signal), request.signal);
      if (result === ABORTED || disposed || request.signal.aborted || current !== epoch) return;
      if (controller === request) controller = undefined;
      const changed = publish({ ...result, loading: false, loaded: true, pollIntervalMs });
      if (changed && fromRefresh) scheduler.changed();
      flushWaiters(current);
      return changed;
    } catch (error: unknown) {
      if (disposed || request.signal.aborted || current !== epoch) return;
      if (controller === request) controller = undefined;
      const changed = publish({ ...snapshot, loading: false, error: failedRead(error, snapshot.error) });
      if (changed && fromRefresh) scheduler.changed();
      flushWaiters(current);
      return changed;
    } finally {
      if (controller === request) controller = undefined;
      // Pushes during this read changed Host data after it started: follow up once.
      if (stale && !disposed && current === epoch) void read(false);
    }
  };
  const refresh = (): Promise<void> => {
    if (disposed) return Promise.resolve();
    scheduler.interact();
    return new Promise<void>((resolve) => {
      waiters.add({ epoch: epoch + 1, resolve });
      void read(true);
    });
  };
  const source = {
    polling: false,
    activeWhileHidden: () => activeWhileHidden?.(snapshot) ?? false,
    refresh: (reason: RefreshReason): Promise<boolean | undefined> => {
      if (!controller || reason === 'supersede') return read(false);
      // Slow requests finish instead of being starved by periodic invalidation. A running
      // group pushes faster than one view read; cancelling on every push meant no read ever
      // completed and the page kept its old snapshot (#79). Coalesce pushes into one follow-up.
      if (reason === 'push') stale = true;
      return Promise.resolve(undefined);
    },
  };
  const stop = () => {
    cancelRead();
    releaseScheduler?.();
    releaseScheduler = undefined;
    if (snapshot.loading) snapshot = { ...snapshot, loading: false };
    flushWaiters();
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stop();
    listeners.clear();
    pollers.clear();
    watchers.clear();
  };
  const subscribe = (listener: () => void, polling: boolean) => {
    if (disposed) return () => {};
    const subscription = () => listener();
    listeners.add(subscription);
    if (polling) pollers.add(subscription);
    source.polling = pollers.size > 0;
    if (listeners.size === 1) {
      releaseScheduler = scheduler.register(source);
    } else scheduler.reschedule();
    // A newly mounted polling view gets a current snapshot when opted in (e.g. BotCatalog),
    // while co-mounting subscribers share the in-flight read and error-recovery leases do not
    // immediately re-hit a just-failed read.
    if (listeners.size === 1 || (polling && (pollers.size === 1 || (options.refreshOnMount && !controller && !snapshot.error)))) void refresh();
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      listeners.delete(subscription);
      pollers.delete(subscription);
      source.polling = pollers.size > 0;
      if (listeners.size === 0) stop();
      else scheduler.reschedule();
    };
  };
  const watch = (listener: () => void) => {
    if (disposed) return () => {};
    const subscription = () => listener();
    watchers.add(subscription);
    return () => { watchers.delete(subscription); };
  };
  const disposeOwner = ctx.effect(() => dispose, 'dsh-bot: catalog');
  return {
    getSnapshot: () => snapshot,
    refresh,
    isRefreshing: () => controller !== undefined,
    reset(value) {
      if (disposed) return;
      cancelRead();
      const resetEpoch = epoch;
      publish({ ...value, loading: true, loaded: false, pollIntervalMs });
      flushWaiters(resetEpoch);
    },
    setPollIntervalMs(value) {
      validatePollInterval(value);
      if (disposed || value === pollIntervalMs) return;
      pollIntervalMs = value;
      scheduler.setPollIntervalMs(value);
      publish({ ...snapshot, pollIntervalMs });
    },
    dispose: () => {
      void disposeOwner();
    },
    subscribe: (listener) => subscribe(listener, true),
    observe: (listener) => subscribe(listener, false),
    watch,
  };
}

export function createBotCatalog(ctx: Context, options: BotCatalogOptions = {}): BotCatalog {
  return createPollingCatalog<{ entries: readonly BotCatalogEntry[]; presetIdPrefix?: string }>(
    ctx,
    { entries: [] },
    async () => {
      const remote = ctx.get('remote.dshBot') as DshBotRemoteMethods | undefined;
      if (!remote) throw { code: 'bot/unavailable', message: '' };
      const [bots, statuses, info] = await Promise.all([remote.list(), remote.status(), remote.catalogInfo()]);
      if (!bots.ok) throw bots.error;
      if (!statuses.ok) throw statuses.error;
      if (!info.ok) throw info.error;
      const byId = new Map(statuses.value.map((status) => [status.id, status]));
      return {
        presetIdPrefix: info.value.presetIdPrefix,
        entries: bots.value.map((bot) => ({ bot, status: byId.get(bot.id) })),
      };
    },
    { ...options, refreshOnMount: options.refreshOnMount ?? true },
  );
}
