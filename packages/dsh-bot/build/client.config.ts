import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type Plugin } from 'esbuild';

// This build entry runs as native TypeScript in Node; retain bundler-mode types.
const { assertClientInput }: typeof import('./client-policy.js') =
  await import(new URL('./client-policy.ts', import.meta.url).href);
const { cssModules }: typeof import('./css-modules.js') =
  await import(new URL('./css-modules.ts', import.meta.url).href);
const { checkClientThemeTokens }: typeof import('./theme-tokens.js') =
  await import(new URL('./theme-tokens.ts', import.meta.url).href);
const { thirdPartyNotices }: typeof import('./third-party-notices.js') =
  await import(new URL('./third-party-notices.ts', import.meta.url).href);

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
await checkClientThemeTokens(packageRoot);
const outfile = resolve(packageRoot, 'lib/client.js');
const require = createRequire(import.meta.url);
const { name: packageName } = require('../package.json') as { name: string };
const schemaEntry = fileURLToPath(import.meta.resolve('@deepseek-ai/schemastery'));
// This public helper is stateless and has no runtime imports. The protocol root
// contains shared service state and is deliberately not an allowed dependency.
const surfaceEntry = await realpath(require.resolve('@deepseek-ai/dsh-session/surface'));
const bundledDependencies = new Set([
  surfaceEntry,
  await realpath(createRequire(surfaceEntry).resolve('@deepseek-ai/dsh-brand')),
  await realpath(resolve(dirname(surfaceEntry), 'types.js')),
  await realpath(resolve(dirname(surfaceEntry), 'known-event-types.js')),
  await realpath(require.resolve('@deepseek-ai/dsh-schedule/remote')),
  await realpath(require.resolve('@deepseek-ai/dsh-subagent/remote')),
  await realpath(require.resolve('@deepseek-ai/dsh-permission-presets/remote')),
  await realpath(require.resolve('@deepseek-ai/dsh-typert-protocol/remote-info')),
  // Independent Config validator (no shared resolver extensions); not a platform module.
  await realpath(schemaEntry),
  await realpath(createRequire(schemaEntry).resolve('@deepseek-ai/cosmokit')),
]);

/** Ship only the client `.ui` dictionary keys into lib/client.js while leaving
 * locale/*.json files on disk untouched for Host tools/config/meta reads. */
async function clientLocale(root: string): Promise<Plugin> {
  const localeDir = `${await realpath(resolve(root, 'locale'))}${sep}`;
  return {
    name: 'client-locale-ui-only',
    setup(builder) {
      builder.onLoad({ filter: /\.json$/ }, async (args) => {
        const canonical = await realpath(args.path);
        if (!canonical.startsWith(localeDir)) return null;
        const parsed = JSON.parse(await readFile(canonical, 'utf8')) as { ui?: unknown };
        if (!parsed || typeof parsed.ui !== 'object' || parsed.ui === null || Array.isArray(parsed.ui)) {
          throw new Error(`Client locale file is missing a ui dictionary: ${canonical}`);
        }
        return {
          contents: JSON.stringify({ ui: parsed.ui }),
          loader: 'json',
          watchFiles: [canonical],
        };
      });
    },
  };
}

// These are shared entries in the DSH 0.2.1-rc.2 browser module table.
// They must resolve through the factory's require, never a private copy.
const external = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-input-trigger/client',
  '@deepseek-ai/dsh-client-input-trigger/client',
];

const result = await build({
  absWorkingDir: packageRoot,
  entryPoints: ['src/client/index.tsx'],
  outfile,
  bundle: true,
  minify: true,
  charset: 'utf8',
  format: 'cjs',
  platform: 'browser',
  target: 'es2023',
  jsx: 'automatic',
  external,
  plugins: [cssModules(), await clientLocale(packageRoot)],
  metafile: true,
  write: false,
  // DSH's combo-map route reads the adjacent client.js.map on its first GET.
  sourcemap: 'linked',
  sourcesContent: true,
  // Full dependency license texts are distributed in THIRD_PARTY_NOTICES.txt.
  legalComments: 'none',
  banner: {
    js: `window.__ModuleLoader__.load({ id: ${JSON.stringify(packageName)}, factory(require) {\nvar module = { exports: {} }; var exports = module.exports;`,
  },
  footer: { js: 'return module.exports;\n} });' },
});

// Fail the build if a future import accidentally embeds a shared runtime,
// or leaves a require that the platform's injected module table cannot serve.
const canonicalInputs: string[] = [];
for (const input of Object.keys(result.metafile.inputs)) {
  const file = input.replace(/^component-css:/, '').replace(/\?inline$/, '');
  const canonical = await realpath(resolve(packageRoot, file));
  assertClientInput(canonical, packageRoot, bundledDependencies);
  canonicalInputs.push(canonical);
}
for (const output of Object.values(result.metafile.outputs)) {
  for (const dependency of output.imports) {
    if (!dependency.external || !external.includes(dependency.path)) {
      throw new Error(`Client bundle requests an unsupported module: ${dependency.path}`);
    }
  }
}

const artifact = result.outputFiles.find((file) => file.path === outfile);
if (!artifact?.text.startsWith('window.__ModuleLoader__.load(')) {
  throw new Error('Client build did not produce a DSH closure-factory artifact');
}
await mkdir(dirname(outfile), { recursive: true });
await writeFile(resolve(packageRoot, 'THIRD_PARTY_NOTICES.txt'), await thirdPartyNotices(canonicalInputs));
for (const file of result.outputFiles) {
  await writeFile(file.path, file.contents);
}
console.info(`Built ${outfile} (${artifact.contents.byteLength} bytes; platform modules external)`);
