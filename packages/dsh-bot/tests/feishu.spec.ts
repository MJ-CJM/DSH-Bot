import { readFile, writeFile, symlink, rename, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deferred } from './fixtures/registry.js';
import { required } from './fixtures/required.js';
import { expect, it, vi } from 'vitest';
import { runFixture } from './fixtures/feishu.js';
import type { Computers } from '../lib/host/bot-computer/service.js';
import { defaultPolicy } from '../lib/shared/channels.js';
import { Config } from '../lib/host/registry-config.js';
import { explicitAction, previewAction } from '../lib/host/im/policy.js';

it('preserves explicitly configured legacy budgets and normalizes them to one channel configuration', () => {
  const limits = Config({ feishuChannel: { botDailyCalls: 17, retentionDays: 10 } });
  expect(limits.messageChannels).toMatchObject({ botDailyCalls: 17, retentionDays: 10, pairMs: 180000 });
  expect(limits).not.toHaveProperty('feishuChannel');
  expect(Config(limits).messageChannels).toEqual(limits.messageChannels);
  expect(
    Config({ messageChannels: { botDailyCalls: 9 }, feishuChannel: { botDailyCalls: 17 } }).messageChannels
      ?.botDailyCalls
  ).toBe(9);
  expect(Config({}).messageChannels?.botDailyCalls).toBe(500);
  expect(() => Config({ feishuChannel: { botDailyCalls: 0 } })).toThrow();
});

it('explains occupied apps without revealing another Bot or an alias of its app', () =>
  runFixture(async (f) => {
    const discover = () => f.act({ kind: 'discover', platform: 'feishu' }, 'beta');
    expect((await discover()).hasBoundAccounts).toBeUndefined();
    await f.bind();
    expect(await discover()).toMatchObject({ hasBoundAccounts: true, choices: [{ botId: 'second' }] });
    const fingerprint = required(f.im.apps.get('first'));
    f.im.apps.set('second', fingerprint);
    f.im.describeBot.mockClear();
    const result = await discover();
    expect(result).toMatchObject({ hasBoundAccounts: true, choices: [] });
    expect(f.im.describeBot).not.toHaveBeenCalledWith('first');
    expect(JSON.stringify(result)).not.toContain(fingerprint);
    expect(JSON.stringify(result)).not.toContain('App first');
    expect((await f.view('beta')).hasBoundAccounts).toBeUndefined();
    await expect(f.bind('beta', 'second')).rejects.toThrow();
  }));

it(
  'F1 uses a native Agent and single-use outbound grants for a conversation and a deliverable with no computer',
  () =>
    runFixture(
      async (f) => {
        expect((await f.view()).state).toBe('off');
        expect(f.im.listBots).not.toHaveBeenCalled();
        expect(f.im.describeBot).not.toHaveBeenCalled();
        expect((await f.act({ kind: 'discover' })).choices?.length).toBe(2);
        expect((await f.bind()).state).toBe('connected');
        await f.authorize();
        f.responses.push(
          '{"action":"chat","answer":"你好，小明。"}',
          '{"action":"task"}',
          '1. 运行登录测试\n2. 验证退出'
        );
        const one = await f.message('我是小明。');
        await f.wait(1);
        const two = await f.message('帮我整理一份回归清单');
        await f.wait(3);
        await f.im.emit({ ...two, eventId: 'retry' });
        await f.message('进度呢');
        await f.wait(4);
        expect(f.seen).toHaveLength(3);
        for (const input of f.seen) {
          expect(input.messages).toHaveLength(1);
          expect(input.tools).toEqual([]);
          expect(input.system).toBeUndefined();
          expect(input.model).toBe('alpha');
        }
        expect(JSON.stringify(f.seen[1]?.messages)).toContain('你好，小明。');
        expect(f.im.sent[0]).toMatchObject({ text: '你好，小明。', route: one.reply });
        expect(f.im.sent.slice(1, 3).map((s) => s.route)).toEqual([two.reply, two.reply]);
        expect(f.im.sent[1]?.text).toContain('已接下 T1');
        expect(f.im.sent[2]?.text).toContain('验证退出');
        expect(f.im.sent[3]?.text).toContain('验证退出');
        await vi.waitFor(async () =>
          expect((await f.view()).records.every((r) => r.delivery === 'sent')).toBe(true)
        );
        expect((await f.view()).records.filter((r) => r.ticket)).toHaveLength(1);
      },
      { native: true }
    ),
  15000
);

