// Run with the prior installed plugin unpacked *inside* the isolated home.
// Use a synthetic Bot, a local model stub and a real, disposable Docker volume.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import Tools from '@deepseek-ai/dsh-tools';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import Storage from '@deepseek-ai/dsh-storage';
import * as storage from '@deepseek-ai/dsh-storage-json';
import * as domain from '@deepseek-ai/dsh-storage-domain';
import { computerDefaults } from '../lib/shared/computer.js';
import { id } from '../lib/host/bot-computer/protocol.js';
import { Config } from '../lib/host/registry-config.js';
import { computers } from './fixtures/desktop-computer.mjs';

const home = resolve('.dsh-dev');
assert.equal(process.env.DSH_HOME, home);
assert.equal(await realpath(home), home);
async function loadPackage(folder, name = 'service') {
  const lib = await realpath(join(folder, 'lib'));
  assert.ok(lib.startsWith(`${home}/`) || lib === resolve('packages/dsh-bot/lib'));
  return import(pathToFileURL(join(lib, 'host/bot-computer', `${name}.js`)));
}
const previous = await loadPackage(process.argv[2]);
const current = await loadPackage(process.argv[3] || 'packages/dsh-bot');
const { exposeComputerStatus, installComputerAwareness } = await loadPackage(
  process.argv[3] || 'packages/dsh-bot',
  'awareness'
);
assert.equal(previous.Computers.prototype.observe, undefined);
assert.equal(typeof current.Computers.prototype.observe, 'function');
const dir = await mkdtemp(join(home, 'upgrade-'));
console.log(dir);
const bot = { botId: 'upgrade', botCreatedAt: 301 };
const evidence = { checks: [] };
const check = (key) => {
  evidence.checks.push(key);
  console.log('PASS', key);
};
const slowRebuild = process.argv[4] === '--slow-rebuild';
const delayedDocker = join(dir, 'delayed-docker');
const delayMarker = join(dir, 'delay-next-start');
if (slowRebuild) {
  assert.equal(process.argv.length, 5);
  // Delay only this fixture's next service start. The real Docker CLI
  // still handles all operations, including the post-rebuild file read.
  await writeFile(
    delayedDocker,
    `#!/bin/sh
set -eu
marker="$(dirname "$0")/delay-next-start"
if [ "$#" = 5 ] && [ "$3" = start ] && [ "$4" = -ai ] && [ -f "$marker" ]; then
  mv "$marker" "$marker.used"
  sleep 31
fi
exec docker "$@"
`,
    { flag: 'wx', mode: 0o700 }
  );
}
const config = Config({
  dataDir: join(dir, 'bots'),
  ...(slowRebuild ? { botComputer: { docker: delayedDocker } } : {}),
});
const registry = {
  config,
  async get(key) {
    assert.equal(key, bot.botId);
    return { id: key, name: 'Upgrade fixture', description: 'Synthetic', createdAt: bot.botCreatedAt };
  },
};
async function start(impl) {
  const ctx = new Context();
  await ctx.plugin(Storage).await();
  await ctx.plugin(storage, { root: join(dir, 'db') }).await();
  await ctx.plugin(domain, { backend: 'json' }).await();
  const host = structuredClone(config.botComputer);
  if (impl === previous) delete host.presenceTimeoutMs;
  const service = new impl.Computers(
    { ...registry, config: { ...config, botComputer: host } },
    await ctx.storageDomain.open(impl.computerDomain)
  );
  return {
    service,
    read: (action = { kind: 'status' }, revision = 0) => service.request({ bot, action, revision }),
    async close() {
      await service.close();
      await ctx.fiber.dispose();
    },
  };
}
const chatPrompt = '用你的电脑算一下 17 加 25，保存到 result.txt。';
let requests = 0;
const model = createServer(async (request, response) => {
  let raw = '';
  request.setEncoding('utf8');
  for await (const piece of request) raw += piece;
  const user = JSON.parse(raw).messages.findLast((m) => m.role === 'user').content;
  const input = JSON.parse(user.split('\n').at(-1));
  requests++;
  if (input.task === chatPrompt) {
    assert.equal(input.role, '');
    assert.deepEqual(input.files, []);
    assert.ok(!input.previous);
    assert.doesNotMatch(user, /Synthetic|private-history|note.txt|save one fixture/);
  } else assert.equal(input.task, 'save one fixture');
  const plan =
    input.task === chatPrompt
      ? {
          language: 'python',
          reason: 'Compute, save and verify',
          packages: [],
          outputs: ['result.txt'],
          script:
            'from pathlib import Path\np=Path("result.txt")\np.write_text(str(sum([17,25])))\nassert int(p.read_text())-25==17\nprint(p.read_text())',
        }
      : {
          language: 'python',
          reason: 'retain fixture',
          packages: [],
          outputs: ['note.txt'],
          script: 'from pathlib import Path\nPath("note.txt").write_text("persisted")\nprint(42)',
        };
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(plan) } }] }));
});
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
let host;
async function runInMain(legacy) {
  const ctx = new Context();
  await ctx.plugin(Tools, { mode: 'native' }).await();
  await ctx.plugin(SystemPrompt, {}).await();
  const marker = createUserMessage({
    source: { kind: 'dsh-bot-channel-setup', form: 'notice', summary: 'Messaging' },
    content: [{ type: 'text', text: 'Messaging' }],
  });
  const user = createUserMessage({
    source: { kind: 'user', rpcId: id() },
    content: [{ type: 'text', text: chatPrompt }],
  });
  const history = [
    { type: 'agent/inbox/spliced', data: { inserted: [marker] } },
    { type: 'turn/start' },
    { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    { type: 'command/done', data: { kind: 'success', text: `dsh-bot-channel-turn:${'a'.repeat(64)}` } },
    { type: 'turn/start' },
    {
      type: 'user/message',
      data: createUserMessage({
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'private-history' }],
      }),
    },
    { type: 'turn/end' },
    { type: 'turn/start' },
    { type: 'user/message', data: user },
  ];
  const agent = { id: id(), session: { id: id(), header: {}, snapshotEvents: () => history } };
  let owner;
  await ctx
    .plugin({
      inject: ['systemPrompt', 'tools'],
      apply(injected) {
        owner = injected;
      },
    })
    .await();
  const scope = createScope(owner, agent);
  agent.ctx = scope.ctx;
  const label = {
    readers: legacy ? [] : [bot],
    sourceVersions: [],
    restrictions: legacy ? ['no-egress'] : [],
    grants: [],
  };
  const testRegistry = {
    ...registry,
    botSnapshot: () => ({ tools: { deny: [] } }),
    memoryOutlets: { label: () => structuredClone(label) },
    mainSessions: {
      isBoundLiveMain: (key, created, a) => key === bot.botId && created === bot.botCreatedAt && a === agent,
    },
  };
  const release = exposeComputerStatus(testRegistry, (key) => host.service.observeOwner(key));
  const remove = installComputerAwareness(agent, testRegistry, bot, 5);
  const run = () =>
    ctx.tools.execute({
      name: 'bot_computer',
      agent,
      arguments: {},
      callId: id(),
      signal: AbortSignal.timeout(45000),
    });
  const before = await host.read();
  try {
    const assembled = await scope.ctx.systemPrompt.assemble({ scope: agent, agent });
    const text = assembled.contexts.find((c) => c.name === 'dsh-bot:computer').text;
    assert.match(text, /call bot_computer/);
    assert.equal(text.includes('Built-in commands'), !legacy);
    if (legacy) assert.equal((await run()).isError, true);
    ctx.emit(scopeTarget(agent, agent), 'agent/inbox/claimed', { message: user, turn: 3, agent });
    label.sourceVersions.push('sensitive');
    if (legacy) assert.equal((await run()).isError, true);
    label.sourceVersions.pop();
    label.restrictions.push('secret');
    assert.equal((await run()).isError, true);
    label.restrictions.pop();
    assert.deepEqual((await host.read()).jobs, before.jobs);
    const [a, b] = await Promise.all([run(), run()]);
    for (const result of [a, b]) {
      assert.equal(result.isError, false, JSON.stringify(result));
      assert.match(JSON.stringify(result), /result.txt/);
      assert.doesNotMatch(
        JSON.stringify(result),
        /private-history|account|inputHash|note.txt|manager|attempts/
      );
    }
    const [job, ...old] = (await host.read()).jobs;
    assert.deepEqual(old, before.jobs);
    assert.equal(job.prompt, chatPrompt);
    assert.equal(job.source, 'owner');
    assert.equal(job.result.trim(), '42');
    assert.equal(job.attempts.length, 1);
    assert.equal(job.state, 'completed');
    assert.equal(job.attempts[0].passed, true);
    assert.equal(job.attempts[0].code, 0);
    const file = (
      await host.read({ kind: 'file', id: job.id, attempt: 1, name: 'result.txt' }, before.revision)
    ).file;
    assert.equal(Buffer.from(file.base64, 'base64').toString(), '42');
    assert.deepEqual(label.restrictions, legacy ? ['no-egress'] : []);
    evidence[legacy ? 'originalManagerChat' : 'upgradedManagerChat'] = {
      requests: 2,
      jobs: 1,
      calls: job.calls,
      output: job.result.trim(),
      verified: true,
      file: 'result.txt',
      fileHash: file.hash,
      historyIncluded: false,
    };
    check(
      legacy
        ? 'old-main-explicit-chat-on-legacy-manager-no-history-no-relabel'
        : 'new-main-direct-chat-one-tool-job-one-file'
    );
  } finally {
    remove();
    release();
    await ctx.fiber.dispose();
  }
}
async function waitFor(test) {
  const until = Date.now() + 1200000;
  do {
    const view = await host.read();
    if (test(view)) return view;
    assert.notEqual(view.state, 'error', view.issue);
    await delay(250);
  } while (Date.now() < until);
  throw new Error('Timed out waiting for the computer state');
}
try {
  host = await start(previous);
  const settings = {
    ...computerDefaults,
    install: false,
    model: 'test',
    endpoint: `http://127.0.0.1:${model.address().port}/v1/chat/completions`,
  };
  const launch = await host.read({ kind: 'create', settings });
  assert.ok(launch.computerId, launch.issue);
  const booted = await waitFor((v) => v.state === 'online');
  const job = { id: id(), prompt: 'save one fixture', files: [], expected: '42' };
  await host.read({ kind: 'submit', job }, booted.revision);
  const old = await waitFor((v) => ['completed', 'failed'].includes(v.jobs[0]?.state));
  assert.equal(old.jobs[0].state, 'completed');
  const readFileAction = { kind: 'file', id: job.id, attempt: 1, name: 'note.txt' };
  const original = (await host.read(readFileAction, old.revision)).file;
  assert.equal(Buffer.from(original.base64, 'base64').toString(), 'persisted');
  check('prior-package-produced-output');
  await host.close();
  host = await start(current);
  const connected = await host.service.observe(bot);
  assert.equal(connected.state, 'online');
  assert.equal(connected.baseTools, undefined);
  assert.equal((await host.read()).image, old.image);
  assert.equal((await host.read()).computerId, old.computerId);
  assert.equal(requests, 1);
  check('new-host-sees-running-legacy-manager-without-assuming-new-tools');
  await runInMain(true);
  assert.equal(requests, 2);
  const stopped = await host.read({ kind: 'control', op: 'shutdown' }, old.revision);
  assert.equal(connected.current(), false);
  assert.equal((await host.service.observe(bot)).state, 'offline');
  const marker = join(dir, 'bots', 'computers', old.computerId, 'state.json');
  for (let i = 0; i < 100 && JSON.parse(await readFile(marker, 'utf8')).pid; i++) await delay(50);
  await host.read({ kind: 'control', op: 'resume' }, stopped.revision);
  let upgraded = await waitFor((v) => v.state === 'online');
  assert.notEqual(upgraded.image, old.image);
  assert.equal(upgraded.computerId, old.computerId);
  assert.equal(upgraded.settings.install, false);
  assert.ok(upgraded.baseTools.includes('g++') && upgraded.baseTools.includes('sqlite3'));
  assert.equal(upgraded.jobs.length, 2);
  assert.equal(upgraded.jobs.at(-1).id, job.id);
  assert.equal(upgraded.jobs.at(-1).result.trim(), '42');
  assert.deepEqual((await host.read(readFileAction, upgraded.revision)).file, original);
  assert.equal(requests, 2);
  check('same-identity-history-and-byte-identical-file-no-replay');
  if (slowRebuild) {
    await writeFile(delayMarker, 'rebuild', { flag: 'wx' });
    const before = upgraded;
    const started = Date.now();
    upgraded = await host.read({ kind: 'control', op: 'rebuild' }, before.revision);
    evidence.rebuildMs = Date.now() - started;
    assert.ok(evidence.rebuildMs >= 31000);
    assert.equal(await readFile(`${delayMarker}.used`, 'utf8'), 'rebuild');
    assert.equal(upgraded.state, 'online');
    assert.equal(upgraded.revision, before.revision + 1);
    assert.equal(upgraded.computerId, before.computerId);
    assert.equal(upgraded.image, before.image);
    assert.deepEqual(upgraded.jobs, before.jobs);
    assert.deepEqual(upgraded.baseTools, before.baseTools);
    assert.deepEqual((await host.read(readFileAction, upgraded.revision)).file, original);
    assert.equal(requests, 2);
    check('delayed-rebuild-keeps-identity-history-and-file');
  }
  await runInMain(false);
  assert.equal(requests, 3);
  await host.close();
  host = await start(previous);
  assert.equal((await host.read()).state, 'online');
  assert.equal((await host.read()).baseTools, undefined);
  assert.deepEqual((await host.read(readFileAction, upgraded.revision)).file, original);
  check('old-host-can-still-read-new-manager');
  Object.assign(evidence, {
    previousImage: old.image,
    image: upgraded.image,
    platform: upgraded.platform,
    outputDigest: original.hash,
    modelCalls: requests,
    builtins: upgraded.baseTools.length,
  });
} finally {
  model.close();
  await host?.close();
  for (const pc of await computers(dir)) await pc.shutdown();
  await writeFile(join(dir, 'report.json'), `${JSON.stringify(evidence, null, 2)}\n`);
}
