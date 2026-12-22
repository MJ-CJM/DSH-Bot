import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/cordis-plugin-loader';
import type {} from '@deepseek-ai/dsh-config-editor';
import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../registry-config.js';
import type { EngineDirectory } from '../../shared/acp.js';
import { codexVersions, directEngineHost } from './local-program.js';
import { releases } from './products.js';

function target(ctx: Context) {
  const loader = ctx.get('loader'), editor = ctx.get('configEditor');
  if (typeof loader?.locate !== 'function' || typeof editor?.entries !== 'function') return;
  const id = loader.locate(ctx.fiber);
  if (!id) return;
  const entry = loader.resolve(id);
  const uid = entry.fiber?.uid;
  if (uid !== undefined && entry.options.name === 'dsh-botgroup' && editor.entries().includes(entry))
    return { editor, entry, uid };
}

export function localSupport(ctx: Context, enabled: boolean) {
  const packages = ctx.get('pluginPackages') as
    | { resolution?: { entries: { scope: string; name: string; version?: string }[] } }
    | undefined;
  const host = packages?.resolution?.entries.find(e =>
    e.scope === 'installation' && e.name === '@deepseek-ai/dsh-subagent')?.version;
  const platform = process.platform, arch = process.arch;
  const supported = platform === 'darwin' && arch === 'arm64';
  const compatible = directEngineHost(host);
  const subprocess = !!ctx.get('subprocess');
  return {
    enabled, platform, arch, host, supported, compatible, subprocess,
    available: enabled && supported && compatible && subprocess,
  };
}

export function engineEnvironment(ctx: Context, enabled: boolean) {
  return {
    ...localSupport(ctx, enabled), editable: !!target(ctx),
    versions: {
      codex: codexVersions, claude: [...releases['claude-code'].values()], opencode: [...releases.opencode.values()],
      antigravity: [...releases.antigravity.values()],
    },
  };
}

// Do not hot-apply unrelated configuration changes (especially paths and program identities).
export function onlyEngineSwitchChanged(previous: Config, next: Config) {
  const { externalDispatch: a, ...rest } = previous;
  const { externalDispatch: b, ...other } = next;
  return a.enabled !== b.enabled && isDeepStrictEqual(rest, other) &&
    isDeepStrictEqual({ ...a, enabled: b.enabled }, b);
}

type Problem = EngineDirectory['problem'];
export async function saveEngineSwitch(ctx: Context, expected: boolean,
  check: () => Problem, applied: () => boolean): Promise<Problem> {
  const scope = target(ctx);
  if (!scope) return 'editor';
  const { editor, entry, uid } = scope;
  const valid = () => {
    const current = target(ctx);
    return current?.entry === entry && current.uid === uid;
  };
  let reason: Problem;
  const stale = new Error('Engine setting changed');
  try {
    await editor.edit(entry, raw => {
      reason = check();
      if (reason || !valid()) throw stale;
      const settings = raw.externalDispatch === undefined ? {} : raw.externalDispatch;
      if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw stale;
      const prior = Reflect.get(settings, 'enabled');
      if ((prior === undefined ? false : prior) !== expected) throw stale;
      return { ...raw, externalDispatch: { ...settings, enabled: !expected } };
    });
  } catch (err) {
    return reason ?? (err === stale ? 'changed' : 'save');
  }
  return valid() && applied() ? undefined : 'apply';
}