it('accepts an identity only after a fresh one-time pairing and an owner grant', () =>
  runFixture(async (f) => {
    await f.bind();
    const pair = await f.act({ kind: 'pair' });
    await f.message(required(pair.code), { actor: 'u1', group: 'room' });
    await f.message(required(pair.code), { actor: 'u2', group: 'room' });
    const pending = await f.view();
    expect(pending.candidate?.actor).toBe('u1');
    expect(pending.code).toBeUndefined();
    await f.message('没有同意前', { actor: 'u1', group: 'room' });
    expect(f.prompts).toHaveLength(0);
    const policy = defaultPolicy(false),
      subjectId = required(pending.candidate).id;
    expect((await f.act({ kind: 'preview', subjectId, policy, text: '帮我整理' })).preview?.mode).toBe(
      'deny'
    );
    expect(f.im.sent).toHaveLength(0);
    await f.act({ kind: 'save', subjectId, policy });
    await f.message('复制配对码者', { actor: 'u2', group: 'room' });
    await f.message('私聊不继承');
    await f.message('其他群', { group: 'another' });
    await f.message('群内点名', { group: 'room' });
    await f.wait(1);
    expect(f.prompts).toHaveLength(1);
    expect(f.prompts[0]?.record.text).toBe('群内点名');
  }));

it(
  'isolates two accounts, private messages, group members and threads across resets',
  () =>
    runFixture(async (f) => {
      await f.bind();
      await f.bind('beta', 'second');
      const g = { group: 'main', thread: 'topic' },
        other = { ...g, actor: 'u2' };
      await f.authorize();
      await f.authorize(g);
      await f.authorize(other);
      await f.authorize({ app: 'second' }, defaultPolicy(true), 'beta');
      const send = async (input: string, endpoint: Parameters<typeof f.message>[1], expected: string[]) => {
        const n = f.im.sent.length;
        const e = await f.message(input, endpoint);
        await f.wait(n + 1);
        expect(f.im.sent[n]).toMatchObject({ bot: e.botId, route: e.reply });
        const prompt = required(f.prompts.at(-1)).prompt;
        const packet = JSON.parse(required(prompt.split('\n').at(-1)));
        expect(packet.bot).toBe(endpoint?.app === 'second' ? 'Bot beta' : 'Bot alpha');
        expect(packet.history.map((r: { input: string }) => r.input)).toEqual(expected);
      };
      await send('私聊1', {}, []);
      await send('私聊2', {}, ['私聊1']);
      await send('私聊3', {}, ['私聊1', '私聊2']);
      await send('群1', g, []);
      await send('群2', other, []);
      await send('群3', { ...g, thread: 'other' }, []);
      await send('另一个 Bot', { app: 'second' }, []);
      await send('群4', g, ['群1']);
      await f.message('换个话题', g);
      await f.wait(9);
      await send('新话题内容', g, []);
      await send('群5', other, ['群2']);
      expect((await f.view('beta')).records).toHaveLength(1);
    }),
  12000
);

it('rejects a forged mention, stale message, bot sender, changed route and untrusted app', () =>
  runFixture(async (f) => {
    await f.bind();
    const g = { group: 'grp' };
    await f.authorize(g);
    const e = f.im.packet('帮我生成报告', g);
    for (const input of [
      { ...e, mentionedAccount: false },
      { ...e, mentions: [] },
      { ...e, mentions: [...e.mentions, ...e.mentions] },
      { ...e, text: '这只是一段转述' },
      { ...e, text: '@_all 你好', mentions: [{ id: 'all', key: '@_all' }] },
      { ...e, reply: { ...e.reply, actorId: 'u2' } },
      { ...e, actor: { ...e.actor, kind: 'bot' } },
      { ...e, fingerprint: 'b'.repeat(64) },
      { ...e, at: new Date(Date.now() - 350000).toISOString() },
      { ...e, at: new Date(Date.now() + 40000).toISOString() },
    ])
      await f.im.emit(input as typeof e);
    expect((await f.view()).records).toHaveLength(0);
    expect(f.prompts).toHaveLength(0);
    f.im.apps.set('second', required(f.im.apps.get('first')));
    await expect(f.bind('beta', 'second')).rejects.toThrow();
    expect(f.im.consumers.size).toBe(1);
    const old = required(f.im.consumers.get('first'));
    await f.act({ kind: 'unbind' });
    expect(f.im.consumers.size).toBe(0);
    await expect(old.onEvent(e, { signal: new AbortController().signal })).rejects.toThrow();
  }));

