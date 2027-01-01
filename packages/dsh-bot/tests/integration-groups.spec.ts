import { required } from './fixtures/required.js';
import { engines, GroupEngines } from '../src/host/groups/engines.js';
import { ForgetPreviews } from '../src/host/memory/forget-preview.js';
import { ForgetRunner } from '../src/host/memory/forget-runner.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { digest, need } from '../src/host/common/operations.js';
import { executeRootSetup } from '../src/host/groups/root-guard.js';
import { describe, expect, it, vi } from 'vitest';
import { Session, type SessionId } from '@deepseek-ai/dsh-session';
import { scopeTarget } from '@deepseek-ai/dsh-scope';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { createUserMessage, createAssistantMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import type { SubagentResult } from '@deepseek-ai/dsh-subagent';
import { withIntegrations, alpha, beta } from './integration-support.js';
import { Config } from '../lib/host/registry.js';
import { GroupsRemote } from '../lib/host/groups/remote.js';
import { Groups, groupsDomain } from '../src/host/groups/service.js';
import type { GroupState } from '../src/host/groups/state.js';
import { groupContext, routeMembers, selectOnDemand } from '../src/host/groups/routing.js';
import { groupDeliverySchema, groupKey, groupViewSchema, GROUP_ROOT_PRESET, type GroupMessage, type GroupRecord } from '../src/shared/groups.js';
import { groupExportReviewStatus } from '../src/shared/group-export-review.js';
import { groupsSpec } from '../src/shared/groups-contract.js';
import { beta as memoryBeta, flowFixture } from './deepening/managed-flow-fixture.js';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { getGroupWorkerBinding } from '../src/host/groups/worker-tool.js';
import { beginMemberStep, cleanMember } from '../src/host/groups/cleanup-admission.js';
import { MemoryLineage } from '../src/host/data-flow/lineage.js';
import { createMemoryTools } from '../src/host/memory/tools.js';
import { MemoryAdmission } from '../src/host/memory/admission.js';
import { independentMemoryOwner } from '../src/host/memory/cleanup-scope.js';
import { protectDataFlow } from '../src/host/data-flow/tool-guard.js';
import { assertWorkerExecution, registerWorkerCapability } from '../src/host/groups/worker-capabilities.js';
import { inspectSessionFile, moveSessionFile, wasSessionMoved } from '../src/host/registry/native-session-files.js';

vi.mock('../src/host/registry/native-session-files.js', () => ({
  inspectSessionFile: vi.fn(), moveSessionFile: vi.fn(), wasSessionMoved: vi.fn(),
}));

// Use real shipping budgets when testing successful dispatch. The short
// fixture deadlines are useful for expiry tests but include durable JSON I/O.
function shippingDeadlines(f: Parameters<Parameters<typeof withIntegrations>[0]>[0]) {
  const defaults = Config({ dataDir: f.root, seedExamples: false });
  f.registry.config.groupTaskTimeoutMs = defaults.groupTaskTimeoutMs;
  f.registry.config.groupRoundTimeoutMs = defaults.groupRoundTimeoutMs;
}

async function fixture(f: Parameters<Parameters<typeof withIntegrations>[0]>[0], verifyRoot = false) {
  const roots = new Map<string, AgentHandle>(); const persisted = new Map<string, AgentHandle>(); const sequence: string[] = [];
  const config = Config({ dataDir: f.root, seedExamples: false, groupRoundTimeoutMs: 1000, groupTaskTimeoutMs: 1000 });
  Object.assign(f.registry, { config, list: async () => [...f.bots.values()], status: async () => [...f.bots.keys()].map(id => ({ id, presetId: `bot-${id}`, preset: { state: 'ok' } })) });
  let workspaceNumber = 0;
  const workspaces = new Map<string, { id: string; path: string; title: string; createdAt: string; defaultEnvironmentId: string; sessionIds: SessionId[];
    attachSession(id: SessionId): Promise<void>; detachSession(id: SessionId): Promise<void> }>();
  const archivedSessionIds: SessionId[] = [];
  const pinnedSessionIds: SessionId[] = [];
  const archiveSession = vi.fn(async (id: SessionId) => {
    if (!archivedSessionIds.includes(id)) archivedSessionIds.push(id);
  });
  const removeId = (ids: SessionId[], id: SessionId) => {
    const i = ids.indexOf(id);
    if (i >= 0) ids.splice(i, 1);
  };
  const unarchiveSession = vi.fn(async (id: SessionId) => removeId(archivedSessionIds, id));
  const unpinSession = vi.fn(async (id: SessionId) => removeId(pinnedSessionIds, id));
  const workspaceRegistry = { archiveSession, archivedSessionIds, pinnedSessionIds, unarchiveSession, unpinSession,
    list: () => [...workspaces.values()], create: vi.fn(async (path: string, title = '') => {
    let workspace = workspaces.get(path);
    if (!workspace) {
      workspace = {
        id: `workspace-${workspaceNumber++}`, title, path, createdAt: new Date().toISOString(), defaultEnvironmentId: `env-${workspaceNumber}`, sessionIds: [],
        async attachSession(id: SessionId) { if (!this.sessionIds.includes(id)) this.sessionIds.unshift(id); },
        async detachSession(id: SessionId) { removeId(this.sessionIds, id); },
      };
      workspaces.set(path, workspace);
    }
    return workspace;
  }) };
  f.ctx.provide('workspaceRegistry', workspaceRegistry as never);
  Object.assign(f.registry, { ensureBotsWorkspace: async () => { const workspace = await workspaceRegistry.create(f.root); return { path: workspace.path, workspaceId: workspace.id }; } });
  f.ctx.provide('agentDefaultModel', { currentSelection: () => ({ provider: 'synthetic', model: 'loopback' }) } as typeof f.ctx.agentDefaultModel);
  f.ctx.provide('agentPresets', { defaultId: 'standard', register: vi.fn(() => async () => { sequence.push('preset-dispose'); }), mount: vi.fn(async () => {}) } as unknown as typeof f.ctx.agentPresets);
  const create = vi.fn(async ({ sessionId, meta }: { sessionId: SessionId; meta?: { cwd?: string; agentPreset?: string } }) => {
    const session = Session.create(sessionId, undefined, { version: 4, id: sessionId, createdAt: Date.now(), isSeeded: false, ...meta });
    let activity = Promise.resolve();
    let maintenance = false;
    const agent = { id: sessionId, session, ctx: f.ctx, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, whenIdle: vi.fn(() => activity),
      runMaintenance: vi.fn(async (work: (signal: AbortSignal) => Promise<unknown>) => {
        if (maintenance || agent.status !== 'idle') throw new Error('active work');
        maintenance = true;
        try { return await work(new AbortController().signal); } finally { maintenance = false; }
      }),
      followup: vi.fn((message: import('@deepseek-ai/dsh-llm').UserMessage) => {
        // Native lifecycle service double; real turn/blank/model behavior is verified by groups-workspace-profile.
        activity = (async () => {
          const turn = session.snapshotEvents().filter(event => event.type === 'turn/start').length + 1;
          if (verifyRoot && message.source.kind === 'dsh-bot-group-setup')
            session.append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [message] });
          session.append('turn/start', { turn });
          try {
            if (meta?.agentPreset !== GROUP_ROOT_PRESET) {
              session.append('user/message', message, { surfaceOp: 'append' });
              session.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({
                source: { provider: 'synthetic', model: 'loopback' }, content: [{ type: 'text', text: 'PROACTIVE_RESULT' }],
              }) }, { surfaceOp: 'append' });
            } else expect(await executeRootSetup(agent, [message], turn)).toBe(true);
            session.append('turn/end', { turn, reason: { kind: 'completed' } });
          } catch { session.append('turn/end', { turn, reason: { kind: 'blocked' } }); }
        })();
        void activity.catch(() => {});
      }),
    } as unknown as Agent;
    const h = { agent, dispose: vi.fn(async () => {
      if (maintenance) throw new Error('Disposing within maintenance would deadlock');
      sequence.push('root-dispose'); roots.delete(sessionId);
    }) };
    roots.set(sessionId, h); persisted.set(sessionId, h); return h;
  });
  const resume = vi.fn(async ({ resumeSessionId }: { resumeSessionId: string }) => { const h = persisted.get(resumeSessionId); if (!h || roots.has(resumeSessionId)) throw new Error('ownership'); roots.set(resumeSessionId, h); return h; });
  // Child agents are only Session holders here: the runner reads their native turn/end failure.
  const children = new Map<string, Agent>();
  f.ctx.provide('agents', { get: (id: string) => roots.get(id)?.agent ?? children.get(id), create, resume } as unknown as typeof f.ctx.agents);
  const flush = vi.fn(async () => true); f.ctx.provide('sessions', {
    flush, get: (id: string) => roots.get(id)?.agent.session, list: () => [...roots.values()].map(h => h.agent.session),
  } as unknown as typeof f.ctx.sessions);
  const rename = vi.fn(async ({ title }: { title: string }) => ({ title, renamed: true }));
  f.ctx.provide('sessionController', { rename, projections: async () => ({ kind: 'sequenced', values: { agentPreset: GROUP_ROOT_PRESET } }) } as unknown as typeof f.ctx.sessionController);
  // Keep live and stored sessions, write leases and moved logs distinct across
  // actual domain restarts. File identity and rename use a separate test double.
  const writers = new Set<string>(), moved = new Map<string, string>();
  const snapshot = (id: string) => {
    const session = persisted.get(id)?.agent.session;
    if (!session) return;
    const revision = createHash('sha256').update(JSON.stringify([session.header, session.snapshotEvents()])).digest('hex');
    return { header: session.header, revision, sizeBytes: 512, formatStatus: 'current',
      location: { kind: 'jsonl', path: join(f.root, 'sessions', '--synthetic--', id, 'session.v4.jsonl') } };
  };
  const stat = vi.fn(async (id: string) => snapshot(id));
  const open = vi.fn(async (id: string, mode: 'read' | 'write') => {
    const session = need(persisted.get(id)).agent.session;
    if (mode === 'write') {
      if (writers.has(id) || roots.has(id)) throw Object.assign(new Error('Owned'), { name: 'SessionAlreadyOwnedError' });
      writers.add(id); sequence.push('write-lock');
    }
    return {
      header: session.header,
      read: async (offset: number, count: number) => ({ events: session.snapshotEvents().slice(offset, offset + count) }),
      close: async () => { if (mode === 'write') { writers.delete(id); sequence.push('unlock'); } },
    };
  });
  const inspect = vi.mocked(inspectSessionFile).mockReset().mockImplementation(async (_home, id, observed) => {
    const actual = need(snapshot(id));
    if (observed.header.id !== id || observed.revision !== actual.revision) throw new Error('Stale snapshot');
    return actual.revision;
  });
  const move = vi.mocked(moveSessionFile).mockReset().mockImplementation(async (_home, id, observed, fingerprint) => {
    if (!writers.has(id) || roots.has(id) || moved.has(id) || observed.header.id !== id ||
        observed.revision !== fingerprint || snapshot(id)?.revision !== fingerprint) throw new Error('Unsafe move');
    sequence.push('move'); persisted.delete(id); moved.set(id, fingerprint);
  });
  const wasMoved = vi.mocked(wasSessionMoved).mockReset().mockImplementation(async (_home, id, fingerprint) =>
    !persisted.has(id) && moved.get(id) === fingerprint);
  if (verifyRoot) f.ctx.provide('sessionPersistence', {
    stat, open, list: async () => [...persisted.keys()].map(id => need(snapshot(id))),
  } as unknown as typeof f.ctx.sessionPersistence);
  let behavior: 'success' | 'hold' | 'partial' | 'throw' | 'quota' | 'quota-empty' = 'success';
  const calls: { preset: string; prompt: string; signal: AbortSignal }[] = [];
  const start = vi.fn(async (input: { childId?: SessionId; signal: AbortSignal; request: { parent: Agent; agentPreset: string; prompt: { text: string }[] } }) => {
    if (behavior === 'throw') throw new Error('sensitive-native-error');
    calls.push({ preset: input.request.agentPreset, prompt: input.request.prompt[0]?.text ?? '', signal: input.signal });
    let finish!: (r: SubagentResult) => void;
    const result = new Promise<SubagentResult>(r => { finish = r; });
    if (behavior === 'quota' || behavior === 'quota-empty') {
      // The runner reserves the native child id before startActivation.
      const childId = input.childId ?? `child-${calls.length}` as SessionId;
      const session = Session.create(childId, undefined, { version: 4, id: childId, createdAt: Date.now(), isSeeded: false });
      session.append('turn/start', { turn: 1 });
      session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'Insufficient Balance (request_id: r-1)', code: 'QUOTA', status: 402 } } });
      children.set(childId, { id: childId, session } as unknown as Agent);
      finish({ output: behavior === 'quota' ? [{ type: 'text', text: 'checked 4 files, continuing:' }] : [], stopReason: 'error' });
      return { childId, result, dispose: vi.fn(async () => { sequence.push('child-dispose'); }) };
    } else if (behavior !== 'hold') finish({ output: [{ type: 'reasoning', text: 'PRIVATE_MEMBER_REASONING' }, { type: 'text', text: `reply-${calls.length}` }], stopReason: behavior === 'partial' ? 'max-tokens' : 'completed' });
    return { childId: `child-${calls.length}`, result, dispose: vi.fn(async () => { sequence.push('child-dispose'); finish({ output: [], stopReason: 'aborted' }); }) };
  });
  f.ctx.provide('subagents', { drainDescendants: async () => {}, getProvider: () => ({ inheritsParentContext: false, capabilities: { agentPreset: true, agentOptions: true, depthLimit: true } }), startActivation: start } as unknown as typeof f.ctx.subagents);
  let domain = await f.ctx.storageDomain.open(groupsDomain); let groups = new Groups(f.ctx, f.registry, domain, () => {}); await groups.start();
  const createGroup = (op = 'create-1') => groups.create({ operationId: op, name: 'Same name', members: [alpha, beta], mode: 'mention', historyConfirmed: true });
  const settle = async (g: GroupRecord) => { await vi.waitFor(async () => expect((await groups.view(groupKey(g))).turns.every(t => !['running', 'accepted'].includes(t.state))).toBe(true)); return groups.view(groupKey(g)); };
  return { get groups() { return groups; }, get domain() { return domain; }, createGroup, settle, calls, create, resume, flush, rename, roots, workspaces, workspaceRegistry, archiveSession, archivedSessionIds, sequence, start, setBehavior(b: typeof behavior) { behavior = b; },
    persisted, writers, moved, open, stat, inspect, move, wasMoved, pinnedSessionIds, unpinSession, unarchiveSession,
    async seedUncertain(turnId: string) {
      const t = domain.table('turns').get(turnId); if (!t) throw new Error();
      await domain.table('turns').put(t.id,{...t,state:'running'});
      for (const [id,d] of domain.table('deliveries').entries()) if (d.turnId === turnId) await domain.table('deliveries').put(id,{...d,state:'running'});
    },
    async reopen(beforeStart?: () => Promise<unknown>) {
      await groups.close();
      await beforeStart?.();
      domain = await f.ctx.storageDomain.open(groupsDomain);
      groups = new Groups(f.ctx, f.registry, domain, () => {});
      await groups.start();
    }, close: () => groups.close() };
}
// Exercise the same Groups API as the old host fixture with the 0.4 distinction
// between session membership and its persisted, independently owned environment.
async function withSavedEnvironments(f: Parameters<typeof fixture>[0], s: Awaited<ReturnType<typeof fixture>>) {
  const shared = await s.workspaceRegistry.create(f.root, 'My team');
  const rows = () => [...s.workspaces.values()];
  const get = (id: string) => rows().find(row => row.id === id);
  const resolveBySession = (id: SessionId) => rows().find(row => row.sessionIds.includes(id));
  const directories = new Map(rows().map(row => [row.defaultEnvironmentId, row.path]));
  const mainDirectory = (id: string) => rows().find(row => row.defaultEnvironmentId === id)?.path;
  const unregister = vi.fn(async (id: string) => {
    const row = need(get(id));
    expect(row.sessionIds).toEqual([]);
    expect(row.id).not.toBe(shared.id);
    directories.set(row.defaultEnvironmentId, row.path);
    s.workspaces.delete(row.path);
  });
  Object.assign(s.workspaceRegistry, {
    get, resolveBySession, delete: unregister, resolveByPath: async (path: string) => s.workspaces.get(path),
    // 0.4 removes a workspace's environment on unregister. Keep the map
    // above only as test evidence of the directory selected before removal.
    environments: { mainDirectory, get: (id: string) => {
      const path = mainDirectory(id);
      return path && { resources: [{ kind: 'dir', path }] };
    } },
  });
  Object.assign(f.registry, {
    existingGroupDirectories: async (_id: string, home: string) => ({ home, root: f.root, managed: home !== join(f.root, 'project') }),
    isManagedGroupDirectory: async (path: string) => path !== f.root && path !== join(f.root, 'project'),
  });
  return { shared, directories, unregister };
}

it.each(['owner', 'borrowed', 'missing guard', 'wrong guard', 'inspection failed', 'automatic title', 'different title', 'unfinished', 'failed flush', 'new event'] as const)(
  'restores a configured group without changing sidebar activity only when it is safe (%s)', mode => withIntegrations(async f => {
    const s = await fixture(f, true);
    try {
      const { shared } = await withSavedEnvironments(f, s);
      await s.reopen();
      const g = await s.createGroup();
      const id = g.rootSessionId;
      const { agent } = need(s.roots.get(id));
      const session = agent.session;
      const preview = vi.fn(() => ({
        title: mode === 'different title' ? 'Another name' : g.name,
        source: { kind: mode === 'automatic title' ? 'fallback' : 'user' },
      }));
      f.ctx.provide('sessionTitle', { get: preview } as unknown as typeof f.ctx.sessionTitle);
      const inspect = vi.fn(() => [{
        id: GROUP_ROOT_PRESET, modules: mode === 'missing guard' ? [] :
          [{ moduleName: mode === 'wrong guard' ? 'another/plugin' : 'dsh-botgroup/group-root-guard' }],
      }]);
      if (mode === 'inspection failed') inspect.mockImplementation(() => { throw new Error('revision unavailable'); });
      Object.assign(f.ctx.agentPresets, { inspectCompositions: inspect });
      if (mode === 'unfinished') session.append('turn/start', { turn: 2 });
      const before = session.snapshotEvents();
      const follow = vi.mocked(agent.followup);
      follow.mockClear(); s.rename.mockClear(); s.flush.mockClear();
      await s.reopen(async () => {
        if (mode === 'borrowed') await s.resume({ resumeSessionId: id });
        if (mode === 'failed flush') s.flush.mockResolvedValueOnce(false);
        if (mode === 'new event') s.flush.mockImplementationOnce(async () => {
          session.append('turn/start', { turn: 2 }); return true;
        });
      });
      expect(shared.sessionIds).toEqual([id]);
      expect(s.calls).toHaveLength(0);
      if (mode === 'failed flush' || mode === 'new event') {
        expect(s.roots.has(id)).toBe(false);
        expect(follow).not.toHaveBeenCalled();
        return;
      }
      expect(await s.groups.open(groupKey(g))).toEqual({ sessionId: id, workspaceId: shared.id });
      if (mode === 'owner' || mode === 'borrowed') {
        await s.reopen();
        expect(inspect).toHaveBeenCalledWith(agent.ctx);
        expect(s.flush).toHaveBeenCalledWith(session);
        expect(session.snapshotEvents()).toEqual(before);
        expect(follow).not.toHaveBeenCalled();
        expect(s.rename).not.toHaveBeenCalled();
        expect(s.roots.get(id)?.agent.session).toBe(session);
      } else {
        expect(follow).toHaveBeenCalledTimes(1);
        expect(s.rename).toHaveBeenCalledWith({ sessionId: id, title: g.name });
      }
    } finally { await s.close(); }
  }),
);

it('places two new same-name group sessions under Bots once, including reopen and deletion', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const { shared, directories, unregister } = await withSavedEnvironments(f, s);
    await s.reopen();
    const first = await s.createGroup(), other = await s.createGroup('create-second');
    expect(first.cwd).not.toBe(other.cwd);
    expect(s.workspaces.size).toBe(1);
    expect(shared.sessionIds).toEqual([other.rootSessionId, first.rootSessionId]);
    const count = s.workspaceRegistry.create.mock.calls.length;
    for (const group of [first, other]) {
      const key = groupKey(group);
      const expected = { sessionId: group.rootSessionId, workspaceId: shared.id };
      expect(await s.groups.open(key)).toEqual(expected);
      await s.reopen();
      expect(await s.groups.open(key)).toEqual(expected);
      const session = need(s.roots.get(group.rootSessionId)).agent.session;
      expect(session.header.cwd).toBe(group.cwd);
      const choices = session.snapshotEvents().filter(e => e.type === 'environment/change');
      expect(choices).toHaveLength(1);
      expect(directories.get(need(choices[0]).data.id)).toBe(group.cwd);
    }
    expect(s.workspaceRegistry.create.mock.calls.length).toBe(count);
    expect(shared.title).toBe('My team');
    expect(unregister).toHaveBeenCalledTimes(2);
    expect(s.calls).toHaveLength(0);
    await s.groups.deleteGroup(groupKey(first), first.revision);
    expect(shared.sessionIds).toEqual([other.rootSessionId]);
    expect(s.workspaces.get(f.root)).toBe(shared);
    expect(unregister).toHaveBeenCalledTimes(2);
  } finally { await s.close(); }
}));

it.each(['blank', 'ordinary', 'pinned blank', 'archived', 'renamed', 'user moved', 'detached', 'foreign environment', 'no proof'] as const)(
  'handles existing group sidebar membership with %s', mode => withIntegrations(async f => {
    const s = await fixture(f, mode !== 'no proof');
    try {
      const g = await s.createGroup();
      const id = g.rootSessionId as SessionId;
      const own = need(s.workspaces.get(g.cwd)), env = own.defaultEnvironmentId;
      const { shared, unregister } = await withSavedEnvironments(f, s);
      const session = need(s.roots.get(id)).agent.session;
      session.append('environment/change', { id: mode === 'foreign environment' ? 'other' : env });
      const blank = 'blank-session' as SessionId;
      const sibling = Session.create(blank, undefined, { version: 4, id: blank, createdAt: Date.now(), isSeeded: false, cwd: g.cwd, agentPreset: 'standard' });
      if (mode === 'blank' || mode === 'ordinary' || mode === 'pinned blank') {
        await own.attachSession(blank);
        const readSession = f.ctx.sessions.get;
        vi.spyOn(f.ctx.sessions, 'get').mockImplementation(key => key === blank ? sibling : readSession(key));
        if (mode === 'ordinary') sibling.append('session/title', { title: 'My own conversation', messageSeqs: [], source: { kind: 'user' } });
        if (mode === 'pinned blank') s.pinnedSessionIds.push(blank);
      }
      if (mode === 'archived') s.archivedSessionIds.push(id);
      if (mode === 'renamed') own.title = 'My project';
      if (mode === 'detached' || mode === 'user moved') await own.detachSession(id);
      if (mode === 'user moved') await (await s.workspaceRegistry.create(join(f.root, 'other'), 'Other')).attachSession(id);
      await s.reopen();
      expect(session.snapshotEvents().filter(e => e.type === 'environment/change')).toHaveLength(1);
      if (mode === 'blank') {
        expect(shared.sessionIds).toEqual([blank, id]);
        expect(sibling.snapshotEvents().at(-1)).toMatchObject({ type: 'environment/change', data: { id: env } });
        expect(s.workspaces.has(g.cwd)).toBe(false);
      } else {
        expect(shared.sessionIds).toEqual([]);
        expect(unregister).not.toHaveBeenCalled();
        if (mode === 'user moved' || mode === 'detached') expect(own.sessionIds).toEqual([]);
        else expect(own.sessionIds).toContain(id);
        if (mode === 'renamed') expect(own.title).toBe('My project');
        expect(sibling.snapshotEvents().some(e => e.type === 'environment/change')).toBe(false);
      }
    } finally { await s.close(); }
  }),
);

it('recovers a missing Bots entry on explicit group creation without gathering unrelated sessions', () =>
  withIntegrations(async f => {
    const s = await fixture(f, true);
    try {
      const { shared, unregister } = await withSavedEnvironments(f, s);
      await s.reopen();
      const old = await s.createGroup();
      expect(shared.sessionIds).toContain(old.rootSessionId);
      s.workspaces.delete(f.root);
      const fresh = await s.createGroup('after-removal');
      const replacement = need(s.workspaces.get(f.root));
      expect(replacement.id).not.toEqual(shared.id);
      expect(replacement.sessionIds).toEqual([fresh.rootSessionId]);
      expect(unregister).toHaveBeenCalledTimes(2);
      expect(s.workspaces.has(fresh.cwd)).toBe(false);
      expect(s.calls).toHaveLength(0);
    } finally { await s.close(); }
  }),
);

it.each(['renamed', 'recreated'] as const)('leaves a %s native folder alone when deleting a group', mode =>
  withIntegrations(async f => {
    const s = await fixture(f, true);
    try {
      const g = await s.createGroup();
      const original = need(s.workspaces.get(g.cwd));
      const { shared, unregister } = await withSavedEnvironments(f, s);
      if (mode === 'renamed') original.title = 'Keep this project';
      await s.reopen();
      if (mode === 'recreated') {
        expect(shared.sessionIds).toEqual([g.rootSessionId]);
        expect(s.workspaces.has(g.cwd)).toBe(false);
        await s.workspaceRegistry.create(g.cwd, g.name);
      }
      const keep = need(s.workspaces.get(g.cwd));
      const title = keep.title;
      unregister.mockClear();
      await s.groups.deleteGroup(groupKey(g), g.revision);
      expect(s.workspaces.get(g.cwd)).toBe(keep);
      expect(keep.title).toBe(title);
      expect(unregister).not.toHaveBeenCalled();
      expect(shared.sessionIds).toEqual([]);
    } finally { await s.close(); }
  }),
);

