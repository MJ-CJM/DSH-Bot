// A real, disposable Docker engine/installer with deterministic binary responses.
// The injected fetch and observer exist only in this test process. No private app
// credentials, external package registry, CLI binary download or desktop session.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { id, hash, managerInit } from '../lib/host/bot-computer/protocol.js';
import { computerDefaults } from '../lib/shared/computer.js';
import { Config } from '../lib/host/registry-config.js';

const root = resolve('.dsh-dev');
assert.equal(process.env.DSH_HOME, root);
assert.equal(await realpath(root), root);
const folder = await mkdtemp(join(root, 'pc-faults-'));
console.log(folder);
await cp(resolve('packages/dsh-bot/lib/computer'), folder, { recursive: true });
const outfile = join(folder, 'fixture.mjs');
await build({
  stdin: {
    resolveDir: resolve('packages/dsh-bot/computer'),
    contents:
      "export {Engine} from './engine.ts'; export {Jobs} from './jobs.ts'; export {prepareTools} from './packages.ts';",
  },
  platform: 'node',
  target: 'node22.19',
  format: 'esm',
  bundle: true,
  outfile,
  banner: {
    js: "import {createRequire as __createRequire} from 'node:module'; const require=__createRequire(import.meta.url);",
  },
});
const { Engine, Jobs, prepareTools } = await import(pathToFileURL(outfile));
const docker = (args) => execFileSync('docker', args, { encoding: 'utf8', timeout: 30000 }).trim();
const instance = id(),
  token = hash(id()),
  dir = join(folder, instance);
