import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { SubprocessHandle, SubprocessRuntime, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpDirectory } from '../src/host/external-dispatch/acp-directory.js';
import { apiProfile, cliProfile, findCli, validModel } from '../src/host/external-dispatch/cli-profile.js';
import * as cliStatus from '../src/host/external-dispatch/cli-status.js';
import { openAgent } from '../src/host/external-dispatch/local-agent.js';
import * as programs from '../src/host/external-dispatch/local-program.js';
import { ProductDirectory, releases } from '../src/host/external-dispatch/products.js';
import { DispatchProviders } from '../src/host/external-dispatch/providers.js';
import { CodexRuntimeResolver } from '../src/host/external-dispatch/runtime.js';
import * as settings from '../src/host/external-dispatch/settings.js';
import { engineStatusQuery } from '../src/host/external-dispatch/status-query.js';
import { Config } from '../src/host/registry-config.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { acpOperation, engineDirectory } from '../src/shared/acp.js';
import { addableCatalogIds, catalogName } from '../src/shared/acp-catalog.js';
import { directedTask } from '../src/shared/codex-chat-task.js';
import { executionAllowed, executorIds, executorList, executorNames, taskExecutorIds } from '../src/shared/external-dispatch.js';
import { explicitEngineTask } from '../src/shared/group-engine.js';