it('never tries to acquire a missing, incompatible or empty service', () =>
  runFixture(
    async (f) => {
      expect((await f.view()).state).toBe('missing');
      await expect(f.act({ kind: 'discover' })).rejects.toThrow();
      const off = f.ctx.provide('dshIm', { listBots: vi.fn(), inboundVersion: 0 });
      expect((await f.view()).state).toBe('incompatible');
      off();
      f.im.apps.clear();
      f.ctx.provide('dshIm', f.im);
      expect((await f.act({ kind: 'discover' })).choices).toEqual([]);
      expect(f.im.describeBot).not.toHaveBeenCalled();
    },
    { noService: true }
  ));

it(
  'uses explicit project permissions, a single approval, and rejects paths outside the pinned directory',
  () =>
    runFixture(async (f) => {
      const dir = join(f.workspace, 'out'),
        file = join(dir, 'review.md');
      await mkdir(dir);
      await f.bind();
      const p = defaultPolicy(true);
      p.project = { alias: '验收', directory: 'out' };
      p.modes.create = 'allow';
      p.modes.read = 'ask';
      p.modes.write = 'ask';
      p.reply = 'summary';
      await f.authorize({}, p);
      const plan = (action: string, filename = 'review.md') =>
        JSON.stringify({ action, alias: '验收', file: filename });
      f.responses.push(plan('create'), 'Checklist v1');
      await f.message('验收 新建 review.md');
      await f.wait(2);
      expect(await readFile(file, 'utf8')).toBe('Checklist v1');
      expect(f.im.sent[1]?.text).not.toContain('Checklist');
      f.responses.push(plan('write'), 'Checklist v2');
      await f.message('验收 修改 review.md');
      await f.wait(3);
      await vi.waitFor(async () => expect((await f.view()).records[0]?.state).toBe('waiting'));
      const row = required((await f.view()).records[0]);
      expect(row.pending?.sort()).toEqual(['read', 'write']);
      expect(f.prompts).toHaveLength(3);
      expect(await readFile(file, 'utf8')).toBe('Checklist v1');
      await f.act({ kind: 'review', key: row.key, allow: true });
      await f.wait(5);
      expect(await readFile(file, 'utf8')).toBe('Checklist v2');
      expect(f.prompts[3]?.prompt).toContain('Checklist v1');
      await expect(f.act({ kind: 'review', key: row.key, allow: true })).rejects.toThrow();
      f.responses.push(plan('write'));
      await f.message('验收 继续修改 review.md');
      await f.wait(6);
      await vi.waitFor(async () => expect((await f.view()).records[0]?.state).toBe('waiting'));
      const next = required((await f.view()).records[0]);
      await f.act({ kind: 'review', key: next.key, allow: false });
      expect(await readFile(file, 'utf8')).toBe('Checklist v2');
      expect((await f.view()).records[0]?.state).toBe('stopped');
      const prior = required((await f.view()).rules[0]);
      p.modes.read = 'allow';
      p.modes.write = 'allow';
      await f.act({ kind: 'save', subjectId: prior.person.id, policy: p });
      await symlink('../outside.txt', join(dir, 'unsafe.txt'));
      await writeFile(join(f.workspace, 'outside.txt'), 'Never read');
      f.responses.push(plan('read', 'unsafe.txt'));
      await f.message('验收 读取 unsafe.txt');
      await f.wait(8);
      expect(f.prompts.every((r) => !r.prompt.includes('Never read'))).toBe(true);
      await rename(dir, `${dir}-archived`);
      await mkdir(dir);
      const before = f.prompts.length;
      await f.message('验收 新建 review.md');
      await vi.waitFor(async () => expect((await f.view()).records[0]?.state).toBe('failed'));
      expect(f.prompts).toHaveLength(before);
      await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
    }),
  14000
);

it('cannot overwrite a file if it changed while the model prepared the edit', async () => {
  let file = '';
  await runFixture(
    async (f) => {
      await f.bind();
      const p = defaultPolicy(true);
      p.project = { alias: '订单', directory: '' };
      p.modes.read = 'allow';
      p.modes.write = 'allow';
      await f.authorize({}, p);
      file = join(f.workspace, 'notes.md');
      await writeFile(file, 'first');
      await f.message('在订单修改 notes.md');
      await f.wait(2);
      expect(await readFile(file, 'utf8')).toBe('newer version');
      expect((await f.view()).records[0]?.state).not.toBe('done');
    },
    {
      generate: async ({ record }) => {
        if (record.action === 'write') {
          await writeFile(file, 'newer version');
          return 'model result';
        }
        return JSON.stringify({ action: 'write', alias: '订单', file: 'notes.md' });
      },
    }
  );
});

