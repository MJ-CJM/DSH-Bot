// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { requireValue } from './test-required.js';
import { bot } from './helpers.js';
import { ExternalDispatchPanel, type DispatchActions } from '../../src/client/components/ExternalDispatch.js';
import { MainChatRow } from '../../src/client/main-chat-timeline.js';
import { mainChatState } from '../../src/client/main-chat-state.js';
import { locateReceipt } from '../../src/client/receipt-locator.js';
import type { DispatchPage, DispatchRow } from '../../src/shared/external-dispatch.js';

const owner = bot({ id: 'researcher', name: 'Researcher', allowedExecutors: ['codex'] });
const identity = { botId: owner.id, botCreatedAt: owner.createdAt };
const task: DispatchRow = {
  id: 'receipt', messageId: 'human', bot: identity, sessionId: 'main', createdAt: 1, memoryEpoch: 0,
  generation: 'one', digest: 'digest', executor: 'codex', directory: '/project', access: 'read-only',
  state: 'completed', output: '4 tests passed',
};
const chat: DispatchRow = {
  ...task, id: 'reply', messageId: undefined, chatId: 'thread', timelineCommandId: 'command', operationId: 'once',
};
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

async function show(rows: DispatchRow[], copies: 1 | 2 = 1) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const el = document.createElement('div');
  document.body.append(el);
  const root = createRoot(el);
  const page: DispatchPage = { kind: 'dispatch', online: true, enabled: true, sessionId: 'main', previewChars: 60, connections: [], rows };
  const request = vi.fn<DispatchActions['request']>(async () => page);
  const actions: DispatchActions = { request, allow: async () => {}, watch: () => () => {} };
  const props = { actions, sessionId: 'main', bot: owner, t: (key: string) => key };
  await act(async () => root.render(<>
    {['primary', 'secondary'].slice(0, copies).map(surface => <section key={surface}>
      <ExternalDispatchPanel {...props} messageId="human" />
      <MainChatRow {...props} commandId="command" historical={false} />
    </section>)}
    <section data-bot-panel="researcher"><details><summary>New task</summary>
      <ExternalDispatchPanel {...props} />
    </details></section>
  </>));
  cleanup.push(async () => {
    await act(async () => root.unmount());
    el.remove();
    expect(request.mock.calls.every(([, op]) => op.op === 'list')).toBe(true);
  });
  return {
    el, request, refresh: async (newRows: DispatchRow[]) => {
      await act(async () => { page.rows = newRows; await mainChatState(actions, owner, 'main').refresh(); });
    },
  };
}

it('anchors a precise main reply, expands text-only details in place, and does not repeat the answer or re-query', async () => {
  const { el, request } = await show([chat, task]);
  const anchor = requireValue(el.querySelector<HTMLElement>('[data-bot-main-chat-reply]'));
  const receipt = requireValue(anchor.querySelector('details'));
  const scroll = vi.fn();
  anchor.scrollIntoView = scroll;
  expect(locateReceipt(identity, 'main', chat.id)).toBe(true);
  expect(document.activeElement).toBe(anchor);
  expect(scroll).toHaveBeenCalledOnce();
  expect(receipt.open).toBe(false);
  expect(receipt.querySelector('summary')?.textContent).toContain('receipt.textOnly');
  const before = request.mock.calls.length;
  requireValue(receipt.querySelector('summary')).click();
  expect(receipt.open).toBe(true);
  expect(receipt.textContent).toContain('receipt.main');
  expect(receipt.textContent).toContain('dispatch.completed');
  expect(receipt.textContent).toContain('receipt.noEvidence');
  expect(receipt.textContent).not.toContain('4 tests passed');
  expect(anchor.textContent?.match(/4 tests passed/g)).toHaveLength(1);
  expect(request.mock.calls).toHaveLength(before);
});

it('shows reported exits beside the correct reply and keeps independent verification separate', async () => {
  const { el } = await show([{ ...chat, turnId: 'round', commandReceipt: {
    entries: [{ sequence: 1, status: 'failed', exitCode: 2 }, { sequence: 2, status: 'declined' }, { sequence: 3, status: 'completed', exitCode: 0 }],
  } }, task]);
  const details = requireValue(el.querySelector('[data-bot-main-chat-reply] details'));
  expect(details.querySelector('summary')?.textContent).toContain('receipt.commandFailure');
  expect(details.textContent).not.toMatch(/receipt.textOnly|receipt.noEvidence/);
  expect(details.textContent).toContain('receipt.commandLimits');
  expect(details.querySelectorAll('[data-command-receipt] li')).toHaveLength(3);
  expect(details.textContent).toContain('receipt.exitUnknown');
  expect(el.querySelector('[data-dispatch-message] article')?.textContent).toContain('receipt.noEvidence');
});

