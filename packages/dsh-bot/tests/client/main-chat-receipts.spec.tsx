// @vitest-environment jsdom
import { required } from '../fixtures/required.js';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { bot, button, click } from './helpers.js';
import { ExternalDispatchPanel, type DispatchActions } from '../../src/client/components/ExternalDispatch.js';
import { invalidateMainChats, mainChatState } from '../../src/client/main-chat-state.js';
import { insertNativeQuote, publishMainChatQuote, watchMainChatQuote } from '../../src/client/main-chat-handoff.js';
import { draftKey, readDraft, writeDraft } from '../../src/client/main-chat-draft.js';
import type { DispatchPage, DispatchRow } from '../../src/shared/external-dispatch.js';
import type { Context } from '@deepseek-ai/cordis';
const owner = bot({id: 'researcher', name: 'Researcher', allowedExecutors: ['codex']});
const task: DispatchRow = { id: 'receipt', messageId: 'human', bot: { botId: owner.id, botCreatedAt: owner.createdAt },
  state: 'completed', sessionId: 'main', createdAt: 1, memoryEpoch: 0, generation: 'one', digest: 'digest',
  executor: 'codex', directory: '/project', output: 'synthetic result' };
const initial: DispatchPage = { enabled: true, online: true, kind: 'dispatch', sessionId: 'main',
  rows: [task], connections: [], previewChars: 60 };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); sessionStorage.clear(); });

it('recovers the first engine read without dispatching and cancels retries when detached', async () => {
  vi.useFakeTimers();
  const request = vi.fn<DispatchActions['request']>().mockRejectedValueOnce(new Error('starting')).mockResolvedValue(initial);
  const actions: DispatchActions = { request, watch: () => () => {}, allow: async () => {} };
  const store = mainChatState(actions, owner, 'main');
  let stop = store.subscribe(() => {});
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get().failed).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.get().page?.sessionId).toBe('main');
    stop();
    request.mockRejectedValue(new Error('unavailable'));
    stop = store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(request.mock.calls.map(([, op]) => op.op)).toEqual(['list', 'list', 'list']);
  } finally { stop(); vi.useRealTimers(); }
});