it('keeps control available when a job is busy, denies a different author and cancels the correct task', async () => {
  const busy = deferred();
  let stopped = false;
  await runFixture(
    async (f) => {
      await f.bind();
      await f.authorize();
      await f.authorize({ actor: 'u2' });
      await f.message('准备清单');
      await busy.promise;
      await f.message('停止 T1', { actor: 'u2' });
      await f.wait(2);
      expect(f.im.sent[1]?.text).toContain('没有找到');
      expect(stopped).toBe(false);
      await f.message('T1 进度');
      await f.wait(3);
      expect(f.im.sent[2]?.text).toContain('进行中');
      await f.message('停止 T1');
      await f.wait(4);
      expect(f.im.sent[3]?.text).toContain('已停止');
      expect(stopped).toBe(true);
      expect(f.prompts).toHaveLength(2);
    },
    {
      generate: async ({ record, signal }) => {
        if (!record.action) return '{"action":"task"}';
        busy.resolve();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              stopped = true;
              reject(signal.reason);
            },
            { once: true }
          )
        );
      },
    }
  );
}, 10000);

it(
  'deduplicates a redelivery after a lost reply and a cold reopen without automatic resends',
  () =>
    runFixture(async (f) => {
      await f.bind();
      await f.authorize();
      const e = f.im.packet('整理清单');
      f.im.lost.add(e.messageId);
      f.responses.push('{"action":"task"}', 'Saved output');
      await f.im.emit(e);
      await f.wait(2);
      await vi.waitFor(async () =>
        expect((await f.view()).records[0]).toMatchObject({ state: 'done', delivery: 'unknown' })
      );
      await f.restart();
      await vi.waitFor(() => expect(f.im.consumers.size).toBe(1));
      await f.im.emit({ ...e, eventId: 'another' });
      expect(f.im.sent).toHaveLength(2);
      expect(f.prompts).toHaveLength(2);
      expect((await f.view()).records).toHaveLength(1);
      await f.message('查进度 T1');
      await f.wait(3);
      expect(f.im.sent.at(-1)?.text).toContain('Saved output');
      expect(f.prompts).toHaveLength(2);
    }),
  9000
);

it('revokes a rule during model execution and closes intake after a Bot is replaced', async () => {
  const busy = deferred();
  let aborted = false;
  await runFixture(
    async (f) => {
      await f.bind();
      const view = await f.authorize();
      const person = required(view.rules[0]).person;
      await f.message('处理第一项');
      await busy.promise;
      await f.message('处理排队项');
      await f.act({ kind: 'revoke', subjectId: person.id });
      expect((await f.view()).records.every((r) => r.state === 'stopped')).toBe(true);
      expect(aborted).toBe(true);
      expect(f.im.sent).toHaveLength(1);
      await f.message('新消息');
      expect(f.prompts).toHaveLength(2);
      const app = required(f.bots.find((b) => b.id === 'alpha'));
      const old = f.botKey();
      app.createdAt++;
      await f.channel.changed('alpha');
      expect(f.im.consumers.size).toBe(0);
      expect((await f.view()).rules).toHaveLength(0);
      await expect(
        f.channel.request({ bot: old, revision: 0, action: { kind: 'status' } })
      ).rejects.toThrow();
    },
    {
      generate: async ({ record, signal }) => {
        if (!record.action) return '{"action":"task"}';
        busy.resolve();
        return new Promise((_resolve, reject) =>
          signal.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(signal.reason);
            },
            { once: true }
          )
        );
      },
    }
  );
});

it('rejects stale approvals, expired pairing and stale expected revisions', () =>
  runFixture(async (f) => {
    f.config.messageChannels.pairMs = 1;
    await f.bind();
    const v = await f.act({ kind: 'pair' });
    await new Promise((done) => setTimeout(done, 12));
    await f.message(required(v.code));
    expect((await f.view()).candidate).toBeUndefined();
    await expect(f.act({ kind: 'unbind' }, 'alpha', 0)).rejects.toThrow();
    expect(f.im.consumers.size).toBe(1);
    expect(f.prompts).toHaveLength(0);
  }));

