import { spawnIsolatedTask } from './isolated-task.js';
import type { Runtime } from './runtime.js';
import { codexSandboxSpec, isolatedProviders } from './bound-activation.js';
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess';
import { load } from 'js-yaml';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, relative, isAbsolute, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Context } from '@deepseek-ai/cordis';
import type { SubagentProvider } from '@deepseek-ai/dsh-subagent';
import type { ConnectorDiagnostic, Executor } from '../../shared/external-dispatch.js';

// Verify both the published tarball and the self-contained provider entry.
// Pin each pair to its host release. Missing executors stay disabled.
interface Pin { integrity: string; sha256: string }
const legacyCodex = '68dfa5d64b3393bb722e4da1b39e68ddb2c5d22646f3d5b864d341aacf6afeb7';
const legacyClaude = '3deda238443f60d23dd997864f9068df6ba5bc5525523945147dd47092892ae1';
// Same provider bytes across releases. Keep the archive identity exact for each DSH version.
const codex03 = 'c956f2924a3389ad01fe8b04351f97c621762a7533a7a4b2f3fb302d9da38870';
export const codexCliVersion = '0.153.4';
const pins: Record<string, Partial<Record<Executor, Pin>>> = {
  '0.2.1-rc.2': {
    'claude-code': { sha256: legacyClaude, integrity: 'sha512-iyfQyKN+gM/gxS12uh904ddo7jbW7ezyerYWVStZf/bsLQ26hUwxf89sMv6sF1kuVTt+Zi9nOkjbA/tbM89nWA==' },
    codex: { sha256: legacyCodex, integrity: 'sha512-ajbb0gFeDwNHE4cqKlFxmP77xsm6XsG2L55YDHWTSZVTjK3t6iSlmpwLY2tI08F7hkez6jgv4MqkVswC6IAQXA==' },
  },
  '0.2.2-rc.5': {
    'claude-code': { sha256: legacyClaude, integrity: 'sha512-roTTie+mg8r1kauEc0TqqZLgbmoRkVe8SjFR33llesdlgJhO8rU7A2BE6SrTP4WPTX6wqi4aD2tAN8Kb6lY2rw==' },
    codex: { sha256: legacyCodex, integrity: 'sha512-QWjquz5ZIGv63xJ7mxP8LeqJ17Qc0zoe6fa7oTxmauH1wnpR7LUV+wVq8XCVQce59KaN/rdkEBzI3l44+LKgPA==' },
  },
  '0.3.0-rc.1': {
    codex: {
      sha256: codex03,
      integrity: 'sha512-0FPl2cQjPa715a+tzIbEDLi3FMK3IwQlkgVLU+dqfWEtBqBcfiePi7u/F+s542kcb3ruDe975grTS3ixj/75Jg==',
    },
  },
  '0.3.0-rc.4': {
    codex: { sha256: codex03, integrity: 'sha512-pRY8IuVNhvzdg8Tav1AkR/pjULUfp5KxkHyJZeHdXUTFQxP/Hp52Tpx/1Lhu/5MhEw+66i7fLzM1nZ6HwpTmMg==' },
  },
  '0.3.0-rc.2': {
    'claude-code': {sha256:'5ac99df9644bad5b08547b5283d665eeb1ff398e371572e19fbad8d7fb50f69b',integrity:'sha512-45oT3GJ7zZfDNbEUNppo7GBZypmIiyS0sVQ4gsXDNTCFg+HyrHOae1J3ThODzZNauVSIgTzA/GyFCXqwB7OFFQ=='},
    opencode: {sha256:'dcbe1c12ee3b4246b95813380fab72d5b041b4dab247deb89327822da5b94ebc',integrity:'sha512-8dSVFV6jrIyxHbQq67nsEU7ZoI1F1tatfcuEc7KFoOcGCckWRQPxbajsVavTffOmgrNd2WmdmAZjVXc5JvXn5A=='},
    codex: { sha256: codex03, integrity: 'sha512-IBdivO62Qqvb2LBnIwv9/YcqZ04U6VZkXZB0oj7lC6+fqzaFqC4uixcw1aXp9UzrjyvXcPp9rpDNAO2IMIV8tA==' },
  },
};
export const safeVersion = (v: unknown) => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v) && v.length < 48 ? v : undefined;
export const hasOfficialPin = (host: string | undefined, id: Executor) =>
  !!host && Object.hasOwn(pins, host) && !!pins[host]?.[id];

interface Resolution {
  profileDir?: string;
  localPackageNames: readonly string[];
  entries: readonly { name: string; version?: string; scope: string }[];
}
interface Lock { packages?: Record<string, { resolution?: { integrity?: string } }> }
export interface OfficialBinding { entry?: string; provider: SubagentProvider; generation: string; version: string; mode: string; model?: string }

