// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { GROUP_TIMELINE_LIMIT, groupKey, type GroupTurn } from '../../src/shared/groups.js';
import { GroupTaskHistory, groupTasks, taskPreviews } from '../../src/client/components/GroupTaskHistory.js';
import type { GroupActions } from '../../src/client/groups-state.js';
import { view } from './group-fixture.js';
import en from '../../locale/en.json';

function history() {
  const data = view();
  data.turns = [1, 2, 3].map((n): GroupTurn => ({
    id: `turn:${n}`, group: groupKey(data.group), mode: 'natural', state: 'idle', operationId: `op:${n}`, requestDigest: 'digest',
    inputMessageId: `prompt-${n}`, inputSeq: n * 10, revision: 1, createdAt: n, updatedAt: n, schemaVersion: 1,
    membershipRevision: 1, contextThroughSeq: 0, orderedMemberIds: ['member:alpha'],
  }));
  data.messages = data.turns.flatMap(turn => [
    { id: turn.inputMessageId, turnId: turn.id, authorKind: 'user' as const, at: turn.createdAt, seq: turn.createdAt * 10, text: 'Repeat task' },
    { id: `bot-${turn.id}`, turnId: turn.id, authorKind: 'bot' as const, at: turn.createdAt, seq: turn.createdAt * 10 + 1, text: 'Never list this reply' },
  ]);
  return data;
}

it('indexes exact human starts, including identical prompts, in message order only', () => {
  const data = history();
  data.turns.reverse();
  data.messages.push({ id: 'followup', authorKind: 'user', turnId: 'turn:1', seq: 50, at: 8, text: 'extra' });
  expect(groupTasks(data, []).map(t => [t.number, t.id])).toEqual([[1, 'prompt-1'], [2, 'prompt-2'], [3, 'prompt-3']]);
  expect(taskPreviews(data.messages).some(p => p.text.includes('Never'))).toBe(false);
  const [first, second] = data.turns, [message] = data.messages;
  if (!first || !second || !message) throw new Error('Missing fixture');
  message.authorKind = 'proactive';
  first.inputSeq = 29;
  second.group.groupCreatedAt++;
  expect(groupTasks(data, [])).toHaveLength(0);
});

it('loads an earlier prompt on demand and focuses the exact original in this group only', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = history();
  const earlier = { ...data, messages: data.messages.slice(0, 2) };
  data.messages = data.messages.slice(2);
  data.hasEarlier = true;
  const surface = document.createElement('div');
  surface.dataset.conversationContent = '';
  surface.dataset.conversationSession = data.group.rootSessionId;
  document.body.append(surface);
  const seat = document.createElement('div');
  surface.append(seat);
  const root = createRoot(seat);
  const target = document.createElement('div');
  Object.assign(target.dataset, { workspaceGroup: 'group:one:1', workspaceGroupMessage: 'prompt-1', workspaceGroupTurn: 'turn:1' });
  target.tabIndex = -1;
  target.scrollIntoView = vi.fn();
  const other = target.cloneNode() as HTMLElement;
  other.dataset.workspaceGroup = 'group:two:1';
  surface.append(other);
  const fetchPage = vi.fn(async () => ({ ok: true, value: earlier }));
  const loadThrough = vi.fn(async () => { surface.append(target); });
  const actions = { loadThrough, remote: () => ({ view: fetchPage }) } as unknown as GroupActions;
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  try {
    await act(async () => root.render(<GroupTaskHistory view={data} actions={actions} t={t} />));
    expect(fetchPage).not.toHaveBeenCalled();
    await act(async () => surface.querySelector<HTMLButtonElement>('[data-group-task-nav] button')?.click());
    expect(fetchPage).toHaveBeenCalledWith(groupKey(data.group), { beforeSeq: 20, limit: GROUP_TIMELINE_LIMIT });
    const item = surface.querySelector<HTMLButtonElement>('[data-task-start="1"]');
    expect(item?.textContent).toContain('Repeat task');
    await act(async () => item?.click());
    expect(loadThrough).toHaveBeenCalledWith(groupKey(data.group), 10);
    expect(document.activeElement).toBe(target);
    expect(surface.querySelector('[role=dialog]')).toBeNull();
  } finally { await act(async () => root.unmount()); surface.remove(); }
});

it('tracks user messages independently of task grouping, late replies and expanded execution content', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = history();
  data.taskIndex = { revision: 1, rows: [
    { number: 1, kind: 'new', turnId: 'turn:1', root: 'turn:1', source: 'rule' },
    { number: 2, kind: 'supplement', turnId: 'turn:2', root: 'turn:1', source: 'rule' },
    { number: 3, kind: 'chat', turnId: 'turn:3', root: 'turn:3', source: 'rule' },
  ] };
  data.messages.push({ id: 'extra', authorKind: 'user', turnId: 'turn:3', seq: 35, at: 4, text: 'extra' });
  const surface = document.createElement('div');
  surface.dataset.conversationContent = '';
  surface.dataset.conversationSession = data.group.rootSessionId;
  const seat = document.createElement('div'), scroll = document.createElement('div'), flow = document.createElement('div');
  scroll.dataset.conversationScroll = '';
  flow.dataset.chatFlow = '';
  document.body.append(surface);
  surface.append(scroll, seat);
  scroll.append(flow);
  Object.defineProperties(surface, { clientHeight: { value: 600 }, clientWidth: { value: 1200 } });
  Object.defineProperties(scroll, { clientHeight: { value: 600 }, scrollHeight: { value: 1400 } });
  const anchor = (id: string, turn: string, author: string, y: number) => {
    const wrapper = document.createElement('div'), bubble = document.createElement('div');
    Object.assign(wrapper.dataset, { workspaceGroup: 'group:one:1', workspaceGroupMessage: id, workspaceGroupTurn: turn });
    Object.assign(bubble.dataset, { groupAuthor: author, groupMessage: id });
    wrapper.getBoundingClientRect = bubble.getBoundingClientRect = () => ({ top: y } as DOMRect);
    wrapper.append(bubble);
    flow.append(wrapper);
    return wrapper;
  };
  anchor('prompt-1', 'turn:1', 'user', -350);
  anchor('prompt-2', 'turn:2', 'user', 90);
  anchor('bot-turn:1', 'turn:1', 'bot', 150);
  anchor('prompt-3', 'turn:3', 'user', 170).dataset.workspaceGroup = 'group:other:1';
  anchor('prompt-3', 'turn:3', 'user', 325);
  anchor('extra', 'turn:3', 'user', 540);
  const root = createRoot(seat);
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  const current = () => surface.querySelector<HTMLElement>('[data-task-mark][aria-current]')?.dataset.taskMark;
  const move = async (top: number) => act(async () => {
    scroll.scrollTop = top;
    scroll.dispatchEvent(new Event('scroll'));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
  try {
    scroll.scrollTop = 500;
    await act(async () => root.render(<GroupTaskHistory view={data} actions={{} as GroupActions} t={t} />));
    expect([...surface.querySelectorAll('[data-task-mark]')].map(mark => mark.textContent)).toEqual(['1', '2', '3', '4']);
    expect(current()).toBe('2');
    await move(799.5);
    expect(current()).toBe('4');
    await move(500);
    expect(current()).toBe('2');
    await move(0);
    expect(current()).toBe('1');
  } finally { await act(async () => root.unmount()); surface.remove(); }
});
