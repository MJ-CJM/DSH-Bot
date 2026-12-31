import { required } from '../fixtures/required.js';
import { expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import { otherBotConversation, registerBotMainGuard, unavailableBotMain } from '../../src/client/bot-main-guard.js';
import { bot } from './helpers.js';
import type { BotCatalog, BotCatalogEntry } from '../../src/client/state.js';

it('pauses only a persisted Bot main with missing identity and leaves native approvals in control', () => {
  const entry: BotCatalogEntry = { bot: bot(), status: { id: 'alpha-bot', presetId: 'bot-alpha-bot',
    preset: { state: 'ok' }, boundMainSessionId: 'held-main', mainSessionState: 'unavailable' } };
  const check = (sessionId: string, preset?: string, pendingInteraction?: never) =>
    unavailableBotMain({ sessionId: sessionId as never, pendingInteraction }, [entry], preset);
  expect(check('held-main', 'standard')).toEqual({ botId: 'alpha-bot' });
  expect(check('held-main')).toEqual({ botId: 'alpha-bot' });
  expect(check('unrelated-main', 'standard')).toBeNull();
  expect(check('held-main', 'standard', { kind: 'approval' } as never)).toBeNull();
  required(entry.status).mainSessionState = 'ready';
  expect(check('held-main', 'bot-alpha-bot')).toBeNull();
  expect(check('held-main', 'standard')).toEqual({ botId: 'alpha-bot' });
});

it('keeps the exact detached main readable and pauses sending without intercepting approvals', () => {
  const entry: BotCatalogEntry = { bot: bot(), status: { id: 'alpha-bot', presetId: 'bot-alpha-bot',
    preset: { state: 'ok' }, mainSessionId: 'held-main', boundMainSessionId: 'held-main', mainSessionState: 'detached' } };
  const current = { sessionId: 'held-main' as never, pendingInteraction: undefined };
  expect(unavailableBotMain(current, [entry], 'bot-alpha-bot', true)).toEqual({ botId: 'alpha-bot', detached: true });
  expect(unavailableBotMain({ ...current, pendingInteraction: { kind: 'approval' } as never }, [entry])).toBeNull();
  expect(unavailableBotMain({ ...current, sessionId: 'other' as never }, [entry])).toBeNull();
  required(entry.status).mainSessionState = 'ready';
  expect(unavailableBotMain(current, [entry], 'bot-alpha-bot')).toBeNull();
});

it('points another conversation in a Bot mode to that Bot main conversation (#92 one entry)', () => {
  const entry: BotCatalogEntry = { bot: bot(), status: { id: 'alpha-bot', presetId: 'bot-alpha-bot',
    preset: { state: 'ok' }, mainSessionId: 'main', boundMainSessionId: 'main', mainSessionState: 'ready' } };
  const check = (sessionId: string | undefined, preset?: string, pendingInteraction?: never, blank?: boolean, child?: boolean) =>
    otherBotConversation({ sessionId: sessionId as never, pendingInteraction }, [entry], preset, blank, child);
  expect(check('side', 'bot-alpha-bot')).toEqual({ botId: 'alpha-bot', sessionId: 'side', blank: false, unavailable: false });
  // A new conversation switched to the Bot in the native mode picker is still blank: it opens the main one.
  expect(check('fresh', 'bot-alpha-bot', undefined, true)).toEqual({ botId: 'alpha-bot', sessionId: 'fresh', blank: true, unavailable: false });
  // A running delegation's child session uses the Bot preset; the person can still add to it (#92 review).
  expect(check('child', 'bot-alpha-bot', undefined, false, true)).toBeNull();
  // The main conversation, other modes, the blank draft page and native approvals keep the native composer.
  expect(check('main', 'bot-alpha-bot')).toBeNull();
  expect(check('side', 'standard')).toBeNull();
  expect(check('side')).toBeNull();
  expect(check(undefined, 'bot-alpha-bot')).toBeNull();
  expect(check('side', 'bot-alpha-bot', { kind: 'approval' } as never)).toBeNull();
  // A Bot without a main conversation adopts the first one, so nothing points elsewhere yet.
  entry.status = { id: 'alpha-bot', presetId: 'bot-alpha-bot', preset: { state: 'ok' } };
  expect(check('side', 'bot-alpha-bot')).toBeNull();
  // A saved main that no longer opens is flagged, so the card offers recovery instead of opening it (#92 review).
  entry.status = { ...entry.status, boundMainSessionId: 'held-main', mainSessionState: 'unavailable' };
  expect(check('side', 'bot-alpha-bot')).toEqual({ botId: 'alpha-bot', sessionId: 'side', blank: false, unavailable: true });
});

it('selects again when the Bot catalog arrives after the conversation rendered (desktop 2026-12-09)', async () => {
  let entries: BotCatalogEntry[] = [];
  const listeners = new Set<() => void>();
  const catalog = { getSnapshot: () => ({ entries, loaded: true, loading: false, pollIntervalMs: 0 }),
    watch: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    subscribe: () => () => {}, refresh: async () => {}, setPollIntervalMs: () => {}, dispose: () => {} } as unknown as BotCatalog;
  const releases = vi.fn(), registered: string[] = [];
  const ctx = new Context();
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: (options: { select: unknown }) => { registered.push(String(options.select).includes('otherBotConversation') ? 'other' : 'unavailable');
      return () => releases(); },
  } as never);
  registerBotMainGuard(ctx, catalog, () => {}, async () => {});
  expect(registered).toEqual(['unavailable', 'other']);
  const notify = () => { for (const listener of [...listeners]) listener(); };
  notify();
  expect(registered).toHaveLength(2);
  entries = [{ bot: bot(), status: { id: 'alpha-bot', presetId: 'bot-alpha-bot', preset: { state: 'ok' }, mainSessionId: 'main' } }];
  notify();
  expect(registered).toEqual(['unavailable', 'other', 'other']);
  expect(releases).toHaveBeenCalledTimes(1);
  await ctx.fiber.dispose();
  expect(listeners.size).toBe(0);
});
