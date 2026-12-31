import type { Context } from '@deepseek-ai/cordis';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import type { SubprocessHandle, SubprocessRuntime } from '@deepseek-ai/dsh-subprocess';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AcpDirectory } from '../src/host/external-dispatch/acp-directory.js';
import { CodexThread, openCodexThread } from '../src/host/external-dispatch/codex-thread.js';
import * as programs from '../src/host/external-dispatch/local-program.js';
import { DispatchProviders } from '../src/host/external-dispatch/providers.js';
import { ProductDirectory } from '../src/host/external-dispatch/products.js';
import { CodexRuntimeResolver, localPath } from '../src/host/external-dispatch/runtime.js';
import { ExternalDispatch } from '../src/host/external-dispatch/service.js';
import { Config } from '../src/host/registry-config.js';
import type { DshBotRegistry } from '../src/host/registry.js';

function makeContext(version?: string, resolveExecutable?: (name: string) => Promise<string | undefined>, hasSubprocess = true) {
  const services: Record<string, unknown> = {
    pluginPackages: version ? {
      resolution: {
        localPackageNames: [],
        entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version }],
      },
    } : undefined,
    subprocess: hasSubprocess ? { resolveExecutable: resolveExecutable ?? (async () => undefined) } : undefined,
  };
  return { get: (id: string) => services[id] } as unknown as Context;
}

