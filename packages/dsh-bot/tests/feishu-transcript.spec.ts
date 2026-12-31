import { expect, it, vi } from 'vitest';
import { runFixture } from './fixtures/feishu.js';
import { required } from './fixtures/required.js';
import { ChannelTranscripts, displaySession } from '../lib/host/im/transcript.js';
import type { Row, Store } from '../lib/host/im/contract.js';
import { defaultPolicy } from '../lib/shared/channels.js';
import { transcriptPage } from '../lib/shared/channel-chat.js';

function record(store: Store, text: string) {
  return required(Array.from(store.table('messages').entries(), ([, row]) => row).find((r) => r.text === text));
}
const request = (row: Row, ...extra: Row[]) => ({
  sessionId: displaySession(row),
  keys: [row, ...extra].map((item) => item.key),
});

it(
  'keeps an owner timeline through policy changes, scopes every lookup, and never discloses the private result',
  () =>
    runFixture(async (f) => {
      await f.bind();
      const app = await f.authorize();
      const subjectId = required(app.rules[0]).person.id;
      const group = { group: 'acceptance', thread: 'release' };
      const policy = defaultPolicy(true);
      policy.reply = 'summary';
      await f.authorize(group, policy);
      f.responses.push(
        '{"action":"chat","answer":"hello"}',
        '{"action":"task"}',
        'PRIVATE RESULT',
        '{"action":"chat","answer":"new"}'
      );
      await f.message('私聊一');
      await f.wait(1);
      await f.message('请接一项任务，整理两行清单', group);
      await f.wait(3);
      await f.act({ kind: 'save', subjectId, policy: defaultPolicy(false) });
      await f.message('私聊二');
      await f.wait(4);
      await vi.waitFor(async () =>
        expect((await f.view()).records.filter((r) => r.delivery === 'sent')).toHaveLength(3)
      );
      const first = record(f.store, '私聊一'),
        second = record(f.store, '私聊二');
      const task = record(f.store, '请接一项任务，整理两行清单');
      expect(first.session).not.toBe(second.session);
      expect(displaySession(first)).toBe(displaySession(second));
      expect(displaySession(task)).not.toBe(displaySession(first));
      for (const other of [
        { ...task, person: { ...task.person, id: 'new-pair' } },
        { ...task, bot: { ...task.bot, botCreatedAt: task.bot.botCreatedAt + 1 } },
        { ...task, generation: 'another-app-binding' },
        { ...task, event: { ...task.event, actor: { ...task.event.actor, id: 'someone-else' } } },
        { ...task, event: { ...task.event, reply: { ...task.event.reply, threadId: 'other-topic' } } },
      ])
        expect(displaySession(other)).not.toBe(displaySession(task));

      const owner = new ChannelTranscripts(f.ctx, f.registry, f.store);
      try {
        const items = transcriptPage.parse(owner.read(request(first, task, second, first)));
        expect(items.map((t) => t.text)).toEqual(['私聊一', '私聊二']);
        expect(items.flatMap((t) => t.replies.map((r) => r.text))).toEqual(['hello', 'new']);
        const result = transcriptPage.parse(owner.read(request(task, first)));
        expect(result).toHaveLength(1);
        expect(result[0]?.replies.map((r) => r.text)).toEqual(f.im.sent.slice(1, 3).map((m) => m.text));
        expect(JSON.stringify(result)).not.toMatch(/PRIVATE RESULT|acceptance|@_user_|私聊一/);
        expect(() => owner.read({ sessionId: displaySession(first), keys: Array(25).fill(first.key) })).toThrow();
        expect(() => owner.read({ sessionId: 'other-session', keys: [first.key] })).toThrow();
        await f.act({ kind: 'unbind' });
        expect(owner.read(request(first))).toEqual([]);
        await f.bind();
        expect(owner.read(request(task))).toEqual([]);
        expect(f.prompts).toHaveLength(4);
        expect(f.im.sent).toHaveLength(4);
      } finally {
        await owner.close();
      }
    }),
  10000
);

