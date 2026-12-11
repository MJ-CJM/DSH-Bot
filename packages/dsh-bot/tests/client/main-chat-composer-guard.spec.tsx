// @vitest-environment jsdom
import { webcrypto } from 'node:crypto';
import { act, type ComponentType } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import { afterEach, expect, it, vi } from 'vitest';
import type { DispatchOperation, DispatchPage, DispatchRow } from '../../src/shared/external-dispatch.js';
import type { BotCatalog } from '../../src/client/state.js';
import type { DispatchActions } from '../../src/client/components/ExternalDispatch.js';
import { registerCodexMainChat } from '../../src/client/codex-main-chat.js';
import { draftKey, readDraft } from '../../src/client/main-chat-draft.js';
import { bot, button, click, fill } from './helpers.js';
import { requireValue } from './test-required.js';

const release: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of release.splice(0)) await fn(); sessionStorage.clear(); vi.unstubAllGlobals(); });
async function mount(withRoute = false) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('crypto', webcrypto);
  const knownSessions = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => knownSessions.get(key) ?? null, setItem: (key: string, value: string) => knownSessions.set(key, value) });
  const record = bot({ id: 'researcher', name: 'Researcher', allowedExecutors: ['codex'] });
  const snapshot = { entries: [{ bot: record, status: { mainSessionId: 'main' } }], loaded: true };
  const catalog = { getSnapshot: () => snapshot, observe: () => () => {} } as unknown as BotCatalog;
  const owner = { botId: record.id, botCreatedAt: record.createdAt };
  const binding = (id: string) => ({ id, account: 'client', model: 'test', directory: '/project', sources: [], access: 'read-only' as const, includeRole: false, includeInstructions: false });
  let page: DispatchPage = { kind: 'dispatch', enabled: true, online: true, previewChars: 500, connections: [], rows: [], sessionId: 'main',
    chatAvailable: true, chat: binding('A'), preference: { id: 'A', directory: '/project', bot: owner } };
  let state = { draft: '', phase: 'plain', attachmentIds: [] };
  const inputListeners = new Set<() => void>(), changes = new Set<() => Promise<void>>();
  const calls: DispatchOperation[] = [];
  let loseReply = false;
  const actions: DispatchActions = {
    allow: async () => {},
    watch: fn => { changes.add(fn); return () => changes.delete(fn); },
    request: async (_, op) => {
      calls.push(op);
      if (op.op === 'closeChat') page = { ...page, preference: undefined, chat: undefined };
      if (op.op === 'sendChat') {
        page = { ...page, rows: [{ operationId: op.operationId, chatId: op.chatId, state: 'completed', userText: op.text } as DispatchRow] };
        if (loseReply) throw new Error('response lost after execution');
      }
      return page;
    },
  };
  const ctx = new Context();
  type Chart = ComponentType<{ matched: { id: string }; t(key: string): string }>;
  let Route!: ComponentType<{ sessionId: string }>;
  let Chart!: Chart, select!: (scope: { sessionId: string; pendingInteraction?: object }) => unknown;
  ctx.provide('slots', { inject: (_: string, fn: () => () => void) => fn(), register: (options: { name: string; select: typeof select }, component: Chart) => {
    if (options.name === 'conversation.session.header.utilities') Route = component as unknown as typeof Route;
    if (options.name === 'conversation.composer') { Chart = component; select = options.select; }
    return () => {};
  }} as never);
  ctx.provide('sessions', { binding: () => ({ctx}), list: { getSnapshot: () => ({byId: {
    main: { projectionValues: { agentPreset: 'bot-researcher' } }, ordinary: { projectionValues: { agentPreset: 'standard' } },
    child: { parentId: 'main', projectionValues: { agentPreset: 'bot-researcher' } },
  }}) } } as never);
  ctx.provide('conversation', { input: { for: () => ({ state: { getSnapshot: () => state, subscribe: (fn: () => void) => {
    inputListeners.add(fn); return () => inputListeners.delete(fn);
  }}, setDraft: (draft: string) => { state = {...state, draft}; for (const fn of [...inputListeners]) fn(); } }) } } as never);
  registerCodexMainChat(ctx, catalog, actions);
  const el = document.createElement('div');
  const root = createRoot(el);
  let renderKey = 0;
  const render = () => act(async () => { root.render(<>{withRoute && <Route sessionId="main" />}<Chart key={++renderKey} matched={{id: 'main'}} t={k => k} /></>); });
  const update = async () => { await act(async () => { await Promise.all([...changes].map(fn => fn())); }); };
  const toggle = async (id: string) => { page = { ...page, chat: binding(id), preference: { id, bot: owner, directory: '/project' } }; await update(); };
  release.push(async () => { await act(async () => root.unmount()); await ctx.fiber.dispose(); });
  await render();
  const addReceipt = async () => {
    page = { ...page, rows: [{ id: 'receipt', state: 'completed', executor: 'codex', output: 'previous output A' } as DispatchRow] };
    await update();
  };
  const revoke = async () => {
    record.allowedExecutors = []; record.updatedAt++;
    page = { ...page, chatAvailable: false, chat: undefined };
    await update();
  };
  return { el, render, toggle, calls, select, snapshot, addReceipt, revoke, key: draftKey(record, 'main'), lose: () => { loseReply = true; },
    input: () => requireValue(el.querySelector('textarea')) };
}
it('reconciles a lost reply on entry after remount and never sends a second request', async () => {
  const app = await mount();
  await fill(app.input(), 'fix pagination');
  app.lose();
  await click(button(app.el, 'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(readDraft(app.key)?.pending).toBeDefined()); });
  await app.render();
  expect(app.input().value).toBe('fix pagination');
  await click(button(app.el, 'engine.checkSend'));
  await act(async () => { await vi.waitFor(() => expect(app.input().value).toBe('')); });
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
});
it('holds a draft on a new binding; adoption alone does not send', async () => {
  const app = await mount();
  await fill(app.input(), 'use old workspace');
  await app.toggle('B');
  expect(app.input().readOnly).toBe(true);
  await act(async () => { app.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
  await click(button(app.el, 'engine.adoptDraft'));
  expect(app.input().readOnly).toBe(false);
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
  expect(readDraft(app.key)?.target).toBe('B');
});
it('leaves ordinary sessions, child sessions and native approvals available during a cold catalog read', async () => {
  const app = await mount();
  app.snapshot.entries.length = 0;
  app.snapshot.loaded = false;
  expect(app.select({sessionId: 'main'})).toEqual({id: 'main'});
  expect(app.select({sessionId: 'ordinary'})).toBeNull();
  expect(app.select({sessionId: 'child'})).toBeNull();
  expect(app.select({sessionId: 'main', pendingInteraction: {}})).toBeNull();
});

it('removes an attached excerpt when the account or project binding changes even if the old receipt is still visible', async () => {
  const app = await mount();
  await app.addReceipt();
  await click(button(app.el, 'engine.actions'));
  await click(button(app.el, 'mainChat.receipt'));
  const modal = requireValue(app.el.querySelector('dialog'));
  await fill(requireValue(modal.querySelector('select')), 'receipt');
  await fill(requireValue(modal.querySelector('textarea')), 'previous output A');
  await click(button(modal, 'engine.attach'));
  expect(app.el.querySelector('details pre')?.textContent).toBe('previous output A');
  await app.toggle('B');
  expect(app.el.querySelector('details pre')).toBeNull();
  await fill(app.input(), 'fresh request');
  await click(button(app.el, 'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
  const sent = app.calls.find(op => op.op === 'sendChat');
  expect(sent?.chatId).toBe('B');
  expect(sent?.receipt).toBeUndefined();
});

it('keeps a revoked Codex draft out of DSH and restores the native composer after explicit adoption', async () => {
  const app = await mount(true);
  await fill(app.input(), 'workspace A only');
  await app.revoke();
  expect(app.select({ sessionId: 'main' })).toEqual({id: 'main'});
  expect(button(app.el, 'engine.send').disabled).toBe(true);
  expect(app.el.querySelector('[aria-label="engine.actions"]')).toBeNull();
  await click(button(app.el, 'engine.settings'));
  const dialog = requireValue(app.el.querySelector('dialog'));
  const selector = requireValue(dialog.querySelector('select'));
  expect(selector.querySelector<HTMLOptionElement>('[value="codex"]')?.disabled).toBe(true);
  await fill(selector, 'dsh');
  await click(button(dialog, 'engine.useDsh'));
  expect(app.select({ sessionId: 'main' })).toEqual({id: 'main'});
  await click(button(app.el, 'engine.adoptDraft'));
  expect(app.select({sessionId: 'main'})).toBeNull();
  expect(app.calls.filter(op => op.op !== 'list').map(op => op.op)).toEqual(['closeChat']);
});
