import { useEffect, useSyncExternalStore } from 'react';
import type { BotKey } from '../shared/identity.js';
import type { DispatchOperation, DispatchPage, DispatchRow } from '../shared/external-dispatch.js';
import type { DispatchActions } from './components/ExternalDispatch.js';
import { InitialReads } from './initial-read.js';

interface State { page?: DispatchPage; failed?: boolean; commands?: Map<string, DispatchRow> }
const active = new Set<MainChatState>();
let channel: BroadcastChannel | undefined;
let leases = 0;
const invalidations = new Set<() => void>();
export function onReceiptInvalidated(listener: () => void) {
  invalidations.add(listener);
  return () => { invalidations.delete(listener); };
}
function discard() {
  for (const store of active) store.invalidate();
  for (const listener of invalidations) listener();
}

// A notice never contains Bot data. A recipient reauthorizes its own read.
export function watchMainChatInvalidations() {
  if (typeof window === 'undefined' || !window.BroadcastChannel) return () => {};
  if (!channel) {
    channel = new window.BroadcastChannel('dsh-bot:invalidate-external-cards');
    channel.onmessage = event => { if (event.data === 'invalidate') discard(); };
  }
  leases++;
  return () => { if (--leases === 0) { channel?.close(); channel = undefined; } };
}
export function refreshMainChats() { for(const store of active) void store.refresh(); }
export function invalidateMainChats() { discard(); channel?.postMessage('invalidate'); }