it.each([true, false])('only retires an empty custom registration created by the group itself (existing: %s)', existing => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const { shared, unregister, directories } = await withSavedEnvironments(f, s);
    await s.reopen();
    const cwd = join(f.root, 'project');
    await mkdir(cwd);
    const title = 'Project group';
    if (existing) (await s.workspaceRegistry.create(cwd, title)).createdAt = new Date(1000).toISOString();
    const g = await s.groups.create({ operationId: 'project-group', name: title, cwd, members: [alpha, beta], mode: 'mention', historyConfirmed: true });
    expect(g.cwd).toBe(cwd);
    if (existing) {
      expect(need(s.workspaces.get(cwd)).sessionIds).toEqual([g.rootSessionId]);
      expect(unregister).not.toHaveBeenCalled();
    } else {
      expect(shared.sessionIds).toEqual([g.rootSessionId]);
      const event = need(s.roots.get(g.rootSessionId)).agent.session.snapshotEvents().find(e => e.type === 'environment/change');
      expect(directories.get(need(event).data.id)).toBe(cwd);
      expect(s.workspaces.has(cwd)).toBe(false);
    }
  } finally { await s.close(); }
}));

it('replays an interrupted group move only for the detached session in its durable receipt', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup(), source = need(s.workspaces.get(g.cwd));
    const { shared, unregister } = await withSavedEnvironments(f, s);
    vi.spyOn(shared, 'attachSession').mockRejectedValueOnce(new Error('cannot attach'));
    vi.spyOn(source, 'attachSession').mockRejectedValueOnce(new Error('cannot restore'));
    await s.reopen();
    expect(source.sessionIds).toEqual([]);
    expect(shared.sessionIds).toEqual([]);
    expect(unregister).not.toHaveBeenCalled();
    await s.reopen();
    expect(shared.sessionIds).toEqual([g.rootSessionId]);
    expect(unregister).toHaveBeenCalledOnce();
    expect(await s.groups.open(groupKey(g))).toEqual({ sessionId: g.rootSessionId, workspaceId: shared.id });
    expect(shared.attachSession).toHaveBeenCalledTimes(2);
  } finally { await s.close(); }
}));

it.each(['cancel', 'stopMember', 'deadline'] as const)('releases a queued member on %s without waiting for another turn', action => withIntegrations(async f => {
  const s = await fixture(f), state = (s.groups as unknown as { state: GroupState }).state;
  f.registry.config.groupConcurrentMembers = 1;
  f.registry.config.groupTaskTimeoutMs = action === 'deadline' ? 100 : 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    const g = await s.createGroup(), key = groupKey(g), memberId = need((await s.groups.view(key)).members[0]).id;
    const busy = state.schedule(`members:${g.id}`, 1, () => held);
    const turn = await s.groups.send(key, { operationId: 'wait-in-line', memberIds: [memberId], text: 'Queued', expectedMembershipRevision: 1 });
    if (action !== 'deadline') await vi.waitFor(() => expect(s.domain.table('turns').get(turn.id)?.state).toBe('running'));
    const current = need(s.domain.table('turns').get(turn.id));
    if (action === 'stopMember') await s.groups.stopMember(key, current.id, memberId, current.revision);
    if (action === 'cancel') await s.groups.cancel(key, current.id, current.revision);
    await vi.waitFor(() => expect(state.chains.has(turn.id)).toBe(false), { timeout: 2000 });
    expect(s.domain.table('turns').get(turn.id)?.state).toBe('cancelled');
    expect(state.deliveries(turn.id)[0]).toMatchObject({ state: 'cancelled', reasonCode: action === 'deadline'
      ? 'configured-timeout' : action === 'stopMember' ? 'user-member-stop' : 'user-task-stop' });
    release(); await busy;
    expect(s.start).not.toHaveBeenCalled();
  } finally { release(); await s.close(); }
}));

it.each(['stopMember', 'cancel'] as const)('settles a paused turn after %s removes its last pending request', action => withIntegrations(async f => {
  const s = await fixture(f), state = (s.groups as unknown as { state: GroupState }).state;
  try {
    const g = await s.createGroup(), key = groupKey(g), members = (await s.groups.view(key)).members;
    const turn = await s.groups.send(key, { operationId: 'initial', memberIds: [need(members[0]).id], text: 'Initial', expectedMembershipRevision: 1 });
    await s.groups.waitForTurn(turn.id);
    const paused = await state.putTurn({ ...need(s.domain.table('turns').get(turn.id)), state: 'paused',
      automaticExecutions: 1, continuationAllowance: 1 });
    const memberId = need(members[1]).id;
    await state.putDelivery({ id: `${turn.id}:queued`, turnId: turn.id, memberId, ordinal: 1, bot: beta,
      botRevision: 1, presetId: 'bot-beta', contextOutputMessageIds: [], contextTruncated: false, automatic: true, state: 'pending' });
    const stopped = action === 'cancel' ? await s.groups.cancel(key, paused.id, paused.revision)
      : await s.groups.stopMember(key, paused.id, memberId, paused.revision);
    expect(stopped.state).toBe(action === 'cancel' ? 'cancelled' : 'idle');
    expect(state.cancelledTurns.has(turn.id)).toBe(false);
    expect(state.deliveries(turn.id).map(row => row.state)).toEqual(['completed', 'cancelled']);
    expect(s.start).toHaveBeenCalledOnce();
  } finally { await s.close(); }
}));

it('reports a partial result if one member succeeds and a second times out', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const g = await s.createGroup(), key = groupKey(g), members = (await s.groups.view(key)).members;
    f.registry.config.groupTaskTimeoutMs = 0;
    f.registry.config.groupMemberTimeoutMs = 500;
    f.registry.config.groupConcurrentMembers = 1;
    const start = need(s.start.getMockImplementation());
    s.start.mockImplementationOnce(async input => {
      const successful = await start(input);
      s.setBehavior('hold');
      return successful;
    });
    const turn = await s.groups.send(key, { operationId: 'mixed', memberIds: members.map(m => m.id), text: 'Mixed', expectedMembershipRevision: 1 });
    await s.groups.waitForTurn(turn.id);
    const view = await s.groups.view(key);
    expect(view.deliveries).toMatchObject([{ state: 'completed' }, { state: 'cancelled', reasonCode: 'configured-timeout' }]);
    expect(view.turns[0]?.state).toBe('partial');
  } finally { await s.close(); }
}));

it.each(['mention', 'round-robin'] as const)('preserves a published %s answer when the next pointer write fails', mode => withIntegrations(async f => {
  const s = await fixture(f), state = (s.groups as unknown as { state: GroupState }).state;
  try {
    const g = await s.groups.create({ operationId: 'create', name: 'Group', members: [alpha, beta], mode, historyConfirmed: true });
    const key = groupKey(g), members = (await s.groups.view(key)).members;
    const put = state.putGroup.bind(state);
    vi.spyOn(state, 'putGroup').mockImplementation(async group => {
      if (group.nextMemberId !== g.nextMemberId) throw new Error('Group pointer unavailable');
      return put(group);
    });
    const memberIds = mode === 'round-robin' ? members.map(member => member.id) : [need(members[0]).id];
    const task = { operationId: 'once', memberIds, text: 'Answer once', expectedMembershipRevision: 1 };
    const turn = await s.groups.send(key, task);
    await s.groups.waitForTurn(turn.id);
    const view = await s.groups.view(key);
    expect(view.deliveries[0]).toMatchObject({ state: 'completed', outputMessageId: expect.any(String) });
    if (mode === 'round-robin') expect(view.deliveries[1]?.state).toBe('cancelled');
    expect(view.turns[0]?.state).toBe('recovery_needed');
    expect(view.messages.filter(m => m.authorKind === 'bot')).toHaveLength(1);
    await s.groups.send(key, task);
    expect(s.start).toHaveBeenCalledOnce();
  } finally { await s.close(); }
}));

it('does not start an expired round-robin request when a slot is released', () => withIntegrations(async f => {
  const s = await fixture(f), state = (s.groups as unknown as { state: GroupState }).state;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    const g = await s.groups.create({ operationId: 'round', name: 'Group', members: [alpha, beta], mode: 'round-robin', historyConfirmed: true });
    const busy = state.schedule(g.id, 1, () => held);
    const turn = await s.groups.send(groupKey(g), { operationId: 'queued', memberIds: [], text: 'Queued', expectedMembershipRevision: 1 });
    await state.putTurn({ ...turn, createdAt: Date.now() - f.registry.config.groupRoundTimeoutMs - 1 });
    release(); await busy; await s.groups.waitForTurn(turn.id);
    expect(s.start.mock.calls.length).toBe(0);
    expect(state.deliveries(turn.id)[0]).toMatchObject({ state: 'cancelled', reasonCode: 'configured-timeout' });
    expect(s.domain.table('turns').get(turn.id)?.state).toBe('cancelled');
  } finally { release(); await s.close(); }
}));

it.each(['mention', 'round-robin'] as const)('rejects missing Bot defaults before native %s dispatch and respects overrides', mode => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    shippingDeadlines(f);
    const available = { provider: 'synthetic', model: 'loopback' };
    const listModels = vi.fn(async () => [{ id: available.model }]);
    f.ctx.provide('llm', { listProviders: () => [{ id: available.provider }], listModels,
      resolveCallConfig: async () => available } as unknown as typeof f.ctx.llm);
    for (const [id, bot] of f.bots) f.bots.set(id, { ...bot, model: { ...available, model: 'not-listed' } });
    const g = await s.groups.create({ operationId: 'route', name: 'Group', members: [alpha, beta], mode, historyConfirmed: true });
    const key = groupKey(g), memberIds = (await s.groups.view(key)).members.map(m => m.id);
    const send = async (operationId: string) => {
      const turn = await s.groups.send(key, { operationId, text: 'Route', memberIds, expectedMembershipRevision: 1 });
      await s.groups.waitForTurn(turn.id);
      return (await s.groups.view(key)).deliveries.filter(d => d.turnId === turn.id);
    };
    const failed = await send('missing');
    expect(s.start.mock.calls.length).toBe(0);
    expect(failed).toHaveLength(2);
    for (const delivery of failed) expect(delivery).toMatchObject({ state: 'failed', reasonCode: 'bot-model-unavailable',
      failure: { code: 'DSH_BOT_MODEL_UNAVAILABLE' } });
    expect((await s.groups.view(key)).turns[0]?.state).toBe('partial');
    await s.groups.setModel(key, { expectedModelRevision: 0, memberId: need(memberIds[0]), modelSelection: available });
    expect(await send('one-override')).toMatchObject([
      { state: 'completed' },
      { state: 'failed', reasonCode: 'bot-model-unavailable', failure: { code: 'DSH_BOT_MODEL_UNAVAILABLE' } },
    ]);
    await s.groups.setModel(key, { expectedModelRevision: 1, modelSelection: available });
    listModels.mockClear();
    expect(await send('both-override')).toMatchObject([{ state: 'completed' }, { state: 'completed' }]);
    expect(listModels).not.toHaveBeenCalled();
    expect(s.start.mock.calls.length).toBe(3);
  } finally { await s.close(); }
}));

it.each(['stop', 'deadline'] as const)('allows %s during an unresolved member model lookup', action => withIntegrations(async f => {
  const s = await fixture(f);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  try {
    f.registry.config.groupTaskTimeoutMs = 0;
    f.registry.config.groupMemberTimeoutMs = action === 'deadline' ? 250 : 0;
    const listModels = vi.fn(async () => { await held; return [{ id: 'loopback' }]; });
    f.ctx.provide('llm', { listProviders: () => [{ id: 'synthetic' }], listModels } as unknown as typeof f.ctx.llm);
    f.bots.set('alpha', { ...need(f.bots.get('alpha')), model: { provider: 'synthetic', model: 'loopback' } });
    const g = await s.createGroup(), key = groupKey(g), memberId = need((await s.groups.view(key)).members[0]).id;
    const turn = await s.groups.send(key, { operationId: 'slow-catalog', text: 'Route', memberIds: [memberId], expectedMembershipRevision: 1 });
    await vi.waitFor(() => expect(listModels).toHaveBeenCalledOnce());
    if (action === 'stop') await s.groups.cancel(key, turn.id, need(s.domain.table('turns').get(turn.id)).revision);
    await s.groups.waitForTurn(turn.id);
    expect((await s.groups.view(key)).deliveries[0]).toMatchObject({ state: 'cancelled',
      reasonCode: action === 'stop' ? 'user-task-stop' : 'configured-timeout' });
    expect(s.start.mock.calls.length).toBe(0);
  } finally { release(); await s.close(); }
}));

it('sets the effective directory on the existing root and rejects stale or archived requests', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const g = await s.createGroup(), key = groupKey(g);
    const agent = s.roots.get(g.rootSessionId)?.agent;
    if (!agent) throw new Error('Expected the existing group root');
    let cwd = g.cwd;
    const set = vi.fn(async (_agent: Agent, selected: string) => { cwd = selected; return selected; });
    f.ctx.provide('workingDirectory', { get: () => cwd, set } as unknown as typeof f.ctx.workingDirectory);
    Object.assign(agent, { runMaintenance: (work: (signal: AbortSignal) => Promise<unknown>) => work(new AbortController().signal) });
    const created = s.create.mock.calls.length;
    expect(await s.groups.setWorkingDirectory(key, cwd, '/selected project ')).toEqual({ sessionId: g.rootSessionId, cwd: '/selected project ' });
    expect(agent.session.header.cwd).toBe(g.cwd);
    expect(s.create.mock.calls).toHaveLength(created);
    await expect(s.groups.setWorkingDirectory(key, g.cwd, '/another')).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await s.groups.archive(key, g.revision);
    await expect(s.groups.setWorkingDirectory(key, cwd, '/another')).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(set).toHaveBeenCalledTimes(1);
  } finally { await s.close(); }
}));
it('moves only the confirmed cold root, preserving independent Bots and sibling group history on replay', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  const removed = vi.fn();
  const off = f.ctx.on('api-session/removed', removed);
  try {
    const g = await s.createGroup();
    const other = await s.createGroup('other');
    const key = groupKey(g);
    const view = await s.groups.view(key);
    const turn = await s.groups.send(key, { operationId: 'reply', text: 'reply', expectedMembershipRevision: 1, memberIds: [required(view.members[0]).id] });
    await s.groups.waitForTurn(turn.id);
    const current = (await s.groups.view(key)).group;
    const originalBots = structuredClone([...f.bots.values()]);
    const deliveries = (await s.groups.view(key)).deliveries;
    expect(deliveries.length).toBeGreaterThan(0);
    const archived = await s.groups.archive(key, current.revision);
    expect(s.roots.has(g.rootSessionId)).toBe(false);
    const stored = need(await s.stat(g.rootSessionId));
    const sibling = need(await s.stat(other.rootSessionId));
    await expect(s.groups.deleteGroup(key, current.revision)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(s.groups.deleteGroup({ ...key, groupCreatedAt: 1 }, archived.revision)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(s.move).not.toHaveBeenCalled();
    expect(removed).not.toHaveBeenCalled();
    await expect(s.groups.deleteGroup(key, archived.revision)).resolves.toBe(true);
    expect(removed).toHaveBeenCalledExactlyOnceWith(g.rootSessionId);
    expect(s.archiveSession).not.toHaveBeenCalled();
    expect(s.archivedSessionIds).toEqual([]);
    expect(s.resume).not.toHaveBeenCalled();
    expect(s.move).toHaveBeenCalledExactlyOnceWith(expect.any(String), g.rootSessionId, stored, stored.revision);
    expect(s.moved.get(g.rootSessionId)).toBe(stored.revision);
    expect(await s.stat(g.rootSessionId)).toBeUndefined();
    expect(await s.stat(other.rootSessionId)).toEqual(sibling);
    expect(s.domain.table('deletions').get(g.id)).toMatchObject({
      complete: true, native: { state: 'removed', fingerprint: stored.revision, cwd: g.cwd, sessionCreatedAt: stored.header.createdAt },
    });
    expect([...f.bots.values()]).toEqual(originalBots);
    expect(s.domain.table('turns').get(turn.id)).toBeUndefined();
    for (const delivery of deliveries) expect(s.domain.table('deliveries').get(delivery.id)).toBeUndefined();
    expect([...s.domain.table('members').entries()].map(([, row]) => row.group)).toEqual([groupKey(other), groupKey(other)]);
    await s.reopen();
    expect((await s.groups.list()).map(row => row.group.id)).toEqual([other.id]);
    await expect(s.groups.deleteGroup(key, archived.revision)).resolves.toBe(true);
    expect(s.move).toHaveBeenCalledOnce();
    expect(s.archiveSession).not.toHaveBeenCalled();
    expect(s.resume.mock.calls.every(([input]) => input.resumeSessionId === other.rootSessionId)).toBe(true);
    await expect(s.createGroup()).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(s.groups.open(key)).rejects.toMatchObject({ code: 'dsh-bot/not-found' });
    await expect(s.groups.view(key)).rejects.toMatchObject({ code: 'dsh-bot/not-found' });
    expect((await s.groups.view(groupKey(other))).members).toHaveLength(2);
    expect(removed).toHaveBeenCalledOnce();
  } finally { off(); await s.close(); }
}));

it('releases an owned hot root before locking, moves it once and detaches only that session without archiving', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup();
    const id = g.rootSessionId as SessionId;
    const root = need(s.roots.get(id));
    const native = root.agent.session.snapshotEvents();
    const before = need(await s.stat(id));
    const workspace = need(s.workspaces.get(g.cwd));
    const sibling = 'unrelated-session' as SessionId;
    await workspace.attachSession(sibling);
    const detach = vi.spyOn(workspace, 'detachSession');
    s.pinnedSessionIds.push(sibling, id);
    await expect(s.groups.deleteGroup(groupKey(g), g.revision)).resolves.toBe(true);
    expect(root.dispose).toHaveBeenCalledOnce();
    expect(root.agent.runMaintenance).toHaveBeenCalledOnce();
    expect(root.agent.session.snapshotEvents()).toEqual(native);
    expect(s.sequence).toEqual(['root-dispose', 'write-lock', 'move', 'unlock']);
    expect(s.move).toHaveBeenCalledExactlyOnceWith(expect.any(String), id, before, before.revision);
    expect(s.writers.size).toBe(0);
    expect(s.roots.has(id)).toBe(false);
    expect(await s.stat(id)).toBeUndefined();
    expect(detach).toHaveBeenCalledExactlyOnceWith(id);
    expect(detach).toHaveBeenCalledAfter(s.move);
    expect(workspace.sessionIds).toEqual([sibling]);
    expect(s.unpinSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(s.pinnedSessionIds).toEqual([sibling]);
    expect(s.archiveSession).not.toHaveBeenCalled();
    expect(s.archivedSessionIds).toEqual([]);
  } finally { await s.close(); }
}));

it('waits for the native owner of a borrowed root and retries only on its actual disposal event', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup(), id = g.rootSessionId;
    await s.reopen(() => s.resume({ resumeSessionId: id }));
    const borrowed = need(s.roots.get(id));
    vi.mocked(borrowed.dispose).mockClear();
    const before = need(await s.stat(id));
    await s.groups.deleteGroup(groupKey(g), g.revision);
    expect(borrowed.dispose).not.toHaveBeenCalled();
    expect(s.move).not.toHaveBeenCalled();
    expect(s.domain.table('deletions').get(g.id)).toMatchObject({ complete: false, native: { state: 'pending' } });
    expect(s.domain.table('groups').get(g.id)).toBeUndefined();
    const { session } = borrowed.agent;
    await borrowed.dispose();
    f.ctx.emit(scopeTarget(session, borrowed.agent), 'session/disposed', session);
    await vi.waitFor(() => expect(s.domain.table('deletions').get(g.id)).toMatchObject({
      complete: true, native: { state: 'removed', fingerprint: before.revision },
    }));
    expect(s.move).toHaveBeenCalledExactlyOnceWith(expect.any(String), id, before, before.revision);
    expect(s.archiveSession).not.toHaveBeenCalled();
  } finally { await s.close(); }
}));

it.each(['running', 'nextStep', 'nextTurn'] as const)('refuses %s work before releasing a hot root', reason => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup();
    const root = need(s.roots.get(g.rootSessionId));
    if (reason === 'running') Object.assign(root.agent, { status: 'running' });
    else Object.assign(root.agent.inbox, { [reason]: [createUserMessage({ source: { kind: 'user' }, content: [] })] });
    await expect(s.groups.deleteGroup(groupKey(g), g.revision)).rejects.toMatchObject({ code: 'dsh-bot/busy' });
    expect(root.dispose).not.toHaveBeenCalled();
    expect(s.move).not.toHaveBeenCalled();
    expect(s.archiveSession).not.toHaveBeenCalled();
    expect(s.domain.table('deletions').size).toBe(0);
  } finally { await s.close(); }
}));

it('persists the reviewed root after write contention and retries without a setup turn on restart', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup();
    const id = g.rootSessionId as SessionId;
    const before = need(await s.stat(id));
    s.writers.add(id);
    await expect(s.groups.deleteGroup(groupKey(g), g.revision)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
    expect(s.open.mock.calls.some(([session, mode]) => session === id && mode === 'write')).toBe(true);
    expect(s.move).not.toHaveBeenCalled();
    expect(await s.stat(id)).toEqual(before);
    expect(s.domain.table('deletions').get(g.id)).toMatchObject({
      complete: false, native: { state: 'pending', fingerprint: before.revision, cwd: g.cwd, sessionCreatedAt: before.header.createdAt },
    });
    s.writers.delete(id);
    await s.reopen();
    expect(s.resume).not.toHaveBeenCalled();
    expect(s.domain.table('deletions').get(g.id)).toMatchObject({
      complete: true, native: { state: 'removed', fingerprint: before.revision },
    });
    expect(s.domain.table('groups').get(g.id)).toBeUndefined();
    expect(s.move).toHaveBeenCalledExactlyOnceWith(expect.any(String), id, before, before.revision);
    expect(s.writers.size).toBe(0);
    expect(await s.stat(id)).toBeUndefined();
    await expect(s.groups.deleteGroup(groupKey(g), g.revision)).resolves.toBe(true);
    expect(s.move).toHaveBeenCalledOnce();
    expect(s.archiveSession).not.toHaveBeenCalled();
  } finally { await s.close(); }
}));

it('rejects a changed log before reacquiring the writer for an interrupted removal', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup(), id = g.rootSessionId;
    const before = need(await s.stat(id));
    s.writers.add(id);
    await expect(s.groups.deleteGroup(groupKey(g), g.revision)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
    s.writers.delete(id);
    const session = need(s.persisted.get(id)).agent.session;
    session.append('turn/start', { turn: 2 });
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } });
    expect((await s.stat(id))?.revision).not.toBe(before.revision);
    s.open.mockClear();
    await s.reopen();
    expect(s.open.mock.calls.some(([, mode]) => mode === 'write')).toBe(false);
    expect(s.move).not.toHaveBeenCalled();
    expect(s.resume).not.toHaveBeenCalled();
    expect(s.archiveSession).not.toHaveBeenCalled();
    expect(s.domain.table('deletions').get(g.id)).toMatchObject({
      complete: false, native: { state: 'pending', fingerprint: before.revision },
    });
    expect(s.persisted.has(id)).toBe(true);
  } finally { await s.close(); }
}));

it('requires matching recovery evidence when the source vanished before the receipt was updated', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup(), key = groupKey(g);
    const archived = await s.groups.archive(key, g.revision);
    const id = g.rootSessionId;
    const before = need(await s.stat(id));
    await s.domain.table('deletions').put(g.id, {
      group: key, revision: archived.revision, rootSessionId: id, complete: false,
      native: { state: 'pending', fingerprint: before.revision, cwd: g.cwd, sessionCreatedAt: before.header.createdAt },
    });
    s.persisted.delete(id);
    await s.reopen();
    expect(s.wasMoved).toHaveBeenCalledWith(expect.any(String), id, before.revision);
    expect(s.domain.table('deletions').get(g.id)?.complete).toBe(false);
    expect(s.domain.table('groups').get(g.id)).toEqual(archived);
    s.moved.set(id, before.revision);
    await s.reopen();
    expect(s.domain.table('deletions').get(g.id)).toMatchObject({ complete: true, native: { state: 'removed' } });
    expect(s.domain.table('groups').get(g.id)).toBeUndefined();
    expect(s.move).not.toHaveBeenCalled();
    expect(s.archiveSession).not.toHaveBeenCalled();
  } finally { await s.close(); }
}));