await mkdir(dir, { mode: 0o700 });
const label = 'io.dsh.bot-computer';
const filter = `label=${label}=${instance}`;
const resources = () => docker(['volume', 'ls', '-q', '--filter', filter]).split('\n').filter(Boolean).sort();
const cli = {
  count: Buffer.from('#!/bin/sh\nif test "$1" = "--version"; then echo count-v1;else echo 42;fi\n'),
  broken: Buffer.from('#!/bin/sh\nexit 1\n'),
  altered: Buffer.from('#!/bin/sh\necho untrusted\n'),
  offline: Buffer.from(''),
  cancel: Buffer.from(''),
  full: Buffer.from(`#!/bin/sh\necho full\nexit 0\n#${'x'.repeat(32 * 1024 * 1024)}`),
};
const description = Object.entries(cli).map(([name, bytes]) => ({
  name,
  url: `https://fixture.invalid/${name}`,
  sha256: hash(name === 'altered' ? 'different' : bytes),
}));
const settings = {
  ...computerDefaults,
  model: 'fixture',
  endpoint: 'https://fixture.invalid/model',
  toolsMiB: 32,
  steps: 1,
};
const { desktopMaxOutputTokens, presenceTimeoutMs, ...managerOptions } = Config({}).botComputer;
assert.equal(presenceTimeoutMs, 800);
assert.equal(desktopMaxOutputTokens, 8192);
const cfg = managerInit.parse({
  ...managerOptions,
  npmIndex: 'https://fixture.invalid',
  cli: description,
  instance,
  token,
  settings,
  protocol: 1,
  bot: { botId: 'fixture', botCreatedAt: 100 },
  startDelayMs: 0,
});
const engine = new Engine(cfg, dir);
const trace = { roles: [], faults: [], checks: [], sources: [] };
const launch = engine.launch.bind(engine);
engine.launch = async (role, key) => {
  const running = await launch(role, key);
  const [d] = JSON.parse(docker(['inspect', running.container]));
  const mounts = d.Mounts.filter((m) => m.Type !== 'tmpfs').map((m) => [m.Destination, m.RW]);
  assert.deepEqual(
    mounts,
    role === 'service' ? [['/vault', true]] : key ? [['/tools', role === 'install']] : []
  );
  assert.equal(d.Image, engine.image);
  assert.equal(d.HostConfig.NetworkMode, 'none');
  assert.equal(d.HostConfig.ReadonlyRootfs, true);
  const scratch = d.HostConfig.Tmpfs;
  assert.match(scratch['/tmp'], /(^|,)noexec(,|$)/);
  if (role === 'runner') {
    assert.match(scratch['/work'], /nosuid,nodev,exec/);
    assert.match(scratch['/work'], /mode=0700,uid=4102,gid=4102/);
    const size = (path) => Number(scratch[path].match(/size=(\d+)m/)[1]);
    assert.equal(size('/tmp') + size('/work'), Math.min(512, Math.floor(settings.memoryMiB / 2)));
  } else assert.equal(scratch['/work'], undefined);
  assert.deepEqual(
    d.HostConfig.CapDrop.map((x) => x.toLowerCase()),
    ['all']
  );
  assert.ok(d.HostConfig.SecurityOpt.some((v) => v.startsWith('no-new-privileges')));
  assert.doesNotMatch(d.Config.Env.join(' '), /TOKEN|CREDENTIAL|API_KEY|SECRET|DSH_HOME/i);
  assert.match(d.Config.User, /^410[012]:410[012]$/);
  trace.roles.push({
    role,
    container: d.Id,
    image: d.Image,
    user: d.Config.User,
    mounts,
    network: d.HostConfig.NetworkMode,
    readOnly: d.HostConfig.ReadonlyRootfs,
  });
  return running;
};
const plan = (name) => ({
  packages: [{ kind: 'cli', name }],
  reason: 'test',
  outputs: [],
  language: 'sh',
  script: 'count',
});
let unblock;
const started = new Promise((r) => {
  unblock = r;
});
const originalFetch = globalThis.fetch;
// Serve one synthetic tarball to real npm. A background update check must
// not outlive the installer and turn a successful lock into an AbortError.
const pkg = { name: 'fixture-only', version: '1.0.0' };
const tarball = `/${pkg.name}/-/${pkg.name}-${pkg.version}.tgz`;
await mkdir(join(folder, 'package'));
await writeFile(join(folder, 'package', 'package.json'), JSON.stringify(pkg));
const tgz = execFileSync('tar', ['-czf', '-', '-C', folder, 'package']);
const dist = {
  tarball: 'https://registry.npmjs.org' + tarball,
  integrity: 'sha512-' + createHash('sha512').update(tgz).digest('base64'),
};
const npmRequests = [];
let jobs;
globalThis.fetch = async (url, { signal }) => {
  const target = new URL(url);
  assert.equal(target.origin, 'https://fixture.invalid');
  const name = target.pathname.slice(1);
  if (name === 'npm' || name === pkg.name || target.pathname === tarball) {
    npmRequests.push(target.pathname);
    if (name === 'npm')
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      );
    if (target.pathname === tarball) return new Response(tgz);
    return Response.json({
      name: pkg.name,
      'dist-tags': { latest: pkg.version },
      versions: { [pkg.version]: { ...pkg, dist } },
    });
  }
  if (name === 'model')
    return Response.json({ choices: [{ message: { content: JSON.stringify(plan('count')) } }] });
  assert.ok(Object.hasOwn(cli, name));
  trace.sources.push(name);
  if (name === 'cancel') {
    unblock();
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    );
  }
  if (name === 'offline') throw new TypeError('fixture offline');
  return new Response(cli[name]);
};
try {
  await engine.prepare();
  jobs = await Jobs.open(engine);
  const npmPlan = { ...plan('count'), packages: [{ kind: 'npm', ...pkg }] };
  const npmTools = (tools, allowed) =>
    prepareTools(engine, npmPlan, tools, allowed, new AbortController().signal);
  const installed = await npmTools([], true);
  assert.equal(installed.versions, `${pkg.name}@${pkg.version}`);
  assert.equal((await npmTools([installed], false)).id, installed.id);
  assert.deepEqual(npmRequests, ['/' + pkg.name, tarball]);
  trace.checks.push('npm-no-self-update-and-offline-reuse');
  await engine.forgetCandidate(installed.id);
  console.log('PASS npm-offline-reuse');
  const provision = (name, allowed = true, signal = new AbortController().signal) =>
    prepareTools(engine, plan(name), jobs.index.tools, allowed, signal);
  const good = await provision('count');
  jobs.index.tools.push(good);
  trace.initial = good;
  const keep = resources();
  assert.equal(keep.length, 2);
  const fail = async (name, code, fn = () => provision(name)) => {
    await assert.rejects(fn, (e) => {
      assert.match(String(e), code);
      return true;
    });
    assert.deepEqual(resources(), keep);
    assert.deepEqual(jobs.index.tools, [good]);
    assert.equal(docker(['ps', '-aq', '--filter', filter, '--filter', `label=${label}.role=install`]), '');
    trace.faults.push(name);
    console.log('PASS', name);
  };
  await fail('policy', /installation-denied/, () => provision('broken', false));
  assert.deepEqual(trace.sources, ['count']);
  await fail('altered', /integrity/);
  await fail('offline', /computer-download/);
  assert.equal(trace.sources.filter((name) => name === 'offline').length, 2);
  await fail('broken', /install/);
  await fail('full', /budget/);
  const abort = new AbortController();
  const cancelled = fail('cancel', /Abort|cancel/, () => provision('cancel', true, abort.signal));
  await Promise.race([
    started,
    delay(10000, undefined, { ref: false }).then(() => {
      throw Error('installer did not contact proxy');
    }),
  ]);
  abort.abort();
  await cancelled;
  const before = trace.sources.length;
  assert.equal((await provision('count', false)).id, good.id);
  assert.equal(trace.sources.length, before);
  trace.checks.push('offline-verified-reuse');
  const run = async (expected) => {
    const key = id();
    const command = (action) => jobs.command(action, async () => assert.fail('Unexpected setting change'));
    await command({
      kind: 'submit',
      input: {
        title: 'test',
        role: '',
        expires: Date.now() + 30000,
        install: false,
        job: { id: key, prompt: 'use test CLI', files: [], expected },
      },
    });
    jobs.tick();
    await jobs.running.done;
    const data = (await command({ kind: 'status' })).jobs.find((j) => j.id === key);
    assert.equal(data.attempts[0].stdout.trim(), '42');
    assert.equal(data.attempts[0].tools, good.id);
    return data;
  };
  const mismatch = await run('41');
  assert.equal(mismatch.state, 'failed');
  assert.equal(mismatch.calls, 1);
  assert.equal(mismatch.issue, 'computer-verification');
  trace.checks.push('fixed-expected-value-and-one-step-budget');
  const ok = await run('42');
  assert.equal(ok.state, 'completed');
  trace.checks.push('executable-from-original-read-only-volume');
  trace.image = engine.image;
  trace.upgrades = [];
  const change = async (name) => {
    // Only alter the isolated copy. Invalidate the exact production hashes
    // to exercise the real build, restart and compatibility boundaries.
    await jobs.stopAll();
    const manifestPath = join(folder, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    const file = join(folder, 'image', name);
    await writeFile(file, '\n// Synthetic compatibility revision\n', { flag: 'a' });
    manifest[`image/${name}`] = hash(await readFile(file));
    await writeFile(manifestPath, JSON.stringify(manifest));
    const previous = engine.image;
    engine.config.engine = engine.engine;
    await engine.prepare();
    assert.notEqual(previous, engine.image);
    jobs = await Jobs.open(engine);
    trace.upgrades.push({ name, image: engine.image, runtime: engine.toolRuntime });
  };
  await change('runner.mjs');
  assert.equal(engine.toolRuntime, good.runtime);
  const countBefore = trace.sources.length;
  assert.equal((await provision('count', false)).id, good.id);
  assert.equal(trace.sources.length, countBefore);
  trace.checks.push('updated-runner-reused-tools-offline');
  await change('install.mjs');
  assert.notEqual(engine.toolRuntime, good.runtime);
  await fail('incompatible-denied', /installation-denied/, () => provision('count', false));
  await fail('incompatible-drift', /integrity/, () =>
    prepareTools(
      engine,
      plan('count'),
      [{ ...good, lock: hash('different-lock') }],
      true,
      new AbortController().signal
    )
  );
  const rebuilt = await provision('count');
  assert.notEqual(rebuilt.id, good.id);
  assert.equal(rebuilt.lock, good.lock);
  assert.equal(rebuilt.runtime, engine.toolRuntime);
  assert.ok(resources().includes(`dsh-bot-${instance}-${good.id}`));
  trace.checks.push('rebuilt-in-new-volume-with-same-lock');
  trace.success = true;
} finally {
  globalThis.fetch = originalFetch;
  await jobs?.stopAll();
  assert.equal(docker(['ps', '-aq', '--filter', filter]), '');
  for (const volume of resources()) {
    const prefix = `dsh-bot-${instance}-`;
    assert.ok(volume.startsWith(prefix));
    assert.equal(
      docker(['volume', 'inspect', '--format', '{{index .Labels "io.dsh.bot-computer.owner"}}', volume]),
      hash(token + volume.slice(prefix.length))
    );
    docker(['volume', 'rm', volume]);
  }
  await writeFile(join(folder, 'report.json'), `${JSON.stringify(trace, null, 2)}\n`);
}
console.log(trace.checks.join(', '));