it(
  'restores only acknowledged text from durable delivery records after a cold restart',
  () =>
    runFixture(async (f) => {
      await f.bind();
      await f.authorize();
      f.responses.push('{"action":"chat","answer":"unknown reply"}', '{"action":"task"}', 'ready');
      const e = f.im.packet('答复丢失');
      f.im.lost.add(e.messageId);
      await f.im.emit(e);
      await f.wait(1);
      await f.message('请整理清单');
      await f.wait(3);
      await vi.waitFor(async () =>
        expect((await f.view()).records.find((r) => r.ticket === 'T1')?.delivery).toBe('sent')
      );
      // Stop between the receipt and the message's final write. The app
      // should confirm the exact result while leaving an unknown send unknown.
      const table = f.store.table('messages');
      const before = record(f.store, '请整理清单'),
        unknown = record(f.store, '答复丢失');
      await table.put(before.key, { ...before, delivery: 'sending', sendingPhase: 'result' });
      await table.put(unknown.key, {
        ...unknown,
        delivery: 'sending',
        sendingPhase: 'answer',
        notice: 'unknown reply',
      });
      await f.restart();
      const owner = new ChannelTranscripts(f.ctx, f.registry, f.store);
      try {
        const lost = record(f.store, '答复丢失'),
          task = record(f.store, '请整理清单');
        const rows = owner.read(request(lost, task));
        expect(rows[0]).toMatchObject({ delivery: 'unknown', replies: [] });
        expect(rows[1]?.delivery).toBe('sent');
        expect(rows[1]?.replies.map((r) => r.text)).toEqual(f.im.sent.slice(1).map((m) => m.text));
        await f.store.table('messages').put(task.key, { ...task, notice: 'different text' });
        expect(owner.read(request(task))[0]?.replies.map((r) => r.text)).toEqual([f.im.sent[1]?.text]);
        await f.store.table('messages').delete(task.key);
        expect(owner.read(request(task))).toEqual([]);
        expect(f.im.sent).toHaveLength(3);
        expect(f.prompts).toHaveLength(3);
      } finally {
        await owner.close();
      }
    }),
  10000
);

type Fixture = Parameters<Parameters<typeof runFixture>[0]>[0];

function projection(f: Fixture, original: Row) {
  const main = 'session-baa20000-1111-4222-b333-00000000000a';
  const header = { agentPreset: f.registry.config.presetIdPrefix + original.bot.botId };
  const events: Array<{type: string; data?: {text: string}}> = [{ type: 'turn/start' }];
  const agent = { id: main, session: { id: main, header, snapshotEvents: () => events } };
  const shown: string[] = [];
  const execute = vi.fn(async (_agent: unknown, command: string) => {
    const key = required(command.split(' ')[1]);
    shown.push(key);
    events.push({ type: 'command/done', data: { text: `dsh-bot-channel-turn:${key}` } });
    return { result: { kind: 'success' } };
  });
  const open = vi.fn(async () => ({ sessionId: main }));
  const isBoundLiveMain = vi.fn(() => true);
  const activity = vi.fn(async (_input: unknown) => {});
  Object.assign(f.registry, {
    mainSessions: { boundSessionId: () => main, open, isBoundLiveMain },
    recordActivity: activity,
  });
  const flush = vi.fn(async () => true);
  const list = vi.fn(async () => ({ items: [{ sessionId: main }] }));
  const emit = vi.fn();
  const host = {
    get: (name: string) => name === 'commands' ? { execute } : undefined,
    agents: { get: () => agent },
    sessions: { flush },
    sessionController: { list },
    sessionPersistence: { stat: async () => undefined },
    emit,
    logger: { warn: vi.fn() },
  } as unknown as typeof f.ctx;
  const owner = new ChannelTranscripts(host, f.registry, f.store);
  return { owner, main, shown, open, flush, isBoundLiveMain, activity, list, emit };
}

