// @vitest-environment jsdom
import { act, StrictMode, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import { expect, it, onTestFinished, vi } from 'vitest';
import { registerBotMainGuard } from '../../src/client/bot-main-guard.js';
import type { BotCatalog, BotCatalogEntry } from '../../src/client/state.js';
import { bot, button, click } from './helpers.js';

type Owner = { sessionId: string; pendingInteraction?: { kind: 'approval' } };
type CardProps = { matched: object; t: (key: string) => string };
type Entry = { select: (owner: Owner) => object | null; Card: ComponentType<CardProps> };
type Reply = { ok: true; value: { sessionId: string } } | { ok: false; error: { code: string } };
const success = (sessionId: string): Reply => ({ ok: true, value: { sessionId } });

function fixture() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const held = { id: 'bot-main', blank: true, retainedBy: { mainView: 1 }, projectionValues: { agentPreset: 'standard' } };
  const ordinary = { ...held, id: 'ordinary', retainedBy: { mainView: 0 } };
  const byId = { [held.id]: held, [ordinary.id]: ordinary };
  const alpha = bot();
  const status: NonNullable<BotCatalogEntry['status']> = {
    id: alpha.id, presetId: 'bot-alpha-bot', preset: { state: 'ok' },
    boundMainSessionId: held.id, mainSessionState: 'unavailable',
  };
  const refreshCatalog = vi.fn(async () => {});
  const catalog = {
    getSnapshot: () => ({ entries: [{ bot: alpha, status }], loaded: true }),
    watch: () => () => {}, refresh: refreshCatalog,
  } as unknown as BotCatalog;
  const resolveBlank = vi.fn<(...args: unknown[]) => Promise<Reply>>(async () => success(ordinary.id));
  const refreshSessions = vi.fn(async () => { byId[ordinary.id] = ordinary; });
  const refreshProjections = vi.fn(async (_id: string) => {});
  const openSession = vi.fn();
  let navigation = new AbortController();
  function beginNavigation() {
    navigation.abort();
    navigation = new AbortController();
    return navigation.signal;
  }
  const ctx = new Context();
  ctx.provide('remote.dshBot', { resolveWorkspaceBlank: resolveBlank } as never);
  ctx.provide('sessions', { list: { getSnapshot: () => ({ byId, ids: Object.keys(byId), phase: 'ready' }) },
    refresh: refreshSessions, refreshProjections } as never);
  ctx.provide('layout', { beginNavigation, panelInfo: { getSnapshot: () => ({ activePanelId: null }) } } as never);
  ctx.provide('uiWorkspace', { openSession } as never);
  const slots: Entry[] = [];
  ctx.provide('slots', {
    inject: (_name: string, register: () => () => void) => register(),
    register: ({ select }: Pick<Entry, 'select'>, Card: Entry['Card']) => {
      const entry = { select, Card };
      slots.push(entry);
      return () => { slots.splice(slots.indexOf(entry), 1); };
    },
  } as never);
  registerBotMainGuard(ctx, catalog, vi.fn(), vi.fn());
  const element = document.createElement('div'), root = createRoot(element);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    await ctx.fiber.dispose();
  });
  async function render(owner: Owner = { sessionId: held.id }) {
    await act(async () => {
      for (const { select, Card } of slots) {
        const matched = select(owner);
        if (matched) {
          root.render(<StrictMode><Card matched={matched} t={key => key} /></StrictMode>);
          return;
        }
      }
      root.render(null);
    });
  }
  return { alpha, held, ordinary, byId, status, resolveBlank, refreshSessions, refreshCatalog, refreshProjections, beginNavigation, openSession, element, render };
}

it('shows recovery instructions for a detached main without redirecting or opening another conversation', async () => {
  const f = fixture();
  f.status.mainSessionState = 'detached';
  f.status.mainSessionId = f.held.id;
  await f.render();
  expect(f.element.textContent).toContain('chat.restartMain');
  expect(f.element.textContent).not.toContain('chat.identityUnavailable');
  expect(f.resolveBlank).not.toHaveBeenCalled();
  expect(f.openSession).not.toHaveBeenCalled();
});

it('opens the distinct ordinary session returned for a reused blank Bot main, once', async () => {
  const f = fixture();
  await f.render();
  expect(f.resolveBlank).toHaveBeenCalledExactlyOnceWith({
    botId: f.alpha.id, botCreatedAt: f.alpha.createdAt, sessionId: f.held.id,
  });
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(f.ordinary.id);
});

