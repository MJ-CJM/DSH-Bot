import { build } from 'esbuild';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const dest = join(root, 'lib/computer');
await mkdir(join(dest, 'image'), { recursive: true });
const hashes = {};
for (const name of ['service', 'install', 'runner', 'manager']) {
  const entry = join(root, 'computer', `${name}.ts`);
  const key = `${(name === 'manager' ? '' : 'image/') + name}.mjs`;
  const outfile = join(dest, key);
  const result = await build({
    entryPoints: [entry],
    outfile,
    target: 'node22.19',
    platform: 'node',
    format: 'esm',
    bundle: true,
    minifySyntax: true,
    metafile: true,
    legalComments: 'eof',
    banner: {
      js: "import {createRequire as __createRequire} from 'node:module'; const require=__createRequire(import.meta.url);",
    },
  });
  const files = Object.keys(result.metafile.inputs);
  assert(!files.some(p => p.includes('testkit')), 'Testkit in production computer');
  hashes[key] = createHash('sha256')
    .update(await readFile(outfile))
    .digest('hex');
}
// The public LLM runtime resolves its own package version relative to import.meta.url.
const { name, version } = JSON.parse(
  await readFile(join(root, 'node_modules/@deepseek-ai/dsh-llm/package.json'), 'utf8')
);
const metadata = JSON.stringify({ name, version });
await writeFile(join(dest, 'image/llm.json'), metadata);
hashes['image/llm.json'] = createHash('sha256').update(metadata).digest('hex');
const recipe = await readFile(join(root, 'computer/Dockerfile'), 'utf8');
assert.match(
  recipe,
  /COPY --chmod=0444 llm\.json \/opt\/package\.json/,
  'Non-root service must be able to read metadata regardless of the installer umask'
);
await copyFile(join(root, 'computer/Dockerfile'), join(dest, 'image/Dockerfile'));
hashes['image/Dockerfile'] = createHash('sha256')
  .update(await readFile(join(dest, 'image/Dockerfile')))
  .digest('hex');
await writeFile(join(dest, 'manifest.json'), `${JSON.stringify(hashes, null, 2)}\n`);
