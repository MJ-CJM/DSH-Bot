import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { moduleManifestKey } from './manifest-path.mjs';
const root = new URL('../', import.meta.url), lib = new URL('lib/', root);
const libPath = fileURLToPath(lib);
const { version } = JSON.parse(await readFile(new URL('package.json', root)));
const entry = await readFile(new URL('index.js', lib), 'utf8');
assert.ok(entry.includes(`VERSION = '${version}'`), 'Bootstrap/manifest version mismatch');
assert.ok((await readFile(new URL('shared/version.js', lib), 'utf8')).includes(`'${version}'`));
// Bundle the SDK wire only; never resolve a transitive dependency from a user profile.
const transport = resolve(libPath, 'host/external-dispatch/wire.js');
const license = await readFile(new URL('../node_modules/@deepseek-ai/dsh-sdk-protocol/LICENSE', import.meta.url), 'utf8');
const bundled = await build({ entryPoints: [transport], bundle: true, platform: 'node', format: 'esm',
  write: false, metafile: true, banner: { js: '/*!\n' + license + '\n*/' } });
for (const out of Object.values(bundled.metafile.outputs))
  assert.ok(out.imports.every(dep => dep.path.startsWith('node:')), 'unexpected SDK runtime dependency');
await writeFile(transport, bundled.outputFiles[0].contents);
const files = {};
async function visit(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const path = resolve(dir, item.name);
    if (item.isDirectory()) await visit(path);
    else if (item.name.endsWith('.js') && item.name !== 'client.js') {
      const name = moduleManifestKey(libPath, path);
      if (name === 'index.js') continue;
      let source = await readFile(path, 'utf8');
      source += `\nexport const DSH_BOT_MODULE_VERSION = '${version}';\n`;
      await writeFile(path, source);
      files[name] = createHash('sha256').update(source).digest('hex');
    }
  }
}
await visit(libPath);
await writeFile(new URL('module-manifest.json', lib), `${JSON.stringify({ version, files }, null, 2)}\n`);
console.log(`Stamped ${Object.keys(files).length} Host modules (${version})`);
