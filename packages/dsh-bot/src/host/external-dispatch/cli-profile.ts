import type { Context } from '@deepseek-ai/cordis';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { digest } from '../common/operations.js';
import type { Executor } from '../../shared/external-dispatch.js';

// Only discover paths. Never evaluate a shell, npm shim or a profile script.
export async function cliSearchDirs() {
  const home = homedir();
  const bins = [join(home, '.local/bin'), join(home, '.opencode/bin'), '/opt/homebrew/bin', '/usr/local/bin'];
  const base = join(home, '.nvm/versions/node');
  for (const name of await readdir(base).catch(() => []))
    if (/^v\d+\.\d+\.\d+$/.test(name)) bins.push(join(base, name, 'bin'));
  return bins;
}

export async function findCli(ctx: Context, engine: Executor) {
  const names = engine === 'claude-code' ? ['claude'] : engine === 'opencode' ? ['opencode', 'opencode2'] : engine === 'antigravity' ? ['agy'] : engine === 'qwen-code' ? ['qwen'] : [];
  return findCliPath(ctx, names, await cliSearchDirs());
}

export async function findCliPath(ctx: Context, names: readonly string[], bins: readonly string[]) {
  const files = new Set<string>();
  for (const name of names) {
    const cli = await ctx
      .get('subprocess')
      ?.resolveExecutable?.(name)
      .catch(() => undefined);
    if (cli && isAbsolute(cli)) return cli;
    const candidates = await Promise.all(bins.map(async (dir) => {
      const file = join(dir, name);
      const info = await stat(file).catch(() => undefined);
      if (info?.isFile() && (info.mode & 0o111)) return realpath(file);
    }));
    for (const candidate of candidates) if (candidate) files.add(candidate);
  }
  if (files.size > 1) throw Error('ambiguous executable');
  return [...files][0];
}

export function validModel(id: Executor, m: unknown): m is string {
  return (
    typeof m === 'string' &&
    m.length <= 160 &&
    (id === 'opencode'
      ? /^[a-z0-9][a-z0-9_-]*\/[a-zA-Z0-9][a-zA-Z0-9._:/+-]*$/.test(m) && !m.includes('..')
      : id === 'antigravity'
        ? /^[a-z0-9][a-z0-9._-]{0,127}$/.test(m) && !m.includes('..')
        : /^(?:claude-[a-z0-9.-]+|opus|sonnet|haiku)(?:\[1m\])?$/.test(m))
  );
}
export function matchesClaude(requested: string, actual: string) {
  if (requested === actual) return true;
  const alias = /^(opus|sonnet|haiku)(\[1m\])?$/.exec(requested);
  return !!alias && actual.startsWith('claude-' + alias[1] + '-') && validModel('claude-code', actual);
}
function stamp(file: string) {
  try {
    const s = lstatSync(file, { bigint: true });
    if (
      !isAbsolute(file) ||
      realpathSync(file) !== file ||
      !s.isFile() ||
      s.nlink !== 1n ||
      s.uid !== BigInt(process.getuid?.() ?? -1) ||
      s.mode & 0o022n ||
      s.size > 1048576n
    )
      throw Error('unsafe profile');
    return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join('/');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw e;
  }
}

export type CliProfile = {
  auth: 'api' | 'cli';
  identity: string;
  valid: () => boolean;
  model?: string;
  authFile?: string;
  agyLogin?: true;
  database?: string;
  verify?: (signal: AbortSignal) => Promise<void>;
  key?: () => string | undefined;
};
export function credential(id: Executor) {
  return id === 'claude-code'
    ? process.env.DSH_BOT_CLAUDE_API_KEY
    : id === 'opencode'
      ? process.env.DSH_BOT_OPENCODE_ANTHROPIC_API_KEY
      : id === 'antigravity'
        ? process.env.DSH_BOT_ANTIGRAVITY_API_KEY
        : undefined;
}
const clean = (value: unknown) =>
  typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\r\n\0]/.test(value)
    ? value
    : undefined;
export function apiProfile(id: Executor): CliProfile | undefined {
  const key = () => clean(credential(id));
  if (!key()) return;
  const identity = digest([id, key()]);
  return { auth: 'api', identity, key, valid: () => identity === digest([id, key()]) };
}

