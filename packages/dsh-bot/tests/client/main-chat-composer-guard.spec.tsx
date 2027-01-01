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
async function mount(withRoute: boolean | 'blank-dsh' = false, delegated = true, engines?: DispatchActions['engines'], workStatus?: DispatchActions['workStatus']) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal('crypto', webcrypto);
  const knownSessions = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => knownSessions.get(key) ?? null, setItem: (key: string, value: string) => knownSessions.set(key, value) });
  const record = bot({ id: 'researcher', name: 'Researcher', ...(delegated ? {allowedExecutors: ['codex'] as ['codex']} : {}) });
  record.persona.prefix = 'Role'; record.workInstructions = 'Work';
  const snapshot = { entries: [{ bot: record, status: { mainSessionId: 'main' } }], loaded: true };
  const catalog = { getSnapshot: () => snapshot, observe: () => () => {} } as unknown as BotCatalog;
  const owner = { botId: record.id, botCreatedAt: record.createdAt };
  const binding = (id: string) => ({ id, account: 'client', model: 'test', directory: '/project', sources: [], access: 'read-only' as const, includeRole: false, includeInstructions: false });
  const blank = withRoute === 'blank-dsh';
  let page: DispatchPage = { kind: 'dispatch', enabled: true, online: true, previewChars: 500, connections: [], rows: [], sessionId: 'main',
    chatAvailable: true, ...(blank ? {} : { chat: binding('A'), preference: { id: 'A', directory: '/project', bot: owner } }) };
  let state = { draft: '', phase: 'plain', attachmentIds: [] };
  const inputListeners = new Set<() => void>(), changes = new Set<() => Promise<void>>();
  const calls: DispatchOperation[] = [];
  let paused: { op: DispatchOperation['op']; wait: Promise<void> } | undefined;
  const pause = (op: DispatchOperation['op']) => {
    let resume!: () => void;
    paused = { op, wait: new Promise<void>(resolve => { resume = resolve; }) };
    return () => act(async () => { resume(); });
  };
  const previews: string[] = [];
  let loseReply = false;
  type Refusal = 'lost' | 'invalid' | 'projection' | 'sign-in' | 'projected';
  let refusal: Refusal | undefined;
  const insertQuote = vi.fn<NonNullable<DispatchActions['insertQuote']>>(() => true);
  const actions: DispatchActions = {
    engines, workStatus, insertQuote,
    workQuery:text=>text==='研究员的进度'?{topic:'progress',bot:owner}:undefined,
    allow: async () => {},
    watch: fn => { changes.add(fn); return () => changes.delete(fn); },
    request: async (_, op) => {
      calls.push(op);
      if (paused?.op === op.op) await paused.wait;
      if (op.op === 'closeChat') page = { ...page, preference: undefined, chat: undefined };
      if (op.op === 'refreshConnections') page = { ...page, chatAvailable: true };
      if (op.op === 'inspectChat') return { ...page, inspection: {
        account: 'client', model: 'test', directory: op.directory, sources: [], inspectionId: 'verified',
        ...page.inspection,
      } };
      if (op.op === 'readMaterials') return { ...page, receivedMemories:['Previously sent'] };
      if (op.op === 'planChat') {
        const memory = `Selected memory for ${op.text}`;
        const added = op.text.startsWith('ordinary') || op.omit?.includes('selected') ? 0 : 1;
        const received = page.chat?.received ?? 0;
        const restrictedHistory = page.chat?.restrictedHistory;
        const needsConsent = added || (restrictedHistory && !page.chat?.contextSent);
        if (op.previewOnly && !op.omit?.length) previews.push(op.text);
        return { ...page, plan: {
          id: (op.previewOnly ? 'draft-' : 'approved-') + op.operationId, stamp: op.operationId + page.chat?.model,
          text: added ? memory : op.text, added, received, memories: added ? [memory] : [],
          restrictedHistory, keys: added ? ['selected'] : [], mode: needsConsent ? 'confirm' : received || restrictedHistory ? 'continue' : 'direct',
        } };
      }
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
    if (options.name === 'conversation.input.dock') Route = component as unknown as typeof Route;
    if (options.name === 'conversation.input.left') LeftControl = component as unknown as typeof LeftControl;
    if (options.name === 'conversation.composer') { Chart = component; select = options.select; }
    return () => {};
  }} as never);
  ctx.provide('sessions', { binding: () => ({ctx}), list: { getSnapshot: () => ({byId: {
    main: { blank, projectionValues: { agentPreset: 'bot-researcher' } }, ordinary: { projectionValues: { agentPreset: 'standard' } },
    child: { parentId: 'main', projectionValues: { agentPreset: 'bot-researcher' } },
  }}) } } as never);
  const setDraft = (draft: string) => { state = { ...state, draft }; for (const fn of [...inputListeners]) fn(); };
  ctx.provide('conversation', { input: { for: () => ({ state: { getSnapshot: () => state, subscribe: (fn: () => void) => {
    inputListeners.add(fn); return () => inputListeners.delete(fn);
  }}, setDraft }) } } as never);
  const reserve = registerCodexMainChat(ctx, catalog, actions);
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  let renderKey = 0;
  const render = () => act(async () => { root.render(<>
    {withRoute && <Route sessionId="main" />}
    {(!blank || !!select({ sessionId: 'main' })) && <Chart key={++renderKey} matched={{id: 'main'}} t={k => k} />}
  </>); });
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
  return { el, render, renderLeft, patch, patchChat, refuse: (reason: Refusal) => { refusal = reason; }, toggle, calls, previews, select, snapshot, reserve, addReceipt, revoke, key: draftKey(record, 'main'), lose: () => { loseReply = true; },
    pause, setDraft, insertQuote, input: () => requireValue(el.querySelector('textarea')) };
}
it('reserves only a freshly opened main while a warm catalog still omits the new Bot', async () => {
  const app = await mount();
  const session = { sessionId: 'new-main' };
  expect(app.select(session)).toBeNull();
  const done = app.reserve(session.sessionId);
  expect(app.select(session)).toEqual({ id: 'new-main' });
  expect(app.select({ ...session, pendingInteraction: {} })).toBeNull();
  expect(app.select({ sessionId: 'ordinary' })).toBeNull();
  expect(app.select({ sessionId: 'child' })).toBeNull();
  done?.();
  expect(app.select(session)).toBeNull();
});
it('keeps the initial input gated through overlapping opens and defers to the actual engine as soon as known', async () => {
  const app = await mount('blank-dsh');
  const session = { sessionId: 'main' };
  const rows = app.snapshot.entries.splice(0);
  const first = app.reserve('main'), second = app.reserve('main');
  second?.();
  expect(app.select(session)).toEqual({ id: 'main' });
  app.snapshot.entries.push(...rows);
  expect(app.select(session)).toBeNull();
  first?.();
  await act(async () => app.setDraft('newly created session'));
  expect(readDraft(app.key)?.target).toBe('dsh');
  await app.toggle('B');
  expect(app.select(session)).toEqual({ id: 'main' });
});
it('releases a blank Bot session to DSH without a header and protects the native draft on engine changes', async () => {
  const app = await mount('blank-dsh');
  const session = { sessionId: 'main' };
  expect(app.calls[0]?.op).toBe('list');
  expect(app.select(session)).toBeNull();
  await app.render();
  expect(app.el.querySelector('[data-main-chat-composer]')).toBeNull();
  await act(async () => app.setDraft('first DSH message'));
  expect(readDraft(app.key)?.target).toBe('dsh');
  expect(app.select(session)).toBeNull();

  await app.toggle('B');
  expect(app.select(session)).toEqual({ id: 'main' });
  await app.render();
  expect(app.input().value).toBe('first DSH message');
  expect(app.input().readOnly).toBe(true);
  expect(button(app.el, 'engine.send').disabled).toBe(true);
  await app.patch({ preference: undefined, chat: undefined });
  expect(app.select(session)).toBeNull();
  await act(async () => app.setDraft(''));
  expect(readDraft(app.key)).toBeUndefined();
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
});
it('keeps the owner work card local and refreshes without a chat send or material preview',async()=>{
  const read=vi.fn(async()=>[{name:'Researcher',bot:{botId:'researcher',botCreatedAt:5},engine:'OpenCode',at:1,
    partial:false,items:[{kind:'group' as const,state:'running' as const,title:'Progress test'}]}]);
  const app=await mount(false,true,undefined,{read,open:vi.fn(),draft:vi.fn(),watch:vi.fn()});
  await fill(app.input(),'研究员的进度');
  expect(app.el.textContent).toContain('workStatus.localHint');
  await click(button(app.el,'engine.send'));
  expect(app.el.textContent).toContain('Progress test');
  expect(app.input().value).toBe('');
  expect(readDraft(app.key)).toBeUndefined();
  expect(read).toHaveBeenCalledOnce();
  await click(button(app.el,'workStatus.refresh'));
  expect(read).toHaveBeenCalledTimes(2);
  expect(app.calls.every(op=>op.op==='list')).toBe(true);
});
it('reconciles a lost reply on entry after remount and never sends a second request', async () => {
  const app = await mount();
  await fill(app.input(), 'fix pagination');
  app.lose();
  await click(button(app.el, 'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(readDraft(app.key)?.pending).toBeDefined()); });
  await app.render();
  expect(app.input().value).toBe('fix pagination');
  await checkReceipt(app);
  expect(app.input().value).toBe('');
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
  expect(button(app.el, 'engine.settings').getAttribute('aria-haspopup')).toBe('menu');
  const dialog = await menu(app, 'DSH');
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

it('offers collapsed opt-in exchanges and attaches the selected ones once in conversation order', async () => {
  const app = await mount(true);
  const bot = requireValue(app.snapshot.entries[0]).bot;
  const rows = ['new', 'middle', 'old'].map(id => ({
    id, sessionId: 'main', bot: { botId: bot.id, botCreatedAt: bot.createdAt },
    executor: 'codex', state: 'completed', timelineCommandId: id, chatId: 'A',
    userText: `${id} question`, output: `${id} reply`, memoryEpoch: 1,
  } as DispatchRow));
  await app.patch({ rows });
  const dialog = await menu(app, 'DSH');
  const check = (id: string) => requireValue([...dialog.querySelectorAll('label')]
    .find(el => el.textContent?.includes(`${id} question`))?.querySelector('input'));
  expect(check('old').checked).toBe(false);
  expect(dialog.querySelectorAll('details:not([open]) pre')).toHaveLength(3);
  await click(check('new'));
  await click(check('old'));
  expect(app.insertQuote).not.toHaveBeenCalled();
  await click(button(dialog, 'engine.useDsh'));
  expect(app.insertQuote).toHaveBeenCalledExactlyOnceWith(bot, 'main',
    'materials.you · old question\nResearcher · old reply\n\nmaterials.you · new question\nResearcher · new reply', { label: 'engine.returnMany', heading: 'materials.quote' });
  expect(app.calls.filter(op => op.op !== 'list')).toMatchObject([{ op: 'closeChat', bringBack: ['new', 'old'] }]);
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
  expect(items).toEqual(['DSH', 'Codex', 'statistics.engines', 'engine.newTask']);
});

it('shows both engines without offering task delegation on a Bot with no allowlist', async () => {
  const app = await mount(true, false);
  await app.patch({chat: undefined, preference: undefined});
  await app.renderLeft();
  await click(button(app.el, 'engine.settings'));
  const items = [...app.el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  expect(items.map(i => i.textContent)).toEqual(['DSH','Codex','statistics.engines']);
  const codex = requireValue(items.find(i => i.textContent === 'Codex'));
  expect(codex.disabled).toBe(false);
  await click(codex);
  const dialog = requireValue(app.el.querySelector('dialog'));
  expect(dialog.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Codex');
});

type App = Awaited<ReturnType<typeof mount>>;
it('opens the same account review from an engine row and the menu without changing the Bot on cancel', async () => {
  const app = await mount(false, false, async () => ({
    kind: 'engines', available: true, connections: [], builtins: [
      {engine: 'codex', status: 'ready', users: []},
      {engine: 'opencode', status: 'identity', users: ['Researcher']},
    ],
  }));
  await app.patch({products: [
    {engine: 'opencode', status: 'identity', project: false, write: false, group: false},
  ]});
  const list = await menu(app, 'acp.manage');
  expect(list.querySelector('[aria-current=true]')?.textContent).toContain('Codex');
  const choice = requireValue([...list.querySelectorAll('button')].find(b => b.textContent?.includes('acp.verify')));
  await click(choice);
  const review = requireValue(app.el.querySelector('dialog'));
  expect(review.textContent).toContain('engine.product.detect');
  const content = review.textContent;
  await click(button(review, 'actions.cancel'));
  const direct = await menu(app, 'OpenCode');
  expect(direct.textContent).toBe(content);
  await click(button(direct, 'actions.cancel'));
  expect(button(app.el, 'engine.settings').textContent).toContain('Codex');
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
});

it('blocks a switch if a turn starts while the picker is open and allows viewing details', async () => {
  const app = await mount(false, false, async () => ({
    kind: 'engines', available: true, connections: [], builtins: [{engine: 'codex', status: 'ready', users: []}],
  }));
  const list = await menu(app, 'acp.manage');
  const dsh = requireValue([...list.querySelectorAll('button')].find(b => b.textContent?.startsWith('DSH')));
  expect(dsh.disabled).toBe(false);
  await app.patch({rows: [{chatId: 'A', state: 'running'} as DispatchRow]});
  expect(dsh.disabled).toBe(true);
  await click(button(list, 'acp.detailsFor'));
  expect(button(list, 'acp.use').disabled).toBe(true);
  await click(button(list, 'acp.back'));
  await app.patch({rows: []});
  await click(requireValue([...list.querySelectorAll('button')].find(b => b.textContent?.startsWith('DSH'))));
  await click(button(requireValue(app.el.querySelector('dialog')), 'engine.useDsh'));
  expect(app.calls.filter(op => op.op !== 'list').map(op => op.op)).toEqual(['closeChat']);
});
async function send(app: App, text: string) {
  await fill(app.input(), text);
  await click(button(app.el, 'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
}
// Hold the real fingerprint computation across the click/Enter boundary.
// Await it inside act, then check the DOM after React commits the receipt.
async function checkReceipt(app: App, via: 'click' | 'enter' = 'click') {
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const digest = webcrypto.subtle.digest.bind(webcrypto.subtle);
  const fingerprint = vi.spyOn(webcrypto.subtle, 'digest').mockImplementationOnce(async (...args) => {
    await gate;
    return digest(...args);
  });
  try {
    if (via === 'enter') await enter(app);
    else await click(button(app.el, 'engine.checkSend'));
    expect(button(app.el, 'engine.checkSend').disabled).toBe(true);
    expect(fingerprint).toHaveBeenCalled();
  } finally {
    const pending = fingerprint.mock.results[0]?.value;
    fingerprint.mockRestore();
    await act(async () => { resume(); await pending; });
  }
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
  await checkReceipt(app);
  expect(app.el.textContent).toContain('engine.noReceipt');
  expect(app.input().readOnly).toBe(true);
  expect(app.input().value).toBe('lost before admission');
  await checkReceipt(app, 'enter');
  expect(app.el.textContent).toContain('engine.retrySend');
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
  await checkReceipt(app);
  expect(app.input().readOnly).toBe(false);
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
  await checkReceipt(app);
  expect(app.input().value).toBe('');
  expect(readDraft(app.key)).toBeUndefined();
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
  await app.patch({ chatAvailable: false, connections: [{ executor: 'codex', status: 'unverified',
    diagnostic: { host: '0.3.0-rc.3', extension: '0.3.0-rc.3', reason: 'unreviewed' } }] });
  const modal = await menu(app, 'Codex');
  expect(modal.textContent).toContain('engine.issue.unreviewed');
  expect(modal.textContent).toContain('engine.versions');
  await click(button(modal, 'engine.probe'));
  expect(app.calls.filter(op => op.op === 'refreshConnections')).toHaveLength(1);
  expect(modal.textContent).not.toContain('engine.issue.unreviewed');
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
  await checkReceipt(app);
  expect(app.el.textContent).toContain('engine.changedPayload');
  expect(app.el.textContent).not.toContain('engine.retrySend');
  await click(button(app.el, 'engine.editDraft'));
  expect(app.input().value).toBe('quoted send');
  expect(app.input().readOnly).toBe(false);
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
});
it('shows elapsed time while checking Codex and lets a dismissed inspection finish without switching or sharing', async () => {
  const app = await mount();
  const dialog = await menu(app, 'Codex');
  await click(button(dialog, 'engine.restart'));
  const resume = app.pause('inspectChat');
  await click(button(dialog, 'engine.verify'));
  expect(dialog.querySelector('footer [role="status"]')?.textContent).toBe('engine.product.checking');
  expect(dialog.querySelector('footer')?.textContent).toContain('timeline.elapsed');
  expect(button(dialog, 'actions.close').disabled).toBe(false);
  await click(button(dialog, 'actions.close'));
  expect(app.el.querySelector('dialog')).toBeNull();
  await resume();
  expect(app.el.querySelector('dialog')).toBeNull();
  expect(app.calls.filter(op => op.op !== 'list').map(op => op.op)).toEqual(['inspectChat']);
  const reopened = await menu(app, 'Codex');
  expect(reopened.textContent).toContain('engine.keepChat');
  expect(reopened.textContent).not.toContain('engine.connectionVerified');
});
it('explains a slow Codex start and resets the status when the dialog advances', async () => {
  const app = await mount();
  const dialog = await menu(app, 'Codex');
  await click(button(dialog, 'engine.restart'));
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  try {
    const resume = app.pause('inspectChat');
    await click(button(dialog, 'engine.verify'));
    await act(async () => { vi.advanceTimersByTime(15000); });
    expect(dialog.querySelector('footer [role="status"]')?.textContent).toBe('engine.codexStillChecking');
    expect(button(dialog, 'actions.close').disabled).toBe(false);
    await resume();
    expect(dialog.textContent).not.toContain('engine.codexStillChecking');
    const confirm = app.pause('openChat');
    await click(button(dialog, 'engine.useCodex'));
    expect(dialog.querySelector('footer [role="status"]')?.textContent).toBe('engine.switching');
    await act(async () => { vi.advanceTimersByTime(15000); });
    expect(dialog.querySelector('footer [role="status"]')?.textContent).toBe('engine.codexStillSwitching');
    expect(button(dialog, 'actions.close').disabled).toBe(true);
    await confirm();
    expect(app.calls.filter(op => op.op === 'openChat')).toHaveLength(1);
    expect(app.calls.some(op => op.op === 'sendChat')).toBe(false);
  } finally { vi.useRealTimers(); }
});
it('distinguishes a confirmed switch from a connection check and blocks duplicate changes until it finishes', async () => {
  const app = await mount();
  const dialog = await menu(app, 'Codex');
  await click(button(dialog, 'engine.restart'));
  await click(button(dialog, 'engine.verify'));
  const resume = app.pause('openChat');
  const confirm = button(dialog, 'engine.useCodex');
  await click(confirm);
  expect(dialog.querySelector('footer [role="status"]')?.textContent).toBe('engine.switching');
  expect(button(dialog, 'actions.close').disabled).toBe(true);
  expect(confirm.disabled).toBe(true);
  await click(confirm);
  expect(app.calls.filter(op => op.op === 'openChat')).toHaveLength(1);
  await resume();
  expect(app.el.querySelector('dialog')).toBeNull();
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

it.each(['Codex', 'Qwen Code'])('selects just the previewed exchanges for %s and allows exceptions before confirmation', async engine => {
  const app = await mount();
  const id = 'acp:test';
  const history = Array.from({ length: 6 }, (_, i) => ({ key: `h${i}`, question: `Q${i}`, answer: `A${i}` }));
  await app.patch({
    acp: [{ id, name: 'Qwen Code', state: 'ready', option: 'default',
      live: { provider: 'local', endpoint: 'local', variable: 'TEST', models: [{ id: 'test', option: 'default' }] } }],
    inspection: {
      account: 'client', model: 'test', directory: '/project', sources: [], inspectionId: 'verified',
      runtime: engine === 'Codex' ? undefined : { engine: 'acp', connectionId: id, version: '1', source: 'local', location: 'test' },
      context: { history, historyRestricted: true, omitted: 56, memoryItems: 1, memoryChars: 100,
        memories: [{ key: 'private', scope: 'private', text: 'Do not select' }] },
    },
  });
  const dialog = await menu(app, engine);
  if (engine === 'Codex') {
    await click(button(dialog, 'engine.restart'));
    await click(button(dialog, 'engine.verify'));
  }
  const pairs = () => [...dialog.querySelectorAll('label')]
    .filter(label => label.textContent === 'engine.includePair')
    .map(label => requireValue(label.querySelector('input')));
  const checked = () => pairs().filter(input => input.checked).length;
  expect(pairs()).toHaveLength(6);
  expect(checked()).toBe(0);
  expect(dialog.textContent).toContain('materials.restricted');
  await click(button(dialog, 'engine.selectPairs'));
  expect(checked()).toBe(6);
  await click(button(dialog, 'engine.clearPairs'));
  expect(checked()).toBe(0);
  await click(requireValue(pairs()[3]));
  await click(button(dialog, 'engine.selectPairs'));
  await click(requireValue(pairs()[1]));
  expect(checked()).toBe(5);
  expect(app.calls.some(op => op.op === 'openChat' || op.op === 'sendChat')).toBe(false);
  await click(button(dialog, engine === 'Codex' ? 'engine.useCodex' : 'engine.product.confirm'));
  expect(app.calls.find(op => op.op === 'openChat')).toMatchObject({
    choice: { history: ['h0', 'h2', 'h3', 'h4', 'h5'], memories: [] },
  });
});

it('presents the exact model proposal and confirms once without a standing grant by default', async () => {
  const app = await mount(true);
  await app.patch({ preference: undefined, chat: undefined });
  await app.renderLeft();
  const review = { id: 'review-1', digest: 'a'.repeat(64), directory: '/project', text: 'Check boundary cases',
    access: 'read-only' as const, expires: Date.now() + 60000 };
  await app.patch({ toolReview: review });
  const dialog = requireValue(app.el.querySelector('dialog'));
  expect(dialog.textContent).toContain('/project');
  expect(dialog.textContent).toContain('Check boundary cases');
  expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
  await click(button(dialog, 'dispatch.confirm'));
  expect(app.calls.filter(op => op.op !== 'list')).toEqual([{ op: 'confirm', id: review.id, digest: review.digest }]);
});

async function waitForPreview(app: App, occurrence = 1) {
  // The debounce is followed by an async fingerprint and a host response.
  // Wait for this draft's full preview, including when the same text is restored.
  const text = app.input().value;
  await act(async () => {
    await vi.waitFor(() => expect(app.previews.filter(value => value === text)).toHaveLength(occurrence));
  });
}

async function waitForMatch(app: App, occurrence = 1) {
  await waitForPreview(app, occurrence);
  expect(app.el.textContent).toContain('materials.confirm');
}

it('matches only the last draft, invalidates the preview on edit and requires a visible confirmation', async () => {
  const app = await mount();
  await app.patchChat({ dynamic:true, memoryCount:2, reviewRequired:true });
  await fill(app.input(), 'earlier');
  await fill(app.input(), 'report');
  await waitForMatch(app);
  expect(app.calls.filter(op => op.op === 'planChat')).toMatchObject([{previewOnly:true, text:'report'}]);
  expect(app.el.textContent).toContain('Selected memory for report');
  await enter(app);
  expect(app.calls.some(op => op.op === 'sendChat')).toBe(false);
  await fill(app.input(), 'change');
  expect(app.el.textContent).not.toContain('Selected memory for report');
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.calls.filter(op => op.op === 'planChat')).toHaveLength(2)); });
  await enter(app);
  expect(app.calls.some(op => op.op === 'sendChat')).toBe(false);
  await click(button(app.el,'materials.confirm'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
  const calls = app.calls.filter(op => op.op === 'sendChat');
  expect(calls).toHaveLength(1);
  expect(calls[0]?.planId).toBe(`approved-${calls[0]?.operationId}`);
  expect(calls[0]?.text).toBe('change');
  expect(app.input().value).toBe('');
});

it.each(['codex', 'claude-code', 'opencode', 'acp'] as const)('sends an ordinary %s follow-up once on fast Enter without a second click', async engine => {
  const app = await mount();
  await app.patch({ maxTaskChars:8192 });
  await app.patchChat({ dynamic:true, reviewRequired:true, remainingTaskChars:7500, memoryCount:1, historyCount:2,
    runtime: { engine, source:'local', version:'1', location:'CLI' } });
  await fill(app.input(), 'ordinary follow-up');
  expect(app.el.textContent).not.toContain('engine.sharedCost');
  await click(button(app.el,'materials.session'));
  expect(app.el.textContent).toContain('materials.planned');
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
  expect(app.calls.filter(op => op.op === 'sendChat')).toMatchObject([{engine, text:'ordinary follow-up'}]);
  expect(app.input().value).toBe('');
});

it('skips an individual item only for this send and supports restoring the match', async () => {
  const app = await mount();
  await app.patchChat({ dynamic:true, memoryCount:1, reviewRequired:true });
  await fill(app.input(), 'report');
  await waitForMatch(app);
  await click(button(app.el,'materials.omit'));
  expect(app.el.textContent).not.toContain('Selected memory for report');
  await click(button(app.el,'materials.restore'));
  await waitForMatch(app, 2);
  await click(button(app.el,'materials.omit'));
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
  expect(app.input().value).toBe('');
  expect(app.calls.filter(op => op.op === 'sendChat')).toMatchObject([{omit:['selected']}]);
  await fill(app.input(), 'report');
  await waitForMatch(app, 3);
});

it('keeps prior memories out of the composer before fast Enter and never includes a new match silently', async () => {
  const app = await mount();
  await app.patchChat({ dynamic:true, memoryCount:2, reviewRequired:true, received:1, contextSent:true, round:1 });
  await fill(app.input(), 'ordinary follow-up');
  expect(app.el.textContent).not.toContain('materials.raw');
  expect(button(app.el,'engine.send').disabled).toBe(false);
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
  await fill(app.input(), 'sensitive follow-up');
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.calls.filter(op => op.op === 'planChat')).toHaveLength(2)); });
  expect(app.el.textContent).toContain('materials.confirm');
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
});

it('requires confirmation for the first six restricted exchanges, then keeps their disclosure in session materials', async () => {
  const app = await mount();
  await app.patchChat({ dynamic:true, reviewRequired:true, historyCount:6, restrictedHistory:true, contextSent:false, round:0, received:0 });
  await fill(app.input(), 'ordinary first');
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(o=>o.op==='planChat')).toBe(true)); });
  expect(app.el.textContent).toContain('materials.sendHistory');
  expect(app.calls.some(o=>o.op==='sendChat')).toBe(false);
  await click(button(app.el,'materials.confirm'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(o=>o.op==='sendChat')).toBe(true)); });
  expect(app.input().value).toBe('');
  await app.patchChat({ contextSent:true, round:1 });
  await fill(app.input(), 'ordinary next');
  expect(app.el.textContent).not.toContain('materials.heldHistory');
  await waitForPreview(app);
  expect(app.el.textContent).not.toMatch(/materials\.(raw|heldHistory|sendHistory|confirm)/);
  await click(button(app.el,'materials.session'));
  expect(app.el.textContent).toContain('materials.heldHistory');
  expect(app.el.textContent).toContain('materials.raw');
  await click(button(app.el,'materials.session'));
  await enter(app);
  await act(async () => { await vi.waitFor(() => expect(app.calls.filter(o=>o.op==='sendChat')).toHaveLength(2)); });
  await fill(app.input(), 'sensitive next');
  await waitForMatch(app);
  expect(app.el.textContent).toContain('materials.confirm');
  expect(app.el.textContent).not.toMatch(/materials\.(heldHistory|sendHistory)/);
});

