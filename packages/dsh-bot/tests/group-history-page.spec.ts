import { expect, it, vi } from 'vitest';
import { Serial } from '../src/host/common/operations.js';
import { GroupMessages } from '../src/host/groups/messages.js';
import type { GroupRoots } from '../src/host/groups/roots.js';
import type { GroupState } from '../src/host/groups/state.js';
import { readConversation, readGroupPage, readHistory, readTaskPage } from '../src/client/group-history.js';
import { GROUP_ROOT_PRESET, GROUP_TIMELINE_LIMIT, type GroupTurn, type GroupDelivery, type GroupKey } from '../src/shared/groups.js';
import { historyResultSchema } from '../src/shared/group-history.js';
import type { GroupMethods } from '../src/shared/groups-contract.js';

const key = { groupId: 'group', groupCreatedAt: 1 };

function fixture(count: number, minimal = false) {
  const group = { id: key.groupId, createdAt: key.groupCreatedAt, rootSessionId: 'root' };
  if (!minimal) Object.assign(group, { name: 'History', operationId: 'create', createDigest: 'hash', rootPresetId: GROUP_ROOT_PRESET,
    cwd: '/group', mode: 'natural', membershipRevision: 1, revision: 1, archived: false, state: 'ready', updatedAt: 1, schemaVersion: 1 });
  const turns: GroupTurn[] = [];
  const events: Array<{ type: string; seq: number; time: number; data: { id: string; source: object; content: object[] } }> = [];
  const append = () => {
    const i = turns.length;
    const entry = { id: `turn-${i}`, inputMessageId: `input-${i}`, replyTo: i > 0 ? `input-${i - 1}` : undefined, state: 'completed' };
    if (!minimal) Object.assign(entry, { group: key, inputSeq: i+1, mode: 'natural', operationId: `op:${i}`,
      requestDigest: 'digest', revision: 1, schemaVersion: 1, createdAt: i+1, updatedAt: i+1,
      orderedMemberIds: [], contextThroughSeq: i, membershipRevision: 1 });
    turns.push(entry as GroupTurn);
    events.push({ type: 'user/message', seq: i+1, time: i+1,
      data: { id: entry.inputMessageId, source: { kind: 'user' }, content: [{ type: 'text', text: 'Example' }] } });
  };
  for (let i = 0; i < count; i++) append();
  const snapshotEvents = vi.fn(() => [...events, { type: 'turn/end' }]);
  const agent = { session: { header: { agentPreset: GROUP_ROOT_PRESET }, snapshotEvents } };
  const deliveries = new Map<string, GroupDelivery[]>();
  const files = vi.fn(() => '/owned'), openWorkspacePath = vi.fn(async () => ({ opened: true }));
  const state = {
    queue: new Serial(), roots: new Map([[group.id, { agent }]]), registry: {}, reasons: new Map(),
    members: () => [], memberLimit: () => 6, turns: () => turns, deliveries: (id: string) => deliveries.get(id) ?? [],
    record(k: GroupKey) { if (k.groupId !== key.groupId || k.groupCreatedAt !== key.groupCreatedAt) throw Error('Other group'); return group; },
    closedExportReviews: () => new Map(), table: () => new Map(),
    ctx: { get: (name: string) => name === 'attachments' ? { fileHostPath: files } :
      { workspaceDesktop: () => ({ available: true }), openWorkspacePath } },
  } as unknown as GroupState;
  const history = new GroupMessages(state, { restore: async () => {} } as unknown as GroupRoots);
  const remote = {
    historyPage: vi.fn<GroupMethods['historyPage']>(async (k, q) => ({ ok: true, value: historyResultSchema.parse(await history.historyPage(k, q, true)) })),
    view: vi.fn<GroupMethods['view']>(async (k, p) => ({ ok: true, value: await history.view(k, p) })),
  } as unknown as GroupMethods;
  return { group, history, events, turns, deliveries, state, append, remote, files };
}

