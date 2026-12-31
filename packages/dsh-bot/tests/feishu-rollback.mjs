// Reopen the *synthetic* data made by feishu-runtime.mjs --desktop --computer
// with the previous, known-good package. No changes to the daily client.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, cp, mkdir, symlink, realpath, rename } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { mockProfilePatch } from '../../../scripts/deepening/mock-profile.mjs';

const home = resolve('.dsh-dev');
assert.equal(process.env.DSH_HOME, home);
assert.equal(await realpath(home), home);
const dir = await realpath(process.argv[2]);
const prior = await realpath(process.argv[3]);
assert.equal(dirname(dir), home);
assert.match(dir.slice(home.length + 1), /^client-[a-zA-Z0-9]+$/);
assert.ok(prior.startsWith(`${home}/`));
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
const report = await json(join(dir, 'report.json'));
assert.ok(report.success && report.pcResult?.stopped && report.checks.includes('unbind-no-fallback'));
assert.ok(report.hostExit?.code === 0 && report.hostExit.signal === null, 'Rollback requires a cleanly stopped fixture host');
const pkg = await json(join(prior, 'package.json'));
assert.equal(pkg.name, 'dsh-botgroup');
const name = `rollback-${randomUUID().slice(0, 8)}`;
// Open the candidate's isolated data, including its Bot directories and memory.
const sandboxHome = join(dir, 'home');
assert.equal(await realpath(sandboxHome), sandboxHome);
const profile = join(sandboxHome, 'profiles', name);
const modules = join(profile, 'node_modules');
const old = join(modules, 'dsh-botgroup');
await mkdir(modules, { recursive: true });
for (const asset of ['lib', 'package.json', 'assets', 'icon.svg', 'locale', 'cordis.patch.yml'])
  await cp(join(prior, asset), join(old, asset), { recursive: true });
await assert.rejects(readFile(join(old, 'lib/host/optional.js')), { code: 'ENOENT' });
for (const dep of Object.keys(pkg.dependencies)) {
  const dest = join(modules, dep);
  await mkdir(dirname(dest), { recursive: true });
  await symlink(await realpath(join('packages/dsh-bot/node_modules', dep)), dest);
}
const bots = async () =>
  Object.values((await json(join(dir, 'storage/dsh_bot.json'))).tables.bots)
    .map(({ id, createdAt, name }) => ({ id, createdAt, name }))
    .sort((a, b) => a.id.localeCompare(b.id));
const before = await bots();
assert.deepEqual(
  before.map((x) => x.id),
  ['alpha', 'beta']
);
const sum = async (file) =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
const sidecars = () =>
  Promise.all(['dsh_bot_computers', 'dsh_bot_feishu'].map((k) => sum(join(dir, 'storage', `${k}.json`))));
const digests = await sidecars();
await writeFile(
  join(profile, 'package.json'),
  JSON.stringify({
    name: `dsh-profile-${name}`,
    private: true,
    dependencies: { 'dsh-botgroup': `file:${old}` },
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-botgroup'] } },
  })
);
await writeFile(join(profile, 'cordis.yml'), '[]\n');
const probe = join(profile, 'probe.mjs');
await writeFile(
  probe,
  [
    "import assert from 'node:assert/strict';",
    "export const inject=['loader','llm','dshBots'];",
    'export function apply(ctx){ctx.effect(()=>{',
    'let live=true; void (async()=>{await ctx.loader.await();await ctx.dshBots.waitUntilReady();',
    'assert.deepEqual(ctx.llm.listProviders(),[]);',
    `for(const x of ${JSON.stringify(before)}){const bot=await ctx.dshBots.get(x.id);`,
    'assert.equal(bot.id,x.id);assert.equal(bot.name,x.name);assert.equal(bot.createdAt,x.createdAt)}',
    "if(live)console.log('ROLLBACK_OK')})().catch(()=>console.error('ROLLBACK_FAILED'));return()=>{live=false};",
    '});}',
  ].join('\n')
);
await writeFile(
  join(profile, 'cordis.patch.yml'),
  mockProfilePatch(dir, probe, { outputDir: dir }, ['- id: ui-cua', '  disabled: true'])
);
const permissions = `(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))(deny file-write* (subpath ${JSON.stringify(join(process.env.HOME, '.dsh'))}))`;
const child = spawn(
  '/usr/bin/sandbox-exec',
  ['-p', permissions, resolve('scripts/dsh'), '--profile', name, '--no-open', '--host', '127.0.0.1', '--port', '0'],
  {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH,
      DSH_HOME: sandboxHome,
      HOME: join(dir, 'private'),
      TMPDIR: join(dir, 'tmp'),
      USER: 'synthetic',
      DSH_TELEMETRY_DISABLED: '1',
      CFFIXED_USER_HOME: join(dir, 'private'),
      XDG_STATE_HOME: join(dir, 'state'),
      DSH_AGENTS_HOME: join(dir, 'agents'),
      LANG: 'en_US.UTF-8',
      SHELL: '/bin/zsh',
    },
  }
);
let logs = '',
  stoppingAt;
const timer = setTimeout(() => child.kill('SIGKILL'), 38000);
for (const stream of [child.stdout, child.stderr]) {
  stream.on('data', (chunk) => {
    logs += chunk;
    if (stoppingAt === undefined && /ROLLBACK_(OK|FAILED)/.test(logs)) {
      stoppingAt = performance.now();
      child.kill('SIGTERM');
    }
  });
}
const hostExit = await new Promise((resolve) =>
  child.once('close', (code, signal) => resolve({ code, signal }))
);
const shutdownMs = stoppingAt === undefined ? undefined : Math.round(performance.now() - stoppingAt);
clearTimeout(timer);
await rename(profile, join(dir, name));
if (!logs.includes('ROLLBACK_OK')) {
  await writeFile(join(dir, 'rollback.log'), logs.replace(/token=[^&\s"']+/g, '[redacted]'));
  throw Error('Old Host did not reopen both synthetic Bots');
}
assert.deepEqual(hostExit, { code: 0, signal: null }, 'Rollback host failed to stop cleanly');
assert.deepEqual(await bots(), before);
assert.deepEqual(await sidecars(), digests);
const result = {
  success: true,
  hostExit,
  shutdownMs,
  package: pkg.name,
  version: pkg.version,
  host: 'web',
  previousHost: await sum(join(prior, 'lib/index.js')),
  checks: ['old-plugin-native-get-cross-check', 'identities-unchanged', 'optional-domains-byte-identical'],
  bots: before,
  domains: digests,
};
await writeFile(join(dir, 'rollback.json'), `${JSON.stringify(result, null, 2)}\n`);
console.log(result.checks);