it('targets the exact task card, never its history copy, and ignores imitated, hidden, stale or ambiguous anchors', async () => {
  const { el, refresh } = await show([task]);
  const original = requireValue(el.querySelector<HTMLElement>('[data-dispatch-message] article'));
  el.prepend(original.cloneNode(true));
  expect(locateReceipt(identity, 'main', task.id)).toBe(true);
  expect(document.activeElement).toBe(original);
  expect(original.querySelectorAll('summary')).toHaveLength(1);
  expect(original.textContent).toContain('receipt.task');
  expect(original.textContent).toContain('receipt.noEvidence');
  expect(locateReceipt({ ...identity, botCreatedAt: 2 }, 'main', task.id)).toBe(false);
  expect(locateReceipt(identity, 'other', task.id)).toBe(false);
  original.hidden = true;
  expect(locateReceipt(identity, 'main', task.id)).toBe(false);
  await refresh([]);
  expect(locateReceipt(identity, 'main', task.id)).toBe(false);
  await show([task], 2);
  expect(locateReceipt(identity, 'main', task.id)).toBe(false);
});

it('requires the explicit task panel to reveal an unanchored dispatch in history', async () => {
  const { el } = await show([{ ...task, messageId: undefined }]);
  expect(locateReceipt(identity, 'main', task.id)).toBe(false);
  expect(locateReceipt(identity, 'main', task.id, 'panel')).toBe(true);
  expect(document.activeElement).toBe(el.querySelector('[data-bot-panel] article'));
  expect(el.querySelectorAll('[data-bot-panel] details[open]')).toHaveLength(2);
});

it('does not reveal a mismatched record or retain a withdrawn reply as evidence', async () => {
  const { el, refresh } = await show([
    { ...task, sessionId: 'other' },
    { ...task, bot: { ...identity, botCreatedAt: identity.botCreatedAt + 1 } },
    { ...chat, output: undefined },
  ]);
  expect(el.textContent).not.toContain('4 tests passed');
  expect(el.textContent).not.toContain('receipt.textOnly');
  expect(el.textContent).toContain('timeline.unavailable');
  expect(locateReceipt(identity, 'main', task.id)).toBe(false);
  await refresh([]);
  expect(locateReceipt(identity, 'main', chat.id)).toBe(false);
});

it.each(['unknown', 'failed', 'stopped'] as const)('reports %s independently from progress or a partial answer', async state => {
  const { el, refresh } = await show([{ ...chat, state, progress: 'editing' }]);
  const details = requireValue(el.querySelector('[data-bot-main-chat-reply] details'));
  expect(details.textContent).toContain(state === 'unknown' ? 'receipt.unknown' : 'receipt.interrupted');
  expect(details.textContent).not.toContain('receipt.textOnly');
  expect(details.textContent).not.toContain('dispatch.completed');
  expect(details.textContent).not.toContain('timeline.editing');
  if (state === 'unknown') {
    await refresh([{ ...chat, state, resolvedAt: 2 }]);
    expect(details.textContent).toContain('timeline.reconciled');
    expect(details.textContent).not.toContain('dispatch.completed');
  }
});

it.each([['opencode','OpenCode'],['claude-code','Claude Code'],['codex','Codex']] as const)(
  'uses the recorded %s executor on the timeline after switching back to DSH',async(executor,label)=>{
    const {el}=await show([{...chat,executor,startsMainChat:true}]);
    const reply=requireValue(el.querySelector('[data-bot-main-chat-reply]'));
    expect(reply.textContent).toContain(label);
    if(executor!=='codex')expect(reply.textContent).not.toContain('Codex');
  });

it('shows the Codex extension notice only while the single-task form targets Codex', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const el = document.createElement('div');
  const root = createRoot(el);
  const page: DispatchPage = {
    kind: 'dispatch', online: true, enabled: true, sessionId: 'main', previewChars: 60, rows: [],
    connections: [
      { executor: 'codex', status: 'verified', version: '0.3.0-rc.2' },
      { executor: 'opencode', status: 'verified', version: '0.3.0-rc.2' },
    ],
  };
  const actions: DispatchActions = { request: async () => page, allow: async () => {}, watch: () => () => {} };
  try {
    await act(async () => root.render(<ExternalDispatchPanel
      bot={{ ...owner, allowedExecutors: ['codex', 'opencode'] }} sessionId="main" actions={actions} t={key => key} />));
    const select = requireValue(el.querySelector('select'));
    expect(el.textContent).toContain('dispatch.extension');
    await act(async () => {
      select.value = 'opencode';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(el.textContent).toContain('dispatch.isolated');
    expect(el.textContent).not.toContain('dispatch.extension');
  } finally {
    await act(async () => root.unmount());
  }
});

it('labels the handoff using only acknowledged context on the first reply', async () => {
  const first = { ...chat, startsMainChat:true, historyCount:3, materials:{ role:true, instructions:true, skills:0, cumulative:0 } };
  const f = await show([first]);
  const boundary = () => f.el.querySelector('[data-bot-main-chat-context]')?.textContent;
  expect(boundary()).toBe('timeline.newContext');
  const delivered = { ...first, turnId:'received' };
  await f.refresh([delivered]);
  expect(boundary()).toBe('timeline.withHistory');
  await f.refresh([{ ...delivered, historyCount:0 }]);
  expect(boundary()).toBe('timeline.profileOnly');
  await f.refresh([{ ...delivered, historyCount:0, memoryCount:1 }]);
  expect(boundary()).toBe('timeline.noHistory');
  await f.refresh([{ ...delivered, startsMainChat:false }]);
  expect(boundary()).toBeUndefined();
});
