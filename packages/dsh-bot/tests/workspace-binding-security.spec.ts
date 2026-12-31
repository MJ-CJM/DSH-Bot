/**
 * Round-2 F1–F8 workspace-binding security, resilience, lifecycle, and real-chain regressions.
 * Imports directly from `../src/...` so it verifies live source changes in isolated `os.tmpdir()`
 * directories without touching shared build artifacts, `.dsh-dev/`, or `~/.dsh`.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import type {} from '@deepseek-ai/dsh-working-directory';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm';
import { canonicalPath, writableRoots } from '@deepseek-ai/dsh-sandbox';
import { bindScopeParent, createScope, scopeChainOf, scopeOf, scopeTarget } from '@deepseek-ai/dsh-scope';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import ApprovalService from '@deepseek-ai/dsh-user-approval';
import { WorkspaceRegistry } from '@deepseek-ai/dsh-workspace';
import { describe, expect, it, vi } from 'vitest';
import * as botContext from '../src/host/bot-context.js';
import { Capabilities } from '../src/host/capabilities/service.js';
import { directoryAccess } from '../src/host/common/workspace-write-root.js';
import { GroupDeletionService } from '../src/host/groups/deletion.js';
import { engines, type GroupEngines } from '../src/host/groups/engines.js';
import { GroupMembers } from '../src/host/groups/members.js';
import { groupsDomain } from '../src/host/groups/model.js';
import { executeRootSetup } from '../src/host/groups/root-guard.js';
import { GroupRoots } from '../src/host/groups/roots.js';
import { Groups } from '../src/host/groups/service.js';
import { GroupState } from '../src/host/groups/state.js';
import {
  BotHomes,
  GroupWorkspaces,
  groupWorkspaceDirName,
  HomeRemovalReview,
  isManagedWorkspacePath,
  isManagedWorkspacePathSync,
  resolveUserCwd,
  validateDefaultCwd,
} from '../src/host/home.js';
import { MainSessions, mainSessionDomain } from '../src/host/main-session.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { workspaceDirectory, capturePrivateWorkspace, cleanupDeletedPrivateWorkspace, finalizePrivateHomeRemoval } from '../src/host/registry/private-workspace.js';
import { Config as RegistryConfig } from '../src/host/registry-config.js';
import { openBotStores } from '../src/host/store.js';
import { Supergroup, supergroupDomain } from '../src/host/supergroup/service.js';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { BOT_MANAGE_TOOL_NAME, registerBotManageTool } from '../src/host/tools/bot-manage.js';
import { GROUP_ROOT_PRESET, groupKey, type GroupRecord } from '../src/shared/groups.js';
import { botCreateSchema, botSchema } from '../src/shared/schema.js';
import { formatConversationDirectoryLabel, isManagedInternalWorkspacePath } from '../src/shared/workspace-paths.js';

function insideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

async function withIsolatedTemp(run: (dirs: { base: string; dshHome: string; dataDir: string; userDir: string }) => Promise<void>) {
  const rawBase = await mkdtemp(join(tmpdir(), 'dsh-bot-ws-sec-'));
  const base = await realpath(rawBase);
  const dshHome = join(base, 'dsh-home');
  const dataDir = join(base, 'custom-data-dir');
  const userDir = join(base, 'user-project');
  await mkdir(dshHome, { recursive: true, mode: 0o700 });
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  await mkdir(userDir, { recursive: true, mode: 0o755 });
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = dshHome;
  try {
    await run({ base, dshHome, dataDir, userDir });
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
    await rm(base, { recursive: true, force: true });
  }
}

describe('Workspace binding security, canonicalization, resilience, and lifecycle (F1–F8)', () => {
  it('F1: rejects direct and symlinked managed/internal paths in resolveUserCwd, validateDefaultCwd, isManagedWorkspacePath, and BotStore', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const homes = new BotHomes(dshHome);
      const groupWorkspaces = new GroupWorkspaces(dshHome);
      const sharedBots = (await homes.ensureRoot()).path;
      const otherHome = (await homes.ensure('other-bot')).path;
      const otherSkills = join(dshHome, 'dsh-bot', 'bots', 'other-bot', 'skills');
      const botFiles = join(dshHome, 'dsh-bot', 'bot-files', 'other-bot');
      const profilesDir = join(dshHome, 'profiles');
      const sessionsDir = join(dshHome, 'sessions');
      const storageDir = join(dshHome, 'storage');
      const storagesDir = join(dshHome, 'storages');
      const credentialsDir = join(dshHome, 'credentials');
      const cacheDir = join(dshHome, 'cache');
      const logsDir = join(dshHome, 'logs');
      const futureInternalDir = join(dshHome, 'future-dsh-state');
      const groupId = `group:${createHash('sha256').update('sec-group').digest('hex')}`;
      const otherGroup = (await groupWorkspaces.ensure(groupId, 'Secret Group')).path;
      const ownersDir = join(dshHome, 'dsh-bot', 'groups', '.owners');
      for (const dir of [
        otherSkills,
        botFiles,
        profilesDir,
        sessionsDir,
        storageDir,
        storagesDir,
        credentialsDir,
        cacheDir,
        logsDir,
        futureInternalDir,
      ]) {
        await mkdir(dir, { recursive: true });
      }
      const dataSub = join(dataDir, 'bots', 'alpha', 'skills');
      await mkdir(dataSub, { recursive: true });

      const forbiddenTargets = [
        dshHome,
        join(dshHome, 'dsh-bot'),
        sharedBots,
        otherHome,
        otherSkills,
        botFiles,
        join(dshHome, 'dsh-bot', 'groups'),
        ownersDir,
        otherGroup,
        profilesDir,
        sessionsDir,
        storageDir,
        storagesDir,
        credentialsDir,
        cacheDir,
        logsDir,
        futureInternalDir,
        dataDir,
        dataSub,
      ];
      const opts = { dshHome, dataDir };

      for (const [index, target] of forbiddenTargets.entries()) {
        await expect(resolveUserCwd(target, opts)).rejects.toMatchObject({ code: 'bot/invalid' });
        await expect(validateDefaultCwd(target, opts)).rejects.toMatchObject({ code: 'bot/invalid' });
        expect(await isManagedWorkspacePath(target, opts)).toBe(true);
        expect(isManagedWorkspacePathSync(target, opts)).toBe(true);

        // Symlink pointing directly to the forbidden target must also be rejected!
        const linkPath = join(base, `escape-link-${index}`);
        await symlink(target, linkPath, 'dir');
        await expect(resolveUserCwd(linkPath, opts)).rejects.toMatchObject({ code: 'bot/invalid' });
        await expect(validateDefaultCwd(linkPath, opts)).rejects.toMatchObject({ code: 'bot/invalid' });
        expect(await isManagedWorkspacePath(linkPath, opts)).toBe(true);
        expect(isManagedWorkspacePathSync(linkPath, opts)).toBe(true);
      }

      // Fail-closed: non-existent, relative, NUL, and parent traversal paths are treated as managed.
      expect(await isManagedWorkspacePath(join(base, 'does-not-exist'), opts)).toBe(true);
      expect(await isManagedWorkspacePath('./relative', opts)).toBe(true);
      expect(await isManagedWorkspacePath(`${userDir}\0bad`, opts)).toBe(true);
      expect(await isManagedWorkspacePath(`${userDir}/sub/../user-project`, opts)).toBe(true);
      expect(isManagedWorkspacePathSync(join(base, 'does-not-exist'), opts)).toBe(true);
      expect(isManagedWorkspacePathSync('./relative', opts)).toBe(true);
      expect(isManagedWorkspacePathSync(`${userDir}\0bad`, opts)).toBe(true);
      expect(isManagedWorkspacePathSync(`${userDir}/sub/../user-project`, opts)).toBe(true);

      // Legitimate user directory and ordinary user symlink are accepted and canonicalized;
      // direct regular file and symlink pointing to a regular file fail closed synchronously.
      const userLink = join(base, 'user-project-link');
      await symlink(userDir, userLink, 'dir');
      const userFile = join(userDir, 'regular.txt');
      await writeFile(userFile, 'plain-file', 'utf8');
      const fileLink = join(base, 'regular-file-link');
      await symlink(userFile, fileLink, 'file');
      expect(await isManagedWorkspacePath(userDir, opts)).toBe(false);
      expect(await isManagedWorkspacePath(userLink, opts)).toBe(false);
      expect(isManagedWorkspacePathSync(userDir, opts)).toBe(false);
      expect(isManagedWorkspacePathSync(userLink, opts)).toBe(false);
      expect(isManagedWorkspacePathSync(userFile, opts)).toBe(true);
      expect(isManagedWorkspacePathSync(fileLink, opts)).toBe(true);
      expect(await resolveUserCwd(`${userDir}/`, opts)).toBe(userDir);
      expect(await resolveUserCwd(userLink, opts)).toBe(userDir);

      // BotStore enforces F1 and canonicalizes F2 on create & update.
      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'store-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();
        const stores = await openBotStores(ctx, { cwdOptions: opts });
        try {
          await expect(stores.bots.create({ id: 'bad1', name: 'Bad', defaultCwd: otherHome })).rejects.toMatchObject({ code: 'bot/invalid' });
          await expect(stores.bots.create({ id: 'bad2', name: 'Bad', defaultCwd: join(base, 'escape-link-3') })).rejects.toMatchObject({ code: 'bot/invalid' });
          const okBot = await stores.bots.create({ id: 'good', name: 'Good', defaultCwd: userLink });
          expect(okBot.defaultCwd).toBe(userDir);
          await expect(stores.bots.update('good', { defaultCwd: ownersDir })).rejects.toMatchObject({ code: 'bot/invalid' });
          const cleared = await stores.bots.update('good', { defaultCwd: null });
          expect(cleared.defaultCwd).toBeUndefined();

          // Legacy Bot with a vanished defaultCwd still allows unrelated field updates and explicit clearing,
          // while setting an invalid/vanished defaultCwd still fails.
          const ephemeral = join(base, 'ephemeral-cwd');
          await mkdir(ephemeral, { recursive: true });
          await stores.bots.create({ id: 'legacy-cwd', name: 'Legacy', defaultCwd: ephemeral });
          await rm(ephemeral, { recursive: true, force: true });
          const renamed = await stores.bots.update('legacy-cwd', { name: 'Legacy Renamed' });
          expect(renamed.name).toBe('Legacy Renamed');
          expect(renamed.defaultCwd).toBe(ephemeral);
          await expect(stores.bots.update('legacy-cwd', { defaultCwd: ephemeral })).rejects.toMatchObject({ code: 'bot/invalid' });
          const clearedLegacy = await stores.bots.update('legacy-cwd', { defaultCwd: null });
          expect(clearedLegacy.defaultCwd).toBeUndefined();
        } finally {
          await stores.close();
        }
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F1: bot_manage pre-rejects managed/symlink defaultCwd before approval and shows resolved path in both languages', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const ctx = new Context();
      try {
        await ctx.plugin(SystemPrompt, {}).await();
        await ctx.plugin(ToolRuntime, { mode: 'native' }).await();
        await ctx.plugin(ApprovalService, { policy: 'ask' }).await();
        const otherHome = (await new BotHomes(dshHome).ensure('other-bot')).path;
        const escapeLink = join(base, 'escape-to-other');
        await symlink(otherHome, escapeLink, 'dir');
        const userLink = join(base, 'link-to-user');
        await symlink(userDir, userLink, 'dir');

        const seen: Array<{ reason?: string; displayReason?: Readonly<Record<string, string>> }> = [];
        ctx.on('approval/request', async req => {
          seen.push(req);
          return 'rejected';
        });

        const alpha = botSchema.parse({ ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha' }), createdAt: 1, updatedAt: 1, schemaVersion: 1 });
        const registry = {
          config: RegistryConfig({ dataDir }),
          list: async () => [alpha],
          get: async () => alpha,
          create: vi.fn(),
          update: vi.fn(),
          remove: vi.fn(),
          memoryFor: () => ({ count: async () => 0 }),
          resolveUserCwd: (p: string) => resolveUserCwd(p, { dshHome, dataDir }),
        };
        const liveAgents = new Map<SessionId, Agent>();
        ctx.provide('agents', { get: (id: SessionId) => liveAgents.get(id) } as unknown as Context['agents']);
        ctx.provide('agentPresets', { composedPreset: () => 'standard' } as unknown as Context['agentPresets']);

        let owner!: Context;
        await ctx.plugin({
          inject: ['tools', 'systemPrompt', 'agents', 'agentPresets'],
          apply(injected: Context) { owner = injected; },
        }).await();

        const id = SessionId('bm-session-1');
        const session = Session.create(id, undefined, { version: 4, id, createdAt: Date.now(), isSeeded: false, agentPreset: 'standard' });
        session.append('turn/start', { turn: 1 });
        const agentObj = { id: 'bm-agent-1', ctx: owner, session } as unknown as Agent;
        const scope = createScope(owner, agentObj);
        (agentObj as { ctx: Context }).ctx = scope.ctx;
        liveAgents.set(id, agentObj);
        const dispose = registerBotManageTool(agentObj, registry as never);
        try {
          // Managed paths & symlinks must be rejected BEFORE approval/request is ever triggered.
          for (const badCwd of [otherHome, escapeLink, dshHome, dataDir]) {
            const res = await ctx.tools.execute({
              callId: ToolCallId(`bad-${badCwd}`),
              name: BOT_MANAGE_TOOL_NAME,
              agent: agentObj,
              arguments: { action: 'create', input: { id: 'new-bot', name: 'New', defaultCwd: badCwd } },
              signal: new AbortController().signal,
            });
            expect(res.isError).toBe(true);
          }
          expect(seen).toHaveLength(0);

          // Valid user symlink passes validation and displays the canonical resolved path in both en & zh approval prompts.
          const askRes = await ctx.tools.execute({
            callId: ToolCallId('good-cwd'),
            name: BOT_MANAGE_TOOL_NAME,
            agent: agentObj,
            arguments: { action: 'update', id: 'alpha', input: { defaultCwd: userLink } },
            signal: new AbortController().signal,
          });
          expect(askRes.isError).toBe(true); // rejected by our approval handler
          expect(seen).toHaveLength(1);
          expect(seen[0]?.displayReason?.en).toContain(JSON.stringify(userDir));
          expect(seen[0]?.displayReason?.zh).toContain(JSON.stringify(userDir));
          expect(seen[0]?.reason).toContain(JSON.stringify(userDir));
        } finally {
          dispose();
        }
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F1: MainSessions.changeWorkingDirectory enforces managed-dir guards on read-only and write switches, canonicalizes symlinks, and fails closed on restoreWritableDirectory', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'main-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();
        const homes = new BotHomes(dshHome);
        const alphaHome = (await homes.ensure('alpha')).path;
        const betaHome = (await homes.ensure('beta')).path;
        const storagesDir = join(dshHome, 'storages');
        const credentialsDir = join(dshHome, 'credentials');
        await mkdir(storagesDir, { recursive: true });
        await mkdir(credentialsDir, { recursive: true });
        const escapeLink = join(base, 'beta-link');
        await symlink(betaHome, escapeLink, 'dir');
        const userLink = join(base, 'user-link');
        await symlink(userDir, userLink, 'dir');
        const ownHomeLink = join(base, 'alpha-own-link');
        await symlink(alphaHome, ownHomeLink, 'dir');

        const bot = botSchema.parse({ ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha' }), createdAt: 10, updatedAt: 10, schemaVersion: 1 });
        const bots = {
          config: RegistryConfig({ dataDir, presetIdPrefix: 'bot-' }),
          get: async () => bot,
          botSnapshot: (id: string, createdAt: number) => (id === 'alpha' && createdAt === 10 ? bot : undefined),
          invalidate: () => {},
          isManagedWorkspacePath: (p: string) => isManagedWorkspacePath(p, { dshHome, dataDir }),
          isManagedWorkspacePathSync: (p: string) => isManagedWorkspacePathSync(p, { dshHome, dataDir }),
          ensureBotWorkspace: async () => ({ workspaceId: 'ws-alpha', path: alphaHome }),
          ensureBotsWorkspace: async () => ({ workspaceId: 'ws-bots', path: join(dshHome, 'dsh-bot', 'bots') }),
        } as unknown as DshBotRegistry;

        const sid = SessionId('main-alpha-sec');
        const session = Session.create(sid, undefined, {
          version: 4, id: sid, createdAt: 20, cwd: alphaHome, agentPreset: 'bot-alpha', isSeeded: false,
        });
        let liveCwd = alphaHome;
        const setSpy = vi.fn(async (_agent: Agent, next: string) => {
          session.append('working-directory/change', { cwd: next });
          liveCwd = next;
          return next;
        });
        const registerWritableRoot = vi.fn(() => () => {});
        ctx.provide('sessions', { get: (id: SessionId) => (id === sid ? session : undefined), flush: async () => true } as unknown as Context['sessions']);
        ctx.provide('sessionProjections', { snapshot: () => ({ values: { agentPreset: 'bot-alpha' } }) } as unknown as Context['sessionProjections']);
        ctx.provide('workspaceRegistry', { list: () => [], archivedSessionIds: [], get: () => undefined } as unknown as Context['workspaceRegistry']);
        ctx.provide('workingDirectory', { get: () => liveCwd, set: setSpy } as unknown as Context['workingDirectory']);
        ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'workspace-write', workspaceRoot: alphaHome }), registerWritableRoot } as unknown as Context['sandboxPolicy']);

        const agent = {
          id: sid,
          session,
          ctx,
          inbox: { nextTurn: [], nextStep: [], remove: () => {} },
          runMaintenance: <T>(work: (signal: AbortSignal) => Promise<T>) => work(new AbortController().signal),
        } as unknown as Agent;
        ctx.provide('agents', { get: (id: SessionId) => (id === sid ? agent : undefined) } as unknown as Context['agents']);
        bindings.set(agent, { botId: 'alpha', botCreatedAt: 10 });

        const mains = new MainSessions(ctx, bots);
        await mains.start();
        try {
          const mainDomain = ctx.storageDomain.get(mainSessionDomain.name);
          assert.ok(mainDomain);
          const bindingKey = JSON.stringify(['alpha', 10]);
          await mainDomain.table('bindings').put(bindingKey, {
            botId: 'alpha', botCreatedAt: 10, sessionId: sid,
          });

          // Refuses BOTH allowWrite=true and allowWrite=false for sibling homes, symlinks, DSH_HOME internals, dataDir, relative/traversal paths.
          for (const allowWrite of [true, false]) {
            for (const blocked of [betaHome, escapeLink, storagesDir, credentialsDir, dataDir, './relative', `${userDir}/../user-project`, join(base, 'missing')]) {
              await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, blocked, allowWrite))
                .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
            }
          }
          expect(setSpy).not.toHaveBeenCalled();
          expect(registerWritableRoot).not.toHaveBeenCalled();

          // Switching via user symlink canonicalizes to realpath BEFORE working.set for allowWrite=false (no grant) and allowWrite=true (persists canonical userDir).
          expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, userLink, false)).toBe(userDir);
          expect(setSpy).toHaveBeenLastCalledWith(agent, userDir, expect.any(AbortSignal));
          expect(registerWritableRoot).not.toHaveBeenCalled();
          expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, ownHomeLink, false)).toBe(alphaHome);

          expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, userLink, true)).toBe(userDir);
          expect(setSpy).toHaveBeenLastCalledWith(agent, userDir, expect.any(AbortSignal));
          expect(registerWritableRoot).toHaveBeenCalledExactlyOnceWith(session, userDir);
          const persistedGrant = (mainDomain.table('bindings').get(bindingKey) as { writableDirectory?: { path: string } } | undefined)?.writableDirectory;
          expect(persistedGrant?.path).toBe(userDir);

          // Repointing userLink to betaHome afterward cannot redirect the persisted canonical grant.
          await unlink(userLink);
          await symlink(betaHome, userLink, 'dir');
          mains.releaseWritableDirectory(session);
          mains.restoreWritableDirectory(agent, { botId: 'alpha', botCreatedAt: 10 });
          expect(registerWritableRoot).toHaveBeenCalledTimes(2);
          expect(registerWritableRoot).toHaveBeenLastCalledWith(session, userDir);

          // Returning to own session.header.cwd (even via symlink) is allowed for both allowWrite=false and true without minting extra grant.
          expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, ownHomeLink, false)).toBe(alphaHome);
          expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, ownHomeLink, true)).toBe(alphaHome);
          expect((mainDomain.table('bindings').get(bindingKey) as { writableDirectory?: unknown } | undefined)?.writableDirectory).toBeUndefined();

          // restoreWritableDirectory fails closed if storage holds an unnormalized symlink (even to userDir), a managed path, or a vanished dir!
          const freshUserLink = join(base, 'persisted-symlink-grant');
          await symlink(userDir, freshUserLink, 'dir');
          for (const tamperedPath of [freshUserLink, betaHome, storagesDir, join(base, 'vanished-grant')]) {
            session.append('working-directory/change', { cwd: tamperedPath });
            liveCwd = tamperedPath;
            const latestSeq = session.snapshotEvents().findLast(e => e.type === 'working-directory/change')?.seq ?? -1;
            await mainDomain.table('bindings').put(bindingKey, {
              botId: 'alpha',
              botCreatedAt: 10,
              sessionId: sid,
              writableDirectory: { path: tamperedPath, sessionCreatedAt: 20, directorySeq: latestSeq },
            });
            mains.releaseWritableDirectory(session);
            const beforeCalls = registerWritableRoot.mock.calls.length;
            mains.restoreWritableDirectory(agent, { botId: 'alpha', botCreatedAt: 10 });
            expect(registerWritableRoot).toHaveBeenCalledTimes(beforeCalls);
          }
        } finally {
          await mains.close();
        }
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F9: private workspace cleanup succeeds against real WorkspaceRegistry even after Bot private home is deleted on disk', async () =>
    withIsolatedTemp(async ({ base, dshHome, userDir }) => {
      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'ws-cleanup-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();

        const homes = new BotHomes(dshHome);
        const alphaHome = (await homes.ensure('alpha')).path;
        const betaHome = (await homes.ensure('beta')).path;
        const activeSid = SessionId('beta-active-session');
        const archivedSid = SessionId('alpha-archived-session');
        const storedHeaders = [
          { header: { version: 4, id: archivedSid, createdAt: 100, cwd: alphaHome, isSeeded: false } },
          { header: { version: 4, id: activeSid, createdAt: 100, cwd: betaHome, isSeeded: false } },
        ];
        ctx.provide('sessionPersistence', {
          list: async () => storedHeaders,
          stat: async (id: SessionId) => storedHeaders.find(entry => entry.header.id === id),
        } as unknown as Context['sessionPersistence']);
        await ctx.plugin(WorkspaceRegistry).await();

        const wsRegistry = ctx.workspaceRegistry;
        const alphaWs = await wsRegistry.create(alphaHome, 'Alpha');
        const betaWs = await wsRegistry.create(betaHome, 'Beta');
        const userWs = await wsRegistry.create(userDir, 'User Repo');
        await alphaWs.attachSession(archivedSid);
        await wsRegistry.archiveSession(archivedSid);
        await betaWs.attachSession(activeSid);

        // 1. Capture before removal, physically delete alphaHome, confirm resolveByPath rejects ENOENT,
        // and verify cleanupDeletedPrivateWorkspace still removes alpha's registration cleanly!
        const capturedAlpha = await capturePrivateWorkspace(wsRegistry, alphaHome);
        expect(capturedAlpha).toEqual({ id: alphaWs.id, path: alphaHome });
        const removeAlpha = await homes.prepareRemoval('alpha');
        await removeAlpha();
        await expect(wsRegistry.resolveByPath(alphaHome)).rejects.toMatchObject({ code: 'ENOENT' });

        expect(await cleanupDeletedPrivateWorkspace(wsRegistry, alphaHome, capturedAlpha)).toBe(true);
        expect(wsRegistry.get(alphaWs.id)).toBeUndefined();
        expect(wsRegistry.list().some(entry => entry.path === alphaHome)).toBe(false);

        // 2. When an unarchived active session still belongs to the workspace, cleanup preserves the registration!
        const capturedBeta = await capturePrivateWorkspace(wsRegistry, betaHome);
        expect(capturedBeta).toEqual({ id: betaWs.id, path: betaHome });
        const removeBeta = await homes.prepareRemoval('beta');
        await removeBeta();
        await expect(wsRegistry.resolveByPath(betaHome)).rejects.toMatchObject({ code: 'ENOENT' });

        expect(await cleanupDeletedPrivateWorkspace(wsRegistry, betaHome, capturedBeta)).toBe(false);
        expect(wsRegistry.get(betaWs.id)).toBeDefined();

        // 3. Unrelated user workspace is never touched.
        expect(wsRegistry.get(userWs.id)).toBeDefined();
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F2: GroupMembers.create persists canonical realpath cwd, survives symlink retargeting, and aligns directoryAccess', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const altProject = join(base, 'other-user-project');
      await mkdir(altProject, { recursive: true });
      const userLink = join(base, 'project-symlink');
      await symlink(userDir, userLink, 'dir');

      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'group-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();
        const domain = await ctx.storageDomain.open(groupsDomain);
        const createdMetaCwds: string[] = [];
        const botA = botSchema.parse({ ...botCreateSchema.parse({ id: 'bot-a', name: 'A' }), createdAt: 1, updatedAt: 1, schemaVersion: 1 });
        const botB = botSchema.parse({ ...botCreateSchema.parse({ id: 'bot-b', name: 'B' }), createdAt: 1, updatedAt: 1, schemaVersion: 1 });
        const registry = {
          config: RegistryConfig({ dataDir, groupMaxMembers: 8 }),
          get: async (id: string) => (id === 'bot-a' ? botA : botB),
          list: async () => [botA, botB],
          status: async () => [{ id: 'bot-a', preset: { state: 'ok' } }, { id: 'bot-b', preset: { state: 'ok' } }],
          resolveUserCwd: (p: string) => resolveUserCwd(p, { dshHome, dataDir }),
          isManagedGroupDirectory: (p: string) => new GroupWorkspaces(dshHome).isManagedGroupDirectory(p),
          ensureGroupWorkspace: (id: string, name?: string) => new GroupWorkspaces(dshHome).ensure(id, name),
          invalidate: () => {},
        } as unknown as DshBotRegistry;

        const liveAgents = new Map<SessionId, Agent>();
        ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'mock', model: 'm' }) } as unknown as Context['agentDefaultModel']);
        ctx.provide('agents', {
          get: (id: SessionId) => liveAgents.get(id),
          create: async (opts: { sessionId: SessionId; meta: { cwd: string } }) => {
            createdMetaCwds.push(opts.meta.cwd);
            const session = Session.create(opts.sessionId, undefined, {
              version: 4, id: opts.sessionId, createdAt: Date.now(), cwd: opts.meta.cwd, agentPreset: GROUP_ROOT_PRESET, isSeeded: false,
            });
            const agent = { id: opts.sessionId, session, ctx } as unknown as Agent;
            liveAgents.set(opts.sessionId, agent);
            return { agent, dispose: async () => { liveAgents.delete(opts.sessionId); } };
          },
        } as unknown as Context['agents']);
        ctx.provide('sessions', { flush: async () => true, get: (id: SessionId) => liveAgents.get(id)?.session } as unknown as Context['sessions']);
        ctx.provide('sandboxPolicy', { resolve: ({ session }: { session: Session }) => ({ mode: 'workspace-write', workspaceRoot: session.header.cwd }) } as unknown as Context['sandboxPolicy']);

        const state = new GroupState(ctx, registry, domain, () => {});
        const roots = new GroupRoots(state);
        vi.spyOn(roots, 'initialize').mockResolvedValue();
        const members = new GroupMembers(state, roots);
        try {
          const group = await members.create({
            operationId: 'canon-group-op',
            name: 'Canonical Group',
            cwd: `${userLink}/`,
            members: [{ botId: 'bot-a', botCreatedAt: 1 }, { botId: 'bot-b', botCreatedAt: 1 }],
            mode: 'natural',
            historyConfirmed: true,
          });
          expect(group.cwd).toBe(userDir);
          expect(createdMetaCwds).toEqual([userDir]);

          // Repointing the symlink afterwards does not change the persisted canonical group cwd.
          await unlink(userLink);
          await symlink(altProject, userLink, 'dir');
          expect(domain.table('groups').get(group.id)?.cwd).toBe(userDir);

          // Real directoryAccess agrees on canonical path (writable).
          const rootAgent = liveAgents.get(group.rootSessionId as SessionId);
          assert.ok(rootAgent);
          expect(directoryAccess(rootAgent, group.cwd)).toBe('writable');

          // Managed/symlink targets are rejected at GroupMembers.create too.
          const otherHome = (await new BotHomes(dshHome).ensure('bot-a')).path;
          await expect(members.create({
            operationId: 'bad-group-op',
            name: 'Bad Group',
            cwd: otherHome,
            members: [{ botId: 'bot-a', botCreatedAt: 1 }, { botId: 'bot-b', botCreatedAt: 1 }],
            mode: 'natural',
            historyConfirmed: true,
          })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        } finally {
          await domain.close();
        }
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F3: Supergroup inherits live workingDirectory for user projects and fails closed to isolated group dir for managed/broken paths', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const homes = new BotHomes(dshHome);
      const alphaHome = (await homes.ensure('alpha')).path;
      const groupWorkspaces = new GroupWorkspaces(dshHome);
      const existingGroupDir = (await groupWorkspaces.ensure(`group:${'b'.repeat(64)}`, 'Existing')).path;

      const runCase = async (options: {
        headerCwd?: string;
        liveCwd?: string;
        hasManagedChecker?: boolean;
        checkerThrows?: boolean;
      }) => {
        const ctx = new Context();
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, `sg-${Math.random().toString(36).slice(2)}`) }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();
        const domain = await ctx.storageDomain.open(supergroupDomain);
        try {
          const bots = ['alpha', 'beta'].map(id => ({ id, createdAt: 1, updatedAt: 1, name: id, tools: { deny: [] } }));
          const messages = [{ type: 'user/message', seq: 1, data: { id: 'human-1', source: { kind: 'user' }, content: [{ type: 'text', text: 'Analyze project' }] } }];
          const agentCtx = { get: (name: string) => (name === 'workingDirectory' && options.liveCwd !== undefined ? { get: () => options.liveCwd } : undefined) };
          const agent = {
            id: 'main-alpha',
            ctx: agentCtx,
            session: { id: 'main-alpha', header: { ...(options.headerCwd ? { cwd: options.headerCwd } : {}) }, snapshotEvents: () => messages },
          } as unknown as Agent;
          bindings.set(agent, { botId: 'alpha', botCreatedAt: 1 });

          let receivedCreate: Record<string, unknown> | undefined;
          const group = { id: 'g', createdAt: 3, revision: 1, membershipRevision: 1, name: 'G', mode: 'natural', rootSessionId: 'gr' };
          const groups = {
            setExpertHandler: () => () => {},
            createSupergroup: async (input: Record<string, unknown>, authority: { check(): Promise<void> }) => {
              await authority.check();
              receivedCreate = input;
              return { ...group };
            },
            refreshSupergroupAuthority: async () => {},
            view: async () => ({
              group: { ...group },
              members: [{ id: 'm1', enabled: true, bot: { botId: 'beta', botCreatedAt: 1 } }],
              turns: [{ id: 't1', state: 'idle', revision: 1 }],
              deliveries: [{ turnId: 't1', state: 'completed' }],
              messages: [{ authorKind: 'bot', turnId: 't1', text: 'Done' }],
            }),
            sendSupergroup: async () => ({ id: 't1', state: 'running', revision: 1 }),
            waitForTurn: async () => {},
            cancel: async () => {},
            drain: async () => {},
          };
          const registry: Record<string, unknown> = {
            config: { supergroup: { enabled: true, maxMembers: 4, maxExperts: 16, maxRequests: 24, timeoutMs: 300000, allowedBotIds: [] } },
            invalidate() {},
            get: async (id: string) => {
              const found = bots.find(b => b.id === id);
              assert.ok(found, `Unknown bot: ${id}`);
              return found;
            },
            list: async () => bots,
            status: async () => bots.map(b => ({ id: b.id, preset: { state: 'ok' } })),
            mainSessions: { find: async () => ({ sessionId: agent.id }) },
            memoryKernel: {},
            memoryOutlets: {
              draft: (_o: string, _ow: unknown, _s: string, _i: string, _t: unknown, content: string) => ({ content, label: { readers: 'unchanged-intersection' } }),
              admit: async () => 'flow-1',
              inherit: async () => {},
              dispatch: async (_id: string, send: () => unknown, _s: unknown, check: () => Promise<void>) => { await check(); return send(); },
            },
            resolveUserCwd: (p: string) => resolveUserCwd(p, { dshHome, dataDir }),
          };
          if (options.hasManagedChecker !== false) {
            registry.isManagedWorkspacePath = options.checkerThrows
              ? async () => { throw new Error('disk offline'); }
              : (p: string) => isManagedWorkspacePath(p, { dshHome, dataDir });
          }
          ctx.provide('agents', { get: (id: string) => (id === agent.id ? agent : undefined) } as unknown as Context['agents']);
          const service = new Supergroup(ctx, registry as unknown as DshBotRegistry, groups as never, domain);
          await service.start();
          try {
            const result = await service.invoke(agent, { action: 'start', memberIds: ['beta'] }, new AbortController().signal);
            expect(result).toMatchObject({ state: 'completed' });
            return receivedCreate;
          } finally {
            await service.close();
          }
        } finally {
          await domain.close();
          await ctx.fiber.dispose();
        }
      };

      // 1. Origin in Bot private home -> omits cwd (allocates isolated group workspace).
      expect(await runCase({ headerCwd: alphaHome })).not.toHaveProperty('cwd');
      // 2. Origin in managed groups/ dir -> omits cwd.
      expect(await runCase({ headerCwd: existingGroupDir })).not.toHaveProperty('cwd');
      // 3. Origin started in Bot private home, then cd'd to user project -> inherits canonical userDir!
      const userLink = join(base, 'sg-project-link');
      await symlink(userDir, userLink, 'dir');
      expect((await runCase({ headerCwd: alphaHome, liveCwd: userLink }))?.cwd).toBe(userDir);
      // 4. Fail-closed when checker throws, checker missing, or path vanished.
      expect(await runCase({ headerCwd: userDir, checkerThrows: true })).not.toHaveProperty('cwd');
      expect(await runCase({ headerCwd: userDir, hasManagedChecker: false })).not.toHaveProperty('cwd');
      expect(await runCase({ headerCwd: join(base, 'vanished-dir') })).not.toHaveProperty('cwd');
    }));

  it('F4: GroupWorkspaces serializes concurrent ensure, rolls back failed marker creation without deleting pre-existing dirs, and handles volume UUID across dev drift', async () =>
    withIsolatedTemp(async ({ dshHome }) => {
      const volumeA = '11111111-1111-4111-8111-111111111111';
      const volumeB = '22222222-2222-4222-8222-222222222222';
      let currentVolume = volumeA;
      const workspaces = new GroupWorkspaces(dshHome, async () => currentVolume);

      // 1. Concurrent ensure for the same groupId succeeds cleanly and creates exactly one directory + marker.
      const groupId = `group:${'c'.repeat(64)}`;
      const results = await Promise.all(Array.from({ length: 10 }, () => workspaces.ensure(groupId, 'Concurrent Team')));
      const first = results[0];
      assert.ok(first);
      const firstPath = first.path;
      for (const r of results) expect(r.path).toBe(firstPath);
      expect(await workspaces.isManagedGroupDirectory(firstPath)).toBe(true);
      expect(await workspaces.isManagedGroupDirectory(join(dshHome, 'dsh-bot', 'groups', '.owners'))).toBe(false);

      // 2. APFS dev drift: alter saved dev in marker, keep volumeUuid matching -> verified!
      const hex = groupId.slice('group:'.length);
      const markerPath = join(dshHome, 'dsh-bot', 'groups', '.owners', `${hex}.json`);
      const volumePath = join(dshHome, 'dsh-bot', 'groups', '.owners', `${hex}.volume.json`);
      const rawMarker = JSON.parse(await readFile(markerPath, 'utf8')) as { dev: string };
      const drifted = JSON.stringify({ ...rawMarker, dev: String(BigInt(rawMarker.dev) + 99n) });
      await writeFile(markerPath, drifted, 'utf8');
      const volRaw = JSON.parse(await readFile(volumePath, 'utf8')) as { markerHash: string; birthtimeNs: string; volumeUuid: string; version: 1 };
      volRaw.markerHash = createHash('sha256').update(drifted).digest('hex');
      await writeFile(volumePath, JSON.stringify(volRaw), 'utf8');
      expect((await workspaces.ensure(groupId, 'Concurrent Team')).path).toBe(firstPath);

      // Mismatched volumeUuid fails closed!
      currentVolume = volumeB;
      await expect(workspaces.ensure(groupId, 'Concurrent Team')).rejects.toMatchObject({ code: 'bot/invalid' });
      currentVolume = volumeA;

      // 3. Failure after mkdir (e.g. volumeUuid error during verifyOwned) rolls back BOTH the newly
      // created empty dir and newly written marker so retry succeeds cleanly once transient failure clears.
      const retryId = `group:${'d'.repeat(64)}`;
      const retryDir = join(dshHome, 'dsh-bot', 'groups', groupWorkspaceDirName(retryId, 'Retry Group'));
      const retryMarker = join(dshHome, 'dsh-bot', 'groups', '.owners', `${'d'.repeat(64)}.json`);
      let failVolume = true;
      const flakyWorkspaces = new GroupWorkspaces(dshHome, async () => {
        if (failVolume) throw new Error('transient volume lookup failure');
        return volumeA;
      });
      await expect(flakyWorkspaces.ensure(retryId, 'Retry Group')).rejects.toMatchObject({ code: 'bot/unavailable' });
      // Newly created empty dir & marker were rolled back, so retry succeeds cleanly!
      await expect(stat(retryDir)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(retryMarker)).rejects.toMatchObject({ code: 'ENOENT' });
      failVolume = false;
      expect((await flakyWorkspaces.ensure(retryId, 'Retry Group')).path).toBe(retryDir);

      // 4. Pre-existing unowned dir with user files is NEVER deleted on failure.
      const unownedId = `group:${'e'.repeat(64)}`;
      const unownedDir = join(dshHome, 'dsh-bot', 'groups', groupWorkspaceDirName(unownedId, 'Unowned'));
      await mkdir(unownedDir, { recursive: true });
      await writeFile(join(unownedDir, 'important.txt'), 'preserve-me', 'utf8');
      await expect(workspaces.ensure(unownedId, 'Unowned')).rejects.toMatchObject({ code: 'bot/invalid' });
      expect(await readFile(join(unownedDir, 'important.txt'), 'utf8')).toBe('preserve-me');
    }));

  it('F5/F6/F8: checks workspace-paths helpers, cold capabilities.workspace, side-effect-free joinBotWorkspace, busy setWorkingDirectory, rename/delete cleanup, bot-context & real writableRoots', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      // 1. Shared UI path helpers (POSIX & Windows, including deep nested subdirs and .dsh internals)
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh/dsh-bot')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh/storages/nested/deep')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh/credentials/sub')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh/dsh-bot/bots')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh/dsh-bot/bots/alpha/home')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh/dsh-bot/bots/alpha/home/nested/deep')).toBe(true);
      expect(isManagedInternalWorkspacePath('/tmp/custom-home/dsh-bot/bots/alpha/home/sub/leaf')).toBe(true);
      expect(isManagedInternalWorkspacePath('/tmp/custom-home/dsh-bot/bots/alpha/skills')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.dsh/dsh-bot/groups/team-abcdef123456')).toBe(true);
      expect(isManagedInternalWorkspacePath('/tmp/custom-home/dsh-bot/groups/team-abcdef123456/nested/deep')).toBe(true);
      expect(isManagedInternalWorkspacePath('/tmp/custom-home/dsh-bot/groups/.owners/sub')).toBe(true);
      expect(isManagedInternalWorkspacePath('/tmp/custom-home/dsh-bot/bot-files/alpha/nested/deep')).toBe(true);
      expect(isManagedInternalWorkspacePath('C:\\Users\\u\\.dsh\\dsh-bot\\bots\\alpha\\home')).toBe(true);
      expect(isManagedInternalWorkspacePath('C:\\Users\\u\\.DSH\\Profiles\\desktop\\nested')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/.DSH/storages/sub')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/custom/DSH-Bot/Bots/alpha/home/deep')).toBe(true);
      expect(isManagedInternalWorkspacePath('/Users/u/work/my-app')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/my-app/bots')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/my-app/groups')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/my-app/bot-files')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/dsh-bot-tools/bots')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/.dsh-backup/project')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/DSH-Bot')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/dsh-bot/packages/dsh-bot')).toBe(false);
      expect(isManagedInternalWorkspacePath('/Users/u/work/DSH-Bot/packages/dsh-bot')).toBe(false);
      expect(formatConversationDirectoryLabel('/Users/u/.dsh/dsh-bot/bots/alpha/home')).toBe('alpha/home');
      expect(formatConversationDirectoryLabel('/Users/u/.dsh/DSH-Bot/Bots/alpha/Home')).toBe('alpha/Home');
      expect(formatConversationDirectoryLabel('C:\\Users\\u\\.DSH\\DSH-Bot\\Bots\\coder\\Home')).toBe('coder/Home');
      expect(formatConversationDirectoryLabel('/Users/u/work/my-app/home')).toBe('home');
      expect(formatConversationDirectoryLabel('/Users/u/work/my-app')).toBe('my-app');

      // Authoritative Host boundary still accepts legitimate external directories even if their names
      // match client quick-list heuristics (e.g. `<userDir>/.DSH` or `<userDir>/DSH-Bot/bots`) when outside `$DSH_HOME`.
      const externalDotDsh = join(userDir, '.DSH');
      const externalRepoBots = join(userDir, 'DSH-Bot', 'bots');
      await mkdir(externalDotDsh, { recursive: true });
      await mkdir(externalRepoBots, { recursive: true });
      expect(await resolveUserCwd(externalDotDsh, { dshHome, dataDir })).toBe(externalDotDsh);
      expect(await resolveUserCwd(externalRepoBots, { dshHome, dataDir })).toBe(externalRepoBots);

      // 2. Real @deepseek-ai/dsh-sandbox writableRoots isolation verification
      const homes = new BotHomes(dshHome);
      const alphaHome = (await homes.ensure('alpha')).path;
      const betaHome = (await homes.ensure('beta')).path;
      const groupWorkspaces = new GroupWorkspaces(dshHome);
      const groupADir = (await groupWorkspaces.ensure(`group:${'1'.repeat(64)}`, 'Alpha')).path;
      const groupBDir = (await groupWorkspaces.ensure(`group:${'2'.repeat(64)}`, 'Beta')).path;
      const tempSet = new Set([canonicalPath('/tmp'), canonicalPath(tmpdir())]);
      const alphaGrants = writableRoots({ mode: 'workspace-write', workspaceRoot: alphaHome }).filter(r => !tempSet.has(r));
      const groupAGrants = writableRoots({ mode: 'workspace-write', workspaceRoot: groupADir }).filter(r => !tempSet.has(r));
      expect(alphaGrants).toEqual([alphaHome]);
      const [alphaGrant] = alphaGrants;
      assert.ok(alphaGrant);
      expect(insideRoot(alphaGrant, betaHome)).toBe(false);
      expect(insideRoot(alphaGrant, join(dshHome, 'dsh-bot', 'bots'))).toBe(false);
      expect(groupAGrants).toEqual([groupADir]);
      const [groupAGrant] = groupAGrants;
      assert.ok(groupAGrant);
      expect(insideRoot(groupAGrant, groupBDir)).toBe(false);
      expect(insideRoot(groupAGrant, join(dshHome, 'dsh-bot', 'groups', '.owners'))).toBe(false);
      expect(writableRoots({ mode: 'read-only', workspaceRoot: alphaHome })).toEqual([]);

      // 3. Capabilities action='workspace' supports BOTH hot workingDirectory and cold persisted session
      const capCtx = new Context();
      try {
        const alphaBot = { id: 'alpha', createdAt: 1, skills: { extraDirs: [] } };
        const capRegistry = {
          get: async () => alphaBot,
          config: { dataDir },
          mainSessions: { boundMainSnapshot: () => ({ sessionId: 'cold-main' }) },
        } as unknown as DshBotRegistry;
        let currentSession: unknown;
        capCtx.provide('sessions', { get: () => currentSession } as unknown as Context['sessions']);
        capCtx.provide('sessionPersistence', { stat: async () => ({ header: { cwd: alphaHome } }) } as unknown as Context['sessionPersistence']);
        capCtx.provide('workingDirectory', { get: () => userDir } as unknown as Context['workingDirectory']);
        const capService = new Capabilities(capCtx, capRegistry);
        try {
          const coldRes = await capService.request({ action: 'workspace', bot: { botId: 'alpha', botCreatedAt: 1 } });
          expect(coldRes).toMatchObject({ kind: 'workspace', mainSessionId: 'cold-main', sessionCwd: alphaHome });

          // Hot session prefers live workingDirectory over header.cwd.
          currentSession = { header: { cwd: alphaHome }, requestHeader: () => ({}) };
          const hotRes = await capService.request({ action: 'workspace', bot: { botId: 'alpha', botCreatedAt: 1 } });
          expect(hotRes).toMatchObject({ kind: 'workspace', mainSessionId: 'cold-main', sessionCwd: userDir });
        } finally {
          await capService.close();
        }
      } finally {
        await capCtx.fiber.dispose();
      }

      // 4. Side-effect-free joinBotWorkspace: opening a legacy Bot never calls ensureBotWorkspace or creates a home dir!
      const joinCtx = new Context();
      try {
        await joinCtx.plugin(Storage).await();
        await joinCtx.plugin(storageJson, { root: join(base, 'join-db') }).await();
        await joinCtx.plugin(storageDomain, { backend: 'json' }).await();
        const sharedBots = (await homes.ensureRoot()).path;
        const legacyBot = botSchema.parse({ ...botCreateSchema.parse({ id: 'legacy-only', name: 'Legacy' }), createdAt: 10, updatedAt: 10, schemaVersion: 1 });
        const ensureBotWsSpy = vi.fn(async () => { throw new Error('must not be called during joinBotWorkspace'); });
        const attachSpy = vi.fn(async () => {});
        const sharedWs = { id: 'ws-shared', path: sharedBots, createdAt: new Date(5).toISOString(), sessionIds: [] as SessionId[], attachSession: attachSpy };
        const sid = SessionId('legacy-main-1');
        const legacySession = Session.create(sid, undefined, { version: 4, id: sid, createdAt: 20, cwd: sharedBots, agentPreset: 'bot-legacy-only', isSeeded: false });

        joinCtx.provide('sessions', { get: (id: SessionId) => (id === sid ? legacySession : undefined), flush: async () => true } as unknown as Context['sessions']);
        joinCtx.provide('sessionProjections', { snapshot: () => ({ values: { agentPreset: 'bot-legacy-only' } }) } as unknown as Context['sessionProjections']);
        joinCtx.provide('agents', { get: () => undefined } as unknown as Context['agents']);
        joinCtx.provide('sessionController', { rename: async () => ({ title: 'Legacy' }), projections: async () => ({ kind: 'sequenced', values: { agentPreset: 'bot-legacy-only' } }) } as unknown as Context['sessionController']);
        joinCtx.provide('workspaceRegistry', {
          list: () => [sharedWs],
          get: (id: string) => (id === sharedWs.id ? sharedWs : undefined),
          resolveByPath: async (p: string) => (p === sharedBots ? sharedWs : undefined),
          archivedSessionIds: [],
        } as unknown as Context['workspaceRegistry']);

        const joinBots = {
          config: RegistryConfig({ dataDir, presetIdPrefix: 'bot-' }),
          get: async () => legacyBot,
          invalidate: () => {},
          ensureBotWorkspace: ensureBotWsSpy,
          matchesExistingWorkspace: async (_bot: unknown, candidate: string) => candidate === sharedBots,
        } as unknown as DshBotRegistry;
        const mains = new MainSessions(joinCtx, joinBots);
        await mains.start();
        try {
          const joinDomain = joinCtx.storageDomain.get(mainSessionDomain.name);
          assert.ok(joinDomain);
          await joinDomain.table('bindings').put(JSON.stringify(['legacy-only', 10]), {
            botId: 'legacy-only', botCreatedAt: 10, sessionId: sid,
          });
          expect(await mains.open('legacy-only', 10)).toEqual({ sessionId: sid });
          expect(ensureBotWsSpy).not.toHaveBeenCalled();
          expect(attachSpy).toHaveBeenCalledExactlyOnceWith(sid);
          expect(await homes.existingDirectory('legacy-only')).toBeUndefined();
        } finally {
          await mains.close();
        }
      } finally {
        await joinCtx.fiber.dispose();
      }

      // 5. GroupRoots busy guard on setWorkingDirectory + managed workspace title sync + GroupDeletionService managed workspace cleanup
      const grpCtx = new Context();
      try {
        await grpCtx.plugin(Storage).await();
        await grpCtx.plugin(storageJson, { root: join(base, 'grp-lifecycle-db') }).await();
        await grpCtx.plugin(storageDomain, { backend: 'json' }).await();
        const domain = await grpCtx.storageDomain.open(groupsDomain);
        const setTitleManaged = vi.fn(async () => {});
        const setTitleUser = vi.fn(async () => {});
        const deleteWs = vi.fn(async () => true);
        const managedRoot = 'group-root-aaaaaaaa-1111-4444-9999-111111111111';
        const userRoot = 'group-root-bbbbbbbb-2222-4444-9999-222222222222';
        const detach = vi.fn(async (_id: SessionId) => {});
        const managedWs = { id: 'ws-grp-a', path: groupADir, title: 'Old Title', sessionIds: [SessionId(managedRoot)], detachSession: detach, setTitle: setTitleManaged };
        const userWs = { id: 'ws-user', path: userDir, title: 'User Repo', sessionIds: [SessionId(userRoot)], detachSession: detach, setTitle: setTitleUser };
        const archivedIds: SessionId[] = [];
        grpCtx.provide('workspaceRegistry', {
          resolveByPath: async (p: string) => (p === groupADir ? managedWs : p === userDir ? userWs : undefined),
          delete: deleteWs, list: () => [managedWs, userWs], pinnedSessionIds: [],
          get archivedSessionIds() { return archivedIds; },
          archiveSession: async (id: SessionId) => { archivedIds.push(id); },
        } as unknown as Context['workspaceRegistry']);
        const liveGrpAgents = new Map<SessionId, Agent>();
        grpCtx.provide('sessionController', { rename: async ({ title }: { title: string }) => ({ title }) } as unknown as Context['sessionController']);
        grpCtx.provide('sessions', { flush: async () => true, get: (id: SessionId) => liveGrpAgents.get(id)?.session } as unknown as Context['sessions']);
        grpCtx.provide('agents', { get: (id: SessionId) => liveGrpAgents.get(id) } as unknown as Context['agents']);

        const gReg = {
          config: RegistryConfig({ dataDir }),
          isManagedGroupDirectory: (p: string) => groupWorkspaces.isManagedGroupDirectory(p),
          invalidate: () => {},
        } as unknown as DshBotRegistry;
        const state = new GroupState(grpCtx, gReg, domain, () => {});
        const roots = new GroupRoots(state);
        const deletion = new GroupDeletionService(state, roots, async () => true);

        const mkGroup = (id: string, rootId: string, cwd: string, name: string): GroupRecord => ({
          id, operationId: `op-${id}`, createDigest: 'd', name, rootSessionId: rootId, rootPresetId: GROUP_ROOT_PRESET,
          cwd, mode: 'natural', membershipRevision: 1, revision: 1, archived: false, state: 'ready',
          createdAt: 100, updatedAt: 100, schemaVersion: 1,
        });
        const gManaged = mkGroup(`group:${'1'.repeat(64)}`, managedRoot, groupADir, 'Renamed Managed Group');
        const gUser = mkGroup(`group:${'9'.repeat(64)}`, userRoot, userDir, 'Renamed User Group');
        await domain.table('groups').put(gManaged.id, gManaged);
        await domain.table('groups').put(gUser.id, gUser);

        const sA = Session.create(SessionId(managedRoot), undefined, { version: 4, id: SessionId(managedRoot), createdAt: 100, cwd: groupADir, agentPreset: GROUP_ROOT_PRESET, isSeeded: false });
        const sU = Session.create(SessionId(userRoot), undefined, { version: 4, id: SessionId(userRoot), createdAt: 100, cwd: userDir, agentPreset: GROUP_ROOT_PRESET, isSeeded: false });
        const appendRaw = (session: Session, type: string, data: unknown) =>
          (session as unknown as { append(eventType: string, payload: unknown): void }).append(type, data);
        appendRaw(sA, 'agent/inbox/spliced', { inserted: [{ source: { kind: 'dsh-bot-group-setup', group: groupKey(gManaged), operation: 'create', operationId: gManaged.operationId } }] });
        appendRaw(sU, 'agent/inbox/spliced', { inserted: [{ source: { kind: 'dsh-bot-group-setup', group: groupKey(gUser), operation: 'create', operationId: gUser.operationId } }] });
        const logs = new Map<SessionId, string>();
        for (const session of [sA, sU]) {
          const directory = join(dshHome, 'sessions', '--group-test--', session.id);
          await mkdir(directory, { recursive: true, mode: 0o700 });
          const file = join(directory, 'session.v4.jsonl');
          await writeFile(file, `${JSON.stringify({ ...session.header, type: 'session', version: 4 })}\n`, { mode: 0o600 });
          await writeFile(join(directory, 'session.lock'), '', { mode: 0o600 });
          logs.set(session.id, file);
        }
        grpCtx.provide('sessionPersistence', {
          stat: async (id: SessionId) => {
            const session = [sA, sU].find(s => s.id === id), path = logs.get(id);
            const st = path && await stat(path).catch(() => undefined);
            return st && session && { header: session.header, revision: 1, sizeBytes: st.size, location: { kind: 'jsonl', path } };
          },
          open: async () => ({ close: async () => {} }),
        } as unknown as Context['sessionPersistence']);
        const ready = { status: 'idle', inbox: { nextTurn: [], nextStep: [] },
          runMaintenance: (fn: (signal: AbortSignal) => Promise<void>) => fn(new AbortController().signal) };
        const aA = { ...ready, id: SessionId(managedRoot), session: sA, ctx: grpCtx } as unknown as Agent;
        const aU = { ...ready, id: SessionId(userRoot), session: sU, ctx: grpCtx } as unknown as Agent;
        liveGrpAgents.set(SessionId(managedRoot), aA);
        liveGrpAgents.set(SessionId(userRoot), aU);
        state.roots.set(gManaged.id, { ownership: 'borrowed', agent: aA });
        state.roots.set(gUser.id, { ownership: 'borrowed', agent: aU });

        // Rename syncs managed workspace title, NEVER user workspace title.
        await roots.rename(gManaged);
        await roots.rename(gUser);
        expect(setTitleManaged).toHaveBeenCalledExactlyOnceWith('Renamed Managed Group');
        expect(setTitleUser).not.toHaveBeenCalled();

        // After the first native rename, a different folder title is a
        // user choice. A sibling session also makes a workspace shared.
        managedWs.title = 'My own folder';
        await roots.rename({ ...gManaged, name: 'Later group title' });
        expect(setTitleManaged).toHaveBeenCalledTimes(1);
        managedWs.title = 'Later group title';
        managedWs.sessionIds.push(SessionId('another-session'));
        await roots.rename({ ...gManaged, name: 'Do not rename siblings' });
        expect(setTitleManaged).toHaveBeenCalledTimes(1);
        managedWs.sessionIds.pop();

        // Busy guard rejects setWorkingDirectory while a turn is active.
        await domain.table('turns').put('turn-active', {
          id: 'turn-active', operationId: 'op-t1', requestDigest: 'digest-t1', group: groupKey(gManaged), inputMessageId: 'in-1',
          state: 'running', revision: 1, schemaVersion: 1, membershipRevision: 1, orderedMemberIds: [], mode: 'natural',
          contextThroughSeq: 0, createdAt: 110, updatedAt: 110,
        });
        await expect(roots.setWorkingDirectory(groupKey(gManaged), groupADir, userDir)).rejects.toMatchObject({ code: 'dsh-bot/busy' });
        await domain.table('turns').delete('turn-active');

        // A borrowed root is released by its owner. The durable delete must
        // then detach that ID only and never delete a user workspace or files.
        await writeFile(join(groupADir, 'keep-group-file.txt'), 'stays-on-disk', 'utf8');
        await deletion.remove(groupKey(gManaged), gManaged.revision);
        await deletion.remove(groupKey(gUser), gUser.revision);
        expect(archivedIds).toEqual([]);
        expect(domain.table('deletions').get(gManaged.id)?.native?.state).toBe('pending');
        expect(liveGrpAgents.size).toBe(2);
        liveGrpAgents.clear();
        await deletion.recover();
        deletion.close();
        for (const g of [gManaged, gUser]) {
          expect(domain.table('deletions').get(g.id)).toMatchObject({ complete: true, native: { state: 'removed' } });
          expect(detach).toHaveBeenCalledWith(g.rootSessionId);
        }
        expect(archivedIds).toEqual([]);
        expect(deleteWs).toHaveBeenCalledExactlyOnceWith('ws-grp-a');
        expect(await readFile(join(groupADir, 'keep-group-file.txt'), 'utf8')).toBe('stays-on-disk');
        await domain.close();
      } finally {
        await grpCtx.fiber.dispose();
      }

      // 6. Real bot-context prompt distinguishes isolated home, legacy shared root (even via symlink), and custom project cwd!
      const bcCtx = new Context();
      try {
        await bcCtx.plugin(SystemPrompt, {}).await();
        await bcCtx.plugin(ToolRuntime, { mode: 'native' }).await();
        const sharedBots = (await homes.ensureRoot()).path;
        const sharedLink = join(base, 'shared-bots-symlink');
        await symlink(sharedBots, sharedLink, 'dir');
        const alphaRecord = botSchema.parse({
          ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha', memory: { enabled: false, injectLimit: 20 } }),
          createdAt: 1, updatedAt: 1, schemaVersion: 1,
        });
        bcCtx.provide('dshBots', {
          presetBot: () => alphaRecord,
          list: async () => [alphaRecord],
          ensureHome: async () => ({ path: alphaHome }),
          config: RegistryConfig({ dataDir }),
          botSnapshot: () => alphaRecord,
          personaSnapshot: () => alphaRecord.persona,
          subscribePersonaChanges: () => () => {},
        } as unknown as Context['dshBots']);
        bcCtx.provide('llm', {
          listProviders: () => [],
          listModels: async () => [],
        } as unknown as Context['llm']);
        bcCtx.provide('agents', { get: () => undefined } as unknown as Context['agents']);
        const keyObj = {};
        bcCtx.provide('agentPresets', {
          composedPreset: (c: Context) => (scopeChainOf(scopeOf(c)).includes(keyObj) ? 'bot-alpha' : undefined),
        } as unknown as Context['agentPresets']);
        let bcOwner!: Context;
        await bcCtx.plugin({
          inject: ['tools', 'llm', 'systemPrompt', 'dshBots', 'agents', 'agentPresets'],
          apply(injected: Context) { bcOwner = injected; },
        }).await();
        const presetScope = createScope(bcOwner, keyObj);
        await presetScope.ctx.plugin(botContext, { botId: 'alpha' }).await();

        const renderHomePrompt = async (cwd: string) => {
          const sid = SessionId(`bc-${Math.random().toString(36).slice(2)}`);
          const session = { id: sid, header: { cwd }, snapshotEvents: () => [], requestHeader: () => undefined };
          const a = { id: sid, session, ctx: presetScope.ctx } as unknown as Agent;
          bindScopeParent(a, keyObj);
          const aScope = createScope(bcOwner, a);
          (a as { ctx: Context }).ctx = aScope.ctx;
          await bcCtx.serial(scopeTarget(a, a), 'agent/created', { agent: a, source: 'startup' });
          const assembled = await bcCtx.systemPrompt.assemble({ scope: a, agent: a });
          await aScope.dispose();
          return assembled.sections.find(section => section.name === 'dsh-bot:home')?.text ?? '';
        };

        const isolatedPrompt = await renderHomePrompt(alphaHome);
        expect(isolatedPrompt).toContain(JSON.stringify(alphaHome));
        expect(isolatedPrompt).toContain('Other Bots’ private directories are separate.');
        expect(isolatedPrompt).not.toContain('legacy session');

        const legacyViaSymlinkPrompt = await renderHomePrompt(sharedLink);
        expect(legacyViaSymlinkPrompt).toContain('This legacy session uses the shared root');

        const customProjectPrompt = await renderHomePrompt(userDir);
        expect(customProjectPrompt).toContain(JSON.stringify(alphaHome));
        expect(customProjectPrompt).toContain('Other Bots’ private directories are separate.');
        expect(customProjectPrompt).not.toContain(userDir);
      } finally {
        await bcCtx.fiber.dispose();
      }
    }));

  it('F10: GroupRoots.setWorkingDirectory validates & canonicalizes targets and rolls back rejected post-set cwd before flush', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'group-cd-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();
        const domain = await ctx.storageDomain.open(groupsDomain);

        const homes = new BotHomes(dshHome);
        const workspaces = new GroupWorkspaces(dshHome);
        const alphaHome = (await homes.ensure('alpha')).path;
        const groupADir = (await workspaces.ensure(`group:${'a'.repeat(64)}`, 'Group A')).path;
        const groupBDir = (await workspaces.ensure(`group:${'b'.repeat(64)}`, 'Group B')).path;
        const storagesDir = join(dshHome, 'storages');
        await mkdir(storagesDir, { recursive: true });
        const plainFile = join(base, 'not-a-dir.txt');
        await writeFile(plainFile, 'file', 'utf8');

        const groupBLink = join(base, 'group-b-link');
        await symlink(groupBDir, groupBLink, 'dir');
        const botHomeLink = join(base, 'bot-home-link');
        await symlink(alphaHome, botHomeLink, 'dir');
        const userLink = join(base, 'group-user-link');
        await symlink(userDir, userLink, 'dir');
        const ownGroupLink = join(base, 'own-group-link');
        await symlink(groupADir, ownGroupLink, 'dir');

        const gA: GroupRecord = {
          id: `group:${'a'.repeat(64)}`,
          operationId: 'op-ga',
          createDigest: 'd',
          name: 'Group A',
          rootSessionId: 'group-root-cd',
          rootPresetId: GROUP_ROOT_PRESET,
          cwd: groupADir,
          mode: 'natural',
          membershipRevision: 1,
          revision: 1,
          archived: false,
          state: 'ready',
          createdAt: 100,
          updatedAt: 100,
          schemaVersion: 1,
        };
        await domain.table('groups').put(gA.id, gA);

        const sid = SessionId('group-root-cd');
        const session = Session.create(sid, undefined, {
          version: 4, id: sid, createdAt: 100, cwd: groupADir, agentPreset: GROUP_ROOT_PRESET, isSeeded: false,
        });
        let liveCwd = groupADir;
        let hijackNext: string | undefined;
        let flushResult = true;
        let onSetBehavior: ((signal: AbortSignal) => void) | undefined;
        const nextStep: UserMessage[] = [];
        let removedNoticeCount = 0;
        const setSpy = vi.fn(async (targetAgent: Agent, next: string, signal: AbortSignal) => {
          const prev = liveCwd;
          const actual = hijackNext ?? next;
          hijackNext = undefined;
          liveCwd = actual;
          if (prev !== actual) {
            const notice = createUserMessage({
              source: { kind: 'working-directory' },
              content: [{ type: 'text', text: `The working directory changed from ${JSON.stringify(prev)} to ${JSON.stringify(actual)}.` }],
            });
            targetAgent.session.append('working-directory/change', { cwd: actual });
            targetAgent.session.append('agent/inbox/spliced', { target: 'next-step', start: nextStep.length, inserted: [notice] });
            nextStep.push(notice);
          }
          const hook = onSetBehavior;
          onSetBehavior = undefined;
          if (hook) hook(signal);
          return actual;
        });
        const flushSpy = vi.fn(async () => flushResult);
        const agent = {
          id: sid,
          session,
          ctx,
          inbox: {
            nextTurn: [] as UserMessage[],
            nextStep,
            remove(id: string) {
              const index = nextStep.findIndex(item => item.id === id);
              if (index >= 0) {
                nextStep.splice(index, 1);
                removedNoticeCount += 1;
              }
            },
          },
          runMaintenance: <T>(work: (signal: AbortSignal) => Promise<T>) => work(new AbortController().signal),
        } as unknown as Agent;

        ctx.provide('agents', { get: (id: SessionId) => (id === sid ? agent : undefined) } as unknown as Context['agents']);
        ctx.provide('sessions', { flush: flushSpy, get: (id: SessionId) => (id === sid ? session : undefined) } as unknown as Context['sessions']);
        ctx.provide('workingDirectory', { get: () => liveCwd, set: setSpy } as unknown as Context['workingDirectory']);

        const registry = {
          config: RegistryConfig({ dataDir }),
          isManagedWorkspacePath: (p: string) => isManagedWorkspacePath(p, { dshHome, dataDir }),
          invalidate: () => {},
        } as unknown as DshBotRegistry;

        const state = new GroupState(ctx, registry, domain, () => {});
        const roots = new GroupRoots(state);
        state.roots.set(gA.id, { ownership: 'borrowed', agent });

        // 1. Rejects sibling group, Bot private home, internal DSH_HOME/dataDir, symlinks to them, relative/traversal/missing/file BEFORE working.set.
        const blockedTargets = [
          groupBDir,
          alphaHome,
          join(dshHome, 'dsh-bot', 'groups', '.owners'),
          storagesDir,
          dataDir,
          groupBLink,
          botHomeLink,
          './relative',
          `${userDir}/../user-project`,
          `${userDir}\0bad`,
          join(base, 'does-not-exist'),
          plainFile,
        ];
        for (const blocked of blockedTargets) {
          await expect(roots.setWorkingDirectory(groupKey(gA), groupADir, blocked)).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        }
        expect(setSpy).not.toHaveBeenCalled();
        expect(flushSpy).not.toHaveBeenCalled();
        expect(liveCwd).toBe(groupADir);

        // 2. Switching via user symlink canonicalizes to realpath BEFORE working.set, persists canonical userDir, and discards root directory notice.
        const removedBeforeSwitch = removedNoticeCount;
        expect(await roots.setWorkingDirectory(groupKey(gA), groupADir, userLink)).toEqual({ sessionId: sid, cwd: userDir });
        expect(setSpy).toHaveBeenLastCalledWith(agent, userDir, expect.any(AbortSignal));
        expect(flushSpy).toHaveBeenCalledTimes(1);
        expect(liveCwd).toBe(userDir);
        expect(nextStep).toEqual([]);
        expect(removedNoticeCount).toBe(removedBeforeSwitch + 1);

        // 3. Switching back to the group's OWN workspace (via symlink) is allowed, canonicalized to groupADir, and discards root directory notice.
        expect(await roots.setWorkingDirectory(groupKey(gA), userDir, ownGroupLink)).toEqual({ sessionId: sid, cwd: groupADir });
        expect(setSpy).toHaveBeenLastCalledWith(agent, groupADir, expect.any(AbortSignal));
        expect(flushSpy).toHaveBeenCalledTimes(2);
        expect(liveCwd).toBe(groupADir);
        expect(nextStep).toEqual([]);
        expect(removedNoticeCount).toBe(removedBeforeSwitch + 2);

        // 4. If working.set unexpectedly returns a protected path or uncanonicalized symlink, reject BEFORE flush, roll back liveCwd, and leave no directory notices!
        for (const hijacked of [groupBDir, userLink]) {
          const flushesBefore = flushSpy.mock.calls.length;
          hijackNext = hijacked;
          await expect(roots.setWorkingDirectory(groupKey(gA), groupADir, userDir)).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
          expect(flushSpy).toHaveBeenCalledTimes(flushesBefore);
          expect(liveCwd).toBe(groupADir);
          expect(nextStep).toEqual([]);
        }

        // 5. If sessions.flush fails, roll back liveCwd to expectedCwd, leave no notices, and surface recovery-needed.
        flushResult = false;
        await expect(roots.setWorkingDirectory(groupKey(gA), groupADir, userDir)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
        expect(liveCwd).toBe(groupADir);
        expect(nextStep).toEqual([]);

        // 6. Abort during working.set (both resolve-after-abort and throw-after-mutation) rolls back liveCwd, skips flush, and leaves no notices!
        flushResult = true;
        for (const throwOnAbort of [false, true]) {
          const flushesBefore = flushSpy.mock.calls.length;
          const abortController = new AbortController();
          onSetBehavior = () => {
            abortController.abort(new DOMException('aborted', 'AbortError'));
            if (throwOnAbort) throw abortController.signal.reason;
          };
          await expect(roots.setWorkingDirectory(groupKey(gA), groupADir, userDir, abortController.signal)).rejects.toMatchObject({ name: 'AbortError' });
          expect(flushSpy).toHaveBeenCalledTimes(flushesBefore);
          expect(liveCwd).toBe(groupADir);
          expect(nextStep).toEqual([]);
        }

        await domain.close();
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F11: MainSessions.changeWorkingDirectory validates post-set cwd before flush and rolls back on rejection or flush failure', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'main-rollback-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();
        const homes = new BotHomes(dshHome);
        const alphaHome = (await homes.ensure('alpha')).path;
        const betaHome = (await homes.ensure('beta')).path;
        const otherUserDir = join(base, 'other-user-project');
        await mkdir(otherUserDir, { recursive: true });
        const plainFile = join(base, 'main-plain-file.txt');
        await writeFile(plainFile, 'not-a-directory', 'utf8');
        const fileLink = join(base, 'main-file-link');
        await symlink(plainFile, fileLink);
        const userLink = join(base, 'main-user-link');
        await symlink(userDir, userLink, 'dir');

        const bot = botSchema.parse({ ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha' }), createdAt: 10, updatedAt: 10, schemaVersion: 1 });
        const bots = {
          config: RegistryConfig({ dataDir, presetIdPrefix: 'bot-' }),
          get: async () => bot,
          botSnapshot: (id: string, createdAt: number) => (id === 'alpha' && createdAt === 10 ? bot : undefined),
          invalidate: () => {},
          isManagedWorkspacePath: (p: string) => isManagedWorkspacePath(p, { dshHome, dataDir }),
          isManagedWorkspacePathSync: (p: string) => isManagedWorkspacePathSync(p, { dshHome, dataDir }),
        } as unknown as DshBotRegistry;

        const sid = SessionId('main-alpha-rollback');
        const session = Session.create(sid, undefined, {
          version: 4, id: sid, createdAt: 20, cwd: alphaHome, agentPreset: 'bot-alpha', isSeeded: false,
        });
        const sessionsById = new Map<SessionId, Session>([[sid, session]]);
        const agentsById = new Map<SessionId, Agent>();
        const cwdById = new Map<SessionId, string>([[sid, alphaHome]]);
        const extraRootsBySession = new Map<Session, Set<string>>();
        const disposeSpies: Array<ReturnType<typeof vi.fn>> = [];
        let hijackNext: string | undefined;
        let flushResult = true;
        let flushError: Error | undefined;
        let onSetBehavior: ((signal: AbortSignal) => void) | undefined;
        const setSpy = vi.fn(async (targetAgent: Agent, next: string, signal: AbortSignal) => {
          const actual = hijackNext ?? next;
          hijackNext = undefined;
          targetAgent.session.append('working-directory/change', { cwd: actual });
          cwdById.set(targetAgent.id, actual);
          const hook = onSetBehavior;
          onSetBehavior = undefined;
          if (hook) hook(signal);
          return actual;
        });
        const flushSpy = vi.fn(async () => {
          if (flushError) {
            const err = flushError;
            flushError = undefined;
            throw err;
          }
          return flushResult;
        });
        const registerWritableRoot = vi.fn((targetSession: Session, dir: string) => {
          let set = extraRootsBySession.get(targetSession);
          if (!set) {
            set = new Set();
            extraRootsBySession.set(targetSession, set);
          }
          set.add(dir);
          const dispose = vi.fn(() => {
            set?.delete(dir);
          });
          disposeSpies.push(dispose);
          return dispose;
        });
        ctx.provide('sessions', { get: (id: SessionId) => sessionsById.get(id), flush: flushSpy } as unknown as Context['sessions']);
        ctx.provide('sessionProjections', { snapshot: () => ({ values: { agentPreset: 'bot-alpha' } }) } as unknown as Context['sessionProjections']);
        ctx.provide('workspaceRegistry', { list: () => [], archivedSessionIds: [], get: () => undefined } as unknown as Context['workspaceRegistry']);
        ctx.provide('workingDirectory', { get: (s: Session) => cwdById.get(s.id) ?? '', set: setSpy } as unknown as Context['workingDirectory']);
        ctx.provide('sandboxPolicy', {
          resolve: ({ session: targetSession }: { session: Session }) => ({
            mode: 'workspace-write',
            workspaceRoot: targetSession.header.cwd ?? alphaHome,
            additionalWritableRoots: [...(extraRootsBySession.get(targetSession) ?? [])],
          }),
          registerWritableRoot,
        } as unknown as Context['sandboxPolicy']);

        const agent = {
          id: sid,
          session,
          ctx,
          inbox: { nextTurn: [], nextStep: [], remove: () => {} },
          runMaintenance: <T>(work: (signal: AbortSignal) => Promise<T>) => work(new AbortController().signal),
        } as unknown as Agent;
        agentsById.set(sid, agent);
        ctx.provide('agents', { get: (id: SessionId) => agentsById.get(id) } as unknown as Context['agents']);
        bindings.set(agent, { botId: 'alpha', botCreatedAt: 10 });

        const mains = new MainSessions(ctx, bots);
        await mains.start();
        try {
          const mainDomain = ctx.storageDomain.get(mainSessionDomain.name);
          assert.ok(mainDomain);
          await mainDomain.table('bindings').put(JSON.stringify(['alpha', 10]), {
            botId: 'alpha', botCreatedAt: 10, sessionId: sid,
          });

          // 0. Ordinary files and symlinks to ordinary files are pre-rejected BEFORE working.set!
          for (const nonDir of [plainFile, fileLink]) {
            await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, nonDir, false))
              .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
            await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, nonDir, true))
              .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
          }
          expect(setSpy).not.toHaveBeenCalled();

          // 1. For BOTH allowWrite=false and allowWrite=true, a post-set protected or uncanonicalized cwd is rejected BEFORE flush and rolled back!
          for (const allowWrite of [false, true]) {
            for (const hijacked of [betaHome, userLink, plainFile]) {
              const setsBefore = setSpy.mock.calls.length;
              const flushesBefore = flushSpy.mock.calls.length;
              hijackNext = hijacked;
              await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, userDir, allowWrite))
                .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
              expect(setSpy).toHaveBeenCalledTimes(setsBefore + 2);
              expect(setSpy.mock.calls[setsBefore]).toEqual([agent, userDir, expect.any(AbortSignal)]);
              expect(setSpy.mock.calls[setsBefore + 1]).toEqual([agent, alphaHome, expect.any(AbortSignal)]);
              expect(flushSpy).toHaveBeenCalledTimes(flushesBefore);
              expect(cwdById.get(sid)).toBe(alphaHome);
              expect(registerWritableRoot).not.toHaveBeenCalled();
            }
          }

          // 2. If sessions.flush returns false OR throws, rollback liveCwd to expectedCwd and do NOT register writable root.
          const setsBeforeFlushFalse = setSpy.mock.calls.length;
          flushResult = false;
          await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, userDir, true))
            .rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
          expect(setSpy).toHaveBeenCalledTimes(setsBeforeFlushFalse + 2);
          expect(setSpy.mock.calls[setsBeforeFlushFalse]).toEqual([agent, userDir, expect.any(AbortSignal)]);
          expect(setSpy.mock.calls[setsBeforeFlushFalse + 1]).toEqual([agent, alphaHome, expect.any(AbortSignal)]);
          expect(flushSpy).toHaveBeenCalledTimes(1);
          expect(cwdById.get(sid)).toBe(alphaHome);
          expect(registerWritableRoot).not.toHaveBeenCalled();

          const setsBeforeFlushThrow = setSpy.mock.calls.length;
          flushResult = true;
          flushError = new Error('sessions.flush disk io error');
          await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, userDir, true))
            .rejects.toThrow('sessions.flush disk io error');
          expect(setSpy).toHaveBeenCalledTimes(setsBeforeFlushThrow + 2);
          expect(setSpy.mock.calls[setsBeforeFlushThrow]).toEqual([agent, userDir, expect.any(AbortSignal)]);
          expect(setSpy.mock.calls[setsBeforeFlushThrow + 1]).toEqual([agent, alphaHome, expect.any(AbortSignal)]);
          expect(flushSpy).toHaveBeenCalledTimes(2);
          expect(cwdById.get(sid)).toBe(alphaHome);
          expect(registerWritableRoot).not.toHaveBeenCalled();

          // 2b. Failed switch (abort during working.set & flush failure) from an ALREADY write-granted external directory
          // fails closed: rolls back liveCwd to userDir, revokes live writableRoot, reports directoryAccess='needsGrant',
          // and restoreWritableDirectory does NOT re-grant write because directoryRevision moved past saved directorySeq!
          flushResult = true;
          expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, alphaHome, userDir, true)).toBe(userDir);
          expect(directoryAccess(agent, userDir)).toBe('writable');
          const grant1Dispose = disposeSpies.at(-1);
          assert.ok(grant1Dispose);
          expect(grant1Dispose).not.toHaveBeenCalled();

          for (const throwOnAbort of [false, true]) {
            const flushesBefore = flushSpy.mock.calls.length;
            const abortController = new AbortController();
            onSetBehavior = () => {
              abortController.abort(new DOMException('aborted', 'AbortError'));
              if (throwOnAbort) throw abortController.signal.reason;
            };
            await expect(
              mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, otherUserDir, true, abortController.signal),
            ).rejects.toMatchObject({ name: 'AbortError' });
            expect(flushSpy).toHaveBeenCalledTimes(flushesBefore);
            expect(cwdById.get(sid)).toBe(userDir);
            expect(directoryAccess(agent, userDir)).toBe('needsGrant');
            // Re-grant explicitly before next subcase.
            if (!throwOnAbort) {
              expect(grant1Dispose).toHaveBeenCalledOnce();
              expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, userDir, true)).toBe(userDir);
              expect(directoryAccess(agent, userDir)).toBe('writable');
            }
          }

          // Re-grant write on userDir, then fail flush (both return false AND throw) on switch to otherUserDir -> fail-closed revocation!
          for (const mode of ['false', 'throw'] as const) {
            flushResult = true;
            expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, userDir, true)).toBe(userDir);
            expect(directoryAccess(agent, userDir)).toBe('writable');
            const grantBeforeFlushFail = disposeSpies.at(-1);
            assert.ok(grantBeforeFlushFail);
            expect(grantBeforeFlushFail).not.toHaveBeenCalled();
            const setsBefore = setSpy.mock.calls.length;
            if (mode === 'false') {
              flushResult = false;
              await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, otherUserDir, true))
                .rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
            } else {
              flushError = new Error('sessions.flush rejected during external switch');
              await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, otherUserDir, true))
                .rejects.toThrow('sessions.flush rejected during external switch');
            }
            expect(setSpy).toHaveBeenCalledTimes(setsBefore + 2);
            expect(setSpy.mock.calls[setsBefore]).toEqual([agent, otherUserDir, expect.any(AbortSignal)]);
            expect(setSpy.mock.calls[setsBefore + 1]).toEqual([agent, userDir, expect.any(AbortSignal)]);
            expect(cwdById.get(sid)).toBe(userDir);
            expect(grantBeforeFlushFail).toHaveBeenCalledOnce();
            expect(directoryAccess(agent, userDir)).toBe('needsGrant');
            mains.restoreWritableDirectory(agent, { botId: 'alpha', botCreatedAt: 10 });
            expect(directoryAccess(agent, userDir)).toBe('needsGrant');
          }

          // 2c. Real Cordis `session/event` listener in MainSessions.start() revokes live writable root on BOTH
          // `working-directory/change` (0.2) and `workspace-root/change` (0.3) without going through changeWorkingDirectory.
          flushResult = true;
          for (const eventType of ['working-directory/change', 'workspace-root/change'] as const) {
            expect(await mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, userDir, true)).toBe(userDir);
            expect(directoryAccess(agent, userDir)).toBe('writable');
            const activeDispose = disposeSpies.at(-1);
            assert.ok(activeDispose);
            expect(activeDispose).not.toHaveBeenCalled();
            (ctx as unknown as { emit(name: string, s: Session, e: { type: string; data: { cwd: string } }): void })
              .emit('session/event', session, { type: eventType, data: { cwd: otherUserDir } });
            expect(activeDispose).toHaveBeenCalledOnce();
            expect(directoryAccess(agent, userDir)).toBe('needsGrant');
          }

          // 2d. If bindings `table.put` rejects after registerWritableRoot is staged, MainSessions immediately disposes
          // the newly staged writable root so the target directory is NEVER left writable!
          const bindingsTable = mainDomain.table('bindings');
          const putSpy = vi.spyOn(bindingsTable, 'put').mockRejectedValueOnce(new Error('bindings store write failed'));
          const disposersBeforePutFail = disposeSpies.length;
          try {
            await expect(mains.changeWorkingDirectory(agent, { botId: 'alpha', botCreatedAt: 10 }, userDir, otherUserDir, true))
              .rejects.toThrow('bindings store write failed');
          } finally {
            putSpy.mockRestore();
          }
          expect(disposeSpies.length).toBe(disposersBeforePutFail + 1);
          const stagedDispose = disposeSpies.at(-1);
          assert.ok(stagedDispose);
          expect(stagedDispose).toHaveBeenCalledOnce();
          expect(directoryAccess(agent, otherUserDir)).toBe('needsGrant');

          // 3. Legacy Bot main session whose header.cwd is sharedBots can cd to userDir and back to own sharedBots,
          // while still blocking sibling private homes and DSH_HOME internals.
          flushResult = true;
          const sharedBots = (await homes.ensureRoot()).path;
          const legacySid = SessionId('main-alpha-legacy');
          const legacySession = Session.create(legacySid, undefined, {
            version: 4, id: legacySid, createdAt: 25, cwd: sharedBots, agentPreset: 'bot-alpha', isSeeded: false,
          });
          sessionsById.set(legacySid, legacySession);
          cwdById.set(legacySid, sharedBots);
          const legacyAgent = {
            id: legacySid,
            session: legacySession,
            ctx,
            inbox: { nextTurn: [], nextStep: [], remove: () => {} },
            runMaintenance: <T>(work: (signal: AbortSignal) => Promise<T>) => work(new AbortController().signal),
          } as unknown as Agent;
          agentsById.set(legacySid, legacyAgent);
          bindings.set(legacyAgent, { botId: 'alpha', botCreatedAt: 10 });
          await mainDomain.table('bindings').put(JSON.stringify(['alpha', 10]), {
            botId: 'alpha', botCreatedAt: 10, sessionId: legacySid,
          });
          const registerCountBeforeLegacy = registerWritableRoot.mock.calls.length;
          expect(await mains.changeWorkingDirectory(legacyAgent, { botId: 'alpha', botCreatedAt: 10 }, sharedBots, userDir, true)).toBe(userDir);
          expect(registerWritableRoot).toHaveBeenCalledTimes(registerCountBeforeLegacy + 1);
          expect(registerWritableRoot).toHaveBeenLastCalledWith(legacySession, userDir);
          await expect(mains.changeWorkingDirectory(legacyAgent, { botId: 'alpha', botCreatedAt: 10 }, userDir, betaHome, false))
            .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
          expect(await mains.changeWorkingDirectory(legacyAgent, { botId: 'alpha', botCreatedAt: 10 }, userDir, sharedBots, true)).toBe(sharedBots);
          expect((mainDomain.table('bindings').get(JSON.stringify(['alpha', 10])) as { writableDirectory?: unknown } | undefined)?.writableDirectory).toBeUndefined();
        } finally {
          await mains.close();
        }
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F12: finalizePrivateHomeRemoval cleans up workspace even when files.remove fails, but preserves it if removeHome fails', async () =>
    withIsolatedTemp(async ({ base, dshHome }) => {
      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'finalize-removal-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();

        const homes = new BotHomes(dshHome);
        const alphaHome = (await homes.ensure('alpha')).path;
        const betaHome = (await homes.ensure('beta')).path;
        ctx.provide('sessionPersistence', { list: async () => [], stat: async () => undefined } as unknown as Context['sessionPersistence']);
        await ctx.plugin(WorkspaceRegistry).await();

        const wsRegistry = ctx.workspaceRegistry;
        const alphaWs = await wsRegistry.create(alphaHome, 'Alpha');
        const betaWs = await wsRegistry.create(betaHome, 'Beta');

        // 1. removeHome succeeds (home deleted on disk), then files.remove throws -> workspace registration STILL cleaned up, error still surfaces!
        const capturedAlpha = await capturePrivateWorkspace(wsRegistry, alphaHome);
        const removeAlpha = await homes.prepareRemoval('alpha');
        await expect(finalizePrivateHomeRemoval({
          removeHome: removeAlpha,
          removeFiles: async () => { throw new Error('bot-files cleanup failed'); },
          wsRegistry,
          privateHomePath: alphaHome,
          privateWorkspace: capturedAlpha,
        })).rejects.toThrow('bot-files cleanup failed');
        expect(wsRegistry.get(alphaWs.id)).toBeUndefined();
        expect(wsRegistry.list().some(entry => entry.path === alphaHome)).toBe(false);

        // 2. removeHome itself throws -> private home may still exist, so workspace registration MUST be preserved and removeFiles is skipped!
        const capturedBeta = await capturePrivateWorkspace(wsRegistry, betaHome);
        const removeFilesSpy = vi.fn(async () => {});
        await expect(finalizePrivateHomeRemoval({
          removeHome: async () => { throw new Error('home removal blocked'); },
          removeFiles: removeFilesSpy,
          wsRegistry,
          privateHomePath: betaHome,
          privateWorkspace: capturedBeta,
        })).rejects.toThrow('home removal blocked');
        expect(removeFilesSpy).not.toHaveBeenCalled();
        expect(wsRegistry.get(betaWs.id)).toBeDefined();

        // 3. v1 marker device-drift approved via reviewedHome HMAC token: existingDirectory fails closed (bot/invalid),
        // unreviewed/forged tokens fail closed, while prepareRemoval(..., validToken, rev) carries .path so
        // capturePrivateWorkspace + finalizePrivateHomeRemoval deletes BOTH the directory AND WorkspaceRegistry entry!
        const driftHomes = new BotHomes(dshHome, async () => '11111111-1111-4111-8111-111111111111');
        const gammaHome = (await driftHomes.ensure('gamma')).path;
        const gammaWs = await wsRegistry.create(gammaHome, 'Gamma');
        const gammaMarkerPath = join(dshHome, 'dsh-bot', 'bots', 'gamma', '.home-owner.json');
        const gammaVolumePath = join(dshHome, 'dsh-bot', 'bots', 'gamma', '.home-volume.json');
        await unlink(gammaVolumePath).catch(() => {});
        const savedMarker = JSON.parse(await readFile(gammaMarkerPath, 'utf8')) as { dev: string };
        await writeFile(gammaMarkerPath, JSON.stringify({ ...savedMarker, dev: String(BigInt(savedMarker.dev) + 77n) }), 'utf8');

        // Without reviewedHome, existingDirectory fails closed (confirming why registry.ts must use removeHome.path!).
        await expect(driftHomes.existingDirectory('gamma')).rejects.toMatchObject({ code: 'bot/invalid' });

        const rev = { createdAt: 100, updatedAt: 100 };
        let review: HomeRemovalReview | undefined;
        try {
          await driftHomes.prepareRemoval('gamma', undefined, rev);
        } catch (error) {
          if (error instanceof HomeRemovalReview) review = error;
        }
        assert.ok(review);
        expect(review.path).toBe(gammaHome);

        // Forged token still fails closed without deleting anything.
        await expect(driftHomes.prepareRemoval('gamma', 'forged-token', rev)).rejects.toBeInstanceOf(HomeRemovalReview);

        // Owner-approved token succeeds, exposes verified .path, and cleans up both disk and WorkspaceRegistry!
        const removeGamma = await driftHomes.prepareRemoval('gamma', review.token, rev);
        expect(removeGamma.path).toBe(gammaHome);
        const capturedGamma = await capturePrivateWorkspace(wsRegistry, removeGamma.path);
        assert.ok(capturedGamma);
        await finalizePrivateHomeRemoval({
          removeHome: removeGamma,
          wsRegistry,
          privateHomePath: removeGamma.path,
          privateWorkspace: capturedGamma,
        });
        await expect(stat(gammaHome)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(wsRegistry.get(gammaWs.id)).toBeUndefined();
        expect(wsRegistry.list().some(entry => entry.path === gammaHome)).toBe(false);
      } finally {
        await ctx.fiber.dispose();
      }
    }));

  it('F13: GroupRoots restore sanitizes historical unsafe cwds (preserving legacy own cwd), detaches on flush+rollback failure, and dispatchDirectory fails closed', async () =>
    withIsolatedTemp(async ({ base, dshHome, dataDir, userDir }) => {
      const ctx = new Context();
      try {
        await ctx.plugin(Storage).await();
        await ctx.plugin(storageJson, { root: join(base, 'group-restore-db') }).await();
        await ctx.plugin(storageDomain, { backend: 'json' }).await();
        const domain = await ctx.storageDomain.open(groupsDomain);

        const homes = new BotHomes(dshHome);
        const workspaces = new GroupWorkspaces(dshHome);
        const sharedBots = (await homes.ensureRoot()).path;
        const alphaHome = (await homes.ensure('alpha')).path;
        const groupADir = (await workspaces.ensure(`group:${'d'.repeat(64)}`, 'Group D')).path;
        const groupBDir = (await workspaces.ensure(`group:${'e'.repeat(64)}`, 'Group E')).path;
        const userLink = join(base, 'restore-user-link');
        await symlink(userDir, userLink, 'dir');
        const ownGroupLink = join(base, 'restore-own-group-link');
        await symlink(groupADir, ownGroupLink, 'dir');

        const mkGroup = (id: string, rootId: string, cwd: string, name: string): GroupRecord => ({
          id,
          operationId: `op-${id}`,
          createDigest: 'd',
          name,
          rootSessionId: rootId,
          rootPresetId: GROUP_ROOT_PRESET,
          cwd,
          mode: 'natural',
          membershipRevision: 1,
          revision: 1,
          archived: false,
          state: 'ready',
          createdAt: 100,
          updatedAt: 100,
          schemaVersion: 1,
        });
        const gManaged = mkGroup(`group:${'d'.repeat(64)}`, 'group-root-restore-m', groupADir, 'Managed Restore');
        const gLegacy = mkGroup(`group:${'f'.repeat(64)}`, 'group-root-restore-l', sharedBots, 'Legacy Shared');
        await domain.table('groups').put(gManaged.id, gManaged);
        await domain.table('groups').put(gLegacy.id, gLegacy);
        const botKey = { botId: 'alpha', botCreatedAt: 10 };
        await domain.table('members').put('m-1', {
          id: 'm-1', group: groupKey(gManaged), bot: botKey, order: 0, joinedAt: 100, enabled: true,
        });
        await domain.table('members').put('m-2', {
          id: 'm-2', group: groupKey(gLegacy), bot: botKey, order: 0, joinedAt: 100, enabled: true,
        });

        const liveAgents = new Map<SessionId, Agent>();
        const cwdById = new Map<SessionId, string>();
        let flushResult = true;
        let flushError: Error | undefined;
        let failSetTargets = new Set<string>();
        let removedNoticeCount = 0;
        const setSpy = vi.fn(async (targetAgent: Agent, next: string) => {
          if (failSetTargets.has(next)) throw new Error(`set failed for ${next}`);
          const prev = cwdById.get(targetAgent.id);
          cwdById.set(targetAgent.id, next);
          if (prev && prev !== next) {
            const notice = createUserMessage({
              source: { kind: 'working-directory' },
              content: [{ type: 'text', text: `The working directory changed from ${JSON.stringify(prev)} to ${JSON.stringify(next)}.` }],
            });
            targetAgent.session.append('working-directory/change', { cwd: next });
            targetAgent.session.append('agent/inbox/spliced', { target: 'next-step', start: targetAgent.inbox.nextStep.length, inserted: [notice] });
            (targetAgent.inbox.nextStep as UserMessage[]).push(notice);
          }
          return next;
        });
        const flushSpy = vi.fn(async () => {
          if (flushError) {
            const err = flushError;
            flushError = undefined;
            throw err;
          }
          return flushResult;
        });
        const renameSpy = vi.fn(async ({ title }: { title: string }) => ({ title }));
        const makeRootAgent = (sid: SessionId, headerCwd: string, initialWorkingCwd: string): Agent => {
          const session = Session.create(sid, undefined, {
            version: 4, id: sid, createdAt: 100, cwd: headerCwd, agentPreset: GROUP_ROOT_PRESET, isSeeded: false,
          });
          if (initialWorkingCwd !== headerCwd) {
            session.append('working-directory/change', { cwd: initialWorkingCwd });
          }
          cwdById.set(sid, initialWorkingCwd);
          const nextStep: UserMessage[] = [];
          let activity = Promise.resolve();
          const agent = {
            id: sid,
            session,
            ctx,
            inbox: {
              nextTurn: [] as UserMessage[],
              nextStep,
              remove(id: string) {
                const idx = nextStep.findIndex(item => item.id === id);
                if (idx >= 0) {
                  nextStep.splice(idx, 1);
                  removedNoticeCount += 1;
                }
              },
            },
            whenIdle: () => activity,
            runMaintenance: <T>(work: (signal: AbortSignal) => Promise<T>) => work(new AbortController().signal),
            followup: (message: UserMessage) => {
              activity = (async () => {
                const turn = session.snapshotEvents().filter(e => e.type === 'turn/start').length + 1;
                session.append('turn/start', { turn });
                try {
                  expect(await executeRootSetup(agent, [message], turn)).toBe(true);
                  session.append('turn/end', { turn, reason: { kind: 'completed' } });
                } catch {
                  session.append('turn/end', { turn, reason: { kind: 'blocked' } });
                }
              })();
              void activity.catch(() => {});
            },
          } as unknown as Agent;
          return agent;
        };

        const resumedHandles = new Map<SessionId, { agent: Agent; dispose: ReturnType<typeof vi.fn> }>();
        ctx.provide('agents', {
          get: (id: SessionId) => liveAgents.get(id),
          resume: async ({ resumeSessionId }: { resumeSessionId: SessionId }) => {
            const handle = resumedHandles.get(resumeSessionId);
            if (!handle) throw new Error(`missing resumed session ${resumeSessionId}`);
            liveAgents.set(resumeSessionId, handle.agent);
            return handle;
          },
        } as unknown as Context['agents']);
        ctx.provide('sessions', {
          flush: flushSpy,
          get: (id: SessionId) => liveAgents.get(id)?.session,
        } as unknown as Context['sessions']);
        ctx.provide('sessionController', {
          rename: renameSpy,
        } as unknown as Context['sessionController']);
        ctx.provide('workingDirectory', {
          get: (s: Session) => cwdById.get(s.id) ?? '',
          set: setSpy,
        } as unknown as Context['workingDirectory']);
        const workspaceMap = new Map<string, { id: string; path: string; sessionIds: SessionId[]; attachSession(id: SessionId): Promise<void> }>();
        ctx.provide('workspaceRegistry', {
          create: async (path: string) => {
            let ws = workspaceMap.get(path);
            if (!ws) {
              ws = {
                id: `ws-${workspaceMap.size}`,
                path,
                sessionIds: [],
                async attachSession(id: SessionId) { if (!this.sessionIds.includes(id)) this.sessionIds.push(id); },
              };
              workspaceMap.set(path, ws);
            }
            return ws;
          },
        } as unknown as Context['workspaceRegistry']);
        ctx.provide('agentDefaultModel', {
          currentSelection: () => ({ provider: 'mock', model: 'm' }),
        } as unknown as Context['agentDefaultModel']);

        const invalidateSpy = vi.fn();
        const registry = {
          config: RegistryConfig({ dataDir }),
          isManagedWorkspacePath: (p: string) => isManagedWorkspacePath(p, { dshHome, dataDir }),
          isManagedWorkspacePathSync: (p: string) => isManagedWorkspacePathSync(p, { dshHome, dataDir }),
          invalidate: () => {},
        } as unknown as DshBotRegistry;
        engines.set(registry, { invalidate: invalidateSpy } as unknown as GroupEngines);

        const groups = new Groups(ctx, registry, domain, () => {});
        const state = (groups as unknown as { state: GroupState }).state;
        const roots = (groups as unknown as { roots: GroupRoots }).roots;

        // 1. Legacy group rooted at sharedBots restores with sharedBots intact, can switch to userDir and back to sharedBots,
        // while still blocking sibling Bot homes!
        const legacySid = SessionId(gLegacy.rootSessionId);
        const legacyAgent = makeRootAgent(legacySid, sharedBots, sharedBots);
        const legacyDispose = vi.fn(async () => { liveAgents.delete(legacySid); });
        resumedHandles.set(legacySid, { agent: legacyAgent, dispose: legacyDispose });
        await roots.restore(gLegacy);
        expect(cwdById.get(legacySid)).toBe(sharedBots);
        expect(groups.dispatchDirectory({ groupId: gLegacy.id, groupCreatedAt: gLegacy.createdAt, memberId: 'm-2', membershipRevision: 1 }, botKey)).toBe(sharedBots);

        expect(await roots.setWorkingDirectory(groupKey(gLegacy), sharedBots, userDir)).toEqual({ sessionId: legacySid, cwd: userDir });
        await expect(roots.setWorkingDirectory(groupKey(gLegacy), userDir, alphaHome)).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        expect(await roots.setWorkingDirectory(groupKey(gLegacy), userDir, sharedBots)).toEqual({ sessionId: legacySid, cwd: sharedBots });

        // 2. Managed group restored with a valid canonical userDir preserves userDir WITHOUT calling working.set.
        const managedSid = SessionId(gManaged.rootSessionId);
        const validAgent = makeRootAgent(managedSid, groupADir, userDir);
        const validDispose = vi.fn(async () => { liveAgents.delete(managedSid); });
        resumedHandles.set(managedSid, { agent: validAgent, dispose: validDispose });
        const setsBeforeValidRestore = setSpy.mock.calls.length;
        await roots.restore(gManaged);
        expect(setSpy).toHaveBeenCalledTimes(setsBeforeValidRestore);
        expect(cwdById.get(managedSid)).toBe(userDir);
        expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBe(userDir);

        // 3. Historical unsafe cwds (sibling group, Bot home, uncanonicalized symlinks including symlink to own group, vanished dir)
        // are sanitized back to group.cwd on restore and real directory notices are discarded!
        for (const unsafeHistorical of [groupBDir, alphaHome, userLink, ownGroupLink, join(base, 'vanished-history')]) {
          liveAgents.delete(managedSid);
          state.roots.delete(gManaged.id);
          const poisonedAgent = makeRootAgent(managedSid, groupADir, unsafeHistorical);
          const poisonedDispose = vi.fn(async () => { liveAgents.delete(managedSid); });
          resumedHandles.set(managedSid, { agent: poisonedAgent, dispose: poisonedDispose });
          const invalidatesBefore = invalidateSpy.mock.calls.length;
          const removedBefore = removedNoticeCount;
          await roots.restore(gManaged);
          expect(cwdById.get(managedSid)).toBe(groupADir);
          expect(poisonedAgent.inbox.nextStep).toEqual([]);
          expect(removedNoticeCount).toBe(removedBefore + 1);
          expect(invalidateSpy.mock.calls.length).toBeGreaterThan(invalidatesBefore);
          expect(state.roots.get(gManaged.id)?.agent).toBe(poisonedAgent);
        }

        // 4. If sanitizing an unsafe restored cwd fails (flush=false), restore fails closed BEFORE initialize() (renameSpy NOT called),
        // never exposes the root in state.roots, and disposes/detaches the owned handle!
        liveAgents.delete(managedSid);
        state.roots.delete(gManaged.id);
        const failSanitizeAgent = makeRootAgent(managedSid, groupADir, groupBDir);
        const failSanitizeDispose = vi.fn(async () => { liveAgents.delete(managedSid); });
        resumedHandles.set(managedSid, { agent: failSanitizeAgent, dispose: failSanitizeDispose });
        const renamesBeforeFailSanitize = renameSpy.mock.calls.length;
        const setsBeforeFailSanitize = setSpy.mock.calls.length;
        flushResult = false;
        await expect(roots.restore(gManaged)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
        expect(setSpy).toHaveBeenCalledTimes(setsBeforeFailSanitize + 1);
        expect(setSpy.mock.calls[setsBeforeFailSanitize]).toEqual([failSanitizeAgent, groupADir, expect.any(AbortSignal)]);
        expect(renameSpy).toHaveBeenCalledTimes(renamesBeforeFailSanitize);
        expect(failSanitizeDispose).toHaveBeenCalledOnce();
        expect(state.roots.has(gManaged.id)).toBe(false);
        expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBeUndefined();

        // 5. Defense-in-depth: dispatchDirectory refuses managed/symlink cwds (including symlink to own group)
        // AND refuses ANY active state.reasons ('recovery-needed', 'root-unavailable', 'root-owned-elsewhere') even while state.roots holds the root!
        flushResult = true;
        liveAgents.delete(managedSid);
        const cleanAgent = makeRootAgent(managedSid, groupADir, groupADir);
        const cleanDispose = vi.fn(async () => { liveAgents.delete(managedSid); });
        resumedHandles.set(managedSid, { agent: cleanAgent, dispose: cleanDispose });
        await roots.restore(gManaged);
        for (const blockedLive of [alphaHome, userLink, ownGroupLink]) {
          cwdById.set(managedSid, blockedLive);
          expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBeUndefined();
        }
        cwdById.set(managedSid, groupADir);
        for (const reason of ['recovery-needed', 'root-unavailable', 'root-owned-elsewhere'] as const) {
          state.reasons.set(gManaged.id, reason);
          expect(state.roots.get(gManaged.id)?.agent).toBe(cleanAgent);
          expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBeUndefined();
        }
        state.reasons.delete(gManaged.id);
        expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBe(groupADir);

        // 6. setWorkingDirectory flush throw rolls back cleanly with zero leftover notices; flush failure + rollback failure
        // invalidates engines, marks root-unavailable, and detaches owned diverged root!
        flushError = new Error('group sessions.flush rejected');
        await expect(roots.setWorkingDirectory(groupKey(gManaged), groupADir, userDir)).rejects.toThrow('group sessions.flush rejected');
        expect(cwdById.get(managedSid)).toBe(groupADir);
        expect(cleanAgent.inbox.nextStep).toEqual([]);
        expect(state.roots.get(gManaged.id)?.agent).toBe(cleanAgent);

        flushResult = false;
        failSetTargets = new Set([groupADir]);
        const invalidatesBeforeFail = invalidateSpy.mock.calls.length;
        await expect(roots.setWorkingDirectory(groupKey(gManaged), groupADir, userDir)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
        expect(invalidateSpy.mock.calls.length).toBeGreaterThan(invalidatesBeforeFail);
        expect(state.reasons.get(gManaged.id)).toBe('root-unavailable');
        expect(cleanDispose).toHaveBeenCalledOnce();
        expect(state.roots.has(gManaged.id)).toBe(false);
        expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBeUndefined();

        // 7. When owned dispose throws during detachDivergedRoot, previous handle stays in state.roots with reason='root-unavailable',
        // dispatchDirectory stays blocked, retrying restore while flush fails stays fail-closed, and once flush recovers restore() republishes and clears the reason!
        flushResult = true;
        failSetTargets = new Set();
        liveAgents.delete(managedSid);
        const stickyAgent = makeRootAgent(managedSid, groupADir, groupADir);
        const stickyDispose = vi.fn(async () => { throw new Error('dispose failed'); });
        resumedHandles.set(managedSid, { agent: stickyAgent, dispose: stickyDispose });
        await roots.restore(gManaged);
        expect(state.reasons.has(gManaged.id)).toBe(false);

        flushResult = false;
        failSetTargets = new Set([groupADir]);
        await expect(roots.setWorkingDirectory(groupKey(gManaged), groupADir, userDir)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
        expect(stickyDispose).toHaveBeenCalledOnce();
        expect(state.roots.get(gManaged.id)?.agent).toBe(stickyAgent);
        expect(state.reasons.get(gManaged.id)).toBe('root-unavailable');
        expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBeUndefined();

        // Retry restore while flush is still failing -> republishes existing handle, still fails closed!
        await expect(roots.restore(gManaged)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
        expect(state.reasons.get(gManaged.id)).toBe('root-unavailable');
        expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBeUndefined();

        // Once flush recovers, restore() republishes existing previous handle, flushes, clears root-unavailable, and restores dispatchDirectory!
        flushResult = true;
        failSetTargets = new Set();
        const renamesBeforeRecover = renameSpy.mock.calls.length;
        await roots.restore(gManaged);
        expect(renameSpy.mock.calls.length).toBeGreaterThan(renamesBeforeRecover);
        expect(state.reasons.has(gManaged.id)).toBe(false);
        expect(groups.dispatchDirectory({ groupId: gManaged.id, groupCreatedAt: gManaged.createdAt, memberId: 'm-1', membershipRevision: 1 }, botKey)).toBe(userDir);

        await domain.close();
      } finally {
        await ctx.fiber.dispose();
      }
    }));
});

it('uses the public default environment directory and rejects stale or mismatched paths', async () => {
  const row = {id:'a',defaultEnvironmentId:'primary',sessionIds:[]};
  const remove = vi.fn();
  const registry = {list:()=>[row],get:()=>row,delete:remove,
    environments:{mainDirectory:(id:string)=>id==='primary'?'/root/home':'/other'}} as unknown as Context['workspaceRegistry'];
  expect(workspaceDirectory(registry,{path:'/legacy'})).toBe('/legacy');
  expect(workspaceDirectory(registry,row)).toBe('/root/home');
  expect(workspaceDirectory(registry,{...row,path:'/stale'})).toBeUndefined();
  expect(workspaceDirectory({} as Context['workspaceRegistry'],row)).toBeUndefined();
  const capture = await capturePrivateWorkspace(registry,'/root/home');
  expect(capture).toEqual({id:'a',path:'/root/home'});
  row.defaultEnvironmentId='changed';
  expect(await cleanupDeletedPrivateWorkspace(registry,'/root/home',capture)).toBe(false);
  expect(remove).not.toHaveBeenCalled();
});