it('refuses active work, protected work and a root belonging to another group before any removal', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup();
    const other = await s.createGroup('other');
    const key = groupKey(g);
    const table = s.domain.table('groups');
    await table.put(g.id, { ...g, supergroup: { workId: 'work', originSessionId: 'origin', originMessageId: 'original', owner: alpha, readers: [alpha], expiresAt: Date.now() + 60_000 } });
    await expect(s.groups.deleteGroup(key, g.revision)).rejects.toMatchObject({ code: 'dsh-bot/unsupported' });
    await table.put(g.id, { ...g, rootSessionId: other.rootSessionId });
    await expect(s.groups.deleteGroup(key, g.revision)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
    await table.put(g.id, g);
    s.setBehavior('hold');
    const member = required((await s.groups.view(key)).members[0]);
    await s.groups.send(key, { operationId: 'active', text: 'hello', expectedMembershipRevision: 1, memberIds: [member.id] });
    await vi.waitFor(() => expect(s.start).toHaveBeenCalled());
    const current = (await s.groups.view(key)).group;
    await expect(s.groups.deleteGroup(key, current.revision)).rejects.toMatchObject({ code: 'dsh-bot/busy' });
    expect(s.archiveSession).not.toHaveBeenCalled();
    expect(s.move).not.toHaveBeenCalled();
    expect(s.domain.table('deletions').size).toBe(0);
  } finally { await s.close(); }
}));

it('resumes legacy partial deletion without upgrading old archives to native removal authority', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup();
    const other = await s.createGroup('other');
    const receipt = (group: GroupRecord) => ({ group: groupKey(group), rootSessionId: group.rootSessionId, revision: group.revision, complete: false });
    await s.archiveSession(g.rootSessionId as SessionId);
    await s.domain.table('deletions').put(g.id, receipt(g));
    await s.domain.table('deletions').put(other.id, receipt(other));
    await s.reopen();
    expect(s.domain.table('deletions').get(g.id)?.complete).toBe(true);
    expect(s.domain.table('deletions').get(other.id)).toBeUndefined();
    expect(s.persisted.has(g.rootSessionId)).toBe(true);
    expect(s.archivedSessionIds).toEqual([g.rootSessionId]);
    expect(s.move).not.toHaveBeenCalled();
    expect((await s.groups.list()).map(row => row.group.id)).toEqual([other.id]);
    expect((await s.groups.view(groupKey(other))).members).toHaveLength(2);
  } finally { await s.close(); }
}));

it('honors native workspace activity and rejects an orphaned foreign root by its original native setup', () => withIntegrations(async f => {
  const s = await fixture(f, true);
  try {
    const g = await s.createGroup();
    const key = groupKey(g);
    const checked: string[] = [];
    const off = f.ctx.on('workspace/session-activity', async ({ sessionId }, next) => {
      checked.push(sessionId);
      return [...await next(), { kind: 'turn' as const }];
    });
    await expect(s.groups.deleteGroup(key, g.revision)).rejects.toMatchObject({ code: 'dsh-bot/busy' });
    await off();
    expect(checked).toContain(g.rootSessionId);
    expect(s.roots.has(g.rootSessionId)).toBe(true);
    expect(s.move).not.toHaveBeenCalled();
    expect(s.domain.table('deletions').get(g.id)).toBeUndefined();
    expect((await s.groups.view(key)).members).toHaveLength(2);
    const archived = await s.groups.archive(key, g.revision);
    const other = await s.createGroup('orphan');
    await s.groups.archive(groupKey(other), other.revision);
    const table = s.domain.table('groups');
    await table.delete(other.id);
    await table.put(g.id, { ...archived, rootSessionId: other.rootSessionId });
    await expect(s.groups.deleteGroup(key, archived.revision)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
    expect(s.archiveSession).not.toHaveBeenCalled();
    expect(s.move).not.toHaveBeenCalled();
    expect(s.archivedSessionIds).toEqual([]);
    expect(table.get(g.id)?.archived).toBe(true);
  } finally { await s.close(); }
}));

it('persists exact group export settings across restart and explicitly disables without changing membership or history', async () => {
  await withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      const before = await s.groups.view(key);
      const settings = await s.groups.exportSettings.get(key);
      expect(settings.readers.map(row => row.bot)).toEqual([alpha, beta]);
      expect(settings.canEnable).toBe(true);
      const enabled = await s.groups.exportSettings.set(key, alpha, true, settings.groupRevision, settings.membershipRevision);
      expect(enabled.membershipRevision).toBe(g.membershipRevision);
      await s.reopen();
      const restored = await s.groups.exportSettings.get(key);
      expect(restored.enabledBots).toEqual([alpha]);
      await s.groups.exportSettings.set(key, alpha, false, restored.groupRevision, restored.membershipRevision);
      await s.reopen();
      expect((await s.groups.exportSettings.get(key)).enabledBots).toEqual([]);
      const after = await s.groups.view(key);
      expect(after.members).toEqual(before.members);
      expect(after.turns).toEqual(before.turns);
      expect(after.messages).toEqual(before.messages);
      expect(s.calls).toHaveLength(0);
    } finally { await s.close(); }
  });
});
it('closes only same-group obsolete review work once and persists receipts outside group history', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const outsider = { ...need(f.bots.get('alpha')), id: 'outsider', name: 'outsider' };
    f.bots.set(outsider.id, outsider);
    const original = await s.createGroup();
    const other = await s.createGroup('other');
    const key = groupKey(original);
    const groupView = (group: GroupRecord) => s.groups.view(groupKey(group));
    const send = async (group: GroupRecord, operationId: string) => {
      const view = await groupView(group);
      const turn = await s.groups.send(groupKey(group), { operationId, text: operationId,
        expectedMembershipRevision: group.membershipRevision, memberIds: view.members.filter(member => member.enabled).map(member => member.id) });
      return (await s.settle(group)).deliveries.filter(delivery => delivery.turnId === turn.id);
    };
    const edit = async (group: GroupRecord) => {
      const { group: live } = await groupView(group);
      return s.groups.edit(groupKey(live), { expectedRevision: live.revision,
        expectedMembershipRevision: live.membershipRevision, name: live.name, mode: live.mode, historyConfirmed: true,
        members: [alpha, { botId: outsider.id, botCreatedAt: outsider.createdAt }] });
    };
    const sent = need((await send(original, 'already-sent'))[0]);
    s.setBehavior('throw');
    const stale = await send(original, 'old-review');
    const held = need(stale[0]), legacy = need(stale[1]);
    const otherHeld = need((await send(other, 'other-review'))[0]);
    const table = s.domain.table('deliveries');
    const hold = (delivery: typeof sent) => table.put(delivery.id, { ...delivery, state: 'failed',
      reasonCode: 'export-approval-required', exportFlowId: crypto.randomUUID() });
    await hold(held);
    await table.put(legacy.id, { ...legacy, state: 'unknown', reasonCode: 'native-failure', exportFlowId: undefined });
    await hold(otherHeld);
    await hold(sent); // A persisted output receipt still excludes it from review work.
    const group = await edit(original);
    const changedOther = await edit(other);
    const current = need((await send(group, 'current-review'))[0]);
    await hold(current);
    const before = await groupView(group);
    const originalRows = [...table.entries()];
    const oldTurn = (delivery: typeof sent) => before.turns.find(turn => turn.id === delivery.turnId);
    expect(groupExportReviewStatus(group, oldTurn(held), need(table.get(held.id)))).toBe('stale');
    expect(groupExportReviewStatus(group, oldTurn(current), need(table.get(current.id)))).toBe('pending');
    expect(groupExportReviewStatus(group, oldTurn(sent), need(table.get(sent.id)))).toBeUndefined();

    const review = s.groups.exportReview;
    await expect(review.closeStale(key, original.membershipRevision)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(review.closeStale({ ...key, groupCreatedAt: key.groupCreatedAt + 1 }, group.membershipRevision))
      .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    const cancelled = new AbortController(); cancelled.abort();
    await expect(review.closeStale(key, group.membershipRevision, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
    const rev = group.membershipRevision;
    await expect(Promise.all([review.closeStale(key, rev), review.closeStale(key, rev)])).resolves.toEqual([{ closed: 2 }, { closed: 0 }]);
    await expect(review.review(key, legacy.id)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(review.decide(key, held.id, '0'.repeat(64), true)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    await expect(review.discard(key, held.id, need(held.revision))).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect([...table.entries()]).toEqual(originalRows);

    const assertView = async () => {
      const view = groupViewSchema.parse(await groupView(group));
      expect(view.group).toEqual(before.group);
      expect(view.turns).toEqual(before.turns);
      expect(view.messages).toEqual(before.messages);
      expect(view.deliveries.filter(delivery => delivery.staleExportClosedAt !== undefined).map(delivery => delivery.id))
        .toEqual([held.id, legacy.id]);
      expect((await groupView(changedOther)).deliveries.every(delivery => delivery.staleExportClosedAt === undefined)).toBe(true);
    };
    await assertView();
    await s.reopen();
    await assertView();
    expect([...s.domain.table('deliveries').entries()]).toEqual(originalRows);
    expect(originalRows.every(([, row]) => groupDeliverySchema.safeParse(row).success)).toBe(true);
    await expect(s.groups.exportReview.closeStale(key, rev)).resolves.toEqual({ closed: 0 });
  } finally { await s.close(); }
}));
it('clears exact proactive group input and result copies while preserving the native root and ordinary flows', async () => {
  const x = await flowFixture();
  try {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        Object.assign(f.registry, x.registry());
        const group = await s.createGroup();
        const key = groupKey(group);
        const root = s.roots.get(group.rootSessionId)?.agent.session;
        const member = (await s.groups.view(key)).members[0];
        if (!root || !member) throw new Error('Missing group fixture');
        const assignmentId = 'proactive-assignment', ticketId = 'proactive-ticket';
        const turnId = 'turn:proactive', deliveryId = `${turnId}:0`, childId = 'native-child';
        const text = 'SCOPED_PROACTIVE_GROUP_BODY';
        const message = createUserMessage({
          source: { kind: 'dsh-bot-group-proactive', group: key, turnId, ticketId, assignmentId },
          content: [{ type: 'text', text }],
        });
        const at = Date.now();
        await s.domain.table('turns').put(turnId, {
          id: turnId, group: key, operationId: 'scope-operation', requestDigest: 'fixture',
          inputMessageId: message.id, createdAt: at, updatedAt: at, revision: 1, schemaVersion: 1,
          membershipRevision: group.membershipRevision, orderedMemberIds: [member.id],
          mode: 'round-robin', contextThroughSeq: -1, state: 'completed',
          proactive: { ticketId, assignmentId, provider: 'fixture', model: 'fixture', botRevisions: [1] },
        });
        await s.domain.table('deliveries').put(deliveryId, {
          id: deliveryId, turnId, memberId: member.id, ordinal: 0, bot: alpha, botRevision: 1, presetId: 'bot-alpha',
          contextOutputMessageIds: [], contextTruncated: false, state: 'completed', childSessionId: childId,
        });
        const label = { readers: [alpha], originTrust: 'candidate' as const, sourceVersions: [], restrictions: [], grants: [] };
        await x.flow.inherit(group.rootSessionId, label);
        await x.flow.inherit(childId, label);
        const target = { kind: 'bot' as const, bot: alpha };
        const input = await x.flow.admit(x.flow.draft('group-input', alpha, group.rootSessionId, turnId, target, JSON.stringify(message)));
        await x.flow.dispatch(input, () => root.append('user/message', message, { surfaceOp: 'append' }));
        const child = await x.flow.admit(x.flow.draft('group-input', alpha, group.rootSessionId, deliveryId, target, text));
        const result = await x.flow.admit(x.flow.draft('group-result', alpha, childId, `${deliveryId}:result`, target, text));
        const ordinary = await x.flow.admit(x.flow.draft('group-input', alpha, group.rootSessionId, 'turn:ordinary', target, 'ordinary group body'));

        const delivery = s.domain.table('deliveries').get(deliveryId);
        if (!delivery) throw new Error('Missing delivery fixture');
        await s.domain.table('deliveries').put(deliveryId, { ...delivery, state: 'unknown' });
        expect(await s.groups.purgeProactiveCopies([assignmentId])).toBe(false);
        expect(x.flow.get(input).envelope?.content).toContain(text);
        await s.domain.table('deliveries').put(deliveryId, delivery);

        const native = root.snapshotEvents();
        expect(await s.groups.purgeProactiveCopies([assignmentId])).toBe(true);
        for (const id of [input, child, result]) {
          const row = x.flow.get(id);
          expect(row.envelope).toBeUndefined();
          expect(row.envelopeDigest).toMatch(/^[a-f0-9]{64}$/);
        }
        expect(await s.groups.purgeProactiveCopies([assignmentId])).toBe(true);
        expect(x.flow.get(ordinary).envelope?.content).toBe('ordinary group body');
        expect(root.snapshotEvents()).toEqual(native);
        expect(JSON.stringify(native)).toContain(text);

        const orphanTurn = 'turn:orphan', orphanAssignment = 'orphan-assignment';
        const orphan = await x.flow.admit(x.flow.draft('group-input', alpha, group.rootSessionId, orphanTurn, target, JSON.stringify(createUserMessage({
          source: { kind: 'dsh-bot-group-proactive', group: key, turnId: orphanTurn, ticketId, assignmentId: orphanAssignment },
          content: [{ type: 'text', text }],
        }))));
        expect(await s.groups.purgeProactiveCopies([orphanAssignment])).toBe(false);
        expect(x.flow.get(orphan).envelope?.content).toContain(text);
      } finally { await s.close(); }
    });
  } finally { await x.close(); }
});
describe('U06/U07 native-boundary fixtures with real JSON sidecars', () => {
  it('creates a full 16-Bot group, applies its recipe and delivers to everyone while honoring lower limits', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      for (let i = 3; i <= 16; i++) {
        const id = `bot-${i}`;
        f.bots.set(id, { ...need(f.bots.get('alpha')), id, name: id });
      }
      const members = [...f.bots.values()].map(bot => ({ botId: bot.id, botCreatedAt: bot.createdAt }));
      const full = await s.groups.create({ operationId: 'full', name: 'Full team', members, mode: 'natural', historyConfirmed: true });
      const key = groupKey(full), fullView = await s.groups.view(key);
      expect(fullView.members).toHaveLength(16);
      expect(fullView.memberLimit).toBe(16);
      const before = s.create.mock.calls.length;
      const over = [...members, { botId: 'bot-17', botCreatedAt: 1 }];
      await expect(s.groups.create({ operationId: 'over', name: 'Too many', members: over, mode: 'mention', historyConfirmed: true }))
        .rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      expect(s.create).toHaveBeenCalledTimes(before);
      const recipe = await s.groups.teamRecipes.capture(key, 'Full roster');
      const preview = await s.groups.teamRecipes.preview(recipe);
      expect(preview.roles).toHaveLength(16);
      const target = await s.createGroup('target');
      const applied = await s.groups.teamRecipes.apply(groupKey(target), recipe,
        preview.roles.map(row => ({ roleId: row.roleId, bot: need(row.bot) })), target.revision, target.membershipRevision, true);
      expect((await s.groups.view(groupKey(applied))).members).toHaveLength(16);
      const mode = { kind: 'all' } as const;
      await s.groups.setReplyMode(key, { expectedRevision: fullView.group.revision, replyMode: mode });
      const send = (operationId: string) => s.groups.sendOwner(key, { operationId, text: 'Everyone reply',
        expectedMembershipRevision: full.membershipRevision, expectedReplyMode: mode });
      f.registry.config.groupTaskTimeoutMs = 0;
      const turn = await send('all-sixteen');
      expect(turn.orderedMemberIds).toEqual(fullView.members.map(row => row.id));
      await s.groups.waitForTurn(turn.id);
      expect(new Set(s.calls.map(row => row.preset)).size).toBe(16);
      const result = await s.groups.view(key);
      expect(result.deliveries.filter(row => row.state === 'completed')).toHaveLength(16);
      expect(result.messages.filter(row => row.speaker)).toHaveLength(16);
      f.registry.config.groupMaxTurns = 8;
      await expect(send('over-turn-limit')).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      expect(s.calls).toHaveLength(16);
      f.registry.config.groupMaxMembers = 3;
      expect((await s.groups.view(key)).memberLimit).toBe(3);
      await expect(s.groups.create({ operationId: 'four', name: 'Four Bots', members: members.slice(0, 4), mode: 'mention', historyConfirmed: true }))
        .rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
    } finally { await s.close(); }
  }), 15_000);
  it('reopens all legacy members intact, blocks new work even for one selected Bot, and permits only staged subset reductions', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      f.registry.config.groupMaxMembers = 6;
      for (const id of ['gamma', 'delta', 'epsilon', 'zeta', 'eta', 'theta', 'outsider']) f.bots.set(id, { ...need(f.bots.get('alpha')), id, name: id });
      const original = await s.createGroup('legacy-eight'), key = groupKey(original);
      const initialTurn = await s.groups.send(key, { operationId: 'before-upgrade', expectedMembershipRevision: 1, text: 'Existing work', memberIds: [], round: true });
      await s.settle(original);
      const botKeys = [...f.bots.values()].filter(bot => bot.id !== 'outsider').map(bot => ({ botId: bot.id, botCreatedAt: bot.createdAt }));
      for (const [index, bot] of botKeys.slice(2).entries()) await s.domain.table('members').put(`legacy-${index}`, {
        id: `legacy-${index}`, group: key, bot, order: index + 2, joinedAt: 1, enabled: index !== 0,
      });
      await s.reopen();
      let view = await s.groups.view(key);
      expect(view.members.filter(member => member.removedAt === undefined)).toHaveLength(8);
      expect(view.members.filter(member => member.removedAt === undefined && !member.enabled)).toHaveLength(1);
      const snapshot = [...s.domain.table('members').entries()];
      await expect(s.groups.send(key, { operationId: 'over-roster', expectedMembershipRevision: 1, text: '@alpha one Bot only', memberIds: [need(view.members[0]).id] }))
        .rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      expect([...s.domain.table('members').entries()]).toEqual(snapshot);
      const paused = need(s.domain.table('turns').get(initialTurn.id));
      await s.domain.table('turns').put(paused.id, { ...paused, protocol: 2, state: 'paused' });
      await expect(s.groups.continueTurn(key, paused.id, paused.revision)).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      const edit = (members: typeof botKeys) => s.groups.edit(key, { expectedRevision: view.group.revision,
        expectedMembershipRevision: view.group.membershipRevision, name: view.group.name, mode: view.group.mode, historyConfirmed: true, members });
      await expect(edit(botKeys)).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      await expect(edit([...botKeys.slice(0, 5), { botId: 'outsider', botCreatedAt: 1 }])).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      await edit(botKeys.slice(0, 7));
      view = await s.groups.view(key);
      expect(view.members.filter(member => member.removedAt === undefined)).toHaveLength(7);
      await expect(edit([...botKeys.slice(0, 6), { botId: 'outsider', botCreatedAt: 1 }])).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      await edit(botKeys.slice(0, 6));
      view = await s.groups.view(key);
      expect(view.members.filter(member => member.removedAt === undefined)).toHaveLength(6);
      expect(view.members).toHaveLength(8);
      await expect(edit(botKeys.slice(0, 7))).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      const turn = await s.groups.send(key, { operationId: 'after-reduction', expectedMembershipRevision: view.group.membershipRevision, text: 'One Bot after reduction', memberIds: [need(view.members[0]).id] });
      expect(turn.orderedMemberIds).toHaveLength(1);
      await s.settle(view.group);
    } finally { await s.close(); }
  }));
  it('retains legacy oversized recipes for reading and respects an explicit six-member limit', () => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      f.registry.config.groupMaxMembers = 6;
      const group = await s.createGroup('recipe-ceiling'), key = groupKey(group);
      const recipe = await s.groups.teamRecipes.capture(key, 'Recipe');
      const base = need(recipe.roles[0]);
      const legacy = { ...recipe, roles: Array.from({ length: 7 }, (_, index) => ({ ...base, id: `role-${index}` })) };
      await s.domain.table('team_recipes').put('legacy-recipe', { id: 'legacy-recipe', savedAt: 1, recipe: legacy });
      await s.reopen();
      expect(need((await s.groups.teamRecipes.list())[0]).recipe.roles).toHaveLength(7);
      await expect(s.groups.teamRecipes.save(legacy)).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      await expect(s.groups.teamRecipes.preview(legacy)).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      await expect(s.groups.teamRecipes.apply(key, legacy, [], group.revision, group.membershipRevision)).rejects.toMatchObject({ code: 'dsh-bot/member-limit' });
      expect((await s.groups.view(key)).members).toHaveLength(2);
      expect(need((await s.groups.teamRecipes.list())[0]).recipe.roles).toHaveLength(7);
    } finally { await s.close(); }
  }));
  it('binds follow-up only to the exact human group input of a live owned worker', () => withIntegrations(async f => {
    const s = await fixture(f);
    let worker: Agent | undefined;
    let startupFailure: unknown;
    try {
      const group = await s.createGroup();
      const key = groupKey(group);
      const member = (await s.groups.view(key)).members[0];
      const root = s.roots.get(group.rootSessionId)?.agent.session;
      if (!member || !root) throw new Error('Missing group fixture');
      s.start.mockImplementationOnce(async input => {
        const childId = input.childId;
        if (!childId) throw new Error('Missing reserved child');
        const session = Session.create(childId, undefined, { version: 4, id: childId, createdAt: Date.now(),
          isSeeded: false, origin: 'subagent', parentSession: input.request.parent.session.id, agentPreset: input.request.agentPreset });
        const { agent, scope, value } = f.createAgent(childId);
        value.session = session;
        // Match the native worker's injected services and policy-notice surface.
        Object.assign(value, { inject: vi.fn() });
        await scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { value.ctx = ctx; } }).await();
        try { await f.ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' }); }
        catch (error) { startupFailure = error; await scope.dispose(); throw error; }
        worker = agent;
        let finish!: (value: SubagentResult) => void;
        const result = new Promise<SubagentResult>(resolve => { finish = resolve; });
        return { childId, result, dispose: vi.fn(async () => {
          finish({ output: [], stopReason: 'aborted' });
          await scope.dispose();
        }) };
      });
      const accepted = await s.groups.send(key, { operationId: 'follow-up-source', text: 'User-authorized question',
        memberIds: [member.id], expectedMembershipRevision: group.membershipRevision });
      await vi.waitFor(async () => {
        if (startupFailure) throw startupFailure;
        expect(worker).toBeDefined();
        if (worker) expect(await s.groups.followUpWorker(worker)).toMatchObject({ subject: { kind: 'group', group: key },
          sessionId: root.id, messageId: accepted.inputMessageId });
      });
      if (!worker) throw new Error('Missing worker');
      const turn = s.domain.table('turns').get(accepted.id);
      if (!turn) throw new Error('Missing durable turn');
      await s.domain.table('turns').put(turn.id, { ...turn, inputSeq: Number(turn.inputSeq) + 1 });
      expect(await s.groups.followUpWorker(worker)).toBeUndefined();
      const forwarded = root.append('user/message', createUserMessage({
        source: { kind: 'dsh-bot-group-followup', group: key, turnId: turn.id, deliveryId: 'relay', replyTo: turn.inputMessageId },
        content: [{ type: 'text', text: 'Group relay' }],
      }), { surfaceOp: 'append' });
      await s.domain.table('turns').put(turn.id, { ...turn, inputSeq: Number(forwarded.seq), inputMessageId: forwarded.data.id });
      expect(await s.groups.followUpWorker(worker)).toBeUndefined();
      await s.domain.table('turns').put(turn.id, turn);
      await s.domain.table('members').put(member.id, { ...member, enabled: false });
      expect(await s.groups.followUpWorker(worker)).toBeUndefined();
      await s.domain.table('members').put(member.id, member);
      const bot = f.bots.get(member.bot.botId);
      if (!bot) throw new Error('Missing current Bot');
      f.bots.set(bot.id, { ...bot, updatedAt: bot.updatedAt + 1 });
      expect(await s.groups.followUpWorker(worker)).toBeUndefined();
      f.bots.set(bot.id, bot);
      await s.groups.archive(key, group.revision);
      expect(await s.groups.followUpWorker(worker)).toBeUndefined();
    } finally { await s.close(); }
  }));
  it('deduplicates create before native side effects and enforces birthday/CAS/member identity', () => withIntegrations(async f => {
    const s = await fixture(f); try {
      const [g, again] = await Promise.all([s.createGroup(), s.createGroup()]); expect(g.id).toBe(again.id); expect(s.create).toHaveBeenCalledTimes(1);
      await expect(s.groups.create({ operationId: 'create-1', name: 'changed', mode: 'mention', members: [alpha,beta], historyConfirmed: true })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      await expect(s.groups.create({ operationId: 'bad', name: 'bad', mode: 'mention', members: [alpha,{ ...beta, botCreatedAt: 2 }], historyConfirmed: true })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      const edit = { name: 'Renamed', members: [beta,alpha], mode: 'round-robin', expectedRevision: 1, expectedMembershipRevision: 1, historyConfirmed: true };
      const changed = await s.groups.edit(groupKey(g), edit); expect(changed.membershipRevision).toBe(1); await expect(s.groups.edit(groupKey(g), edit)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      expect(s.rename).toHaveBeenCalledWith({ sessionId: g.rootSessionId, title: 'Renamed' });
      expect((await s.groups.view(groupKey(g))).members.filter(m => m.enabled).map(m => m.bot.botId)).toEqual(['beta','alpha']);
    } finally { await s.close(); }
  }));
  it('uses each preset in deterministic order, forwards actual output, persists context IDs and deduplicates sends', () => withIntegrations(async f => {
    const s = await fixture(f); try {
      shippingDeadlines(f);
      const g = await s.createGroup(); const members = (await s.groups.view(groupKey(g))).members;
      const input = { operationId: 'send-1', text: 'question', memberIds: members.map(m => m.id).reverse(), expectedMembershipRevision: 1 };
      const t = await s.groups.send(groupKey(g), input); const repeated = await s.groups.send(groupKey(g), input); expect(repeated.id).toBe(t.id);
      await s.groups.waitForTurn(t.id);
      const v = await s.groups.view(groupKey(g));
      expect(v.turns[0]?.state).toBe('idle');
      expect(s.calls.map(c => c.preset)).toEqual(['bot-alpha','bot-beta']);
      expect(v.messages.map(m => m.text)).toEqual(['question','reply-1','reply-2']); expect(v.deliveries.map(d => d.state)).toEqual(['completed','completed']);
      expect(v.deliveries[1]?.contextOutputMessageIds).toEqual([]); expect(s.calls[1]?.prompt).not.toContain('reply-1');
      expect(s.roots.get(g.rootSessionId)?.agent.session.snapshotEvents().filter(e => e.type === 'assistant/message')).toEqual([]);
      // A member's reasoning stays private; only visible text is posted to the group.
      expect(JSON.stringify(s.roots.get(g.rootSessionId)?.agent.session.snapshotEvents())).not.toContain('PRIVATE_MEMBER_REASONING');
      await expect(s.groups.send(groupKey(g), { ...input, text: 'changed' })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      const seq = v.messages.at(-1)?.seq; if (seq === undefined) throw new Error();
      expect(v.unread).toBe(true); await s.groups.markRead(groupKey(g),seq,0);
      await expect(s.groups.markRead(groupKey(g),seq,0)).rejects.toMatchObject({code:'dsh-bot/conflict'});
      await s.reopen(); const cold = await s.groups.view(groupKey(g)); expect(cold.unread).toBe(false); expect(cold.messages).toEqual(v.messages); expect(s.create).toHaveBeenCalledTimes(1);
    } finally { await s.close(); }
  }));
  it('rejects unknown and text-only mentions; duplicate names and a new birthday do not route by display name', () => withIntegrations(async f => {
    const s = await fixture(f); try {
      const g = await s.createGroup(); const members = (await s.groups.view(groupKey(g))).members;
      for (const memberIds of [[], ['unknown'], [members[0]?.id, members[0]?.id]]) await expect(s.groups.send(groupKey(g), { operationId: `bad-${JSON.stringify(memberIds)}`, text: '@Same name', memberIds, expectedMembershipRevision: 1 })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      const b = f.bots.get('beta'); if (!b) throw new Error(); f.bots.set('beta', { ...b, createdAt: 2 });
      await expect(s.groups.send(groupKey(g), { operationId: 'bad-birthday', text: 'q', memberIds: [members[1]?.id], expectedMembershipRevision: 1 })).rejects.toMatchObject({ code: 'dsh-bot/conflict' }); expect(s.start).not.toHaveBeenCalled();
    } finally { await s.close(); }
  }));
  it('cancels an active member and pending targets, preserves queued input cutoff and drains child before root/preset', () => withIntegrations(async f => {
    const s = await fixture(f); f.registry.config.groupConcurrentMembers = 1; try {
      // Keep the held child alive until the explicit stop, even when writing
      // the queued turn takes longer than the expiry fixture's one second.
      shippingDeadlines(f);
      const g = await s.createGroup(); s.setBehavior('hold'); const members = (await s.groups.view(groupKey(g))).members;
      await s.groups.send(groupKey(g), { operationId: 'one', text: 'first', memberIds: members.map(m => m.id), expectedMembershipRevision: 1 });
      await vi.waitFor(() => expect(s.calls).toHaveLength(1));
      const queued = await s.groups.send(groupKey(g), { operationId: 'two', text: 'future-secret-question', memberIds: [members[1]?.id], expectedMembershipRevision: 1 });
      expect(s.calls[0]?.prompt).not.toContain('future-secret-question');
      const v = await s.groups.view(groupKey(g)), active = v.turns.find(t => t.operationId === 'one'); if (!active) throw new Error();
      await s.groups.cancel(groupKey(g), active.id, active.revision); await s.groups.cancel(groupKey(g), queued.id, (await s.groups.view(groupKey(g))).turns.find(t => t.id === queued.id)?.revision ?? 0);
      await Promise.all([s.groups.waitForTurn(active.id), s.groups.waitForTurn(queued.id)]);
      const final = await s.groups.view(groupKey(g));
      expect(final.turns.map(t => t.state)).toEqual(['cancelled', 'cancelled']);
      expect(s.calls).toHaveLength(1);
      expect(s.calls[0]?.signal.aborted).toBe(true);
      await s.close();
      expect(s.sequence).toContain('child-dispose');
      expect(s.sequence.indexOf('child-dispose')).toBeLessThan(s.sequence.indexOf('root-dispose'));
      expect(s.sequence.indexOf('root-dispose')).toBeLessThan(s.sequence.indexOf('preset-dispose'));
    } finally { await s.close(); }
  }));
  it('removing a member aborts its running delivery and never expands the admitted snapshot', () => withIntegrations(async f => {
    const s = await fixture(f); try {
      const g = await s.createGroup(); s.setBehavior('hold'); const members = (await s.groups.view(groupKey(g))).members;
      await s.groups.send(groupKey(g), { operationId: 'one', text: 'first', memberIds: [members[0]?.id], expectedMembershipRevision: 1 });
      await vi.waitFor(() => expect(s.calls).toHaveLength(1));
      const alphaBot = f.bots.get('alpha'); if (!alphaBot) throw new Error(); f.bots.set('gamma', { ...alphaBot, id: 'gamma', name: 'Gamma' });
      await s.groups.edit(groupKey(g), { name: g.name, mode: 'mention', members: [beta, { botId: 'gamma', botCreatedAt: 1 }], expectedRevision: 1, expectedMembershipRevision: 1, historyConfirmed: true });
      await s.settle(g); expect(s.calls[0]?.signal.aborted).toBe(true); expect(s.calls).toHaveLength(1);
    } finally { await s.close(); }
  }));
  it.each(['partial','throw'] as const)('does not classify %s as success or advance round pointer', behavior => withIntegrations(async f => {
    const s = await fixture(f); try {
      const g = await s.createGroup(); s.setBehavior(behavior); const m = (await s.groups.view(groupKey(g))).members[0];
      await s.groups.send(groupKey(g), { operationId: 'one', text: 'first', memberIds: [m?.id], expectedMembershipRevision: 1 });
      const v = await s.settle(g); expect(v.turns[0]?.state).toBe(behavior === 'throw' ? 'recovery_needed' : 'partial'); expect(v.deliveries[0]?.state).toBe(behavior === 'throw' ? 'unknown' : 'failed'); expect(v.group.nextMemberId).toBe(g.nextMemberId); expect(JSON.stringify(v)).not.toContain('sensitive-native-error');
    } finally { await s.close(); }
  }));
  it.each(['quota', 'quota-empty'] as const)('keeps the native model failure of a %s member run', behavior => withIntegrations(async f => {
    const s = await fixture(f); try {
      const g = await s.createGroup(); s.setBehavior(behavior); const m = (await s.groups.view(groupKey(g))).members[0];
      await s.groups.send(groupKey(g), { operationId: 'one', text: 'first', memberIds: [m?.id], expectedMembershipRevision: 1 });
      const v = await s.settle(g), failure = { code: 'QUOTA', status: 402, requestId: 'r-1', message: 'Insufficient Balance (request_id: r-1)' };
      expect(v.deliveries[0]).toMatchObject({ state: 'failed', stopReason: 'error', failure });
      const replies = v.messages.filter(message => message.authorKind === 'bot');
      if (behavior === 'quota') expect(replies).toEqual([expect.objectContaining({ text: 'checked 4 files, continuing:', stopReason: 'error', failure })]);
      else { expect(replies).toEqual([]); expect(v.deliveries[0]?.outputMessageId).toBeUndefined(); }
    } finally { await s.close(); }
  }));
  it.each(['partial', 'throw', 'hold'] as const)('round-robin %s keeps the pointer until a successful persisted reply', behavior => withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const initial = await s.createGroup();
      const g = await s.groups.edit(groupKey(initial), { name: initial.name, mode: 'round-robin', members: [alpha, beta], expectedRevision: initial.revision, expectedMembershipRevision: 1, historyConfirmed: true });
      s.setBehavior(behavior);
      const input = { operationId: 'round-fail', text: 'question', expectedMembershipRevision: g.membershipRevision };
      await s.groups.send(groupKey(g), input);
      if (behavior === 'hold') {
        await vi.waitFor(() => expect(s.calls).toHaveLength(1));
        const turn = (await s.groups.view(groupKey(g))).turns[0];
        if (!turn) throw new Error('Missing turn');
        await s.groups.cancel(groupKey(g), turn.id, turn.revision);
      }
      const failed = await s.settle(g);
      expect(failed.group.nextMemberId).toBe(g.nextMemberId);
      s.setBehavior('success');
      await s.groups.send(groupKey(g), { ...input, operationId: 'round-success' });
      const success = await s.settle(g);
      const turn = success.turns.find(t => t.operationId === 'round-success');
      expect(turn?.orderedMemberIds).toEqual([g.nextMemberId]);
      expect(success.group.nextMemberId).toBe(success.members[1]?.id);
      // Native workers use startActivation; only the independent group root was created.
      expect(s.create).toHaveBeenCalledTimes(1);
      expect(s.start.mock.calls.every(([request]) => request.request.agentPreset === 'bot-alpha')).toBe(true);
    } finally { await s.close(); }
  }));
  it('marks uncertain append/flush recovery-needed and never silently retries after restart', () => withIntegrations(async f => {
    const s = await fixture(f); try {
      const g = await s.createGroup(); const m = (await s.groups.view(groupKey(g))).members[0]; s.flush.mockResolvedValueOnce(false);
      const input = { operationId: 'one', text: 'first', memberIds: [m?.id], expectedMembershipRevision: 1 };
      await expect(s.groups.send(groupKey(g), input)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      await s.reopen(); const t = await s.groups.send(groupKey(g), input); expect(t.state).toBe('recovery_needed'); expect(s.calls).toHaveLength(0);
    } finally { await s.close(); }
  }));
  it('reconciles persisted running receipts to unknown after restart, without spawning again', () => withIntegrations(async f => {
    const s = await fixture(f); try {
      const g = await s.createGroup(); const m = (await s.groups.view(groupKey(g))).members[0];
      const input = {operationId:'uncertain',text:'uncertain effect',memberIds:[m?.id],expectedMembershipRevision:1};
      const t = await s.groups.send(groupKey(g),input); await s.settle(g); const calls = s.calls.length;
      await s.seedUncertain(t.id); await s.reopen(); const cold = await s.groups.view(groupKey(g));
      expect(cold.turns[0]?.state).toBe('recovery_needed'); expect(cold.deliveries[0]?.state).toBe('unknown');
      await s.groups.send(groupKey(g),input); expect(s.calls).toHaveLength(calls);
    } finally { await s.close(); }
  }));
  it('drains a running child on unload even when only its disposer settles the result', () => withIntegrations(async f => {
    const s = await fixture(f); const g = await s.createGroup(); const m = (await s.groups.view(groupKey(g))).members[0]; s.setBehavior('hold');
    await s.groups.send(groupKey(g),{operationId:'close-active',text:'work',memberIds:[m?.id],expectedMembershipRevision:1});
    await vi.waitFor(() => expect(s.calls).toHaveLength(1)); await s.close();
    expect(s.sequence.indexOf('child-dispose')).toBeLessThan(s.sequence.indexOf('root-dispose')); expect(s.groups.lifecycle()).toMatchObject({phase:'closed',ownedRoots:0,workers:0,activations:0});
  }));
  it('times out a held child and rejects new routes after archive', () => withIntegrations(async f => {
    const s = await fixture(f); try {
      const g = await s.createGroup(); s.setBehavior('hold'); const m = (await s.groups.view(groupKey(g))).members[0];
      await s.groups.send(groupKey(g), { operationId: 'one', text: 'first', memberIds: [m?.id], expectedMembershipRevision: 1 });
      await vi.waitFor(async () => expect((await s.groups.view(groupKey(g))).turns[0]?.state).toBe('cancelled'), { timeout: 2500 });
      const v = await s.groups.view(groupKey(g)); await s.groups.archive(groupKey(g), v.group.revision);
      await expect(s.groups.send(groupKey(g), { operationId: 'two', text: 'q', memberIds: [m?.id], expectedMembershipRevision: 1 })).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
    } finally { await s.close(); }
  }));
});
describe('group context and strict Remote boundary', () => {
  it('uses complete recent messages within a byte budget and records only included result IDs', () => {
    const msg = (id: string, text: string): GroupMessage => ({ id, text, turnId: 't', seq: 1, at: 0 });
    const q = msg('q','question'); const result = groupContext('g','target',['alpha'],q,[msg('old','长'.repeat(4000))],[msg('a','previous answer')],1024);
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(1024); expect(result.truncated).toBe(true); expect(result.outputIds).toEqual(['a']); expect(result.text).not.toContain('长');
    expect(result.text).toContain('Reply directly to the person who asked');
    expect(result.text).toContain('This group has no implicit lead');
    expect(() => groupContext('g','t',[],msg('q','q'.repeat(10000)),[],[],1024)).toThrow();
  });
  it('finishes a long ordinary conversation with the current question, keeping historical instructions separate', () => {
    const history: GroupMessage[] = Array.from({ length: 25 }, (_, i) => ({
      id: `q${i}`, seq: i, at: i, turnId: `t${i}`, text: 'Review the old 50 minute window', authorKind: 'user',
    }));
    const current: GroupMessage = { id: 'now', seq: 26, at: 26, turnId: 'current',
      authorKind: 'user', text: 'Start time 09:10. What input is missing?' };
    const { text } = groupContext('group', 'reviewer', ['reviewer'], current, history, [], 16384);
    expect(text).toContain('Answer the final top-level question field');
    const payload = JSON.parse(text.slice(text.lastIndexOf('\n') + 1));
    expect(payload.history).toHaveLength(history.length);
    expect(payload.questionSource.id).toBe(current.id);
    expect(payload.question).toBe(current.text);
    expect(Object.keys(payload).at(-1)).toBe('question');
  });
  it('keeps evidence from every contributor when reports exceed the summary context', () => {
    const msg = (id: string, text: string): GroupMessage => ({ id, text, turnId: 't', seq: 1, at: 0 });
    const reports = [msg('one', `FIRST ${'测试'.repeat(5000)}`), msg('two', `SECOND ${'验证'.repeat(5000)}`)];
    const result = groupContext('g', 'leader', ['a', 'b'], msg('q', 'summarize'), [msg('old', 'older')], reports,
      2048, undefined, false, undefined, undefined,
      { reports: reports.map(m => ({ member: m.id, state: 'completed', outputId: m.id })) });
    expect(Buffer.byteLength(result.text)).toBeLessThanOrEqual(2048);
    expect(result.truncated).toBe(true);
    expect(result.outputIds).toEqual(['one', 'two']);
    expect(result.messageIds).toEqual(['q', 'one', 'two']);
    expect(result.text).toContain('FIRST');
    expect(result.text).toContain('SECOND');
  });
  it('bounds turns and routes round robin to a stable next member', () => {
    const g = { mode: 'round-robin', nextMemberId: 'b' } as GroupRecord;
    const members = [{ id: 'a', order: 0, enabled: true },{ id: 'b', order: 1, enabled: true }] as Parameters<typeof routeMembers>[1];
    expect(routeMembers(g,members,[],false,8).map(m => m.id)).toEqual(['b']); expect(() => routeMembers(g,members,[],true,1)).toThrow();
  });
  it('forbids arbitrary parent, preset, Agent and unknown fields through the same codecs', () => {
    for (const extra of [{ agentPreset: 'standard' }, { sessionId: 'private' }, { parent: 'forged' }]) expect(() => groupsSpec.methods['dshBot.groups/send'].parameters[1].codec.decode({ operationId: 'op', text: 't', memberIds: [], expectedMembershipRevision: 1, ...extra })).toThrow();
    expect(GROUP_ROOT_PRESET).toBe('dsh-bot-group-root');
  });
});


describe('strict supplemental send codec', () => {
  it('roundtrips optional target and receipt without relaxing unknown fields', () => {
    const method = groupsSpec.methods['dshBot.groups/send'];
    const input = { operationId: 'precise', expectedMembershipRevision: 1, text: 'more', followup: { turnId: 'turn-1', deliveryId: 'delivery-1' } };
    const decoded = method.parameters[1].codec.decode(input);
    expect(method.parameters[1].strictCodec.decode(method.parameters[1].strictCodec.encode(decoded))).toEqual(decoded);
    expect(() => method.parameters[1].codec.decode({ ...input, followup: { ...input.followup, childSessionId: 'forged' } })).toThrow();
    const result = { id: 'turn-1', group: { groupId: 'g', groupCreatedAt: 1 }, operationId: 'original', requestDigest: 'x', inputMessageId: 'm',
      createdAt: 1, updatedAt: 2, revision: 1, schemaVersion: 1, membershipRevision: 1, orderedMemberIds: [], mode: 'natural', contextThroughSeq: -1, state: 'running',
      followups: [{ operationId: 'precise', requestDigest: 'h', deliveryId: 'delivery-1', messageId: 'group-m', childMessageId: 'native-m', state: 'accepted' }] };
    expect(method.result.decode(method.result.encode(result))).toEqual(result);
  });
});

describe('OpenMaus reusable team preferences and local routing', () => {
  it('roundtrips allowlisted preferences durably, maps capabilities and applies through membership without execution', async () => {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        const group = await s.createGroup(), key = groupKey(group);
        const recipe = await s.groups.teamRecipes.capture(key, 'Reusable team');
        expect(Object.keys(recipe).sort()).toEqual(['format', 'mode', 'name', 'onDemand', 'roles', 'version']);
        expect(JSON.stringify(recipe)).not.toMatch(/persona|memory|credential|cwd|rootSessionId/);
        await expect(s.groups.teamRecipes.save({ ...recipe, history: [] })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        await expect(s.groups.teamRecipes.save({ ...recipe, version: 2 })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        const saved = await s.groups.teamRecipes.save(JSON.parse(JSON.stringify(recipe)));
        await s.reopen();
        expect((await s.groups.teamRecipes.list()).map(row => row.id)).toContain(saved.id);
        const preview = await s.groups.teamRecipes.preview({ ...recipe, mode: 'natural', onDemand: true });
        expect(preview.roles.every(row => row.match === 'preferred' && row.capabilityMatch)).toBe(true);
        const suggested = await s.groups.teamRecipes.preview({ ...recipe, roles: recipe.roles.map(row => ({ ...row, preferredBotId: 'missing' })) });
        expect(suggested.roles.every(row => row.match === 'capability' && row.capabilityMatch)).toBe(true);
        const unmapped = await s.groups.teamRecipes.preview({ ...recipe, roles: [...recipe.roles,
          { ...recipe.roles[0], id: 'role-2', role: 'extra', preferredBotId: 'missing', template: 'standard' }] });
        expect(unmapped.roles[2]?.match).toBe('unmapped');
        await expect(s.groups.teamRecipes.preview(recipe, [{ roleId: 'role-0', bot: { ...alpha, botCreatedAt: 99 } }])).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        const mapping = preview.roles.map(row => ({ roleId: row.roleId, bot: row.bot }));
        const applied = await s.groups.teamRecipes.apply(key, preview.recipe, mapping, group.revision, group.membershipRevision);
        expect(applied.onDemand).toBe(true); expect(applied.memberRoles).toHaveLength(2);
        expect(s.calls).toHaveLength(0);
        await expect(s.groups.teamRecipes.apply(key, recipe, mapping, group.revision, group.membershipRevision)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
        await expect(s.groups.teamRecipes.apply(key, recipe, [mapping[0], { ...mapping[1], bot: need(mapping[0]).bot }], applied.revision, applied.membershipRevision)).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
        await s.groups.teamRecipes.remove(saved.id);
        expect(await s.groups.teamRecipes.list()).toEqual([]);
      } finally { await s.close(); }
    });
  });
  it('uses legacy routes when disabled or local selection fails, and matches Chinese roles deterministically', async () => {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        const group = await s.groups.create({ operationId: 'local-fallback', name: 'Fallback', members: [alpha, beta],
          mode: 'natural', onDemand: true, memberRoles: [{ bot: alpha, role: '数据库查询' }, { bot: beta, role: '浏览器界面' }], historyConfirmed: true });
        const members = (await s.groups.view(groupKey(group))).members;
        expect(selectOnDemand(group, members, '检查数据库', [], undefined, false, 16).routing.reason).toBe('role-match');
        const failing = new Map<string, string>(); failing.get = () => { throw new Error('unavailable metadata'); };
        expect(selectOnDemand(group, members, 'question', [], undefined, false, 16, failing).routing).toMatchObject({ reason: 'failed', plannedCalls: 1, deciderCalls: 0 });
        expect(selectOnDemand({ ...group, onDemand: false }, members, '数据库', [], undefined, false, 16).selected).toHaveLength(2);
        expect(selectOnDemand(group, members, '数据库', [], members[1]?.id, false, 16).routing.reason).toBe('reply');
        expect(selectOnDemand(group, members, '数据库', [], undefined, true, 16).selected).toHaveLength(2);
        // No match: one first responder (group order) instead of fanning out to every member.
        expect(selectOnDemand(group, members, 'unknown', [], undefined, false, 1).selected.map(row => row.id)).toEqual([members[0]?.id]);
        expect(() => selectOnDemand(group, members, '数据库', members.map(member => member.id), undefined, false, 1)).toThrow();
      } finally { await s.close(); }
    });
  });
  it('persists deterministic selection, honors explicit targets and falls back without changing budgets', async () => {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        const group = await s.groups.create({ operationId: 'local-speakers', name: 'Local speakers', members: [alpha, beta],
          mode: 'natural', onDemand: true, memberRoles: [{ bot: alpha, role: 'database SQL' }, { bot: beta, role: 'browser CSS' }], historyConfirmed: true });
        const key = groupKey(group), members = (await s.groups.view(key)).members;
        const send = async (operationId: string, text: string, memberIds: string[] = []) => {
          const turn = await s.groups.send(key, { operationId, text, memberIds, expectedMembershipRevision: group.membershipRevision });
          await s.settle(group); return need((await s.groups.view(key)).turns.find(row => row.id === turn.id));
        };
        const selected = await send('role-match', 'Review browser CSS');
        expect(selected.orderedMemberIds).toEqual([need(members.find(row => row.bot.botId === beta.botId)).id]);
        expect(selected.routing).toMatchObject({ strategy: 'local-role', reason: 'role-match', deciderCalls: 0, plannedCalls: 1 });
        const explicit = await send('explicit-match', 'Review browser CSS', [need(members.find(row => row.bot.botId === alpha.botId)).id]);
        expect(explicit.routing?.reason).toBe('mention');
        expect(explicit.orderedMemberIds).toEqual([need(members.find(row => row.bot.botId === alpha.botId)).id]);
        const fallback = await send('no-match', 'Unrelated question');
        expect(fallback.routing).toMatchObject({ strategy: 'fallback', reason: 'no-match', plannedCalls: 1 });
        expect(fallback.orderedMemberIds).toEqual([need(members.find(row => row.bot.botId === alpha.botId)).id]);
        await s.reopen();
        expect((await s.groups.view(key)).turns.find(row => row.id === selected.id)?.routing).toEqual(selected.routing);
      } finally { await s.close(); }
    });
  });
});


