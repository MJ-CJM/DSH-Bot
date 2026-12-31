import { maxDesktopText, type SyncInput, type SyncRoute, type SyncView } from '../shared/channel-chat.js';
import { hasCredential } from '../shared/secrets.js';

type Call = (input: SyncInput) => Promise<SyncView>;
const nonce = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, '0')).join('');
type Draft = { text: string; token?: string; pending?: boolean; failed?: boolean };
type Snapshot = SyncView & {
  selected: string;
  draft: Draft;
  focus: number;
};

export function defaultDM(routes: SyncRoute[]) {
  const defaults = routes.filter((r) => r.primary && r.kind === 'dm');
  return defaults.length === 1 ? (defaults[0]?.id ?? '') : '';
}

// Local DSH input and each external recipient have independent drafts. They
// never enter the native DSH draft, localStorage, a URL or another chat.
export function channelDraft(sessionId: string, call: Call, nativeBusy: () => boolean, reelect: () => void) {
  const drafts = new Map<string, Draft>();
  const listeners = new Set<() => void>();
  let view: SyncView = { available: false, routes: [] };
  let override: string | undefined;
  let primary = '';
  let request = 0,
    focus = 0;
  let state: Snapshot = { ...view, selected: '', focus, draft: { text: '' } };
  function publish() {
    const before = Boolean(state.selected);
    const selected = override ?? primary;
    state = { ...view, selected, focus, draft: drafts.get(selected) ?? { text: '' } };
    if (before !== Boolean(selected)) reelect();
    for (const listener of listeners) listener();
  }
  function choose(route: string) {
    if (route && !view.routes.some((r) => r.id === route)) return;
    override = route;
    if (route) focus++;
    publish();
  }
  async function refresh() {
    const current = ++request;
    try {
      const next = await call({ kind: 'routes', sessionId });
      if (current !== request) return;
      const value = defaultDM(next.routes);
      // A new primary must never inherit an existing draft, even when the
      // host refreshes permissions while the editor has focus.
      if (value !== primary) {
        if (!state.draft.text && override !== '') override = undefined;
        if (state.draft.text) override = state.selected;
        if (value && nativeBusy()) override = '';
        primary = value;
      }
      view = next;
      if (override && !next.routes.some((r) => r.id === override) && !drafts.get(override)?.text) override = '';
    } catch {
      if (current !== request) return;
      view = { ...view, available: false };
    }
    publish();
  }
  function edit(route: string, text: string) {
    if (!route || state.selected !== route || state.draft.pending || state.draft.text === text) return;
    if (text) drafts.set(route, { text });
    else drafts.delete(route);
    publish();
  }
  async function send(route: string) {
    const { draft } = state;
    const text = draft.text.trim();
    const recipient = view.routes.find((r) => r.id === route);
    if (
      !route ||
      route !== state.selected ||
      !view.available ||
      draft.pending ||
      !recipient ||
      recipient.online === false ||
      !text ||
      text.length > (recipient.maxText ?? maxDesktopText) ||
      hasCredential(text)
    )
      return;
    const token = draft.token ?? nonce();
    drafts.set(route, { ...draft, token, pending: true, failed: false });
    publish();
    try {
      const result = await call({ kind: 'send', sessionId, route, nonce: token, text });
      if (!result.accepted) throw new Error('unconfirmed');
      drafts.delete(route);
      if (state.selected === route) focus++;
    } catch {
      // If the connection dropped after acknowledgement, retrying an
      // unchanged draft uses the original server idempotency key.
      drafts.set(route, { ...draft, token, pending: false, failed: true });
    }
    publish();
  }
  return {
    get: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    refresh,
    choose,
    edit,
    send,
    leave() {
      request++;
      // Group conversations and topics require a new selection on reopen.
      if (override && view.routes.find((r) => r.id === override)?.kind !== 'dm') override = undefined;
      if (override === undefined && nativeBusy()) override = '';
      publish();
    },
  };
}
export type ChannelDraft = ReturnType<typeof channelDraft>;
