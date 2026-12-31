import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { feishuAdapter } from '../lib/host/im/feishu.js';
import { ChannelPlatforms, type MessageAdapter } from '../lib/host/im/platforms.js';
import { runFixture, fingerprint, Channel } from './fixtures/feishu.js';
import { required } from './fixtures/required.js';
import { ChannelTranscripts } from '../lib/host/im/transcript.js';
import { desktopReceipt } from '../lib/host/im/replies.js';
import { syncView, desktopPrefix, maxDesktopText } from '../lib/shared/channel-chat.js';
import { channelRoster } from '../lib/shared/channels.js';
import { defaultPolicy } from '../lib/shared/channels.js';

type Fixture = Parameters<Parameters<typeof runFixture>[0]>[0];
const nonce = () => randomUUID().replaceAll('-', '');
function mainFor(f: Fixture) {
  let current = `session-${randomUUID()}`;
  const routes = { kind: 'routes' as const, sessionId: current };
  Object.assign(f.registry, {
    mainSessions: {
      boundSessionId: (id: string, created: number) =>
        id === 'alpha' && created === f.botKey().botCreatedAt ? current : undefined,
    },
  });
  const transcript = new ChannelTranscripts(f.ctx, f.registry, f.store, f.platforms);
  return {
    routes: () => f.channel.sync(routes).then((result) => syncView.parse(result)),
    read: (...keys: string[]) => transcript.read({ sessionId: current, keys }),
    replace: () => {
      current = randomUUID();
    },
    send: (id: string, text: string) => ({
      kind: 'send' as const,
      sessionId: current,
      route: id,
      nonce: nonce(),
      text,
    }),
    async link() {
      for (const [, row] of f.store.table('messages').entries()) {
        await f.store.table('timeline').put(row.key, { main: current, bot: row.bot, generation: row.generation });
      }
    },
  };
}

it('shares DM context across both directions once and resumes the same main after restart', () =>
  runFixture(async (f) => {
    const main = mainFor(f);
    expect(await main.routes()).toEqual({ available: false, routes: [] });
    await f.bind();
    const subjectId = required((await f.authorize()).rules[0]).person.id;
    expect((await f.act({ kind: 'sync', subjectId })).syncSubject).toBe(subjectId);
    expect((await main.routes()).routes).toEqual([]);
    f.responses.push('{"action":"chat","answer":"小桔子"}', '{"action":"chat","answer":"十五个"}');
    const original = await f.message('有十个桔子。');
    await f.wait(1);
    expect((await main.routes()).routes).toEqual([]);
    await main.link();
    const route = required((await main.routes()).routes[0]);
    expect(route).toMatchObject({ kind: 'dm', primary: true });
    const send = main.send(route.id, '再来五个。');
    const both = await Promise.all([f.channel.sync(send), f.channel.sync(send)]);
    expect(both[0]?.accepted).toEqual(both[1]?.accepted);
    const accepted = required(both[0]?.accepted);
    await f.wait(3);
    await main.link();
    expect(f.im.sent.slice(1).map((s) => s.text)).toEqual([desktopPrefix + send.text, '十五个']);
    expect(f.im.sent.slice(1).every((s) => s.route.messageId === original.messageId)).toBe(true);
    expect(f.prompts[1]?.prompt).toContain('有十个桔子');
    expect(f.prompts[1]?.prompt).toContain('小桔子');
    await vi.waitFor(() =>
      expect(main.read(accepted)[0]).toMatchObject({
        desktop: 'sent',
        delivery: 'sent',
        text: send.text,
        route: route.id,
        replies: [{ text: '十五个' }],
      })
    );
    expect(required(f.store.table('messages').get(accepted)).event.text).not.toContain('十个桔子');
    await expect(f.channel.sync({ ...send, text: '误改指令' })).rejects.toThrow();
    await f.message('再加一呢？');
    await f.wait(4);
    expect(f.prompts[2]?.prompt).toContain('再来五个');
    expect(f.prompts[2]?.prompt).toContain('十五个');
    await f.restart();
    expect((await main.routes()).routes[0]).toEqual(route);
    expect((await f.channel.sync(send)).accepted).toBe(accepted);
    expect(f.im.sent).toHaveLength(4);
    expect(f.prompts).toHaveLength(3);
    expect((await f.act({ kind: 'sync', subjectId: null })).syncSubject).toBeUndefined();
    expect((await main.routes()).routes[0]?.primary).toBe(false);
  }));

