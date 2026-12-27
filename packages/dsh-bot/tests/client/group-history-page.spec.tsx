// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { GroupTaskHistory } from '../../src/client/components/GroupTaskHistory.js';
import { GroupMaterialsList } from '../../src/client/components/GroupMaterials.js';
import { GroupConversation } from '../../src/client/components/GroupsPanel.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import { groupKey, type GroupView } from '../../src/shared/groups.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import { bots, view, summary } from './group-fixture.js';
import { button, click, field, fill } from './helpers.js';
import en from '../../locale/en.json';

const t = ((key: keyof typeof en.ui, params?: Record<string, unknown>) =>
  en.ui[key].replace(/\{(\w+)\}/g, (_match, k) => String(params?.[k] ?? k))) as PropsLocale<'dsh-bot'>['t'];

function fixture() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context(), element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  const recent = view();
  recent.group.mode = 'natural';
  recent.messages = [{ id: 'recent', seq: 50, turnId: 'now', at: 50, text: 'No materials', authorKind: 'bot' }];
  recent.latest = { seq: 50, at: 50 };
  recent.hasEarlier = true;
  const send = vi.fn<GroupMethods['send']>(async () => { throw Error('response lost'); });
  const operationReceipt = vi.fn<GroupMethods['operationReceipt']>(async (group, input) => ({
    ok: true, value: { group, operationId: input.operationId, status: 'unknown' },
  }));
  const historyPage = vi.fn<GroupMethods['historyPage']>(async (_, query) => ({
    ok: true, value: { view: query.scope === 'messages' ? recent : { ...recent, messages: [], hasEarlier: false }, throughSeq: 50 },
  }));
  const remote = { historyPage, operationReceipt, send, list: async () => ({ ok: true, value: [summary()] }),
    view: vi.fn(async () => { throw Error('Legacy scan'); }) } as unknown as GroupMethods;
  ctx.provide('remote.dshBot.groups', remote);
  const actions = createGroupActions(ctx, {});
  return { root, element, actions, historyPage, operationReceipt, recent, remote, send,
    async close() { await act(async () => root.unmount()); element.remove(); await ctx.fiber.dispose(); } };
}