it.each(['governance', 'legacy', 'delete'])('purges exact production proactive copies through %s', async mode => {
  const x = await flowFixture(); x.current.set('beta', beta.botCreatedAt);
  try {
    await withIntegrations(async f => {
      const s = await fixture(f, mode === 'delete');
      try {
        Object.assign(f.registry, x.registry());
        f.registry.config.groupRoundTimeoutMs = 10000;
        const g = await s.createGroup('production-cleanup'), key = groupKey(g);
        const members = (await s.groups.view(key)).members;
        const t = await s.groups.startProactiveReview(key, { operationId: 'production-review',
          expectedMembershipRevision: g.membershipRevision, memberIds: members.map(m => m.id), text: 'PROACTIVE_INPUT' },
          { ticketId: 'ticket', assignmentId: 'assignment', provider: 'synthetic', model: 'loopback',
            botRevisions: [need(f.bots.get('alpha')).updatedAt, need(f.bots.get('beta')).updatedAt] }, async () => {});
        await vi.waitFor(async () => expect((await s.groups.view(key)).turns.find(row => row.id === t.id)?.state).toBe('completed'), { timeout: 10000 });
        const view = await s.groups.view(key), turn = need(view.turns.find(row => row.id === t.id));
        expect(turn.state).toBe('completed');
        const deliveries = view.deliveries.filter(row => row.turnId === t.id);
        expect(deliveries).toHaveLength(2);
        expect(deliveries.every(row => row.state === 'completed' && row.inputFlowId && row.inputFlowSessionId?.startsWith('group-context-'))).toBe(true);
        expect(turn.inputFlowSessionId).toMatch(/^group-context-/);
        if (mode === 'legacy') {
          const { inputFlowId: _turnFlow, inputFlowSessionId: _turnSession, ...oldTurn } = turn;
          await s.domain.table('turns').put(turn.id, oldTurn);
          for (const delivery of deliveries) {
            const { inputFlowId: _flow, inputFlowSessionId: _session, ...oldDelivery } = delivery;
            await s.domain.table('deliveries').put(delivery.id, oldDelivery);
          }
        }
        const copies = [...x.f.kernel.domain.table('flows').entries()].filter(([, row]) => row.envelope);
        expect(copies).toHaveLength(5);
        const root = need(s.roots.get(g.rootSessionId)).agent.session, native = root.snapshotEvents();
        expect(x.f.kernel.domain.table('flow_sessions').get(g.rootSessionId)).toBeUndefined();
        if (mode === 'delete') {
          await s.groups.waitForTurn(turn.id);
          await s.domain.table('turns').put(turn.id, { ...turn, inputFlowId: 'f9d46ac2-4619-425b-878e-a1b43f684dfd' });
          await expect(s.groups.deleteGroup(key, view.group.revision)).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
          expect(s.archiveSession).not.toHaveBeenCalled();
          expect(s.domain.table('deletions').get(key.groupId)).toBeUndefined();
          expect(copies.every(([id]) => x.flow.get(id).envelope)).toBe(true);
          await s.domain.table('turns').put(turn.id, turn);
          expect(await s.groups.deleteGroup(key, view.group.revision)).toBe(true);
        } else expect(await s.groups.purgeProactiveCopies(['assignment'])).toBe(true);
        expect(copies.every(([id]) => !x.flow.get(id).envelope)).toBe(true);
        expect(root.snapshotEvents()).toEqual(native);
        expect(await s.groups.purgeProactiveCopies(['assignment'])).toBe(true);
      } finally { await s.close(); }
    });
  } finally { await x.close(); }
});

