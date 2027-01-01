// Cold upgrade and whole-profile restore. No real credentials or model endpoints.
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { auditArtifact, command, sha256 } from './p34-artifact.mjs';

const root = process.cwd(), home = resolve('.dsh-dev');
assert.equal(process.env.DSH_HOME, home);
assert.equal(process.argv.length, 4, 'Use scripts/v080-upgrade.mjs <published.tgz> <candidate.tgz>');
const [old, next] = await Promise.all(process.argv.slice(2).map(file => realpath(file)));
for (const file of [old, next]) assert.ok(file.startsWith(root + '/'));
// Pin each published baseline to its corresponding target. Never derive
// the expected candidate from the supplied filename or an unverified archive.
const releases = new Map([
  ['c89519c3bdfa73a29feb93990fa8164cd13616e3caab2d6077189c36105731c3', ['0.10.0', '0.10.1']],
  ['972dde00166e0e94682c05db1de5951840a27e8d394ba29ea3c70af144c1dbae', ['0.9.1', '0.10.0']],
  ['e35af4f8c03007057b73c1f012ac40a560ed27d172e0e5fc833e1276930f9d46', ['0.7.10', '0.8.0']],
  ['9d851953d1cfa5067b985e0f9f1d4eb2cc4bed298dbd6508fa5b7c95e1213bbd', ['0.9.0', '0.9.1']],
  ['24cee4907784a8375aa0c87011acabb589c678fc50130a70ee334f7b61573bef', ['0.8.2', '0.9.0']],
]);
const hash = sha256(await readFile(old));
const versions = releases.get(hash);
assert.ok(versions, 'Expected a pinned original release asset for the upgrade test');
const [previous, target] = versions;
const run = await mkdtemp(join(home, 'upgrade-080-'));
console.log(run);
const dir = join(run, 'profile'), backup = join(run, 'backup');
const artifact = await auditArtifact(root, next, run);
assert.equal(artifact.version, target);
const exec = async (file, args, options) => {
  const { code, output } = await command(file, args, options);
  assert.equal(code, 0, output);
  return output;
};
const at = (...parts) => join(dir, ...parts);
await mkdir(at('project'), { recursive: true });
await exec('cc', ['-O1', 'packages/dsh-bot/tests/fixtures/offline-acp.c', '-o', at('offline')], { env: { ...process.env, TMPDIR: dir } });
const baseline = { name: artifact.name, sha256: hash, files: [] };
await exec('/usr/bin/tar', ['-xzf', old, '-C', run]);
const extracted = join(run, 'package');
for (const entry of await readdir(extracted, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  assert.ok(entry.isFile());
  const path = join(entry.parentPath, entry.name);
  baseline.files.push({ file: relative(extracted, path), sha256: sha256(await readFile(path)) });
}
const fixture = resolve('packages/dsh-bot/tests/v080-upgrade-profile.mjs');
// 0.4.0-rc.1 correctly refuses the original 0.9.0 manifest. Seed and
// restore on its previous host, and open the upgraded copy on today's host.
const targetCli = process.env.DSH_BOT_DSH_BIN;
const baselineCli = process.env.DSH_BOT_BASELINE_DSH_BIN ?? targetCli;
function selectCli(cli) {
  if (cli) process.env.DSH_BOT_DSH_BIN = cli;
  else delete process.env.DSH_BOT_DSH_BIN;
}
async function boot(stage) {
  await writeFile(at('stage'), stage);
  const candidate = stage === 'upgrade' || stage === 'reopen';
  selectCli(candidate ? targetCli : baselineCli);
  const host = await webHost(dir, 'cold-upgrade', candidate ? next : old, fixture, [], {
    offline: true, preserveProfile: stage !== 'seed', artifactAudit: candidate ? artifact : baseline,
  });
  try {
    const report = JSON.parse(await readFile(at(stage + '.json')));
    assert.equal(report.status, 'PASS');
    console.log(stage, report);
    return host.env;
  } finally {
    await host.stop();
    // Each boot reuses this profile. Keep the completed Host receipt outside
    // it so the next boot or a full rollback cannot overwrite the evidence.
    const commands = JSON.parse(await readFile(at('commands.json'), 'utf8'));
    const last = commands.at(-1);
    assert.equal(last?.label, 'host');
    assert.equal(last.code, 0);
    assert.equal(last.signal, null);
    assert.equal(last.timedOut, false);
    await writeFile(join(run, stage + '-commands.json'), JSON.stringify(commands, null, 2), { flag: 'wx' });
  }
}
const env = await boot('seed');
selectCli(targetCli);
if (targetCli) env.DSH_BOT_DSH_BIN = targetCli;
else delete env.DSH_BOT_DSH_BIN;
const copy = { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true };
await cp(dir, backup, copy);
const profile = at('home', 'profiles', 'b4-browser');
await exec(resolve('scripts/dsh'), ['plugin', '--profile', 'b4-browser', 'add', next], { env });
const patch = join(profile, 'cordis.patch.yml');
await writeFile(patch, await readFile(patch, 'utf8') + '\n- id: dsh-bot\n  config:\n    externalDispatch:\n      enabled: true\n');
await boot('upgrade');
const fence = at('storage', 'dsh_bot_memory', 'layout', 'acp-fence.json');
assert.equal(JSON.parse(await readFile(fence)).record.acpVersion, 1);
await boot('reopen');
// Restore at the original absolute path, preserving the entire upgraded copy.
await rename(dir, join(run, 'upgraded'));
await cp(backup, dir, copy);
await assert.rejects(readFile(fence), { code: 'ENOENT' });
await boot('restore');
await writeFile(join(run, 'result.json'), JSON.stringify({ old: hash, candidate: artifact.sha256, status: 'PASS' }));
console.log(`PASS cold ${previous} → ${target} → ACP → restart → complete ${previous} restore`, artifact.sha256);
