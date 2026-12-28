import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Context, Service } from '@deepseek-ai/cordis';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry';
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy';
import SessionStore, { type Session, SessionId, type SessionHeader } from '@deepseek-ai/dsh-session';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SessionTitle from '@deepseek-ai/dsh-session-title';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import type { SubagentResult } from '@deepseek-ai/dsh-subagent';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import WorkingDirectoryService from '@deepseek-ai/dsh-working-directory';
import { WorkspaceRegistry, type WorkspaceId } from '@deepseek-ai/dsh-workspace';
import { describe, expect, it, vi } from 'vitest';
// Import compiled Host modules so TypeScript's lowering of standard @Remote decorators
// and shared module singletons match production runtime (same convention as registry.spec.ts).
import { executeRootSetup } from '../lib/host/groups/root-guard.js';
import { Groups, groupsDomain } from '../lib/host/groups/service.js';
import { BotHomes, GroupWorkspaces, groupWorkspaceDirName, validateDefaultCwd } from '../src/host/home.js';
import { MainSessions, mainSessionDomain } from '../lib/host/main-session.js';
import { DshBotRegistry } from '../lib/host/registry.js';
import { GROUP_ROOT_PRESET, groupKey } from '../lib/shared/groups.js';

function required<T>(value: T | undefined | null, label = 'value'): T {
  if (value == null) throw new Error(`Missing ${label}`);
  return value;
}