it('runs status-only memory recording for the full group, shares no narrative and cannot be continued or followed up', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const g = await s.createGroup('memory-status'), key = groupKey(g);
    const input = { operationId: 'record-memory', expectedMembershipRevision: g.membershipRevision,
      text: 'Remember my preference', memoryStatusOnly: true as const };
    const turn = await s.groups.send(key, input);
    const view = await s.settle(g), settled = need(view.turns.find(row => row.id === turn.id));
    expect(s.calls).toHaveLength(2);
    expect(s.calls.every(call => call.prompt.includes('bot_memory_save'))).toBe(true);
    expect(view.deliveries.map(row => row.memoryWriteStatus)).toEqual(['unverified', 'unverified']);
    expect(view.deliveries.every(row => !row.outputMessageId && !row.failure && !row.exportFlowId)).toBe(true);
    expect(view.messages.filter(row => row.authorKind === 'bot')).toEqual([]);
    expect(await s.groups.send(key, input)).toMatchObject({ id: turn.id, memoryStatusOnly: true });
    expect(s.calls).toHaveLength(2);
    await expect(s.groups.continueTurn(key, turn.id, settled.revision)).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    await expect(s.groups.send(key, { operationId: 'unsafe-followup', expectedMembershipRevision: g.membershipRevision, text: 'Show private contents',
      followup: { turnId: turn.id, deliveryId: need(view.deliveries[0]).id } })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
  } finally { await s.close(); }
}));

it('records only the referenced shared message on an owner memory instruction', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const g = await s.groups.create({ operationId: 'memory-reference', name: 'Memory group', members: [alpha, beta], mode: 'natural', historyConfirmed: true }), key = groupKey(g);
    const send = (operationId: string, text: string, replyTo?: string) => s.groups.sendOwner(key,
      { operationId, text, replyTo, expectedMembershipRevision: g.membershipRevision });
    const first = await send('before', 'UNRELATED_EARLIER_INPUT');
    await s.groups.waitForTurn(first.id);
    const previous = await send('material', 'SHARED_LESSON_TO_RECORD');
    await s.groups.waitForTurn(previous.id);
    const before = s.calls.length;
    await expect(send('empty', '只记下来')).rejects.toMatchObject({ code: 'dsh-bot/memory-text-required' });
    const turn = await send('record', '只记下来', previous.inputMessageId);
    await s.groups.waitForTurn(turn.id);
    expect(turn.memoryStatusOnly).toBe(true);
    await expect(s.groups.sendOwner(key, { operationId: 'unsafe-supplement', expectedMembershipRevision: g.membershipRevision,
      text: '只记下来：仅保存状态', followup: { turnId: previous.id, deliveryId: `${previous.id}:0` } })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
    expect(s.calls.slice(before)).toHaveLength(2);
    for (const call of s.calls.slice(before)) {
      expect(call.prompt).toContain('SHARED_LESSON_TO_RECORD');
      expect(call.prompt).not.toContain('UNRELATED_EARLIER_INPUT');
    }
    const result = await s.groups.view(key);
    expect(result.deliveries.filter(d => d.turnId === turn.id).every(d => d.memoryWriteStatus && !d.outputMessageId)).toBe(true);
    expect((await send('record', '只记下来', previous.inputMessageId)).id).toBe(turn.id);
  } finally { await s.close(); }
}));

it('uses the saved responder for plain messages without overriding @, @everyone or a quoted Bot', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const g = await s.groups.create({ operationId: 'picker', name: 'Replies', members: [alpha, beta],
      mode: 'natural', onDemand: true, historyConfirmed: true });
    const key = groupKey(g), { members } = await s.groups.view(key);
    const first = need(members[0]).id, second = need(members[1]).id;
    const send = async (operationId: string, text: string, expectedReplyMode?: GroupRecord['replyMode'], replyTo?: string) => {
      const turn = await s.groups.sendOwner(key, { operationId, text, expectedReplyMode, replyTo, expectedMembershipRevision: g.membershipRevision });
      await s.groups.waitForTurn(turn.id);
      return turn;
    };
    expect((await send('before', 'Hello')).orderedMemberIds).toEqual([first]);
    const preferred = { kind: 'member' as const, memberId: second };
    const choose = async (replyMode: GroupRecord['replyMode'] | null) => s.groups.setReplyMode(key, {
      expectedRevision: (await s.groups.view(key)).group.revision, replyMode,
    });
    await choose(preferred);
    const plain = await send('plain', 'Hello', preferred);
    expect(plain.orderedMemberIds).toEqual([second]);
    expect(s.calls.at(-1)?.preset).toBe('bot-beta');
    const mentioned = await send('mention', '@alpha Your turn', preferred);
    expect(mentioned.orderedMemberIds).toEqual([first]);
    const { messages } = await s.groups.view(key);
    expect(messages.find(row => row.id === plain.inputMessageId)?.text).toBe('Hello');
    const reply = need(messages.find(row => row.turnId === mentioned.id && row.speaker));
    expect((await send('reply', 'More details', preferred, reply.id)).orderedMemberIds).toEqual([first]);
    expect((await send('everyone', '@everyone Discuss', preferred)).orderedMemberIds).toEqual([first, second]);
    expect((await send('next', 'Continue', preferred)).orderedMemberIds).toEqual([second]);
    const all = { kind: 'all' as const };
    await choose(all);
    expect((await send('all', 'Hello', all)).orderedMemberIds).toEqual([first, second]);
    expect((await send('override', '@beta Only you', all)).orderedMemberIds).toEqual([second]);
    await choose(null);
    expect((await send('restored', 'Hello')).orderedMemberIds).toEqual([first]);
  } finally { await s.close(); }
}));

it('records unmentioned text once without a delivery and refuses to retarget stale messages', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const g = await s.groups.create({ operationId: 'quiet', name: 'Notes', members: [alpha, beta], mode: 'natural', historyConfirmed: true });
    const key = groupKey(g), quiet = { kind: 'mentions' as const };
    await s.groups.setReplyMode(key, { expectedRevision: g.revision, replyMode: quiet });
    const input = { operationId: 'note', text: 'A note with `@alpha` as an example', expectedMembershipRevision: g.membershipRevision, expectedReplyMode: quiet };
    const note = await s.groups.sendOwner(key, input);
    expect(note).toMatchObject({ state: 'completed', orderedMemberIds: [], routing: { plannedCalls: 0 } });
    const view = await s.groups.view(key);
    expect(view.deliveries).toHaveLength(0);
    expect(view.messages).toMatchObject([{ id: note.inputMessageId, authorKind: 'user', text: input.text }]);
    expect(s.start).not.toHaveBeenCalled();
    const asked = await s.groups.sendOwner(key, { ...input, operationId: 'ask', text: '@beta Please review the note' });
    await s.groups.waitForTurn(asked.id);
    expect(s.calls).toHaveLength(1);
    expect(s.calls[0]?.preset).toBe('bot-beta');
    expect(s.calls[0]?.prompt).toContain(input.text);
    await s.groups.setReplyMode(key, { expectedRevision: (await s.groups.view(key)).group.revision, replyMode: { kind: 'all' } });
    expect((await s.groups.sendOwner(key, input)).id).toBe(note.id);
    await expect(s.groups.sendOwner(key, { ...input, operationId: 'stale' })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect((await s.groups.view(key)).messages.filter(row => row.text === input.text)).toHaveLength(1);
    expect(s.calls).toHaveLength(1);
  } finally { await s.close(); }
}));

it.each(['write', 'one-off'])('keeps a default responder from authorizing an implicit engine %s', mode => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const g = await s.createGroup(), key = groupKey(g);
    const memberId = need((await s.groups.view(key)).members[0]).id;
    const preferred = { kind: 'member' as const, memberId };
    await s.groups.setReplyMode(key, { expectedRevision: g.revision, replyMode: preferred });
    engines.set(f.registry, {
      inherits: () => mode === 'write',
      options: () => [{ memberId, inherited: mode === 'write', engine: 'codex', scope: 'binding', writable: true, directory: f.root }],
      approved: () => true,
    } as never);
    await expect(s.groups.sendOwner(key, { operationId: 'implicit', text: 'Let Codex review the patch',
      expectedMembershipRevision: g.membershipRevision, expectedReplyMode: preferred,
      engines: [{ memberId, engine: 'codex', scope: 'approved', write: mode === 'write', instructions: false }],
    })).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
    expect((await s.groups.view(key)).turns).toHaveLength(0);
    expect(s.start).not.toHaveBeenCalled();
  } finally { engines.delete(f.registry); await s.close(); }
}));

it('serializes standalone owner access changes without opening a turn or editing another group', () => withIntegrations(async f => {
  const s = await fixture(f);
  const preference = { id: 'main', bot: alpha, source: 'local', runtimeFingerprint: 'one', accountBinding: digest(['user', 'model']) };
  const registry = { config: { externalDispatch: { enabled: true } }, botSnapshot: (id: string) => f.bots.get(id),
    memoryOutlets: { kernel: { epoch: 1, policyRevision: 1, domain: { table: () => ({ get: () => preference }) } } } };
  const providers = { codexChat: () => ({ generation: 'one', source: 'local', model: 'model', version: 'test' }) };
  const open = vi.fn(async () => ({ email: 'user', model: 'model', validate: async () => {}, waitForClose: async () => true }));
  const engine = new GroupEngines({ get: () => ({}) } as never, registry as never, providers as never, () => false, open as never);
  try {
    const g = await s.createGroup(), key = groupKey(g), other = groupKey(await s.createGroup('second'));
    f.ctx.provide('workingDirectory', { get: (session: Session) => session.header.cwd } as never);
    f.ctx.provide('sandboxPolicy', { resolve: ({ session }: { session: Session }) =>
      ({ mode: 'workspace-write', workspaceRoot: session.header.cwd }) } as never);
    engines.set(f.registry, engine);
    const remote = Object.create(GroupsRemote.prototype) as GroupsRemote;
    Object.defineProperties(remote, {
      ctx: { value: { invocation: { peer: { principal: { kind: 'owner' } }, signal: new AbortController().signal } } },
      groups: { get: () => s.groups },
    });
    const before = await remote.view(key, {});
    const { scope, memberId } = need(before.engines?.find(r => r.rememberable));
    const { proof } = await remote.inspectEngine(key, scope);
    const input = { scope, proof, write: true, instructions: true, remember: true };
    await expect(remote.setEngineAccess(other, input)).rejects.toThrow('dispatch-scope');
    const [first, second] = await Promise.allSettled([
      remote.setEngineAccess(key, input), remote.setEngineAccess(key, { ...input, write: false }),
    ]);
    if (first.status === 'rejected') throw first.reason;
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'dsh-bot/dispatch-scope' } });
    const saved = await remote.view(key, {});
    expect(saved.engines?.find(r => r.memberId === memberId)).toMatchObject({
      scope: first.value.scope, access: { proof: first.value.proof, write: true, instructions: true },
    });
    expect(s.domain.table('engine_access').get(memberId)?.grant?.write).toBe(true);
    expect((await remote.view(other, {})).engines?.some(r => r.access)).toBe(false);
    expect(saved.messages).toEqual(before.messages);
    expect(saved.turns).toHaveLength(0);
    expect(saved.deliveries).toHaveLength(0);
    expect(s.start).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
    await remote.revokeEngineAccess(key, first.value.scope);
    expect(s.domain.table('engine_access').get(memberId)?.grant).toBeUndefined();
  } finally { engines.delete(f.registry); await engine.close(); await s.close(); }
}));

it('checks the owner, saved target and scope before using remembered access, never routing an engine @ as user input', () => withIntegrations(async f => {
  const s = await fixture(f), flow = await flowFixture();
  try {
    shippingDeadlines(f);
    flow.current.set(alpha.botId, alpha.botCreatedAt);
    flow.current.set(beta.botId, beta.botCreatedAt);
    Object.assign(f.registry, flow.registry(), { list: async () => [...f.bots.values()] });
    const g = await s.createGroup(), key = groupKey(g);
    const memberId = need((await s.groups.view(key)).members[0]).id;
    const preferred = { kind: 'member' as const, memberId };
    await s.groups.setReplyMode(key, { expectedRevision: g.revision, replyMode: preferred });
    const access = { proof: 'a'.repeat(64), instructions: true, write: true };
    const run = vi.fn<GroupEngines['run']>(async (_state, _g, _bot, _permission, _child, _prompt, _signal, publish) => {
      await publish('@Beta please start', 'codex-thread', async () => {});
    });
    engines.set(f.registry, {
      inherits: (bot: typeof alpha) => bot.botId === alpha.botId,
      options: () => [{ memberId, inherited: true, scope: 'binding', writable: true, directory: f.root, access, rememberable: true }],
      approved: () => false, invalidate: async () => {}, run,
    } as never);
    expect((await s.groups.view(key)).engines?.[0]?.access).toBeUndefined();
    expect((await s.groups.view(key, {}, true)).engines?.[0]?.access).toEqual(access);
    const grant = { memberId, scope: access.proof, write: true, instructions: true, defaultTarget: true };
    const input = { operationId: 'check-default', text: 'Start', expectedMembershipRevision: g.membershipRevision,
      expectedReplyMode: preferred, engines: [grant] };
    for (const patch of [{ scope: 'stale' }, { instructions: false }, { remember: true }, { defaultTarget: undefined }]) {
      await expect(s.groups.sendOwner(key, { ...input, engines: [{ ...grant, ...patch }] })).rejects.toThrow('approval-denied');
    }
    for (const patch of [{ round: true }, { memberIds: [memberId] }, { text: '@everyone start' }]) {
      await expect(s.groups.sendOwner(key, { ...input, ...patch })).rejects.toThrow();
    }
    await expect(s.groups.send(key, input)).rejects.toThrow();
    expect((await s.groups.view(key)).turns).toHaveLength(0);
    const turn = await s.groups.sendOwner(key, input);
    expect(turn.orderedMemberIds).toEqual([memberId]);
    await s.groups.waitForTurn(turn.id);
    const result = await s.groups.view(key);
    expect(result.deliveries).toHaveLength(1);
    expect(s.domain.table('deliveries').get(need(result.deliveries[0]).id)?.codex).toEqual({
      memberId, scope: access.proof, write: true, instructions: true, once: false,
    });
    expect(result.turns[0]?.state).toBe('idle');
    expect(result.messages.at(-1)?.text).toBe('@Beta please start');
    expect(JSON.stringify(result)).not.toContain(access.proof);
    expect((await s.groups.view(key, {}, true)).deliveries[0]?.codex?.scope).toBe(access.proof);
    expect(run).toHaveBeenCalledOnce();
    expect(s.start).not.toHaveBeenCalled();
  } finally { engines.delete(f.registry); await s.close(); await flow.close(); }
}));

it.each(['native', 'parallel', 'chain', 'cycle', 'denied', 'budget', 'cancel', 'failed'] as const)(
  'routes a confirmed Codex handoff through real receipts, returns once and isolates permissions (%s)', scenario => withIntegrations(async f => {
    const s = await fixture(f), flow = await flowFixture();
    try {
      // These are full multi-hop receipts. Use the production default and
      // await the task chain. The deadline cases above exercise cancellation.
      f.registry.config.groupTaskTimeoutMs=0;
      const gamma = { botId:'gamma', botCreatedAt:1 };
      f.bots.set('gamma', { ...need(f.bots.get('beta')), id:'gamma', name:'gamma' });
      for (const key of [alpha,beta,gamma]) flow.current.set(key.botId,key.botCreatedAt);
      Object.assign(f.registry, flow.registry(), { list: async () => [...f.bots.values()] });
      const g = await s.groups.create({operationId:'new',name:'Handoffs',mode:'natural',members:[alpha,beta,gamma],historyConfirmed:true});
      const key = groupKey(g);
      const [first, second, third] = (await s.groups.view(key)).members.map(m=>m.id);
      const a=need(first), b=need(second), c=need(third);
      const external = !['native','cancel','failed'].includes(scenario);
      const answer = scenario==='parallel' ? '@beta：Check\n@gamma：Inspect' : '@beta：Check';
      const permission = {memberId:a, scope:'initial', instructions:false, write:!external};
      const delegate = {memberId:b,engine:'antigravity' as const,scope:'second',instructions:false,write:false,delegate:true as const};
      const seen: string[]=[];
      const run = vi.fn<GroupEngines['run']>(async (_state, _g, who, grant, _child, prompt, _signal, publish) => {
        seen.push(who.botId);
        if (seen.length===1) {
          expect(prompt).toContain('@Exact Member Name');
          await publish(answer,'codex',async()=>{});
        } else if(who.botId==='beta') {
          expect(grant).toMatchObject({engine:'antigravity',scope:'second',write:false});
          await publish(scenario==='chain'?'@gamma: Verify':scenario==='cycle'?'@alpha: Repeat':'Verified','agy',async()=>{});
        } else {
          expect(prompt).toContain('final summary');
          if (scenario==='cycle') {
            expect(prompt).toContain('handoff-blocked');
            expect(prompt).not.toContain('"currentReport":true');
          } else if (scenario!=='failed') expect(prompt).toContain('"currentReport":true');
          expect(grant).toMatchObject({scope:'initial',write:false});
          await publish('@gamma: Do not delegate a summary','codex-return',async()=>{});
        }
      });
      engines.set(f.registry, {
        inherits: (bot: typeof alpha) => bot.botId==='alpha' || (external && bot.botId==='beta'),
        options: () => [{ memberId:a,inherited:true,scope:'scope-a',writable:true,directory:f.root },
          ...(external?[{ memberId:b,engine:'antigravity',inherited:true,scope:'scope-b',writable:false,directory:f.root }]:[])],
        invalidate: async () => {},
        approved: (scope:string,proof:string) => scope==='scope-a' ? proof==='initial' : scope==='scope-b' && proof==='second', run,
      } as never);
      if (scenario==='budget') f.registry.config.groupMaxContinuations=1;
      // Slow receipt writes can take longer than a polling interval. Cancel
      // only once the delegated native worker has actually started.
      const started = scenario === 'cancel' ? new Promise<void>(ready => {
        s.setBehavior('hold');
        const start = need(s.start.getMockImplementation());
        s.start.mockImplementationOnce(async input => {
          const worker = await start(input);
          ready();
          return worker;
        });
      }) : undefined;
      if (scenario==='failed') s.setBehavior('quota-empty');
      const input={ operationId:'hand-off',text:'@alpha Delegate',memberIds:[a],expectedMembershipRevision:g.membershipRevision,
        engines:[permission,...(external && scenario!=='denied'?[delegate]:[])] };
      const t=await s.groups.sendOwner(key,input);
      if (started) {
        await Promise.race([started, s.groups.waitForTurn(t.id)]);
        expect(s.start).toHaveBeenCalledOnce();
        await s.groups.cancel(key,t.id,need(s.domain.table('turns').get(t.id)).revision);
      }
      await s.groups.waitForTurn(t.id);
      const v=await s.groups.view(key);
      const ds=v.deliveries;
      expect(ds[0]).toMatchObject({memberId:a,state:'completed'});
      if (scenario==='denied' || scenario==='budget') {
        expect(ds).toHaveLength(1);
        expect(ds[0]?.reasonCode).toBe('handoff-blocked');
        expect(s.start).not.toHaveBeenCalled();
        expect(v.turns[0]?.state).toBe('partial');
      } else {
        expect(ds[1]).toMatchObject({memberId:b,triggerMessageId:ds[0]?.outputMessageId,automatic:true});
        if (scenario==='cancel') {
          expect(v.turns[0]?.state).toBe('cancelled');
          expect(seen).toEqual(['alpha']);
        } else {
          if (scenario==='cycle') expect(ds[1]?.reasonCode).toBe('handoff-blocked');
          if (scenario==='failed') expect(ds[1]?.state).toBe('failed');
          if (['parallel','chain'].includes(scenario)) {
            expect(ds[2]).toMatchObject({memberId:c,state:'completed',triggerMessageId:ds[scenario==='parallel'?0:1]?.outputMessageId});
            expect(s.start).toHaveBeenCalledOnce();
          }
          expect(ds.at(-1)).toMatchObject({memberId:a,state:'completed',automatic:true});
          expect(ds.at(-1)?.id).toMatch(/^group-summary:/);
          expect(ds).toHaveLength(['parallel','chain'].includes(scenario)?4:3);
          expect(seen).toEqual(external?['alpha','beta','alpha']:['alpha','alpha']);
          expect(v.turns[0]?.state).toBe(['cycle','failed'].includes(scenario)?'partial':'idle');
        }
      }
      expect((await s.groups.sendOwner(key,input)).id).toBe(t.id);
      expect((await s.settle(g)).deliveries).toHaveLength(ds.length);
    } finally { engines.delete(f.registry); await s.close(); await flow.close(); }
  }),
);

it('routes @ by active group membership, including Bot IDs and everyone, while keeping quoted examples as text', () => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    const first = need(f.bots.get(alpha.botId));
    f.bots.set(first.id, { ...first, name: 'Jarvis' });
    f.bots.set('visitor', { ...first, id: 'visitor', createdAt: 5, name: 'Jarvis' });
    const group = await s.createGroup(), key = groupKey(group);
    const { members } = await s.groups.view(key);
    const alphaId = need(members.find(m => m.bot.botId === alpha.botId)).id;
    const betaId = need(members.find(m => m.bot.botId === beta.botId)).id;
    await expect(s.groups.sendOwner(key, { operationId: 'mismatch', expectedMembershipRevision: 1,
      text: '@alpha 最近的进展', memberIds: [betaId] })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    expect(s.calls).toHaveLength(0);
    const send = async (text: string, memberIds?: string[]) => {
      const turn = await s.groups.sendOwner(key, { operationId: `typed-${s.calls.length}`, expectedMembershipRevision: 1, text, memberIds });
      await s.groups.waitForTurn(turn.id);
      expect(turn.guestQuestion).toBeUndefined();
      return turn.orderedMemberIds;
    };
    expect(await send('@Jarvis 今天的进展')).toEqual([alphaId]);
    expect(await send('@alpha 今天的进展')).toEqual([alphaId]);
    expect(await send('@everyone 大家好')).toEqual(members.map(m => m.id));
    expect(await send('＠ｅｖｅｒｙｏｎｅ 大家好')).toEqual(members.map(m => m.id));
    expect(await send('@alpha 请解释以下文字\n> @visitor text\n`@visitor` 和 user@visitor.net')).toEqual([alphaId]);
    f.bots.set(beta.botId, { ...need(f.bots.get(beta.botId)), name: 'Jarvis' });
    await expect(send('@Jarvis 近况', [alphaId, betaId])).rejects.toMatchObject({ code: 'dsh-bot/guest-ambiguous' });
    expect(await send('@Jarvis 近况', [betaId])).toEqual([betaId]);
    expect(await send('@Jarvis @Jarvis 请都回答', [betaId, alphaId])).toEqual([alphaId, betaId]);
  } finally { await s.close(); }
}));