it('refreshes both identity reads on a confirmed main and keeps that main selected', async () => {
  const f = fixture();
  f.resolveBlank.mockResolvedValue(success(f.held.id));
  f.refreshProjections.mockImplementation(async () => { f.held.projectionValues.agentPreset = f.status.presetId; });
  f.refreshCatalog.mockImplementation(async () => { f.status.mainSessionState = 'ready'; });
  await f.render();
  expect(f.refreshProjections).toHaveBeenCalledWith(f.held.id);
  expect(f.refreshCatalog).toHaveBeenCalled();
  await f.render();
  expect(f.element.childElementCount).toBe(0);
  expect(f.openSession).not.toHaveBeenCalled();
});

it('leaves ordinary sessions and native approvals to their own composer', async () => {
  const f = fixture();
  f.held.retainedBy.mainView = 0;
  f.ordinary.retainedBy.mainView = 1;
  await f.render({ sessionId: f.ordinary.id });
  expect(f.element.childElementCount).toBe(0);
  f.held.retainedBy.mainView = 1;
  f.ordinary.retainedBy.mainView = 0;
  await f.render({ sessionId: f.held.id, pendingInteraction: { kind: 'approval' } });
  expect(f.element.childElementCount).toBe(0);
  expect(f.resolveBlank).not.toHaveBeenCalled();
});

it.each(['history', 'embedded'] as const)('keeps a conflicting %s conversation protected without starting a recovery', async kind => {
  const f = fixture();
  if (kind === 'history') f.held.blank = false;
  else f.held.retainedBy.mainView = 0;
  await f.render();
  expect(f.element.querySelector('[data-bot-main-unavailable]')).not.toBeNull();
  expect(f.resolveBlank).not.toHaveBeenCalled();
  expect(f.openSession).not.toHaveBeenCalled();
});

it('retains the guard after a Host refusal and lets the user retry with Refresh', async () => {
  const f = fixture();
  f.resolveBlank.mockResolvedValueOnce({ ok: false, error: { code: 'bot/conflict' } });
  await f.render();
  expect(f.element.querySelector('[data-bot-main-unavailable]')).not.toBeNull();
  expect(f.openSession).not.toHaveBeenCalled();
  await click(button(f.element, 'bots.refresh'));
  expect(f.resolveBlank).toHaveBeenCalledTimes(2);
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(f.ordinary.id);
});

it('retries the confirmed ordinary destination after a failed session list refresh even when the original Bot main is ready', async () => {
  const f = fixture();
  delete f.byId[f.ordinary.id];
  f.refreshSessions.mockRejectedValueOnce(new Error('List unavailable'));
  await f.render();
  expect(f.refreshSessions).toHaveBeenCalledOnce();
  expect(f.openSession).not.toHaveBeenCalled();

  f.held.projectionValues.agentPreset = f.status.presetId;
  f.status.mainSessionState = 'ready';
  await f.render();
  expect(f.element.querySelector('[data-bot-main-unavailable]')).not.toBeNull();
  await click(button(f.element, 'bots.refresh'));

  expect(f.refreshSessions).toHaveBeenCalledTimes(2);
  expect(f.resolveBlank).toHaveBeenCalledOnce();
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(f.ordinary.id);
});

it('does not redirect a later navigation when the Host finishes the earlier request', async () => {
  const f = fixture();
  let complete!: (result: Reply) => void;
  f.resolveBlank.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  await f.render();
  expect(f.resolveBlank).toHaveBeenCalledOnce();
  f.beginNavigation();
  f.held.retainedBy.mainView = 0;
  await act(async () => complete(success(f.ordinary.id)));
  expect(f.openSession).not.toHaveBeenCalled();
});

it('keeps the composer covered if the Bot projection updates before the ordinary session is returned', async () => {
  const f = fixture();
  let complete!: (result: Reply) => void;
  f.resolveBlank.mockImplementation(() => new Promise(resolve => { complete = resolve; }));
  await f.render();
  f.held.projectionValues.agentPreset = f.status.presetId;
  f.status.mainSessionState = 'ready';
  await f.render();
  expect(f.element.querySelector('[data-bot-main-unavailable]')).not.toBeNull();
  expect(f.openSession).not.toHaveBeenCalled();
  await act(async () => complete(success(f.ordinary.id)));
  expect(f.openSession).toHaveBeenCalledExactlyOnceWith(f.ordinary.id);
});