describe.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64')('Codex runtime probe and integrity verification', () => {
  const dirs: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
  });

  async function makeExecutable(name = 'codex', body = '#!/bin/sh\nexit 0\n', mode = 0o755) {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-codex-probe-'));
    dirs.push(dir);
    const file = join(dir, name);
    await writeFile(file, body);
    await chmod(file, mode);
    const sha256 = createHash('sha256').update(body).digest('hex');
    return { dir, file, sha256 };
  }

  it('verifies pinned binaries and rejects unknown, writable, non-executable, relative, or missing paths', async () => {
    const good = await makeExecutable('codex-good', '#!/bin/sh\necho pinned\n', 0o755);
    const releases = new Map([[good.sha256, '0.172.0']]);
    const verified = await programs.verifyProgram(good.file, releases);
    expect(verified).toMatchObject({ version: '0.172.0' });
    expect(verified.valid()).toBe(true);

    // Built-in default SHA-256 allowlist rejects arbitrary unknown binaries.
    await expect(programs.verifyProgram(good.file)).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });

    // Unknown / unverified binary hash is never trusted.
    const unknown = await makeExecutable('codex-unknown', '#!/bin/sh\necho untrusted\n', 0o755);
    await expect(programs.verifyProgram(unknown.file, releases)).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });

    // Group/world-writable or non-executable files are rejected even if hash matches.
    await chmod(good.file, 0o775);
    await expect(programs.verifyProgram(good.file, releases)).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });
    await chmod(good.file, 0o644);
    await expect(programs.verifyProgram(good.file, releases)).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });
    await chmod(good.file, 0o755);

    // Relative paths and non-regular files (directories) are rejected; missing paths report codex-not-installed.
    await expect(programs.verifyProgram('./codex', releases)).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });
    await expect(programs.verifyProgram(good.dir, releases)).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });
    await expect(programs.verifyProgram(join(good.dir, 'missing-codex'), releases)).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });

    // Identity or permission changes after verification fail closed without spawning a subprocess.
    const spawn = vi.fn();
    await chmod(good.file, 0o775);
    expect(verified.valid()).toBe(false);
    await expect(openCodexThread(verified, { spawn } as unknown as SubprocessRuntime, good.dir, undefined, 1000))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(spawn).not.toHaveBeenCalled();

    await chmod(good.file, 0o755);
    const rev = await programs.verifyProgram(good.file, releases);
    expect(rev.valid()).toBe(true);
    await writeFile(good.file, '#!/bin/sh\necho tampered-in-place\n');
    expect(rev.valid()).toBe(false);
    await expect(openCodexThread(rev, { spawn } as unknown as SubprocessRuntime, good.dir, undefined, 1000))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('accepts direct local Codex on DSH 0.3.0-rc.4 while rejecting unverified binaries and detecting replacement', async () => {
    const good = await makeExecutable('codex-pinned', '#!/bin/sh\necho ok\n', 0o755);
    const decoy = await makeExecutable('codex-decoy', '#!/bin/sh\necho tampered\n', 0o755);
    const link = join(good.dir, 'codex-link');
    await symlink(good.file, link);
    const pinned = new Map([[good.sha256, '0.172.0']]);
    const realVerify = programs.verifyProgram;
    vi.spyOn(programs, 'verifyProgram').mockImplementation((path) => realVerify(path, pinned));

    const ctx = makeContext('0.3.0-rc.4');
    const config = { ...Config({}).externalDispatch, enabled: true, codexRuntime: { source: 'local' as const, path: link } };
    const resolver = new CodexRuntimeResolver();
    await resolver.discover(ctx, config, true);

    expect(resolver.get('local')?.version).toBe('0.172.0');
    expect(resolver.view()).toMatchObject({
      runtimes: [{ source: 'local', version: '0.172.0', location: '…/bin/codex' }],
      engineIssue: undefined,
    });
    expect(resolver.codexDiagnostic()).toBeUndefined();

    const older = new CodexRuntimeResolver();
    await older.discover(makeContext('0.3.0-rc.3'), config);
    const previous = older.get('local')?.generation;
    expect(previous).toBeTruthy();
    expect(older.get('local')?.previousHostFingerprint).toBeUndefined();
    expect(resolver.get('local')?.generation).not.toBe(previous);
    expect(resolver.get('local')?.previousHostFingerprint).toBe(previous);
    expect(resolver.view().runtimes[0]).not.toHaveProperty('previousHostFingerprint');
    await older.discover(makeContext('0.3.0-rc.3'), { ...config, codexModel: 'different-model' }, true);
    expect(older.get('local')?.generation).not.toBe(previous);

    const next = new CodexRuntimeResolver();
    await next.discover(makeContext('0.3.0-rc.5'), config);
    expect(next.get('local')?.version).toBe('0.172.0');
    expect(next.get('local')?.previousHostFingerprint).toBe(resolver.get('local')?.generation);
    expect(next.get('local')?.generation).not.toBe(resolver.get('local')?.generation);
    expect(next.get('local')?.previousHostFingerprint).not.toBe(previous);
    const upgraded = new CodexRuntimeResolver();
    await upgraded.discover(makeContext('0.4.0-rc.1'), config);
    expect(upgraded.get('local')?.previousHostFingerprint).toBe(next.get('local')?.generation);
    expect(upgraded.get('local')?.generation).not.toBe(next.get('local')?.generation);
    expect(upgraded.get('bundled')).toBeUndefined();
    const current = new CodexRuntimeResolver();
    await current.discover(makeContext('0.4.0-rc.2'), config);
    expect(current.get('local')?.version).toBe('0.172.0');
    expect(current.get('local')?.previousHostFingerprint).toBe(upgraded.get('local')?.generation);
    expect(current.get('local')?.generation).not.toBe(upgraded.get('local')?.generation);
    expect(current.get('bundled')).toBeUndefined();
    const unreviewed = new CodexRuntimeResolver();
    await unreviewed.discover(makeContext('0.4.0-rc.3'), config);
    expect(unreviewed.get('local')).toBeUndefined();
    expect(next.get('bundled')).toBeUndefined();

    // Mutating/replacing the symlink after discovery invalidates the runtime and marks it changed/unsupported.
    await unlink(link);
    await symlink(decoy.file, link);
    expect(next.get('local')).toBeUndefined();
    expect(resolver.get('local')).toBeUndefined();
    expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'changed' });

    const kernel = { assertOwnership() {}, assertReadable() {}, domain: { table: () => new Map() } };
    const registry = { config: { externalDispatch: config }, memoryOutlets: { kernel } } as unknown as DshBotRegistry;
    const directory = new AcpDirectory(ctx, registry, resolver, new AbortController().signal, async () => {});
    try {
      vi.spyOn(resolver, 'discover').mockResolvedValue();
      const listed = await directory.request({ op: 'list' });
      expect(listed.builtins.find(b => b.engine === 'codex')?.status).toBe('unsupported');
    } finally {
      await directory.close();
    }

    // Re-scanning an unverified decoy binary reports unsupported (never trusted).
    vi.restoreAllMocks();
    vi.spyOn(programs, 'verifyProgram').mockImplementation((path) => realVerify(path, pinned));
    await resolver.discover(ctx, config, true);
    expect(resolver.get('local')).toBeUndefined();
    expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'unsupported' });
    expect(resolver.codexDiagnostic()).toBeUndefined();
  });

  it('reports missing when an explicit local path does not exist on 0.3.0-rc.4', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-codex-missing-'));
    dirs.push(dir);
    const ctx = makeContext('0.3.0-rc.4');
    const config = { ...Config({}).externalDispatch, enabled: true, codexRuntime: { source: 'local' as const, path: join(dir, 'absent-codex') } };
    const resolver = new CodexRuntimeResolver();
    await resolver.discover(ctx, config, true);
    expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'missing' });
    expect(resolver.codexDiagnostic()).toBeUndefined();
  });

  it('reports unreviewed host diagnostics on unreviewed DSH versions without bypassing host checks', async () => {
    const good = await makeExecutable('codex-unreviewed-host', '#!/bin/sh\necho ok\n', 0o755);
    const verifySpy = vi.spyOn(programs, 'verifyProgram');
    const providers = new DispatchProviders(() => undefined);
    const ctx = makeContext('0.3.0-rc.6', async () => good.file);
    const config = { ...Config({}).externalDispatch, enabled: true, codexRuntime: { source: 'auto' as const } };

    await providers.runtime.discover(ctx, config, true);
    expect(verifySpy).not.toHaveBeenCalled();
    expect(providers.runtime.get()).toBeUndefined();
    expect(providers.runtime.view()).toMatchObject({
      runtimes: [],
      engineIssue: 'unsupported',
      codexDiagnostic: { host: '0.3.0-rc.6', reason: 'unreviewed' },
    });
    expect(providers.runtime.codexDiagnostic()).toEqual({ host: '0.3.0-rc.6', reason: 'unreviewed' });
    // DispatchProviders.list() remains dedicated to official single-task extensions and does not mix in runtime diagnostics.
    expect(providers.list().find(c => c.executor === 'codex')?.diagnostic).toBeUndefined();
  });

  it('keeps missing status on bundled-only reviewed hosts and reports host/platform/source incompatibilities accurately', async () => {
    const resolver = new CodexRuntimeResolver([]);
    const config = { ...Config({}).externalDispatch, enabled: true };

    await resolver.discover(makeContext('0.3.0-rc.1'), config, true);
    expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'missing' });
    expect(resolver.codexDiagnostic()).toBeUndefined();

    // Bundled-only reviewed host with explicit source:'local' reports unsupported (check source), without falsely saying host is unreviewed.
    await resolver.discover(makeContext('0.3.0-rc.1'), { ...config, codexRuntime: { source: 'local' } }, true);
    expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'unsupported' });
    expect(resolver.codexDiagnostic()).toBeUndefined();

    // Unreviewed host with explicit source:'local' still reports unreviewed host diagnostic.
    await resolver.discover(makeContext('0.3.0-rc.6'), { ...config, codexRuntime: { source: 'local' } }, true);
    expect(resolver.view()).toMatchObject({
      runtimes: [],
      engineIssue: 'unsupported',
      codexDiagnostic: { host: '0.3.0-rc.6', reason: 'unreviewed' },
    });

    // Missing subprocess reports host issue for both auto and bundled modes.
    await resolver.discover(makeContext('0.3.0-rc.4', undefined, false), config, true);
    expect(resolver.view()).toMatchObject({
      runtimes: [],
      engineIssue: 'unsupported',
      codexDiagnostic: { host: '0.3.0-rc.4', reason: 'host' },
    });
    await resolver.discover(makeContext('0.3.0-rc.4', undefined, false), { ...config, codexRuntime: { source: 'bundled' } }, true);
    expect(resolver.view()).toMatchObject({
      runtimes: [],
      engineIssue: 'unsupported',
      codexDiagnostic: { host: '0.3.0-rc.4', reason: 'host' },
    });

    // Non-darwin/arm64 platform reports unsupported rather than missing for local/unreviewed hosts.
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    try {
      Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
      await resolver.discover(makeContext('0.3.0-rc.4'), { ...config, codexRuntime: { source: 'local' } }, true);
      expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'unsupported' });
      expect(resolver.codexDiagnostic()).toBeUndefined();
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }

    // Empty codexRuntime.path normalizes to auto-discovery instead of rejecting as relative path.
    await resolver.discover(makeContext('0.3.0-rc.4'), { ...config, codexRuntime: { source: 'local', path: '' } }, true);
    expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'missing' });

    // Stale localPackageNames entry with missing node_modules directory keeps missing status instead of unsupported.
    const staleProfile = await mkdtemp(join(tmpdir(), 'dsh-codex-stale-ext-'));
    dirs.push(staleProfile);
    await mkdir(join(staleProfile, 'node_modules'), { recursive: true });
    const staleCtx = {
      get: (id: string) => id === 'pluginPackages' ? {
        resolution: {
          profileDir: staleProfile,
          localPackageNames: ['@deepseek-ai/dsh-subagent-codex'],
          entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.4' }],
        },
      } : id === 'subprocess' ? { resolveExecutable: async () => undefined } : undefined,
    } as unknown as Context;
    await resolver.discover(staleCtx, { ...config, codexRuntime: { source: 'auto' } }, true);
    expect(resolver.view()).toMatchObject({ runtimes: [], engineIssue: 'missing' });
  });

  it('does not wipe a verified Codex runtime when products.scan fails and clears stale product rows', async () => {
    const good = await makeExecutable('codex-isolated', '#!/bin/sh\necho ok\n', 0o755);
    const pinned = new Map([[good.sha256, '0.172.0']]);
    const realVerify = programs.verifyProgram;
    vi.spyOn(programs, 'verifyProgram').mockImplementation((path) => realVerify(path, pinned));

    const resolver = new CodexRuntimeResolver();
    const ctx = makeContext('0.3.0-rc.4');
    const config = { ...Config({}).externalDispatch, enabled: true, codexRuntime: { source: 'local' as const, path: good.file },
      agents: [{ id: 'qwen-code' as const, enabled: true }] };

    await resolver.discover(ctx, config, true);
    expect(resolver.view().products?.some(p => p.engine === 'qwen-code')).toBe(true);

    vi.spyOn(resolver.products, 'scan').mockRejectedValue(new Error('product scan failed'));
    await resolver.discover(ctx, config, true);
    expect(resolver.get('local')?.version).toBe('0.172.0');
    expect(resolver.view()).toMatchObject({
      runtimes: [{ source: 'local', version: '0.172.0' }],
      engineIssue: undefined,
    });
    expect(resolver.view().products).toBeUndefined();
  });

  it('queues concurrent refresh=true without probe and skips aborted queued refreshes', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-codex-concurrent-'));
    dirs.push(dir);
    const good = await makeExecutable('real-codex-concurrent', '#!/bin/sh\necho ready\n', 0o755);
    const pinned = new Map([[good.sha256, '0.172.0']]);
    const realVerify = programs.verifyProgram;
    vi.spyOn(programs, 'verifyProgram').mockImplementation((path) => realVerify(path, pinned));

    const resolver = new CodexRuntimeResolver([dir]);
    let releaseProducts!: () => void;
    let scans = 0;
    vi.spyOn(resolver.products, 'scan').mockImplementation(() => {
      scans++;
      if (scans === 1) return new Promise<void>(resolve => { releaseProducts = resolve; });
      return Promise.resolve();
    });
    const ctx = makeContext('0.3.0-rc.4');
    const config = { ...Config({}).externalDispatch, enabled: true, codexRuntime: { source: 'local' as const } };

    // First passive scan starts when dir is empty; products.scan keeps scanning=true after Codex scan saw missing.
    const first = resolver.discover(ctx, config, false);
    await new Promise(resolve => setTimeout(resolve, 25));
    await symlink(good.file, join(dir, 'codex'));

    // Concurrent explicit refresh=true (no probe) queues a follow-up scan; an aborted probe does not.
    const aborted = new AbortController();
    aborted.abort();
    const skipped = resolver.discover(ctx, config, true, 'claude-code', aborted.signal);
    const second = resolver.discover(ctx, config, true);
    releaseProducts();
    await Promise.all([first, skipped, second]);

    expect(scans).toBe(2);
    expect(resolver.get('local')?.version).toBe('0.172.0');
    expect(resolver.view()).toMatchObject({ runtimes: [{ source: 'local', version: '0.172.0' }], engineIssue: undefined });
  });

  it('keeps ProductDirectory missing status when explicit Claude Code or OpenCode paths do not exist (P1-1)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-products-missing-'));
    dirs.push(dir);
    const untrusted = await makeExecutable('fake-claude', '#!/bin/sh\necho nope\n', 0o755);
    const ctx = makeContext('0.3.0-rc.4');
    const products = new ProductDirectory();

    await products.scan(ctx, {
      ...Config({}).externalDispatch,
      enabled: true,
      agents: [
        { id: 'claude-code', enabled: true, auth: 'cli', path: join(dir, 'absent-claude') },
        { id: 'opencode', enabled: true, auth: 'cli', path: untrusted.file },
      ],
    });
    expect(products.view().products).toEqual(expect.arrayContaining([
      expect.objectContaining({ engine: 'claude-code', status: 'missing' }),
      expect.objectContaining({ engine: 'opencode', status: 'unsupported' }),
    ]));
  });

  it('resolves @openai/codex npm entry to its native vendor binary and deduplicates npm + direct binary symlinks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-codex-npm-'));
    const dirNpm = join(root, 'bin-npm');
    const dirDirect = join(root, 'bin-direct');
    const dirNonExec = join(root, 'bin-nonexec');
    const pkgBin = join(root, 'node_modules', '@openai', 'codex', 'bin');
    const vendorBinDir = join(root, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-darwin-arm64', 'vendor', 'aarch64-apple-darwin', 'bin');
    dirs.push(root);
    await Promise.all([
      mkdir(dirNpm, { recursive: true }),
      mkdir(dirDirect, { recursive: true }),
      mkdir(dirNonExec, { recursive: true }),
      mkdir(pkgBin, { recursive: true }),
      mkdir(vendorBinDir, { recursive: true }),
    ]);

    const shim = join(pkgBin, 'codex.js');
    await writeFile(shim, '#!/usr/bin/env node\n');
    await chmod(shim, 0o755);

    const npmLink = join(dirNpm, 'codex');
    await symlink(shim, npmLink);

    // Missing vendor binary behind @openai/codex/bin/codex.js reports codex-not-installed.
    await expect(programs.verifyProgram(npmLink, new Map())).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });

    const nativeBin = join(vendorBinDir, 'codex');
    const nativeBody = '#!/bin/sh\necho native-macho\n';
    await writeFile(nativeBin, nativeBody);
    await chmod(nativeBin, 0o755);
    const nativeHash = createHash('sha256').update(nativeBody).digest('hex');

    // Non-executable file in another dir is skipped and does not cause ambiguity.
    const nonExec = join(dirNonExec, 'codex');
    await writeFile(nonExec, 'not executable');
    await chmod(nonExec, 0o644);

    // Direct symlink to the exact same native vendor binary deduplicates with npmLink.
    const directLink = join(dirDirect, 'codex');
    await symlink(nativeBin, directLink);

    // Relative or broken resolveExecutable hits are ignored and fall back cleanly.
    const ctxBrokenPath = makeContext('0.3.0-rc.4', async () => join(root, 'dangling-codex'));
    const ctxRelativePath = makeContext('0.3.0-rc.4', async () => 'relative/codex');
    expect(await localPath(ctxBrokenPath, undefined, [dirNonExec, dirNpm, dirDirect])).toBe(npmLink);
    expect(await localPath(ctxRelativePath, undefined, [dirNonExec, dirNpm, dirDirect])).toBe(npmLink);

    const verified = await programs.verifyProgram(npmLink, new Map([[nativeHash, '0.172.0']]));
    expect(verified.version).toBe('0.172.0');
  });

  it('decouples official extension mount issues from local Codex failure diagnostics (P1-2)', async () => {
    const profileDir = await mkdtemp(join(tmpdir(), 'dsh-codex-p12-'));
    dirs.push(profileDir);
    const extRoot = join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-subagent-codex');
    await mkdir(join(extRoot, 'lib'), { recursive: true });
    await writeFile(join(extRoot, 'package.json'), JSON.stringify({
      name: '@deepseek-ai/dsh-subagent-codex', version: '0.3.0-rc.3', main: 'lib/index.js',
    }));

    const untrustedLocal = await makeExecutable('untrusted-local-codex', '#!/bin/sh\necho bad\n', 0o755);
    const ctx = {
      get: (id: string) => id === 'pluginPackages' ? {
        resolution: {
          profileDir,
          localPackageNames: ['@deepseek-ai/dsh-subagent-codex'],
          entries: [{ scope: 'installation', name: '@deepseek-ai/dsh-subagent', version: '0.3.0-rc.3' }],
        },
      } : id === 'subprocess' ? { resolveExecutable: async () => untrustedLocal.file } : undefined,
    } as unknown as Context;

    const providers = new DispatchProviders(() => undefined);
    const config = { ...Config({}).externalDispatch, enabled: true };
    await providers.mount(ctx, config, true);
    await providers.runtime.discover(ctx, config, true);

    // Official single-task extension reports unreviewed in connections[], while main-chat runtime reports local failure without masking it as unreviewed.
    expect(providers.list().find(c => c.executor === 'codex')?.diagnostic).toMatchObject({ host: '0.3.0-rc.3', reason: 'unreviewed' });
    expect(providers.runtime.view()).toMatchObject({ runtimes: [], engineIssue: 'unsupported' });
    expect(providers.runtime.view().codexDiagnostic).toBeUndefined();

    // Even without re-running mount() (target:'engine' refresh), runtime.discover() clears/updates codexDiagnostic cleanly.
    const ctxUnreviewed = makeContext('0.3.0-rc.6');
    await providers.runtime.discover(ctxUnreviewed, config, true);
    expect(providers.runtime.view().codexDiagnostic).toEqual({ host: '0.3.0-rc.6', reason: 'unreviewed' });
    // Unexpected scan() failure clears prior cache and diagnostic rather than leaving stale state.
    const ctxThrows = { get: () => { throw new Error('pluginPackages crashed'); } } as unknown as Context;
    await providers.runtime.discover(ctxThrows, config, true);
    expect(providers.runtime.get()).toBeUndefined();
    expect(providers.runtime.view()).toMatchObject({ runtimes: [], engineIssue: 'unsupported' });
    expect(providers.runtime.view().codexDiagnostic).toBeUndefined();
  });

  it('distinguishes no candidates, single candidate, duplicate realpath, multiple distinct realpaths, and explicit paths', async () => {
    const emptyA = await mkdtemp(join(tmpdir(), 'dsh-codex-empty-a-'));
    const emptyB = await mkdtemp(join(tmpdir(), 'dsh-codex-empty-b-'));
    const dirA = await mkdtemp(join(tmpdir(), 'dsh-codex-dir-a-'));
    const dirB = await mkdtemp(join(tmpdir(), 'dsh-codex-dir-b-'));
    dirs.push(emptyA, emptyB, dirA, dirB);

    const ctx = makeContext('0.3.0-rc.4');
    const baseConfig = { ...Config({}).externalDispatch, enabled: true, codexRuntime: { source: 'local' as const } };

    // 1. No candidates -> codex-not-installed / engineIssue: missing.
    await expect(localPath(ctx, undefined, [emptyA, emptyB])).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });
    const emptyResolver = new CodexRuntimeResolver([emptyA, emptyB]);
    await emptyResolver.discover(ctx, baseConfig, true);
    expect(emptyResolver.view()).toMatchObject({ runtimes: [], engineIssue: 'missing' });

    const goodA = await makeExecutable('real-codex-a', '#!/bin/sh\necho pinned-a\n', 0o755);
    const goodB = await makeExecutable('real-codex-b', '#!/bin/sh\necho pinned-b\n', 0o755);
    const pinned = new Map([[goodA.sha256, '0.172.0'], [goodB.sha256, '0.153.4']]);
    const realVerify = programs.verifyProgram;

    // 2. Single candidate -> resolves and still verifies hash/permissions.
    const linkA = join(dirA, 'codex');
    await symlink(goodA.file, linkA);
    expect(await localPath(ctx, undefined, [emptyA, dirA])).toBe(linkA);
    vi.spyOn(programs, 'verifyProgram').mockImplementation((path) => realVerify(path, pinned));
    const singleResolver = new CodexRuntimeResolver([emptyA, dirA]);
    await singleResolver.discover(ctx, baseConfig, true);
    expect(singleResolver.get('local')?.version).toBe('0.172.0');
    expect(singleResolver.view()).toMatchObject({ runtimes: [{ source: 'local', version: '0.172.0' }], engineIssue: undefined });

    // 3. Duplicate symlinks to the same realpath -> deduplicated, not ambiguous.
    const linkB = join(dirB, 'codex');
    await symlink(goodA.file, linkB);
    expect(await localPath(ctx, undefined, [dirA, dirB])).toBe(linkA);
    const dupResolver = new CodexRuntimeResolver([dirA, dirB]);
    await dupResolver.discover(ctx, baseConfig, true);
    expect(dupResolver.get('local')?.version).toBe('0.172.0');

    // 4. Multiple distinct realpaths -> codex-ambiguous, never guesses or invokes verifyProgram (even with .app fallback).
    await unlink(linkB);
    await symlink(goodB.file, linkB);
    const ctxWithAppFallback = makeContext('0.3.0-rc.4', async () => '/Applications/DeepSeek Harness.app/Contents/codex');
    await expect(localPath(ctx, undefined, [dirA, dirB])).rejects.toMatchObject({ code: 'dsh-bot/codex-ambiguous' });
    await expect(localPath(ctxWithAppFallback, undefined, [dirA, dirB])).rejects.toMatchObject({ code: 'dsh-bot/codex-ambiguous' });
    vi.restoreAllMocks();
    const verifySpy = vi.spyOn(programs, 'verifyProgram').mockImplementation((path) => realVerify(path, pinned));
    const multiResolver = new CodexRuntimeResolver([dirA, dirB]);
    vi.spyOn(multiResolver.products, 'scan').mockResolvedValue();
    await multiResolver.discover(ctx, baseConfig, true);
    expect(verifySpy).not.toHaveBeenCalled();
    expect(multiResolver.get('local')).toBeUndefined();
    expect(multiResolver.view()).toMatchObject({ runtimes: [], engineIssue: 'ambiguous' });
    expect(multiResolver.codexDiagnostic()).toBeUndefined();

    // AcpDirectory reports ambiguous distinctly from missing and unsupported.
    const kernel = { assertOwnership() {}, assertReadable() {}, domain: { table: () => new Map() } };
    const registry = { config: { externalDispatch: baseConfig }, memoryOutlets: { kernel } } as unknown as DshBotRegistry;
    const directory = new AcpDirectory(ctx, registry, multiResolver, new AbortController().signal, async () => {});
    try {
      const listed = await directory.request({ op: 'list' });
      expect(listed.builtins.find(b => b.engine === 'codex')?.status).toBe('ambiguous');
    } finally {
      await directory.close();
    }

    // 5. Explicit path resolves multi-candidate ambiguity without relaxing verification.
    expect(await localPath(ctx, goodB.file, [dirA, dirB])).toBe(goodB.file);
    await multiResolver.discover(ctx, { ...baseConfig, codexRuntime: { source: 'local', path: goodB.file } }, true);
    expect(multiResolver.get('local')?.version).toBe('0.153.4');
    expect(multiResolver.view()).toMatchObject({ runtimes: [{ source: 'local', version: '0.153.4' }], engineIssue: undefined });

    // Explicit path pointing to an unverified binary still fails closed as unsupported.
    const untrusted = await makeExecutable('real-codex-untrusted', '#!/bin/sh\necho untrusted\n', 0o755);
    await multiResolver.discover(ctx, { ...baseConfig, codexRuntime: { source: 'local', path: untrusted.file } }, true);
    expect(multiResolver.get('local')).toBeUndefined();
    expect(multiResolver.view()).toMatchObject({ runtimes: [], engineIssue: 'unsupported' });

    // Non-absolute explicit path is rejected.
    await expect(localPath(ctx, 'relative/codex', [dirA, dirB])).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });
  });

  it('never falls back to or adopts .app/Contents/ executables during automatic local discovery', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-codex-appbundle-'));
    const emptyDir = join(root, 'empty');
    const dirWithAppLink = join(root, 'with-app-link');
    const dirStandalone = join(root, 'standalone');
    const appBinDir = join(root, 'Fake.app', 'Contents', 'Resources', 'bin');
    dirs.push(root);
    await Promise.all([
      mkdir(emptyDir, { recursive: true }),
      mkdir(dirWithAppLink, { recursive: true }),
      mkdir(dirStandalone, { recursive: true }),
      mkdir(appBinDir, { recursive: true }),
    ]);

    const appCodex = join(appBinDir, 'codex');
    const appBody = '#!/bin/sh\necho app-bundled\n';
    await writeFile(appCodex, appBody);
    await chmod(appCodex, 0o755);
    const appHash = createHash('sha256').update(appBody).digest('hex');

    const pathSymlinkToApp = join(dirWithAppLink, 'codex');
    await symlink(appCodex, pathSymlinkToApp);

    const standalone = await makeExecutable('standalone-codex', '#!/bin/sh\necho standalone\n', 0o755);
    const standaloneLink = join(dirStandalone, 'codex');
    await symlink(standalone.file, standaloneLink);

    const baseConfig = { ...Config({}).externalDispatch, enabled: true, codexRuntime: { source: 'local' as const } };
    const pinned = new Map([[appHash, '0.172.0'], [standalone.sha256, '0.172.0']]);
    const realVerify = programs.verifyProgram;

    // 1. Direct .app/Contents/ PATH hit with no standalone candidates -> never falls back to detected; fails closed as missing.
    const ctxDirectApp = makeContext('0.3.0-rc.4', async () => appCodex);
    await expect(localPath(ctxDirectApp, undefined, [emptyDir])).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });
    const verifySpy = vi.spyOn(programs, 'verifyProgram').mockImplementation((path) => realVerify(path, pinned));
    const resolverEmpty = new CodexRuntimeResolver([emptyDir]);
    vi.spyOn(resolverEmpty.products, 'scan').mockResolvedValue();
    await resolverEmpty.discover(ctxDirectApp, baseConfig, true);
    expect(verifySpy).not.toHaveBeenCalled();
    expect(resolverEmpty.view()).toMatchObject({ runtimes: [], engineIssue: 'missing' });

    // 2. Symlink outside .app/Contents/ pointing into .app/Contents/ via PATH or fallback dir -> also excluded (no symlink bypass).
    const ctxSymlinkToApp = makeContext('0.3.0-rc.4', async () => pathSymlinkToApp);
    await expect(localPath(ctxSymlinkToApp, undefined, [emptyDir, dirWithAppLink])).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });

    // 3. When .app/Contents/ is present alongside a unique standalone candidate, only the standalone candidate is selected and verified.
    expect(await localPath(ctxDirectApp, undefined, [dirWithAppLink, dirStandalone])).toBe(standaloneLink);
    expect(await localPath(ctxSymlinkToApp, undefined, [dirWithAppLink, dirStandalone])).toBe(standaloneLink);
    const resolverStandalone = new CodexRuntimeResolver([dirWithAppLink, dirStandalone]);
    vi.spyOn(resolverStandalone.products, 'scan').mockResolvedValue();
    await resolverStandalone.discover(ctxSymlinkToApp, baseConfig, true);
    expect(resolverStandalone.get('local')?.version).toBe('0.172.0');
    expect(verifySpy).toHaveBeenCalledTimes(1);
    expect(verifySpy).toHaveBeenCalledWith(standaloneLink);
  });
});

