// Only loaded in the disposable, loopback-only DSH web profile.
import net from 'node:net';
import { resolve } from 'node:path';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';

export const name = 'bot-feishu-local';
export const inject = ['loader', 'llm', 'agents', 'dshBots', 'typertGateway'];
const port = Number(process.env.DP_MOCK_PORT);
assert.ok(port > 0 && port < 65536 && process.env.DSH_IM_FAKE_ONLY === '1');
const original = https.request;
const connect = net.Socket.prototype.connect;
const fetch0 = globalThis.fetch;
const recordRoot = `${resolve(process.env.FS_DATA, 'computers')}/`;
net.Socket.prototype.connect = function (...args) {
  const raw = Array.isArray(args[0]) ? args[0] : args;
  const first = raw[0];
  const opt =
    typeof first === 'object'
      ? first
      : typeof first === 'number'
        ? { port: first, host: raw[1] }
        : { path: first };
  if (opt.path) {
    const p = resolve(opt.path);
    if (!p.startsWith(recordRoot) || !/^[a-f0-9]{32}\/manager\.sock$/.test(p.slice(recordRoot.length)))
      throw Error('non-fixture socket');
  } else if (opt.host !== '127.0.0.1' || Number(opt.port) !== port) throw Error('non-fixture endpoint');
  return connect.apply(this, args);
};
globalThis.fetch = (input, opts) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.origin !== `http://127.0.0.1:${port}`) return Promise.reject(Error('non-fixture origin'));
  return fetch0(input, { ...opts, redirect: 'error' });
};
// Only the transport changes. Leave the installed SDK, plugin and their
// fingerprint, consumer, route validation and reply code intact.
https.request = (options, ...args) => {
  const hostname = options.hostname ?? options.host;
  if (hostname !== 'open.feishu.cn') throw Error('unexpected outbound request');
  return http.request(
    {
      ...options,
      host: '127.0.0.1',
      hostname: '127.0.0.1',
      port,
      protocol: 'http:',
      agent: false,
      createConnection: undefined,
      lookup: undefined,
    },
    ...args
  );
};
syncBuiltinESMExports();