it.each([100, 2000, 10000])('bounds a one-message history response at %i turns', async total => {
  const { history } = fixture(total, true);
  const legacy = await history.view(key, { limit: 1 });
  const page = await history.historyPage(key, { scope: 'messages', limit: 1 });
  const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  console.log('GROUP_HISTORY_BYTES', JSON.stringify({ total, legacy: bytes(legacy), paged: bytes(page),
    messages: page.view.messages.length, turns: page.view.turns.length, deliveries: page.view.deliveries.length }));
  expect(legacy.turns).toHaveLength(total);
  expect(page.view.messages).toEqual(legacy.messages);
  expect(page.view.turns).toEqual(legacy.turns.slice(-1));
  expect(page.view.deliveries).toHaveLength(0);
  expect(page.view.latest).toEqual(legacy.latest);
  expect(bytes(page)).toBeLessThan(1024);
});

const delivery = (turnId: string, ordinal: number): GroupDelivery => ({
  id: `${turnId}:${ordinal}`, ordinal, turnId, state: 'completed', memberId: 'member:one',
  bot: { botId: 'one', botCreatedAt: 1 }, botRevision: 1, presetId: 'bot-one', contextOutputMessageIds: [], contextTruncated: false,
});

it('keeps a fixed upper bound while the live summary advances, and verifies historical file ownership', async () => {
  const f = fixture(5);
  f.events[0]?.data.content.push({ type: 'file', attachment: { attachmentId: 'doc', name: 'notes', bytes: 1 } });
  const start = await f.history.historyPage(key, { scope: 'messages', limit: 2 });
  f.append();
  const middle = await f.history.historyPage(key, { scope: 'messages', limit: 2, beforeSeq: 4, throughSeq: start.throughSeq });
  const end = await f.history.historyPage(key, { scope: 'messages', limit: 2, beforeSeq: 2, throughSeq: middle.throughSeq });
  expect([end, middle, start].flatMap(page => page.view.messages.map(m => m.seq))).toEqual([1, 2, 3, 4, 5]);
  expect(end.view.latest?.seq).toBe(6);
  expect(end.view.hasEarlier).toBe(false);
  expect(end.view.messages[0]?.attachments?.[0]?.attachment.attachmentId).toBe('doc');
  const signal = new AbortController().signal;
  await expect(f.history.openAttachment(key, 'input-0', 'doc', signal)).resolves.toMatchObject({ opened: true });
  await expect(f.history.openAttachment(key, 'input-0', 'other', signal)).rejects.toThrow();
  await expect(f.history.openAttachment(key, 'input-3', 'doc', signal)).rejects.toThrow();
  await expect(f.history.openAttachment({ ...key, groupCreatedAt: 2 }, 'input-0', 'doc', signal)).rejects.toThrow();
  expect(f.files).toHaveBeenCalledOnce();
  const quote = await readGroupPage(f.remote, key, { scope: 'message', messageId: 'input-0' }, signal);
  expect(quote.messages[0]?.id).toBe('input-0');
  expect(f.remote.historyPage).toHaveBeenCalledOnce();
  expect(f.remote.view).not.toHaveBeenCalled();
});