it('repairs a transient display failure without replaying work and only reuses a verified live main', () =>
  runFixture(async (f) => {
    await f.bind();
    await f.authorize();
    for (const [n, text] of ['first', 'second', 'third', 'fourth'].entries()) {
      await f.message(text);
      await f.wait(n + 1);
    }
    await vi.waitFor(async () =>
      expect((await f.view()).records.filter((row) => row.delivery === 'sent')).toHaveLength(4)
    );
    const rows = ['first', 'second', 'third', 'fourth'].map(text => record(f.store, text));
    const original = required(rows[0]);
    const { owner, main, shown, open, flush, isBoundLiveMain, activity, emit } = projection(f, original);
    open.mockRejectedValueOnce(new Error('main still restoring'));
    try {
      owner.schedule(original);
      owner.schedule(original);
      await vi.waitFor(() => expect(owner.sessionFor(original.key)).toBe(main));
      expect(open).toHaveBeenCalledTimes(2);
      const second = required(rows[1]);
      owner.schedule(second);
      await vi.waitFor(() => expect(owner.sessionFor(second.key)).toBe(main));
      expect(open).toHaveBeenCalledTimes(2);
      // The same session id must not hide an owner or preset change.
      isBoundLiveMain.mockReturnValue(false);
      open.mockRejectedValue(new Error('identity no longer current'));
      const third = required(rows[2]);
      owner.schedule(third);
      await vi.waitFor(() => expect(open).toHaveBeenCalledTimes(4));
      expect(owner.sessionFor(third.key)).toBeUndefined();
      expect(f.store.table('timeline').get(third.key)).toBeUndefined();
      // A failed flush is retryable. It must not duplicate the native marker.
      isBoundLiveMain.mockReturnValue(true);
      flush.mockResolvedValueOnce(false);
      const fourth = required(rows[3]);
      owner.schedule(fourth);
      await vi.waitFor(() => expect(owner.sessionFor(fourth.key)).toBe(main));
      expect(shown).toEqual([original.key, second.key, fourth.key]);
      expect(flush).toHaveBeenCalledTimes(4);
      expect(activity).toHaveBeenCalledTimes(3);
      expect(emit).toHaveBeenLastCalledWith('api-session/activity', main, fourth.at);
      expect(f.prompts).toHaveLength(4);
      expect(f.im.sent).toHaveLength(4);
      expect(open).toHaveBeenCalledTimes(4);
    } finally { await owner.close(); }
  }), 10000);

it.each(['flush', 'listing', 'activity'])(
  'announces the first Feishu turn exactly once after a transient %s failure',
  (failure) =>
    runFixture(async (f) => {
      await f.bind();
      await f.authorize();
      await f.message('one exchange');
      await f.wait(1);
      await vi.waitFor(async () => expect((await f.view()).records[0]?.delivery).toBe('sent'));
      const row = record(f.store, 'one exchange');
      const { owner, main, shown, flush, activity, list, emit } = projection(f, row);
      if (failure === 'flush') flush.mockResolvedValueOnce(false);
      if (failure === 'listing') list.mockRejectedValueOnce(new Error('session list busy'));
      if (failure === 'activity') activity.mockRejectedValueOnce(new Error('activity store busy'));
      try {
        owner.schedule(row);
        await vi.waitFor(() => expect(owner.sessionFor(row.key)).toBe(main));
        expect(flush).toHaveBeenCalledTimes(2);
        expect(activity).toHaveBeenCalledTimes(failure === 'activity' ? 2 : 1);
        expect(activity).toHaveBeenLastCalledWith(expect.objectContaining({
          sessionId: main, botId: row.bot.botId, expectedBotCreatedAt: row.bot.botCreatedAt, at: row.at,
        }));
        expect(emit.mock.calls).toEqual([
          ['api-session/added', { sessionId: main }],
          ['api-session/activity', main, row.at],
        ]);

        // A later scan of an already visible marker must not revive an old notification.
        owner.forget(row.key);
        expect(owner.sessionFor(row.key)).toBeUndefined();
        owner.schedule(row);
        await vi.waitFor(() => expect(owner.sessionFor(row.key)).toBe(main));
        expect(emit).toHaveBeenCalledTimes(2);
        expect(activity).toHaveBeenCalledTimes(failure === 'activity' ? 2 : 1);
        expect(shown).toEqual([row.key]);
        expect(f.im.sent).toHaveLength(1);
        expect(f.prompts).toHaveLength(1);
      } finally {
        await owner.close();
      }
    }),
  10000
);
