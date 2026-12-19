import type { Context } from '@deepseek-ai/cordis';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { isolatedEnv } from './local-agent.js';
import type { LocalProgram } from './local-program.js';

// Only the official CLI checks its login. Never return the JSON or proxy its tokens.
export async function claudeStatus(ctx: Context, binary: LocalProgram, signal: AbortSignal) {
  const status = await cliStatus(ctx, binary, signal, 'claude');
  return status === 'signedIn' || status === 'api' ? 'unknown' : status;
}
export async function codexStatus(ctx: Context, binary: LocalProgram, signal: AbortSignal) {
  const status = await cliStatus(ctx, binary, signal, 'codex');
  return status === 'subscription' ? 'unknown' : status;
}
export async function antigravityStatus(ctx: Context, binary: LocalProgram, signal: AbortSignal) {
  const status = await cliStatus(ctx, binary, signal, 'antigravity');
  return status === 'subscription' || status === 'api' ? 'unknown' : status;
}
async function cliStatus(ctx: Context, binary: LocalProgram, signal: AbortSignal, kind: 'codex' | 'claude' | 'antigravity') {
  const service = ctx.get('subprocess');
  if (!service || !binary.valid() || signal.aborted) return 'unknown';
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'dsh-cli-status-')));
  let running = false;
  try {
    if (!binary.valid() || signal.aborted || /["\\\p{Cc}]/u.test(cwd)) return 'unknown';
    const profile =
      '(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath "' +
      cwd +
      '") (literal "/dev/null"))';
    const args =
      kind === 'codex' ? ['login', 'status'] : kind === 'antigravity' ? ['login', '--status'] : ['auth', 'status', '--json'];
    const child = service.spawn({
      cwd,
      argv: ['/usr/bin/sandbox-exec', '-p', profile, binary.file, ...args],
      env: isolatedEnv({
        HOME: homedir(),
        PATH: '/usr/bin:/bin',
        USER: process.env.USER,
        TMPDIR: cwd,
        ...(kind === 'codex'
          ? { CODEX_HOME: process.env.CODEX_HOME }
          : kind === 'claude'
            ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR }
            : {}),
        DISABLE_AUTOUPDATER: '1',
      }),
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 500,
    });
    running = true;
    let data = '';
    const read = (chunk: unknown) => {
      if (data.length <= 16384) data += String(chunk);
      if (data.length > 16384) child.terminate();
    };
    if (kind === 'codex' || kind === 'antigravity') child.stderr?.on('data', read);
    else child.stderr?.resume();
    child.stdout?.on('data', read);
    try {
      if (!(await child.waitForExit(AbortSignal.any([signal, AbortSignal.timeout(8000)])))) return 'unknown';
      running = false;
      if (!binary.valid() || signal.aborted) return 'unknown';
      if (data.length > 16384) return 'unknown';
      if (kind === 'codex') {
        if (/^Not logged in\b/im.test(data)) return 'signedOut';
        if (/^API key configured\b/im.test(data)) return 'api';
        if (/^Logged in\b/im.test(data)) return 'signedIn';
        return 'unknown';
      }
      if (kind === 'antigravity') {
        const { exitCode, signal: terminated } = await child.done;
        if (terminated || exitCode === null) return 'unknown';
        if (/\bnot (?:signed in|logged in|authenticated)\b/i.test(data)) return 'signedOut';
        if (exitCode === 0 && /^(?:signed in|logged in|authenticated)(?: as [^\r\n]+)?[.!]?$/i.test(data.trim())) return 'signedIn';
        return 'unknown';
      }
      const status = JSON.parse(data);
      if (status.loggedIn === false) return 'signedOut';
      if (status.loggedIn === true && status.authMethod === 'claude.ai') return 'subscription';
      return 'unknown';
    } finally {
      if (running) {
        child.terminate();
        running = !(await child.waitForExit(AbortSignal.timeout(3000)));
      }
    }
  } catch {
    return 'unknown';
  } finally {
    if (!running) await rm(cwd, { recursive: true, force: true });
  }
}

// OpenCode 2.5 maintains its own database. Only the pinned binary opens it.
// Account metadata stays inside Host, and no SQL, credentials or transcripts are copied.
export async function openCodeAccounts(ctx: Context, binary: LocalProgram, database: string, signal: AbortSignal) {
  const service = ctx.get('subprocess');
  if (!service || !binary.valid() || signal.aborted) throw Error('unavailable');
  const { isolatedLaunch, prepareAgentHome } = await import('./local-agent.js');
  const home = await realpath(await mkdtemp(join(tmpdir(), 'dsh-cli-accounts-')));
  let running = false;
  try {
    const env = prepareAgentHome(home, 'opencode', '', undefined, undefined, database);
    const child = service.spawn({
      cwd: join(home, 'chat'),
      argv: [
        ...isolatedLaunch(binary.file, home, undefined, true, database),
        'auth',
        'list',
        '--format',
        'json',
        '--standalone',
      ],
      env: isolatedEnv(env),
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: 500,
    });
    running = true;
    child.stderr?.resume();
    let data = '';
    child.stdout?.on('data', (chunk) => {
      if (data.length < 131072) data += String(chunk);
      if (data.length >= 131072) child.terminate();
    });
    try {
      if (!(await child.waitForExit(AbortSignal.any([signal, AbortSignal.timeout(8000)])))) throw Error('timeout');
      running = false;
      if (!binary.valid() || signal.aborted || (await child.done).exitCode !== 0) throw Error('account check failed');
      const accounts = JSON.parse(data);
      if (!Array.isArray(accounts)) throw Error('malformed CLI response');
      const ids = new Map<string, string>();
      for (const account of accounts) {
        const c = account.connections;
        if (
          typeof account.id === 'string' &&
          Array.isArray(c) &&
          c.length === 1 &&
          typeof c[0].id === 'string' &&
          c[0].id
        )
          ids.set(account.id, c[0].id);
      }
      return ids;
    } finally {
      if (running) {
        child.terminate();
        running = !(await child.waitForExit(AbortSignal.timeout(3000)));
      }
    }
  } finally {
    if (!running) await rm(home, { recursive: true, force: true });
  }
}