it('keeps topic context separate in one timeline, checks identity and never defaults to a group', () =>
  runFixture(async (f) => {
    const main = mainFor(f);
    await f.bind();
    const dm = required((await f.authorize()).rules[0]);
    const endpoint = { group: 'room', thread: 'tea' };
    const p = defaultPolicy(true);
    p.reply = 'summary';
    const group = required((await f.authorize(endpoint, p)).rules.find((r) => r.person.kind === 'group'));
    await expect(f.act({ kind: 'sync', subjectId: group.person.id })).rejects.toThrow();
    await f.act({ kind: 'sync', subjectId: dm.person.id });
    await f.message('仅限私聊');
    await f.wait(1);
    const tea = await f.message('仅限茶话题', endpoint);
    await f.wait(2);
    await f.message('另外的话题', { ...endpoint, thread: 'coffee' });
    await f.wait(3);
    await main.link();
    const records = (await f.view()).records;
    const turns = main.read(...records.map((r) => r.key));
    expect(turns).toHaveLength(3);
    const route = required(turns.find((row) => row.text === '仅限茶话题')?.route);
    const view = await main.routes();
    expect(view.routes).toHaveLength(3);
    expect(view.routes.filter((r) => r.primary)).toMatchObject([{ kind: 'dm' }]);
    const task = main.send(route, '请整理事项');
    await expect(f.channel.sync({ ...task, route: fingerprint('forged') })).rejects.toThrow();
    await expect(f.channel.sync({ ...task, sessionId: randomUUID() })).rejects.toThrow();
    await expect(f.channel.sync({ ...task, actor: 'u2' } as typeof task)).rejects.toThrow();
    expect(f.im.sent).toHaveLength(3);
    f.responses.push('{"action":"task"}', '工作结果只留本地');
    await f.channel.sync(task);
    await f.wait(6);
    expect(f.im.sent.slice(3).every((r) => r.route.messageId === tea.messageId && r.route.threadId === 'tea')).toBe(
      true
    );
    expect(f.prompts[3]?.prompt).toContain('仅限茶话题');
    expect(f.prompts[3]?.prompt).not.toMatch(/仅限私聊|另外的话题/);
    expect(f.im.sent[5]?.text).toMatch(/已生成/);
    expect(f.im.sent[5]?.text).not.toContain('工作结果只留本地');
    await f.channel.sync(main.send(route, '进度呢'));
    await f.wait(8);
    expect(f.im.sent[7]?.text).toMatch(/T1 已完成/);
    expect(f.prompts).toHaveLength(5);
    await f.act({ kind: 'revoke', subjectId: group.person.id });
    expect((await main.routes()).routes).toHaveLength(1);
    await expect(f.channel.sync(main.send(route, '继续'))).rejects.toThrow();
    main.replace();
    expect(main.read(...records.map((r) => r.key))).toEqual([]);
    expect((await main.routes()).routes).toHaveLength(0);
    await expect(f.channel.sync({ ...task, nonce: nonce() })).rejects.toThrow();
  }));

it('blocks unsafe input and never executes or repeats a POST after an ambiguous desktop echo', () =>
  runFixture(async (f) => {
    const main = mainFor(f);
    await f.bind();
    await f.authorize();
    const original = await f.message('可接话');
    await f.wait(1);
    await main.link();
    const route = required((await main.routes()).routes[0]).id;
    for (const text of [
      '  ',
      'x'.repeat(maxDesktopText + 1),
      '@all hi',
      '<at user_id="all">',
      'DSH-ABCDEF123456',
      '@_user_1',
      'bad\u0000value',
    ]) {
      await expect(f.channel.sync(main.send(route, text))).rejects.toThrow();
    }
    expect(f.im.sent).toHaveLength(1);
    f.im.lost.add(original.messageId);
    const send = main.send(route, '不要自动重发');
    const receipt = required((await f.channel.sync(send)).accepted);
    await f.wait(2);
    await vi.waitFor(() => expect(f.store.table('messages').get(receipt)?.state).toBe('uncertain'));
    expect(desktopReceipt(f.store, required(f.store.table('messages').get(receipt)))).toBe('unknown');
    await f.restart();
    await f.channel.sync(send);
    expect(f.prompts).toHaveLength(1);
    expect(f.im.sent).toHaveLength(2);
  }));

