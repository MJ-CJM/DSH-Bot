// Read-only release review. Never import the package or update the runtime trust list.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const name = '@deepseek-ai/dsh-subagent-codex';
const registry = 'https://registry.npmjs.org';
const versions = process.argv.slice(2);
assert.ok(versions.length && versions.every(v => /^\d+\.\d+\.\d+(-rc\.\d+)?$/.test(v)),
  'Usage: node scripts/inspect-codex-release.mjs 0.3.0-rc.1 0.3.0-rc.2');
for (const version of versions) {
  const dist = JSON.parse(execFileSync(resolve('scripts/pnpm'),
    ['view', name + '@' + version, 'dist', '--json', '--registry=' + registry], { encoding: 'utf8', timeout: 60000 }));
  assert.equal(dist.tarball, registry + '/' + name + '/-/dsh-subagent-codex-' + version + '.tgz');
  const archive = execFileSync('curl', ['-q', '--fail', '--silent', '--show-error', '--max-time', '45', dist.tarball],
    { maxBuffer: 16 * 1024 * 1024 });
  assert.equal('sha512-' + createHash('sha512').update(archive).digest('base64'), dist.integrity);
  const read = file => execFileSync('tar', ['-xOzf', '-', 'package/' + file],
    { input: archive, timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
  const manifest = JSON.parse(read('package.json').toString());
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, version);
  const sha256 = createHash('sha256').update(read('lib/index.js')).digest('hex');
  console.log(JSON.stringify({ version, integrity: dist.integrity, sha256, cli: manifest.dependencies?.['@openai/codex'] }));
}