it('requires an updated preview after a scope change and shows retained sources only on the matching thread', async () => {
  const app = await mount();
  await app.patchChat({ dynamic:true, memoryCount:2, reviewRequired:true, received:1, contextSent:true });
  await fill(app.input(), 'ordinary continuation');
  await waitForPreview(app);
  expect(app.el.textContent).not.toContain('materials.raw');
  await app.patchChat({ model:'different' });
  await click(button(app.el,'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.filter(op => op.op === 'planChat')).toHaveLength(2)); });
  expect(app.calls.some(op => op.op === 'sendChat')).toBe(false);
  expect(app.el.textContent).toContain('materials.rechecked');
  await click(button(app.el,'engine.send'));
  await act(async () => { await vi.waitFor(() => expect(app.calls.some(op => op.op === 'sendChat')).toBe(true)); });
  expect(app.input().value).toBe('');
  expect(app.calls.filter(op => op.op === 'sendChat')).toHaveLength(1);
  await fill(app.input(), 'next question');
  await waitForMatch(app);
  await app.toggle('B');
  expect(app.el.textContent).not.toContain('Selected memory');
  expect(app.input().value).toBe('next question');
  expect(app.input().readOnly).toBe(true);
});

it('keeps legacy bindings on the bundled CLI until an explicit source choice resets write access',async()=>{
  const app=await mount();
  const bundled={source:'bundled' as const,version:'0.153.4',location:'extension'};
  const local={source:'local' as const,version:'0.172.0',location:'nvm'};
  await app.patchChat({access:'workspace-write',runtime:bundled});
  await app.patch({runtimes:[local,bundled],connections:[{executor:'codex',status:'absent'}]});
  const dialog=await menu(app,'Codex');
  const options=[...dialog.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  expect(options.map(r=>r.checked)).toEqual([false,true]);
  await click(requireValue(options[0]));
  expect(dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
  await click(button(dialog,'engine.verify'));
  expect(app.calls.find(op=>op.op==='inspectChat')).toMatchObject({source:'local',access:'read-only'});
  expect(app.calls.some(op=>op.op==='openChat'||op.op==='sendChat')).toBe(false);
  await click(requireValue(options[1]));
  expect(dialog.textContent).not.toContain('engine.useCodex');
});

it.each(['opencode','claude-code','acp'] as const)('submits exactly once to %s without a Codex runtime or a delegation grant',async engine=>{
  const app=await mount(false,false);
  const record=requireValue(app.snapshot.entries[0]).bot;
  await app.patch({chatAvailable:false,preference:{id:'A',directory:'/project',engine,source:'local',
    bot:{botId:record.id,botCreatedAt:record.createdAt}},products:[{engine,status:'ready',project:false,group:true,write:false}]});
  await app.patchChat({runtime:{engine,version:'fixture',source:'local',location:'test'}});
  await fill(app.input(),'continue');
  await click(button(app.el,'engine.send'));
  await act(async()=>{await vi.waitFor(()=>expect(app.calls.some(o=>o.op==='sendChat')).toBe(true));});
  expect(app.calls.filter(o=>o.op==='sendChat')).toEqual([expect.objectContaining({engine,chatId:'A',text:'continue'})]);
  expect(app.calls.some(o=>o.op==='prepare')).toBe(false);
});

it('keeps model selection scoped to one engine and invalidates an earlier preview',async()=>{
  const app=await mount();
  await app.patch({runtimes:[],products:[{engine:'opencode',status:'ready',login:'profile',project:false,write:false,group:true,
    defaultModel:'zhipuai-coding-plan/glm-5.4',options:[
      {auth:'cli',option:'a',model:'zhipuai-coding-plan/glm-5.4',preferred:true},
      {auth:'cli',option:'b',model:'deepseek/deepseek-v4-pro',preferred:false},
      {auth:'api',option:'c',model:'anthropic/claude-test',preferred:true},
    ]}]});
  const modal=await menu(app,'OpenCode');
  const [account,models]=modal.querySelectorAll('select');
  expect(models?.value).toBe('a');
  await click(button(modal,'engine.product.inspect'));
  await fill(requireValue(models),'b');
  await click(button(modal,'engine.product.inspect'));
  await fill(requireValue(account),'api');
  await click(button(modal,'engine.product.inspect'));
  expect(app.calls.filter(o=>o.op==='inspectChat').map(o=>o.option)).toEqual(['a','b','c']);
  expect(app.calls.some(o=>o.op==='openChat'||o.op==='sendChat')).toBe(false);
});

it('keeps past Codex measurements visible on OpenCode without querying another engine for limits', async () => {
  const app = await mount(true);
  await app.patchChat({ runtime: { engine: 'opencode', source: 'local', version: '1', location: 'local' } });
  await app.patch({
    preference: { id: 'A', engine: 'opencode', bot: { botId: 'researcher', botCreatedAt: 1 }, directory: '/project' },
    engineTotals: [{ id: 'codex', name: 'Codex', turns: 2, reported: 1, tokens: 57, input: 50, output: 7,
      failed: 0, unknown: 0, stopped: 1, sources: [], recent: [] }],
  });
  await app.renderLeft();
  await click(button(app.el, 'engine.settings'));
  await click(requireValue([...app.el.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(i => i.textContent === 'statistics.engines')));
  const dialog = requireValue(app.el.querySelector('dialog'));
  expect(dialog.textContent).toContain('57 tok');
  await click(requireValue([...dialog.querySelectorAll('button')].find(i => i.textContent === 'Codex')));
  expect(dialog.textContent).toContain('statistics.quotaHint');
  expect(dialog.textContent).not.toContain('statistics.limits');
  expect(app.calls.some(op => op.op === 'readLimits')).toBe(false);
});

it('preserves declined ACP sections, model and fixed memory limits across reconnect', async()=>{
  const app=await mount();
  const id='acp:fixture';
  await app.patch({
    preference:{id:'A',directory:'/project',bot:{botId:'researcher',botCreatedAt:1},engine:'acp',
      connectionId:id,runtimeFingerprint:'second',roleDisabled:true,instructionsDisabled:true},
    features:{dynamicMemory:false,skillGuidance:false,memorySuggestions:true,returnQuotes:false},
    acp:[{ id,name:'Qwen Code',state:'ready',option:'first',live:{ provider:'local',endpoint:'local',variable:'TEST',
      models:[{id:'default',option:'first'},{id:'alternate',option:'second'}]}}],
    inspection:{account:'client',model:'alternate',directory:'/project',sources:[],inspectionId:'verified',
      runtime:{engine:'acp',connectionId:id,version:'1',source:'local',location:'test'},
      context:{history:[],omitted:0,memoryItems:1,memoryChars:50,
        memories:[{key:'a',scope:'private',text:'First'},{key:'b',scope:'private',text:'Second'}]}},
  });
  const dialog=await menu(app,'Qwen Code');
  const fields=Array.from(dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]'));
  expect(fields.map(f=>f.checked)).toEqual([false,false,false,false]);
  expect(dialog.querySelector('select')?.value).toBe('second');
  await click(requireValue(fields[2]));
  expect(fields[3]?.disabled).toBe(true);
  await click(button(dialog,'engine.product.confirm'));
  const op=app.calls.find(op=>op.op==='openChat');
  expect(op).toMatchObject({includeRole:false,includeInstructions:false,choice:{memories:['a']}});
  expect(op?.choice?.dynamic).toBeUndefined();
});

const dualCodex = [
  { source: 'local' as const, version: '1', location: 'Local' },
  { source: 'bundled' as const, version: '2', location: 'Extension' },
];
const claude = {
  engine: 'claude-code' as const, status: 'ready' as const, login: 'api' as const,
  project: true, write: true, group: true,
  options: [
    { auth: 'cli' as const, option: 'cli-sonnet', model: 'sonnet', preferred: true },
    { auth: 'api' as const, option: 'api-haiku', model: 'haiku', preferred: true },
    { auth: 'api' as const, option: 'api-sonnet', model: 'sonnet', preferred: false },
  ],
};
const savedEngines = {
  directory: '/last-project',
  choices: [
    { engine: 'claude-code' as const, source: 'local' as const, auth: 'api' as const, option: 'api-sonnet', model: 'sonnet' },
    { engine: 'codex' as const, source: 'bundled' as const, model: 'fixture-codex', option: 'bundled-1' },
  ],
};
const directoryField = (dialog: ParentNode) =>
  requireValue(dialog.querySelector<HTMLInputElement>('input[id$="-directory"]'));

it.each(['Codex', 'Claude Code'])('prefills the native chat directory for a first %s switch without a Bot override', async engine => {
  const app = await mount(true, false);
  await app.patch({ chat: undefined, preference: undefined, chatDirectory: '/my-session', runtimes: dualCodex, products: [claude] });
  await app.renderLeft();
  const dialog = await menu(app, engine);
  expect(directoryField(dialog).value).toBe('/my-session');
  await click(button(dialog, engine === 'Codex' ? 'engine.verify' : 'engine.product.inspect'));
  expect(app.calls.find(op => op.op === 'inspectChat')).toMatchObject({ directory: '/my-session', access: 'read-only' });
  expect(app.calls.some(op => op.op === 'openChat')).toBe(false);
});

it.each([
  { engine: 'opencode', label: 'OpenCode', login: 'profile', model: 'deepseek/deepseek-v4-pro' },
  { engine: 'antigravity', label: 'Antigravity', login: 'signedIn', model: 'gemini-3-pro' },
] as const)('keeps the confirmed $label model ahead of a new default after returning to DSH', async ({ engine, label, login, model }) => {
  const app = await mount(true, false);
  await app.patch({
    chat: undefined, preference: undefined, chatDirectory: '/native', runtimes: [],
    products: [{ engine, status: 'ready', login, project: false, write: false, group: false, options: [
      { auth: 'cli', model: 'default', option: 'first', preferred: true },
      { auth: 'cli', model, option: 'confirmed', preferred: false },
    ] }],
    engineDefaults: { directory: '/saved', choices: [...savedEngines.choices,
      { engine, source: 'local', auth: 'cli', option: 'confirmed', model },
    ] },
  });
  await app.renderLeft();
  const dialog = await menu(app, label);
  expect(dialog.querySelector('[data-engine-reused]')?.textContent).toContain(model);
  expect(dialog.querySelector('code')?.textContent).toBe('/saved');
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
  await click(button(dialog, 'engine.product.inspect'));
  expect(app.calls.filter(op => op.op === 'inspectChat')).toMatchObject([
    { engine, source: 'local', option: 'confirmed', access: 'read-only', directory: '/saved' },
  ]);
  expect(app.calls.some(op => op.op === 'openChat')).toBe(false);
});

it('restores the exact Claude account and model with the active project but no prior grants or private choices', async () => {
  const app = await mount();
  await app.patchChat({ access: 'workspace-write', includeRole: true, includeInstructions: true });
  await app.patch({ engineDefaults: savedEngines, products: [claude], runtimes: dualCodex, chatDirectory: '/native',
    inspection: { account: 'test', model: 'sonnet', directory: '/project', sources: [], inspectionId: 'check',
      context: { history: [{ key: 'h', question: 'old', answer: 'history' }], memories: [{ key: 'm', text: 'memory', scope: 'private' }],
        skills: [], memoryItems: 1, memoryChars: 20, omitted: 0 } },
  });
  const dialog = await menu(app, 'Claude Code');
  expect(dialog.querySelector('[data-engine-reused]')?.textContent).toContain('engine.product.api · sonnet');
  expect(dialog.querySelector('code')?.textContent).toBe('/project');
  expect(dialog.querySelector('input[id$="-directory"]')).toBeNull();
  expect(app.calls.every(op => op.op === 'list')).toBe(true);
  await click(button(dialog, 'engine.product.inspect'));
  expect(app.calls.filter(op => op.op === 'inspectChat')).toMatchObject([
    { engine: 'claude-code', source: 'local', option: 'api-sonnet', access: 'read-only', directory: '/project' },
  ]);
  await click(button(dialog, 'engine.product.confirm'));
  expect(app.calls.find(op => op.op === 'openChat')).toMatchObject({
    option: 'api-sonnet', directory: '/project', includeRole: false, includeInstructions: false, access: 'read-only',
    choice: { history: [], memories: [] }, replaceChatId: 'A',
  });
});

it('recovers the bundled Codex choice from DSH, surfaces identity drift and discards a changed preview', async () => {
  const app = await mount(true, false);
  await app.patch({ chat: undefined, preference: undefined, engineDefaults: savedEngines, chatDirectory: '/native',
    products: [claude], runtimes: dualCodex, inspection: {
      account: 'new', accountChanged: true, model: 'fixture-codex', directory: '/last-project', sources: [], inspectionId: 'review',
    } });
  await app.renderLeft();
  const dialog = await menu(app, 'Codex');
  expect(dialog.querySelector('[data-engine-reused]')?.textContent).toContain('engine.bundled · fixture-codex');
  expect(dialog.querySelector('code')?.textContent).toBe('/last-project');
  await click(button(dialog, 'engine.verify'));
  expect(app.calls.find(op => op.op === 'inspectChat')).toMatchObject({ useSavedModel: true, source: 'bundled', directory: '/last-project' });
  expect(dialog.textContent).toContain('engine.accountChanged');
  await click(button(dialog, 'engine.editDefaults'));
  expect(dialog.querySelector('select')?.value).toBe('saved');
  await click(button(dialog, 'engine.useSessionDirectory'));
  expect(directoryField(dialog).value).toBe('/native');
  expect(dialog.textContent).not.toContain('engine.useCodex');
  await fill(requireValue(dialog.querySelector('select')), 'default');
  await click(button(dialog, 'engine.verify'));
  expect(app.calls.filter(op => op.op === 'inspectChat').at(-1)?.useSavedModel).toBeUndefined();
  await click(button(dialog, 'actions.cancel'));
  expect(app.calls.some(op => op.op === 'openChat' || op.op === 'sendChat')).toBe(false);
  const reopened = await menu(app, 'Codex');
  expect(reopened.querySelector('code')?.textContent).toBe('/last-project');
});

it('does not let a local Claude session displace the saved Codex source', async () => {
  const app = await mount();
  await app.patch({ engineDefaults: savedEngines, products: [claude], runtimes: dualCodex,
    preference: { engine: 'claude-code', runtimeFingerprint: 'api-sonnet', source: 'local', id: 'A',
      directory: '/project', bot: { botId: 'researcher', botCreatedAt: 1 } } });
  const dialog = await menu(app, 'Codex');
  await click(button(dialog, 'engine.verify'));
  expect(app.calls.find(op => op.op === 'inspectChat')).toMatchObject({ source: 'bundled', useSavedModel: true, access: 'read-only' });
});

it('requires a deliberate choice when the previous source disappears, even with an identically named model', async () => {
  const app = await mount(true);
  await app.patch({ chat: undefined, preference: undefined, engineDefaults: savedEngines, runtimes: dualCodex.slice(0, 1),
    products: [{ ...claude, options: claude.options.slice(0, 1) }] });
  await app.renderLeft();
  const codex = await menu(app, 'Codex');
  expect(button(codex, 'engine.verify').disabled).toBe(true);
  expect(codex.textContent).toContain('engine.savedMissing');
  await click(requireValue(codex.querySelector<HTMLInputElement>('input[type=radio]')));
  expect(button(codex, 'engine.verify').disabled).toBe(false);
  await click(button(codex, 'actions.cancel'));
  const dialog = await menu(app, 'Claude Code');
  expect(button(dialog, 'engine.product.inspect').disabled).toBe(true);
  expect(dialog.textContent).toContain('engine.savedMissing');
  const auth = requireValue(dialog.querySelector('select'));
  expect(auth.value).toBe('');
  await fill(auth, 'cli');
  expect(button(dialog, 'engine.product.inspect').disabled).toBe(false);
  await click(button(dialog, 'engine.product.inspect'));
  expect(app.calls.filter(op => op.op === 'inspectChat')).toMatchObject([{ option: 'cli-sonnet' }]);
});

it('keeps the available account source when only its previous model is gone', async () => {
  const app = await mount(true, false);
  await app.patch({ chat: undefined, preference: undefined, engineDefaults: savedEngines,
    products: [{ ...claude, options: claude.options.slice(0, 2) }] });
  await app.renderLeft();
  const dialog = await menu(app, 'Claude Code');
  const [auth, model] = dialog.querySelectorAll('select');
  expect(auth?.value).toBe('api');
  expect(model?.value).toBe('');
  expect(directoryField(dialog).value).toBe('/last-project');
  expect(dialog.textContent).toContain('engine.savedModelMissing');
  expect(button(dialog, 'engine.product.inspect').disabled).toBe(true);
  expect(app.calls.some(op => op.op === 'inspectChat' || op.op === 'openChat')).toBe(false);
  await fill(requireValue(model), 'api-haiku');
  await click(button(dialog, 'engine.product.inspect'));
  expect(app.calls.filter(op => op.op === 'inspectChat')).toMatchObject([{ option: 'api-haiku' }]);
});

it('retires a checked model on a background update and requires a fresh confirmation if it returns', async () => {
  const app = await mount();
  await app.patch({ products: [claude], engineDefaults: savedEngines });
  const dialog = await menu(app, 'Claude Code');
  await click(button(dialog, 'engine.product.inspect'));
  expect(dialog.querySelector('[data-engine-checked]')).not.toBeNull();
  await app.patch({ products: [{ ...claude, options: claude.options.map(o =>
    o.option === 'api-sonnet' ? { ...o, option: 'changed-identity' } : o) }] });
  expect(dialog.querySelector('[data-engine-checked]')).toBeNull();
  expect(dialog.textContent).toContain('engine.savedChanged');
  expect(dialog.querySelectorAll('select')[1]?.value).toBe('changed-identity');
  await app.patch({ products: [claude] });
  expect(dialog.textContent).not.toContain('engine.product.confirm');
  await click(button(dialog, 'engine.product.inspect'));
  expect(app.calls.filter(op => op.op === 'inspectChat')).toHaveLength(2);
  expect(app.calls.some(op => op.op === 'openChat')).toBe(false);
});

it('lets the owner deliberately add shared context after reviewing a remembered connection', async () => {
  const app = await mount();
  await app.patch({ products: [claude], engineDefaults: savedEngines,
    inspection: { account: 'test', model: 'sonnet', directory: '/project', sources: [], inspectionId: 'review',
      context: { history: [{ key: 'h', question: 'private question', answer: 'answer' }], memories: [],
        memoryItems: 1, memoryChars: 20, omitted: 0 } } });
  const dialog = await menu(app, 'Claude Code');
  await click(button(dialog, 'engine.product.inspect'));
  expect(dialog.textContent).not.toContain('private question');
  await click(button(dialog, 'engine.chooseContext'));
  const role = requireValue([...dialog.querySelectorAll('label')].find(label => label.textContent === 'mainChat.role')?.querySelector('input'));
  expect(role.checked).toBe(false);
  await click(role);
  await click(button(dialog, 'engine.product.confirm'));
  expect(app.calls.find(op => op.op === 'openChat')).toMatchObject({
    includeRole: true, includeInstructions: false, choice: { history: [], memories: [] },
  });
});

it('never preselects history and explains the return limit without hiding the choice to deselect', async () => {
  const app = await mount(true);
  const bot = requireValue(app.snapshot.entries[0]).bot;
  const rows = Array.from({ length: 33 }, (_, n) => ({
    id: `row-${n}`, sessionId: 'main', bot: { botId: bot.id, botCreatedAt: bot.createdAt },
    executor: 'codex', state: 'completed', timelineCommandId: `done-${n}`, chatId: 'A',
    userText: `question-${n}`, output: `reply-${n}`, memoryEpoch: 1,
  } as DispatchRow));
  await app.patch({ rows });
  const dialog = await menu(app, 'DSH');
  const fields = [...dialog.querySelectorAll<HTMLInputElement>('label input[type=checkbox]')];
  expect(fields).toHaveLength(33);
  expect(fields.some(field => field.checked)).toBe(false);
  for (const checkbox of fields.slice(0, 32)) await click(checkbox);
  expect(dialog.textContent).toContain('engine.returnLimit');
  expect(requireValue(fields.at(-1)).disabled).toBe(true);
  await click(requireValue(fields[0]));
  expect(requireValue(fields.at(-1)).disabled).toBe(false);
  await click(button(dialog, 'actions.cancel'));
  expect(app.insertQuote).not.toHaveBeenCalled();
  expect(app.calls.some(op => op.op === 'closeChat')).toBe(false);
});