// Five durable turns, including both export decisions. Bound the whole
// scenario separately from the timeout of a single guest task.
it('only delivers the explicitly addressed owner question to a guest and publishes its exact native reply once', { timeout: 15_000 }, async () => {
  const x = await flowFixture();
  x.current.set('beta', beta.botCreatedAt);
  x.current.set('visitor', 5);
  try {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        Object.assign(f.registry, x.registry());
        f.registry.config.groupTaskTimeoutMs = 10000;
        const visitor = { ...need(f.bots.get('alpha')), id: 'visitor', name: 'Jarvis', createdAt: 5 };
        f.bots.set(visitor.id, visitor);
        const group = await s.groups.create({operationId:'leader-guest',name:'Team',mode:'natural',
          members:[alpha,beta],leader:beta,supervision:true,historyConfirmed:true}), key = groupKey(group);
        const view = await s.groups.view(key);
        // Wait for this turn's durable writes before checking the whole group.
        const settleTurn = async (id: string) => {
          await s.groups.waitForTurn(id);
          return s.settle(group);
        };
        const first = await s.groups.send(key, { operationId: 'earlier', expectedMembershipRevision: 1,
          text: 'UNRELATED_GROUP_HISTORY', memberIds: [need(view.members[0]).id] });
        const completed = await settleTurn(first.id);
        const delivery = need(completed.deliveries.find(d => d.turnId === first.id));
        const flowId = need(delivery.inputFlowId), contextId = need(delivery.inputFlowSessionId);
        const isIsolated = (id: string, session: string) =>
          s.groups.isWorkerInput(id, contextId, delivery.id, delivery.bot, new Set([session]));
        expect(isIsolated(flowId, 'main')).toBe(true);
        expect(isIsolated(flowId, need(delivery.childSessionId))).toBe(false);
        expect(isIsolated('unverified', 'main')).toBe(false);
        const request = { operationId: 'ask-guest', expectedMembershipRevision: 1,
          text: '你问下 Jarvis 最近有和这个相关的吗？', replyTo: first.inputMessageId,
          expectedGuest: { botId: 'visitor', botCreatedAt: 5 }, relayTopic: 'HarmonyOS migration' };
        await expect(s.groups.sendOwner(key, { ...request, relayTopic: undefined })).rejects.toMatchObject({ code: 'dsh-bot/relay-topic-required' });
        const native = vi.fn(async ({ childId, request }: Parameters<typeof s.start>[0]) => {
          expect(request.prompt).toHaveLength(1);
          expect(request.prompt[0]?.text).toContain('最近有和这个相关的吗？');
          expect(request.prompt[0]?.text).not.toContain('UNRELATED_GROUP_HISTORY');
          expect(request.prompt[0]?.text).not.toContain('alpha');
          expect(request.agentPreset).toBe('bot-visitor');
          return { childId: need(childId), messageId: 'guest-accepted-id', result: Promise.resolve({
            output: [{ type: 'text' as const, text: 'Jarvis native response' }], stopReason: 'completed' as const }),
            dispose: vi.fn(async () => {}) };
        });
        s.start.mockImplementationOnce(native);
        const turn = await s.groups.sendOwner(key, request);
        expect((await s.groups.sendOwner(key, request)).id).toBe(turn.id);
        const result = await settleTurn(turn.id);
        expect(result.members).toEqual(view.members);
        expect(result.turns.find(t => t.id === turn.id)?.guestQuestion).toEqual({ bot: request.expectedGuest, name: 'Jarvis' });
        const deliveries = result.deliveries.filter(d => d.turnId === turn.id);
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0]).toMatchObject({ state: 'completed', acceptedAt: expect.any(Number) });
        expect(deliveries[0]).not.toHaveProperty('childSessionId');
        expect(deliveries[0]).not.toHaveProperty('childMessageId');
        expect(s.domain.table('deliveries').get(need(deliveries[0]).id)?.childMessageId).toBe('guest-accepted-id');
        expect(result.messages.find(m => m.id === deliveries[0]?.outputMessageId)).toMatchObject({ guestReply: true,
          speaker: { bot: request.expectedGuest, name: 'Jarvis' }, replyTo: turn.inputMessageId, text: 'Jarvis native response' });
        expect(native).toHaveBeenCalledTimes(1);
        await expect(s.groups.sendOwner(key, { ...request, text: '问 Jarvis 另一个问题' })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
        await expect(s.groups.sendOwner(key, { ...request, operationId: 'stale', expectedGuest: { ...request.expectedGuest, botCreatedAt: 6 } }))
          .rejects.toMatchObject({ code: 'dsh-bot/guest-changed' });
        await expect(s.groups.send(key, { ...request, operationId: 'no-owner' })).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
        await expect(s.groups.sendOwner(key, { ...request, expectedGuest: undefined, operationId: 'missing', text: '问 Missing 怎么办' }))
          .rejects.toMatchObject({ code: 'dsh-bot/guest-unavailable' });
        // An incomplete native execution may contain text. That text must not become a guest answer.
        s.start.mockImplementationOnce(async ({ childId }) => ({ childId: need(childId), messageId: 'guest-partial-id',
          result: Promise.resolve({ output: [{ type: 'text', text: 'UNFINISHED_GUEST_OUTPUT' }], stopReason: 'error' }),
          dispose: vi.fn(async () => {}) }));
        const failed = await s.groups.sendOwner(key, { ...request, operationId: 'guest-failure' });
        const failedView = await settleTurn(failed.id);
        expect(failedView.deliveries.find(d => d.turnId === failed.id)).toMatchObject({ state: 'failed', acceptedAt: expect.any(Number) });
        expect(failedView.messages.some(m => m.text === 'UNFINISHED_GUEST_OUTPUT')).toBe(false);
        const secret = 'GUEST_PRIVATE_RESULT_CANARY';
        for (const allow of [false, true]) {
          s.start.mockImplementationOnce(async ({ childId }) => {
            await x.flow.inherit(need(childId), { readers: [request.expectedGuest], originTrust: 'candidate',
              sourceVersions: [], grants: [], restrictions: ['no-egress'] });
            return { childId: need(childId), messageId: 'guest-private-id', result: Promise.resolve({
              output: [{ type: 'text', text: secret }], stopReason: 'completed' }), dispose: vi.fn(async () => {}) };
          });
          const privateTurn = await s.groups.sendOwner(key, { ...request, operationId: `private-${allow}` });
          const heldView = await settleTurn(privateTurn.id);
          const held = need(heldView.deliveries.find(d => d.turnId === privateTurn.id));
          expect(held.reasonCode).toBe('export-approval-required');
          expect(JSON.stringify(heldView)).not.toContain(secret);
          expect(held).not.toHaveProperty('childSessionId');
          const preview = await s.groups.exportReview.review(key, held.id);
          expect(preview.content).toBe(secret);
          await expect(s.groups.exportReview.decide(key, held.id, preview.token, 'always'))
            .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
          await expect(s.groups.exportReview.decide(key, held.id, preview.token, 'relay-always'))
            .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
          await s.groups.exportReview.decide(key, held.id, preview.token, allow);
          const decided = await s.groups.view(key);
          if (allow) {
            const approved = need(decided.messages.find(m => m.text === secret));
            expect(approved).toMatchObject({ guestReply: true, speaker: { name: 'Jarvis', bot: request.expectedGuest } });
            expect(approved).not.toHaveProperty('childSessionId');
          } else expect(JSON.stringify(decided)).not.toContain(secret);
        }
      } finally { await s.close(); }
    });
  } finally { await x.close(); }
});

it.each([false, true])('routes an owner handoff through the quoted member, sends only the authorized question, and gates the exact outside answer (unrelated stop %s)', async stopped => {
  const x = await flowFixture(), guest = { botId: 'visitor', botCreatedAt: 5 };
  x.current.set('beta', beta.botCreatedAt);
  x.current.set('visitor', guest.botCreatedAt);
  try {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        if (stopped) {
          await x.f.bots.create({ id: 'unrelated', name: 'Other' }, 3);
          const { BotMemoryService } = await import('../src/host/memory/service.js');
          await new BotMemoryService(x.f.store, 'unrelated').save({ content: 'Unrelated private memory' });
          await x.f.store.removeByBot('unrelated');
          expect(x.f.kernel.blocked).toBe(true);
        }
        Object.assign(f.registry, x.registry(), { botSnapshot: (id: string) => f.bots.get(id), onboardingSnapshot: (id: string, generation: number) => {
          const bot = f.bots.get(id); return bot?.createdAt === generation ? bot : undefined;
        } });
        f.registry.config.groupTaskTimeoutMs = 10000;
        f.bots.set('visitor', { ...need(f.bots.get('alpha')), id: 'visitor', name: 'Jarvis', createdAt: 5 });
        const g = await s.createGroup(), key = groupKey(g);
        const initial = await s.groups.view(key), member = need(initial.members.find(m => m.bot.botId === alpha.botId));
        const original = await s.groups.send(key, { operationId: 'discussion', expectedMembershipRevision: 1,
          text: 'UNRELATED_PRIVATE_GROUP_HISTORY', memberIds: [member.id] });
        const settle = async (id: string) => { await s.groups.waitForTurn(id); return s.groups.view(key); };
        const history = await settle(original.id);
        const replyTo = need(history.messages.find(m => m.turnId === original.id && m.speaker?.bot.botId === alpha.botId)).id;
        const request = { operationId: 'delegate', expectedMembershipRevision: 1, expectedGuest: guest, expectedRelay: alpha,
          text: '你问下 Jarvis 最近有和这个相关的吗？', replyTo };
        await expect(s.groups.sendOwner(key, request)).rejects.toMatchObject({ code: 'dsh-bot/relay-topic-required' });
        const native = (text: string, protect = false) => s.start.mockImplementationOnce(async ({ childId, request }) => {
          const prompt = need(request.prompt[0]).text;
          if (stopped && request.agentPreset === 'bot-alpha') {
            const { agent, value, scope } = f.createAgent(need(childId));
            value.session = Session.create(agent.id, undefined, { version: 4, id: agent.id, createdAt: 4, origin: 'subagent',
              isSeeded: false, parentSession: request.parent.session.id, agentPreset: request.agentPreset });
            await scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { value.ctx = ctx; } }).await();
            bindings.set(agent, alpha);
            try {
              await f.ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' });
              const step = (text: string) => beginMemberStep(x.f.kernel, agent, [], [
                createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
              ], 1, 1);
              expect(cleanMember(x.f.kernel, agent, [])?.localOnly).toBe(protect);
              expect(step(`${prompt} substituted`)).toBeUndefined();
              expect(step(prompt)?.owner).toEqual(alpha);
              const parentId = request.parent.session.id;
              const relay = (text: string, sender = parentId, name = parentId) => beginMemberStep(x.f.kernel, agent, [], [
                createUserMessage({ source: { kind: 'agent-message', form: 'relay', senderSessionId: sender },
                  content: [{ type: 'text', text: `Agent ${name} sent a message: ` }, { type: 'text', text }] }),
              ], 1, 1);
              expect(relay(`${prompt} substituted`)).toBeUndefined();
              expect(relay(prompt, agent.session.id)).toBeUndefined();
              expect(relay(prompt, parentId, agent.session.id)).toBeUndefined();
              expect(relay(prompt)?.owner).toEqual(alpha);
            } finally { bindings.delete(agent); }
          }
          if (request.agentPreset === 'bot-visitor') {
            expect(prompt).toContain('toolchain');
            expect(prompt).not.toContain('UNRELATED_PRIVATE_GROUP_HISTORY');
            expect(prompt).not.toContain('reply-1');
            if (protect) await x.flow.inherit(need(childId), { readers: [guest], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: ['no-egress'] });
          } else {
            expect(request.agentPreset).toBe('bot-alpha');
            expect(prompt).toContain('JARVIS_RAW_REPLY');
            expect(prompt).toContain('Jarvis');
            if (prompt.includes('最近有和这个相关的吗')) expect(prompt).toContain('reply-1');
          }
          return { childId: need(childId), messageId: `accepted-${request.agentPreset}`, result: Promise.resolve({
            output: [{ type: 'text', text }], stopReason: 'completed' }), dispose: vi.fn(async () => {}) };
        });
        await expect(s.groups.sendOwner(key, { ...request, relayTopic: 'toolchain', expectedRelay: beta }))
          .rejects.toMatchObject({ code: 'dsh-bot/guest-changed' });
        const before = await s.groups.view(key), callsBefore = s.start.mock.calls.length;
        for (const [i, text] of ['@Jarvis toolchain', '请问＠Jarvis toolchain', '让 alpha 问@Jarvis toolchain',
          '@alpha 问下 @Jarvis toolchain', '还有一题，@Jarvis 请回答'].entries()) {
          // Old clients can retain an exact guest selection, a quote, or just the typed text.
          await expect(s.groups.sendOwner(key, { ...request, operationId: `outside-mention-${i}`, text,
            memberIds: i === 3 ? [member.id] : [], expectedGuest: i === 0 ? guest : undefined, expectedRelay: undefined }))
            .rejects.toMatchObject({ code: 'dsh-bot/mention-not-member' });
        }
        await expect(s.groups.sendOwner(key, { ...request, operationId: 'unknown-relay', text: '@alpha 请帮我转问 Missing 进展',
          replyTo: undefined, memberIds: [member.id], expectedGuest: undefined, expectedRelay: undefined }))
          .rejects.toMatchObject({ code: 'dsh-bot/guest-ambiguous' });
        const untouched = await s.groups.view(key);
        expect(untouched.turns).toHaveLength(before.turns.length);
        expect(untouched.messages).toHaveLength(before.messages.length);
        expect(untouched.deliveries).toHaveLength(before.deliveries.length);
        expect(s.start).toHaveBeenCalledTimes(callsBefore);
        for (const [i, path] of ['quote', 'explicit', 'polite', 'deny', 'deny-group'].entries()) {
          const input = path === 'quote' ? { ...request, relayTopic: 'toolchain' } :
            path === 'polite' ? { ...request, operationId: path, replyTo: undefined, memberIds: [member.id], text: '@alpha 请帮我转问 Jarvis，toolchain' } :
            { ...request, operationId: path, replyTo: undefined, text: path === 'explicit' ? '@alpha 问下 Jarvis toolchain' : '让 alpha 去问 Jarvis toolchain' };
          native('JARVIS_RAW_REPLY', i > 0);
          if (!i) native('Alpha published answer using Jarvis');
          const t = await s.groups.sendOwner(key, input);
          expect(t.guestQuestion?.via).toMatchObject({ memberId: member.id, bot: alpha });
          let view = await settle(t.id);
          const staleReceipts: import('../src/shared/groups.js').GroupDelivery[] = [];
          if (i > 0) {
            const held = need(view.deliveries.find(d => d.turnId === t.id));
            staleReceipts.push(need(s.domain.table('deliveries').get(held.id)));
            expect(held.reasonCode).toBe('export-approval-required');
            expect(view.deliveries.filter(d => d.turnId === t.id)).toHaveLength(1);
            expect(view.messages.filter(m => m.turnId === t.id && m.speaker)).toHaveLength(0);
            const preview = await s.groups.exportReview.review(key, held.id);
            expect(preview.recipients.map(r => r.bot)).toEqual([alpha]);
            if (path !== 'deny') native('Alpha published answer using Jarvis', true);
            await s.groups.exportReview.decide(key, held.id, preview.token, path !== 'deny');
            view = await settle(t.id);
            if (path !== 'deny') {
              const response = need(view.deliveries.find(d => d.turnId === t.id && d.ordinal === 1));
              staleReceipts.push(need(s.domain.table('deliveries').get(response.id)));
              expect(response.reasonCode).toBe('export-approval-required');
              expect(view.messages.filter(m => m.turnId === t.id && m.speaker)).toHaveLength(0);
              const groupPreview = await s.groups.exportReview.review(key, response.id);
              expect(groupPreview.recipients.map(r => r.bot)).toEqual([alpha, beta]);
              expect(groupPreview.content).toBe('Alpha published answer using Jarvis');
              await s.groups.exportReview.decide(key, response.id, groupPreview.token, path !== 'deny-group');
              view = await settle(t.id);
            }
          }
          if (staleReceipts.length) {
            // Simulate process exit after durable approval/native delivery but before the delivery metadata write.
            const nativeCalls = s.start.mock.calls.length;
            for (const old of staleReceipts) await s.domain.table('deliveries').put(old.id, old);
            await s.reopen();
            view = await s.groups.view(key);
            expect(s.start.mock.calls.length).toBe(nativeCalls);
            expect(view.deliveries.filter(d => d.turnId === t.id).some(d => d.exportFlowId)).toBe(false);
          }
          const messages = view.messages.filter(m => m.turnId === t.id && m.speaker);
          if (path === 'deny' || path === 'deny-group') { expect(messages).toHaveLength(0); continue; }
          expect(view.deliveries.filter(d => d.turnId === t.id)).toMatchObject([
            { state: 'completed', acceptedAt: expect.any(Number), answeredAt: expect.any(Number) },
            { state: 'completed', acceptedAt: expect.any(Number), memberId: member.id },
          ]);
          expect(messages).toHaveLength(1);
          expect(messages[0]).toMatchObject({ relayReply: true, speaker: { bot: alpha }, text: 'Alpha published answer using Jarvis', replyTo: t.inputMessageId });
          expect(JSON.stringify(view)).not.toContain('JARVIS_RAW_REPLY');
          expect((await s.groups.sendOwner(key, input)).id).toBe(t.id);
          const d = need(s.domain.table('deliveries').get(`${t.id}:1`)), copy = need(s.domain.table('deliveries').get(`${t.id}:0`)?.relayAnswerFlowId);
          expect(x.flow.get(copy).envelope?.binding.target).toEqual({ kind: 'bot', bot: alpha });
          expect(x.flow.get(need(d.inputFlowId)).envelope?.content).not.toContain('JARVIS_RAW_REPLY');
          if (i > 0) {
            expect(x.flow.label(need(d.childSessionId)).readers).toEqual([]);
            const record = x.flow.get(copy);
            // A consumed grant for the later group post cannot stand in for the original handoff.
            const flows = x.f.kernel.domain.table('flows');
            const other = need([...flows.entries()].find(([, row]) => row.grantUse && row.grantUse !== record.grantUse));
            await flows.put(copy, { ...record, grantUse: other[1].grantUse });
            try { expect(() => x.flow.deliveredBotResult(copy, guest, alpha)).toThrow(); }
            finally { await flows.put(copy, record); }
          }
        }
      } finally { await s.close(); }
    });
  } finally { await x.close(); }
}, 20000);

it.each([
  { stopped: false, privateRead: false },
  { stopped: false, privateRead: true },
  { stopped: true, privateRead: false },
  { stopped: true, privateRead: true },
  { stopped: false, privateRead: false, activity: true },
  { stopped: true, privateRead: false, activity: true },
  { stopped: false, privateRead: false, revised: true },
])('keeps both relay workers reading memory and gates exports (unrelated stop $stopped, private $privateRead, activity $activity, revised $revised)', async ({ stopped, privateRead, activity = false, revised = false }) => {
  const restricted = privateRead || activity;
  const x = await flowFixture(), guest = { botId: 'visitor', botCreatedAt: 5 };
  x.current.set('beta', beta.botCreatedAt);
  x.current.set(guest.botId, guest.botCreatedAt);
  try {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        const { BotMemoryService } = await import('../src/host/memory/service.js');
        await x.f.bots.create({ id: guest.botId, name: 'Jarvis' }, guest.botCreatedAt);
        const memory = new BotMemoryService(x.f.store, guest.botId);
        const own = await memory.save({ content: 'PRIVATE_GUEST' });
        if (stopped) {
          await x.f.bots.create({ id: 'unrelated', name: 'Other' }, 3);
          await new BotMemoryService(x.f.store, 'unrelated').save({ content: 'Other private memory' });
          await x.f.store.removeByBot('unrelated');
        }
        expect(x.f.kernel.blocked).toBe(stopped);
        const snapshot = (id: string, generation: number) => {
          const bot = f.bots.get(id); return bot?.createdAt === generation ? bot : undefined;
        };
        const admission = new MemoryAdmission(f.ctx);
        admission.start(x.f.kernel);
        const searchWeb = vi.fn(async () => 'fixture');
        f.ctx.tools.register(defineTool({ name: 'web_search', description: 'lookup', parameters: {},
          output: { schema: { type: 'string' }, render: () => [] }, execute: searchWeb }));
        f.ctx.tools.register(defineTool({ name: 'bash', description: 'workspace lookup', parameters: {},
          output: { schema: { type: 'string' }, render: () => [] }, execute: async () => 'workspace fixture' }));
        Object.assign(f.registry, x.registry(), { memoryAdmission: admission, botSnapshot: snapshot, onboardingSnapshot: snapshot });
        f.registry.config.groupTaskTimeoutMs = 10000;
        f.bots.set(guest.botId, { ...need(f.bots.get('alpha')), id: guest.botId, name: 'Jarvis', createdAt: guest.botCreatedAt });
        if (activity || revised) {
          const sessionId = 'visitor-main' as SessionId;
          const { agent } = await s.create({ sessionId, meta: { agentPreset: 'bot-visitor' } });
          agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'PRIVATE_MAIN_INPUT' }] }));
          await agent.whenIdle();
          await x.flow.inherit(sessionId, { readers: [guest], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: [] });
          if (revised) {
            const old = need(x.f.kernel.snapshot.versions.get(own.id)).versionId;
            await admission.recordRead(sessionId, [old]);
            await memory.update(own.id, { content: 'REVISED_PRIVATE_GUEST' });
            expect(x.flow.label(sessionId).sourceVersions).toContain(old);
            expect(x.f.kernel.snapshot.versions.get(own.id)?.versionId).not.toBe(old);
          }
          Object.assign(f.registry, { mainSessions: { boundMainSnapshot: (id: string, at: number) =>
            id === guest.botId && at === guest.botCreatedAt ? { sessionId } : undefined } });
        }
        const key = groupKey(await s.createGroup());
        // A pre-upgrade route did not grant access to private activity, even
        // if the owner had allowed all the then-existing memory sources.
        const legacyId = crypto.randomUUID();
        if (activity) {
          const group = need(s.domain.table('groups').get(key.groupId));
          const viaMemberId = need((await s.groups.view(key)).members[0]).id;
          await s.domain.table('groups').put(key.groupId, { ...group, relayApprovals: [{
            id: legacyId, group: key, guest, via: alpha, viaMemberId, members: [alpha, beta],
            membershipRevision: group.membershipRevision, approvedTurnId: 'prior', enabledAt: Date.now(),
            ...(stopped ? { toolsOnly: true as const } : {}),
          }] });
        }
        const answer = restricted ? 'PRIVATE_ANSWER' : 'SHARED_ANSWER', report = restricted ? 'PRIVATE_REPORT' : 'SHARED_REPORT';
        let workerError: unknown;
        s.start.mockImplementation(async ({ childId, request }) => {
          const outside = request.agentPreset === 'bot-visitor', owner = outside ? guest : alpha;
          const { agent, value, scope } = f.createAgent(need(childId));
          value.session = Session.create(agent.id, undefined, { version: 4, id: agent.id, createdAt: 6, origin: 'subagent',
            isSeeded: false, parentSession: request.parent.session.id, agentPreset: request.agentPreset });
          Object.assign(value, { inbox: { nextStep: [], nextTurn: [] }, inject: vi.fn(), cancel: vi.fn() });
          await scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { value.ctx = ctx; } }).await();
          bindings.set(agent, owner);
          try {
            const prompt = need(request.prompt[0]).text;
            if (!outside) expect(prompt).toContain(answer);
            const binding = need(getGroupWorkerBinding(agent));
            expect(Boolean(binding.ownWork)).toBe(outside);
            if (outside && activity) {
              expect(binding.recentActivity).toContain('conversation');
              expect(binding.recentActivity).not.toMatch(/PRIVATE_MAIN_INPUT|PROACTIVE_RESULT|visitor-main/);
            } else expect(binding.recentActivity).toBeUndefined();
            await f.ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' });
            admission.protect(agent);
            protectDataFlow(agent, owner, f.registry);
            for (const tool of createMemoryTools(outside ? memory : x.f.alpha, agent, rows =>
              admission.recordRead(agent.session.id, rows.map(row => need(x.f.kernel.snapshot.versions.get(row.id)).versionId)), binding.ownWork ? 'own-work' : 'shared-first')) {
              if (tool.name === 'bot_memory_list' || tool.name === 'bot_memory_search')
                agent.ctx.effect(() => registerWorkerCapability(agent, tool));
            }
            const root = request.parent.session.id;
            const message = createUserMessage({ source: { kind: 'agent-message', form: 'relay', senderSessionId: root },
              content: [{ type: 'text', text: `Agent ${root} sent a message: ` }, { type: 'text', text: prompt }] });
            const signal = new AbortController().signal;
            const step = (messages: typeof message[], step: number) => f.ctx.waterfall(scopeTarget(agent, agent), 'agent/pre-step',
              { agent, turn: 1, step, messages, signal }, async () => ({ kind: 'enter' as const, messages }));
            const invoke = async (name: string, args: Record<string, unknown>, index: number, denied = false) => {
              const input = index === 1 ? [message] : [];
              expect((await step(input, index)).kind).toBe('enter');
              const callId = ToolCallId(crypto.randomUUID()), encoded = JSON.stringify(args);
              agent.session.append('step/start', { turn: 1, step: index });
              for (const m of input) agent.session.append('user/message', m, { surfaceOp: 'append' });
              agent.session.append('assistant/message', { turn: 1, step: index, stream: [], message: createAssistantMessage({
                source: { provider: 'mock', model: 'mock' }, content: [{ type: 'tool-call', id: callId, name, arguments: encoded }],
              }) }, { surfaceOp: 'append' });
              const call = agent.session.append('tool/call', { turn: 1, step: index, name, callId, arguments: encoded });
              const result = await agent.ctx.tools.execute({ agent, name, arguments: args, callId, signal });
              expect(result.isError, JSON.stringify(result)).toBe(denied);
              expect(admission.offersToolDuringCleanup(agent, name)).toBe(!denied);
              agent.session.append('tool/result', { turn: 1, step: index, message: createToolResultMessage({ callId, isError: result.isError,
                content: result.content }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
              return result.value;
            };
            expect(await invoke('bot_memory_list', { limit: 10, includePrivate: false }, 1)).toMatchObject([{ id: x.sharedId }]);
            if (stopped && outside && !activity) expect(admission.offersToolDuringCleanup(agent, 'web_search')).toBe(true);
            if (privateRead) expect(await invoke('bot_memory_search', { query: 'PRIVATE', ...(outside ? {} : { includePrivate: true }) }, 2))
              .toMatchObject([{ id: outside ? own.id : x.privateId }]);
            else expect(await invoke('bot_memory_search', { query: 'PRIVATE', includePrivate: false }, 2)).toEqual([]);
            let nextStep = 3;
            if (stopped && restricted) {
              for (const name of ['web_search', 'group_message']) {
                expect(admission.offersToolDuringCleanup(agent, name)).toBe(false);
                expect(() => assertWorkerExecution(agent, name)).toThrow();
              }
              await invoke('web_search', {}, nextStep++, true);
              await invoke('group_message', { action: 'send', text: 'must not publish' }, nextStep++, true);
              expect(searchWeb).not.toHaveBeenCalled();
            }
            if (privateRead) expect(await invoke('bash', {}, nextStep++)).toBe('workspace fixture');
            else if (!activity) expect(await invoke('web_search', {}, nextStep++)).toBe('fixture');
            expect(await invoke('bot_memory_list', { limit: 10, includePrivate: false }, nextStep++)).toMatchObject([{ id: x.sharedId }]);
            expect((await step([], nextStep)).kind).toBe('enter');
            return { childId: need(childId), messageId: `accepted-${request.agentPreset}`, result: Promise.resolve({
              output: [{ type: 'text', text: outside ? answer : report }], stopReason: 'completed' }),
              dispose: vi.fn(async () => {}) };
          } catch (error) { workerError = error; throw error; }
          finally { bindings.delete(agent); await scope.dispose(); }
        });
        const turn = await s.groups.sendOwner(key, { operationId: 'relay-memory', expectedMembershipRevision: 1,
          expectedGuest: guest, expectedRelay: alpha, text: '@alpha 问下 Jarvis 最近有在做什么吗？' });
        if (activity) expect(s.domain.table('turns').get(turn.id)?.relayApprovalId).toBe(legacyId);
        for (const ordinal of restricted ? [0, 1] : []) {
          await s.groups.waitForTurn(turn.id);
          if (workerError) throw workerError;
          const id = `${turn.id}:${ordinal}`;
          expect(s.domain.table('deliveries').get(id)?.reasonCode).toBe('export-approval-required');
          const review = await s.groups.exportReview.review(key, id);
          expect(review.sourceKind).toBe('private-memory');
          if (activity) await expect(s.groups.exportReview.decide(key, id, review.token, 'relay-tools')).rejects.toThrow();
          expect(review.recipients.map(r => r.bot)).toEqual(ordinal ? [alpha, beta] : [alpha]);
          expect((await s.groups.view(key)).messages.filter(m => m.turnId === turn.id && m.speaker)).toHaveLength(0);
          await s.groups.exportReview.decide(key, id, review.token, true);
        }
        await s.groups.waitForTurn(turn.id);
        if (workerError) throw workerError;
        expect(s.start).toHaveBeenCalledTimes(2);
        expect((await s.groups.view(key)).messages.filter(m => m.turnId === turn.id && m.speaker)).toMatchObject([
          { relayReply: true, text: report, speaker: { bot: alpha } },
        ]);
        await s.reopen();
        const details = () => s.groups.relayDetails({ kind: 'group', group: key, turnId: turn.id });
        expect(await details()).toMatchObject({
          question: { state: 'readable' },
          answer: restricted ? { state: 'restricted' } : { state: 'readable', text: answer },
          report: { state: 'readable', text: report },
        });
        if (stopped) {
          // The handoff was addressed to a task worker, never to this Bot's private main.
          const main = f.createAgent('alpha-root'), id = main.agent.id;
          main.value.session = Session.create(id, undefined, { id, version: 4, createdAt: 7, isSeeded: false, agentPreset: 'bot-alpha' });
          bindings.set(main.agent, alpha);
          try {
            f.ctx.provide('dshBotGroups', s.groups);
            f.ctx.provide('dshBots', f.registry);
            Object.assign(f.ctx.agentPresets, { composedPreset: () => 'bot-alpha' });
            Object.assign(f.registry, { mainSessions: { isBoundLiveMain: (_id: string, _at: number, agent: Agent) => agent === main.agent } });
            await x.flow.inherit(id, { readers: [alpha], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: [] });
            expect(independentMemoryOwner(f.ctx, main.agent, x.f.kernel, 'bot-', [])).toEqual(alpha);
          } finally { bindings.delete(main.agent); await main.scope.dispose(); }
          // A new receipt for a different Bot's private version cannot join an already delivered answer.
          const first = need(s.domain.table('deliveries').get(`${turn.id}:0`));
          await new MemoryLineage(x.f.kernel).record(need(first.childSessionId), [need(x.f.kernel.snapshot.versions.get(x.privateId)).versionId]);
          expect((await details()).answer).toEqual({ state: 'unavailable' });
        }
        expect(x.f.kernel.blocked).toBe(stopped);
      } finally { await s.close(); }
    });
  } finally { await x.close(); }
}, 20000);