it('requires a genuine retained inbound anchor and revalidates edits, revocations and account changes', () =>
  runFixture(async (f) => {
    const main = mainFor(f);
    await f.bind();
    const subjectId = required((await f.authorize()).rules[0]).person.id;
    await f.act({ kind: 'sync', subjectId });
    await f.message('授权来源');
    await f.wait(1);
    await main.link();
    const first = required((await main.routes()).routes[0]);
    await f.act({ kind: 'save', subjectId, policy: defaultPolicy(false) });
    const second = required((await main.routes()).routes[0]);
    expect(second.id).not.toEqual(first.id);
    await expect(f.channel.sync(main.send(first.id, '旧授权'))).rejects.toThrow();
    const original = required(Array.from(f.store.table('messages').entries())[0]?.[1]);
    const store = f.store.table('messages');
    await store.put(original.key, { ...original, at: 1 });
    expect((await main.routes()).routes).toEqual([]);
    await store.put(original.key, {
      ...original,
      event: { ...original.event, reply: { ...original.event.reply, actorId: 'u9' } },
    });
    expect((await main.routes()).routes).toEqual([]);
    await store.put(original.key, original);
    await f.act({ kind: 'revoke', subjectId });
    expect((await f.view()).syncSubject).toBeUndefined();
    await f.authorize();
    expect((await main.routes()).routes).toEqual([]);
    await f.act({ kind: 'unbind' });
    await expect(f.channel.sync(main.send(second.id, '不再投递'))).rejects.toThrow();
    expect(f.im.sent).toHaveLength(1);
  }));

