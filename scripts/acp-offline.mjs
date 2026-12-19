import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { resolve, join } from 'node:path';
import { chmodSync, copyFileSync, writeFileSync, realpathSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';

import { AcpDirectory } from '../packages/dsh-bot/lib/host/external-dispatch/acp-directory.js';
import { CodexRuntimeResolver } from '../packages/dsh-bot/lib/host/external-dispatch/runtime.js';
import { openEngineThread } from '../packages/dsh-bot/lib/host/external-dispatch/engine-thread.js';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const base = realpathSync(process.env.TMPDIR);
assert.ok(base.startsWith(realpathSync(process.env.DSH_HOME) + '/'));
const root = mkdtempSync(join(base, 'acp-test-'));
const executable = join(root, 'offline');
copyFileSync(resolve(process.argv[3]), executable);
chmodSync(executable, 0o700);
const require = createRequire(resolve(process.argv[2], 'package.json'));
const { Context } = await import(require.resolve('@deepseek-ai/cordis'));
const { LocalSubprocessRuntime } = await import(require.resolve('@deepseek-ai/dsh-subprocess-local'));
const ctx = new Context();
const owner = ctx.plugin(LocalSubprocessRuntime);
await owner.await();
const native = ctx.get('subprocess');
let launches = 0;
const subprocess = {
  spawn(options) {
    launches++;
    return native.spawn(options);
  },
  resolveExecutable: async (name) => {
    if (name === 'goose' || name === 'kimi-code') return executable;
    if (name === 'kimi') return undefined;
    return native.resolveExecutable(name);
  },
};
const ctrl = new AbortController();
const signal = ctrl.signal;
const mockCtx = {
  get: (name) =>
    name === 'pluginPackages'
      ? {
          resolution: {
            entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.2' }],
          },
        }
      : name === 'subprocess'
        ? subprocess
        : undefined,
};
const table = new Map(),
  preferences = new Map(), products = new Map();
const bots = {
  config: { externalDispatch: { enabled: true } },
  memoryOutlets: {
    kernel: {
      assertReadable() {},
      assertOwnership() {},
      domain: {
        table: (name) =>
          name === 'projections' ? {get:k=>products.get(k),put:(k,v)=>products.set(k,v),delete:k=>products.delete(k)} : name === 'acp_connections'
            ? {
                get: (k) => table.get(k),
                entries: () => table.entries(),
                put: (k, v) => table.set(k, v),
                delete: (k) => table.delete(k),
              }
            : preferences,
      },
    },
  },
};
const resolver = new CodexRuntimeResolver();
resolver.discover = async () => {};
const directory = new AcpDirectory(mockCtx, bots, resolver, signal, async () => {});
let thread;
process.env.DSH_ACP_SENTINEL = 'must-not-inherit';
const homeCount = () => readdirSync(base).filter((n) => n.startsWith('dsh-bot-agent-')).length;
const before = homeCount();
try {
  const spec = { path: executable, name: 'Offline', template: 'custom', args: [] };
  const duplicate = { op: 'probe', consent: true, spec };
  const search = await directory.request({ op: 'catalog' });
  assert.equal(search.detected.goose, executable);
  assert.equal(search.detected.kimi, executable);
  assert.equal(search.connections.length, 0);
  assert.equal(launches, 0);
  const common = { name: 'Goose', template: 'goose', args: ['acp'], path: executable };
  const invalid = await directory.request({ ...duplicate, spec: { ...common, args: ['--other'] } });
  assert.equal(invalid.problem, 'program');
  assert.equal(launches, 0);
  const connected = await directory.request({ ...duplicate, spec: common });
  const added = connected.connections[0];
  assert.equal(added.template, 'custom');
  assert.deepEqual(added.args, ['acp']);
  const tested = await directory.request({ op: 'trial', id: added.id, revision: added.revision, consent: true });
  assert.equal(tested.connections[0].state, 'ready');
  await directory.request({ op: 'remove', id: added.id, revision: tested.connections[0].revision });
  assert.equal(homeCount(), before);
  console.log('PASS catalog detection without launches, alias, fixed arguments and two-turn offline fixture');
  const bad = await directory.request({ ...duplicate, spec: { ...spec, args: ['--bad-version'] } });
  assert.equal(bad.problem, 'protocol');
  assert.equal(bad.connections.length, 0);
  const init = await directory.request({ ...duplicate, spec: { ...spec, args: ['--init-only'] } });
  const untested = init.connections[0];
  assert.equal(untested.state, 'pending');
  const failed = await directory.request({
    op: 'trial',
    consent: true,
    id: untested.id,
    revision: untested.revision,
  });
  assert.equal(failed.problem, 'trial');
  assert.equal(failed.connections[0].state, 'pending');
  await directory.request({ op: 'remove', id: untested.id, revision: untested.revision });
  const probe = await directory.request({ op: 'probe', consent: true, spec });
  assert.equal(probe.problem, undefined);
  const pending = probe.connections[0];
  assert.equal((await directory.request(duplicate)).problem, 'duplicate');
  assert.equal((await directory.request({ ...duplicate, spec: { ...spec, name: 'Codex' } })).problem, 'duplicate');
  assert.equal(pending.state, 'pending');
  await assert.rejects(directory.bind(pending.option));
  const trial = { op: 'trial', id: pending.id, revision: pending.revision, consent: true };
  const [first, second] = await Promise.all([directory.request(trial), directory.request(trial)]);
  assert.equal(first.problem, undefined);
  assert.equal(second.problem, 'changed');
  const ready = first.connections[0];
  assert.equal(ready.state, 'ready');
  await directory.bind(ready.option);
  const check = { op: 'testProfile', id: ready.id, revision: ready.revision, consent: true };
  assert.equal(ready.profileOnly, undefined);
  assert.equal((await directory.request(check)).connections[0].profileOnly, true);
  assert.equal((await directory.request(check)).problem, 'changed');
  assert.equal(directory.choices()[0].live, undefined);
  assert.equal(directory.canOfferProfile(resolver.products.get('acp', ready.option).acp), true);
  const initialCount = launches;
  for (let i = 0; i < 50; i++) {
    assert.equal((await directory.request({ op: 'list' })).connections[0].state, 'ready');
    assert.equal(directory.choices()[0].id, ready.id);
  }
  assert.equal(launches, initialCount);
  const runtime = resolver.products.get('acp', ready.option);
  assert.ok(runtime);
  assert.equal(resolver.products.supports('acp', 'group'), false);
  assert.equal(resolver.products.get('acp'), undefined);
  await assert.rejects(
    openEngineThread(runtime, subprocess, root, runtime.model, 5000, 'workspace-write', {}, signal),
  );
  const start = () =>
    openEngineThread(
      runtime,
      subprocess,
      root,
      runtime.model,
      5000,
      'read-only',
      { chatInterruptTimeoutMs: 500 },
      signal,
    );
  thread = await start();
  const send = (text, s = signal) => thread.send(text, s, () => {});
  const id = randomUUID();
  assert.equal((await send('Code: ' + id)).output, 'OK');
  assert.equal((await send('previous?')).output, id);
  const token = join(root, 'never-share.txt');
  writeFileSync(token, randomUUID());
  assert.equal((await send('read-check ' + token)).output, 'blocked');
  const cancel = new AbortController();
  const pendingTurn = send('wait-for-stop', cancel.signal);
  await wait(100);
  cancel.abort();
  assert.equal((await pendingTurn).state, 'stopped');
  assert.equal((await send('previous?')).output, id);
  assert.ok(await thread.waitForClose());
  for (let i = 0; i < 20; i++) {
    thread = await start();
    assert.equal((await send('previous?')).output, 'empty');
    assert.ok(await thread.waitForClose());
  }
  thread = await start();
  await assert.rejects(send('other-session'));
  assert.ok(thread.closed);
  assert.ok(await thread.waitForClose());
  thread = await start();
  const force = new AbortController();
  const stuck = send('wait-for-stop ignore-cancel', force.signal);
  await wait(100);
  force.abort();
  assert.equal((await stuck).state, 'stopped');
  assert.ok(thread.closed);
  assert.ok(await thread.waitForClose());
  chmodSync(executable, 0o600);
  assert.equal(resolver.products.get('acp', ready.option), undefined);
  await assert.rejects(directory.bind(ready.option));
  assert.equal(directory.choices()[0].state, 'changed');
  const disabled = await directory.request({ op: 'disable', id: ready.id, revision: ready.revision });
  assert.equal(disabled.connections[0].profileOnly, undefined);
  assert.equal(disabled.connections[0].state, 'disabled');
  const removed = await directory.request({ op: 'remove', id: ready.id, revision: disabled.connections[0].revision });
  assert.equal(removed.connections.length, 0);
  chmodSync(executable, 0o700);
  const next = await directory.request(duplicate);
  assert.notEqual(next.connections[0].id, ready.id);
  await assert.rejects(directory.bind(ready.option));
  await directory.request({ op: 'remove', id: next.connections[0].id, revision: next.connections[0].revision });
  assert.equal(homeCount(), before);
  console.log('PASS offline ACP, revision, identity, consent, cancel, 20 restarts, isolation and cleanup');
  if (process.argv[4]) {
    const spec = { name: 'Qwen Code', path: realpathSync(process.argv[4]), template: 'qwen', args: [] };
    const result = await directory.request({ op: 'probe', consent: true, spec });
    assert.equal(result.problem, undefined);
    const candidate = result.connections[0];
    assert.equal(candidate.state, 'auth');
    await assert.rejects(directory.bind(candidate.option));
    assert.equal(
      (await directory.request({ op: 'trial', consent: true, id: candidate.id, revision: candidate.revision }))
        .problem,
      'changed',
    );
    assert.equal(homeCount(), before);
    console.log('PASS pinned Qwen Code 0.29.8 offline initialize and shutdown only');
  }
} finally {
  ctrl.abort();
  await thread?.waitForClose();
  await directory.close();
  await owner.dispose();
  rmSync(root, { recursive: true, force: true });
}