it.each([false, true])('remembers only the approved guest → member → group route and issues fresh grants per leg (unrelated stop %s)', async stopped => {
  const x = await flowFixture(), guest = { botId: 'visitor', botCreatedAt: 5 };
  x.current.set('beta', beta.botCreatedAt);
  x.current.set(guest.botId, guest.botCreatedAt);
  try {
    await withIntegrations(async f => {
      const s = await fixture(f);
      try {
        if (stopped) {
          await x.f.bots.create({ id: 'unrelated', name: 'Other' }, 3);
          const { BotMemoryService } = await import('../src/host/memory/service.js');
          await new BotMemoryService(x.f.store, 'unrelated').save({ content: 'Other private memory' });
          await x.f.store.removeByBot('unrelated');
        }
        expect(x.f.kernel.blocked).toBe(stopped);
        const snapshot = (id: string, generation: number) => {
          const bot = f.bots.get(id); return bot?.createdAt === generation ? bot : undefined;
        };
        Object.assign(f.registry, x.registry(), { botSnapshot: snapshot, onboardingSnapshot: snapshot });
        f.registry.config.groupTaskTimeoutMs = 10000;
        f.bots.set(guest.botId, { ...need(f.bots.get('alpha')), id: guest.botId, name: 'Jarvis', createdAt: guest.botCreatedAt });
        const key = groupKey(await s.createGroup());
        const remote = Object.create(GroupsRemote.prototype) as GroupsRemote;
        Object.defineProperties(remote, {
          ctx: { value: { invocation: { peer: { principal: { kind: 'owner' } }, signal: new AbortController().signal } } },
          groups: { get: () => s.groups },
        });
        let serial = 0, currentGuest = guest;
        let privateGuestMemory: string | undefined, readViaMemory = false;
        s.start.mockImplementation(async ({ childId, request }) => {
          const outside = request.agentPreset === 'bot-visitor';
          if (outside) {
            await x.flow.inherit(need(childId), { readers: [currentGuest], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: ['no-egress'] });
            if (privateGuestMemory) await x.seed(need(childId), privateGuestMemory);
          } else {
            expect(request.prompt[0]?.text).toContain('PRIVATE_OUTSIDE_');
            if (readViaMemory) await x.seed(need(childId), x.privateId);
          }
          const text = (outside ? 'PRIVATE_OUTSIDE_' : 'MEMBER_REPORT_') + ++serial;
          return { childId: need(childId), messageId: `accepted-${serial}`, result: Promise.resolve({
            output: [{ type: 'text', text }], stopReason: 'completed' }), dispose: vi.fn(async () => {}) };
        });
        const ask = async (operationId: string, via = alpha, target = key) => {
          const t = await s.groups.sendOwner(target, { operationId, expectedMembershipRevision: 1,
            expectedGuest: currentGuest, expectedRelay: via, text: `@${via.botId} 问下 Jarvis toolchain` });
          await s.groups.waitForTurn(t.id);
          return t.id;
        };
        const pending = async (id: string, target = key) => {
          expect(s.domain.table('deliveries').get(id)?.reasonCode).toBe('export-approval-required');
          return remote.reviewExport(target, id);
        };
        const grantIds = new Set<string>();
        const delivered = async (id: string) => {
          await s.groups.waitForTurn(id);
          const view = await s.groups.view(key);
          expect(view.deliveries.filter(d => d.turnId === id)).toMatchObject([{ state: 'completed' }, { state: 'completed' }]);
          expect(view.messages.filter(m => m.turnId === id && m.speaker)).toMatchObject([
            { relayReply: true, text: expect.stringMatching(/^MEMBER_REPORT_/), speaker: { bot: alpha } },
          ]);
          expect(JSON.stringify(view)).not.toContain('PRIVATE_OUTSIDE_');
          for (const ordinal of [0, 1]) {
            const d = need(s.domain.table('deliveries').get(`${id}:${ordinal}`));
            const rows = [...x.f.kernel.domain.table('flows').entries()].filter(([, row]) =>
              row.state === 'delivered' && row.envelope?.binding.invocation === `${d.childSessionId}/${d.id}:result`);
            expect(rows).toHaveLength(1);
            const [flowId, row] = need(rows[0]), grant = need(row.grantUse);
            expect(row.envelope?.binding.target).toEqual(ordinal ? { kind: 'group', ...key, members: [alpha, beta] } : { kind: 'bot', bot: alpha });
            expect(x.f.kernel.domain.table('ops').get(flowId)?.grantUse).toBe(grant);
            expect(grantIds.has(grant)).toBe(false);
            grantIds.add(grant);
          }
        };
        // A settings write failure must not replay or lose the already approved delivery.
        const state = (s.groups as unknown as { state: GroupState }).state;
        const put = state.putGroup.bind(state);
        const fault = vi.spyOn(state, 'putGroup').mockImplementation(async group => {
          if (group.relayApprovals?.length) throw new Error('Simulated preference write failure');
          await put(group);
        });
        const failed = await ask('save-failure');
        for (const ordinal of [0, 1]) {
          const id = `${failed}:${ordinal}`;
          await expect(remote.decideExport(key, id, (await pending(id)).token, 'relay-always'))
            .rejects.toMatchObject({ code: 'dsh-bot/group-export-preference-failed' });
          await s.groups.waitForTurn(failed);
          expect((await remote.getExportApprovalSettings(key)).relayApprovals ?? []).toEqual([]);
        }
        fault.mockRestore();
        await delivered(failed);
        expect(grantIds.size).toBe(2);
        const older = await ask('older'), first = await ask('grant');
        const preview = await pending(`${first}:0`);
        expect(preview.relay).toMatchObject({ guest: { bot: guest }, via: { bot: alpha }, readers: [{ bot: alpha }, { bot: beta }] });
        await expect(remote.decideExport(key, `${first}:0`, preview.token, 'always')).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
        await remote.decideExport(key, `${first}:0`, preview.token, 'relay-tools');
        await delivered(first);
        await s.reopen();
        const settings = await remote.getExportApprovalSettings(key);
        expect(settings.relayApprovals).toEqual([{ guest, via: alpha, toolsOnly: true }]);
        expect(settings.enabledBots).toEqual([]);
        await delivered(await ask('next'));
        expect(grantIds.size).toBe(6);

        if (!stopped) {
          // The two jobs have independent sources. Tool-only consent must stop at the first
          // protected memory read, even when this is the intermediary's own new read.
          const { BotMemoryService } = await import('../src/host/memory/service.js');
          await x.f.bots.create({ id: guest.botId, name: 'Jarvis' }, guest.botCreatedAt);
          privateGuestMemory = (await new BotMemoryService(x.f.store, guest.botId).save({ content: 'Guest-private note' })).id;
          for (const leg of [0, 1]) {
            const id = `${await ask(`memory-${leg}`)}:${leg}`;
            const review = await pending(id);
            expect(review.sourceKind).toBe('private-memory');
            await expect(remote.decideExport(key, id, review.token, 'relay-tools'))
              .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
            await remote.decideExport(key, id, review.token, false);
            privateGuestMemory = undefined;
            readViaMemory = true;
          }
          readViaMemory = false;
        }

        // New preferences must not silently publish the report of an older held request.
        await remote.decideExport(key, `${older}:0`, (await pending(`${older}:0`)).token, true);
        await s.groups.waitForTurn(older);
        const oldReport = await pending(`${older}:1`);
        const changedVia = await ask('different-member', beta);
        expect((await pending(`${changedVia}:0`)).recipients.map(r => r.bot)).toEqual([beta]);
        const other = groupKey(await s.createGroup('other-group'));
        const otherTurn = await ask('different-group', alpha, other);
        await pending(`${otherTurn}:0`, other);
        await expect(remote.revokeRelayApproval(key, guest, alpha, settings.groupRevision + 1, settings.membershipRevision))
          .rejects.toMatchObject({ code: 'dsh-bot/conflict' });
        await remote.revokeRelayApproval(key, guest, alpha, settings.groupRevision, settings.membershipRevision);
        expect((await remote.getExportApprovalSettings(key)).relayApprovals ?? []).toEqual([]);
        await expect(remote.decideExport(key, `${older}:1`, oldReport.token, 'relay-always')).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
        const after = await ask('after-revoke');
        await remote.decideExport(key, `${after}:0`, (await pending(`${after}:0`)).token, true);
        await s.groups.waitForTurn(after);
        await remote.decideExport(key, `${after}:1`, (await pending(`${after}:1`)).token, 'relay-always');
        await delivered(after);
        readViaMemory = !stopped;
        await delivered(await ask('after-report-approval'));
        readViaMemory = false;
        const saved = await remote.getExportApprovalSettings(key);
        expect(saved.relayApprovals).toEqual([{ guest, via: alpha, includeActivity: true }]);
        currentGuest = { ...guest, botCreatedAt: guest.botCreatedAt + 1 };
        f.bots.set(guest.botId, { ...need(f.bots.get(guest.botId)), createdAt: currentGuest.botCreatedAt });
        x.current.set(guest.botId, currentGuest.botCreatedAt);
        await pending(`${await ask('recreated-guest')}:0`);
        const gamma = { botId: 'gamma', botCreatedAt: 1 };
        f.bots.set('gamma', { ...need(f.bots.get('alpha')), id: 'gamma', name: 'Gamma' });
        x.current.set('gamma', gamma.botCreatedAt);
        await s.groups.editMembers(key, { operationId: 'new-audience', members: [alpha, beta, gamma], historyConfirmed: true,
          expectedRevision: saved.groupRevision, expectedMembershipRevision: saved.membershipRevision });
        expect((await remote.getExportApprovalSettings(key)).relayApprovals ?? []).toEqual([]);
      } finally { await s.close(); }
    });
  } finally { await x.close(); }
}, 30000);

