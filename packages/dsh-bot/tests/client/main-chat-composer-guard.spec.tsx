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
import { publishMainChatQuote } from '../../src/client/main-chat-handoff.js';
import { OPERATION_CODES } from '../../src/shared/operation-errors.js';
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
  record.persona.prefix = 'Role'; record.workInstructions = 'Work';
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
  type Refusal = 'lost' | 'invalid' | 'projection' | 'sign-in' | 'projected';
  let refusal: Refusal | undefined;
  const actions: DispatchActions = {
    allow: async () => {},
    watch: fn => { changes.add(fn); return () => changes.delete(fn); },
    request: async (_, op) => {
      calls.push(op);
      if (op.op === 'closeChat') page = { ...page, preference: undefined, chat: undefined };
      if (op.op === 'refreshConnections') page = { ...page, chatAvailable: true };
      if (op.op === 'inspectChat') return { ...page, inspection: {
        account: 'client', model: 'test', directory: op.directory, sources: [], inspectionId: 'verified',
      } };
      if (op.op === 'sendChat') {
        const outcome = refusal;
        refusal = undefined;
        if (outcome === 'lost') throw new Error('Request lost in transit');
        if (outcome === 'invalid') throw { code: OPERATION_CODES.invalid };
        if (outcome === 'sign-in') throw { code: OPERATION_CODES['codex-sign-in-required'] };
        if (outcome === 'projected') {
          page = { ...page, rows: [{ operationId: op.operationId, chatId: op.chatId, bot: owner, sessionId: 'main',
            state: 'failed', timelineCommandId: 'timeline', userText: op.text } as DispatchRow] };
          throw new Error('Reply lost after execution');
        }
        if (outcome === 'projection') {
          page = { ...page, rows: [{ operationId: op.operationId, chatId: op.chatId, state: 'failed', userText: op.text } as DispatchRow] };
          throw new Error('No timeline projection');
        }
        page = { ...page, rows: [{ operationId: op.operationId, chatId: op.chatId, state: 'completed', userText: op.text } as DispatchRow] };
        if (loseReply) throw new Error('response lost after execution');
      }
      return page;
    },
  };
  const ctx = new Context();
  type Chart = ComponentType<{ matched: { id: string }; t(key: string): string }>;
  let Route!: ComponentType<{ sessionId: string }>;
  let LeftControl!: ComponentType<{ sessionId: string; t(key: string): string }>;
  let Chart!: Chart, select!: (scope: { sessionId: string; pendingInteraction?: object }) => unknown;
  ctx.provide('slots', { inject: (_: string, fn: () => () => void) => fn(), register: (options: { name: string; select: typeof select }, component: Chart) => {
    if (options.name === 'conversation.session.header.utilities') Route = component as unknown as typeof Route;
    if (options.name === 'conversation.input.left') LeftControl = component as unknown as typeof LeftControl;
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
  document.body.appendChild(el);
  const root = createRoot(el);
  let renderKey = 0;
  const render = () => act(async () => { root.render(<>{withRoute && <Route sessionId="main" />}<Chart key={++renderKey} matched={{id: 'main'}} t={k => k} /></>); });
  const update = async () => { await act(async () => { await Promise.all([...changes].map(fn => fn())); }); };
  const toggle = async (id: string) => { page = { ...page, chat: binding(id), preference: { id, bot: owner, directory: '/project' } }; await update(); };
  release.push(async () => { await act(async () => root.unmount()); el.remove(); await ctx.fiber.dispose(); });
  await render();
  const patch = async (values: Partial<DispatchPage>) => { page = { ...page, ...values }; await update(); };
  const patchChat = async (values: Partial<NonNullable<DispatchPage['chat']>>) =>
    patch({ chat: { ...requireValue(page.chat), ...values } });
  const addReceipt = async (chatId?: string) => {
    page = { ...page, rows: [{ id: 'receipt', chatId, bot: owner, sessionId: 'main', memoryEpoch: 1, directory: '/source', state: 'completed', executor: 'codex', output: 'previous output A' } as DispatchRow] };
    await update();
  };
  const revoke = async () => {
    record.allowedExecutors = []; record.updatedAt++;
    page = { ...page, chatAvailable: false, chat: undefined };
    await update();
  };
  const renderLeft = () => act(async () => { root.render(<LeftControl sessionId="main" t={k => k} />); });
  return { el, render, renderLeft, patch, patchChat, refuse: (reason: Refusal) => { refusal = reason; }, toggle, calls, select, snapshot, addReceipt, revoke, key: draftKey(record, 'main'), lose: () => { loseReply = true; },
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
  await click(button(app.el, 'engine.settings'));
  await click(requireValue(app.el.querySelector<HTMLButtonElement>('[role="menuitem"]:last-of-type')));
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
  expect(button(app.el, 'engine.settings').getAttribute('aria-haspopup')).toBe('dialog');
  await click(button(app.el, 'engine.settings'));
  const dialog = requireValue(app.el.querySelector('dialog'));
  const codexTab = requireValue([...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent === 'Codex'));
  const dshTab = requireValue([...dialog.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(el => el.textContent === 'DSH'));
  expect(codexTab.disabled).toBe(true);
  expect(dshTab.tabIndex).toBe(0);
  expect(document.activeElement).toBe(dshTab);
  for (const tab of [codexTab, dshTab]) {
    const panel = requireValue(document.getElementById(requireValue(tab.getAttribute('aria-controls'))));
    expect(panel.getAttribute('aria-labelledby')).toBe(tab.id);
    expect(panel.hidden).toBe(tab !== dshTab);
  }
  await click(dshTab);
  expect(button(dialog, 'engine.useDsh').getAttribute('data-platform-variant')).toBe('primary');
  await click(button(dialog, 'engine.useDsh'));
  expect(app.select({ sessionId: 'main' })).toEqual({id: 'main'});
  await click(button(app.el, 'engine.adoptDraft'));
  expect(app.select({sessionId: 'main'})).toBeNull();
  expect(app.calls.filter(op => op.op !== 'list').map(op => op.op)).toEqual(['closeChat']);
});

it('renders a single engine menu button in the native composer without a duplicate plus button and uses a primary send button in Codex mode', async () => {
  const app = await mount();
  expect(button(app.el, 'engine.send').getAttribute('data-platform-variant')).toBe('primary');
  await app.renderLeft();
  const buttons = [...app.el.querySelectorAll('button')];
  expect(buttons).toHaveLength(1);
  expect(buttons[0]?.getAttribute('aria-label')).toBe('engine.settings');
  expect(buttons[0]?.textContent).not.toContain('＋');
  await click(requireValue(buttons[0]));
  const items = [...app.el.querySelectorAll('[role="menuitem"]')].map(el => el.textContent);
  expect(items).toEqual(['DSH', 'Codex', 'engine.newTask']);
});

type App = Awaited<ReturnType<typeof mount>>;
async function send(app: App, text: string) {
  await fill(app.input(), text);
  await click(button(app.el, 'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
}
async function enter(app: App) {
  await act(async () => { app.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
}
async function menu(app: App, label: string) {
  await click(button(app.el, 'engine.settings'));
  const item = [...app.el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === label);
  await click(requireValue(item));
  return requireValue(app.el.querySelector('dialog'));
}
async function chooseQuote(app: App) {
  const modal = await menu(app, 'mainChat.receipt');
  const select = requireValue(modal.querySelector('select'));
  expect(document.activeElement).toBe(select);
  await fill(select, 'receipt');
  await fill(requireValue(modal.querySelector('textarea')), 'previous output A');
  return modal;
}
it('never resends from check or Enter after a lost request; explicit retry reuses the same id', async () => {
  const app = await mount();
  app.refuse('lost');
  await send(app, 'lost before admission');
  await click(button(app.el, 'engine.checkSend'));
  await act(async () => { await vi.waitFor(() => expect(app.el.textContent).toContain('engine.noReceipt')); });
  expect(app.input().readOnly).toBe(true);
  expect(app.input().value).toBe('lost before admission');
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.el.textContent).toContain('engine.retrySend')); });
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
  await click(button(app.el, 'engine.retrySend'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(2)); });
  expect(app.input().value).toBe('');
  const sent = app.calls.filter(op => op.op === 'sendChat');
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});
it('keeps a refused draft editable even when the older Host omitted the size budget', async () => {
  const app = await mount();
  app.refuse('invalid');
  await send(app, 'x'.repeat(8200));
  expect(app.input().readOnly).toBe(false);
  expect(app.input().value).toHaveLength(8200);
  expect(readDraft(app.key)?.pending).toBeUndefined();
  expect(app.el.textContent).toContain('engine.sendRejected');
  await fill(app.input(), 'short enough');
  await click(button(app.el, 'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(2)); });
  expect(app.input().value).toBe('');
});
it('keeps the draft after an unprojected failure and lets the next explicit send start a new operation', async () => {
  const app = await mount();
  app.refuse('projection');
  await send(app, 'projection failed');
  await click(button(app.el, 'engine.checkSend'));
  await act(async () => { await vi.waitFor(() => expect(app.input().readOnly).toBe(false)); });
  expect(app.input().value).toBe('projection failed');
  expect(app.el.textContent).toContain('engine.sendFailed');
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
  await click(button(app.el, 'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(2)); });
  expect(app.input().value).toBe('');
  const sent = app.calls.filter(op => op.op === 'sendChat');
  expect(sent).toHaveLength(2);
  expect(sent[1]?.operationId).not.toBe(sent[0]?.operationId);
});
it('keeps a sign-in refusal editable and distinguishes it from an unknown response', async () => {
  const app = await mount();
  app.refuse('sign-in');
  await send(app, 'sign in');
  expect(app.input().value).toBe('sign in');
  expect(app.input().readOnly).toBe(false);
  expect(readDraft(app.key)?.pending).toBeUndefined();
  expect(app.el.textContent).toContain('engine.codexSignInRequired');
});
it('recognizes failed replies already admitted to the timeline without offering a duplicate retry', async () => {
  const app = await mount();
  app.refuse('projected');
  await send(app, 'failed after execution');
  await click(button(app.el, 'engine.checkSend'));
  await act(async () => { await vi.waitFor(() => expect(readDraft(app.key)).toBeUndefined()); });
  expect(app.input().value).toBe('');
  expect(app.el.textContent).not.toContain('engine.retrySend');
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
});
it('keeps disconnected input read-only with a reconnect action and can rediscover a missing Codex connection', async () => {
  const app = await mount();
  await app.patch({ chat: undefined });
  expect(app.input().readOnly).toBe(true);
  await click(button(app.el, 'engine.reconnectAction'));
  expect(app.el.querySelector('dialog')?.textContent).toContain('engine.verify');
  await click(button(app.el, 'actions.cancel'));
  await app.patch({ chatAvailable: false });
  const modal = await menu(app, 'Codex');
  await click(button(modal, 'engine.probe'));
  expect(app.calls.filter(op => op.op === 'refreshConnections')).toHaveLength(1);
  expect(modal.textContent).toContain('engine.verify');
  expect(app.calls.some(op => op.op === 'openChat')).toBe(false);
});
it.each(['binding', 'withdrawn'])('discards the open excerpt picker after a %s change', async reason => {
  const app = await mount();
  await app.addReceipt();
  await chooseQuote(app);
  if (reason === 'binding') await app.toggle('B');
  else await app.patch({ rows: [] });
  expect(app.el.querySelector('dialog')).toBeNull();
  await send(app, 'new message');
  expect(app.calls.find(op => op.op === 'sendChat')?.receipt).toBeUndefined();
});
it('uses a completed main-chat reply as a quotation and applies the Host budget before sending', async () => {
  const app = await mount();
  await app.patch({ maxTaskChars: 30 });
  await app.patchChat({ remainingTaskChars: 21 });
  await app.addReceipt('older-chat');
  const modal = await chooseQuote(app);
  await click(button(modal, 'engine.attach'));
  expect(document.activeElement).toBe(button(app.el, 'engine.settings'));
  await fill(app.input(), 'abc');
  expect(app.input().getAttribute('aria-invalid')).toBe('true');
  expect(app.el.textContent).toContain('engine.sharedCost');
  expect(button(app.el, 'engine.send').disabled).toBe(true);
  await enter(app);
  expect(app.calls.some(op => op.op === 'sendChat')).toBe(false);
  await send(app, '中🌲');
  expect(app.calls.find(op => op.op === 'sendChat')?.receipt?.excerpt).toBe('previous output A');
});
it('ignores stale timeline handoffs and removes retired quotations without copying them into the draft', async () => {
  const app = await mount();
  await app.addReceipt('older-chat');
  const excerpt = { id: 'receipt', excerpt: 'previous output A' };
  await act(async () => {
    expect(publishMainChatQuote('main', 'B', excerpt)).toBe(false);
    expect(publishMainChatQuote('main', 'A', { ...excerpt, excerpt: 'invented' })).toBe(false);
    expect(publishMainChatQuote('main', 'A', excerpt)).toBe(true);
  });
  expect(app.el.querySelector('details pre')?.textContent).toBe(excerpt.excerpt);
  expect(app.input().value).toBe('');
  await app.patch({ rows: [] });
  expect(app.el.querySelector('details pre')).toBeNull();
  expect(publishMainChatQuote('main', 'A', excerpt)).toBe(false);
});
it('cannot retry an unacknowledged quoted send without the original selection after remount', async () => {
  const app = await mount();
  await app.addReceipt();
  await click(button(await chooseQuote(app), 'engine.attach'));
  app.refuse('lost');
  await send(app, 'quoted send');
  await app.render();
  await click(button(app.el, 'engine.checkSend'));
  await act(async () => { await vi.waitFor(() => expect(app.el.textContent).toContain('engine.changedPayload')); });
  expect(app.el.textContent).not.toContain('engine.retrySend');
  await click(button(app.el, 'engine.editDraft'));
  expect(app.input().value).toBe('quoted send');
  expect(app.input().readOnly).toBe(false);
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
});
it('shows the current connection without opening a new thread and resets permissions when changing project', async () => {
  const app = await mount();
  await app.patchChat({ access: 'workspace-write', includeRole: true, includeInstructions: true });
  const first = await menu(app, 'Codex');
  expect(first.textContent).toContain('engine.currentConnection');
  expect(first.textContent).toContain('/project');
  await click(button(first, 'engine.keepChat'));
  expect(app.el.querySelector('dialog')).toBeNull();
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
  const second = await menu(app, 'Codex');
  const checks = [...second.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  expect(checks).toHaveLength(3);
  expect(checks.every(el => el.checked)).toBe(true);
  await fill(requireValue(second.querySelector<HTMLInputElement>('input:not([type="checkbox"])')), '/project-b');
  expect(checks.every(el => !el.checked)).toBe(true);
  expect(second.textContent).toContain('engine.newContext');
  await click(button(second, 'engine.verify'));
  await click(button(second, 'engine.useCodex'));
  expect(app.calls.find(op => op.op === 'openChat')).toMatchObject({
    directory: '/project-b', access: 'read-only', includeRole: false, includeInstructions: false, replaceChatId: 'A',
  });
});
it('ignores Enter while choosing Chinese text and blocks a repeated Enter', async () => {
  const app = await mount();
  await fill(app.input(), '核对分页');
  await act(async () => {
    for (const flags of [{ isComposing: true }, { keyCode: 229 }, { repeat: true }, { shiftKey: true }])
      app.input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, ...flags }));
  });
  expect(app.input().value).toBe('核对分页');
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
});
it('shows the first-turn room before a restart and needs confirmation to replace the thread', async () => {
  const app = await mount();
  await app.patch({maxTaskChars: 1});
  const dialog = await menu(app, 'Codex');
  await click(button(dialog, 'engine.restart'));
  expect(dialog.textContent).toContain('engine.contextTooLong');
  expect(button(dialog, 'engine.verify').disabled).toBe(true);
  await app.patch({maxTaskChars: 100});
  expect(dialog.textContent).toContain('engine.room');
  await click(button(dialog, 'engine.verify'));
  expect(app.calls.some(op => op.op === 'openChat')).toBe(false);
  await click(button(dialog, 'engine.useCodex'));
  expect(app.calls.find(op => op.op === 'openChat')).toMatchObject({ restart: true, replaceChatId: 'A', inspectionId: 'verified' });
});