// Import data only. Project files, custom endpoints, MCP, hooks, plugins and history
// never become part of the launch environment. An unsupported route must not be
// silently redirected to a different provider.
export function cliProfile(id: Executor): CliProfile {
  if (id === 'antigravity') {
    const readEnv = () => process.env;
    const checkOverrides = () => {
      const env = readEnv();
      for (const name of ['GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_BASE_URL']) {
        if (env[name]) throw Error('unsupported endpoint');
      }
    };
    checkOverrides();
    const snapshot = () => {
      const env = readEnv();
      return digest(['antigravity', env.GEMINI_API_KEY, env.GOOGLE_GEMINI_BASE_URL, env.GEMINI_API_BASE_URL]);
    };
    const identity = snapshot();
    const valid = () => {
      try {
        checkOverrides();
        return snapshot() === identity;
      } catch {
        return false;
      }
    };
    const key = () => (valid() ? clean(readEnv().GEMINI_API_KEY) : undefined);
    return { auth: 'cli', identity, key, valid };
  }
  if(id!=='claude-code'&&id!=='opencode')throw Error('Unsupported profile');
  const claude = id === 'claude-code';
  const paths = (): [string] | [string, string, string, string] => {
    const e = process.env,
      home = homedir();
    const data = join(e.XDG_DATA_HOME || join(home, '.local/share'), 'opencode');
    const db = e.OPENCODE_DB || 'opencode.db';
    return claude
      ? [join(e.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'settings.json')]
      : [
          e.OPENCODE_CONFIG ||
            join(
              e.OPENCODE_CONFIG_DIR || join(e.XDG_CONFIG_HOME || join(home, '.config'), 'opencode'),
              'opencode.json',
            ),
          join(data, 'auth.json'),
          join(e.XDG_STATE_HOME || join(home, '.local/state'), 'opencode/model.json'),
          isAbsolute(db) ? db : join(data, db),
        ];
  };
  const files = paths();
  if (!claude && !process.env.OPENCODE_CONFIG && existsSync(files[0] + 'c')) throw Error('unsupported jsonc override');
  const dbStamp = () => {
    const path = files[3];
    if (!path || !existsSync(path)) return '';
    const info = lstatSync(path, { bigint: true });
    if (
      !path.endsWith('.db') ||
      realpathSync(path) !== path ||
      !info.isFile() ||
      info.nlink !== 1n ||
      info.uid !== BigInt(process.getuid?.() ?? -1) ||
      info.mode & 0o022n
    )
      throw Error('unsafe CLI database');
    return [info.dev, info.ino].join('/');
  };
  const snapshot = () => {
    const e = process.env;
    return digest([
      paths(),
      files.slice(0, 3).map(stamp),
      dbStamp(),
      claude
        ? [
            e.ANTHROPIC_API_KEY,
            e.ANTHROPIC_MODEL,
            e.ANTHROPIC_BASE_URL,
            e.ANTHROPIC_AUTH_TOKEN,
            e.CLAUDE_CODE_USE_BEDROCK,
            e.CLAUDE_CODE_USE_VERTEX,
            e.CLAUDE_CODE_USE_FOUNDRY,
          ]
        : [e.OPENCODE_CONFIG_CONTENT, e.OPENCODE_AUTH_CONTENT],
    ]);
  };
  const identity = snapshot();
  const valid = () => {
    try {
      return snapshot() === identity;
    } catch {
      return false;
    }
  };
  const read = () => (stamp(files[0]) ? JSON.parse(readFileSync(files[0], 'utf8')) : {});
  const config = read();
  const e = process.env;
  const recent = files[2] && stamp(files[2]) ? JSON.parse(readFileSync(files[2], 'utf8')).recent?.[0] : undefined;
  const model = claude
    ? (config.env?.ANTHROPIC_MODEL ?? e.ANTHROPIC_MODEL ?? config.model)
    : (config.model ?? (recent ? recent.providerID + '/' + recent.modelID : undefined));
  if (model !== undefined && !validModel(id, model)) throw Error('unsupported model');
  if (claude) {
    for (const settings of [e, config.env ?? {}])
      for (const name of [
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_AUTH_TOKEN',
        'CLAUDE_CODE_USE_BEDROCK',
        'CLAUDE_CODE_USE_VERTEX',
        'CLAUDE_CODE_USE_FOUNDRY',
      ]) {
        if (settings[name]) throw Error('unsupported endpoint');
      }
    if (config.apiKeyHelper) throw Error('credential helper');
    const key = () => (valid() ? clean(read().env?.ANTHROPIC_API_KEY ?? process.env.ANTHROPIC_API_KEY) : undefined);
    return { auth: 'cli', model, identity, key, valid };
  }
  if (e.OPENCODE_CONFIG_CONTENT || e.OPENCODE_AUTH_CONTENT || (config.provider && Object.keys(config.provider).length))
    throw Error('unsupported provider override');
  if (dbStamp()) return { auth: 'cli', model, identity, database: files[3], valid };
  const authFile = files[1] && stamp(files[1]) ? files[1] : undefined;
  return { auth: 'cli', model, identity, authFile, valid };
}