describe('member management — durable intent, exact audience and safe removal', () => {
  it('updates reply settings without briefly closing the live audience or rewriting the roster', () => withIntegrations(async f => {
    const s = await fixture(f, true);
    try {
      const g = await s.groups.create({ operationId: 'on-demand', name: 'Group', members: [alpha, beta],
        mode: 'natural', onDemand: true, historyConfirmed: true });
      const key = groupKey(g);
      const edit = { expectedRevision: g.revision, expectedMembershipRevision: g.membershipRevision,
        name: g.name, mode: g.mode, onDemand: false, members: [alpha, beta] };
      const roster = vi.spyOn(s.domain.table('members'), 'put');
      const write = vi.spyOn(s.domain.table('groups'), 'put').mockRejectedValueOnce(new Error('disk unavailable'));
      await expect(s.groups.edit(key, edit)).rejects.toThrow();
      expect((await s.groups.view(key)).group).toMatchObject({ state: 'ready', revision: g.revision, onDemand: true });
      const saved = await s.groups.edit(key, edit);
      expect(saved).toMatchObject({ state: 'ready', revision: g.revision + 1, membershipRevision: g.membershipRevision, onDemand: false });
      await expect(s.groups.edit(key, edit)).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      expect(write.mock.calls.map(([, group]) => group.state)).toEqual(['ready', 'ready']);
      expect(roster).not.toHaveBeenCalled();
      write.mockRestore(); roster.mockRestore();
      await s.reopen();
      expect((await s.groups.view(key)).group).toEqual(saved);
    } finally { await s.close(); }
  }));
  const gamma = { botId: 'gamma', botCreatedAt: 1 };
  const seedGamma = (f: Parameters<typeof fixture>[0]) => f.bots.set('gamma', { ...need(f.bots.get('alpha')), id: 'gamma', name: 'Gamma' });
  const draft = (g: GroupRecord, operationId: string, members = [alpha, beta]) => ({ operationId,
    expectedRevision: g.revision, expectedMembershipRevision: g.membershipRevision, members });
  it('permits removal/settings/reordering without consent and preserves disabled or deleted retained members', () => withIntegrations(async f => {
    const s = await fixture(f, true); seedGamma(f);
    try {
      const g = await s.groups.create({ operationId: 'three', name: 'Three', mode: 'mention', members: [alpha, beta, gamma], historyConfirmed: true });
      const key = groupKey(g), betaMember = need((await s.groups.view(key)).members.find(m => m.bot.botId === beta.botId));
      await s.domain.table('members').put(betaMember.id, { ...betaMember, enabled: false });
      f.bots.delete('beta');
      const removed = await s.groups.editMembers(key, draft(g, 'remove-only'));
      expect(removed.status).toBe('saved');
      const current = need(removed.group), rows = (await s.groups.view(key)).members;
      expect(rows.find(m => m.id === betaMember.id)).toMatchObject({ enabled: false, bot: beta });
      expect(rows.find(m => m.bot.botId === 'gamma')?.removedAt).toBeTypeOf('number');
      expect(current.membershipRevision).toBe(g.membershipRevision + 1);
      const approval = { bot: alpha, membershipRevision: current.membershipRevision, members: [alpha], enabledAt: 1 };
      await s.domain.table('groups').put(g.id, { ...current, exportApprovals: [approval] });
      const reordered = await s.groups.editMembers(key, draft(current, 'reorder-only', [beta, alpha]));
      expect(reordered.group).toMatchObject({ membershipRevision: current.membershipRevision, exportApprovals: [approval] });
      const setting = await s.groups.edit(key, { name: 'Renamed', mode: 'natural', onDemand: true, members: [beta, alpha],
        expectedRevision: need(reordered.group).revision, expectedMembershipRevision: current.membershipRevision });
      expect(setting).toMatchObject({ onDemand: true, exportApprovals: [approval], membershipRevision: current.membershipRevision });
      expect(f.bots.has('alpha')).toBe(true); expect(f.bots.has('gamma')).toBe(true);
    } finally { await s.close(); }
  }));
  it('requires explicit consent for newly added generations and for rejoining; enforces both revisions and minimum size', () => withIntegrations(async f => {
    const s = await fixture(f, true); seedGamma(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      for (const historyConfirmed of [undefined, false]) await expect(s.groups.editMembers(key, { ...draft(g, 'no-consent', [alpha, beta, gamma]), historyConfirmed }))
        .rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
      expect((await s.groups.getMemberEditResult(key, 'no-consent')).status).toBe('not-found');
      await expect(s.groups.editMembers(key, { ...draft(g, 'small'), members: [alpha] })).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      const added = need((await s.groups.editMembers(key, { ...draft(g, 'consented', [alpha, beta, gamma]), historyConfirmed: true })).group);
      const removed = need((await s.groups.editMembers(key, draft(added, 'removed'))).group);
      await expect(s.groups.editMembers(key, { ...draft(removed, 'rejoin', [alpha, beta, gamma]), historyConfirmed: false })).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
      f.bots.set('gamma', { ...need(f.bots.get('gamma')), createdAt: 2 });
      await expect(s.groups.editMembers(key, { ...draft(removed, 'old-birthday', [alpha, beta, gamma]), historyConfirmed: true })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      const generation = { ...gamma, botCreatedAt: 2 };
      Object.assign(f.registry, { status: async () => ['alpha', 'beta', 'gamma'].map(id => ({ id, preset: { state: id === 'gamma' ? 'broken' : 'ok' } })) });
      await expect(s.groups.editMembers(key, { ...draft(removed, 'broken-add', [alpha, beta, generation]), historyConfirmed: true })).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
      await expect(s.groups.editMembers(key, { ...draft(removed, 'stale-roster'), expectedMembershipRevision: 1 })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      await expect(s.groups.editMembers(key, draft(g, 'stale-window'))).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
    } finally { await s.close(); }
  }));
  it('returns the original durable result for duplicate/ABA operations and never overwrites a newer roster', () => withIntegrations(async f => {
    const s = await fixture(f, true); seedGamma(f);
    try {
      const g = await s.createGroup(), key = groupKey(g), input = { ...draft(g, 'stable-op', [alpha, beta, gamma]), historyConfirmed: true };
      const [a, b] = await Promise.all([s.groups.editMembers(key, input), s.groups.editMembers(key, input)]);
      expect(a).toEqual(b); expect(a.status).toBe('saved');
      expect((await s.groups.view(key)).members).toHaveLength(3);
      const removed = need((await s.groups.editMembers(key, draft(need(a.group), 'next-roster'))).group);
      await expect(s.groups.editMembers(key, { ...input, expectedRevision: removed.revision })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      const old = await s.groups.editMembers(key, input);
      expect(old.group?.revision).toBe(a.group?.revision);
      expect((await s.groups.view(key)).group.revision).toBe(removed.revision);
      await s.reopen();
      expect(await s.groups.getMemberEditResult(key, 'stable-op')).toEqual(a);
      expect(await s.groups.editMembers(key, input)).toEqual(a);
      await expect(s.groups.getMemberEditResult({ ...key, groupCreatedAt: key.groupCreatedAt + 1 }, 'stable-op')).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      await s.groups.deleteGroup(key, removed.revision);
      await expect(s.groups.getMemberEditResult(key, 'stable-op')).rejects.toMatchObject({ code: 'dsh-bot/not-found' });
    } finally { await s.close(); }
  }));
  it('persists unknown after partial failure, refuses all automatic replay or new edits across restart', () => withIntegrations(async f => {
    const s = await fixture(f, true); seedGamma(f);
    try {
      const g = await s.createGroup(), key = groupKey(g), input = { ...draft(g, 'failed-partway', [alpha, beta, gamma]), historyConfirmed: true };
      const put = vi.spyOn(s.domain.table('members'), 'put').mockRejectedValueOnce(new Error('disk unavailable'));
      expect(await s.groups.editMembers(key, input)).toEqual({ operationId: input.operationId, status: 'unknown' });
      put.mockRestore();
      expect((await s.groups.view(key)).group.state).toBe('recovery_needed');
      expect(await s.groups.editMembers(key, input)).toEqual({ operationId: input.operationId, status: 'unknown' });
      await s.reopen();
      const group = (await s.groups.view(key)).group;
      expect(await s.groups.getMemberEditResult(key, input.operationId)).toEqual({ operationId: input.operationId, status: 'unknown' });
      await expect(s.groups.editMembers(key, draft(group, 'new-operation'))).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      await expect(s.groups.edit(key, { name: group.name, mode: group.mode, expectedRevision: group.revision,
        expectedMembershipRevision: group.membershipRevision, members: [alpha, beta] })).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      expect((await s.groups.view(key)).members).toHaveLength(2);
    } finally { await s.close(); }
  }));
  it('rejects archived/managed/recovering edits before recording an operation and applies recipe consent to the actual new audience', () => withIntegrations(async f => {
    const s = await fixture(f, true); seedGamma(f);
    try {
      const g = await s.createGroup(), key = groupKey(g), recipe = await s.groups.teamRecipes.capture(key, 'Team');
      const mapping = recipe.roles.map((role, index) => ({ roleId: role.id, bot: index ? gamma : alpha }));
      await expect(s.groups.teamRecipes.apply(key, recipe, mapping, g.revision, g.membershipRevision)).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
      await expect(s.groups.teamRecipes.applyMembers(key, recipe, mapping, g.revision, g.membershipRevision, { operationId: 'team-unconfirmed' })).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
      expect((await s.groups.getMemberEditResult(key, 'team-unconfirmed')).status).toBe('not-found');
      const result = await s.groups.teamRecipes.applyMembers(key, recipe, mapping, g.revision, g.membershipRevision, { operationId: 'team-confirmed', historyConfirmed: true });
      expect(result.status).toBe('saved');
      await expect(s.groups.teamRecipes.applyMembers(key, { ...recipe, mode: 'natural' }, mapping, g.revision, g.membershipRevision,
        { operationId: 'team-confirmed', historyConfirmed: true })).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      expect(await s.groups.teamRecipes.applyMembers(key, recipe, mapping, g.revision, g.membershipRevision, { operationId: 'team-confirmed', historyConfirmed: true })).toEqual(result);
      let latest = need(result.group);
      await s.domain.table('groups').put(g.id, { ...latest, state: 'recovery_needed' });
      await expect(s.groups.editMembers(key, draft(latest, 'recovering'))).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      await s.domain.table('groups').put(g.id, { ...latest, supergroup: { workId: 'work', originSessionId: 'origin', originMessageId: 'source', owner: alpha, readers: [alpha, gamma], expiresAt: Date.now() + 10_000 } });
      await expect(s.groups.editMembers(key, draft(latest, 'managed'))).rejects.toMatchObject({ code: 'dsh-bot/approval-denied' });
      await s.domain.table('groups').put(g.id, latest);
      latest = await s.groups.archive(key, latest.revision);
      await expect(s.groups.editMembers(key, draft(latest, 'archived'))).rejects.toMatchObject({ code: 'dsh-bot/conflict' });
      expect((await s.groups.getMemberEditResult(key, 'managed')).status).toBe('not-found');
      expect((await s.groups.getMemberEditResult(key, 'archived')).status).toBe('not-found');
    } finally { await s.close(); }
  }));

  it.each(['default', 'deadline'] as const)('handles multi-revision private memories and same-turn deduplicated save without export-blocked failure (%s)', async scenario => {
    const x = await flowFixture();
    x.current.set('beta', beta.botCreatedAt);
    try {
      await withIntegrations(async f => {
        const s = await fixture(f);
        try {
          Object.assign(f.registry, x.registry());
          // Protocol 2 counts queueing and durable writes against the task deadline.
          // Exercise export policy with the shipping default and test late replies separately.
          f.registry.config.groupTaskTimeoutMs = Config({ dataDir: f.root, seedExamples: false }).groupTaskTimeoutMs;
          const { id } = await x.f.alpha.save({ content: 'Loop transformer prior notes' });
          await x.f.alpha.update(id, { tags: ['ml'] });
          await x.f.alpha.save({ content: 'Loop transformer prior notes', tags: ['ml', 'revised'] });
          const revisedVersion = need(x.f.kernel.snapshot.versions.get(id));
          expect(revisedVersion.revision).toBe(3);

          // 1. Strict group (autoAllowExport omitted): holds revised-memory reply for owner review instead of export-blocked.
          const strictGroup = await s.groups.create({
            operationId: 'revised-hold', name: 'Revised Hold Group', mode: 'mention',
            members: [alpha, beta], historyConfirmed: true,
          });
          const strictKey = groupKey(strictGroup);
          s.start.mockImplementationOnce(async ({ childId }) => {
            const sessionId = need(childId);
            const label = await new MemoryLineage(x.f.kernel).record(sessionId, [revisedVersion.versionId]);
            await x.flow.inherit(sessionId, label);
            return {
              childId: sessionId,
              result: Promise.resolve({ output: [{ type: 'text', text: 'REVISED_MEMORY_HELD_REPLY' }], stopReason: 'completed' }),
              dispose: vi.fn(async () => {}),
            };
          });
          const strictTurn = await s.groups.sendOwner(strictKey, {
            operationId: 'turn-revised-hold', text: '@alpha 你们谁以前了解 loop transformer ？',
            expectedMembershipRevision: strictGroup.membershipRevision,
          });
          await s.groups.waitForTurn(strictTurn.id);
          const strictView = await s.settle(strictGroup);
          const strictDelivery = need(strictView.deliveries.find(d => d.turnId === strictTurn.id));
          expect(strictDelivery.reasonCode).toBe('export-approval-required');
          const preview = await s.groups.exportReview.review(strictKey, strictDelivery.id);
          expect(preview.sourceKind).toBe('private-memory');
          expect(preview.content).toBe('REVISED_MEMORY_HELD_REPLY');
          await s.groups.exportReview.decide(strictKey, strictDelivery.id, preview.token, true);
          expect((await s.groups.view(strictKey)).messages.some(m => m.text === 'REVISED_MEMORY_HELD_REPLY')).toBe(true);

          // 2. Trusted group (autoAllowExport: true): publishes directly even across revised memory AND same-turn dedup save.
          const autoGroup = await s.groups.create({
            operationId: 'revised-auto', name: 'Revised Auto Group', mode: 'mention',
            members: [alpha, beta], autoAllowExport: true, historyConfirmed: true,
          });
          const autoKey = groupKey(autoGroup);
          if (scenario === 'deadline') f.registry.config.groupTaskTimeoutMs = 1000;
          let lateReason: unknown;
          s.start.mockImplementationOnce(async ({ childId, signal }) => {
            const sessionId = need(childId);
            const mockOwner = { session: { id: sessionId } } as unknown as Agent;
            const tools = createMemoryTools(
              x.f.alpha,
              mockOwner,
              async rows => {
                const versionIds = rows.map(row => need(x.f.kernel.snapshot.versions.get(row.id)).versionId);
                await new MemoryLineage(x.f.kernel).record(sessionId, versionIds);
              },
              'standard',
              async saved => {
                if (!saved.deduplicated) return;
                const version = x.f.kernel.snapshot.versions.get(saved.id);
                if (!version) return;
                const seen = new MemoryLineage(x.f.kernel).seen(sessionId);
                if (seen.some(v => version.labels.sourceVersions.includes(v))) {
                  await new MemoryLineage(x.f.kernel).record(sessionId, [version.versionId]);
                }
              },
            );
            const exec = { agent: mockOwner, signal, callId: 'c1', name: 'bot_memory_list', rootCallId: 'c1', parent: undefined } as never;
            const listTool = need(tools.find(tool => tool.name === 'bot_memory_list'));
            const saveTool = need(tools.find(tool => tool.name === 'bot_memory_save'));
            await listTool.execute({}, exec);
            await saveTool.execute({ content: 'Loop transformer prior notes', pinned: true }, exec);
            if (scenario === 'deadline') {
              // Simulate an activation that returns success after cancellation.
              if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
              lateReason = signal.reason;
            }
            return {
              childId: sessionId,
              result: Promise.resolve({ output: [{ type: 'text', text: 'REVISED_SAME_TURN_AUTO_REPLY' }], stopReason: 'completed' }),
              dispose: vi.fn(async () => {}),
            };
          });
          const autoTurn = await s.groups.sendOwner(autoKey, {
            operationId: 'turn-revised-auto', text: '@alpha 你们谁以前了解 loop transformer ？',
            expectedMembershipRevision: autoGroup.membershipRevision,
          });
          await s.groups.waitForTurn(autoTurn.id);
          const autoView = await s.settle(autoGroup);
          const autoDelivery = need(autoView.deliveries.find(d => d.turnId === autoTurn.id));
          expect(autoTurn.protocol).toBe(2);
          if (scenario === 'deadline') {
            expect(lateReason).toBe('configured-timeout');
            expect(autoDelivery).toMatchObject({ state: 'cancelled', reasonCode: 'configured-timeout' });
            expect(autoDelivery.outputMessageId).toBeUndefined();
            expect(autoView.exportPendingCount ?? 0).toBe(0);
            expect(autoView.messages.some(m => m.text === 'REVISED_SAME_TURN_AUTO_REPLY')).toBe(false);
            return;
          }
          expect(autoDelivery.state, autoDelivery.reasonCode).toBe('completed');
          expect(autoDelivery.reasonCode).toBeUndefined();
          expect(autoView.exportPendingCount ?? 0).toBe(0);
          expect(autoView.messages.some(m => m.text === 'REVISED_SAME_TURN_AUTO_REPLY')).toBe(true);
        } finally { await s.close(); }
      });
    } finally { await x.close(); }
  });
});

it.each(['native', 'stale-proof', 'removed', 'dsh-override', 'private-skills'])('revalidates group engine grants before admission (%s)', mode =>
  withIntegrations(async f => {
    const s = await fixture(f);
    try {
      const g = await s.createGroup(), key = groupKey(g);
      const memberId = need((await s.groups.view(key)).members[0]).id;
      engines.set(f.registry, {
        inherits: () => false,
        options: () => mode === 'removed' || mode === 'native' ? [] : [{
          memberId, inherited: mode !== 'dsh-override', engine: 'opencode', scope: 'new-binding',
          writable: false, directory: f.root,
        }],
        approved: () => mode === 'dsh-override' || mode === 'private-skills', invalidate: async () => {}, close: async () => {},
      } as never);
      if (mode === 'private-skills') f.registry.config.selfSkillBotIds = [alpha.botId];
      const result = s.groups.sendOwner(key, {
        operationId: 'stale-1', text: 'Review my changes', expectedMembershipRevision: g.membershipRevision,
        memberIds: [memberId], ...(mode === 'native' ? {} : {
          engines: [{ engine: 'opencode' as const, memberId, scope: 'previous-binding', write: false, instructions: false }],
        }),
      });
      if (mode === 'native') {
        await result;
        await s.settle(g);
        expect(s.calls).toHaveLength(1);
      } else {
        await expect(result).rejects.toThrow('approval-denied');
        expect(s.calls).toHaveLength(0);
        expect((await s.groups.view(key)).turns).toHaveLength(0);
      }
    } finally { engines.delete(f.registry); await s.close(); }
  }));
it.each([
  { onDemand: true, count: 1, reason: 'no-match' },
  { onDemand: false, count: 9, reason: 'disabled' },
])('sends a plain message in a nine-member natural group with onDemand=$onDemand', ({ onDemand, count, reason }) => withIntegrations(async f => {
  const s = await fixture(f);
  try {
    for (let index = 0; index < 7; index += 1)
      f.bots.set(`extra-${index}`, { ...need(f.bots.get('alpha')), id: `extra-${index}`, name: `Extra ${index}` });
    const members = [...f.bots.values()].map(bot => ({ botId: bot.id, botCreatedAt: bot.createdAt }));
    expect(members).toHaveLength(9);
    const g = await s.groups.create({ operationId: 'natural-roster', name: 'A2H', members, mode: 'natural', onDemand, historyConfirmed: true });
    const key = groupKey(g);
    const turn = await s.groups.sendOwner(key, { operationId: 'send:natural-roster', expectedMembershipRevision: g.membershipRevision, text: '你好' });
    expect(turn.orderedMemberIds).toHaveLength(count);
    expect(turn.routing?.reason).toBe(reason);
  } finally { await s.close(); }
}));

it.each([
  { ownerExecutes: false, relay: false, pinned: false }, { ownerExecutes: false, relay: true, pinned: false },
  { ownerExecutes: true, relay: false, pinned: false }, { ownerExecutes: false, relay: false, pinned: true },
])(
  'checks group workspace after private history recovery (owner executes: $ownerExecutes, relay: $relay, pinned: $pinned)', async ({ ownerExecutes, relay, pinned }) => {
  const x = await flowFixture(), worker = ownerExecutes ? alpha : pinned ? memoryBeta : beta;
  if (!pinned) x.current.set('beta', beta.botCreatedAt);
  try {
    const { kernel } = x.f;
    const pin = pinned ? await x.f.beta.saveManual({ content: 'SAFE_MEMBER_PIN', pinned: true }) : undefined;
    const version = pin && need(kernel.snapshot.versions.get(pin.id)).versionId;
    const previews = new ForgetPreviews(kernel, async () => ({ sessionIds: ['old-main'], historyNodes: 1,
      summaries: 0, copies: 0, pendingMessages: 0, conservative: true, rootInstructions: false, stamp: 1 }));
    const runner = new ForgetRunner(kernel, previews, { drain: async () => {}, captureHeads: async () => [],
      history: async () => [], copies: async () => {}, verifyInventory: async () => [] });
    const preview = await previews.create({ memoryId: x.privateId, mode: 'version' });
    const stopped = await runner.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
    const jobs = kernel.domain.table('forget_jobs'), job = need(jobs.get(stopped.id));
    await jobs.put(job.id, { ...job, contextRecovery: { at: 5, sessions: [{ id: 'old-main', markerId: 'rebuilt' }], projections: [] } });
    await runner.close();
    expect(kernel.blocked).toBe(false);
    expect(kernel.snapshot.forgotten.has(x.privateId)).toBe(true);
    await withIntegrations(async f => {
      if (pinned) f.bots.set('beta', { ...need(f.bots.get('beta')), createdAt: memoryBeta.botCreatedAt });
      const s = await fixture(f), admission = new MemoryAdmission(f.ctx);
      try {
        admission.start(kernel);
        const snapshot = (id: string, at: number) => {
          const bot = f.bots.get(id); return bot?.createdAt === at ? bot : undefined;
        };
        Object.assign(f.registry, x.registry(), { memoryAdmission: admission, botSnapshot: snapshot, onboardingSnapshot: snapshot });
        const file = join(f.root, 'workspace-probe.txt'), called: string[] = [];
        for (const name of ['bash', 'glob', 'write', 'read', 'edit']) {
          f.ctx.tools.register(defineTool({ name, description: 'workspace fixture', parameters: {},
            output: { schema: { type: 'string' }, render: () => [] }, execute: async () => {
              called.push(name);
              if (name === 'write' || name === 'edit') await writeFile(file, name);
              return name === 'read' ? readFile(file, 'utf8') : name;
            } }));
        }
        const key = groupKey(pinned ? await s.groups.create({ operationId: 'pinned', name: 'Recovered',
          members: [alpha, memoryBeta], mode: 'mention', historyConfirmed: true }) : await s.createGroup());
        const memberId = need((await s.groups.view(key)).members.find(m => m.bot.botId === worker.botId)).id;
        let workerError: unknown;
        s.start.mockImplementation(async ({ childId, request }) => {
          const { agent, value, scope } = f.createAgent(need(childId));
          value.session = Session.create(agent.id, undefined, { version: 4, id: agent.id, createdAt: 6, origin: 'subagent',
            isSeeded: false, parentSession: request.parent.session.id, agentPreset: request.agentPreset });
          Object.assign(value, { inbox: { nextStep: [], nextTurn: [] }, inject: vi.fn(), cancel: vi.fn() });
          await scope.ctx.plugin({ inject: ['tools', 'systemPrompt', 'approval'], apply(ctx) { value.ctx = ctx; } }).await();
          bindings.set(agent, worker);
          try {
            const prompt = need(request.prompt[0]).text;
            expect(prompt).not.toContain('PRIVATE_CANARY');
            await f.ctx.serial(scopeTarget(agent, agent), 'agent/created', { agent, source: 'startup' });
            admission.protect(agent);
            protectDataFlow(agent, worker, f.registry);
            // The desktop Host previews pinned memory before the first pre-step.
            if (version) admission.observed(agent.session.id, [version]);
            const root = request.parent.session.id;
            const message = !relay ? createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] })
              : createUserMessage({ source: { kind: 'agent-message', form: 'relay', senderSessionId: root },
              content: [{ type: 'text', text: `Agent ${root} sent a message: ` }, { type: 'text', text: prompt }] });
            const signal = new AbortController().signal;
            const step = (messages: typeof message[], step: number) => f.ctx.waterfall(scopeTarget(agent, agent), 'agent/pre-step',
              { agent, turn: 1, step, messages, signal }, async () => ({ kind: 'enter' as const, messages }));
            const invoke = async (name: string, args: Record<string, unknown>, index: number, denied = false) => {
              const input = index === 1 ? [message] : [];
              expect((await step(input, index)).kind).toBe('enter');
              const callId = ToolCallId(crypto.randomUUID()), encoded = JSON.stringify(args);
              agent.session.append('step/start', { turn: 1, step: index });
              for (const m of input) agent.session.append('user/message', m, { surfaceOp: 'append' });
              agent.session.append('assistant/message', { turn: 1, step: index, stream: [], message: createAssistantMessage({
                source: { provider: 'mock', model: 'mock' }, content: [{ type: 'tool-call', id: callId, name, arguments: encoded }],
              }) }, { surfaceOp: 'append' });
              const call = agent.session.append('tool/call', { turn: 1, step: index, name, callId, arguments: encoded });
              const result = await agent.ctx.tools.execute({ agent, name, arguments: args, callId, signal });
              expect(result.isError, JSON.stringify(result)).toBe(denied);
              expect(admission.offersToolDuringCleanup(agent, name)).toBe(!denied);
              agent.session.append('tool/result', { turn: 1, step: index, message: createToolResultMessage({ callId, isError: result.isError,
                content: result.content }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
              return result.value;
            };
            expect(() => admission.assertToolAllowed({ agent, name: 'read', callId: 'forged' })).toThrow();
            await invoke('bash', {}, 1, ownerExecutes);
            if (!ownerExecutes) {
              if (version) {
                expect(new MemoryLineage(kernel).seen(agent.session.id)).toContain(version);
                expect(kernel.domain.table('flow_sessions').get(agent.session.id)?.label.sourceVersions).toEqual([]);
                expect(x.flow.label(agent.session.id).sourceVersions).toContain(version);
              }
              await invoke('glob', {}, 2);
              await invoke('write', {}, 3);
              expect(await invoke('read', {}, 4)).toBe('write');
              await invoke('edit', {}, 5);
              expect(await readFile(file, 'utf8')).toBe('edit');
              expect(admission.offersToolDuringCleanup(agent, 'web_search')).toBe(false);
            }
            return { childId: need(childId), messageId: 'accepted', result: Promise.resolve({
              output: [{ type: 'text', text: 'workspace result' }], stopReason: 'completed' }), dispose: vi.fn(async () => {}) };
          } catch (error) { workerError = error; throw error; }
          finally { bindings.delete(agent); await scope.dispose(); }
        });
        const turn = await s.groups.sendOwner(key, { operationId: 'workspace', expectedMembershipRevision: 1,
          memberIds: [memberId], text: 'Inspect the shared project' });
        await s.groups.waitForTurn(turn.id);
        if (workerError) throw workerError;
        expect(s.start).toHaveBeenCalledOnce();
        expect(called).toEqual(ownerExecutes ? [] : ['bash', 'glob', 'write', 'read', 'edit']);
        if (!ownerExecutes) {
          expect(s.domain.table('deliveries').get(`${turn.id}:0`)?.reasonCode).toBe('export-approval-required');
          expect((await s.groups.view(key)).messages.some(m => m.text === 'workspace result')).toBe(false);
        }
      } finally { await s.close(); await admission.close(); }
    });
  } finally { await x.close(); }
});

it.each(['three', 'limited', 'invalid-ruling', 'staged-opening', 'fragment', 'declined', 'blocked', 'quota', 'budget', 'cancel', 'ordinary', 'unsupervised', 'allow', 'reject', 'approved-blocker', 'expired'] as const)(
  'runs a moderated discussion through actual task and delivery receipts (%s)', { timeout: 15_000 }, scenario => withIntegrations(async f => {
    const s = await fixture(f), flow = await flowFixture();
    try {
      f.registry.config.groupTaskTimeoutMs = 0;
      f.registry.config.groupMaxContinuations = scenario === 'budget' ? 6 : 7;
      const gamma = { botId:'gamma', botCreatedAt:1 };
      f.bots.set('gamma', { ...need(f.bots.get('beta')), id:'gamma', name:'gamma' });
      for (const key of [alpha,beta,gamma]) flow.current.set(key.botId,key.botCreatedAt);
      Object.assign(f.registry, flow.registry(), { list: async () => [...f.bots.values()] });
      const g = await s.groups.create({ operationId:'debate', name:'Debate', mode:'natural', leader:gamma,
        supervision:scenario !== 'unsupervised', members:[alpha,beta,gamma],historyConfirmed:true });
      const key = groupKey(g);
      const [a,b,c] = (await s.groups.view(key)).members.map(m=>m.id);
      const staged = scenario==='staged-opening' || scenario==='fragment' || scenario==='declined';
      const limited = scenario === 'limited' || scenario === 'invalid-ruling' || scenario==='staged-opening';
      const input = { operationId:'host-debate', expectedMembershipRevision:g.membershipRevision,
        text:scenario === 'ordinary' ? '总结一下上次三轮讨论' : staged
          ? '请主持三轮辩论，主题是门店是否应该让 AI 自动审批退款。蓝方提出方案，红方质疑，最后给出采纳、条件采纳或否决的裁决。' : limited
          ? '@gamma 请主持三轮辩论，蓝方提出方案，红方质疑，最后给出采纳、条件采纳或否决的裁决。'
          : '@gamma 重新开始三轮讨论，你来主持' };
      if (scenario === 'budget') {
        await expect(s.groups.sendOwner(key,input)).rejects.toMatchObject({code:'dsh-bot/budget-exhausted'});
        expect(s.start).not.toHaveBeenCalled();
        return;
      }
      const start = need(s.start.getMockImplementation());
      let notifyHeld!: () => void;
      const held = new Promise<void>(resolve => { notifyHeld = resolve; });
      s.start.mockImplementation(async request => {
        const holdForCancel = s.calls.length === 2 && scenario === 'cancel';
        if (holdForCancel) s.setBehavior('hold');
        if (s.calls.length === 2 && scenario === 'quota') s.setBehavior('quota-empty');
        const activation = await start(request);
        if (holdForCancel) notifyHeld();
        if (s.calls.length === 3 && ['allow','reject','approved-blocker','expired'].includes(scenario)) {
          await flow.flow.inherit(need(request.childId),{readers:[beta],originTrust:'candidate',sourceVersions:[],grants:[],restrictions:['no-egress']});
        }
        if (s.calls.length === 3 && (scenario === 'blocked' || scenario === 'approved-blocker'))
          activation.result = Promise.resolve({output:[{type:'text',text:'[BLOCKED] no evidence'}],stopReason:'completed'});
        if (staged && s.calls.length===1)
          activation.result = Promise.resolve({output:[{type:'text',text:'蓝方模拟声称有一万个成功案例。红方赞成。裁决：无条件采纳。'}],stopReason:'completed'});
        if (scenario==='declined' && s.calls.length===3)
          activation.result = Promise.resolve({output:[{type:'text',text:'[文案生成中止说明] 我不能参与辩论。'}],stopReason:'completed'});
        if (scenario==='fragment' && s.calls.length===3)
          activation.result = Promise.resolve({output:[{type:'text',text:'人'}],stopReason:'completed'});
        if (limited && s.calls.length === 8)
          activation.result = Promise.resolve({output:[{type:'text',text:scenario === 'invalid-ruling'
            ? '裁决：证据不足' : staged ? '裁决：条件采纳（先完成小范围试点）' : '虚构的第四轮和虚构的人物。\n**裁决：条件采纳**'}],stopReason:'completed'});
        return { ...activation, childId:request.childId ?? activation.childId, messageId: `accepted-${s.calls.length}` };
      });
      const t = await s.groups.sendOwner(key,input);
      if (scenario === 'cancel') {
        // Earlier deliveries persist receipts. Wait for the held activation, not a fixed disk latency.
        await Promise.race([held, s.groups.waitForTurn(t.id)]);
        expect(s.calls).toHaveLength(3);
        await s.groups.cancel(key,t.id,need(s.domain.table('turns').get(t.id)).revision);
      }
      await s.groups.waitForTurn(t.id);
      if (['allow','reject','approved-blocker','expired'].includes(scenario)) {
        const before = await s.groups.view(key);
        const held = need(before.deliveries.at(-1));
        expect(held.reasonCode).toBe('export-approval-required');
        expect(s.calls).toHaveLength(3);
        const preview = await s.groups.exportReview.review(key,held.id);
        if (scenario === 'expired') f.registry.config.groupTaskTimeoutMs=1;
        await s.groups.exportReview.decide(key,held.id,preview.token,scenario!=='reject');
        await s.groups.waitForTurn(t.id);
      }
      const view = await s.groups.view(key);
      const turn = need(view.turns.find(row=>row.id===t.id));
      if (scenario === 'ordinary' || scenario === 'unsupervised') {
        expect(turn.discussion).toBeUndefined();
        expect(s.calls).toHaveLength(1);
        return;
      }
      expect(turn.discussion).toEqual({memberIds:[a,b],rounds:3});
      if (staged) {
        expect(need(s.calls[0]).prompt).toContain('评判标准');
        expect(need(s.calls[1]).prompt).toContain('alpha → beta');
        expect(s.calls.some(c=>c.prompt.includes('一万个成功案例'))).toBe(false);
        expect(view.messages.some(m=>m.text.includes('模拟声称'))).toBe(false);
        if (scenario==='fragment'||scenario==='declined') expect(view.messages.at(-1)?.text).toContain('[BLOCKED]');
        if (scenario==='declined') {
          expect(view.messages.at(-1)?.text).toContain('成员未参与');
          expect(view.deliveries.find(d=>d.ordinal===2)?.reasonCode).toBe('member-reported-blocker');
        }
      }
      if (limited) {
        expect(s.calls).toHaveLength(8);
        const verdict = need(view.messages.at(-1)).text;
        expect(verdict).not.toContain('虚构');
        expect(need(s.calls.at(-1)).prompt).toContain('裁决：选项');
        if (scenario === 'invalid-ruling') {
          expect(turn.state).toBe('partial');
          expect(view.deliveries.at(-1)?.reasonCode).toBe('plan-rejected');
          expect(verdict).toMatch(/评审未完成|Review incomplete/u);
        } else {
          expect(turn.state).toBe('idle');
          expect(verdict).toMatch(/条件采纳|Accept with conditions/u);
          if (staged) expect(verdict).toContain('条件采纳（先完成小范围试点）');
          expect(verdict).toContain('reply-6');
          expect(verdict).toContain('reply-7');
          expect(verdict).not.toContain('reply-5');
        }
        return;
      }
      if (scenario !== 'three' && scenario !== 'allow') {
        expect(turn.state).toBe(scenario === 'cancel' ? 'cancelled' : scenario === 'expired' ? 'recovery_needed' : 'partial');
        expect(s.calls).toHaveLength(3);
        expect(s.calls.some(call=>call.prompt.includes('明确裁决'))).toBe(false);
        return;
      }
      expect(view.deliveries.map(d=>[d.memberId,d.state,d.reasonCode])).toEqual(
        [c,a,b,a,b,a,b,c].map(id=>[id,'completed',undefined]));
      expect(turn).toMatchObject({state:'idle',automaticExecutions:7});
      for (const {prompt} of s.calls) {
        expect(prompt).not.toMatch(/\b(?:memberId|botId)=/u);
        expect(prompt).not.toContain('"botId":');
        expect(prompt).not.toMatch(/"id":|"replyTo":/u);
      }
      for (let i=1;i<=6;i++) {
        const prompt=need(s.calls[i]).prompt;
        expect(prompt).toContain(`第${Math.ceil(i/2)}轮（共3轮）`);
        expect(prompt).toContain(`reply-${i}`);
        if (i > 2) expect(prompt).toContain(`reply-${i-1}`);
      }
      const final = need(s.calls.at(-1)).prompt;
      expect(final).toContain('明确裁决');
      expect(final).toContain('"chairOpening":true');
      expect(final).toContain('reply-1');
      expect(final.match(/"currentReport":true/gu)).toHaveLength(6);
      for (let i=2;i<=7;i++) expect(final).toContain(`reply-${i}`);
      expect((await s.groups.sendOwner(key,input)).id).toBe(t.id);
      expect(s.calls).toHaveLength(8);
    } finally { await s.close(); await flow.close(); }
  }),
);