export async function resolveOfficial(ctx: Context, id: Executor, diagnose?: (issue: ConnectorDiagnostic) => void) {
  const service = ctx.get('pluginPackages') as { resolution?: Resolution } | undefined;
  const resolution = service?.resolution;
  const name = `@deepseek-ai/dsh-subagent-${id==='codex'||id==='claude-code'?id:'acp'}`;
  const version = resolution?.entries.find(e => e.scope === 'installation' && e.name === '@deepseek-ai/dsh-subagent')?.version;
  const processService = ctx.get('subprocess');
  const info: ConnectorDiagnostic = { host: safeVersion(version), reason: 'host' };
  const report = (reason: ConnectorDiagnostic['reason']) => { info.reason = reason; diagnose?.({ ...info }); };
  report('host');
  if (!processService || !resolution?.profileDir || !version) return;
  report('missing');
  if (!resolution.localPackageNames.includes(name)) return;
  const directory = resolution.profileDir;
  const root = join(directory, 'node_modules', name);
  let rootReal: string;
  let manifest: { name?: unknown; version?: unknown; dependencies?: Record<string, unknown> };
  try {
    rootReal = await realpath(root);
    const location = relative(await realpath(join(directory, 'node_modules')), rootReal);
    if (isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`)) return report('entry');
    manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return report('missing');
    throw error;
  }
  info.extension = safeVersion(manifest.version);
  if (manifest.name !== name || manifest.version !== version) return report('version');
  const pin = Object.hasOwn(pins, version) && pins[version]?.[id];
  if (!pin) return report('unreviewed');
  report('integrity');
  const lock = load(await readFile(join(directory, 'pnpm-lock.yaml'), 'utf8')) as Lock;
  if (lock.packages?.[`${name}@${version}`]?.resolution?.integrity !== pin.integrity) return;
  report('entry');
  const entry = createRequire(join(directory, 'package.json')).resolve(name);
  if (await realpath(entry) !== join(rootReal, 'lib/index.js') ||
    createHash('sha256').update(await readFile(entry)).digest('hex') !== pin.sha256) return;
  if (id === 'codex' && pin.sha256 === codex03) {
    report('cli');
    const cliPath = createRequire(entry).resolve('@openai/codex/package.json');
    const cli = JSON.parse(await readFile(cliPath, 'utf8'));
    info.cli = safeVersion(cli.version);
    if (cli.name !== '@openai/codex' || cli.version !== codexCliVersion ||
        manifest.dependencies?.['@openai/codex'] !== codexCliVersion || cli.bin?.codex !== 'bin/codex.js') return report('cli');
  }
  return { entry, version, processService };
}

/** Only dispatch needs to load and register the extension. */
export async function mountOfficial(ctx: Context, id: Executor, model: string | undefined, publish: (value: OfficialBinding | undefined) => void,
  diagnose?: (issue: ConnectorDiagnostic) => void, runtime?: Runtime) {
  const source = await resolveOfficial(ctx,id,diagnose);
  if (!source) return;
  const { entry, version, processService } = source;
  diagnose?.({ host:version, extension:version, reason:'registration' });
  const isolated=version==='0.3.0-rc.2' && id!=='codex';
  if (isolated && (!runtime || runtime.engine!==id || typeof runtime.entry==='string' || !runtime.entry.valid())) return;
  if (isolated)model=runtime?.model;
  const extension = await import(pathToFileURL(entry).href);
  const mode = id === 'codex' ? 'never' : id==='claude-code'?'dontAsk':'reject';
  let child: ReturnType<Context['plugin']> | undefined;
  const scope = ctx.isolate('subagents');
  const fork = (id === 'codex' || isolated ? scope.isolate('subprocess') : scope).plugin({ name: `dsh-bot-bound-${id}`, apply(inner: Context) {
    if (id === 'codex') inner.provide('subprocess', {
      spawn: (spec: SubprocessSpawnSpec) => processService.spawn(codexSandboxSpec(spec)),
    });
    if(isolated && runtime)inner.provide('subprocess',{
      spawn:(spec:SubprocessSpawnSpec)=>spawnIsolatedTask(runtime,spec,processService),
    });
    let registering: Context | undefined;
    inner.provide('subagents', { registerProvider(provider: SubagentProvider) {
      const owner = registering;
      registering = undefined;
      if (!owner || provider.name !== id || provider.inheritsParentContext !== false || !provider.start || provider.prepareContinuable ||
          ('continuable' in provider && provider.continuable !== undefined && provider.continuable !== false))
        throw new Error('Unexpected external dispatch provider');
      return owner.effect(() => {
        if (isolated)isolatedProviders.add(provider);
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
    }, id==='opencode' && runtime && typeof runtime.entry!=='string' ?
      {providerName:id,command:runtime.entry.file,args:['acp'],permission:'reject',env:{}} :
      { providerName: id, permissionMode: mode, ...(model ? { model } : {}), env: {} });
  } });
  try { await fork.await(); await child?.await(); }
  catch (error) { await fork.dispose(); throw error; }
  return () => fork.dispose();
}