export class MainChatState {
  private listeners = new Set<() => void>();
  private pins = new Map<string, number>();
  private cursor?: string;
  private value: State = {};
  private revision = 0;
  private mutations = 0;
  private queued = false;
  private stop?: () => void;
  private startup = new InitialReads();
  private retriesLeft = 2;
  constructor(private actions: DispatchActions, private bot: BotKey, readonly sessionId: string, readonly historical = false) {}
  get = () => this.value;
  get idle() { return !this.listeners.size && !this.pins.size && !this.mutations; }
  private publish(value: State) { this.value = value; for (const notify of this.listeners) notify(); }
  private schedule = () => {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => { this.queued = false; if (this.listeners.size) void this.refresh(); });
  };
  invalidate = () => {
    this.startup.clear();
    this.revision++;
    this.cursor = undefined;
    this.publish({});
    this.schedule();
  };
  pin = (reference: string) => {
    const n = this.pins.get(reference) ?? 0;
    this.pins.set(reference, n + 1);
    if (!n) this.schedule();
    return () => {
      const left = (this.pins.get(reference) ?? 1) - 1;
      if (!left) this.pins.delete(reference); else this.pins.set(reference, left);
    };
  };
  more = () => {
    const cursor = this.value.page?.cursor;
    if (!cursor) return;
    this.cursor = cursor;
    this.schedule();
  };
  private window(extra: string[] = []) {
    const refs = [...new Set([...this.pins.keys(), ...extra])];
    // A very long fully expanded transcript must not break the request schema.
    return { cursor: this.cursor, visible: refs.length > 1024 ? ['all'] : refs };
  }
  // A typing preview is private to one editor. It must not replace the timeline
  // or advance the revision used for explicit sends, receipt checks and stops.
  materials = async (operation: Extract<DispatchOperation, { op: 'planChat' | 'readMaterials' }>) => {
    const current = () => !this.historical && this.sessionId === operation.sessionId &&
      this.value.page?.chat?.id === operation.chatId && this.value.page.preference?.id === operation.chatId;
    if (!current()) throw new Error('Inactive conversation');
    const page = await this.actions.request(this.bot, operation.op === 'planChat' ? { ...operation, previewOnly: true } : operation);
    if (!current() || page.sessionId !== this.sessionId || page.historical)
      throw new Error('Stale materials');
    return page;
  };
  request = async (operation: DispatchOperation, background = false) => {
    if (operation.op === 'readMaterials' || (operation.op === 'planChat' && operation.previewOnly))
      return this.materials(operation);
    const mutate = operation.op !== 'list';
    if (this.historical && mutate) throw new Error('Read-only conversation');
    // Suppress background reads during explicit receipt checks as well as mutations.
    if (!background) this.mutations++;
    this.startup.clear();
    const ticket = ++this.revision;
    const request = operation.op === 'list'
      ? { ...operation, ...this.window(operation.visible), ...(this.historical ? { sessionId: this.sessionId } : {}) }
      : operation.op === 'sendChat' ? { ...operation, ...this.window() } : operation;
    let received = false;
    try {
      const page = await this.actions.request(this.bot, request);
      received = true;
      if (this.sessionId && (page.sessionId !== this.sessionId || !!page.historical !== this.historical))
        throw new Error('Main conversation changed');
      if (ticket !== this.revision) throw new Error('Stale conversation response');
      if (page.unchanged) {
        const previous = this.value.page;
        if (!previous?.revision || previous.revision !== page.revision) throw new Error('Stale conversation snapshot');
        return previous;
      }
      const commands = new Map<string, DispatchRow>();
      for (const row of page.rows) {
        if (row.timelineCommandId && row.chatId && row.bot.botId === this.bot.botId &&
            row.bot.botCreatedAt === this.bot.botCreatedAt && row.sessionId === this.sessionId)
          commands.set(row.timelineCommandId, row);
      }
      this.retriesLeft = 0; // A later read failure must immediately retire the previous page.
      // A preview belongs to the dialog that requested it. Never publish it to other consumers.
      this.publish({ page: { ...page, preview: undefined, plan: undefined, receivedMemories: undefined, savedMemory: undefined, memoryRestricted: undefined, inspection: undefined, limits: undefined }, commands });
      return page;
    } catch (error) {
      if (ticket === this.revision && !mutate) {
        if (background && !received && this.listeners.size && !this.value.page && !this.value.failed && this.retriesLeft > 0) {
          this.retriesLeft--;
          this.startup.retry(this.schedule);
        } else this.publish({ failed: true });
      }
      throw error;
    } finally {
      if (!background && --this.mutations === 0 && ticket !== this.revision) this.schedule();
    }
  };
  refresh = async () => {
    if (this.mutations) return;
    try { await this.request({ op: 'list', known: this.value.page?.revision }, true); }
    catch { /* Snapshot carries failure, stale responses cannot restore retired data. */ }
  };
  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    if (!this.stop) {
      active.add(this);
      this.stop = this.actions.watch(this.refresh);
      this.schedule();
    }
    return () => {
      this.listeners.delete(notify);
      if (!this.listeners.size) {
        active.delete(this);
        this.startup.clear(); this.retriesLeft = 2;
        this.stop?.(); this.stop = undefined; this.revision++; this.value = {}; this.cursor = undefined;
      }
    };
  };
}
const stores = new WeakMap<DispatchActions, Map<string, MainChatState>>();
export function mainChatState(actions: DispatchActions, bot: { id: string; createdAt: number }, sessionId: string, historical = false) {
  let sessions = stores.get(actions);
  if (!sessions) { sessions = new Map(); stores.set(actions, sessions); }
  const key = JSON.stringify([bot.id, bot.createdAt, sessionId, historical]);
  let store = sessions.get(key);
  if (!store) {
    store = new MainChatState(actions, { botId: bot.id, botCreatedAt: bot.createdAt }, sessionId, historical);
    // Evict only unobserved, unpinned stores. Detached windows already clear their snapshots.
    for (const [oldKey, old] of sessions) {
      if (sessions.size < 32) break;
      if (old.idle) sessions.delete(oldKey);
    }
    sessions.set(key, store);
  }
  return store;
}
export function useMainChatState(store: MainChatState, reference?: string) {
  useEffect(() => reference ? store.pin(reference) : undefined, [store, reference]);
  return useSyncExternalStore(store.subscribe, store.get);
}