it('joins long delivery chains and a paginated owner task book without duplicating turns or disclosing proofs', async () => {
  const f = fixture(205);
  Object.assign(f.group, { leader: { botId: 'alpha', botCreatedAt: 1 } });
  Object.assign(f.state, { taskRecords: { table: () => new Map() } });
  Object.assign(f.turns[0] ?? {}, { delegatedEngines: [{ scope: 'private-scope' }] });
  f.deliveries.set('turn-0', Array.from({ length: 205 }, (_, i) => delivery('turn-0', i)));
  const first = await f.history.historyPage(key, { scope: 'turn', turnId: 'turn-0' });
  expect(first.view.deliveries).toHaveLength(GROUP_TIMELINE_LIMIT);
  expect(first.nextDelivery).toBe('turn-0:199');
  expect(JSON.stringify(first)).not.toContain('private-scope');
  const page = await readHistory(f.remote, key, { scope: 'directory' });
  expect(page?.turns).toHaveLength(205);
  expect(page?.deliveries.map(d => d.ordinal)).toEqual(Array.from({ length: 205 }, (_, i) => i));
  expect(page?.taskIndex?.rows).toHaveLength(205);
  expect(page?.taskIndex?.rows[0]?.turnId).toBe('turn-0');
  expect((await f.history.historyPage(key, { scope: 'directory' }, false)).view.taskIndex).toBeUndefined();
  await expect(f.history.historyPage(key, { scope: 'messages', afterDeliveryId: 'unknown' })).rejects.toThrow();
});

it('keeps old active work and stale reviews outside the visible page without reading held content', async () => {
  const f = fixture(250);
  const id = crypto.randomUUID();
  const flow = { id, state: 'awaiting-approval' };
  Object.defineProperty(flow, 'envelope', { get() { throw Error('must not read held content'); } });
  const kernel = { assertReadable() {}, assertOwnership() {}, domain: { table: () => new Map([[id, flow]]) } };
  Object.assign(f.state.registry, { memoryKernel: kernel, memoryOutlets: { kernel } });
  Object.assign(f.turns[1] ?? {}, { state: 'running' });
  f.deliveries.set('turn-0', [{ ...delivery('turn-0', 0), revision: 1, state: 'failed', reasonCode: 'export-approval-required', exportFlowId: id }]);
  const signal = new AbortController().signal;
  const recent = await readConversation(f.remote, key, signal);
  expect(recent.messages).toHaveLength(100);
  expect(recent.turns).toHaveLength(102);
  expect(recent.exportPendingCount).toBe(1);
  expect(recent.running).toBe(true);
  expect(recent.deliveries[0]?.id).toBe('turn-0:0');
  expect(f.remote.view).not.toHaveBeenCalled();
  Object.assign(f.group, { membershipRevision: 2 });
  const changed = await readConversation(f.remote, key, signal);
  expect(changed.exportPendingCount).toBe(0);
  expect(changed.deliveries[0]?.id).toBe('turn-0:0');
});

it('falls back only on an older Host and rejects a response from another group', async () => {
  const f = fixture(4);
  const legacy = { view: f.remote.view } as GroupMethods;
  expect((await readGroupPage(legacy, key, { scope: 'messages', limit: 1 })).turns).toHaveLength(4);
  const page = await f.history.historyPage(key, { scope: 'messages', limit: 1 });
  page.view.group.createdAt++;
  vi.mocked(f.remote.historyPage).mockResolvedValueOnce({ ok: true, value: page }).mockRejectedValueOnce(Error('offline'));
  await expect(readGroupPage(f.remote, key, { scope: 'messages', limit: 1 })).rejects.toThrow();
  await expect(readGroupPage(f.remote, key, { scope: 'messages', limit: 1 })).rejects.toThrow();
  expect(f.remote.view).toHaveBeenCalledOnce();
});