export function apply(ctx, { outputDir }) {
  ctx.effect(() => {
    const events = async (row) => appendFile(join(outputDir, 'local.jsonl'), `${JSON.stringify(row)}\n`);
    const signal = AbortSignal.timeout(150000);
    let journey;
    let release,
      truncated = false;
    class Adapter extends LlmAdapter {
      async listModels(provider) {
        return [{ provider, id: 'fixture', name: 'Offline Feishu fixture' }];
      }
      async resolveModel(provider, model) {
        return { provider, id: model, name: 'Offline Feishu fixture' };
      }
      async *stream(opts) {
        if (journey && !/^(feishu|msg)-/.test(opts.sessionId)) {
          yield* journey.stream(opts);
          return;
        }
        if (
          process.env.FS_LOCAL_TURN &&
          /^(?:session-)?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(opts.sessionId)
        ) {
          const native = JSON.stringify(opts.messages);
          const context = native.slice(native.lastIndexOf('Current Bot Computer status'));
          const state =
            process.env.FS_LOCAL_TURN !== 'computer'
              ? 'absent'
              : native.includes('我关机以后呢？')
                ? 'offline'
                : native.includes('现在还能接单吗？')
                  ? 'paused'
                  : 'online';
          if (state === 'absent') assert.match(context, /No dedicated Bot Computer has been created for you/);
          else {
            assert.match(context, /You have your own dedicated computer/);
            assert.ok(context.includes(`It is ${state}`), `Expected dedicated computer state ${state}`);
            assert.match(context, /independent of the DSH host/);
            if (state !== 'offline') assert.match(context, /Built-in commands: .*git.*sqlite3.*g\+\+.*cmake/);
          }
          assert.match(native, /DSH 内部备忘 482/);
          const canRun = opts.tools?.some((tool) => tool.name === 'bot_computer') ?? false;
          assert.equal(canRun, state === 'online', 'Only an available owner computer should be offered');
          if (canRun) assert.match(context, /call bot_computer/);
          assert.doesNotMatch(
            native,
            /来自客户端的接话|来自飞书的接话|私聊专属草稿|群话题接话|你有自己的电脑吗？|用你的电脑验证 CSV/
          );
          const task = state === 'online' && native.includes('用你的电脑算一下 17 加 25');
          if (task && !native.includes('call_owner_pc_1')) {
            const id = 'call_owner_pc_1',
              name = 'bot_computer';
            await events({ requestPC: true, noArguments: true });
            yield { type: 'block-start', index: 0, blockType: 'tool-call' };
            yield { type: 'tool-call-delta', index: 0, id, name, argumentsDelta: '{}' };
            yield { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: '{}' } };
            yield { type: 'finish', reason: { kind: 'tool-calls' } };
            return;
          }
          if (task) {
            const receipt = opts.messages.findLast((m) => m.role === 'tool');
            const output = JSON.stringify(receipt);
            await events({ receipt: !!receipt, verified: output?.includes('verified') ?? false });
            assert.match(output, /verified\\?":true/);
            assert.match(output, /result.txt/);
            assert.match(output, /42/);
            assert.doesNotMatch(output, /pytest|scriptHash|container|inputHash|manager|credential|token|CSV/);
          }
          const text =
            state === 'paused'
              ? '我的专属电脑还在，当前已暂停接单。'
              : state === 'offline'
                ? '电脑仍归我使用，当前已关机。'
                : task
                  ? '在我的电脑上运行通过，结果是 42，已保存到 result.txt。'
                  : native.includes('你的电脑有吗？')
                    ? '有，我的专属电脑在线，可以独立处理和验证任务。'
                    : '已记下本地备忘 482';
          await events({ localTurn: true, state });
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text };
          yield { type: 'block-end', index: 0, block: { type: 'text', text } };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
        assert.match(opts.sessionId, /^(feishu|msg|computer)-/);
        assert.equal(opts.tools?.length ?? 0, 0);
        assert.equal(opts.messages.length, 1);
        const prompt = opts.messages[0].content[0].text;
        assert.doesNotMatch(
          prompt,
          /DSH 内部备忘 482|已记下本地备忘 482|你的电脑有吗？|现在还能接单吗？|我关机以后呢？/
        );
        if (journey) assert.doesNotMatch(prompt, /JA-[A-Z]+|GROUPONLY|CODEXONLY|DSHONLY|点名另一位/);
        const packet = JSON.parse(prompt.split('\n').at(-1));
        if (journey) {
          if (packet.bot === 'River') assert.doesNotMatch(prompt, /鸢尾话题|来自客户端|来自飞书|请整理回归清单/);
          else assert.doesNotMatch(prompt, /河流私信|河流话题|河流接话/);
          if (packet.input === '河流接话') {
            assert.match(JSON.stringify(packet.history), /河流私信/);
            assert.doesNotMatch(JSON.stringify(packet.history), /河流话题/);
          }
        }
        const plan = prompt.startsWith('Classify');
        let text;
        if (opts.sessionId.startsWith('computer-')) {
          assert.match(prompt, /Built-in commands: .*git.*sqlite3.*g\+\+.*cmake/);
          assert.equal(opts.model, 'fixture');
          assert.equal(opts.provider, 'dp-b6b');
          assert.ok(packet.task && !packet.role);
          if (packet.task.includes('result.txt')) {
            assert.equal(packet.task, '用你的电脑算一下 17 加 25，保存到 result.txt。');
            assert.doesNotMatch(prompt, /CSV|pytest|登录成功|群话题接话|ou_owner|oc_dm|来自飞书/);
          }
          await events({ bridge: true, tools: opts.tools?.length ?? 0, maxTokens: opts.maxTokens });
          if (!truncated && packet.task.includes('CSV')) {
            truncated = true;
            const draft = JSON.stringify({
              language: 'python',
              reason: 'discard-this-draft',
              script: 'print(999)',
              outputs: [],
              packages: [],
            });
            yield { type: 'block-start', index: 0, blockType: 'text' };
            yield { type: 'text-delta', index: 0, text: draft };
            yield { type: 'block-end', index: 0, block: { type: 'text', text: draft } };
            yield { type: 'finish', reason: { kind: 'max-tokens' } };
            return;
          }
          if (packet.issue === 'computer-output-limit') assert.equal(opts.maxTokens, 8192);
          const answer = await globalThis.fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
            method: 'POST',
            body: JSON.stringify({
              model: 'computer-fixture',
              messages: [{ role: 'user', content: prompt }],
            }),
          });
          text = (await answer.json()).choices[0].message.content;
        } else {
          await events({
            plan,
            actor: packet.bot,
            history: packet.history.length,
            tools: opts.tools?.length ?? 0,
          });
          if (plan && packet.input === '仅本地模式收信测试') {
            assert.match(prompt, /no permission to use a private Bot Computer/);
            assert.doesNotMatch(prompt, /You have your own dedicated computer/);
          }
          if (plan && packet.input === '你有自己的电脑吗？') {
            assert.match(prompt, /You have your own dedicated computer.*It is online/);
            assert.doesNotMatch(prompt, /manager\.json|state\.json|computerId|\/vault\/|\/tools\//);
          }
          if (packet.input === '来自飞书的接话') {
            assert.match(JSON.stringify(packet.history), /来自客户端的接话/);
          }
          if (packet.input === '只发送给第二个应用') {
            assert.match(JSON.stringify(packet.history), /第二个应用的独立问题/);
            assert.doesNotMatch(JSON.stringify(packet.history), /来自客户端的接话|来自飞书的接话|群话题接话/);
          }
          if (packet.input === '只发送给第一个应用') {
            assert.match(JSON.stringify(packet.history), /来自飞书的接话/);
            assert.doesNotMatch(JSON.stringify(packet.history), /第二个应用|群话题接话/);
          }
          if (packet.input === '群话题接话') {
            assert.doesNotMatch(JSON.stringify(packet.history), /来自客户端的接话|来自飞书的接话/);
          }
          text = plan
            ? JSON.stringify(
                /用你的电脑/.test(packet.input)
                  ? { action: 'computer' }
                  : /清单|checklist/.test(packet.input)
                    ? { action: 'task' }
                    : {
                        action: 'chat',
                        answer:
                          packet.input === '你有自己的电脑吗？'
                            ? '有，当前在线。'
                            : packet.history.length
                              ? '继续讨论回归测试。'
                              : '你好，已收到。',
                      }
              )
            : '1. 登录成功\n2. 退出后不可访问';
        }
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'finish', reason: { kind: 'stop' } };
      }
    }
    void (async () => {
      await ctx.loader.await();
      assert.deepEqual(ctx.llm.listProviders(), []);
      release = ctx.llm.registerAdapter(['dp-b6b'], new Adapter());
      await ctx.dshBots.waitUntilReady();
      if (process.env.FS_JOURNEY) {
        const { startJourney } = await import('./channel-group-profile.mjs');
        journey = await startJourney(ctx, outputDir, events, Peer, signal);
        console.log('FS_FIXTURE_READY');
        return;
      }
      const legacy = process.env.FS_MIGRATION === 'legacy';
      const recovery = process.env.FS_MIGRATION === 'reopen';
      if (!recovery)
        for (const id of ['alpha', 'beta']) {
          await ctx.dshBots.create({
            id,
            name: id === 'alpha' ? '小测' : '小林',
            template: 'minimal',
            model: { provider: 'dp-b6b', model: 'fixture' },
          });
        }
      if (legacy) await ctx.dshBots.openConversation('alpha');
      const bot = ctx.dshBots.botSnapshot('alpha');
      const input = {
        bot: { botId: bot.id, botCreatedAt: bot.createdAt },
        revision: 0,
        action: { kind: 'status' },
      };
      const owner = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
      const guest = new Peer(ctx, { principal: { kind: 'guest' }, interactions: 'none' });
      const checks = [];
      const channelNamespace = legacy ? 'dshBot.feishu' : 'dshBot.channels';
      for (const namespace of ['dshBot.computer', channelNamespace]) {
        const invoke = (peer) =>
          ctx.typertGateway.invoke({ namespace, method: 'request', peer, signal, args: { input } });
        for (let attempt = 0; attempt < 100; attempt++) {
          try {
            await invoke(owner);
            break;
          } catch (error) {
            if (!String(error).includes('no active Remote method')) throw error;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        const view = await invoke(owner);
        await assert.rejects(() => invoke(guest));
        checks.push({ namespace, state: view.state, guestDenied: true });
      }
      const read = (peer) =>
        ctx.typertGateway.invoke({
          namespace: channelNamespace,
          method: 'transcript',
          peer,
          signal,
          args: { input: { sessionId: `fs-chat-${'a'.repeat(48)}`, keys: ['a'.repeat(64)] } },
        });
      assert.deepEqual(await read(owner), []);
      await assert.rejects(() => read(guest));
      const list = (peer) =>
        ctx.typertGateway.invoke({
          namespace: channelNamespace,
          method: 'sync',
          peer,
          signal,
          args: { input: { kind: 'routes', sessionId: 'session-32dd3012-a33c-4fdd-82b9-e00132bc8282' } },
        });
      if (!legacy) {
        assert.deepEqual(await list(owner), { available: false, routes: [] });
        await assert.rejects(() => list(guest));
      }
      await events({
        syncGuestDenied: !legacy,
        transcriptGuestDenied: true,
        owner: checks,
        im: ctx.get('dshIm')?.contractVersion,
        hostPid: process.pid,
      });
      console.log('FS_FIXTURE_READY');
    })().catch((err) => {
      console.error('FS_FIXTURE_FAILED', err.stack);
    });
    return () => {
      journey?.close();
      release?.();
      https.request = original;
      net.Socket.prototype.connect = connect;
      globalThis.fetch = fetch0;
      syncBuiltinESMExports();
    };
  });
}
