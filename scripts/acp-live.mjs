import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { resolve, join } from 'node:path';
import { realpathSync, mkdtempSync, readdirSync, writeFileSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { GroupEngines, engineKey } from '../packages/dsh-bot/lib/host/groups/engines.js';
import { digest } from '../packages/dsh-bot/lib/host/common/operations.js';
import { AcpDirectory } from '../packages/dsh-bot/lib/host/external-dispatch/acp-directory.js';
import { CodexRuntimeResolver } from '../packages/dsh-bot/lib/host/external-dispatch/runtime.js';
import { openEngineThread } from '../packages/dsh-bot/lib/host/external-dispatch/engine-thread.js';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const base = realpathSync(process.env.TMPDIR);
assert.ok(base.startsWith(realpathSync(process.env.DSH_HOME) + '/'));
const root = mkdtempSync(join(base, 'model-profile-'));
const require = createRequire(resolve(process.argv[2], 'package.json'));
const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
const { LocalSubprocessRuntime } = await import(require.resolve('@deepseek-ai/dsh-subprocess-local'));
const context = new Context();
const owner = context.plugin(LocalSubprocessRuntime);
await owner.await();
const subprocess = context.get('subprocess');
const tables = new Map();
const kernel = {
  assertOwnership() {},
  assertReadable() {},
  domain: {
    table(key) {
      if (!tables.has(key)) {
        const map = new Map();
        map.put = map.set;
        tables.set(key, map);
      }
      return tables.get(key);
    },
  },
};
const resolver = new CodexRuntimeResolver();
resolver.discover = async () => {};
const ctrl = new AbortController();
const { signal } = ctrl;
let starts = 0;
const runtime = {
  resolveExecutable: async (name) => (name === 'node' ? process.execPath : undefined),
  spawn(opts) {
    starts++;
    assert.equal(opts.env.LOCAL_MODEL_API_KEY, undefined);
    return subprocess.spawn(opts);
  },
};
const ctx = {
  get: (k) =>
    k === 'pluginPackages'
      ? {
          resolution: {
            entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.2' }],
          },
        }
      : k === 'subprocess'
        ? runtime
        : undefined,
};
const bots = {
  config: {
    memoryGrantTtlMs: 120000,
    externalDispatch: { enabled: true, chatTimeoutMs: 30000, acpProbeTimeoutMs: 20000 },
  },
  memoryOutlets: { kernel },
};
const dir = new AcpDirectory(ctx, bots, resolver, signal, async () => {});
let hold;
const calls = [];
const groupCalls = [];
async function checkGroup(option) {
  const binding = resolver.products.get('acp', option);
  const bot = { botId: 'test', botCreatedAt: 1 };
  const group = { id: 'group', createdAt: 1, membershipRevision: 1, state: 'ready' };
  const rootAgent = { session: {}, ctx: { get: (key) => key === 'workingDirectory' ? { get: () => root } : undefined } };
  const state = { startup: ctrl, roots: new Map([[group.id, { agent: rootAgent }]]),
    members: () => [{ id: 'member', enabled: true, bot }], record: () => group };
  const stored = kernel.domain.table('external_main_chats');
  stored.set(engineKey(bot), { id: 'private', bot, connectionId: binding.acp.record.id,
    engine: 'acp', source: 'local', runtimeFingerprint: option, accountBinding: digest([option, binding.model]) });
  // Real ACP process, adapter, group lifecycle and account proof. A separate test covers the DSH ledger.
  const flow = { kernel, draft: (_outlet, _owner, _child, _id, target, content) => {
    assert.equal(target.destination, binding.acp.record.id);
    return { binding: {}, content };
  }, checker: { grants: { issue: () => ({}) } }, admit: async () => 1,
    dispatch: async (_id, send) => send(), label: () => ({}), inherit: async () => {} };
  const registry = { ...bots, memoryOutlets: flow, botSnapshot: () => ({ updatedAt: 1, tools: { deny: [] } }) };
  const engines = new GroupEngines(ctx, registry, { runtime: resolver }, () => false);
  try {
    const route = engines.options(state, group)[0];
    assert.ok(route.scope && route.inherited && !route.writable);
    const check = await engines.inspect(state, group, route.scope);
    assert.equal(check.model, binding.model);
    const permission = { engine:'acp', scope: check.proof, memberId: 'member', instructions: false, write: false, once: false };
    const replies = [];
    for (const text of ['GROUP-ONLY-ONE', 'GROUP-ONLY-TWO']) {
      await engines.run(state, group, bot, permission, randomUUID(), text, signal, async (answer, thread, verify) => {
        await verify();
        assert.equal(answer, 'OK');
        replies.push(thread);
        return true;
      });
    }
    assert.equal(replies.length, 2);
    assert.equal(replies[0], replies[1]);
    const last = groupCalls.at(-1);
    assert.equal(last.model, binding.model);
    assert.match(last.text, /GROUP-ONLY-ONE/);
    assert.doesNotMatch(last.text, /token-XYZ|stop-marker/);
    await engines.invalidateConnection(binding.acp.record.id);
    console.log('PASS separate read-only group, account proof, continuity, no private marker, recycle', binding.acp.live.product);
  } finally {
    await engines.close();
    stored.delete(engineKey(bot));
  }
}
const key = randomUUID();
const server = createServer(async (req, res) => {
  assert.equal(req.url, '/v1/chat/completions');
  assert.equal(req.headers.authorization, 'Bearer ' + key);
  const parts = [];
  for await (const part of req) parts.push(part);
  const { model, messages, tools } = JSON.parse(Buffer.concat(parts));
  assert.equal(tools, undefined);
  const text = JSON.stringify(messages);
  const question = JSON.stringify(messages.at(-1));
  (question.includes('GROUP-ONLY-') ? groupCalls : calls).push({ model, text });
  if (question.includes('stop-marker')) {
    hold();
    return;
  }
  const code = text.match(/Code: ([\w-]+)/)?.[1];
  const content = question.includes('exact code')
    ? code
    : question.includes('ask about token') && text.includes('token-XYZ')
      ? 'XYZ'
      : 'OK';
  res
    .writeHead(200, { 'Content-Type': 'application/json' })
    .end(JSON.stringify({ choices: [{ message: { content }, finish_reason: 'stop' }] }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const profiles = [];
try {
  process.env.QWEN_HOME = root;
  const models = ['test-primary', 'test-alt'];
  const settings = {
    security: { auth: { selectedType: 'openai' } },
    model: { name: models[0] },
    modelProviders: {
      openai: models.map((id) => ({
        id,
        envKey: 'LOCAL_MODEL_API_KEY',
        baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      })),
    },
  };
  const spec = { template: 'qwen', name: 'Qwen Code', path: realpathSync(process.argv[3]), args: [] };
  const page = await dir.request({ op: 'probe', spec, consent: true });
  assert.equal(page.problem, undefined);
  const { id, revision, state } = page.connections[0];
  assert.equal(state, 'auth');
  const inspect = () => dir.request({ op: 'inspectProfile', id, revision });
  assert.equal((await inspect()).problem, 'config');
  writeFileSync(join(root, 'settings.json'), JSON.stringify(settings));
  delete process.env.LOCAL_MODEL_API_KEY;
  assert.equal((await inspect()).problem, 'variable');
  process.env.LOCAL_MODEL_API_KEY = key;
  const review = (await inspect()).review;
  assert.ok(review);
  const connect = (ticket) => dir.request({ op: 'connectProfile', id, revision, ticket, consent: true });
  process.env.LOCAL_MODEL_API_KEY = 'changed';
  assert.equal((await connect(review.ticket)).problem, 'changed');
  process.env.LOCAL_MODEL_API_KEY = key;
  assert.equal((await connect(review.ticket)).problem, 'changed');
  assert.equal(calls.length, 0);
  const ticket = (await inspect()).review.ticket;
  const [paired, again] = await Promise.all([connect(ticket), connect(ticket)]);
  assert.equal(paired.problem, undefined);
  assert.equal(again.problem, 'changed');
  assert.equal(calls.length, 2);
  assert.ok(!JSON.stringify(paired).includes(key));
  console.log('PASS profile, no disclosure, single use, one trial');
  for (const { option } of paired.connections[0].live.models) {
    await dir.bind(option);
    const r = resolver.products.get('acp', option);
    const t = await openEngineThread(
      r,
      runtime,
      root,
      r.model,
      30000,
      'read-only',
      { chatMaxDurationMs: 30000 },
      signal,
    );
    profiles.push(t);
  }
  const [a, b] = profiles;
  const send = (t, text, c = signal) => t.send(text, c, () => {});
  assert.equal((await send(a, 'remember token-XYZ')).output, 'OK');
  assert.equal((await send(a, 'ask about token')).output, 'XYZ');
  assert.equal((await send(b, 'ask about token')).output, 'OK');
  assert.deepEqual(
    calls.slice(2).map((x) => x.model),
    [models[0], models[0], models[1]],
  );
  const run = new AbortController();
  const arrived = new Promise((done) => {
    hold = done;
  });
  const pending = send(a, 'stop-marker', run.signal);
  await Promise.race([arrived, pending.then(() => assert.fail('pending ended'))]);
  run.abort();
  assert.equal((await pending).state, 'stopped');
  const previous = starts;
  assert.equal((await send(a, 'continue token-XYZ')).output, 'OK');
  assert.equal(starts, previous + 1);
  await checkGroup(paired.connections[0].live.models[1].option);
  assert.ok(!calls.at(-1).text.includes('stop-marker'));
  process.env.LOCAL_MODEL_API_KEY = 'changed';
  await assert.rejects(send(b, 'do not send'));
  assert.equal(calls.length, 7);
  const refreshed = await dir.request({ op: 'refresh' });
  assert.equal(refreshed.connections[0].state, 'auth');
  assert.equal(refreshed.connections[0].live, undefined);
  await assert.rejects(dir.bind(paired.connections[0].live.models[0].option));
  assert.equal(calls.length, 7);
  console.log('PASS real ACP CLI, model isolation, cancellation, clean restart, credential change');
  if (process.argv[4]) {
    process.env.LOCAL_MODEL_API_KEY = key;
    Object.assign(process.env, {
      GOOSE_PROVIDER: 'openai',
      GOOSE_MODEL: 'test-goose',
      OPENAI_HOST: 'http://127.0.0.1:' + server.address().port,
    });
    const picked = await dir.request({
      op: 'probe',
      spec: { template: 'goose', path: realpathSync(process.argv[4]), name: 'Goose', args: ['acp'] },
      consent: true,
    });
    assert.equal(picked.problem, undefined);
    const goose = picked.connections.find((c) => c.product === 'goose');
    assert.equal(goose.state, 'auth');
    const target = { id: goose.id, revision: goose.revision };
    const checked = await dir.request({ op: 'inspectProfile', ...target });
    assert.equal(checked.problem, undefined);
    const verified = await dir.request({
      op: 'connectProfile',
      ...target,
      ticket: checked.review.ticket,
      consent: true,
    });
    assert.equal(verified.problem, undefined);
    assert.equal(calls.length, 9);
    const reopened = new AcpDirectory(ctx, bots, new CodexRuntimeResolver(), signal, async () => {});
    assert.ok(reopened.choices().every((c) => !c.live && c.state === 'auth'));
    await reopened.close();
    const option = verified.connections.find((c) => c.product === 'goose').option;
    await dir.bind(option);
    const agent = resolver.products.get('acp', option);
    const t = await openEngineThread(
      agent,
      runtime,
      root,
      agent.model,
      30000,
      'read-only',
      { chatMaxDurationMs: 30000 },
      signal,
    );
    profiles.push(t);
    assert.equal((await send(t, 'remember token-XYZ')).output, 'OK');
    assert.equal((await send(t, 'ask about token')).output, 'XYZ');
    const ac = new AbortController();
    const at = new Promise((done) => {
      hold = done;
    });
    const stopped = send(t, 'stop-marker', ac.signal);
    await Promise.race([at, stopped.then(() => assert.fail('pending goose ended'))]);
    ac.abort();
    assert.equal((await stopped).state, 'stopped');
    assert.equal((await send(t, 'new question')).output, 'OK');
    assert.equal(calls.length, 13);
    assert.ok(!calls.at(-1).text.includes('stop-marker'));
    assert.ok(
      calls.slice(7).every((c) => c.model === 'test-goose' && !/working-directory|BEGIN HINTS/.test(c.text)),
    );
    await checkGroup(option);
    assert.equal(groupCalls.length, 4);
    const disabled = await dir.request({ op: 'disable', ...target });
    assert.equal(disabled.connections.find((c) => c.product === 'goose').state, 'disabled');
    await assert.rejects(dir.bind(option));
    assert.equal((await dir.request({ op: 'inspectProfile', ...target })).problem, 'changed');
    assert.equal(calls.length, 13);
    console.log(
      'PASS Goose verified binary, default model, one upstream per turn, no tools or title calls, stop and restart',
    );
  }
} finally {
  ctrl.abort();
  server.close();
  server.closeAllConnections();
  await Promise.all(profiles.map((t) => t.waitForClose()));
  await dir.close();
  await owner.dispose();
  rmSync(root, { recursive: true, force: true });
  assert.equal(readdirSync(base).filter((x) => x.startsWith('dsh-bot-agent-')).length, 0);
}