it('preserves legacy owner tasks, redaction and guest privacy across a permission change', async () => {
  const f = fixture(3);
  Object.assign(f.group, { leader: { botId: 'alpha', botCreatedAt: 1 } });
  Object.assign(f.state, { taskRecords: { table: () => new Map() } });
  Object.assign(f.turns[1] ?? {}, { guestQuestion: { name: 'Guest', bot: { botId: 'visitor', botCreatedAt: 1 } } });
  f.deliveries.set('turn-0', [{ ...delivery('turn-0', 0), childSessionId: 'private-child', codexThread: 'private-thread',
    codex: { memberId: 'member:one', once: false, write: false, instructions: false, scope: 'owner-scope' } }]);
  f.deliveries.set('turn-1', [{ ...delivery('turn-1', 0), childSessionId: 'private-guest',
    childMessageId: 'private-message', failure: { message: 'private-error' } }]);
  for (const owner of [true, false]) {
    const legacy = await f.history.view(key, {}, owner);
    const directory = (await f.history.historyPage(key, { scope: 'directory' }, owner)).view;
    const messages = (await f.history.historyPage(key, { scope: 'messages' }, owner)).view;
    expect(directory.taskIndex).toEqual(legacy.taskIndex);
    expect(Boolean(directory.taskIndex)).toBe(owner);
    expect(messages.taskIndex).toBeUndefined();
    expect(directory.turns).toEqual(legacy.turns);
    expect(directory.deliveries).toEqual(legacy.deliveries);
    expect(messages.deliveries).toEqual(legacy.deliveries);
    expect(messages.messages).toEqual(legacy.messages);
    expect(JSON.stringify(directory)).not.toContain('private-');
    expect(JSON.stringify(messages)).not.toContain('private-');
    expect(directory.deliveries[0]?.codex?.scope).toBe(owner ? 'owner-scope' : 'redacted');
  }
});


it('opens 10,000 ordinary tasks in one request and continues with durable message-order ordinals', async () => {
  const f = fixture(10_000);
  const signal = new AbortController().signal;
  delete (f.turns[9987] as GroupTurn).inputSeq;
  f.deliveries.set('turn-9999', Array.from({ length: 210 }, (_, i) => delivery('turn-9999', i)));
  const first = await readTaskPage(f.remote, key, undefined, undefined, signal);
  expect(f.remote.historyPage).toHaveBeenCalledTimes(1);
  expect(first?.view.messages).toHaveLength(GROUP_TIMELINE_LIMIT);
  expect(first?.numbers.get('turn-9987')).toBe(9988);
  expect(first?.numbers.get('turn-9999')).toBe(10_000);
  expect(first?.nextTurn).toBe('turn-9800');
  f.append();
  const second = await readTaskPage(f.remote, key, first?.throughSeq, first?.nextTurn, signal);
  expect(second?.numbers.get('turn-9799')).toBe(9800);
  expect(second?.numbers.has('turn-9800')).toBe(false);
  expect(second?.throughSeq).toBe(10_000);
  expect(f.remote.view).not.toHaveBeenCalled();
});

it('keeps a cross-page supplement with its original task and withholds owner relations from non-owners', async () => {
  const f = fixture(5);
  Object.assign(f.group, { leader: { botId: 'alpha', botCreatedAt: 1 } });
  const rows = f.turns.map((turn, i) => ({ turnId: turn.id, number: 8+i,
    kind: i===4 ? 'supplement' : 'new', root: i===4 ? 'turn-0' : turn.id, source: 'owner' }));
  Object.assign(f.state, { taskRecords: { table: () => ({ get: () => ({ revision: 2, rows }) }) } });
  const query = { scope: 'directory', taskPage: true, limit: 2 };
  const recent = await f.history.historyPage(key, query, true);
  expect(recent.view.messages.map(m => m.turnId)).toEqual(['turn-2', 'turn-3']);
  const earlier = await f.history.historyPage(key, { ...query, beforeTurnId: recent.nextTurn }, true);
  expect(earlier.nextTurn).toBeUndefined();
  expect(earlier.view.messages.map(m => m.turnId)).toEqual(['turn-0', 'turn-1', 'turn-4']);
  expect(earlier.view.taskIndex?.rows.map(r => [r.root, r.number])).toEqual([['turn-0',8], ['turn-1',9], ['turn-0',12]]);
  const member = await f.history.historyPage(key, query, false);
  expect(member.view.taskIndex).toBeUndefined();
  expect(member.view.messages.map(m => m.turnId)).toEqual(['turn-3', 'turn-4']);
  expect(member.taskNumbers).toEqual([4,5]);
});
