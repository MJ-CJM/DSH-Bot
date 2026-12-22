import type { DispatchRow } from '../shared/external-dispatch.js';
import type { BotKey } from '../shared/identity.js';

type Surface = 'conversation' | 'panel';
type Receipt = Pick<DispatchRow, 'bot' | 'sessionId' | 'id'>;

// Only actual mounted components are targets. A copied attribute in message
// content cannot register a target or expose identifiers through the DOM.
const mounted = new WeakMap<HTMLElement, string>();
const key = (owner: BotKey, sessionId: string, id: string, surface: Surface) =>
  JSON.stringify([owner.botId, owner.botCreatedAt, sessionId, id, surface]);

/** Opening a manual receipt may require mounting the form for the first time. */
export function receiptForm(owner: BotKey, sessionId: string) {
  const identity = key(owner, sessionId, '', 'panel');
  return (node: HTMLDetailsElement | null) => { if (node) mounted.set(node, identity); };
}

export function revealForm(owner: BotKey, sessionId: string) {
  const candidates = [...document.querySelectorAll<HTMLDetailsElement>('details[data-bot-work-form]')]
    .filter(node => mounted.get(node) === key(owner, sessionId, '', 'panel') &&
      !node.closest('[inert],[hidden],[aria-hidden="true"]') && node.checkVisibility?.() !== false);
  const [target] = candidates;
  if (!target || candidates.length !== 1) return false;
  target.open = true;
  return true;
}

export function receiptAnchor(row: Receipt, surface: Surface) {
  const identity = key(row.bot, row.sessionId, row.id, surface);
  let current: HTMLElement | null = null;
  return {
    'data-bot-receipt-anchor': surface,
    tabIndex: -1,
    ref(node: HTMLElement | null) {
      if (current) mounted.delete(current);
      current = node;
      if (node) mounted.set(node, identity);
    },
  };
}

function findTarget(identity: string, closingModal: boolean) {
  const candidates = [...document.querySelectorAll<HTMLElement>('[data-bot-receipt-anchor]')].filter(node =>
    mounted.get(node) === identity && !node.closest(closingModal ? '[hidden]' : '[inert],[hidden],[aria-hidden="true"]'));
  return candidates.length === 1 ? candidates[0] : undefined;
}

/** While a task dialog is open, its originating conversation may be inert. */
export function hasReceiptBehindDialog(owner: BotKey, sessionId: string, dispatchId: string) {
  return !!findTarget(key(owner, sessionId, dispatchId, 'conversation'), true);
}

/** Navigate within the mounted view only. Never opens a session or runs a command. */
export function locateReceipt(owner: BotKey, sessionId: string, dispatchId: string, surface: Surface = 'conversation') {
  if (!sessionId || !dispatchId || typeof document === 'undefined') return false;
  const identity = key(owner, sessionId, dispatchId, surface);
  const target = findTarget(identity, false);
  if (!target) return false;
  if (surface === 'panel') {
    // A form-only task can live in both the collapsed form and its history.
    const panel = target.closest('[data-bot-panel]');
    if (panel) {
      for (let parent = target.parentElement; parent && parent !== panel; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
    }
  }
  if (!target.isConnected || target.closest('details:not([open])') ||
      target.checkVisibility?.({ visibilityProperty: true }) === false) return false;
  target.focus({ preventScroll: true });
  if (document.activeElement !== target || mounted.get(target) !== identity) return false;
  target.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  return true;
}