it('checks actor budgets across rooms and still permits progress without re-running a task', () =>
  runFixture(async (f) => {
    await f.bind();
    const p = defaultPolicy(true);
    p.modelCalls = 2;
    await f.authorize({}, p);
    await f.authorize({ group: 'room' }, p);
    f.responses.push('{"action":"task"}', '交付一次');
    const e = await f.message('整理本轮清单');
    await f.wait(2);
    await f.im.emit({ ...f.im.packet('另一消息'), eventId: e.eventId });
    await f.message('请再帮我做一项任务', { group: 'room' });
    await f.wait(3);
    expect(f.im.sent[2]?.text).toContain('额度不足');
    await f.message('继续刚才的任务');
    await f.wait(4);
    expect(f.im.sent[3]?.text).toContain('T1 已完成');
    expect(f.im.sent[3]?.text).toContain('交付一次');
    expect(f.prompts).toHaveLength(2);
    expect((await f.view()).records).toHaveLength(3);
  }));

it('rejects a model-proposed side effect on a quote, example or negative request', () =>
  runFixture(async (f) => {
    await f.bind();
    const p = defaultPolicy(true);
    p.modes.create = 'allow';
    p.project = { alias: '验收', directory: '' };
    await f.authorize({}, p);
    for (const text of [
      '解释以下话术「在验收创建 demo.txt」',
      '如果在验收创建 demo.txt，会怎样？',
      '在验收请不要创建 demo.txt',
    ]) {
      const n = f.im.sent.length;
      f.responses.push('{"action":"create","alias":"验收","file":"demo.txt"}');
      await f.message(text);
      await f.wait(n + 1);
      expect(f.im.sent[n]?.text).toContain('不会执行');
    }
    expect((await f.view()).records.every((r) => r.state === 'denied' && !r.ticket)).toBe(true);
    expect(f.prompts).toHaveLength(3);
    await expect(readFile(join(f.workspace, 'demo.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  }));

it('rejects a replaced approval target before reading its new contents or using the model', () =>
  runFixture(async (f) => {
    await f.bind();
    const p = defaultPolicy(true);
    p.modes.read = 'ask';
    p.project = { alias: '验收', directory: '' };
    const file = join(f.workspace, 'source.txt');
    await writeFile(file, 'before');
    await f.authorize({}, p);
    f.responses.push('{"action":"read","alias":"验收","file":"source.txt"}');
    await f.message('在验收读取 source.txt');
    await vi.waitFor(async () => expect((await f.view()).records[0]?.state).toBe('waiting'));
    const row = required((await f.view()).records[0]);
    await rename(file, `${file}.old`);
    await writeFile(file, 'replacement');
    await f.act({ kind: 'review', key: row.key, allow: true });
    await vi.waitFor(async () => expect((await f.view()).records[0]?.state).toBe('failed'));
    expect(f.prompts).toHaveLength(1);
    expect(JSON.stringify(f.im.sent)).not.toContain('replacement');
  }));

it('expires a waiting request and permanently rejects the original approval', () =>
  runFixture(async (f) => {
    await f.bind();
    const p = defaultPolicy(true);
    p.modes.task = 'ask';
    await f.authorize({}, p);
    f.responses.push('{"action":"task"}');
    await f.message('请创建这份清单');
    await vi.waitFor(async () => expect((await f.view()).records[0]?.state).toBe('waiting'));
    const messages = f.store.table('messages');
    const item = required(Array.from(messages.entries())[0])[1];
    await messages.put(item.key, { ...item, deadline: Date.now() - 1 });
    await vi.waitFor(async () => expect((await f.view()).records[0]?.issue).toBe('expired'));
    await expect(f.act({ kind: 'review', key: item.key, allow: true })).rejects.toThrow();
    expect(f.prompts).toHaveLength(1);
    expect(f.im.sent).toHaveLength(1);
  }));

it('closes a stale consumer on a hot swap and blocks dispatch when the app fingerprint changes', () =>
  runFixture(async (f) => {
    await f.bind();
    await f.authorize();
    const before = required(f.im.consumers.get('first'));
    f.remove?.();
    await vi.waitFor(() => expect(f.im.consumers.size).toBe(0));
    await expect(
      before.onEvent(f.im.packet('late'), { signal: new AbortController().signal })
    ).rejects.toThrow();
    f.im.apps.set('first', 'b'.repeat(64));
    f.ctx.provide('dshIm', f.im);
    await vi.waitFor(async () => expect((await f.view()).state).toBe('changed'));
    expect(f.im.consumers.size).toBe(0);
    expect(f.prompts).toHaveLength(0);
  }));

it.each([
  '请用你自己的电脑计算 12 × 13',
  '在 Bot 的电脑上跑一下测试',
  '请在你的电脑上编译 C++',
  '用你的电脑做停止演练',
  'Use your own computer to add 2 and 3.',
  'Run a test on your computer',
])('recognizes a direct owner or channel assignment %s', (text) => {
  expect(explicitAction(text, { action: 'computer' })).toBe(true);
  expect(explicitAction(text, { action: 'task' })).toBe(false);
  expect(previewAction(text)).toBe('computer');
});

it.each([
  '你的电脑能做什么？',
  '你的电脑可以运行 Python 吗？',
  '怎么用你的电脑验证 CSV？',
  '请不要在你的电脑上运行',
  '举例：用自己的电脑验证',
  '“用你的电脑写文件”是什么意思？',
  '请解释 `用你的电脑创建文件`',
  '示范一下\n```\n用你的电脑跑测试\n```',
  '前面这段代码呢\n```\n用你的电脑跑测试',
  '需要解释这句话\n  > 用你的电脑跑测试',
  '在我的电脑上运行',
  'Can your computer run Python?',
  '你的电脑安装了哪些软件？',
  '你自己的电脑可以跑程序吗？',
  'Do not run tests on your computer',
  'Example: run the tests on your computer.',
])('never converts a capability question, quote or other target to execution %s', (text) => {
  expect(explicitAction(text, { action: 'computer' })).toBe(false);
});

function computerFixture() {
  // Signal the actual call after the channel has persisted acceptance and its reply.
  const firstCall = deferred();
  const calls: { kind: string; id: string; install?: boolean }[] = [];
  const binding = async () => ({ id: 'a'.repeat(32), revision: 1, settings: { model: 'fixture', steps: 6 } });
  const external = async (...args: Parameters<Computers['external']>) => {
    const action = args[4];
    const id = action.kind === 'submit' ? action.job.id : action.id;
    calls.push({ kind: action.kind, id, ...(action.kind === 'submit' ? { install: action.install } : {}) });
    firstCall.resolve();
    if (action.kind === 'status')
      return { id, state: 'completed', result: '42', calls: 2, attempts: [{ passed: true }] };
    return { id, state: action.kind === 'stop' ? 'stopped' : 'installing', calls: 1 };
  };
  return {
    pc: { binding, external, observe: async () => undefined } as unknown as Computers,
    calls,
    firstCall: firstCall.promise,
  };
}

it.each(['你的电脑有吗？', '你有自己的电脑么？', '你的电脑在线吗', 'Do you have your own computer?'])(
  'treats %s as a question even when an action classifier suggests a job',
  (question) => {
    expect(previewAction(question)).toBe('chat');
    expect(explicitAction(question, { action: 'computer' })).toBe(false);
    expect(explicitAction(question, { action: 'task' })).toBe(false);
    expect(explicitAction(question, { action: 'chat', answer: 'ok' })).toBe(true);
    expect(explicitAction('请用你的电脑验证样本', { action: 'computer' })).toBe(true);
  }
);

it('only shares current, permitted computer facts with a channel, without creating jobs', async () => {
  const { pc, calls } = computerFixture();
  let valid = true;
  const observe = vi.fn(async () => ({
    state: 'online' as const,
    install: true,
    current: () => valid,
    detail: 'private path',
  }));
  pc.observe = observe;
  await runFixture(
    async (f) => {
      await f.bind();
      const current = await f.authorize({}, defaultPolicy(false));
      const subjectId = required(current.rules[0]).person.id;
      const ask = async (n: number) => {
        f.responses.push('{"action":"chat","answer":"ok"}');
        await f.message('你的电脑有吗？');
        await f.wait(n);
        const prompt = required(f.prompts.at(-1)).prompt;
        expect(prompt).not.toContain('private path');
        expect(prompt).not.toContain('a'.repeat(32));
        expect(calls).toEqual([]);
        return prompt;
      };
      expect(await ask(1)).toContain('no permission');
      const policy = defaultPolicy(true);
      policy.modes.computer = 'ask';
      await f.act({ kind: 'save', subjectId, policy });
      expect(await ask(2)).toContain('needs approval');
      expect(observe).not.toHaveBeenCalled();
      policy.modes.computer = 'allow';
      policy.install = false;
      await f.act({ kind: 'save', subjectId, policy });
      const granted = await ask(3);
      expect(granted).toContain('It is online');
      expect(granted).toContain('is disabled');
      expect(observe).toHaveBeenCalledWith(
        expect.objectContaining({ botId: 'alpha' }),
        expect.objectContaining({ id: 'a'.repeat(32), revision: 1 })
      );
      valid = false;
      const stale = await ask(4);
      expect(stale).toContain('could not be verified');
      expect(stale).not.toContain('It is online');
      expect((await f.view()).records.every((r) => !r.ticket)).toBe(true);
    },
    { pc }
  );
});

it('a denied rule never reaches the computer, a revoked rule stops installation and releases unused calls', async () => {
  const { pc, calls, firstCall } = computerFixture();
  await runFixture(
    async (f) => {
      await f.bind();
      const view = await f.authorize({}, defaultPolicy(false));
      const subjectId = required(view.rules[0]).person.id;
      f.responses.push('{"action":"computer"}', '{"action":"computer"}');
      await f.message('用你的电脑安装工具并验证');
      await f.wait(1);
      expect(calls).toEqual([]);
      const p = defaultPolicy(true);
      p.modes.computer = 'allow';
      p.install = false;
      await f.act({ kind: 'save', subjectId, policy: p });
      const e = await f.message('用你的电脑验证');
      await firstCall;
      expect(calls[0]).toMatchObject({ kind: 'submit', install: false });
      expect(f.im.sent).toHaveLength(2);
      expect((await f.view()).records.find((r) => r.ticket === 'T1')).toMatchObject({
        calls: 7,
        reserved: 6,
      });
      await f.im.emit({ ...e, eventId: 'redelivery' });
      await f.act({ kind: 'revoke', subjectId });
      expect(calls.map((c) => c.kind)).toEqual(['submit', 'stop']);
      expect(calls[1]?.id).toBe(calls[0]?.id);
      const stopped = (await f.view()).records.find((r) => r.ticket === 'T1');
      expect(stopped).toMatchObject({ state: 'stopped', calls: 2 });
      expect(stopped?.reserved).toBeUndefined();
      expect(f.im.sent).toHaveLength(2);
    },
    { pc }
  );
}, 10000);

it('recovers an accepted computer job by lookup and never resubmits it or repeats an acknowledgment', async () => {
  const { pc, calls, firstCall } = computerFixture();
  await runFixture(
    async (f) => {
      await f.bind();
      const p = defaultPolicy(true);
      p.modes.computer = 'allow';
      await f.authorize({}, p);
      f.responses.push('{"action":"computer"}');
      const e = await f.message('用你的电脑验证 17 加 25');
      await firstCall;
      expect(calls[0]?.kind).toBe('submit');
      await f.restart();
      await f.wait(2);
      await f.im.emit({ ...e, eventId: 'redelivery' });
      expect(calls.map((c) => c.kind)).toEqual(['submit', 'status']);
      expect(calls[1]?.id).toBe(calls[0]?.id);
      expect(f.im.sent[1]?.text).toContain('T1 已完成\n42');
      expect(f.prompts).toHaveLength(1);
      expect((await f.view()).records[0]).toMatchObject({ calls: 3, state: 'done' });
    },
    { pc }
  );
}, 10000);

it('observing an edited original retires its in-flight request and never runs the replacement', async () => {
  const { pc, calls, firstCall } = computerFixture();
  await runFixture(
    async (f) => {
      await f.bind();
      const p = defaultPolicy(true);
      p.modes.computer = 'allow';
      await f.authorize({}, p);
      f.responses.push('{"action":"computer"}');
      const e = await f.message('用你的电脑验证 1 加 2');
      await firstCall;
      expect(calls[0]?.kind).toBe('submit');
      await f.im.emit({ ...e, eventId: 'changed-text', text: '用你的电脑做另一件事' });
      await vi.waitFor(async () => expect((await f.view()).records[0]?.state).toBe('stopped'));
      expect(calls.map((c) => c.kind)).toEqual(['submit', 'stop']);
      expect(f.im.sent).toHaveLength(1);
    },
    { pc }
  );
}, 10000);