it(
  'binds two apps to a single Bot, persists one default and never fans out, guesses or borrows an actor',
  () =>
    runFixture(async (f) => {
      const main = mainFor(f);
      const left = required((await f.bind()).channelId);
      const right = required((await f.bind('alpha', 'second')).channelId);
      expect(left).not.toBe(right);
      expect(f.im.consumers.size).toBe(2);
      const one = await f.authorize();
      const two = await f.authorize({ app: 'second' });
      const subject1 = required(one.rules[0]).person;
      const subject2 = required(two.rules[0]).person;
      expect(subject1.name).toEqual(subject2.name);
      expect(subject1.id).not.toEqual(subject2.id);
      expect((await f.view()).channels).toHaveLength(2);
      expect((await f.act({ kind: 'discover', platform: 'feishu' })).choices).toHaveLength(0);
      await expect(
        f.channel.request({ bot: f.botKey(), revision: one.revision, action: { kind: 'unbind' } })
      ).rejects.toThrow();
      await expect(f.act({ kind: 'sync', subjectId: subject2.id }, 'alpha', undefined, left)).rejects.toThrow();
      await expect(f.act({ kind: 'pair' }, 'beta', undefined, right)).rejects.toThrow();
      await f.message('A 的档案', { message: 'identical' });
      await f.wait(1);
      await f.message('B 的档案', { message: 'identical', app: 'second' });
      await f.wait(2);
      await main.link();
      const routesBefore = (await main.routes()).routes;
      expect(routesBefore).toHaveLength(2);
      expect(routesBefore.some((r) => r.primary)).toBe(false);
      await f.act({ kind: 'sync', subjectId: subject1.id }, 'alpha', undefined, left);
      const a = required((await main.routes()).routes.find((r) => r.primary));
      expect(a.channel?.id).toBe(left);
      await expect(
        f.channel.request({
          bot: f.botKey(),
          channelId: right,
          defaultVersion: 0,
          revision: two.revision,
          action: { kind: 'sync', subjectId: subject2.id },
        })
      ).rejects.toThrow();
      await f.act({ kind: 'sync', subjectId: subject2.id }, 'alpha', undefined, right);
      const changed = await main.routes();
      expect(changed.routes.filter((r) => r.primary)).toHaveLength(1);
      const b = required(changed.routes.find((r) => r.primary));
      expect(b.channel?.id).toBe(right);
      expect(b.channel?.account).toBe('App second');
      expect(b.channel?.shortId).toBe(right.slice(-6));
      const originalVersion = (await f.view('alpha', right)).rules[0]?.version;
      await expect(f.act({ kind: 'rename', alias: 'text\ninjected' }, 'alpha', undefined, right)).rejects.toThrow();
      await expect(
        f.act({ kind: 'rename', alias: `sk-${'r'.repeat(35)}` }, 'alpha', undefined, right)
      ).rejects.toThrow();
      const renamed = await f.act({ kind: 'rename', alias: ' Account B ' }, 'alpha', undefined, right);
      expect(renamed.rules[0]?.version).toEqual(originalVersion);
      expect(renamed.channels?.find((c) => c.id === left)?.alias).toBeUndefined();
      expect(renamed.channels?.find((c) => c.id === right)?.alias).toBe('Account B');
      expect((await main.routes()).routes.find((r) => r.primary)).toMatchObject({
        id: b.id,
        channel: { id: right, alias: 'Account B' },
      });
      const restored = await f.act({ kind: 'rename', alias: null }, 'alpha', undefined, right);
      expect(restored.channels?.find((c) => c.id === right)?.alias).toBeUndefined();
      expect(a.id).not.toEqual(b.id);
      await f.channel.sync(main.send(b.id, '仅发到 B'));
      await f.wait(4);
      expect(f.im.sent.slice(2).every((s) => s.bot === 'second')).toBe(true);
      expect(f.prompts.at(-1)?.prompt).toContain('B 的档案');
      expect(f.prompts.at(-1)?.prompt).not.toContain('A 的档案');
      await main.link();
      expect(
        main
          .read(...Array.from(f.store.table('messages').entries(), ([key]) => key))
          .map((r) => r.channel?.id)
          .sort()
      ).toEqual([left, right, right].sort());
      await f.restart();
      expect((await main.routes()).routes.filter((r) => r.primary).map((r) => r.id)).toEqual([b.id]);
      f.im.offline.add('second');
      await vi.waitFor(async () => expect((await main.routes()).routes.find((r) => r.id === b.id)?.online).toBe(false));
      await expect(f.channel.sync(main.send(b.id, '不能切换到 A'))).rejects.toThrow();
      expect(f.im.sent).toHaveLength(4);
      await f.act({ kind: 'unbind' }, 'alpha', undefined, right);
      expect((await f.view()).primary).toBeUndefined();
      expect((await main.routes()).routes).toMatchObject([{ id: a.id, primary: false }]);
      expect(f.im.consumers.has('first')).toBe(true);
      await f.channel.sync(main.send(a.id, 'A 仍可接话'));
      await f.wait(6);
      expect(f.im.sent.slice(4).every((s) => s.bot === 'first')).toBe(true);
      expect(f.prompts.at(-1)?.prompt).not.toContain('仅发到 B');
      f.im.offline.clear();
      const replacement = await f.bind('alpha', 'second');
      expect(replacement.channelId).not.toBe(right);
      expect(replacement.rules).toHaveLength(0);
      await expect(f.act({ kind: 'unbind' }, 'alpha', undefined, right)).rejects.toThrow();
      await expect(f.channel.sync(main.send(b.id, '旧通道'))).rejects.toThrow();
    }),
  10000
);

it('shows only binding counts per Bot generation without consulting IM or granting delivery', () =>
  runFixture(async (f) => {
    expect(f.channel.roster()).toEqual([]);
    const first = required((await f.bind()).channelId);
    const second = required((await f.bind('alpha', 'second')).channelId);
    const summary = { bot: f.botKey(), platform: 'feishu', name: feishuAdapter.info.name };
    const reads = f.im.describeBot.mock.calls.length;
    const rows = channelRoster.parse(f.channel.roster());
    expect(rows).toStrictEqual([{ ...summary, count: 2 }]);
    expect(f.im.describeBot).toHaveBeenCalledTimes(reads);
    expect(channelRoster.safeParse([{ ...rows[0], account: 'private app' }]).success).toBe(false);
    await f.restart();
    expect(f.channel.roster()).toEqual(rows);
    await f.act({ kind: 'unbind' }, 'alpha', undefined, second);
    expect(f.channel.roster()).toEqual([{ ...summary, count: 1 }]);
    await f.bind('beta', 'second');
    expect(f.channel.roster()).toContainEqual({ ...summary, bot: f.botKey('beta'), count: 1 });
    await f.act({ kind: 'unbind' }, 'alpha', undefined, first);
    const beta = required(f.bots.find(row => row.id === 'beta'));
    beta.createdAt++;
    expect(f.channel.roster()).toEqual([]);
    expect(f.im.sent).toEqual([]);
    expect(f.prompts).toHaveLength(0);
  }));

