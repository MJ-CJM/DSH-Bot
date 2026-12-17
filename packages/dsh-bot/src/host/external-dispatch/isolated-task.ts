import type { SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess';
import { rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { OperationError } from '../common/operations.js';
import { assertBoundSpawn } from './bound-activation.js';
import { isolatedEnv, isolatedLaunch, prepareAgentHome } from './local-agent.js';
import { apiProfile } from './cli-profile.js';
import type { Runtime } from './runtime.js';

// A task never shares the main engine's process, environment or session. The native account may be shared.
export function spawnIsolatedTask(runtime: Runtime, spec: SubprocessSpawnSpec, service: SubprocessRuntime) {
  const { engine, entry, model } = runtime;
  if (
    (engine !== 'claude-code' && engine !== 'opencode') ||
    !model ||
    typeof entry === 'string' ||
    runtime.source !== 'local' ||
    !spec.cwd
  )
    throw new OperationError('approval-denied');
  const profile = runtime.profile ?? apiProfile(engine);
  const key = profile?.key?.();
  if (!profile?.valid() || (!key && !profile.authFile && !profile.database) || !entry.valid())
    throw new OperationError('conflict');
  const args = spec.argv.slice(1);
  if (engine === 'opencode') {
    if (spec.argv[0] !== entry.file || args.length !== 1 || args[0] !== 'acp') throw new OperationError('conflict');
  } else {
    if (
      !args.includes('--model') ||
      args[args.indexOf('--model') + 1] !== model ||
      args[args.indexOf('--permission-mode') + 1] !== 'dontAsk'
    )
      throw new OperationError('conflict');
    args.push('--tools', '', '--strict-mcp-config', '--setting-sources', '');
  }
  const home = assertBoundSpawn(engine, spec.cwd);
  try {
    const env = prepareAgentHome(home, engine, model, key, profile.authFile, profile.database);
    if (!entry.valid()) throw new OperationError('conflict');
    const child = service.spawn({
      ...spec,
      argv: [...isolatedLaunch(entry.file, home, profile.authFile, false, profile.database), ...args],
      cwd: join(home, 'chat'),
      env: isolatedEnv(env),
      stdio: { ...spec.stdio, stderr: 'pipe' },
    });
    child.stderr?.resume();
    const cleanup = async () => {
      if (await child.waitForExit(AbortSignal.timeout(10000))) await rm(home, { recursive: true, force: true });
    };
    void child.done.then(cleanup, cleanup).catch(() => {
      /* never remove the home of a live child */
    });
    return child;
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }
}