describe('Codex protocol and non-Codex engine diagnostics (platform-independent)', () => {
  it.each([
    ['unsupported account shape', 'account/read', { account: { type: 'apiKey' } }, 'dsh-bot/codex-unsupported'],
    ['malformed config/read reply', 'config/read', { config: 'not-an-object' }, 'dsh-bot/codex-unsupported'],
    ['unexpected sandbox property', 'thread/start', {
      cwd: '/project', model: 'test', modelProvider: 'openai', approvalPolicy: 'never',
      sandbox: { type: 'readOnly', networkAccess: false, unknownField: true },
      thread: { id: '9117a193-a63e-49b3-ba82-60c462adde09', ephemeral: true },
    }, 'dsh-bot/codex-unsupported'],
    ['non-ephemeral thread', 'thread/start', {
      cwd: '/project', model: 'test', modelProvider: 'openai', approvalPolicy: 'never',
      sandbox: { type: 'readOnly', networkAccess: false },
      thread: { id: '9117a193-a63e-49b3-ba82-60c462adde09', ephemeral: false },
    }, 'dsh-bot/codex-unsupported'],
    ['unexpected modelProvider', 'thread/start', {
      cwd: '/project', model: 'test', modelProvider: 'custom', approvalPolicy: 'never',
      sandbox: { type: 'readOnly', networkAccess: false },
      thread: { id: '9117a193-a63e-49b3-ba82-60c462adde09', ephemeral: true },
    }, 'dsh-bot/codex-unsupported'],
    ['malformed mcpServerStatus/list reply', 'mcpServerStatus/list', { data: [{ runtimeStatus: 'enabled', tools: {} }] }, 'dsh-bot/codex-unsupported'],
    ['unexpected exposed MCP tools', 'mcpServerStatus/list', { data: [{ runtimeStatus: 'disabled', tools: { shell: {} } }] }, 'dsh-bot/conflict'],
    ['paginated mcpServerStatus/list cursor', 'mcpServerStatus/list', { nextCursor: 'page-2', data: [] }, 'dsh-bot/conflict'],
  ] as const)('fails closed on protocol incompatibility (%s)', async (_label, targetMethod, reply, expectedCode) => {
    const calls: string[] = [];
    const wire = {
      start() {}, close() {}, notify() {},
      onRequest() {}, onNotification() {},
      async request(method: string): Promise<unknown> {
        calls.push(method);
        if (method === targetMethod) return reply;
        if (method === 'account/read') return { account: { type: 'chatgpt', email: 'user@example.invalid' } };
        if (method === 'config/read') return { config: {} };
        if (method === 'thread/start') {
          return {
            cwd: '/project', model: 'test', modelProvider: 'openai', approvalPolicy: 'never',
            sandbox: { type: 'readOnly', networkAccess: false },
            thread: { id: '9117a193-a63e-49b3-ba82-60c462adde09', ephemeral: true },
          };
        }
        if (method === 'mcpServerStatus/list') return { data: [] };
        return {};
      },
    };
    const child = { stdout: new PassThrough(), done: new Promise(() => {}), waitForExit: vi.fn(async () => true), terminate: vi.fn() };
    const session = new CodexThread(child as unknown as SubprocessHandle, wire, 5000);
    try {
      const opening = session.open('/project', 'test');
      if (expectedCode) await expect(opening).rejects.toMatchObject({ code: expectedCode });
      else await expect(opening).rejects.toThrow();
      expect(calls).not.toContain('turn/start');
      if (targetMethod === 'account/read') expect(calls).not.toContain('thread/start');
    } finally {
      session.close();
    }
  });

  it('reports generic unavailable (not codex-not-installed) when a non-Codex engine is unavailable while Codex is missing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-non-codex-err-'));
    try {
      const bot = { id: 'alpha', createdAt: 10, updatedAt: 10, name: 'Alpha', tools: { deny: [] } };
      const ctx = {
        get: () => undefined,
        on: () => () => {},
        logger: { warn: () => {} },
      } as unknown as Context;
      let engineIssue: 'missing' | 'ambiguous' | 'unsupported' = 'missing';
      const runtime = {
        discover: vi.fn(async () => {}),
        get: () => undefined,
        view: () => ({ runtimes: [], engineIssue, products: [], acp: [] }),
        products: { get: () => undefined, supports: () => false, acp: new Map() },
        codexDiagnostic: () => undefined,
      };
      const providers = {
        runtime,
        mount: vi.fn(async () => {}),
        codexChat: () => undefined,
        lookup: () => ({ status: 'absent' as const }),
        list: () => [],
        close: async () => {},
      } as unknown as DispatchProviders;
      const bots = {
        config: { externalDispatch: { enabled: true, maxTaskChars: 4000, resultPreviewChars: 512, acpIdleMs: 600000 } },
        get: async () => bot,
        botSnapshot: () => bot,
        invalidate: () => {},
        mainSessions: { boundSessionId: () => 'main-s1', boundMainSnapshot: () => ({ sessionId: 'main-s1' }) },
        memoryOutlets: {
          kernel: {
            epoch: 1,
            policyRevision: 1,
            blocked: false,
            assertOwnership: () => {},
            assertReadable: () => {},
            listeners: new Set(),
            subscribe: () => () => {},
            domain: { table: () => ({ get: () => undefined, entries: () => [] }) },
          },
        },
      } as unknown as DshBotRegistry;

      const service = new ExternalDispatch(ctx, bots, providers);
      try {
        await expect(
          service.request({ botId: 'alpha', botCreatedAt: 10 }, {
            op: 'inspectChat',
            engine: 'claude-code',
            source: 'local',
            sessionId: 'main-s1',
            directory: dir,
            access: 'read-only',
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });

        await expect(
          service.request({ botId: 'alpha', botCreatedAt: 10 }, {
            op: 'inspectChat',
            engine: 'opencode',
            source: 'local',
            sessionId: 'main-s1',
            directory: dir,
            access: 'read-only',
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });

        await expect(
          service.request({ botId: 'alpha', botCreatedAt: 10 }, {
            op: 'inspectChat',
            source: 'local',
            sessionId: 'main-s1',
            directory: dir,
            access: 'read-only',
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });

        await expect(
          service.request({ botId: 'alpha', botCreatedAt: 10 }, {
            op: 'inspectChat',
            engine: 'codex',
            source: 'local',
            sessionId: 'main-s1',
            directory: dir,
            access: 'read-only',
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/codex-not-installed' });

        engineIssue = 'ambiguous';
        await expect(
          service.request({ botId: 'alpha', botCreatedAt: 10 }, {
            op: 'inspectChat',
            engine: 'codex',
            source: 'local',
            sessionId: 'main-s1',
            directory: dir,
            access: 'read-only',
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/codex-ambiguous' });

        engineIssue = 'unsupported';
        await expect(
          service.request({ botId: 'alpha', botCreatedAt: 10 }, {
            op: 'inspectChat',
            engine: 'codex',
            source: 'local',
            sessionId: 'main-s1',
            directory: dir,
            access: 'read-only',
          }),
        ).rejects.toMatchObject({ code: 'dsh-bot/codex-unsupported' });
      } finally {
        await service.close();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
