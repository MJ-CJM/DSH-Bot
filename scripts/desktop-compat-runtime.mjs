// Run the packaged Host against either the signed macOS desktop or scripts/dsh.
// Every suite gets a private profile with a synthetic provider. Cold phases reuse
// the same profile and a new process. No daily patch, credentials or sessions.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, open, readFile, readdir, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { mockProfilePatch } from './deepening/mock-profile.mjs';
import { auditArtifact, auditInstalled } from './p34-artifact.mjs';

const suites = [
  'background-natural',
  'main-session-fresh',
  'delegate-continuation',
  'groups-model',
  'native-tools',
  'groups-natural',
  'groups-concurrent',
  'groups-workspace',
  'onboarding-native',
  'supergroup-runtime',
  'supergroup-promotion',
];
const selected = process.argv.slice(2);
assert.equal(selected.shift(), '--mock-only');
const cli = selected[0] === '--cli';
if (cli) selected.shift();
assert.ok(selected.every((name) => suites.includes(name)) && new Set(selected).size === selected.length);
const root = process.cwd(),
  dev = resolve(root, '.dsh-dev');
assert.equal(process.env.DSH_HOME, dev);
await mkdir(dev, { recursive: true });
assert.equal(await realpath(dev), dev);
const app = resolve(process.env.DSH_BOT_DESKTOP_APP ?? '/Applications/DeepSeek Harness.app');
const desktop = join(app, 'Contents/MacOS/DeepSeek Harness');
const executable = cli ? resolve(root, 'scripts/dsh') : desktop;
await stat(executable);
const version = cli
  ? execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim()
  : execFileSync(
      '/usr/bin/plutil',
      ['-extract', 'CFBundleShortVersionString', 'raw', join(app, 'Contents/Info.plist')],
      { encoding: 'utf8' }
    ).trim();