function fakeSubprocess(
  handler: (spec: SubprocessSpawnSpec) => { command: string; args: string[]; env?: NodeJS.ProcessEnv },
): { runtime: SubprocessRuntime; calls: SubprocessSpawnSpec[] } {
  const calls: SubprocessSpawnSpec[] = [];
  const runtime = {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      calls.push(spec);
      const { command, args, env } = handler(spec);
      const child = spawn(command, args, {
        cwd: spec.cwd,
        env: env ?? (spec.env as NodeJS.ProcessEnv),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const done = new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>((resolve) => {
        child.once('close', (exitCode, signal) => resolve({ exitCode, signal }));
      });
      return {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        done,
        terminate() {
          child.kill('SIGTERM');
        },
        async waitForExit(signal?: AbortSignal) {
          if (child.exitCode !== null || child.signalCode !== null) return true;
          return new Promise<boolean>((resolve) => {
            const onClose = () => {
              signal?.removeEventListener('abort', onAbort);
              resolve(true);
            };
            const onAbort = () => {
              child.off('close', onClose);
              resolve(false);
            };
            child.once('close', onClose);
            if (signal?.aborted) onAbort();
            else signal?.addEventListener('abort', onAbort, { once: true });
          });
        },
      } as unknown as SubprocessHandle;
    },
  } as unknown as SubprocessRuntime;
  return { runtime, calls };
}

function mockAcpServerScript(options: {
  agentName?: string;
  agentVersion?: string;
  authMethods?: { id: string; name: string }[];
  initialMode?: string;
  sessionMode?: string;
  omitModeConfig?: boolean;
  dropModeOnModelSet?: boolean;
  omitModeOnUpdate?: boolean;
  driftModeOnPrompt?: boolean;
  driftCurrentModeUpdateOnPrompt?: boolean;
  models?: string[];
  currentModel?: string;
  ignoreCancel?: boolean;
  noModeAck?: boolean;
  wrongSession?: boolean;
  oversized?: boolean;
  google?: boolean;
  refuseList?: boolean;
  effort?: boolean;
  ignoreEffort?: boolean;
  notice?: string;
}) {
  return `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const cfg = ${JSON.stringify({
    ...options,
    agentName: options.agentName ?? 'Antigravity ACP Server',
    agentVersion: options.agentVersion ?? '1.6.0',
    authMethods: options.authMethods ?? [
      { id: 'oauth-personal', name: 'Continue with Google' },
      { id: 'gemini-api-key', name: 'Gemini API key' },
    ],
    initialMode: options.initialMode ?? 'default',
    sessionMode: options.sessionMode ?? 'default',
    omitModeConfig: !!options.omitModeConfig,
    dropModeOnModelSet: !!options.dropModeOnModelSet,
    omitModeOnUpdate: !!options.omitModeOnUpdate,
    driftModeOnPrompt: !!options.driftModeOnPrompt,
    driftCurrentModeUpdateOnPrompt: !!options.driftCurrentModeUpdateOnPrompt,
    models: options.models ?? ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.1-pro'],
    currentModel: options.currentModel ?? 'gemini-3.1-pro',
  })};
let authenticated = false;
let effort = 'low';
let currentModel = cfg.currentModel;
let currentMode = cfg.initialMode;
let currentSessionMode = cfg.sessionMode;
let setModeCalled = false;
let pending;
const sessionId = 'agy-session-1';
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
function configOptions(includeMode = !cfg.omitModeConfig) {
  return [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: currentModel,
      options: cfg.models.map(v => ({ value: v, name: v })) },
    ...(cfg.effort ? [{ id: 'thought_level', type: 'select', name: 'Effort', currentValue: effort,
      options: ['low','high'].map(v => ({ value: v, name: v })) }] : []),
    ...(includeMode ? [{ id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: currentMode,
      options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }, { value: 'accept-edits', name: 'Accept edits' }] }] : []),
  ];
}
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
      agentInfo: { name: cfg.agentName, version: cfg.agentVersion },
      authMethods: cfg.authMethods,
    } });
  } else if (req.method === 'session/list') {
    if (!cfg.google || cfg.refuseList || process.env.GEMINI_API_KEY)
      return send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Authentication required' } });
    authenticated = true;
    send({ jsonrpc: '2.0', id: req.id, result: { sessions: [] } });
  } else if (req.method === 'authenticate') {
    if (cfg.google) process.exit(45);
    if (req.params?.methodId === 'gemini-api-key' && process.env.GEMINI_API_KEY) {
      authenticated = true;
      send({ jsonrpc: '2.0', id: req.id, result: {} });
    } else {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Authentication required' } });
    }
  } else if (req.method === 'session/new') {
    if (cfg.refuseList) process.exit(46);
    if (!authenticated) {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Authentication required' } });
      return;
    }
    send({ jsonrpc: '2.0', id: req.id, result: {
      sessionId,
      ...(cfg.effort ? { models: { availableModels: [
        { modelId: 'gemini-4-neon-high' }, { modelId: 'not-announced-high' }, { modelId: 'gemini-4-neon-invalid' },
      ] } } : {}),
      modes: { currentModeId: currentSessionMode, availableModes: [{ id: 'default', name: 'Default' }, { id: 'accept-edits', name: 'Accept edits' }] },
      configOptions: configOptions(),
    } });
  } else if (req.method === 'session/set_mode') {
    setModeCalled = true;
    currentSessionMode = req.params?.modeId;
    if (!cfg.noModeAck) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: currentSessionMode } } });
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/set_config_option') {
    if (req.params?.configId === 'model') currentModel = req.params.value;
    if (req.params?.configId === 'thought_level' && !cfg.ignoreEffort) effort = req.params.value;
    if (req.params?.configId === 'mode') currentMode = req.params.value;
    const includeMode = !(cfg.dropModeOnModelSet && req.params?.configId === 'model');
    send({ jsonrpc: '2.0', id: req.id, result: { configOptions: configOptions(includeMode) } });
  } else if (req.method === 'session/prompt') {
    if (req.params.prompt[0].text === 'hold') { pending = req.id; return; }
    if (cfg.oversized) process.stdout.write('x'.repeat(2 * 1024 * 1024 + 1));
    if (cfg.wrongSession) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'another', update: { sessionUpdate: 'current_mode_update', currentModeId: 'default' } } });
    if (cfg.driftModeOnPrompt) {
      currentMode = 'auto';
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: configOptions() } } });
    }
    if (cfg.omitModeOnUpdate) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: configOptions(false) } } });
    }
    if (cfg.driftCurrentModeUpdateOnPrompt) {
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'current_mode_update', currentModeId: 'accept-edits' } } });
    }
    const text = req.params?.prompt?.[0]?.text ?? '';
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 120, size: 1048576 } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: cfg.notice ?? 'agy:' + currentModel + ':' + setModeCalled + ':' + text } } } });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn', usage: { totalTokens: 15, inputTokens: 10, outputTokens: 5 } } });
  } else if (req.method === 'session/cancel') {
    if ('id' in req || req.params.sessionId !== sessionId || pending === undefined) process.exit(22);
    if (!cfg.ignoreCancel) send({ jsonrpc: '2.0', id: pending, result: { stopReason: 'cancelled' } });
  }
});
rl.on('close', () => process.exit(0));
`;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Antigravity engine contracts, scope separation & profiles', () => {
  it('keeps antigravity chat-only without exposing dead one-off dispatch or intercepting ordinary prompts', () => {
    expect(executorIds).toContain('antigravity');
    expect(taskExecutorIds).not.toContain('antigravity');
    expect(executorNames.antigravity).toBe('Antigravity');
    expect(addableCatalogIds).not.toContain('antigravity');
    expect(catalogName('antigravity')).toBe('Antigravity · ACP');
    expect(executorList.safeParse(['antigravity']).success).toBe(false);
    expect(executionAllowed({ allowedExecutors: [] }, { executor: 'antigravity', chatId: 'c1' })).toBe(true);
    expect(executionAllowed({ allowedExecutors: ['antigravity'] as never }, { executor: 'antigravity' })).toBe(false);
    // Ordinary messages mentioning Antigravity must NOT be intercepted as one-off delegated tasks.
    expect(directedTask({ source: { kind: 'user' }, content: [{ type: 'text', text: '让 Antigravity 核对' }] })).toBeUndefined();
    expect(directedTask({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Ask Antigravity to review' }] })).toBeUndefined();
    expect(explicitEngineTask('@研究员 让 Antigravity 核对')).toBeUndefined();
    // Main-chat status queries still recognize Antigravity.
    expect(
      engineStatusQuery({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Antigravity 主聊状态如何？' }] }),
    ).toMatchObject({ engine: 'antigravity', scope: 'chat' });
    expect(acpOperation.safeParse({ op: 'checkLogin', engine: 'antigravity' }).success).toBe(true);
    expect(
      engineDirectory.safeParse({
        kind: 'engines',
        available: true,
        builtins: [{ engine: 'antigravity', status: 'identity', login: 'signedIn', version: '1.6.0', users: [] }],
        connections: [],
      }).success,
    ).toBe(true);
    const cfg = Config({
      externalDispatch: {
        ...Config({}).externalDispatch,
        enabled: true,
        agents: [{ id: 'antigravity', enabled: true, auth: 'cli', model: 'gemini-4-neon' }],
      },
    });
    expect(cfg.externalDispatch.agents?.[0]).toMatchObject({ id: 'antigravity', model: 'gemini-4-neon' });
  });

  it('does not expose antigravity in DispatchProviders one-off connections even after ProductDirectory discovery', async () => {
    const providers = new DispatchProviders(() => undefined);
    const ctx = {
      get: (name: string) =>
        name === 'pluginPackages'
          ? { resolution: { entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.4' }] } }
          : undefined,
    } as unknown as Context;
    vi.spyOn(programs, 'verifyProgram').mockResolvedValue({
      file: '/opt/agy',
      version: '1.6.0',
      stamp: 'fixed',
      valid: () => true,
    });
    const config = Config({
      externalDispatch: {
        ...Config({}).externalDispatch,
        enabled: false,
        agents: [{ id: 'antigravity', enabled: true, auth: 'cli', path: '/opt/agy' }],
      },
    }).externalDispatch;
    await providers.runtime.products.scan(ctx, config);
    expect(providers.runtime.products.has('antigravity')).toBe(true);
    expect(providers.list().map((c) => c.executor as string)).not.toContain('antigravity');
  });

  it('validates Antigravity models, resolves agy binary, and guards API credentials without leaking secrets', async () => {
    expect(validModel('antigravity', 'gemini-4-neon')).toBe(true);
    expect(validModel('antigravity', 'gemini-3.1-pro')).toBe(true);
    expect(validModel('antigravity', 'bad/../model')).toBe(false);
    expect(validModel('antigravity', 'provider/model')).toBe(false);

    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-secret-value');
    vi.stubEnv('DSH_BOT_ANTIGRAVITY_API_KEY', 'test-dedicated-secret-value');
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', '');
    vi.stubEnv('GEMINI_API_BASE_URL', '');

    const cli = cliProfile('antigravity');
    const api = apiProfile('antigravity');
    expect(cli.auth).toBe('cli');
    expect(cli.key?.()).toBe('test-gemini-secret-value');
    expect(JSON.stringify(cli)).not.toContain('test-gemini-secret-value');
    expect(api?.auth).toBe('api');
    expect(api?.key?.()).toBe('test-dedicated-secret-value');
    expect(JSON.stringify(api)).not.toContain('test-dedicated-secret-value');

    vi.stubEnv('GEMINI_API_KEY', 'rotated-key');
    expect(cli.valid()).toBe(false);
    expect(cli.key?.()).toBeUndefined();

    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://untrusted.invalid');
    expect(() => cliProfile('antigravity')).toThrow('unsupported endpoint');

    const resolveExecutable = vi.fn(async (name: string) => (name === 'agy' ? '/opt/test/agy' : undefined));
    const ctx = { get: () => ({ resolveExecutable }) } as unknown as Context;
    expect(await findCli(ctx, 'antigravity')).toBe('/opt/test/agy');
    expect(resolveExecutable).toHaveBeenCalledWith('agy');
  });

  it('requires positive sign-in output in antigravityStatus instead of trusting exit code 0 alone', async () => {
    const binary: programs.LocalProgram = { file: '/opt/agy', version: '1.6.0', stamp: 'fixed', valid: () => true };
    const runStatus = async (stdout: string, stderr: string, code: number) => {
      const { runtime } = fakeSubprocess((spec) => {
        expect(spec.argv[0]).toBe('/usr/bin/sandbox-exec');
        expect(spec.argv.slice(3)).toEqual(['/opt/agy', 'login', '--status']);
        return {
          command: process.execPath,
          args: [
            '-e',
            `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); process.exit(${code});`,
          ],
          env: { PATH: process.env.PATH },
        };
      });
      const ctx = { get: (name: string) => (name === 'subprocess' ? runtime : undefined) } as unknown as Context;
      return cliStatus.antigravityStatus(ctx, binary, new AbortController().signal);
    };

    expect(await runStatus('', '', 0)).toBe('unknown');
    expect(await runStatus('Usage: agy login\n', '', 0)).toBe('unknown');
    expect(await runStatus('Not signed in\n', '', 0)).toBe('signedOut');
    expect(await runStatus('', "Error: not signed in; run 'agy login' to sign in\n", 1)).toBe('signedOut');
    expect(await runStatus('Not authenticated\n', '', 0)).toBe('signedOut');
    expect(await runStatus('', 'Error: could not verify saved credentials: no such host\n', 1)).toBe('unknown');
    expect(await runStatus('Check if authenticated\n', '', 0)).toBe('unknown');
    expect(await runStatus('Logged in\n', 'Not signed in\n', 0)).toBe('signedOut');
    expect(await runStatus('Signed in\n', '', 0)).toBe('signedIn');
  });
});

describe('Antigravity ACP stdio adapter (Orca agy acp launch spec & fail-closed modes)', () => {
  it('runs initialize -> authenticate -> newSession -> set_mode/set_config_option -> prompt with sandbox argv', async () => {
    const script = mockAcpServerScript({ initialMode: 'plan', sessionMode: 'accept-edits' });
    const { runtime, calls } = fakeSubprocess((spec) => {
      expect(spec.argv[0]).toBe('/usr/bin/sandbox-exec');
      expect(spec.argv[1]).toBe('-p');
      expect(spec.argv[3]).toBe('/opt/agy');
      expect(spec.argv.slice(4)).toEqual(['acp', '--sandbox', '--disable-telemetry', '--include-default-customizations=false',
        '--gemini-dir', join(String(spec.env?.HOME), '.gemini'), '--app-data-dir', 'dsh-bot']);
      expect(spec.argv[2]).not.toContain('/usr/bin/security');
      expect(spec.env?.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true');
      expect(spec.env?.GEMINI_API_KEY).toBe('dummy-key');
      expect(spec.env?.ANTHROPIC_API_KEY).toBeUndefined();
      return { command: process.execPath, args: ['-e', script], env: { PATH: process.env.PATH, GEMINI_API_KEY: spec.env?.GEMINI_API_KEY } };
    });
    const binary: programs.LocalProgram = { file: '/opt/agy', version: '1.6.0', stamp: 'fixed', valid: () => true };
    const profile = { auth: 'api' as const, identity: 'abcdef1234567890', valid: () => true, key: () => 'dummy-key' };

    let discovered: { current?: string; models: string[] } | undefined;
    const probeThread = await openAgent('antigravity', binary, runtime, '', 5000, {}, new AbortController().signal, profile, (menu) => {
      discovered = menu;
    });
    expect(await probeThread.waitForClose()).toBe(true);
    expect(discovered).toEqual({
      current: 'gemini-3.1-pro',
      models: ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-3.1-pro'],
    });
    expect(calls[0]?.argv[2]).toContain('(deny network*)');
    expect(calls[0]?.argv[2]).toContain('(allow network-inbound network-bind (local ip "localhost:*"))');
    expect(calls[0]?.argv[2]).not.toMatch(/\(allow network(?:-outbound|\*)/);

    const chatThread = await openAgent('antigravity', binary, runtime, 'gemini-4-neon', 5000, {}, new AbortController().signal, profile);
    expect(chatThread.email).toBe('Antigravity · API abcdef1234');
    expect(chatThread.model).toBe('gemini-4-neon');
    let seenUsage: unknown;
    const reply = await chatThread.send('hello', new AbortController().signal, () => {}, undefined, (u) => {
      seenUsage = u;
    });
    // setModeCalled === true confirms session/set_mode reset session.modes from accept-edits to default.
    expect(reply).toMatchObject({ state: 'completed', output: 'agy:gemini-4-neon:true:hello' });
    expect(seenUsage).toMatchObject({ totalTokens: 15, uncachedInputTokens: 10, outputTokens: 5, contextUsed: 120, contextWindow: 1048576 });
    const context = await chatThread.send('/logout /goal /a/b', new AbortController().signal, () => {});
    expect(context.output).toBe('agy:gemini-4-neon:true:/\u200blogout /\u200bgoal /a/b');
    expect(await chatThread.waitForClose()).toBe(true);
  });

  // Twelve independent ACP failures each launch a fresh program. As in the
  // account recheck below, the suite deadline covers all of those launches.
  it('fails closed on spoofed agentInfo, missing mode config, dropped mode on model change, and runtime mode drift', { timeout: 15_000 }, async () => {
    const binary: programs.LocalProgram = { file: '/opt/agy', version: '1.6.0', stamp: 'fixed', valid: () => true };
    const profile = { auth: 'api' as const, identity: 'id1', valid: () => true, key: () => 'dummy-key' };
    const makeRuntime = (script: string) =>
      fakeSubprocess((spec) => ({
        command: process.execPath,
        args: ['-e', script],
        env: { PATH: process.env.PATH, GEMINI_API_KEY: spec.env?.GEMINI_API_KEY },
      })).runtime;

    for (const opts of [{ noModeAck: true, sessionMode: 'accept-edits' }, { models: [] }]) {
      await expect(openAgent('antigravity', binary, makeRuntime(mockAcpServerScript(opts)), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile)).rejects.toThrow();
    }
    for (const opts of [{ wrongSession: true }, { oversized: true }, { notice: '⚠ agent executor error: opaque' },
      { notice: 'API key not valid. Please pass a valid API key.' }]) {
      const thread = await openAgent('antigravity', binary, makeRuntime(mockAcpServerScript(opts)), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile);
      try {
        await expect(thread.send('test', new AbortController().signal, () => {})).rejects.toThrow();
        expect(thread.closed).toBe(true);
      } finally { expect(await thread.waitForClose()).toBe(true); }
    }
    // 1. Spoofed agentInfo (e.g. OpenCode masquerading as Antigravity)
    await expect(
      openAgent('antigravity', binary, makeRuntime(mockAcpServerScript({ agentName: 'OpenCode' })), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile),
    ).rejects.toThrow();

    // 2. Missing mode option in session/new configOptions (fail-closed)
    await expect(
      openAgent('antigravity', binary, makeRuntime(mockAcpServerScript({ omitModeConfig: true })), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile),
    ).rejects.toThrow();

    // 3. Mode option dropped when selecting model (fail-closed)
    await expect(
      openAgent('antigravity', binary, makeRuntime(mockAcpServerScript({ dropModeOnModelSet: true })), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile),
    ).rejects.toThrow();

    // 4. Runtime mode drift via config_option_update (non-default value)
    const t1 = await openAgent('antigravity', binary, makeRuntime(mockAcpServerScript({ driftModeOnPrompt: true })), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile);
    await expect(t1.send('test', new AbortController().signal, () => {})).rejects.toThrow();
    expect(t1.closed).toBe(true);
    expect(await t1.waitForClose()).toBe(true);

    // 5. Runtime mode omitted in config_option_update (fail-closed)
    const t2 = await openAgent('antigravity', binary, makeRuntime(mockAcpServerScript({ omitModeOnUpdate: true })), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile);
    await expect(t2.send('test', new AbortController().signal, () => {})).rejects.toThrow();
    expect(t2.closed).toBe(true);
    expect(await t2.waitForClose()).toBe(true);

    // 6. Runtime mode drift via ACP current_mode_update notification
    const t3 = await openAgent('antigravity', binary, makeRuntime(mockAcpServerScript({ driftCurrentModeUpdateOnPrompt: true })), 'gemini-4-neon', 5000, {}, new AbortController().signal, profile);
    await expect(t3.send('test', new AbortController().signal, () => {})).rejects.toThrow();
    expect(t3.closed).toBe(true);
    expect(await t3.waitForClose()).toBe(true);
  });

  it.each([true, false])('drains a cancelled prompt or retires an unresponsive session (ignoreCancel=%s)', async ignoreCancel => {
    const binary = { file: '/opt/agy', version: '1.6.0', stamp: 'fixed', valid: () => true };
    const profile = { auth: 'api' as const, identity: 'stub', valid: () => true, key: () => 'dummy' };
    const { runtime } = fakeSubprocess(() => ({ command: process.execPath, args: ['-e', mockAcpServerScript({ ignoreCancel })] }));
    const thread = await openAgent('antigravity', binary, runtime, 'gemini-4-neon', 5000, { chatInterruptTimeoutMs: 300 }, new AbortController().signal, profile);
    try {
      const controller = new AbortController();
      const stopped = await thread.send('hold', controller.signal, () => queueMicrotask(() => controller.abort()));
      expect(stopped).toMatchObject({ state: 'stopped', output: '' });
      expect(thread.closed).toBe(ignoreCancel);
      if (!ignoreCancel) expect((await thread.send('next', new AbortController().signal, () => {})).output).toContain(':next');
    } finally { expect(await thread.waitForClose()).toBe(true); }
  });

  it('isolates failed profile checks and never revives a stale model menu', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'synthetic-cli');
    vi.stubEnv('DSH_BOT_ANTIGRAVITY_API_KEY', 'synthetic-api');
    vi.stubEnv('GEMINI_API_BASE_URL', '');
    vi.stubEnv('GOOGLE_GEMINI_BASE_URL', '');
    let failedKey = 'synthetic-api';
    const { runtime, calls } = fakeSubprocess(spec => {
      expect(spec.argv[2]).toContain('(deny network*)');
      expect(spec.argv[2]).toContain('(deny mach-lookup)');
      const fail = spec.env?.GEMINI_API_KEY === failedKey;
      return { command: process.execPath, args: ['-e', mockAcpServerScript(fail ? { authMethods: [] } : {})] };
    });
    const ctx = { get: (name: string) => name === 'subprocess' ? runtime : name === 'pluginPackages'
      ? { resolution: { entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.4' }] } } : undefined } as unknown as Context;
    vi.spyOn(programs, 'verifyProgram').mockResolvedValue({ file: '/opt/agy', version: '1.6.0', stamp: 'fixed', valid: () => true });
    const config = Config({ externalDispatch: { ...Config({}).externalDispatch, enabled: false,
      agents: [{ id: 'antigravity', enabled: true, auth: 'cli', path: '/opt/agy', model: 'gemini-4-neon' }] } }).externalDispatch;
    const products = new ProductDirectory();
    await products.scan(ctx, config);
    expect(calls).toHaveLength(0);
    expect(products.get('antigravity')).toBeUndefined();
    for (failedKey of ['synthetic-api', 'synthetic-cli']) {
      await products.scan(ctx, config, 'antigravity');
      const row = products.view().products?.[0];
      expect(row).toMatchObject({ status: 'ready', login: 'api', probeIssue: 'handshake' });
      expect(JSON.stringify(row)).not.toContain('synthetic-');
      await products.scan(ctx, config);
      const auth = failedKey === 'synthetic-api' ? 'cli' : 'api';
      expect(products.get('antigravity')?.profile?.auth).toBe(auth);
      expect([...new Set(products.view().products?.[0]?.options?.map(o => o.auth))]).toEqual([auth]);
    }
    expect(calls).toHaveLength(4);
  });

  // Eleven sequential login and ACP subprocesses can exceed five seconds
  // under x64 emulation. Keep each agent's handshake deadline at 5 seconds.
  it('uses the active agy account only after an explicit check and rejects stale identity, lost authorization and missing effort acknowledgement', { timeout: 15_000 }, async () => {
    for (const key of ['GEMINI_API_KEY', 'DSH_BOT_ANTIGRAVITY_API_KEY', 'GEMINI_API_BASE_URL', 'GOOGLE_GEMINI_BASE_URL']) vi.stubEnv(key, '');
    let account = 'fixture@example.invalid', refuseList = false, ignoreEffort = false;
    const { runtime, calls } = fakeSubprocess(spec => {
      expect(spec.argv[2]).toContain('(with-filter (process-path "/usr/bin/security")');
      expect(spec.argv[2]).toContain('(deny file-write*)');
      expect(spec.argv[2]).toContain('(deny process-exec)');
      expect(spec.env?.GEMINI_API_KEY).toBeUndefined();
      expect(spec.env?.HOME).toBe(homedir());
      expect(spec.env?.CFFIXED_USER_HOME).not.toBe(homedir());
      if (spec.argv[4] === 'login') {
        expect(spec.argv.slice(4)).toEqual(['login', '--status']);
        const status = `Signed in as ${account} (Google OAuth).`;
        return { command: process.execPath, args: ['-e', `console.error("settings unavailable"); console.log(${JSON.stringify(status)})`] };
      }
      expect(spec.argv.slice(4)).toEqual(['acp', '--sandbox', '--disable-telemetry', '--include-default-customizations=false',
        '--gemini-dir', join(String(spec.env?.CFFIXED_USER_HOME), '.gemini'), '--app-data-dir', 'dsh-bot']);
      return { command: process.execPath, args: ['-e', mockAcpServerScript({ google: true, effort: true, refuseList, ignoreEffort })] };
    });
    const ctx = { get: (name: string) => name === 'subprocess' ? runtime : name === 'pluginPackages'
      ? { resolution: { entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.4' }] } } : undefined } as unknown as Context;
    const binary = { file: '/opt/agy', version: '1.6.0', stamp: 'fixed', valid: () => true };
    vi.spyOn(programs, 'verifyProgram').mockResolvedValue(binary);
    const config = Config({ externalDispatch: { ...Config({}).externalDispatch, enabled: false,
      agents: [{ id: 'antigravity', enabled: true, auth: 'cli', path: binary.file }] } }).externalDispatch;
    const products = new ProductDirectory();
    await products.scan(ctx, config);
    expect(calls).toHaveLength(0);
    await products.scan(ctx, config, 'antigravity');
    const view = products.view().products?.[0];
    expect(view).toMatchObject({ status: 'ready', login: 'signedIn', group: true });
    expect(JSON.stringify(view)).not.toContain(account);
    expect(view?.options?.map(o => o.model)).toEqual(['gemini-3.1-pro', 'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-4-neon-high']);
    const selected = view?.options?.find(o => o.model === 'gemini-4-neon-high');
    const count = calls.length;
    await products.scan(ctx, config);
    expect(calls).toHaveLength(count);
    const profile = products.get('antigravity', selected?.option)?.profile;
    expect(profile?.agyLogin).toBe(true);
    const start = () => openAgent('antigravity', binary, runtime, 'gemini-4-neon-high', 5000, {}, new AbortController().signal, profile);
    ignoreEffort = true;
    await expect(start()).rejects.toThrow();
    ignoreEffort = false;
    const thread = await start();
    try {
      const before = vi.fn();
      const beforeChange = calls.length;
      account = 'changed@example.invalid';
      await expect(thread.send('do not send', new AbortController().signal, before)).rejects.toThrow();
      expect(before).not.toHaveBeenCalled();
      expect(thread.closed).toBe(true);
      await expect(start()).rejects.toThrow();
      const rechecks = calls.slice(beforeChange).map(call => call.argv[4]);
      expect(rechecks).toContain('login');
      expect(rechecks).not.toContain('acp');
    } finally {
      expect(await thread.waitForClose()).toBe(true);
    }
    refuseList = true;
    await products.scan(ctx, config, 'antigravity');
    expect(products.view().products?.[0]).toMatchObject({ login: 'signedIn', status: 'identity', options: [], probeIssue: 'handshake' });
    await products.scan(ctx, config);
    expect(products.get('antigravity', selected?.option)).toBeUndefined();
  });

  it('discovers Antigravity in ProductDirectory and keeps CLI login status separate from API readiness', async () => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('DSH_BOT_ANTIGRAVITY_API_KEY', '');
    const ctx = {
      get: (name: string) =>
        name === 'pluginPackages'
          ? { resolution: { entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.4' }] } }
          : undefined,
    } as unknown as Context;
    const config = Config({
      externalDispatch: {
        ...Config({}).externalDispatch,
        enabled: false,
        agents: [{ id: 'antigravity', enabled: true, auth: 'cli', path: '/opt/agy' }],
      },
    }).externalDispatch;
    expect([...releases.antigravity.values()]).toContain('1.6.0');
    vi.spyOn(programs, 'verifyProgram').mockResolvedValue({
      file: '/opt/agy',
      version: '1.6.0',
      stamp: 'fixed',
      valid: () => true,
    });
    const statusSpy = vi.spyOn(cliStatus, 'antigravityStatus').mockResolvedValue('signedIn');

    const products = new ProductDirectory();
    await products.scan(ctx, config, 'antigravity');
    expect(products.view().products?.[0]).toMatchObject({
      engine: 'antigravity',
      version: '1.6.0',
      login: 'signedIn',
      status: 'identity',
      checkedAt: expect.any(Number),
      options: [],
    });
    expect(statusSpy).toHaveBeenCalledTimes(1);
    expect(products.get('antigravity')).toBeUndefined();

    const kernel = { assertOwnership() {}, assertReadable() {}, domain: { table: () => new Map() } };
    const registry = { config: { externalDispatch: { enabled: true } }, memoryOutlets: { kernel } } as unknown as DshBotRegistry;
    const resolver = new CodexRuntimeResolver();
    vi.spyOn(resolver, 'discover').mockResolvedValue(undefined);
    vi.spyOn(resolver, 'view').mockReturnValue({ runtimes: [], engineIssue: undefined, products: products.view().products ?? [] });
    const host = { get: (n: string) => (n === 'subprocess' ? {} : ctx.get(n as never)) } as unknown as Context;
    const dir = new AcpDirectory(host, registry, resolver, new AbortController().signal, async () => {});
    try {
      // Discovering a signed-in identity alone cannot enable a local engine on an unsupported host.
      const actual = await dir.request({ op: 'list' });
      const supported = process.platform === 'darwin' && process.arch === 'arm64';
      expect(actual.available).toBe(supported);
      const identity = { engine: 'antigravity', version: '1.6.0', login: 'signedIn', status: 'identity' };
      expect(actual.builtins.filter(b => b.engine === 'antigravity')).toEqual(supported ? [expect.objectContaining(identity)] : []);

      // Exercise both directory projections on every runner without changing process.platform.
      const env = settings.engineEnvironment(host, true);
      const environment = vi.spyOn(settings, 'engineEnvironment');
      environment.mockReturnValueOnce({ ...env, platform: 'darwin', arch: 'arm64', supported: true, available: true });
      const listed = await dir.request({ op: 'list' });
      expect(listed.builtins).toContainEqual(expect.objectContaining(identity));
      environment.mockReturnValueOnce({ ...env, platform: 'linux', arch: 'x64', supported: false, available: false });
      const unavailable = await dir.request({ op: 'list' });
      expect(unavailable.available).toBe(false);
      expect(unavailable.builtins.some(b => b.engine === 'antigravity')).toBe(false);
    } finally {
      await dir.close();
    }
  });
});

const localAgy = join(homedir(), '.local/bin/agy');
describe.skipIf(process.env.DSH_BOT_TEST_LOCAL_AGY !== '1' || process.platform !== 'darwin' || process.arch !== 'arm64' || !existsSync(localAgy))(
  'local pinned agy offline ACP verification',
  () => {
    it('verifies binary SHA-256 and completes real offline initialize + authenticate + session/new model discovery', async () => {
      const verified = await programs.verifyProgram(localAgy, releases.antigravity);
      expect(['1.6.0', '1.6.1']).toContain(verified.version);
      const { runtime } = fakeSubprocess((spec) => ({
        command: '/usr/bin/sandbox-exec',
        args: spec.argv.slice(1),
        env: spec.env as NodeJS.ProcessEnv,
      }));
      const profile = { auth: 'api' as const, identity: 'offline-probe-id', valid: () => true, key: () => 'offline-dummy-key' };
      let menu: { current?: string; models: string[] } | undefined;
      const thread = await openAgent('antigravity', verified, runtime, '', 10000, {}, new AbortController().signal, profile, (m) => {
        menu = m;
      });
      expect(await thread.waitForClose()).toBe(true);
      expect(menu?.models).toContain('gemini-4-neon');
      expect(menu?.models).toContain('gemini-4-hydrogen');
      if (verified.version === '1.6.1') {
        expect(menu?.models).toContain('gemini-4-neon-xhigh');
        expect(menu?.models).not.toContain('gemini-3.1-pro-xhigh');
      }
      expect(menu?.current).toBeTruthy();
      // Exercise the same binding path as chat, but only allow a local listener.
      // Keep the full product sandbox and never send a prompt.
      const offline = fakeSubprocess(spec => {
        const args = spec.argv.slice(1);
        expect(args[0]).toBe('-p');
        expect(args[1]).toContain('(deny mach-lookup)');
        args[1] += '(deny network*)(allow network-inbound network-bind (local ip "localhost:*"))';
        return { command: '/usr/bin/sandbox-exec', args, env: spec.env as NodeJS.ProcessEnv };
      });
      const model = verified.version === '1.6.1' ? 'gemini-4-hydrogen-medium' :
        menu?.current === 'gemini-4-neon' ? 'gemini-4-hydrogen' : 'gemini-4-neon';
      const selected = await openAgent('antigravity', verified, offline.runtime, model, 10000, {}, new AbortController().signal, profile);
      try {
        await selected.validate();
        expect(selected.model).toBe(model);
        expect(selected.closed).toBe(false);
      } finally {
        expect(await selected.waitForClose()).toBe(true);
      }
    });
  },
);
