import { codexSandboxSpec } from './bound-activation.js';
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess';
import { load } from 'js-yaml';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type { SubagentProvider } from '@deepseek-ai/dsh-subagent';
import type { Executor } from '../../shared/external-dispatch.js';

// SHA-256 of the npm-published, self-contained provider entry in both supported releases.
const modules = {
  'claude-code': '3deda238443f60d23dd997864f9068df6ba5bc5525523945147dd47092892ae1',
  codex: '68dfa5d64b3393bb722e4da1b39e68ddb2c5d22646f3d5b864d341aacf6afeb7',
};
const integrity: Record<string, Record<Executor, string>> = {
  '0.2.1-rc.2': {
    'claude-code': 'sha512-iyfQyKN+gM/gxS12uh904ddo7jbW7ezyerYWVStZf/bsLQ26hUwxf89sMv6sF1kuVTt+Zi9nOkjbA/tbM89nWA==',
    codex: 'sha512-ajbb0gFeDwNHE4cqKlFxmP77xsm6XsG2L55YDHWTSZVTjK3t6iSlmpwLY2tI08F7hkez6jgv4MqkVswC6IAQXA==',
  },
  '0.2.2-rc.5': {
    'claude-code': 'sha512-roTTie+mg8r1kauEc0TqqZLgbmoRkVe8SjFR33llesdlgJhO8rU7A2BE6SrTP4WPTX6wqi4aD2tAN8Kb6lY2rw==',
    codex: 'sha512-QWjquz5ZIGv63xJ7mxP8LeqJ17Qc0zoe6fa7oTxmauH1wnpR7LUV+wVq8XCVQce59KaN/rdkEBzI3l44+LKgPA==',
  },
};

interface Resolution {
  profileDir?: string;
  localPackageNames: readonly string[];
  entries: readonly { name: string; version?: string; scope: string }[];
}
interface Lock { packages?: Record<string, { resolution?: { integrity?: string } }> }
export interface OfficialBinding { entry?: string; provider: SubagentProvider; generation: string; version: string; mode: string; model?: string }

/** Mount the public package in a child registration scope. Its subprocess service remains the host's. */
export async function mountOfficial(ctx: Context, id: Executor, model: string | undefined, publish: (value: OfficialBinding | undefined) => void) {
  const service = ctx.get('pluginPackages') as { resolution?: Resolution } | undefined;
  const resolution = service?.resolution;
  const name = '@deepseek-ai/dsh-subagent-' + id;
  const version = resolution?.entries.find(e => e.scope === 'installation' && e.name === '@deepseek-ai/dsh-subagent')?.version;
  const processService = ctx.get('subprocess');
  if (!processService || !resolution?.profileDir || !version || !integrity[version] || !resolution.localPackageNames.includes(name)) return;
  const directory = resolution.profileDir;
  const root = join(directory, 'node_modules', name);
  const location = relative(await realpath(join(directory, 'node_modules')), await realpath(root));
  if (isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) return;
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const lock = load(await readFile(join(directory, 'pnpm-lock.yaml'), 'utf8')) as Lock;
  if (manifest.name !== name || manifest.version !== version || lock.packages?.[name+'@'+version]?.resolution?.integrity !== integrity[version][id]) return;
  const entry = createRequire(join(directory, 'package.json')).resolve(name);
  if (await realpath(entry) !== await realpath(join(root, 'lib/index.js')) ||
    createHash('sha256').update(await readFile(entry)).digest('hex') !== modules[id]) return;
  const extension = await import(pathToFileURL(entry).href);
  const mode = id === 'codex' ? 'never' : 'dontAsk';
  let child: ReturnType<Context['plugin']> | undefined;
  const scope = ctx.isolate('subagents');
  const fork = (id === 'codex' ? scope.isolate('subprocess') : scope).plugin({ name: 'dsh-bot-bound-' + id, apply(inner: Context) {
    if (id === 'codex') inner.provide('subprocess', {
      spawn: (spec: SubprocessSpawnSpec) => processService.spawn(codexSandboxSpec(spec)),
    });
    let registering: Context | undefined;
    inner.provide('subagents', { registerProvider(provider: SubagentProvider) {
      const owner = registering;
      registering = undefined;
      if (!owner || provider.name !== id || provider.inheritsParentContext !== false || !provider.start || provider.prepareContinuable)
        throw new Error('Unexpected external dispatch provider');
      return owner.effect(() => {
        publish({ entry, provider, version, mode, model, generation: randomUUID() });
        return () => publish(undefined);
      });
    } });
    child = inner.plugin({
      name: extension.name, Config: extension.Config, inject: extension.inject,
      apply(owner: Context, config: unknown) {
        registering = owner;
        try {
          extension.apply(owner, config);
          if (registering) throw new Error('Official provider did not register');
        } finally { registering = undefined; }
      },
    }, { providerName: id, permissionMode: mode, ...(model ? { model } : {}), env: {} });
  } });
  try { await fork.await(); await child?.await(); }
  catch (error) { await fork.dispose(); throw error; }
  return () => fork.dispose();
}
