// Run from the repository root with an isolated DSH_HOME. No live model or
// personal project. All disposable Docker resources have unique owner labels.
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as domain from '@deepseek-ai/dsh-storage-domain';
import * as json from '@deepseek-ai/dsh-storage-json';
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { mkdtemp, writeFile, readFile, readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { computerDefaults, activeStates } from '../lib/shared/computer.js';
import { Computers, computerDomain } from '../lib/host/bot-computer/service.js';
import { hash, id } from '../lib/host/bot-computer/protocol.js';
import { Config } from '../lib/host/registry-config.js';

const home = resolve('.dsh-dev');
assert.equal(process.env.DSH_HOME, home);
const dir = process.argv[3] ?? (await mkdtemp(join(home, 'pc-')));
assert.ok(dir.startsWith(`${home}/pc-`));
const bot = { botId: 'alpha', botCreatedAt: 101 },
  other = { botId: 'beta', botCreatedAt: 102 };
const setup = async () => {
  const ctx = new Context();
  await ctx.plugin(Storage).await();
  await ctx.plugin(json, { root: join(dir, 'db') }).await();
  await ctx.plugin(domain, { backend: 'json' }).await();
  const config = Config({ dataDir: dir, botComputer: { leaseMs: 10000 } });
  const registry = {
    config,
    async get(key) {
      return { id: key, name: key, description: 'Synthetic test', createdAt: key === 'alpha' ? 101 : 102 };
    },
  };
  const computers = new Computers(registry, await ctx.storageDomain.open(computerDomain));
  await computers.restoreChatOffers();
  return {
    call: (selected, action = { kind: 'status' }, revision = 1) =>
      computers.request({ bot: selected, action, revision }),
    computers,
    close: async () => {
      await computers.close();
      await ctx.fiber.dispose();
    },
  };
};
const report = { platform: process.platform, started: Date.now(), calls: [], outcomes: {} };
const input = 'label\na\n\nb\n';
const constrained = '请用你的电脑运行 Python 测试。无需安装工具、读写文件或联网。';
const identifier = 'cafefeed'.repeat(4);
const submit = {
  kind: 'submit',
  job: { id: identifier, prompt: 'CSV samples', expected: '2', files: [{ name: 'sample.csv', text: input }] },
};
if (process.argv[2] === '--submit') {
  const host = await setup();
  const view = await host.call(bot, submit);
  assert.equal(view.jobs[0].state, 'queued');
  await host.close();
  process.exit(0);
}
const root = new URL('.', import.meta.url);
const baseline = await readFile(new URL('fixtures/computer-baseline.sh', root), 'utf8');
const docker = (args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
const script = (fixed) => `import csv,pytest,io,pathlib
data=pathlib.Path("sample.csv").read_text()
def count(s):
    rows=list(csv.reader(io.StringIO(s)))[1:]
    return len(${fixed ? '[r for r in rows if any(v.strip() for v in r)]' : 'rows'})
n=count(data)
print(n)
pathlib.Path("report.txt").write_text("rows="+str(n))
pathlib.Path("test_rows.py").write_text("def test_blank(): assert "+str(count("label\\na\\n\\nb\\n"))+" == 2\\ndef test_head(): assert "+str(count("label\\n"))+" == 0\\ndef test_one(): assert "+str(count("label\\nc\\n"))+" == 1\\n")
import contextlib
buf=io.StringIO()
with contextlib.redirect_stdout(buf):
    status=pytest.main(["-q","-p","no:cacheprovider","test_rows.py"])
pathlib.Path("tests.txt").write_text(buf.getvalue())
raise SystemExit(status)`;
const server = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const { messages } = JSON.parse(raw);
  const user = messages.findLast((m) => m.role === 'user').content;
  const request = JSON.parse(user.split('\n').at(-1));
  report.calls.push({ at: Date.now(), task: request.task, failed: request.receipt?.code });
  const answer = { language: 'python', reason: 'CSV verification', packages: [], outputs: [], script: '' };
  if (request.task === 'CSV samples') {
    answer.script = script(request.receipt?.code === 1);
    answer.packages = [{ kind: 'python', name: 'pytest', version: '8.3.5' }];
    answer.outputs = ['report.txt', 'tests.txt'];
  } else if (request.task === 'reuse') {
    Object.assign(answer, request.previous);
  } else if (request.task === 'base-tools') {
    assert.match(user, /Built-in commands: .*git.*sqlite3.*g\+\+.*cmake/);
    answer.language = 'sh';
    answer.script = baseline;
    answer.reason = 'Use only the software in the image';
  } else if (request.task === 'isolation') {
    answer.script =
      'import importlib.util,os,socket\nassert not any(os.access(p,os.R_OK) for p in ["/var/run/docker.sock","/run/docker.sock","/vault/inventory","/root/.dsh"])\nassert importlib.util.find_spec("pytest") is None\nassert os.getuid()!=0 and not os.access("/",os.W_OK)\ns=socket.socket();s.settimeout(.3);assert s.connect_ex(("1.1.1.1",443))!=0\nprint("isolated")';
  } else if (request.task === 'npm') {
    answer.language = 'node';
    answer.packages = [{ kind: 'npm', name: 'is-number', version: '7.0.0' }];
    answer.script = 'console.log(require("is-number")(42))';
  } else if (request.task === 'second-version' || request.task === constrained) {
    answer.packages = [{ kind: 'python', name: 'pytest', version: '8.3.4' }];
    answer.script = 'import pytest;print(pytest.__version__)';
  } else if (request.task === 'unpinned' || request.task === 'pinned') {
    const pin = request.task === 'pinned' ? { version: request.expected } : {};
    answer.packages = [{ kind: 'python', name: 'packaging', ...pin }];
    answer.script = 'import packaging;print(packaging.__version__)';
  } else if (request.task === 'bad') {
    answer.packages = [{ kind: 'python', name: 'pytest', version: '999999.0.0' }];
    answer.script = 'print(0)';
  } else if (request.task === 'slow') {
    answer.script = 'import time;time.sleep(15);open("late.txt","w").write("late")';
    answer.outputs = ['late.txt'];
  } else if (request.task === 'check') {
    answer.script = 'print("verified")';
  } else throw new Error('unknown synthetic task');
  res
    .writeHead(200, { 'content-type': 'application/json' })
    .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const settings = {
  ...computerDefaults,
  endpoint: `http://127.0.0.1:${server.address().port}/v1/chat/completions`,
  model: 'fixture',
  steps: 3,
  minutes: 4,
};
console.log('run', dir);
let host;
const resources = new Map();
const check = (name, x) => {
  report.outcomes[name] = x;
  console.log('PASS', name);
};
const until = async (f, ready, ms = 240000) => {
  const started = Date.now();
  let value;
  do {
    value = await f();
    if (ready(value)) return value;
    if (value.state === 'error') throw new Error(JSON.stringify(value));
    await delay(200);
  } while (Date.now() < started + ms);
  throw new Error(`timeout ${JSON.stringify(value).slice(-1100)}`);
};
const status = (b) => host.call(b);
const wait = (b, key, match = (j) => j && !activeStates.has(j.state)) =>
  until(
    () => status(b),
    (v) => match(v.jobs.find((j) => j.id === key))
  ).then((v) => v.jobs.find((j) => j.id === key));
const job = async (b, prompt, opts = {}) => {
  const key = id();
  await host.call(
    b,
    { kind: 'submit', job: { id: key, prompt, files: [], ...opts } },
    (await status(b)).revision
  );
  return key;
};
try {
  host = await setup();
  assert.equal((await status(bot)).state, 'absent');
  const initial = await host.computers.observe(bot);
  assert.equal(initial.state, 'absent');
  const started = Date.now();
  const create = async (b) => {
    const v = await host.call(b, { kind: 'create', settings }, 0);
    assert.ok(v.computerId, JSON.stringify(v));
    resources.set(b, v.computerId);
    return until(
      () => status(b),
      (x) => x.state === 'online',
      1200000
    );
  };
  const [a, b] = await Promise.all([create(bot), create(other)]);
  assert.ok(host.computers.canOfferChat(bot) && host.computers.canOfferChat(other));
  assert.equal(host.computers.canOfferChat({ ...bot, botCreatedAt: 3 }), false);
  assert.equal(initial.current(), false);
  assert.deepEqual(a.baseTools, b.baseTools);
  assert.ok(a.baseTools.length >= 40);
  assert.equal(new Set(a.baseTools).size, a.baseTools.length);
  const available = await host.computers.observe(bot, { id: a.computerId, revision: a.revision });
  assert.deepEqual(available.baseTools, a.baseTools);
  assert.equal(available.state, 'online');
  assert.equal(await host.computers.observe(bot, { id: b.computerId, revision: a.revision }), undefined);
  assert.equal(await host.computers.observe(bot, { id: a.computerId, revision: a.revision + 1 }), undefined);
  assert.equal((await host.computers.observe({ ...bot, botCreatedAt: 3 })).state, 'absent');
  check('ownerOnly', true);
  assert.equal(a.image, b.image);
  assert.equal((await readdir(join(dir, 'computers'))).filter((x) => x.startsWith('image-')).length, 1);
  const tags = JSON.parse(docker(['image', 'inspect', '--format', '{{json .RepoTags}}', a.image]));
  const cacheScope = hash(join(dir, 'computers')).slice(0, 16);
  assert.ok(tags.some((tag) => tag.startsWith('dsh-bot-computer:') && tag.endsWith(`-${cacheScope}`)));
  check('sharedImage', {
    tagScopedToDataDirectory: true,
    image: a.image,
    platform: a.platform,
    ms: Date.now() - started,
    bytes: Number(docker(['image', 'inspect', '--format', '{{.Size}}', a.image])),
  });
  await host.close();
  host = undefined;
  await new Promise((ok, fail) => {
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL('computer-runtime.mjs', root)), '--submit', dir],
      {
        stdio: 'inherit',
      }
    );
    child.on('exit', (code) => (code ? fail(Error(`submitter exit ${code}`)) : ok()));
  });
  report.submitterExited = Date.now();
  host = await setup();
  const first = await wait(bot, identifier);
  assert.equal(first.state, 'completed', JSON.stringify(first));
  assert.ok(report.calls[0].at >= report.submitterExited, 'model request preceded host exit');
  assert.deepEqual(
    first.attempts.map((t) => [t.code, t.stdout.trim(), t.passed]),
    [
      [1, '3', false],
      [0, '2', true],
    ]
  );
  assert.notEqual(first.attempts[0].container, first.attempts[1].container);
  assert.equal(first.attempts[0].tools, first.attempts[1].tools);
  const failed = (await host.call(bot, { kind: 'file', id: identifier, attempt: 1, name: 'tests.txt' })).file;
  assert.match(Buffer.from(failed.base64, 'base64').toString(), /1 failed, 2 passed/);
  check('failedReport', failed.hash);
  const tests = (await host.call(bot, { kind: 'file', id: identifier, attempt: 2, name: 'tests.txt' })).file;
  assert.match(Buffer.from(tests.base64, 'base64').toString(), /3 passed/);
  const tools = (await status(bot)).tools;
  assert.match(tools[0].versions, /pytest==8.3.5/);
  check('offlineHost', { first, tools, testsHash: tests.hash });
  assert.equal((await host.call(bot, submit)).jobs.length, 1);
  await assert.rejects(host.call(bot, { ...submit, job: { ...submit.job, prompt: 'conflict' } }));
  await assert.rejects(host.call({ ...bot, botCreatedAt: 2 }));
  check('identity', true);
  const isolation = await wait(other, await job(other, 'isolation'));
  assert.equal(isolation.result.trim(), 'isolated', JSON.stringify(isolation));
  check('isolation', isolation.attempts[0].container);
  const npm = await wait(other, await job(other, 'npm'));
  assert.equal(npm.result.trim(), 'true', JSON.stringify(npm));
  check('npm', (await status(other)).tools);
  const alt = await wait(other, await job(other, 'second-version', { expected: '8.3.4' }));
  assert.equal(alt.state, 'completed', JSON.stringify(alt));
  const otherTools = (await status(other)).tools;
  assert.match(otherTools.at(-1).versions, /pytest==8.3.4/);
  assert.match(tools[0].versions, /pytest==8.3.5/);
  assert.ok(otherTools.every((t) => t.id !== tools[0].id));
  await assert.rejects(host.call(other, { kind: 'file', id: identifier, attempt: 2, name: 'tests.txt' }));
  await assert.rejects(job(other, 'reuse', { reuse: identifier }));
  check('separateVersions', { first: tools[0].versions, second: otherTools.at(-1).versions });
  // Both accounts allow installation. The model requests 8.3.4 even though
  // this particular job disallows new dependencies. Only beta already has it.
  const ownerDenied = await wait(bot, await job(bot, constrained));
  const channelId = id();
  await host.computers.external(bot, a.computerId, a.revision, hash('constrained'), {
    kind: 'submit',
    job: { id: channelId, prompt: constrained, files: [] },
    expires: Date.now() + 60000,
    install: true,
  });
  const channelDenied = await wait(bot, channelId);
  for (const denied of [ownerDenied, channelDenied]) {
    assert.equal(denied.issue, 'computer-installation-denied');
    assert.equal(denied.state, 'failed');
    assert.equal(denied.attempts.length, 0);
  }
  assert.equal(channelDenied.source, 'channel');
  assert.deepEqual((await status(bot)).tools, tools);
  const allowed = await wait(other, await job(other, constrained));
  assert.equal(allowed.result.trim(), '8.3.4');
  assert.equal(allowed.attempts[0].tools, otherTools.at(-1).id);
  assert.deepEqual((await status(other)).tools, otherTools);
  check('noNewInstall', {
    owner: ownerDenied.issue, channel: channelDenied.issue, existingVersion: allowed.result.trim(),
    inventoryUnchanged: true, sameVolume: true,
  });
  const paused = await host.call(other, { kind: 'control', op: 'pause' });
  assert.equal(paused.state, 'paused');
  // Desktop 0.4 snapshots declarations before it calls an async prompt hook.
  assert.equal(host.computers.canOfferChat(other), false);
  assert.equal(host.computers.canOfferChat(bot), true);
  await host.close();
  host = await setup();
  assert.equal(host.computers.canOfferChat(other), false);
  assert.equal(host.computers.canOfferChat(bot), true);
  const held = await host.computers.observe(other);
  assert.equal(held.state, 'paused');
  await assert.rejects(job(other, 'check'));
  const resumed = await host.call(other, { kind: 'control', op: 'resume' }, paused.revision);
  assert.equal(resumed.state, 'online');
  assert.equal(host.computers.canOfferChat(other), true);
  check('toolVisibilityAfterPauseRestartResume', true);
  assert.equal(held.current(), false);
  check('pauseResume', true);
  const loose = await wait(other, await job(other, 'unpinned'));
  assert.equal(loose.state, 'completed', JSON.stringify(loose));
  const version = loose.result.trim();
  const library = (await status(other)).tools;
  const original = library.at(-1);
  assert.deepEqual(original.packages, [{ kind: 'python', name: 'packaging' }]);
  assert.equal(original.versions, `packaging==${version}`);
  await host.call(other, { kind: 'configure', settings: { ...settings, install: false } }, resumed.revision);
  assert.equal(host.computers.canOfferChat(other), true);
  const disabled = await host.computers.observe(other);
  assert.equal(disabled.install, false);
  const runs = [];
  for (let n = 0; n < 2; n++) {
    const receipt = await wait(other, await job(other, 'base-tools'));
    assert.equal(receipt.state, 'completed', JSON.stringify(receipt));
    assert.equal(receipt.result.trim(), 'offline tools passed');
    assert.equal(receipt.attempts.length, 1);
    assert.equal(receipt.attempts[0].tools, undefined);
    runs.push(receipt.attempts[0].container);
  }
  assert.notEqual(runs[0], runs[1]);
  assert.deepEqual((await status(other)).tools, library);
  check('builtins', {
    commands: a.baseTools,
    install: false,
    dedicatedRunners: runs.length,
    previousScratchAbsent: true,
    inventoryUnchanged: true,
  });
  const exact = await wait(other, await job(other, 'pinned', { expected: version }));
  assert.equal(exact.state, 'completed', JSON.stringify(exact));
  assert.equal(exact.attempts[0].tools, original.id);
  assert.deepEqual((await status(other)).tools, library);
  const mismatch = await wait(other, await job(other, 'pinned', { expected: '999999.0.0' }));
  assert.equal(mismatch.issue, 'computer-installation-denied');
  assert.deepEqual((await status(other)).tools, library);
  check('unpinnedToExact', {
    version,
    install: false,
    sameVolume: true,
    unchangedInventory: true,
    mismatch: mismatch.issue,
  });
  const bad = await wait(bot, await job(bot, 'bad'));
  assert.equal(bad.state, 'failed');
  assert.deepEqual((await status(bot)).tools, tools);
  check('badInstall', bad.issue);
  await host.call(bot, { kind: 'configure', settings: { ...settings, install: false } });
  await host.call(bot, { kind: 'control', op: 'rebuild' }, 2);
  const after = await status(bot);
  assert.equal(after.image, a.image);
  assert.deepEqual(after.tools, tools);
  const repeat = await host.call(bot, { kind: 'file', id: identifier, attempt: 2, name: 'tests.txt' }, 3);
  assert.equal(repeat.file.hash, tests.hash);
  const sample = async (text, expected) =>
    wait(
      bot,
      await job(bot, 'reuse', { expected, reuse: identifier, files: [{ name: 'sample.csv', text }] })
    );
  const x = await sample(input, '2'),
    y = await sample(`${input}\nc\nd\n`, '4');
  assert.deepEqual([x.result.trim(), y.result.trim()], ['2', '4']);
  assert.ok([x, y].every((t) => t.attempts[0].tools === first.attempts[0].tools));
  check('rebuild', { x: x.result, y: y.result, image: after.image, restored: repeat.file.hash });
  const slow = await job(bot, 'slow');
  await wait(bot, slow, (j) => j?.state === 'running');
  const live = () =>
    docker([
      'ps',
      '-q',
      '--no-trunc',
      '--filter',
      `label=io.dsh.bot-computer=${a.computerId}`,
      '--filter',
      'label=io.dsh.bot-computer.role=runner',
    ]);
  const cid = await until(
    async () => live(),
    (v) => v.length === 64,
    5000
  );
  await host.call(bot, { kind: 'stop', id: slow }, 3);
  const stopped = await wait(bot, slow);
  assert.equal(stopped.state, 'stopped');
  assert.equal(live(), '');
  check('stop', { cid, attempts: stopped.attempts.length });
  const scope = hash('leased');
  const leased = id();
  await host.computers.external(bot, a.computerId, 3, scope, {
    kind: 'submit',
    job: { id: leased, prompt: 'slow', files: [] },
    expires: Date.now() + 60000,
    install: false,
  });
  const expired = await wait(bot, leased);
  assert.equal(expired.state, 'stopped');
  check('lease', { state: expired.state, ms: expired.updated - expired.created });
  const removed = await host.call(bot, { kind: 'control', op: 'unlink' }, 3);
  assert.equal(removed.state, 'unlinked');
  assert.equal(host.computers.canOfferChat(bot), false);
  assert.equal((await host.computers.observe(bot)).state, 'unlinked');
  await host.call(bot, { kind: 'control', op: 'relink' }, 4);
  const restored = await until(
    () => status(bot),
    (v) => v.state === 'online'
  );
  assert.equal(restored.tools[0].id, tools[0].id);
  assert.equal(host.computers.canOfferChat(bot), true);
  assert.equal(restored.jobs.find((j) => j.id === identifier).result.trim(), '2');
  check('relink', true);
} finally {
  server.close();
  host ??= await setup();
  for (const [b, instance] of resources) {
    const v = await status(b).catch(() => null);
    if (v && !['offline', 'unlinked', 'absent'].includes(v.state))
      await host.call(b, { kind: 'control', op: 'shutdown' }, v.revision).catch(() => {});
    const filter = `label=io.dsh.bot-computer=${instance}`;
    if (docker(['ps', '-aq', '--filter', filter])) continue;
    const setupData = JSON.parse(await readFile(join(dir, 'computers', instance, 'manager.json'), 'utf8'));
    const vols = docker(['volume', 'ls', '-q', '--filter', filter]).split('\n').filter(Boolean);
    for (const vol of vols) {
      assert.ok(vol.startsWith(`dsh-bot-${instance}-`));
      const token = hash(setupData.token + vol.slice(`dsh-bot-${instance}-`.length));
      const owner = docker([
        'volume',
        'inspect',
        '--format',
        '{{index .Labels "io.dsh.bot-computer.owner"}}',
        vol,
      ]);
      assert.equal(token, owner);
      docker(['volume', 'rm', vol]);
    }
  }
  await host.close();
  report.finished = Date.now();
  await writeFile(join(dir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
}