it.each(['unknown', 'missing', 'offline'] as const)('keeps the draft and original operation after a lost response and an %s receipt', async reason => {
  const f = fixture();
  try {
    await act(async () => f.root.render(<GroupConversation workspace summary={summary()} actions={f.actions} bots={bots}
      expandedTurns={{}} onExpandTurn={() => {}} onOpenSession={async () => {}} t={t} />));
    const draft = field(f.element, t('groups.message'));
    await fill(draft, 'Check old order');
    const submit = () => click(button(f.element, t('groups.send')));
    await submit();
    const original = f.actions.draft(f.recent.group.rootSessionId).operation;
    expect(original?.request.operationId).toBeTruthy();
    if (reason === 'offline') f.operationReceipt.mockRejectedValueOnce(Error('offline'));
    if (reason === 'missing') f.operationReceipt.mockResolvedValueOnce({ ok: false,
      error: new RemoteError('gateway/invocation-unavailable', '', { endpoint: 'dshBot.groups/operationReceipt' }) });
    await submit();
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.actions.draft(f.recent.group.rootSessionId).operation).toEqual(original);
    expect(f.element.textContent).toContain(t('groups.receiptUnknown'));
    expect(draft.value).toBe('Check old order');
    f.operationReceipt.mockImplementation(async (group, input) => ({ ok: true, value: {
      group, operationId: input.operationId, status: 'accepted', turnId: 'historic-order',
    } }));
    await submit();
    expect(f.send).toHaveBeenCalledOnce();
    expect(draft.value).toBe('');
    expect(f.actions.draft(f.recent.group.rootSessionId).operation).toBeUndefined();
    expect(f.remote.view).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('loads early material on demand without an empty flash and forgets it when membership changes', async () => {
  const f = fixture();
  const { group } = f.recent, key = groupKey(group);
  const older: GroupView = { ...f.recent, hasEarlier: false, turns: [{
    id: 'past', operationId: 'ask', createdAt: 1, updatedAt: 1, inputMessageId: 'question', inputSeq: 1,
    group: key, mode: 'natural', membershipRevision: 1, orderedMemberIds: [], contextThroughSeq: -1,
    state: 'completed', revision: 1, schemaVersion: 1, requestDigest: 'digest',
  }], messages: [
    { id: 'question', turnId: 'past', at: 1, seq: 1, text: 'Previous question', authorKind: 'user' },
    { id: 'published', turnId: 'past', at: 2, seq: 2, text: 'Result', authorKind: 'bot' },
  ], deliveries: [{
    id: 'past:0', turnId: 'past', state: 'completed', ordinal: 0, memberId: 'member:alpha', outputMessageId: 'published',
    bot: { botId: 'alpha', botCreatedAt: 1 }, botRevision: 1, presetId: 'bot-alpha', contextTruncated: false, contextOutputMessageIds: [],
  }] };
  f.historyPage.mockResolvedValueOnce({ ok: true, value: { throughSeq: 50, view: older } });
  const render = (data: GroupView) => act(async () => f.root.render(<GroupMaterialsList view={data} actions={f.actions} t={t} />));
  try {
    await render(f.recent);
    expect(f.element.textContent).not.toContain(t('botMode.materialsEmpty'));
    expect(f.historyPage).not.toHaveBeenCalled();
    await click(button(f.element, t('groups.older')));
    expect(f.historyPage).toHaveBeenCalledWith(key, { scope: 'messages', beforeSeq: 50, throughSeq: 50 });
    expect(f.element.querySelector('[data-group-result="past:0"]')?.textContent).toContain('Previous question');
    expect(f.element.querySelector('article')?.textContent).toContain('Previous question');
    expect(f.element.querySelector('[data-group-earlier-materials]')).toBeNull();
    await render({ ...f.recent, group: { ...group, membershipRevision: 2 } });
    expect(f.element.textContent).not.toContain('Previous question');
    expect(f.remote.view).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('finds a pre-sequence task in the directory when only bot replies are visible initially', async () => {
  const f = fixture();
  const key = groupKey(f.recent.group);
  f.element.dataset.conversationContent = '';
  f.element.dataset.conversationSession = f.recent.group.rootSessionId;
  const early: GroupView = { ...f.recent, hasEarlier: false, turns: [{
    id: 'past', operationId: 'ask', createdAt: 1, updatedAt: 1, inputMessageId: 'question',
    group: key, mode: 'natural', membershipRevision: 1, orderedMemberIds: [], contextThroughSeq: -1,
    state: 'completed', revision: 1, schemaVersion: 1, requestDigest: 'digest',
  }], messages: [{ id: 'question', turnId: 'past', at: 1, seq: 1, text: 'Early specification', authorKind: 'user' }] };
  f.historyPage.mockImplementation(async (_, request) => ({ ok: true, value: {
    throughSeq: 50,
    taskNumbers: [1],
    view: request.scope === 'directory' ? { ...early, taskIndex: { revision: 1, rows: [
      { turnId: 'past', kind: 'new', number: 8, root: 'past', source: 'owner' },
    ] } } : early,
  } }));
  try {
    await act(async () => f.root.render(<GroupTaskHistory view={f.recent} actions={f.actions} t={t} />));
    expect(f.historyPage).not.toHaveBeenCalled();
    await act(async () => f.element.querySelector<HTMLButtonElement>('[data-group-task-nav] button')?.click());
    const search = f.element.querySelector<HTMLInputElement>('input[type="search"]');
    if (!search) throw new Error('Missing historical task search');
    await fill(search, 'no match');
    expect(f.element.querySelector('[data-task-start="8"]')).toBeNull();
    await fill(search, 'specification');
    expect(f.element.querySelector('[data-task-start="8"]')?.textContent).toContain('Early specification');
    expect(f.historyPage.mock.calls.map(([, request]) => request.scope)).toEqual(['directory']);
    expect(f.remote.view).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('shares the cold and earlier pages before looking up only genuinely missing quotes', async () => {
  const { WorkspaceMessage } = await import('../../src/client/workspace-group.js');
  const f = fixture();
  const key = groupKey(f.recent.group);
  const question = { id: 'question', seq: 1, at: 1, turnId: 'old', text: 'Earlier question', authorKind: 'user' as const };
  const replies = Array.from({ length: 12 }, (_, i) => ({
    ...question, id: `reply-${i}`, seq: i + 2, replyTo: i === 0 ? 'other-window' : question.id, text: 'Answer',
  }));
  const earlier = { ...f.recent, messages: [question, ...replies], hasEarlier: false };
  const remoteQuote = { ...question, id: 'other-window', text: 'Different page' };
  const scopes = () => f.historyPage.mock.calls.map(([, q]) => q.scope);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  f.historyPage.mockImplementation(async (_, request) => {
    if (request.scope === 'messages' && request.beforeSeq) await pending;
    const messages = request.scope === 'message' ? [remoteQuote] : [];
    const page = request.scope === 'messages' ? request.beforeSeq ? earlier : f.recent : { ...earlier, messages };
    return { ok: true, value: { view: page, throughSeq: 50 } };
  });
  try {
    await act(async () => f.root.render(replies.map(message =>
      <WorkspaceMessage key={message.id} node={{ data: { group: key, message } } as never}
        actions={f.actions} onOpenSession={async () => {}} t={t} />)));
    expect(scopes()).toEqual(['messages', 'activity', 'messages']);
    expect(f.element.textContent).toContain(t('groups.quoteLoading'));
    await act(async () => release());
    expect(scopes()).toEqual(['messages', 'activity', 'messages', 'message']);
    expect(f.historyPage.mock.calls.at(-1)?.[1]).toMatchObject({ messageId: 'other-window' });
    const quotes = [...f.element.querySelectorAll('blockquote')].map(el => el.textContent);
    expect(quotes.filter(text => text?.includes(question.text))).toHaveLength(11);
    expect(quotes[0]).toContain(remoteQuote.text);
    expect(f.remote.view).not.toHaveBeenCalled();
  } finally { release(); await f.close(); }
});


function taskMenu() {
  const f = fixture();
  f.element.dataset.conversationContent = '';
  f.element.dataset.conversationSession = f.recent.group.rootSessionId;
  const page = (n: number) => ({
    throughSeq: 50, nextTurn: n > 1 ? `task-${n}` : undefined, taskNumbers: [n],
    view: { ...f.recent, hasEarlier: false, turns: [{
      id: `task-${n}`, inputMessageId: `question-${n}`, group: groupKey(f.recent.group),
      mode: 'natural' as const, operationId: `ask-${n}`, membershipRevision: 1, orderedMemberIds: [], contextThroughSeq: -1,
      state: 'completed' as const, revision: 1, schemaVersion: 1 as const, requestDigest: 'digest', createdAt: n, updatedAt: n,
    }], messages: [{ id: `question-${n}`, turnId: `task-${n}`, at: n, seq: n, text: `Title ${n}`, authorKind: 'user' as const }] },
  });
  const toggle = () => act(async () => f.element.querySelector<HTMLButtonElement>('[data-group-task-nav] button')?.click());
  const open = async () => {
    await act(async () => f.root.render(<GroupTaskHistory view={f.recent} actions={f.actions} t={t} />));
    await toggle();
  };
  return { ...f, page, open, toggle };
}

it('opens only recent task titles, adds older roots on request and searches all remaining pages', async () => {
  const f = taskMenu();
  try {
    f.historyPage.mockImplementation(async (_, query) => {
      if (query.scope !== 'directory' || !query.taskPage) throw Error('Unexpected scan');
      return { ok: true, value: f.page(query.beforeTurnId === 'task-2' ? 1 : query.beforeTurnId === 'task-3' ? 2 : 3) };
    });
    await f.open();
    expect(f.historyPage).toHaveBeenCalledTimes(1);
    expect(f.element.querySelector('[data-task-start="3"]')?.textContent).toContain('Title 3');
    await click(button(f.element, t('groups.tasks.earlier')));
    expect(f.historyPage).toHaveBeenCalledTimes(2);
    expect([...f.element.querySelectorAll('[data-task-start]')].map(el => el.getAttribute('data-task-start'))).toEqual(['3', '2']);
    const search = f.element.querySelector<HTMLInputElement>('input[type="search"]');
    if (!search) throw new Error('Missing task search');
    await fill(search, 'Title 1');
    expect(f.historyPage).toHaveBeenCalledTimes(3);
    expect(f.element.querySelector('[data-task-start="1"]')?.textContent).toContain('Title 1');
    expect(f.element.querySelector('[data-group-earlier-tasks]')).toBeNull();
    expect(f.remote.view).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('aborts a late search on close and never downgrades a permission failure to a legacy scan', async () => {
  const f = taskMenu();
  let finish = () => {};
  try {
    f.historyPage.mockResolvedValueOnce({ ok: true, value: f.page(3) });
    f.historyPage.mockImplementationOnce(async () => new Promise(resolve => { finish = () => resolve({ ok: true, value: f.page(2) }); }));
    await f.open();
    const search = f.element.querySelector<HTMLInputElement>('input[type="search"]');
    if (!search) throw new Error('Missing task search');
    await fill(search, 'Title 1');
    await f.toggle();
    await act(async () => finish());
    expect(f.historyPage).toHaveBeenCalledTimes(2);
    f.historyPage.mockResolvedValueOnce({ ok: false, error: new RemoteError('dsh-bot/approval-denied', '', {}) });
    await f.toggle();
    expect(f.historyPage).toHaveBeenCalledTimes(3);
    expect(f.element.textContent).toContain(t('groups.tasks.retry'));
    expect(f.element.textContent).not.toContain('Title 2');
    expect(f.remote.view).not.toHaveBeenCalled();
  } finally { await f.close(); }
});


it('retains the old title scan for an explicitly unsupported directory request only', async () => {
  const f = taskMenu();
  try {
    const page = f.page(1);
    f.historyPage.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/input-invalid', '', { endpoint: 'dshBot.groups/historyPage', field: 'query' }) })
      .mockResolvedValueOnce({ ok: true, value: { throughSeq: 50, view: { ...page.view, messages: [] } } })
      .mockResolvedValueOnce({ ok: true, value: { throughSeq: 50, view: page.view } });
    await f.open();
    expect(f.historyPage.mock.calls.map(([, q]) => q.scope)).toEqual(['directory','directory','messages']);
    expect(f.historyPage.mock.calls[1]?.[1]).toEqual({ scope: 'directory' });
    expect(f.element.querySelector('[data-task-start="1"]')?.textContent).toContain('Title 1');
  } finally { await f.close(); }
});

it('rejects a membership change between task pages instead of appending a stale title', async () => {
  const f = taskMenu();
  try {
    const changed = f.page(1);
    changed.view.group = { ...changed.view.group, membershipRevision: changed.view.group.membershipRevision + 1 };
    f.historyPage.mockResolvedValueOnce({ ok: true, value: f.page(2) }).mockResolvedValueOnce({ ok: true, value: changed });
    await f.open();
    await click(button(f.element, t('groups.tasks.earlier')));
    expect(f.element.textContent).toContain(t('groups.tasks.retry'));
    expect(f.element.textContent).not.toContain('Title 1');
    expect(f.remote.view).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
