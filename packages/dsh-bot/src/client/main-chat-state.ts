import { useSyncExternalStore } from 'react';
import type { BotKey } from '../shared/identity.js';
import type { DispatchOperation, DispatchPage } from '../shared/external-dispatch.js';
import type { DispatchActions } from './components/ExternalDispatch.js';

interface State { page?: DispatchPage; failed?: boolean }
export class MainChatState {
  private listeners = new Set<() => void>();
  private value: State = {};
  private revision = 0;
  private mutations = 0;
  private stop?: () => void;
  constructor(private actions: DispatchActions, private bot: BotKey, readonly sessionId: string) {}
  get = () => this.value;
  private publish(value: State) { this.value = value; for (const notify of this.listeners) notify(); }
  request = async (operation: DispatchOperation) => {
    const changesBindingOrTurn = operation.op !== 'list';
    if (changesBindingOrTurn) this.mutations++;
    const ticket = ++this.revision;
    try {
      const page = await this.actions.request(this.bot, operation);
      if (page.sessionId !== this.sessionId) throw new Error('Main conversation changed');
      if (ticket === this.revision) this.publish({ page });
      return page;
    } catch (error) {
      if (ticket === this.revision && operation.op === 'list') this.publish({ failed: true });
      throw error;
    } finally {
      if (changesBindingOrTurn) this.mutations--;
    }
  };
  refresh = async () => {
    if (this.mutations) return;
    try { await this.request({ op: 'list' }); } catch { /* The snapshot carries the failure. */ }
  };
  subscribe = (notify: () => void) => {
    if (!this.listeners.size) { this.stop = this.actions.watch(this.refresh); void this.refresh(); }
    this.listeners.add(notify);
    return () => {
      this.listeners.delete(notify);
      if (!this.listeners.size) { this.stop?.(); this.stop = undefined; this.revision++; this.value = {}; }
    };
  };
}
const stores = new WeakMap<DispatchActions, Map<string, MainChatState>>();
export function mainChatState(actions: DispatchActions, bot: { id: string; createdAt: number }, sessionId: string) {
  let sessions = stores.get(actions);
  if (!sessions) {
    sessions = new Map();
    stores.set(actions, sessions);
  }
  const key = JSON.stringify([bot.id, bot.createdAt, sessionId]);
  let store = sessions.get(key);
  if (!store) {
    store = new MainChatState(actions, { botId: bot.id, botCreatedAt: bot.createdAt }, sessionId);
    sessions.set(key, store);
  }
  return store;
}
export function useMainChatState(store: MainChatState) { return useSyncExternalStore(store.subscribe, store.get); }
