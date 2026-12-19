import type { Context } from '@deepseek-ai/cordis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpDirectory } from '../src/host/external-dispatch/acp-directory.js';
import { claudeStatus, codexStatus } from '../src/host/external-dispatch/cli-status.js';
import { CodexRuntimeResolver, type Runtime } from '../src/host/external-dispatch/runtime.js';
import { ProductDirectory, releases } from '../src/host/external-dispatch/products.js';
import * as programs from '../src/host/external-dispatch/local-program.js';
import * as profiles from '../src/host/external-dispatch/cli-profile.js';
import { Config } from '../src/host/registry-config.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { engineDirectory } from '../src/shared/acp.js';

vi.mock('../src/host/external-dispatch/cli-status.js', () => ({ claudeStatus: vi.fn(), codexStatus: vi.fn() }));
vi.mock('../src/host/external-dispatch/settings.js', () => {
  const localSupport = () => ({ available: true, enabled: true, compatible: true, supported: true,
    platform: 'darwin', arch: 'arm64', subprocess: true });
  return { localSupport, engineEnvironment: () => ({ ...localSupport(), editable: true,
    versions: { codex: [], opencode: [], claude: [] } }) };
});

function fixture() {
  const kernel = { assertOwnership() {}, assertReadable() {}, domain: { table: () => new Map() } };
  const registry = { config: { externalDispatch: { enabled: true } }, memoryOutlets: { kernel } } as unknown as DshBotRegistry;
  const resolver = new CodexRuntimeResolver();
  const make = (generation: string): Runtime => ({
    source: 'local', location: 'codex', version: '1', generation, mode: 'never',
    entry: { file: '/bin/codex', stamp: 'fixture', version: '1', valid: () => true },
  });
  let generation = 'first';
  let current = make(generation);
  vi.spyOn(resolver, 'discover').mockImplementation(async () => { current = make(generation); });
  vi.spyOn(resolver, 'get').mockImplementation(() => current);
  vi.spyOn(resolver, 'view').mockImplementation(() => ({ runtimes: [current], engineIssue: undefined }));
  const directory = new AcpDirectory({} as Context, registry, resolver, new AbortController().signal, async () => {});
  const check = (engine: 'codex' | 'claude-code' | 'opencode') => directory.request({ op: 'checkLogin', engine });
  return { directory, check, replace: () => { generation = 'second'; } };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(codexStatus).mockReset();
  vi.unstubAllEnvs();
});

describe('Codex login diagnostic', () => {
  it.each(['signedIn', 'signedOut', 'api'] as const)('keeps %s through unrelated probes without rechecking', async login => {
    const { directory, check } = fixture();
    vi.mocked(codexStatus).mockResolvedValueOnce(login);
    const first = engineDirectory.parse(await check('codex')).builtins[0];
    expect(first).toMatchObject({ login, checkedAt: expect.any(Number) });
    for (const result of [await check('opencode'), await check('claude-code'),
      await directory.request({ op: 'refresh' }), await directory.request({ op: 'list' })]) {
      expect(result.builtins[0]).toEqual(first);
    }
    expect(codexStatus).toHaveBeenCalledTimes(1);
    vi.mocked(codexStatus).mockResolvedValueOnce('unknown');
    expect((await check('codex')).builtins[0]?.login).toBe('unknown');
    await directory.close();
  });

  it('drops the previous check when either the runtime or CLI profile changes', async () => {
    const { directory, check, replace } = fixture();
    vi.mocked(codexStatus).mockResolvedValue('signedIn');
    await check('codex');
    replace();
    expect((await check('opencode')).builtins[0]?.checkedAt).toBeUndefined();
    await check('codex');
    vi.stubEnv('CODEX_HOME', '/another-profile');
    expect((await directory.request({ op: 'list' })).builtins[0]?.login).toBeUndefined();
    await directory.close();
  });
});

it('recognizes Claude Code 2.1.348 and keeps subscription checks separate from API access', async () => {
  const ctx = { get: () => ({ resolution: { entries: [
    { scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.3' },
  ] } }) } as unknown as Context;
  const config = Config({ externalDispatch: { ...Config({}).externalDispatch, enabled: false, agents: [
    { id: 'claude-code', enabled: true, auth: 'cli', path: '/opt/claude' },
  ] } }).externalDispatch;
  const products = new ProductDirectory();
  expect([...releases['claude-code'].values()]).toContain('2.1.348');
  vi.spyOn(programs, 'verifyProgram').mockResolvedValue({
    file: '/opt/claude', version: '2.1.348', stamp: 'fixed', valid: () => true,
  });
  vi.spyOn(profiles, 'apiProfile').mockReturnValue(undefined);
  const cli = vi.spyOn(profiles, 'cliProfile').mockReturnValue({ auth: 'cli', identity: 'one', valid: () => true });
  vi.mocked(claudeStatus).mockResolvedValue('subscription');
  await products.scan(ctx, config, 'claude-code');
  await products.scan(ctx, config, 'opencode');
  expect(products.view().products?.[0]).toMatchObject({
    login: 'subscription', status: 'identity', checkedAt: expect.any(Number), options: [],
  });
  expect(claudeStatus).toHaveBeenCalledTimes(1);
  expect(products.get('claude-code')).toBeUndefined();
  cli.mockReturnValue({ auth: 'cli', identity: 'two', valid: () => true });
  await products.scan(ctx, config);
  expect(products.view().products?.[0]?.checkedAt).toBeUndefined();
});