function insideRoot(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

class PresetDouble extends Service {
  readonly current = new Map<string, PresetDefinition>();
  constructor(ctx: Context) {
    super(ctx, 'agentPresets');
  }
  async readDocument(agentPreset: string) {
    return {
      agentPreset,
      content: '- id: persona\n  name: "@deepseek-ai/dsh-persona"\n- id: skill-filesystem\n  name: "@deepseek-ai/dsh-skill-filesystem"\n',
    };
  }
  async register(definition: PresetDefinition): Promise<() => Promise<void>> {
    if (this.current.has(definition.id)) throw new Error(`Duplicate preset: ${definition.id}`);
    this.current.set(definition.id, structuredClone(definition));
    let disposed = false;
    return async () => {
      if (disposed) return;
      disposed = true;
      this.current.delete(definition.id);
    };
  }
  async mount() {}
  async list() {
    return [...this.current.values()].map(({ id, name, description }) => ({ id, name, description, isDefault: false }));
  }
}

interface ChildTurnObservation {
  preset: string;
  parentId: string;
  headerCwd: string | undefined;
  workingDirectory: string;
  sandboxWorkspaceRoot: string;
  sandboxMode: string;
  output?: string;
}

interface HarnessOptions {
  onGroupChild?: (
    childAgent: Agent,
    observation: ChildTurnObservation,
    prompt: string,
  ) => Promise<string> | string;
}

/**
 * Isolated end-to-end Host harness using real temporary directories under `os.tmpdir()`
 * and real DSH storageDomain (JSON), WorkspaceRegistry, WorkingDirectoryService,
 * SandboxPolicyService, SessionStore, DshBotRegistry, MainSessions, and Groups.
 */
async function withWorkspaceHarness(
  run: (harness: Awaited<ReturnType<typeof createHarness>>) => Promise<void>,
  options: HarnessOptions = {},
) {
  const rawBase = await mkdtemp(join(tmpdir(), 'dsh-bot-workspace-binding-'));
  const previousHome = process.env.DSH_HOME;
  let harness: Awaited<ReturnType<typeof createHarness>> | undefined;
  try {
    const base = await realpath(rawBase);
    const root = join(base, 'dsh-home');
    const userRoot = join(base, 'user-projects');
    await mkdir(root, { recursive: true });
    await mkdir(userRoot, { recursive: true });
    process.env.DSH_HOME = root;
    harness = await createHarness(root, userRoot, options);
    await run(harness);
  } finally {
    await harness?.destroy();
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    await rm(rawBase, { recursive: true, force: true });
  }
}

async function createHarness(root: string, userRoot: string, options: HarnessOptions) {
  const persistedHeaders = new Map<string, SessionHeader>();
  const persistedSessions = new Map<string, Session>();
  const childObservations: ChildTurnObservation[] = [];

  let activeRuntime: Awaited<ReturnType<typeof boot>> | undefined;

  async function boot() {
    const previousHome = process.env.DSH_HOME;
    process.env.DSH_HOME = root;
    const ctx = new Context();
    try {
      await ctx.plugin(Storage).await();
      await ctx.plugin(storageJson, { root: join(root, 'storage') }).await();
      await ctx.plugin(storageDomain, { backend: 'json' }).await();
      await ctx.plugin(SessionProjections).await();
      await ctx.plugin(SessionStore).await();
      await ctx.plugin(SessionTitle, { fallbackMaxWords: 10, fallbackMaxBytes: 128, maxTitleBytes: 256 }).await();
      await ctx.plugin(SystemPrompt, {}).await();

      // Minimal real-fs adapter matching @deepseek-ai/dsh-working-directory's contract.
      (ctx.provide as (name: string, value: unknown) => () => void)('fs', {
        async resolve(targetPath: string, opts?: { cwd?: string }) {
          return isAbsolute(targetPath) ? resolve(targetPath) : resolve(opts?.cwd ?? root, targetPath);
        },
        async stat(targetPath: string) {
          try {
            const info = await stat(targetPath);
            return { type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other' };
          } catch {
            return undefined;
          }
        },
        processPath(targetPath: string) {
          return targetPath;
        },
      });

      await ctx.plugin(WorkingDirectoryService, { defaultDirectory: root }).await();
      await ctx.plugin(SandboxPolicyService, { mode: 'workspace-write', workspaceRoot: root }).await();
      await ctx.plugin(PresetDouble).await();

      const liveAgents = new Map<string, AgentHandle>();

      ctx.provide('sessionPersistence', {
        list: async () => [...persistedHeaders.values()].map(header => ({ header: structuredClone(header) })),
        stat: async (id: SessionId) => {
          const live = ctx.sessions.get(id)?.header;
          if (live) return { header: structuredClone(live) };
          const saved = persistedHeaders.get(id);
          return saved ? { header: structuredClone(saved) } : undefined;
        },
      } as unknown as Context['sessionPersistence']);

      await ctx.plugin(WorkspaceRegistry).await();

      ctx.provide('agentDefaultModel', {
        currentSelection: () => ({ provider: 'synthetic', model: 'loopback' }),
      } as unknown as Context['agentDefaultModel']);

      const makeAgent = (session: Session, isGroupRoot: boolean): Agent => {
        let activity = Promise.resolve();
        const agent = {
          id: session.id,
          session,
          ctx,
          status: 'idle',
          inbox: { nextTurn: [], nextStep: [] },
          whenIdle: () => activity,
          runMaintenance: <T>(task: (signal: AbortSignal) => Promise<T>) => task(new AbortController().signal),
          followup: (message: import('@deepseek-ai/dsh-llm').UserMessage) => {
            activity = (async () => {
              const turn = session.snapshotEvents().filter(e => e.type === 'turn/start').length + 1;
              session.append('turn/start', { turn });
              try {
                if (isGroupRoot) {
                  expect(await executeRootSetup(agent, [message], turn)).toBe(true);
                }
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

      const createAgent = vi.fn(async ({ sessionId, meta }: { sessionId: SessionId; meta?: { cwd?: string; agentPreset?: string } }) => {
        const session = ctx.sessions.create(sessionId, {
          meta: { createdAt: Date.now(), isSeeded: false, ...meta },
        });
        persistedHeaders.set(session.id, structuredClone(session.header));
        persistedSessions.set(session.id, session);
        const agent = makeAgent(session, meta?.agentPreset === GROUP_ROOT_PRESET);
        const handle: AgentHandle = {
          agent,
          dispose: vi.fn(async () => {
            liveAgents.delete(session.id);
          }),
        };
        liveAgents.set(session.id, handle);
        return handle;
      });

      const resumeAgent = vi.fn(async ({ resumeSessionId }: { resumeSessionId: SessionId }) => {
        const saved = persistedSessions.get(resumeSessionId);
        if (!saved) throw new Error(`Session not persisted: ${resumeSessionId}`);
        let session = ctx.sessions.get(resumeSessionId);
        if (!session) {
          session = ctx.sessions.create(resumeSessionId, { meta: structuredClone(saved.header) });
          for (const event of saved.snapshotEvents()) {
            if (event.type === 'working-directory/change') {
              session.append('working-directory/change', event.data);
            }
          }
        }
        const agent = makeAgent(session, session.header.agentPreset === GROUP_ROOT_PRESET);
        const handle: AgentHandle = {
          agent,
          dispose: vi.fn(async () => {
            liveAgents.delete(session.id);
          }),
        };
        liveAgents.set(session.id, handle);
        return handle;
      });

      ctx.provide('agents', {
        get: (id: SessionId) => liveAgents.get(id)?.agent,
        create: createAgent,
        resume: resumeAgent,
      } as unknown as Context['agents']);

      vi.spyOn(ctx.sessions, 'flush').mockImplementation(async session => {
        persistedHeaders.set(session.id, structuredClone(session.header));
        persistedSessions.set(session.id, session);
        return true;
      });

      const sessionListRows = () =>
        [...persistedHeaders.values()].map(header => ({
          sessionId: header.id,
          updatedAt: header.createdAt,
          running: false,
          blank: false,
          agentAvailable: liveAgents.has(header.id),
          parentSessionId: header.parentSession,
          origin: header.origin,
          projections: { values: { agentPreset: header.agentPreset } },
        }));

      // Mirrors native @deepseek-ai/dsh-api-session-controller create() workspace->cwd->attachSession semantics.
      const createSession = vi.fn(async (request: { sessionId?: SessionId; workspaceId?: WorkspaceId; agentPreset?: string }) => {
        const workspace = request.workspaceId ? ctx.workspaceRegistry.get(request.workspaceId) : undefined;
        if (request.workspaceId && !workspace) throw new Error(`Workspace not found: ${request.workspaceId}`);
        const id = request.sessionId ?? SessionId(`session-${randomUUID()}`);
        const session = ctx.sessions.create(id, {
          meta: {
            createdAt: Date.now(),
            isSeeded: false,
            ...(workspace ? { cwd: workspace.path } : {}),
            ...(request.agentPreset ? { agentPreset: request.agentPreset } : {}),
          },
        });
        persistedHeaders.set(session.id, structuredClone(session.header));
        persistedSessions.set(session.id, session);
        if (workspace) await workspace.attachSession(session.id);
        return { sessionId: session.id, agentPreset: request.agentPreset };
      });

      const renameSession = vi.fn(async ({ sessionId, title }: { sessionId: SessionId; title: string }) => {
        let session = ctx.sessions.get(sessionId);
        if (!session) {
          const saved = required(persistedHeaders.get(sessionId), `header:${sessionId}`);
          session = ctx.sessions.create(sessionId, { meta: structuredClone(saved) });
        }
        const accepted = ctx.sessionTitle.rename(session, title);
        return { title: accepted.title, seq: accepted.eventSeq };
      });

      const projections = vi.fn(async ({ sessionId }: { sessionId: SessionId }) => {
        const session = ctx.sessions.get(sessionId);
        if (session) return { kind: 'sequenced' as const, asOfSeq: 0, values: ctx.sessionProjections.snapshot(session).values };
        const header = persistedHeaders.get(sessionId);
        if (!header) return null;
        return { kind: 'sequenced' as const, asOfSeq: 0, values: { agentPreset: header.agentPreset } };
      });

      const resolveAgent = vi.fn(async (sessionId: SessionId) => {
        const existing = liveAgents.get(sessionId);
        if (existing) return { agent: existing.agent };
        const handle = await resumeAgent({ resumeSessionId: sessionId });
        return { agent: handle.agent };
      });

      ctx.provide('sessionController', {
        list: async () => ({ items: sessionListRows() }),
        create: createSession,
        rename: renameSession,
        projections,
        resolveAgent,
      } as unknown as Context['sessionController']);

      // Mirrors native @deepseek-ai/dsh-subagent spawn: inherits parent.session.header.cwd for
      // child header.cwd (sandbox workspaceRoot) and workingDirectory.ensure(parent) for effective cwd.
      const startActivation = vi.fn(
        async (input: {
          childId?: SessionId;
          signal: AbortSignal;
          request: { parent: Agent; agentPreset: string; prompt: { text?: string }[]; cwd?: string };
        }) => {
          const childId = input.childId ?? SessionId(`child-${randomUUID()}`);
          const parent = input.request.parent;
          const parentEffectiveCwd = await ctx.workingDirectory.ensure(parent, input.signal);
          const childEffectiveCwd = input.request.cwd ?? parentEffectiveCwd;
          const childSession = ctx.sessions.create(childId, {
            meta: {
              createdAt: Date.now(),
              isSeeded: false,
              cwd: parent.session.header.cwd,
              parentSession: parent.session.id,
              origin: 'subagent',
              delegationDepth: (parent.session.header.delegationDepth ?? 0) + 1,
              agentPreset: input.request.agentPreset,
            },
          });
          const childAgent = makeAgent(childSession, false);
          if (childEffectiveCwd !== childSession.header.cwd) {
            await ctx.workingDirectory.set(childAgent, childEffectiveCwd, input.signal);
          }
          const resolvedPolicy = ctx.sandboxPolicy.resolve({ session: childSession });
          const observation: ChildTurnObservation = {
            preset: input.request.agentPreset,
            parentId: parent.session.id,
            headerCwd: childSession.header.cwd,
            workingDirectory: ctx.workingDirectory.get(childSession),
            sandboxWorkspaceRoot: resolvedPolicy.workspaceRoot,
            sandboxMode: resolvedPolicy.mode,
          };
          childObservations.push(observation);
          const promptText = input.request.prompt.map(b => b.text ?? '').join('\n');
          const text = options.onGroupChild
            ? await options.onGroupChild(childAgent, observation, promptText)
            : `ok:${observation.workingDirectory}`;
          observation.output = text;
          const result: Promise<SubagentResult> = Promise.resolve({
            output: [{ type: 'text', text }],
            stopReason: 'completed',
          });
          return {
            childId,
            result,
            dispose: vi.fn(async () => {}),
          };
        },
      );

      ctx.provide('subagents', {
        drainDescendants: async () => {},
        getProvider: () => ({
          inheritsParentContext: false,
          capabilities: { agentPreset: true, agentOptions: true, depthLimit: true },
        }),
        startActivation,
      } as unknown as Context['subagents']);

      const registryFork = ctx.plugin(DshBotRegistry, {
        seedExamples: false,
        presetIdPrefix: 'bot-',
        presetOrder: 50,
        dataDir: join(root, 'data'),
        groupRoundTimeoutMs: 5000,
        groupTaskTimeoutMs: 5000,
      });
      await registryFork.await();
      const registry = ctx.dshBots as unknown as DshBotRegistry;
      await registry.waitUntilReady();

      const mains = new MainSessions(ctx, registry);
      await mains.start();
      registry.mainSessions = mains;

      const groupDomain = await ctx.storageDomain.open(groupsDomain);
      const groups = new Groups(ctx, registry, groupDomain, () => {});
      await groups.start();

      return {
        ctx,
        registry,
        mains,
        groups,
        groupDomain,
        startActivation,
        seedLegacySession(id: string, meta: Partial<SessionHeader>) {
          const sid = SessionId(id);
          const session = ctx.sessions.create(sid, {
            meta: { createdAt: Date.now(), isSeeded: false, ...meta },
          });
          persistedHeaders.set(sid, structuredClone(session.header));
          persistedSessions.set(sid, session);
          return session;
        },
        async shutdown() {
          await groups.close();
          await mains.close();
          await registryFork.dispose();
          await ctx.fiber.dispose();
        },
      };
    } finally {
      if (previousHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previousHome;
    }
  }

  activeRuntime = await boot();

  return {
    root,
    userRoot,
    get runtime() {
      return required(activeRuntime, 'runtime');
    },
    childObservations,
    async restart() {
      if (activeRuntime) {
        await activeRuntime.shutdown();
        activeRuntime = undefined;
      }
      activeRuntime = await boot();
      return activeRuntime;
    },
    async destroy() {
      if (activeRuntime) {
        await activeRuntime.shutdown();
        activeRuntime = undefined;
      }
    },
  };
}

describe('Bot and group workspace binding regressions (isolated temp directories)', () => {
  it('gives 6 newly created Bots distinct private homes, workspaces, session cwds, and sandbox roots', async () =>
    withWorkspaceHarness(async h => {
      const { ctx, registry, mains } = h.runtime;
      const sharedBots = await registry.ensureBotsWorkspace();
      const botIds = ['architect', 'coder', 'reviewer', 'tester', 'writer', 'ops'];
      const seenPaths = new Set<string>();
      const seenWorkspaces = new Set<string>();

      for (const [index, id] of botIds.entries()) {
        const bot = await registry.create({ id, name: `Bot ${index + 1} (${id})` });
        const main = await mains.open(bot.id, bot.createdAt);
        const session = required(ctx.sessions.get(SessionId(main.sessionId)), `session:${id}`);
        const expectedHome = join(h.root, 'dsh-bot', 'bots', id, 'home');
        const resolvedPolicy = ctx.sandboxPolicy.resolve({ session });
        const effectiveCwd = ctx.workingDirectory.get(session);
        const workspace = ctx.workspaceRegistry.list().find(w => w.sessionIds.includes(session.id));

        expect(session.header.cwd).toBe(expectedHome);
        expect(effectiveCwd).toBe(expectedHome);
        expect(resolvedPolicy.workspaceRoot).toBe(expectedHome);
        expect(session.header.cwd).not.toBe(sharedBots.path);
        expect(workspace).toBeDefined();
        expect(workspace?.path).toBe(expectedHome);
        expect(workspace?.title).toBe(bot.name);
        expect(workspace?.id).not.toBe(sharedBots.workspaceId);
        // Sandbox write root does NOT include parent `.home-owner.json` or sibling Bots.
        expect(insideRoot(resolvedPolicy.workspaceRoot, join(dirname(expectedHome), '.home-owner.json'))).toBe(false);
        expect(insideRoot(resolvedPolicy.workspaceRoot, sharedBots.path)).toBe(false);

        await writeFile(join(expectedHome, 'owner.txt'), `private:${id}`, 'utf8');
        seenPaths.add(expectedHome);
        seenWorkspaces.add(required(workspace?.id));
      }

      expect(seenPaths.size).toBe(6);
      expect(seenWorkspaces.size).toBe(6);

      // Restart preserves exact bindings, workspaces, and private files without creating duplicates.
      const restarted = await h.restart();
      for (const id of botIds) {
        const bot = await restarted.registry.get(id);
        const reopened = await restarted.mains.open(bot.id, bot.createdAt);
        const expectedHome = join(h.root, 'dsh-bot', 'bots', id, 'home');
        const header = (await restarted.ctx.sessionPersistence.stat(SessionId(reopened.sessionId)))?.header;
        expect(header?.cwd).toBe(expectedHome);
        expect(await readFile(join(expectedHome, 'owner.txt'), 'utf8')).toBe(`private:${id}`);
      }
    }));

  // Multiple native turns and real filesystem checks share this case's budget.
  it('enforces same-group sharing and cross-group isolation with distinct default group directories', { timeout: 15_000 }, async () =>
    withWorkspaceHarness(
      async h => {
        const { ctx, registry, groups } = h.runtime;
        const sharedBots = await registry.ensureBotsWorkspace();
        const alpha = await registry.create({ id: 'alpha', name: 'Alpha' });
        const beta = await registry.create({ id: 'beta', name: 'Beta' });
        const members = [
          { botId: alpha.id, botCreatedAt: alpha.createdAt },
          { botId: beta.id, botCreatedAt: beta.createdAt },
        ];

        // Even two groups with the SAME display name get distinct, isolated directories under groups/.
        const groupA = await groups.create({
          operationId: 'op-group-a',
          name: '测试群',
          members,
          mode: 'round-robin',
          autoAllowExport: true,
          historyConfirmed: true,
        });
        const groupB = await groups.create({
          operationId: 'op-group-b',
          name: '测试群',
          members,
          mode: 'round-robin',
          autoAllowExport: true,
          historyConfirmed: true,
        });

        expect(groupA.cwd).not.toBe(sharedBots.path);
        expect(groupB.cwd).not.toBe(sharedBots.path);
        expect(groupA.cwd).not.toBe(groupB.cwd);
        expect(dirname(groupA.cwd)).toBe(join(h.root, 'dsh-bot', 'groups'));
        expect(dirname(groupB.cwd)).toBe(join(h.root, 'dsh-bot', 'groups'));
        expect((await stat(groupA.cwd)).mode & 0o777).toBe(0o700);
        expect((await stat(groupB.cwd)).mode & 0o777).toBe(0o700);

        const openedA = await groups.open(groupKey(groupA));
        const openedB = await groups.open(groupKey(groupB));
        expect(openedA.workspaceId).not.toBe(sharedBots.workspaceId);
        expect(openedB.workspaceId).not.toBe(sharedBots.workspaceId);
        expect(openedA.workspaceId).not.toBe(openedB.workspaceId);
        expect(ctx.workspaceRegistry.get(openedA.workspaceId as WorkspaceId)?.path).toBe(groupA.cwd);
        expect(ctx.workspaceRegistry.get(openedB.workspaceId as WorkspaceId)?.path).toBe(groupB.cwd);

        // Turn 1 in Group A (Member 1 writes artifact.txt into Group A's workspace)
        const turnA1 = await groups.send(groupKey(groupA), {
          operationId: 'turn-a-1',
          text: 'write-shared-file',
          expectedMembershipRevision: 1,
        });
        await groups.waitForTurn(turnA1.id);

        // Turn 2 in Group A (Member 2 reads artifact.txt from the SAME Group A workspace)
        const turnA2 = await groups.send(groupKey(groupA), {
          operationId: 'turn-a-2',
          text: 'read-shared-file',
          expectedMembershipRevision: 1,
        });
        await groups.waitForTurn(turnA2.id);

        // Turn 1 in Group B (isolated: must NOT see Group A's artifact.txt)
        const turnB1 = await groups.send(groupKey(groupB), {
          operationId: 'turn-b-1',
          text: 'read-shared-file',
          expectedMembershipRevision: 1,
        });
        await groups.waitForTurn(turnB1.id);

        expect(h.childObservations).toHaveLength(3);
        const [obsA1, obsA2, obsB1] = h.childObservations;
        expect(obsA1).toMatchObject({
          preset: 'bot-alpha',
          headerCwd: groupA.cwd,
          workingDirectory: groupA.cwd,
          sandboxWorkspaceRoot: groupA.cwd,
        });
        expect(obsA2).toMatchObject({
          preset: 'bot-beta',
          headerCwd: groupA.cwd,
          workingDirectory: groupA.cwd,
          sandboxWorkspaceRoot: groupA.cwd,
        });
        expect(obsB1).toMatchObject({
          preset: 'bot-alpha',
          headerCwd: groupB.cwd,
          workingDirectory: groupB.cwd,
          sandboxWorkspaceRoot: groupB.cwd,
        });

        // Cross-group sandbox write boundary isolation + `.owners` outside workspaceRoot
        expect(insideRoot(required(obsA1).sandboxWorkspaceRoot, groupB.cwd)).toBe(false);
        expect(insideRoot(required(obsB1).sandboxWorkspaceRoot, groupA.cwd)).toBe(false);
        expect(insideRoot(required(obsA1).sandboxWorkspaceRoot, join(h.root, 'dsh-bot', 'groups', '.owners'))).toBe(false);
        expect(insideRoot(required(obsA1).sandboxWorkspaceRoot, sharedBots.path)).toBe(false);

        expect(obsA1?.output).toBe('WROTE');
        expect(obsA2?.output).toBe('READ:shared-from-member-1');
        expect(obsB1?.output).toBe('MISSING');

        const viewA = await groups.view(groupKey(groupA));
        const viewB = await groups.view(groupKey(groupB));
        expect(viewA.messages.some(m => m.text === 'READ:shared-from-member-1')).toBe(true);
        expect(viewB.messages.some(m => m.text === 'MISSING')).toBe(true);

        // Switching workingDirectory inside Group A updates subsequent turns' effective cwd
        // while keeping Group A's original sandbox workspaceRoot intact.
        const projectDir = join(h.userRoot, 'user-project-for-cd');
        await mkdir(projectDir);
        const moved = await groups.setWorkingDirectory(groupKey(groupA), groupA.cwd, projectDir);
        expect(moved.cwd).toBe(projectDir);
        const turnA3 = await groups.send(groupKey(groupA), {
          operationId: 'turn-a-3',
          text: 'check-after-cd',
          expectedMembershipRevision: 1,
        });
        await groups.waitForTurn(turnA3.id);
        const obsA3 = required(h.childObservations.at(-1));
        expect(obsA3.workingDirectory).toBe(projectDir);
        expect(obsA3.headerCwd).toBe(groupA.cwd);
        expect(obsA3.sandboxWorkspaceRoot).toBe(groupA.cwd);
        expect(obsA3.output).toBe(`CWD:${projectDir}`);

        // Group setWorkingDirectory rejects internal DSH_HOME dirs, sibling groups, Bot homes, and symlinks to them,
        // while allowing switching back to Group A's own managed cwd.
        const alphaHome = (await registry.ensureHome(alpha.id)).path;
        const groupBLink = join(h.userRoot, 'group-b-symlink');
        await symlink(groupB.cwd, groupBLink, 'dir');
        for (const blocked of [join(h.root, 'storage'), groupB.cwd, alphaHome, groupBLink]) {
          await expect(groups.setWorkingDirectory(groupKey(groupA), projectDir, blocked)).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        }
        const returned = await groups.setWorkingDirectory(groupKey(groupA), projectDir, groupA.cwd);
        expect(returned.cwd).toBe(groupA.cwd);

        // Idempotent create retry & restart keep the exact group cwd and files without creating duplicates.
        const replayA = await groups.create({
          operationId: 'op-group-a',
          name: '测试群',
          members,
          mode: 'round-robin',
          autoAllowExport: true,
          historyConfirmed: true,
        });
        expect(replayA.cwd).toBe(groupA.cwd);

        const restarted = await h.restart();
        const reopenedA = await restarted.groups.open(groupKey(groupA));
        const reopenedB = await restarted.groups.open(groupKey(groupB));
        expect(reopenedA.workspaceId).toBe(openedA.workspaceId);
        expect(reopenedB.workspaceId).toBe(openedB.workspaceId);
        expect((await restarted.groups.view(groupKey(groupA))).group.cwd).toBe(groupA.cwd);
        expect((await restarted.groups.view(groupKey(groupB))).group.cwd).toBe(groupB.cwd);
        expect(await readFile(join(groupA.cwd, 'artifact.txt'), 'utf8')).toBe('shared-from-member-1');
      },
      {
        onGroupChild: async (_child, obs, prompt) => {
          const payload = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as { question?: string };
          const command = payload.question ?? '';
          const artifact = join(obs.workingDirectory, 'artifact.txt');
          if (command === 'write-shared-file') {
            await writeFile(artifact, 'shared-from-member-1', 'utf8');
            return 'WROTE';
          }
          if (command === 'read-shared-file') {
            try {
              return `READ:${await readFile(artifact, 'utf8')}`;
            } catch {
              return 'MISSING';
            }
          }
          if (command === 'check-after-cd') {
            return `CWD:${obs.workingDirectory}`;
          }
          throw new Error(`Unexpected group child command: ${command}`);
        },
      },
    ));

  it('honors user-chosen Bot defaultCwd and explicit Group cwd without moving, chmodding, or deleting user files', async () =>
    withWorkspaceHarness(async h => {
      const { ctx, registry, mains, groups } = h.runtime;
      const botProject = join(h.userRoot, 'my-bot-project');
      const groupProject = join(h.userRoot, 'my-group-project');
      await mkdir(botProject, { mode: 0o755 });
      await mkdir(groupProject, { mode: 0o755 });
      await chmod(botProject, 0o755);
      await chmod(groupProject, 0o755);
      await writeFile(join(botProject, 'README.md'), 'user-bot-file', 'utf8');
      await writeFile(join(groupProject, 'SPEC.md'), 'user-group-file', 'utf8');

      const bot = await registry.create({ id: 'project-bot', name: 'Project Bot', defaultCwd: botProject });
      const main = await mains.open(bot.id, bot.createdAt);
      const session = required(ctx.sessions.get(SessionId(main.sessionId)));
      expect(session.header.cwd).toBe(botProject);
      expect(ctx.workingDirectory.get(session)).toBe(botProject);
      expect(ctx.sandboxPolicy.resolve({ session }).workspaceRoot).toBe(botProject);

      // Fresh conversation also honors defaultCwd.
      const fresh = await mains.fresh(bot.id, bot.createdAt, main.sessionId);
      const freshSession = required(ctx.sessions.get(SessionId(fresh.sessionId)));
      expect(freshSession.header.cwd).toBe(botProject);
      expect(ctx.sandboxPolicy.resolve({ session: freshSession }).workspaceRoot).toBe(botProject);

      const second = await registry.create({ id: 'reviewer', name: 'Reviewer' });
      const group = await groups.create({
        operationId: 'custom-group',
        name: 'Custom Project Group',
        cwd: groupProject,
        members: [
          { botId: bot.id, botCreatedAt: bot.createdAt },
          { botId: second.id, botCreatedAt: second.createdAt },
        ],
        mode: 'mention',
        historyConfirmed: true,
      });
      expect(group.cwd).toBe(groupProject);
      const opened = await groups.open(groupKey(group));
      expect(ctx.workspaceRegistry.get(opened.workspaceId as WorkspaceId)?.path).toBe(groupProject);

      // Creation paths reject internal DSH_HOME directories, Bot private homes, and symlinks targeting them.
      const secondHome = (await registry.ensureHome(second.id)).path;
      const internalLink = join(h.userRoot, 'internal-storage-link');
      await symlink(join(h.root, 'storage'), internalLink, 'dir');
      for (const blockedCwd of [join(h.root, 'storage'), secondHome, internalLink]) {
        await expect(registry.create({ id: 'blocked-bot', name: 'Blocked', defaultCwd: blockedCwd })).rejects.toMatchObject({ code: 'bot/invalid' });
        await expect(groups.create({
          operationId: `blocked-group-${blockedCwd}`,
          name: 'Blocked Group',
          cwd: blockedCwd,
          members: [
            { botId: bot.id, botCreatedAt: bot.createdAt },
            { botId: second.id, botCreatedAt: second.createdAt },
          ],
          mode: 'mention',
          historyConfirmed: true,
        })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      }

      // User files and permissions remain completely untouched.
      expect(await readFile(join(botProject, 'README.md'), 'utf8')).toBe('user-bot-file');
      expect(await readFile(join(groupProject, 'SPEC.md'), 'utf8')).toBe('user-group-file');
      expect((await stat(botProject)).mode & 0o777).toBe(0o755);
      expect((await stat(groupProject)).mode & 0o777).toBe(0o755);

      // Restart preserves both user-chosen bindings.
      const restarted = await h.restart();
      expect((await restarted.groups.view(groupKey(group))).group.cwd).toBe(groupProject);
      const reopenedBot = await restarted.mains.open(bot.id, bot.createdAt);
      expect(reopenedBot.sessionId).toBe(fresh.sessionId);
      expect((await restarted.ctx.sessionPersistence.stat(SessionId(reopenedBot.sessionId)))?.header.cwd).toBe(botProject);

      // If defaultCwd is removed on disk before first open, fail explicitly instead of falling back to shared bots.
      const ephemeral = join(h.userRoot, 'ephemeral-project');
      await mkdir(ephemeral);
      const vanishedBot = await restarted.registry.create({ id: 'vanished', name: 'Vanished', defaultCwd: ephemeral });
      await rm(ephemeral, { recursive: true });
      await expect(restarted.mains.open(vanishedBot.id, vanishedBot.createdAt)).rejects.toMatchObject({ code: 'bot/invalid' });
    }));

  it('preserves legacy Bot main sessions and legacy Groups rooted at shared bots without moving or deleting files', async () =>
    withWorkspaceHarness(async h => {
      const { ctx, registry, groupDomain, seedLegacySession } = h.runtime;
      const sharedBots = await registry.ensureBotsWorkspace();
      const legacyFile = join(sharedBots.path, 'legacy-artifact.txt');
      await writeFile(legacyFile, 'keep-me-in-place', 'utf8');

      // 1. Pre-existing legacy Bot main session bound at ~/.dsh/dsh-bot/bots
      const legacyBot = await registry.create({ id: 'legacy-bot', name: 'Legacy Bot' });
      const legacyPeer = await registry.create({ id: 'legacy-peer', name: 'Legacy Peer' });
      const legacyMainSession = seedLegacySession('legacy-main-session', {
        createdAt: legacyBot.createdAt + 10,
        cwd: sharedBots.path,
        agentPreset: 'bot-legacy-bot',
      });
      await required(ctx.workspaceRegistry.get(sharedBots.workspaceId as WorkspaceId)).attachSession(legacyMainSession.id);
      const mainTable = required(ctx.storageDomain.get(mainSessionDomain.name)).table('bindings');
      await mainTable.put(JSON.stringify([legacyBot.id, legacyBot.createdAt]), {
        botId: legacyBot.id,
        botCreatedAt: legacyBot.createdAt,
        sessionId: legacyMainSession.id,
      });

      // 2. Pre-existing legacy Group record with cwd === ~/.dsh/dsh-bot/bots
      const legacyGroupId = `group:${createHash('sha256').update('legacy-group-op').digest('hex')}`;
      const legacyRootId = `group-root-${randomUUID()}`;
      const legacyRootSession = seedLegacySession(legacyRootId, {
        createdAt: Date.now(),
        cwd: sharedBots.path,
        agentPreset: GROUP_ROOT_PRESET,
      });
      await required(ctx.workspaceRegistry.get(sharedBots.workspaceId as WorkspaceId)).attachSession(legacyRootSession.id);
      const now = Date.now();
      await groupDomain.table('groups').put(legacyGroupId, {
        id: legacyGroupId,
        operationId: 'legacy-group-op',
        createDigest: 'legacy-digest',
        name: 'Legacy Shared Group',
        rootSessionId: legacyRootId,
        rootPresetId: GROUP_ROOT_PRESET,
        cwd: sharedBots.path,
        mode: 'mention',
        membershipRevision: 1,
        revision: 1,
        archived: false,
        state: 'ready',
        createdAt: now,
        updatedAt: now,
        schemaVersion: 1,
      });
      await groupDomain.table('members').put('member:legacy-1', {
        id: 'member:legacy-1',
        group: { groupId: legacyGroupId, groupCreatedAt: now },
        bot: { botId: legacyBot.id, botCreatedAt: legacyBot.createdAt },
        order: 0,
        joinedAt: now,
        enabled: true,
      });
      await groupDomain.table('members').put('member:legacy-2', {
        id: 'member:legacy-2',
        group: { groupId: legacyGroupId, groupCreatedAt: now },
        bot: { botId: legacyPeer.id, botCreatedAt: legacyPeer.createdAt },
        order: 1,
        joinedAt: now,
        enabled: true,
      });

      // Restart and verify BOTH legacy Bot and legacy Group stay at sharedBots.path with zero file movement/deletion.
      const restarted = await h.restart();
      const reopenedMain = await restarted.mains.open(legacyBot.id, legacyBot.createdAt);
      expect(reopenedMain.sessionId).toBe(legacyMainSession.id);
      expect((await restarted.ctx.sessionPersistence.stat(legacyMainSession.id))?.header.cwd).toBe(sharedBots.path);

      const legacyGroupKey = { groupId: legacyGroupId, groupCreatedAt: now };
      const reopenedGroup = await restarted.groups.open(legacyGroupKey);
      expect(reopenedGroup.sessionId).toBe(legacyRootId);
      expect(reopenedGroup.workspaceId).toBe(sharedBots.workspaceId);
      expect((await restarted.groups.view(legacyGroupKey)).group.cwd).toBe(sharedBots.path);

      // No file was moved or deleted, and no unsolicited private home was created for legacy-bot.
      expect(await readFile(legacyFile, 'utf8')).toBe('keep-me-in-place');
      expect(await new BotHomes(h.root).existingDirectory(legacyBot.id)).toBeUndefined();
      expect(await new GroupWorkspaces(h.root).existingDirectory(legacyGroupId)).toBeUndefined();

      // Managed Bots root detection distinguishes private/shared Bot dirs and internal DSH_HOME dirs
      // from external user project dirs (used by Supergroup).
      const newBot = await restarted.registry.create({ id: 'fresh-bot', name: 'Fresh Bot' });
      const newHome = (await restarted.registry.ensureHome(newBot.id)).path;
      const userProject = join(h.userRoot, 'external-user-project');
      await mkdir(userProject);
      expect(await restarted.registry.isManagedBotsDirectory(sharedBots.path)).toBe(true);
      expect(await restarted.registry.isManagedBotsDirectory(newHome)).toBe(true);
      expect(await restarted.registry.isManagedBotsDirectory(join(h.root, 'storage'))).toBe(true);
      expect(await restarted.registry.isManagedBotsDirectory(userProject)).toBe(false);
    }));

  it('enforces path security against traversal, symlinks, unowned dirs, replaced inodes, and forged markers', async () => {
    const rawBase = await mkdtemp(join(tmpdir(), 'dsh-bot-workspace-security-'));
    const previousHome = process.env.DSH_HOME;
    try {
      const base = await realpath(rawBase);
      const root = join(base, 'dsh-home');
      const dataDir = join(root, 'data');
      const storageDir = join(root, 'storage');
      const userRoot = join(base, 'user-projects');
      await mkdir(dataDir, { recursive: true });
      await mkdir(storageDir, { recursive: true });
      await mkdir(userRoot, { recursive: true });
      process.env.DSH_HOME = root;
      const cwdOpts = { dshHome: root, dataDir };

      const safeDir = join(userRoot, 'safe');
      await mkdir(safeDir);
      const internalLink = join(userRoot, 'storage-escape-link');
      await symlink(storageDir, internalLink, 'dir');

      // 1. validateDefaultCwd rejects traversal segments, relative paths, NUL bytes, missing dirs, files,
      // and any path (direct or symlink) inside isolated dshHome/dataDir, without reading host DSH_HOME.
      const traversal = `${safeDir}/sub/../safe`;
      await expect(validateDefaultCwd(traversal, cwdOpts)).rejects.toMatchObject({ code: 'bot/invalid' });
      await expect(validateDefaultCwd(`${safeDir}\0x`, cwdOpts)).rejects.toMatchObject({ code: 'bot/invalid' });
      await expect(validateDefaultCwd('./relative', cwdOpts)).rejects.toMatchObject({ code: 'bot/invalid' });
      await expect(validateDefaultCwd(join(userRoot, 'missing'), cwdOpts)).rejects.toMatchObject({ code: 'bot/invalid' });
      const file = join(userRoot, 'plain.txt');
      await writeFile(file, 'not a dir', 'utf8');
      await expect(validateDefaultCwd(file, cwdOpts)).rejects.toMatchObject({ code: 'bot/invalid' });
      for (const internal of [root, storageDir, dataDir, internalLink]) {
        await expect(validateDefaultCwd(internal, cwdOpts)).rejects.toMatchObject({ code: 'bot/invalid' });
      }
      await expect(validateDefaultCwd(safeDir, cwdOpts)).resolves.toBeUndefined();

      // 2. GroupWorkspaces rejects invalid/traversing groupIds.
      const workspaces = new GroupWorkspaces(root);
      for (const badId of ['../escape', 'group:../escape', 'group:short', 'group:ZZZZ', 'plain-id', '']) {
        expect(() => groupWorkspaceDirName(badId, 'Test')).toThrow();
        await expect(workspaces.ensure(badId, 'Test')).rejects.toMatchObject({ code: 'bot/invalid' });
      }

      // 3. Reject symlinks at EVERY managed level (dsh-bot, groups, .owners, <groupDir>).
      const validId = `group:${'a'.repeat(64)}`;
      const dirName = groupWorkspaceDirName(validId, 'Alpha Team');
      expect(dirName).toBe(`alpha-team-${'a'.repeat(12)}`);
      const outside = join(userRoot, 'outside');
      await mkdir(outside);
      for (const components of [
        ['dsh-bot'],
        ['dsh-bot', 'groups'],
        ['dsh-bot', 'groups', '.owners'],
        ['dsh-bot', 'groups', dirName],
      ]) {
        await rm(join(root, 'dsh-bot'), { recursive: true, force: true });
        const parent = join(root, ...components.slice(0, -1));
        await mkdir(parent, { recursive: true });
        await symlink(outside, join(root, ...components), 'dir');
        await expect(workspaces.ensure(validId, 'Alpha Team')).rejects.toMatchObject({ code: 'bot/invalid' });
      }
      await rm(join(root, 'dsh-bot'), { recursive: true, force: true });

      // 4. Refuses to adopt a pre-existing unmarked directory and preserves its files.
      const preExisting = join(root, 'dsh-bot', 'groups', dirName);
      await mkdir(preExisting, { recursive: true });
      await writeFile(join(preExisting, 'precious.txt'), 'do-not-touch', 'utf8');
      await expect(workspaces.ensure(validId, 'Alpha Team')).rejects.toMatchObject({ code: 'bot/invalid' });
      expect(await readFile(join(preExisting, 'precious.txt'), 'utf8')).toBe('do-not-touch');
      await rm(join(root, 'dsh-bot'), { recursive: true, force: true });

      // 5. Rejects replaced inode, symlinked marker, and forged marker pointing at `.owners`.
      const id2 = `group:${'b'.repeat(64)}`;
      const { path: groupPath } = await workspaces.ensure(id2, 'Beta Team');
      expect(await workspaces.existingDirectory(id2)).toBe(groupPath);
      expect(await workspaces.ensure(id2, 'Renamed Later')).toEqual({ path: groupPath });

      // Replaced inode
      await rename(groupPath, `${groupPath}-backup`);
      await mkdir(groupPath);
      await expect(workspaces.ensure(id2, 'Beta Team')).rejects.toMatchObject({ code: 'bot/invalid' });
      await rm(groupPath, { recursive: true });
      await rename(`${groupPath}-backup`, groupPath);
      expect(await workspaces.ensure(id2, 'Beta Team')).toEqual({ path: groupPath });

      // Symlinked ownership marker
      const markerPath = join(root, 'dsh-bot', 'groups', '.owners', `${'b'.repeat(64)}.json`);
      await rename(markerPath, `${markerPath}.saved`);
      await symlink(`${markerPath}.saved`, markerPath);
      await expect(workspaces.ensure(id2, 'Beta Team')).rejects.toMatchObject({ code: 'bot/invalid' });
      await rm(markerPath);
      await rename(`${markerPath}.saved`, markerPath);

      // Forged marker targeting `.owners`
      const ownersDir = join(root, 'dsh-bot', 'groups', '.owners');
      const ownersStat = await lstat(ownersDir, { bigint: true });
      const forgedId = `group:${'c'.repeat(64)}`;
      await writeFile(
        join(ownersDir, `${'c'.repeat(64)}.json`),
        JSON.stringify({
          owner: 'dsh-bot-group',
          version: 1,
          groupId: forgedId,
          path: ownersDir,
          dev: String(ownersStat.dev),
          ino: String(ownersStat.ino),
        }),
        'utf8',
      );
      await expect(workspaces.ensure(forgedId, 'Forged')).rejects.toMatchObject({ code: 'bot/invalid' });
    } finally {
      if (previousHome === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = previousHome;
      await rm(rawBase, { recursive: true, force: true });
    }
  });
});
