// Run explicitly with Docker, without starting a DSH client or contacting a tenant.
// Shares the correction and post-shutdown accounting checks with feishu-runtime.
import assert from 'node:assert/strict';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { Computers, computerDomain } from '../lib/host/bot-computer/service.js';
import { computerDefaults } from '../lib/shared/computer.js';
import { defaultPolicy } from '../lib/shared/channels.js';
import { checkChannelTotals, checkCorrection } from './fixtures/channel-computer-audit.mjs';
import { computers } from './fixtures/desktop-computer.mjs';
import { runFixture } from './fixtures/feishu.ts';
import { platform } from './fixtures/feishu-platform.mjs';

it(
  'classifies, retries, cancels and reopens channel jobs through a direct computer endpoint',
  async () => {
    const home = fileURLToPath(new URL('../../../.dsh-dev', import.meta.url));
    assert.equal(process.env.DSH_HOME, home);
    assert.equal(await realpath(home), home);
    const dir = await mkdtemp(join(home, 'pc-channel-'));
    console.log('channel directory', dir);
    const local = await platform();
    const report = {};
    let service;
    try {
      await runFixture(
        async (f) => {
          const bot = f.botKey();
          const settings = {
            ...computerDefaults,
            model: 'computer-fixture',
            endpoint: `http://127.0.0.1:${local.port}/v1/chat/completions`,
          };
          const created = await service.request({ bot, revision: 0, action: { kind: 'create', settings } });
          assert.ok(created.computerId, created.issue);
          const [pc] = await computers(dir);
          await expect.poll(async () => (await pc.snapshot()).state, { timeout: 1200000, interval: 500 }).toBe('online');
          await f.bind();
          const room = { group: 'room', thread: 'topic' };
          await f.authorize();
          const policy = defaultPolicy(true);
          // Same preset as ChannelsPanel for a group with computer access.
          policy.reply = 'summary';
          policy.modes.computer = 'allow';
          await f.authorize(room, policy);
          const other = { ...room, actor: 'u2' };
          await f.authorize(other, policy);
          for (const [i, scope] of [{}, room].entries()) {
            f.responses.push('{"action":"task"}', '回归清单已生成');
            await f.message('请整理回归清单', scope);
            await f.wait(2 * (i + 1));
            assert.ok(f.im.sent.at(-1).text.includes(`T${i + 1} 已完成`));
          }

          f.responses.push('{"action":"computer"}', '{"action":"computer"}');
          const task = '用你的电脑验证 CSV 的两行非空样本';
          const first = await f.message(task, room);
          const sent = f.im.sent;
          await expect.poll(() => sent.length, { timeout: 180000, interval: 250 }).toBe(6);
          assert.deepEqual(sent.slice(-2).map((s) => s.route), [first.reply, first.reply]);
          assert.match(sent[4].text, /已接下 T3/);
          const view = await pc.snapshot();
          const job = view.jobs[0];
          assert.equal(job.state, 'completed', job.issue);
          assert.equal(sent[5].text, 'T3 已完成，电脑验证通过。');
          checkCorrection(job, local.modelCalls, task, false);
          assert.match(view.tools[0].versions, /pytest==8.3.5/);
          const artifacts = [];
          for (const [index, pattern] of [/1 failed, 2 passed/, /3 passed/].entries()) {
            const { file } = await pc.request({ kind: 'file', id: job.id, attempt: index + 1, name: 'tests.txt' });
            assert.match(Buffer.from(file.base64, 'base64').toString(), pattern);
            artifacts.push(file.hash);
          }
          await f.im.emit({ ...first, eventId: 'redelivery' });
          const slow = await f.message('用你的电脑做停止演练', room);
          await expect.poll(() => pc.runners(), { timeout: 30000, interval: 250 }).toMatch(/^[a-f0-9]{64}$/);
          const running = pc.runners();
          assert.equal(sent.length, 7);
          assert.match(sent[6].text, /已接下 T4/);
          assert.deepEqual(sent[6].route, slow.reply);
          // Same display name, room, thread and permissions, different sender.
          const refused = await f.message('停止 T4', other);
          await f.wait(8);
          assert.match(sent[7].text, /没有找到/);
          assert.deepEqual(sent[7].route, refused.reply);
          assert.equal(pc.runners(), running);
          const cancel = await f.message('停止 T4', room);
          await expect.poll(() => sent.length, { timeout: 30000 }).toBe(9);
          assert.match(sent[8].text, /T4 已停止/);
          assert.deepEqual(sent[8].route, cancel.reply);
          assert.equal(pc.runners(), '');
          assert.deepEqual((await pc.snapshot()).jobs.map((j) => j.state), ['stopped', 'completed']);
          await f.restart();
          const messages = Object.fromEntries(f.store.table('messages').entries());
          const totals = checkChannelTotals(messages, false);
          await f.im.emit({ ...first, eventId: 'after-restart' });
          await f.im.emit({ ...cancel, eventId: 'repeated-stop' });
          await f.restart();
          assert.deepEqual(Object.fromEntries(f.store.table('messages').entries()), messages);
          assert.equal(f.responses.length, 0);
          assert.equal(local.modelCalls.length, 3);
          assert.equal(f.prompts.length, 6);
          assert.equal(sent.length, 9);
          assert.equal((await pc.snapshot()).jobs.length, 2);
          assert.deepEqual(local.errors, []);
          Object.assign(report, {
            node: process.version,
            totals,
            artifacts,
            platform: view.platform,
            modelRequests: local.modelCalls.length,
            outputs: job.attempts.map((a) => a.stdout.trim()),
            calls: job.calls,
            replies: sent.length,
            otherSenderRefused: true,
            runnerStopped: true,
            duplicateAfterRestart: false,
          });
        },
        {
          async pc(ctx, registry) {
            const config = { ...registry.config, dataDir: join(dir, 'bots') };
            service = new Computers({ ...registry, config }, await ctx.storageDomain.open(computerDomain));
            ctx.effect(() => () => service.close());
            return service;
          },
        }
      );
    } finally {
      await local.close();
      for (const pc of await computers(dir)) await pc.shutdown();
    }
    await writeFile(join(dir, 'report.json'), `${JSON.stringify(report)}\n`);
  },
  1500000
);
