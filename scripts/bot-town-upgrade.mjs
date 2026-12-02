// Verify upgrading from a baseline DSH-Bot tarball to the Bot & Group Town candidate preserves Bots & Groups.
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { auditArtifact, command, sha256 } from './p34-artifact.mjs';
import { scratch } from './proactive/worker.mjs';

async function hashFiles(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await hashFiles(full, base)));
    else out.push({ file: relative(base, full), sha256: sha256(await readFile(full)) });
  }
  return out;
}

const [oldPath, newPath] = process.argv.slice(2).map((p) => resolve(p));
assert.ok(oldPath && newPath, 'Usage: node scripts/bot-town-upgrade.mjs <old.tgz> <new.tgz>');

const dir = await scratch('bot-town-upgrade');
console.log(dir);
const fixture = resolve('packages/dsh-bot/tests/bot-town-profile.mjs');
const config = ['- id: dsh-bot', '  config:', '    seedExamples: true'];
let host;
try {
  const baselineDir = join(dir, 'baseline-unpacked');
  await mkdir(baselineDir, { recursive: true });
  assert.equal((await command('/usr/bin/tar', ['-xzf', oldPath, '-C', baselineDir])).code, 0);
  const oldPkg = JSON.parse(await readFile(join(baselineDir, 'package/package.json'), 'utf8'));
  const oldAudit = {
    name: oldPkg.name,
    version: oldPkg.version,
    sha256: sha256(await readFile(oldPath)),
    files: await hashFiles(join(baselineDir, 'package')),
  };

  host = await webHost(dir, 'bot-town-upgrade', oldPath, fixture, config, { artifactAudit: oldAudit });
  const env = host.env;
  await host.stop();
  host = undefined;

  const newAudit = await auditArtifact(process.cwd(), newPath, dir);
  const install = await command(resolve('scripts/dsh'), ['plugin', '--profile', 'b4-browser', 'add', newPath], { env });
  assert.equal(install.code, 0, install.output);
  assert.equal(sha256(await readFile(newPath)), newAudit.sha256);

  host = await webHost(dir, 'bot-town-upgrade', newPath, fixture, config, {
    preserveProfile: true,
    artifactAudit: newAudit,
  });
  assert.equal(host.requests(), 0);
  const report = JSON.parse(await readFile(join(dir, 'upgrade.json'), 'utf8'));
  assert.equal(report.status, 'PASS');
  console.log(JSON.stringify({ dir, fromVersion: oldPkg.version, toVersion: newAudit.version, ...report }, null, 2));
} finally {
  await host?.stop();
}
