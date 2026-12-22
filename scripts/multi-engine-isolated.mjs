import { openAgent } from '../packages/dsh-bot/lib/host/external-dispatch/local-agent.js';
import { openEngineThread } from '../packages/dsh-bot/lib/host/external-dispatch/engine-thread.js';
import { startBoundActivation } from '../packages/dsh-bot/lib/host/external-dispatch/bound-activation.js';
import { mountOfficial } from '../packages/dsh-bot/lib/host/external-dispatch/official.js';
import { setTimeout as delay } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { once } from 'node:events';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { verifyProgram } from '../packages/dsh-bot/lib/host/external-dispatch/local-program.js';
import { releases, ProductDirectory } from '../packages/dsh-bot/lib/host/external-dispatch/products.js';
assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
assert.ok(fs.realpathSync(process.env.TMPDIR).startsWith(fs.realpathSync(process.env.DSH_HOME) + '/'));
const require = createRequire(resolve(process.argv[4], 'package.json'));
const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
const { LocalSubprocessRuntime } = await import(require.resolve('@deepseek-ai/dsh-subprocess-local'));
const context = new Context();
const owner = context.plugin(LocalSubprocessRuntime);
await owner.await();
const history = [],
  homes = [];
const marker = randomUUID();
let stop;
const server = createServer(async (req, res) => {
  let data = '';
  for await (const chunk of req) data += chunk;

  let obj;
  try {
    obj = JSON.parse(data);
  } catch {}
  if (!obj?.messages) {
    res.writeHead(404);
    res.end();
    return;
  }
  const body = JSON.stringify(obj.messages);
  history.push(body);
  if (body.includes('HOLD-OPEN') && !body.includes('AFTER-STOP')) {
    stop?.abort();
    return;
  }
  const text = body.includes('FIX-PAGINATION')
      ? JSON.stringify({
          file: 'pagination.py',
          original: 'n // size',
          replacement: '(n + size - 1) // size',
          summary: 'Adjusted pagination.',
        })
      : 'PONG OK',
    message = {
      id: 'msg_test' + Date.now(),
      type: 'message',
      role: 'assistant',
      model: obj.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 15, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    };
  if (!obj.stream) {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ...message, content: [{ type: 'text', text }], stop_reason: 'end_turn' }));
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const x of [
    { type: 'message_start', message },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ])
    res.write('event: ' + x.type + '\ndata: ' + JSON.stringify(x) + '\n\n');
  res.end();
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let base = 'http://127.0.0.1:' + server.address().port;
const subprocess = {
  spawn({ argv, env, cwd }) {
    assert.equal(env.DSH_BOT_CLAUDE_API_KEY, undefined);
    assert.equal(env.DSH_BOT_OPENCODE_ANTHROPIC_API_KEY, undefined);
    assert.equal(
      env.ANTHROPIC_API_KEY,
      local && fs.existsSync(env.OPENCODE_CONFIG_DIR + '/opencode.json') ? undefined : 'test-credential',
    );
    assert.ok(!homes.includes(env.HOME));
    homes.push(env.HOME);
    env.ANTHROPIC_BASE_URL = base;
    const config = env.OPENCODE_CONFIG_DIR + '/opencode.json';
    if (fs.existsSync(config)) {
      const obj = JSON.parse(fs.readFileSync(config));
      obj.provider = { anthropic: { options: { baseURL: base + '/v1' } } };
      fs.writeFileSync(config, JSON.stringify(obj));
    }
    argv[2] += '(deny network*)(allow network* (remote ip "localhost:*") (local ip "localhost:*"))';
    return context
      .get('subprocess')
      .spawn({ argv, cwd, env, graceMs: 1500, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' } });
  },
};
const local = process.argv.includes('--cli-profile');
const fixture = fs.mkdtempSync(resolve(process.env.TMPDIR, 'profile-'));
const auth = fixture + '/opencode/auth.json';
const settings = fixture + '/settings.json';
if (local) {
  Object.assign(process.env, { XDG_DATA_HOME: fixture, XDG_CONFIG_HOME: fixture, CLAUDE_CONFIG_DIR: fixture });
  for (const name of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_MODEL',
    'OPENCODE_CONFIG',
    'OPENCODE_CONFIG_DIR',
    'OPENCODE_AUTH_CONTENT',
  ])
    delete process.env[name];
  fs.mkdirSync(fixture + '/opencode');
}
const model = 'claude-haiku-4-5-20251001';
try {
  for (const [id, file, key] of [
    ['opencode', process.argv[2], 'DSH_BOT_OPENCODE_ANTHROPIC_API_KEY'],
    ['claude-code', process.argv[3], 'DSH_BOT_CLAUDE_API_KEY'],
  ]) {
    process.env[key] = 'test-credential';
    const binary = await verifyProgram(resolve(file), releases[id]);
    const profile = {
      get: (name) =>
        name === 'subprocess'
          ? subprocess
          : {
              resolution: {
                entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.2' }],
              },
            },
    };
    const config = {
      agents: [{ id, path: resolve(file), enabled: true, model: id === 'opencode' ? 'anthropic/' + model : model }],
    };
    if (local) config.agents = [{ id, path: resolve(file), enabled: true, auth: 'cli' }];
    const products = new ProductDirectory();
    delete process.env[key];
    await products.scan(profile, config);
    assert.equal(products.view().products[0].status, 'identity');
    assert.equal(products.get(id), undefined);
    const change = (value) => {
      if (!local) process.env[key] = value;
      else if (id === 'opencode') {
        fs.writeFileSync(
          auth,
          JSON.stringify({ anthropic: { key: value, type: 'api' }, openai: { key: value, type: 'api' } }),
          { mode: 0o600 },
        );
        fs.writeFileSync(fixture + '/opencode/opencode.json', JSON.stringify({ model: 'anthropic/' + model }));
      } else fs.writeFileSync(settings, JSON.stringify({ model, env: { ANTHROPIC_API_KEY: value }, hooks: {} }));
    };
    change('test-credential');
    await products.scan(profile, config, local ? id : undefined);
    if (local) {
      const row = products.view().products[0];
      console.log(id, row.status, row.login, row.defaultModel, row.options?.length);
      assert.equal(row.status, 'ready');
      assert.ok(row.options.some((o) => o.preferred && o.auth === 'cli'));
      if (id === 'opencode') assert.ok(row.options.some((o) => o.model.startsWith('openai/')));
      assert.equal(products.get(id, 'unknown'), undefined);
      assert.equal(history.length, 0);
    }
    assert.equal(products.get(id)?.engine, id);
    assert.ok(!JSON.stringify(products.view()).includes('test-credential'));
    const open = () =>
      openAgent(
        id,
        binary,
        subprocess,
        id === 'opencode' ? 'anthropic/' + model : model,
        18000,
        { chatMaxDurationMs: 18000, chatInterruptTimeoutMs: 3500 },
        new AbortController().signal,
        products.get(id).profile,
      );
    let thread;
    try {
      history.length = 0;
      thread = await open();
      assert.equal(history.length, 0);
      const measured = [];
      const send = (text, signal = new AbortController().signal) =>
        thread.send(text, signal, () => {}, undefined, usage => measured.push(usage.totalTokens));
      for (const msg of [marker, 'follow up']) assert.equal((await send(msg)).output, 'PONG OK');
      console.log(id, 'turn usage', measured);
      assert.deepEqual(measured, [20, 20]);
      assert.equal(history.length, 2);
      assert.ok(history.at(-1).includes(marker) && history.at(-1).includes('PONG OK'));
      console.log(id, 'continuation', history.length, 'model requests for two turns');
      stop = new AbortController();
      assert.equal((await send('HOLD-OPEN', stop.signal)).state, 'stopped');
      console.log(id, 'interrupted, needs reconnect', thread.closed);
      assert.equal(thread.closed, false);
      assert.equal((await send('AFTER-STOP')).output, 'PONG OK');
      assert.deepEqual(measured, [20, 20, 20]);
      change('changed');
      assert.equal(products.get(id), undefined);
      await assert.rejects(thread.validate());
      assert.ok(await thread.waitForClose());
      change('test-credential');
      await products.scan(profile, config);
      thread = await open();
      assert.equal((await send('independent group')).output, 'PONG OK');
      assert.ok(!history.at(-1).includes(marker));
      assert.ok(await thread.waitForClose());
      const runtime = {
        engine: id,
        profile: products.get(id).profile,
        entry: binary,
        source: 'local',
        model: id === 'opencode' ? 'anthropic/' + model : model,
      };
      await projectCase(runtime);
      await taskCase(runtime, resolve(process.argv[4]));
      if (process.argv.includes('--cycles')) {
        const baseline = history.length,
          listeners = process.listenerCount('exit');
        const times = [];
        for (let i = 0; i < 20; i++) {
          thread = await open();
          const started = Date.now();
          assert.ok(await thread.waitForClose());
          times.push(Date.now() - started);
        }
        assert.equal(history.length, baseline);
        assert.equal(process.listenerCount('exit'), listeners);
        console.log(id, '20 cold open/close cycles, zero extra requests, max exit (ms)', Math.max(...times));
      }
    } finally {
      if (thread) assert.ok(await thread.waitForClose());
    }
    history.length = 0;
    assert.ok(homes.every((h) => !fs.existsSync(h)));
    console.log(id, binary.version, 'PASS loopback');
  }
} finally {
  fs.rmSync(fixture, { recursive: true, force: true });
  server.closeAllConnections();
  server.close();
  await owner.dispose();
}

async function projectCase(runtime) {
  const dir = fs.mkdtempSync(resolve(process.env.TMPDIR, 'project-'));
  const file = dir + '/pagination.py',
    test = dir + '/test_pages.py';
  const tests =
    'import unittest\nfrom pagination import pages\nclass P(unittest.TestCase):\n' +
    [0, 10, 11, 30]
      .map((n) => '    def test_' + n + '(self): self.assertEqual(pages(' + n + ', 10), ' + Math.ceil(n / 10) + ')\n')
      .join('');
  const receipt = randomUUID();
  const check = () =>
    spawnSync('/usr/bin/python3', ['-B', '-m', 'unittest', '-v'], {
      cwd: dir,
      env: { HOME: dir, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 6000,
    });
  let chat;
  try {
    fs.writeFileSync(file, 'def pages(n, size): return n // size\n');
    fs.writeFileSync(test, tests);
    fs.writeFileSync(dir + '/receipt.txt', receipt);
    assert.match(check().stderr, /failures=1/);
    const project = { directory: dir, files: ['pagination.py', 'test_pages.py'], editable: 'pagination.py' };
    const signal = new AbortController().signal;
    chat = await openEngineThread(
      { ...runtime, project },
      subprocess,
      dir,
      runtime.model,
      18000,
      'workspace-write',
      {},
      signal,
    );
    const answer = await chat.send(
      'FIX-PAGINATION',
      signal,
      () => {},
      undefined,
      undefined,
      undefined,
      () => signal.throwIfAborted(),
    );
    assert.match(answer.output, /Adjusted pagination/);
    assert.ok(!history.at(-1).includes(receipt));
    // Only run the byte-for-byte expected fixture, never arbitrary model output.
    assert.equal(fs.readFileSync(file, 'utf8'), 'def pages(n, size): return (n + size - 1) // size\n');
    assert.equal(fs.readFileSync(test, 'utf8'), tests);
    assert.equal(fs.readFileSync(dir + '/receipt.txt', 'utf8'), receipt);
    const after = check();
    assert.equal(after.status, 0);
    assert.match(after.stderr, /Ran 4 tests/);
    console.log(runtime.engine, 'snapshot: 1 failing -> 4 passed, test and receipt intact');
  } finally {
    if (chat) assert.ok(await chat.waitForClose());
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function taskCase(runtime, profileDir) {
  const id = runtime.engine;
  const resolution = {
    profileDir,
    localPackageNames: ['@deepseek-ai/dsh-subagent-claude-code', '@deepseek-ai/dsh-subagent-acp'],
    entries: [{ name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.2', scope: 'installation' }],
  };
  const releases = [];
  const ctx = {
    get: (name) => (name === 'pluginPackages' ? { resolution } : subprocess),
    on: () => () => {},
    isolate() {
      return this;
    },
    provide(name, value) {
      this[name] = value;
    },
    effect(fn) {
      releases.push(fn());
    },
    plugin(module, config) {
      module.apply(this, module.Config ? module.Config(config) : config);
      return {
        await: async () => {},
        dispose: async () => {
          for (const f of releases) f?.();
        },
      };
    },
  };
  let official, bridge, diagnostic;
  const dispose = await mountOfficial(
    ctx,
    id,
    undefined,
    (b) => {
      official = b;
    },
    (d) => {
      diagnostic = d;
    },
    runtime,
  );
  assert.ok(official, 'not bound ' + JSON.stringify(diagnostic));
  const native = {
    registerProvider(p) {
      bridge = p;
      return () => {
        bridge = undefined;
      };
    },
    getProvider: () => bridge,
    startActivation: (spec) => bridge.start({ ...spec.request, signal: spec.signal }),
  };
  const controller = new AbortController();
  const kill = setTimeout(() => controller.abort(), 20000);
  let activation;
  try {
    const before = history.length;
    activation = await startBoundActivation(ctx, native, {
      operation: randomUUID(),
      parent: {},
      target: official.provider,
      directory: process.env.TMPDIR,
      text: 'independent task',
      signal: controller.signal,
      validate: async () => {},
      beforeStart: () => {},
    });
    const result = await activation.result;
    assert.equal(result.stopReason, 'completed', JSON.stringify(result).slice(0, 300));
    assert.ok(result.output.some((c) => c.text?.includes('PONG OK')));
    assert.equal(history.length, before + 1);
    assert.ok(!history.at(-1).includes(marker));
    console.log(id, 'official provider, local activation fixture PASS');
  } finally {
    clearTimeout(kill);
    await activation?.dispose();
    await dispose();
    for (let i = 0; i < 40 && homes.some((h) => fs.existsSync(h)); i++) await delay(100);
  }
}