it('a registered second platform can reuse account, fingerprint and message ids without crossing services', async () => {
  const demo = new Channel('loopback');
  const adapter: MessageAdapter = {
    info: {
      ...feishuAdapter.info,
      id: 'loopback',
      name: { zh: '测试平台', en: 'Test provider' },
      scopes: ['dm'],
      maxText: 80,
    },
    transport: () => demo,
    installed: () => true,
  };
  expect(() => new ChannelPlatforms([adapter, adapter])).toThrow();
  await runFixture(
    async (f) => {
      const main = mainFor(f);
      const first = await f.bind();
      expect(first.platforms?.map((p) => p.id)).toEqual(['feishu', 'loopback']);
      await expect(f.act({ kind: 'discover' })).rejects.toThrow();
      await expect(f.act({ kind: 'discover', platform: 'not-registered' })).rejects.toThrow();
      const options = await f.act({ kind: 'discover', platform: 'loopback' });
      expect(options.choices).toHaveLength(2);
      const second = await f.act({
        kind: 'bind',
        platform: 'loopback',
        account: 'first',
        fingerprint: required(demo.apps.get('first')),
        internalOnly: true,
      });
      expect(f.channel.roster()).toEqual([
        { bot: f.botKey(), platform: 'feishu', name: feishuAdapter.info.name, count: 1 },
        { bot: f.botKey(), platform: 'loopback', name: adapter.info.name, count: 1 },
      ]);
      const id = required(second.channelId);
      const pair = await f.act({ kind: 'pair' }, 'alpha', undefined, id);
      await demo.emit(demo.packet(required(pair.code), { group: 'not-supported' }));
      expect((await f.view('alpha', id)).candidate).toBeUndefined();
      await demo.emit(demo.packet(required(pair.code)));
      const person = required((await f.view('alpha', id)).candidate);
      await f.act({ kind: 'save', subjectId: person.id, policy: defaultPolicy(true) }, 'alpha', undefined, id);
      const left = required(first.channelId);
      const prior = await f.act({ kind: 'pair' }, 'alpha', undefined, left);
      await f.message(required(prior.code));
      const target = required((await f.view('alpha', left)).candidate);
      await f.act({ kind: 'save', subjectId: target.id, policy: defaultPolicy(true) }, 'alpha', undefined, left);
      await f.message('真实协议的样本', { message: 'same' });
      await f.wait(1);
      await demo.emit(demo.packet('另一种协议的样本', { message: 'same' }));
      await vi.waitFor(() => expect(demo.sent).toHaveLength(1));
      await main.link();
      const routes = await main.routes();
      expect(routes.routes).toHaveLength(2);
      const route = required(routes.routes.find((r) => r.channel?.platform === 'loopback'));
      expect(route.channel?.name.en).toBe('Test provider');
      expect(route.maxText).toBe(80 - desktopPrefix.length);
      await expect(f.channel.sync(main.send(route.id, 'x'.repeat(80)))).rejects.toThrow();
      await f.channel.sync(main.send(route.id, '只发送给测试适配器'));
      await vi.waitFor(() => expect(demo.sent).toHaveLength(3));
      expect(f.im.sent).toHaveLength(1);
      expect(f.prompts.at(-1)?.prompt).not.toContain('真实协议的样本');
      await demo.emit(f.im.packet('冒用第一平台的事件'));
      expect((await f.view('alpha', id)).records).toHaveLength(2);
    },
    { adapters: [feishuAdapter, adapter] }
  );
}, 10000);