async function show(page = initial, historical = false, copies = 1) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let next = page;
  const el = document.createElement('div');
  const root = createRoot(el);
  const listeners = new Set<() => Promise<void>>();
  const copy = vi.fn(() => true);
  const request = vi.fn(async (_owner: unknown, _op: unknown) => next);
  const actions: DispatchActions = { request, insertQuote: copy, allow: async () => {},
    watch: fn => { listeners.add(fn); return () => listeners.delete(fn); } };
  await act(async () => root.render(['card', 'panel'].slice(0, copies).map(key => <ExternalDispatchPanel
    bot={owner} key={key} actions={actions} t={k => k} sessionId="main" messageId="human" historical={historical} />)));
  cleanup.push(async () => { await act(async () => root.unmount()); expect(listeners.size).toBe(0); });
  return { el, request, copy, listeners, actions, update: (value: DispatchPage) => { next = value; } };
}
it('counts code points in the single-task editor and restores read-only access on directory changes', async () => {
  const f = await show({ ...initial, maxTaskChars: 2, rows: [], connections: [{ executor: 'codex', status: 'verified' }] });
  const write = required(f.el.querySelector<HTMLInputElement>('input[type="checkbox"]'));
  const directory = required(f.el.querySelector<HTMLInputElement>('input[id$="-directory"]'));
  const editor = required(f.el.querySelector('textarea'));
  const preview = button(f.el, 'dispatch.preview');
  async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set?.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles:true }));
    });
  }
  await type(directory, '/project-a');
  await act(async () => write.click());
  expect(write.checked).toBe(true);
  await type(directory, '/project-b');
  expect(write.checked).toBe(false);
  await type(editor, '🔎查');
  expect(preview.disabled).toBe(false);
  await type(editor, '🔎查查');
  expect(preview.disabled).toBe(true);
  expect(f.el.textContent).toContain('engine.overLimit');
  expect(f.request.mock.calls.every(([,op]) => (op as {op:string}).op === 'list')).toBe(true);
});
it('shares one read and retires completed cards across all mounted consumers, including the open excerpt', async () => {
  const f = await show(initial, false, 2);
  expect(f.listeners.size).toBe(1);
  expect(f.request).toHaveBeenCalledTimes(1);
  await click(button(f.el, 'timeline.quote'));
  await click(button(f.el, 'timeline.all'));
  expect(f.el.querySelector('textarea')?.value).toBe('synthetic result');
  f.update({ ...initial, rows: [{ ...task, output: undefined }] });
  await act(async () => invalidateMainChats());
  expect(f.el.textContent).not.toContain('synthetic result');
  expect(f.el.querySelector('dialog')).toBeNull();
  expect(f.copy).not.toHaveBeenCalled();
});
it('checks the recipient again when the user confirms a DSH quotation', async () => {
  const f = await show();
  await click(button(f.el, 'timeline.quote'));
  await click(button(f.el, 'timeline.all'));
  f.update({ ...initial, preference: { bot: task.bot, id: 'another-engine', directory: '/project' } });
  await click(button(f.el, 'timeline.toDraft'));
  expect(f.copy).not.toHaveBeenCalled();
  expect(f.request.mock.calls.every(([,op]) => (op as {op:string}).op === 'list')).toBe(true);
});
it('explicit quotation only populates a draft and never starts a task', async () => {
  const f = await show();
  await click(button(f.el, 'timeline.quote'));
  await click(button(f.el, 'timeline.all'));
  await click(button(f.el, 'timeline.toDraft'));
  expect(f.copy).toHaveBeenCalledWith(owner, 'main', 'synthetic result', { label: 'timeline.replyQuote' });
  expect(f.request.mock.calls.every(([,op]) => (op as {op:string}).op === 'list')).toBe(true);
});
it('keeps historical task cards read only and drops all content after failed reauthorization', async () => {
  const f = await show({ ...initial, enabled: false, historical: true }, true);
  expect(f.el.textContent).toContain('synthetic result');
  expect(f.el.querySelector('button')).toBeNull();
  const store = mainChatState(f.actions, owner, 'main', true);
  await expect(store.request({ op:'cancel',id:'receipt' })).rejects.toThrow();
  f.request.mockRejectedValueOnce(new Error('access denied'));
  await act(async () => store.refresh());
  expect(f.el.textContent).not.toContain('synthetic result');
});
it('discards a delayed snapshot from before a revocation', async () => {
  const f = await show();
  const store = mainChatState(f.actions, owner, 'main');
  let finish!: (value: DispatchPage) => void;
  f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const stale = store.refresh();
  f.update({ ...initial, rows: [] });
  await act(async () => invalidateMainChats());
  await act(async () => { finish(initial); await stale; });
  expect(f.el.textContent).not.toContain('synthetic result');
});
it('never hands an excerpt to a different session, duplicate editors or a stale target', () => {
  const fn = vi.fn(() => false);
  const stop = watchMainChatQuote('a', fn);
  const quote = { id:'receipt',excerpt:'synthetic' };
  expect(publishMainChatQuote('b','id',quote)).toBe(false);
  const stop2 = watchMainChatQuote('a', () => true);
  expect(publishMainChatQuote('a','id',quote)).toBe(false);
  expect(fn).not.toHaveBeenCalled();
  stop2();
  expect(publishMainChatQuote('a','id',quote)).toBe(false);
  stop();
  expect(publishMainChatQuote('a','id',quote)).toBe(false);
});
it('uses a native quoted block, preserves existing text and refuses a different draft target', () => {
  const setDraft = vi.fn();
  const input = { state: { getSnapshot: () => ({ phase:'plain',attachmentIds:[],draft:'my question' }) },setDraft };
  const ctx = { get: (key: string) => key === 'sessions' ? { binding: () => ({ctx:{}}) } : {input:{for:()=>input}} } as unknown as Context;
  const key = draftKey(owner,'main');
  writeDraft(key,{target:'other',after:''});
  expect(insertNativeQuote(ctx,owner,'main','ask codex to edit')).toBe(false);
  writeDraft(key,{target:'dsh',after:''});
  expect(insertNativeQuote(ctx,owner,'main','ask codex to edit\nsecond line')).toBe(true);
  expect(setDraft).toHaveBeenCalledExactlyOnceWith('> ask codex to edit\n> second line\n\nmy question');
});
it('uses a single atomic DSH quote, without rewriting the draft or falling back on refusal', () => {
  const key = draftKey(owner, 'pending');
  const state = { phase: 'plain', attachmentIds: [] as string[], draft: '' };
  const setDraft = vi.fn();
  const insertQuote = vi.fn(() => {
    expect(readDraft(key)?.target).toBe('dsh');
    return false;
  });
  const input = { state: { getSnapshot: () => state }, setDraft, insertQuote };
  const ctx = { get: (name: string) => name === 'sessions'
    ? { binding: () => ({ ctx: {} }) } : { input: { for: () => input } } } as unknown as Context;
  const text = 'first question\nfirst answer\n\nsecond question\nsecond answer';
  const label = 'Codex · 2 exchanges';
  const attach = () => insertNativeQuote(ctx, owner, 'pending', text, { label, heading: 'From Codex' });
  expect(attach()).toBe(false);
  expect(readDraft(key)).toBeUndefined();
  insertQuote.mockReturnValue(true);
  expect(attach()).toBe(true);
  expect(insertQuote).toHaveBeenLastCalledWith(`From Codex\n${text}`, { label, title: 'From Codex', body: text });
  expect(readDraft(key)).toEqual({ target: 'dsh', after: '' });
  state.draft = 'my existing question';
  expect(attach()).toBe(true);
  state.phase = 'sending';
  expect(attach()).toBe(false);
  state.phase = 'plain';
  state.attachmentIds.push('attachment');
  expect(attach()).toBe(false);
  state.attachmentIds = [];
  writeDraft(key, { target: 'another-engine', after: '' });
  expect(attach()).toBe(false);
  expect(insertQuote).toHaveBeenCalledTimes(3);
  expect(setDraft).not.toHaveBeenCalled();
  writeDraft(key);
});
