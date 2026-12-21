import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Return the exact bytes that passed verification for esbuild to consume.
export async function readVerifiedCore(directory) {
  const vendor = resolve(directory, 'vendor');
  const pin = JSON.parse(await readFile(resolve(vendor, 'pin.json'), 'utf8'));
  for (const [file, digest] of Object.entries(pin.files)) {
    assert.ok(
      /^(?:LICENSE$|(?:src|prompts|skills)\/[\w./-]+$)/.test(file) &&
        !file.split('/').includes('..'),
    );
    assert.equal(
      sha256(await readFile(resolve(vendor, file))),
      digest,
      `Pinned upstream file changed: ${file}`,
    );
  }
  // Keep the upstream pin authoritative, including for the files we patch locally.
  const patches = JSON.parse(await readFile(resolve(directory, 'core-patches.json'), 'utf8'));
  assert.equal(patches.revision, pin.revision, 'Core patches target a different upstream revision');
  const sources = Object.keys(pin.files).filter(file => file.startsWith('src/core/')).sort();
  assert.ok(sources.includes('src/core/index.ts'), 'Missing pinned core entry');
  for (const file of Object.keys(patches.files)) {
    assert.ok(sources.includes(file), `Unpinned core patch: ${file}`);
    assert.notEqual(patches.files[file], pin.files[file], `Redundant core patch: ${file}`);
    assert.match(patches.files[file], /^[0-9a-f]{64}$/);
  }
  const upstreamCore = resolve(vendor, 'src/core');
  const localCore = resolve(directory, 'core');
  for (const directory of [upstreamCore, localCore]) {
    const files = await readdir(directory, { withFileTypes: true });
    assert.ok(files.every(file => file.isFile()), 'Expected regular core files');
    assert.deepEqual(files.map(file => `src/core/${file.name}`).sort(), sources, 'Core file set changed');
  }
  const verified = new Map();
  for (const file of sources) {
    const contents = await readFile(resolve(localCore, file.slice('src/core/'.length)));
    assert.equal(sha256(contents), patches.files[file] ?? pin.files[file], `Local core changed: ${file}`);
    verified.set(resolve(vendor, file), contents);
  }
  return { vendor, revision: pin.revision, upstreamCore, verified };
}