const profileName = cli ? 'compat' : 'desktop';
const src = resolve(process.env.HOME, '.dsh/profiles/desktop');
async function installedPackage() {
  const installed = JSON.parse(await readFile(join(src, 'package.json'), 'utf8')).dependencies['dsh-botgroup'];
  assert.ok(installed.startsWith('file:'));
  return resolve(src, installed.slice(5));
}
const artifact = resolve(process.env.DSH_BOT_ARTIFACT ?? (await installedPackage()));
const run = await mkdtemp(join(dev, 'desktop-compat-'));
console.log(run);
const audit = await auditArtifact(root, artifact, run);
const modules = join(run, 'node_modules');
if (cli) {
  // Resolve only the plugin's runtime dependencies. The CLI supplies its own
  // bundled services (including the version-matched subagent tools).
  const { dependencies } = JSON.parse(await readFile(join(audit.packedRoot, 'package.json'), 'utf8'));
  for (const name of Object.keys(dependencies)) {
    const target = await realpath(join(root, 'packages/dsh-bot/node_modules', name));
    await mkdir(resolve(modules, name, '..'), { recursive: true });
    await symlink(target, join(modules, name));
  }
} else {
  // APFS clone avoids sharing any mutable installed files with the daily profile.
  execFileSync('/bin/cp', ['-cR', join(src, 'node_modules'), modules]);
}
const metadata = {
  name: 'dsh-profile-desktop',
  private: true,
  dependencies: { 'dsh-botgroup': 'file:' + artifact },
  dsh: {
    profile: {
      bundles: [
        '@deepseek-ai/dsh-base',
        '@deepseek-ai/dsh-web-app',
        ...(cli ? [] : ['@deepseek-ai/dsh-desktop-host']),
        'dsh-botgroup',
      ],
    },
  },
};
const summary = {
  version,
  host: cli ? 'CLI' : 'Desktop',
  sha256: audit.sha256,
  files: audit.files.length,
  results: [],
};
for (const suite of selected.length ? selected : suites) {
  const dir = join(run, suite),
    home = join(dir, 'home'),
    profile = join(home, 'profiles', profileName);
  const installedRoot = join(profile, 'node_modules/dsh-botgroup');
  for (const folder of [profile, 'private', 'tmp', 'userData', 'agents', 'state', 'storage', 'sessions', 'bots'])
    await mkdir(resolve(dir, folder), { recursive: true });
  await writeFile(join(profile, 'package.json'), JSON.stringify(metadata));
  await writeFile(join(profile, 'cordis.yml'), '[]\n');
  const local = join(profile, 'node_modules');
  await mkdir(local);
  for (const entry of await readdir(modules))
    if (entry !== 'dsh-botgroup' && !entry.startsWith('.')) await symlink(join(modules, entry), join(local, entry));
  await cp(audit.packedRoot, installedRoot, { recursive: true });
  await auditInstalled(home, profileName, audit);
  const env = {
    PATH: process.env.PATH,
    HOME: join(dir, 'private'),
    CFFIXED_USER_HOME: join(dir, 'private'),
    TMPDIR: join(dir, 'tmp'),
    USER: 'synthetic',
    SHELL: '/bin/zsh',
    XDG_STATE_HOME: join(dir, 'state'),
    DSH_HOME: home,
    DSH_AGENTS_HOME: join(dir, 'agents'),
    DSH_TELEMETRY_DISABLED: '1',
    DP_MOCK_PORT: '0',
    DP_NETWORK_RECEIPT: join(dir, 'network-denials.jsonl'),
    LANG: 'en_US.UTF-8',
  };
  if (cli && process.env.DSH_BOT_DSH_BIN) env.DSH_BOT_DSH_BIN = process.env.DSH_BOT_DSH_BIN;
  const extra = ['- id: ui-cua', '  disabled: true'];
  if (suite === 'groups-workspace') extra.push('- id: dsh-bot', '  disabled: true');
  if (suite === 'groups-model')
    extra.push(
      '- id: agent-default-model',
      '  config:',
      '    provider: dp-b6b',
      '    model: fixture',
      '    reasoningEffort: high',
      '- id: permission',
      '  config:',
      '    defaultPreset: workspace-write',
      '    presets:',
      '      read-only:',
      '        sandbox: read-only',
      '        approval: ask',
      '      workspace-write:',
      '        sandbox: workspace-write',
      '        approval: ask'
    );
  const promotion = suite === 'supergroup-promotion';
  if (suite === 'supergroup-runtime' || promotion)
    extra.push(
      '- id: dsh-bot',
      '  config:',
      '    supergroup:',
      '      enabled: true',
      '      maxRequests: 24',
      '      timeoutMs: 90000',
      '      allowedBotIds: [sg-alpha, sg-beta, sg-gamma]'
    );
  const coldStart = ['groups-model', 'groups-concurrent', 'delegate-continuation', 'onboarding-native'].includes(suite);
  for (const phase of coldStart ? ['first', 'cold'] : ['first']) {
    const cold = phase === 'cold';
    const probe = resolve(root, 'packages/dsh-bot/tests', (promotion ? 'supergroup-runtime' : suite) + '-profile.mjs');
    const patch = mockProfilePatch(dir, probe, { outputDir: dir, installedRoot, phase: promotion ? 'promotion' : phase, cold }, extra);
    await writeFile(join(profile, 'cordis.patch.yml'), patch);
    const file = join(dir, (suite === 'delegate-continuation' ? phase + '-' : cold ? 'cold-' : '') + 'result.json');
    const log = await open(join(dir, phase + '.log'), 'wx', 0o600);
    const args = cli
      ? ['--profile', profileName, '--no-open', '--host', '127.0.0.1', '--port', '0']
      : ['--user-data-dir=' + join(dir, 'userData'), '--disable-background-networking'];
    const child = spawn(executable, args, { cwd: cli ? root : dir, env, stdio: ['ignore', log.fd, log.fd] });
    const done = new Promise((res) => child.once('close', res));
    let failedStart;
    child.once('error', (err) => {
      failedStart = err;
    });
    const stop = () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    };
    let interrupted = false;
    const cancel = () => {
      interrupted = true;
      stop();
    };
    process.once('SIGTERM', cancel);
    process.once('SIGINT', cancel);
    let result;
    try {
      await log.close();
      const deadline = Date.now() + 135000;
      while (
        !interrupted &&
        !failedStart &&
        Date.now() < deadline &&
        child.exitCode === null &&
        child.signalCode === null
      ) {
        result = await readFile(file, 'utf8')
          .then(JSON.parse)
          .catch(() => undefined);
        if (result) break;
        if (cold && suite === 'onboarding-native') {
          const failure = await readFile(join(dir, 'result.json'), 'utf8')
            .then(JSON.parse)
            .catch(() => undefined);
          if (failure?.status === 'FAIL') {
            result = failure;
            break;
          }
        }
        await delay(200);
      }
    } finally {
      process.off('SIGINT', cancel);
      process.off('SIGTERM', cancel);
      stop();
      await Promise.race([done, delay(8000, null, { ref: false })]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL');
        await done;
      }
    }
    if (interrupted) throw new Error('Regression interrupted');
    if (failedStart) throw failedStart;
    const status = result?.status === 'PASS' ? 'PASS' : 'FAIL';
    const checks = Object.fromEntries(
      Object.entries(result ?? {}).filter(([, v]) => typeof v === 'boolean' || typeof v === 'number')
    );
    console.log([suite, phase, status, result?.phase, result?.error?.slice(0, 240)].filter(Boolean).join(' '));
    summary.results.push({
      suite,
      phase,
      status,
      checks,
      error: result?.error ?? (result ? undefined : 'Missing receipt'),
    });
    await writeFile(join(run, 'summary.json'), JSON.stringify(summary, null, 2));
    if (status !== 'PASS') {
      process.exitCode = 1;
      break;
    }
  }
}
