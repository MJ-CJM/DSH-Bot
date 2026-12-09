// @vitest-environment jsdom
import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import { expect, it, vi } from 'vitest';
import { registerBotMainGuard } from '../../src/client/bot-main-guard.js';
import { bot } from './helpers.js';
import type { BotCatalog, BotCatalogEntry } from '../../src/client/state.js';

type Card = ComponentType<{ matched: { botId: string; sessionId: string; blank: boolean; unavailable: boolean }; t: (key: string) => string }>;

// Review on #92: A's automatic jump failed, then B's main mapping changed. The slot registration is replaced and A's
// card remounts; it must show the retry state instead of "opening" with no jump behind it.
it('a card remounted after a failed jump shows the retry state, not "opening" (#92 review)', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let entries: BotCatalogEntry[] = [{ bot: bot(), status: { id: 'alpha-bot', presetId: 'bot-alpha-bot', preset: { state: 'ok' }, mainSessionId: 'main' } }];
  const listeners = new Set<() => void>();
  const catalog = { getSnapshot: () => ({ entries, loaded: true, loading: false, pollIntervalMs: 0 }),
    watch: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    subscribe: () => () => {}, refresh: async () => {}, setPollIntervalMs: () => {}, dispose: () => {} } as unknown as BotCatalog;
  const cards: Card[] = [];
  const latest = () => { const card = cards.at(-1); if (!card) throw new Error('No card registered'); return card; };
  const ctx = new Context();
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: (options: { select: unknown }, card: Card) => {
      if (String(options.select).includes('otherBotConversation')) cards.push(card);
      return () => {};
    },
  } as never);
  const open = vi.fn(async () => { throw new Error('offline'); });
  registerBotMainGuard(ctx, catalog, () => {}, open);
  const matched = { botId: 'alpha-bot', sessionId: 'fresh', blank: true, unavailable: false };
  const t = (key: string) => key;
  const host = document.createElement('div'), root = createRoot(host);
  try {
    const First = latest();
    await act(async () => { root.render(<First matched={matched} t={t} />); });
    expect(open).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('chat.notMain');
    // B's main changes: the registration is replaced, so A's card mounts again from a new component.
    entries = [...entries, { bot: bot({ id: 'beta-bot', name: 'Beta Bot' }),
      status: { id: 'beta-bot', presetId: 'bot-beta-bot', preset: { state: 'ok' }, mainSessionId: 'beta-main' } }];
    for (const listener of [...listeners]) listener();
    const Second = latest();
    expect(Second).not.toBe(First);
    await act(async () => { root.render(<Second matched={matched} t={t} />); });
    expect(host.textContent).toContain('chat.notMain');
    expect(host.textContent).not.toContain('chat.openingMain');
    expect(open).toHaveBeenCalledOnce();
  } finally {
    act(() => root.unmount());
    await ctx.fiber.dispose();
  }
});

// Review on #92: A's first jump is still pending when the person leaves and picks A again in the same blank
// conversation. The first jump's late failure must not mark the second, still running, as failed.
it('a late failure of an earlier jump leaves the later jump in its opening state (#92 review)', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const entries: BotCatalogEntry[] = [{ bot: bot(), status: { id: 'alpha-bot', presetId: 'bot-alpha-bot', preset: { state: 'ok' }, mainSessionId: 'main' } }];
  const catalog = { getSnapshot: () => ({ entries, loaded: true, loading: false, pollIntervalMs: 0 }), watch: () => () => {},
    subscribe: () => () => {}, refresh: async () => {}, setPollIntervalMs: () => {}, dispose: () => {} } as unknown as BotCatalog;
  let card: Card | undefined, select: ((owner: { sessionId: string }) => unknown) | undefined;
  const ctx = new Context();
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: (options: { select: (owner: { sessionId: string }) => unknown }, value: Card) => {
      if (String(options.select).includes('otherBotConversation')) { card = value; select = options.select; }
      return () => {};
    },
  } as never);
  const jumps: Array<{ reject: (error: Error) => void }> = [];
  const open = vi.fn(() => new Promise<void>((_resolve, reject) => { jumps.push({ reject }); }));
  registerBotMainGuard(ctx, catalog, () => {}, open);
  const matched = { botId: 'alpha-bot', sessionId: 'fresh', blank: true, unavailable: false };
  const t = (key: string) => key;
  const host = document.createElement('div'), root = createRoot(host);
  try {
    const Jump = card as Card;
    await act(async () => { root.render(<Jump matched={matched} t={t} />); });
    expect(open).toHaveBeenCalledTimes(1);
    // The person leaves: the conversation stops matching and its record is cleared.
    await act(async () => { root.render(null); });
    select?.({ sessionId: 'fresh' });
    // Back to A in the same blank conversation: a second jump starts.
    await act(async () => { root.render(<Jump matched={matched} t={t} />); });
    expect(open).toHaveBeenCalledTimes(2);
    await act(async () => { jumps[0]?.reject(new Error('late')); });
    expect(host.textContent).toContain('chat.openingMain');
    // The second jump's own failure still shows the retry state.
    await act(async () => { jumps[1]?.reject(new Error('offline')); });
    expect(host.textContent).toContain('chat.notMain');
  } finally {
    act(() => root.unmount());
    await ctx.fiber.dispose();
  }
});
