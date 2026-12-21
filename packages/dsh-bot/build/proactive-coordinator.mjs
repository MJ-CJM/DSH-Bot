import assert from 'node:assert/strict';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { readVerifiedCore, sha256 } from './verified-core.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(root, 'lib/proactive-coordinator');
const { vendor, revision, upstreamCore, verified } = await readVerifiedCore(resolve(root, 'coordinator'));
await mkdir(output, { recursive: true });
const options = {
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22.19',
  metafile: true,
  absWorkingDir: root,
};
const core = await build({
  ...options,
  // The barrel and Store/Effects imports must resolve to one copy of each module.
  plugins: [{
    name: 'verified-coordinator-core',
    setup(builder) {
      builder.onLoad({ filter: /[\\/]core[\\/]/ }, ({ path }) => {
        if (dirname(path) !== upstreamCore) return;
        const contents = verified.get(path);
        assert.ok(contents, `Unverified core import: ${path}`);
        verified.delete(path);
        return { contents, loader: 'ts', resolveDir: upstreamCore };
      });
    },
  }],
  stdin: {
    resolveDir: vendor,
    sourcefile: 'coordinator-core.ts',
    contents: [
      "export * from './src/core/index.ts'",
      "export { Store, SCHEMA_VERSION } from './src/app/store.ts'",
      "export { Effects } from './src/app/effects.ts'",
      "export { Outbox as DurableOutbox } from './src/app/outbox.ts'",
    ].join('\n'),
  },
  outfile: resolve(output, 'core.mjs'),
});
assert.equal(verified.size, 0, 'Bundle did not load the complete verified core');
const worker = await build({
  ...options,
  entryPoints: ['coordinator/main.ts'],
  external: ['./core.mjs'],
  outfile: resolve(output, 'main.mjs'),
});
for (const bundle of [core, worker]) {
  for (const { imports } of Object.values(bundle.metafile.outputs))
    for (const entry of imports) {
      assert.ok(
        entry.path.startsWith('node:') || entry.path === './core.mjs',
        `Unbundled coordinator import: ${entry.path}`,
      );
    }
}
for (const name of ['LICENSE', 'prompts', 'skills'])
  await cp(resolve(vendor, name), resolve(output, name), { recursive: true });
await writeFile(
  resolve(output, 'package.json'),
  '{"name":"dsh-superagent","private":true,"type":"module","license":"MIT"}\n',
);
const entryHashes = {};
for (const name of ['core.mjs', 'main.mjs'])
  entryHashes[name] = sha256(await readFile(resolve(output, name)));
await writeFile(
  resolve(output, 'provenance.json'),
  `${JSON.stringify({ revision, files: entryHashes }, null, 2)}\n`,
);
