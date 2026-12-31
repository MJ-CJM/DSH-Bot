import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session';
import SessionProjections from '@deepseek-ai/dsh-session-projection';
import SessionTitle from '@deepseek-ai/dsh-session-title';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import { describe, expect, it, vi } from 'vitest';
import { MainSessions, mainSessionDomain } from '../src/host/main-session.js';
import * as botContext from '../src/host/bot-context.js';
import * as mainPresence from '../src/host/main-presence.js';
import { BotWorkspacePlacement } from '../src/host/registry/bot-workspace.js';
import { botCreateSchema, botSchema } from '../src/shared/schema.js';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { bindings } from '../src/host/data-flow/agent-binding.js';

function required<T>(value: T | undefined | null): T { if (value == null) throw new Error('Missing fixture value'); return value; }
async function setup() {
  await mkdir('../../.dsh-dev/r05', { recursive: true }); const root = await mkdtemp('../../.dsh-dev/r05/main-');
  const ctx = new Context();
  await ctx.plugin(Storage).await(); await ctx.plugin(storageJson, { root: resolve(root) }).await(); await ctx.plugin(storageDomain, { backend: 'json' }).await();
  await ctx.plugin(SessionProjections).await(); await ctx.plugin(SessionStore).await();
  await ctx.plugin(SessionTitle, { fallbackMaxWords: 10, fallbackMaxBytes: 128, maxTitleBytes: 256 }).await();
  let bot = botSchema.parse({ ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha' }), createdAt: 10, updatedAt: 10, schemaVersion: 1 });
  const rows: Array<{ sessionId: SessionId; updatedAt: number; running: boolean; blank: boolean; agentAvailable: boolean }> = [];
  const add = (id: string, updatedAt: number, extra = {}) => {
    const session = ctx.sessions.create(SessionId(id), { meta: { createdAt: 20, agentPreset: 'bot-alpha', ...extra } });
    rows.push({ sessionId: session.id, updatedAt, running: false, blank: false, agentAvailable: false }); return session;
  };
  const create = vi.fn(async (request?: { sessionId?: SessionId }) => ({ sessionId: add(request?.sessionId ?? `created-${rows.length}`, Date.now(), { createdAt: Math.max(Date.now(), bot.createdAt) }).id }));
  const rename = vi.fn(async ({ sessionId, title }: { sessionId: SessionId; title: string }) => {
    const session = required(ctx.sessions.get(sessionId));
    const accepted = ctx.sessionTitle.rename(session, title); return { title: accepted.title, seq: accepted.eventSeq };
  });
  ctx.provide('agents', { get: () => undefined } as unknown as Context['agents']);
  ctx.provide('agentPresets', { list: async () => [{ id: 'bot-alpha' }] } as unknown as Context['agentPresets']);
  ctx.provide('sessionController', { list: async () => ({ items: rows }), create, rename, inspect: vi.fn(() => { throw new Error('Must not inspect content'); }) } as unknown as Context['sessionController']);
  const flush = vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(true);
  const bots = {
    invalidate: vi.fn(),
    get: async () => structuredClone(bot),
    botSnapshot: (id: string, generation: number) => id === bot.id && generation === bot.createdAt ? bot : undefined,
    config: { presetIdPrefix: 'bot-' },
    ensureBotsWorkspace: async () => ({ workspaceId: 'bots', path: '/bots' }),
    ensureBotWorkspace: async (id: string) => ({ workspaceId: `bot-ws-${id}`, path: `/bots/${id}/home` }),
  };
  let mains = new MainSessions(ctx, bots as unknown as Context['dshBots']); await mains.start();
  const table = required(ctx.storageDomain.get(mainSessionDomain.name)).table('bindings');
  return { ctx, table, add, rows, create, rename, flush, bots, get mains() { return mains; },
    change: (fields: Partial<typeof bot>) => { bot = { ...bot, ...fields }; },
    reopen: async () => { await mains.close(); mains = new MainSessions(ctx, bots as unknown as Context['dshBots']); await mains.start(); },
    close: async () => { await mains.close(); await ctx.fiber.dispose(); await rm(root, { recursive: true, force: true }); } };
}
async function fixture(test: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) { const f = await setup(); try { await test(f); } finally { await f.close(); } }
describe('single main mapping with real JSON store and native title service', () => {
  it('lists history once for unmapped Bots in one directory read and sees later sessions on the next read', async () => fixture(async f => {
    const list = vi.spyOn(f.ctx.sessionController, 'list');
    const read = {};
    const original = f.bots.get;
    Object.assign(f.bots, { get: async (id: string) => ({ ...await original(), id }) });
    f.add('old-beta', 30, { agentPreset: 'bot-beta' });
    f.add('new-beta', 50, { agentPreset: 'bot-beta' });
    f.add('child', 90, { agentPreset: 'bot-alpha', parentSession: 'some-root' });
    await expect(f.mains.find('alpha', read)).resolves.toBeUndefined();
    await expect(f.mains.find('beta', read)).resolves.toEqual({ sessionId: 'new-beta' });
    await expect(f.mains.find('gamma', read)).resolves.toBeUndefined();
    expect(list).toHaveBeenCalledTimes(1);
    f.add('late-alpha', 60);
    await expect(f.mains.find('alpha', {})).resolves.toEqual({ sessionId: 'late-alpha' });
    await expect(f.mains.find('beta', {})).resolves.toEqual({ sessionId: 'new-beta' });
    expect(list).toHaveBeenCalledTimes(2);
    expect(f.create).not.toHaveBeenCalled();
  }));
  it('retries a failed listing without caching partial results or sharing them with an explicit open', async () => fixture(async f => {
    const list = vi.spyOn(f.ctx.sessionController, 'list').mockRejectedValueOnce(new Error('temporary listing failure'));
    const read = {};
    await expect(f.mains.find('alpha', read)).rejects.toThrow('temporary listing failure');
    await expect(f.mains.find('alpha', read)).resolves.toBeUndefined();
    f.add('late-main', 70);
    await expect(f.mains.open('alpha', 10)).resolves.toEqual({ sessionId: 'late-main' });
    expect(list).toHaveBeenCalledTimes(3);
    expect(f.create).not.toHaveBeenCalled();
  }));
  async function workspace(f: Fixture, change = 'working-directory/change') {
    const owner = { botId: 'alpha', botCreatedAt: 10 }, main = await f.mains.open('alpha', 10);
    const session = required(f.ctx.sessions.get(SessionId(main.sessionId)));
    let cwd = '/before';
    let granted: string | undefined;
    const off = vi.fn(() => { granted = undefined; });
    const registerWritableRoot = vi.fn((_: unknown, path: string) => { granted = path; return off; });
    const policy = { mode: 'workspace-write', workspaceRoot: '/before' };
    const resolvePolicy = () => ({ ...policy, additionalWritableRoots: granted ? [granted] : [] });
    const directory = { get: () => cwd, set: (_: Agent, path: string) => {
      if (cwd !== path) session.append(change as 'working-directory/change', { cwd: path });
      cwd = path;
      return cwd;
    } };
    const inbox = { nextTurn: [{ id: 'pending' }] };
    const agent = { session, inbox, ctx: { get: (name: string) => name === 'workingDirectory' ? directory : { registerWritableRoot, resolve: resolvePolicy } },
      runMaintenance: (work: (signal: AbortSignal) => unknown) => work(new AbortController().signal) } as unknown as Agent;
    bindings.set(agent, owner);
    Object.assign(f.bots, { botSnapshot: () => owner });
    vi.spyOn(f.ctx.agents, 'get').mockReturnValue(agent);
    const choose = (from: string, to: string, allow = true) => f.mains.changeWorkingDirectory(agent, owner, from, to, allow);
    const child = (id: string, path = cwd, mode = 'workspace-write', parentSession = session.id) => {
      const childSession = f.add(id, 1, { origin: 'subagent', parentSession, cwd: '/before' });
      const dispose = vi.fn();
      const register = vi.fn(() => dispose);
      const sandbox = { resolve: () => ({ mode, workspaceRoot: '/before' }), registerWritableRoot: register };
      const childAgent = { session: childSession, ctx: { get: (name: string) =>
        name === 'workingDirectory' ? { get: () => path } : name === 'sandboxPolicy' ? sandbox : undefined } } as unknown as Agent;
      return { agent: childAgent, register, dispose };
    };
    const capture = () => f.mains.captureWritableDirectory(agent, owner);
    return { agent, session, owner, choose, directory, inbox, registerWritableRoot, off, policy, child, capture };
  }
  it('grants only the selected live directory, restores it after reopen, and invalidates it on native cd', async () => fixture(async f => {
    const { agent, session, owner, choose, directory, inbox, registerWritableRoot, off } = await workspace(f);
    await expect(choose('/stale', '/unselected')).rejects.toThrow();
    await choose(directory.get(), '/project', false);
    await expect(f.mains.workingDirectoryAccess(agent, owner, '/stale')).rejects.toThrow();
    await expect(f.mains.workingDirectoryAccess(agent, owner, directory.get())).resolves.toBe('needsGrant');
    expect(registerWritableRoot).not.toHaveBeenCalled();
    await choose(directory.get(), '/project');
    await expect(f.mains.workingDirectoryAccess(agent, owner, directory.get())).resolves.toBe('writable');
    expect(registerWritableRoot).toHaveBeenCalledExactlyOnceWith(session, '/project');
    expect(agent.inbox).toEqual(inbox);
    await f.reopen();
    expect(off).toHaveBeenCalledOnce();
    f.mains.restoreWritableDirectory(agent, owner);
    expect(registerWritableRoot).toHaveBeenCalledTimes(2);
    directory.set(agent, '/different'); directory.set(agent, '/project');
    f.mains.restoreWritableDirectory(agent, owner);
    expect(off).toHaveBeenCalledTimes(2); expect(registerWritableRoot).toHaveBeenCalledTimes(2);
    await choose(directory.get(), '/target');
    expect(registerWritableRoot).toHaveBeenLastCalledWith(session, '/target');
  }));
  it('does not grant on selection or revoke unchanged access, and retires the extra grant on a real switch', async () => fixture(async f => {
    const { agent, owner, choose, directory, registerWritableRoot, off } = await workspace(f);
    const access = () => f.mains.workingDirectoryAccess(agent, owner, directory.get());
    await choose('/before', '/project', false);
    await expect(access()).resolves.toBe('needsGrant');
    await choose('/project', '/project', true);
    await choose('/project', '/project', false);
    await expect(access()).resolves.toBe('writable');
    expect(off).not.toHaveBeenCalled();
    await choose('/project', '/before', false);
    expect(off).toHaveBeenCalledOnce();
    await expect(access()).resolves.toBe('writable');
    await choose('/before', '/project', false);
    await f.reopen();
    await expect(access()).resolves.toBe('needsGrant');
    expect(registerWritableRoot).toHaveBeenCalledOnce();
  }));
  it('shares only an explicit additional root and disposes completed children independently', async () => fixture(async f => {
    const { choose, capture, child, session, off } = await workspace(f);
    await choose('/before', '/project', false);
    expect(capture()).toBeUndefined();
    await choose('/project', '/project');
    const grant = required(capture());
    const first = child('writer-1'), second = child('writer-2');
    const finish = grant.attach(first.agent);
    const finishSecond = grant.attach(second.agent);
    expect(first.register).toHaveBeenCalledExactlyOnceWith(first.agent.session, '/project');
    expect(second.register).toHaveBeenCalledExactlyOnceWith(second.agent.session, '/project');
    finish();
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(second.dispose).not.toHaveBeenCalled();
    expect(off).not.toHaveBeenCalled();
    expect(grant.current()).toBe(true);
    f.mains.releaseWritableDirectory(session);
    expect(grant.current()).toBe(false);
    expect(second.dispose).toHaveBeenCalledOnce();
    expect(off).toHaveBeenCalledOnce();
    finishSecond();
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(second.dispose).toHaveBeenCalledOnce();
  }));
  it.each(['working-directory/change', 'workspace-root/change'])('revokes all children on %s and never revives old grants on a round trip', async change => fixture(async f => {
    const { choose, capture, child, directory, agent, owner } = await workspace(f, change);
    await choose('/before', '/project');
    const grant = required(capture()), first = child('writer-1'), second = child('writer-2');
    grant.attach(first.agent);
    grant.attach(second.agent);
    directory.set(agent, '/different');
    expect(first.dispose).toHaveBeenCalledOnce();
    expect(second.dispose).toHaveBeenCalledOnce();
    expect(grant.current()).toBe(false);
    directory.set(agent, '/project');
    f.mains.restoreWritableDirectory(agent, owner);
    expect(capture()).toBeUndefined();
    await choose('/project', '/project');
    expect(required(capture()).current()).toBe(true);
    expect(grant.current()).toBe(false);
    const late = child('late');
    expect(() => grant.attach(late.agent)).toThrow();
    expect(late.register).not.toHaveBeenCalled();
  }));
  it('checks parent ownership, native modes, lineage and child cwd before registration', async () => fixture(async f => {
    const { choose, capture, child, agent, owner, policy } = await workspace(f);
    await choose('/before', '/project');
    expect(f.mains.captureWritableDirectory(agent, { ...owner, botCreatedAt: 9 })).toBeUndefined();
    expect(f.mains.captureWritableDirectory(agent, { ...owner, botId: 'other' })).toBeUndefined();
    const grant = required(capture());
    const reader = child('reader', '/project', 'read-only');
    grant.attach(reader.agent)();
    expect(reader.register).not.toHaveBeenCalled();
    for (const rejected of [
      child('different-cwd', '/unrelated'),
      child('different-parent', '/project', 'workspace-write', SessionId('other')),
    ]) {
      expect(() => grant.attach(rejected.agent)).toThrow();
      expect(rejected.register).not.toHaveBeenCalled();
    }
    bindings.delete(agent);
    expect(capture()).toBeUndefined();
    expect(grant.current()).toBe(false);
    bindings.set(agent, owner);
    policy.mode = 'read-only';
    expect(capture()).toBeUndefined();
    expect(grant.current()).toBe(false);
  }));
  it('preserves an exact saved main through a missing live context without creating a replacement', async () => fixture(async f => {
    const main = await f.mains.open('alpha');
    const live = { session: required(f.ctx.sessions.get(main.sessionId as SessionId)) } as Agent;
    vi.spyOn(f.ctx.agents, 'get').mockReturnValue(live);
    await f.reopen();
    expect(await f.mains.find('alpha')).toEqual(main);
    expect(await f.mains.open('alpha')).toEqual(main);
    expect(bindings.has(live)).toBe(false);
    expect(f.create).toHaveBeenCalledTimes(1);
    bindings.set(live, { botId: 'alpha', botCreatedAt: 9 });
    expect(await f.mains.find('alpha')).toBeUndefined();
    bindings.delete(live);
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockReturnValue({ values: { agentPreset: 'standard' } } as ReturnType<Context['sessionProjections']['snapshot']>);
    expect(await f.mains.find('alpha')).toBeUndefined();
  }));
  it('does not infer ownership of an unmapped live Agent from its preset name', async () => fixture(async f => {
    const session = f.add('unmapped-live', 1);
    vi.spyOn(f.ctx.agents, 'get').mockReturnValue({ session } as Agent);
    expect(await f.mains.find('alpha')).toBeUndefined();
    expect(f.create).not.toHaveBeenCalled();
  }));
  it('migrates the most active eligible session, excludes children/forks/old incarnations, and preserves all others', async () => fixture(async f => {
    const old = f.add('old', 1); const recent = f.add('recent', 5);
    f.add('child', 100, { origin: 'subagent', parentSession: 'recent' });
    f.add('parent-only', 200, { parentSession: 'recent' }); f.add('previous-bot', 300, { createdAt: 1 });
    await f.rename({ sessionId: old.id, title: 'Old title' });
    expect(await f.mains.find('alpha')).toEqual({ sessionId: recent.id });
    expect(f.ctx.sessionTitle.get(recent)).toMatchObject({ title: 'Alpha', source: { kind: 'user' } });
    expect(f.ctx.sessionTitle.get(old)?.title).toBe('Old title'); expect(f.rows).toHaveLength(5); expect(f.create).not.toHaveBeenCalled();
    required(f.rows[0]).updatedAt = 1000;
    await f.reopen(); expect(await f.mains.find('alpha')).toEqual({ sessionId: recent.id });
    expect(f.ctx.sessionController.inspect).not.toHaveBeenCalled();
  }));
  it('opens concurrently only once and persists the mapping across reopen', async () => fixture(async f => {
    expect(await f.mains.find('alpha')).toBeUndefined();
    const [a,b] = await Promise.all([f.mains.open('alpha'), f.mains.open('alpha')]);
    expect(a).toEqual(b); expect(f.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'bot-ws-alpha', agentPreset: 'bot-alpha' });
    await f.reopen(); expect(await f.mains.open('alpha')).toEqual(a); expect(f.create).toHaveBeenCalledTimes(1);
  }));
  it('pins against native automatic fallback, syncs Bot rename and repairs a later title change without looping', async () => fixture(async f => {
    const { sessionId } = await f.mains.open('alpha'); const session = required(f.ctx.sessions.get(sessionId as SessionId));
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Greeting' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
    await Promise.resolve(); expect(f.ctx.sessionTitle.get(session)?.title).toBe('Alpha');
    f.change({ name: 'Renamed' }); await f.mains.find('alpha'); expect(f.ctx.sessionTitle.get(session)?.title).toBe('Renamed');
    const before = f.rename.mock.calls.length;
    const seen = vi.fn(); f.ctx.on('session/event', seen);
    f.ctx.sessionTitle.rename(session, 'he');
    expect(seen).toHaveBeenCalled();
    await vi.waitFor(() => expect(f.ctx.sessionTitle.get(session)?.title).toBe('Renamed'));
    expect(f.rename.mock.calls.length).toBe(before + 1);
    await f.mains.find('alpha'); expect(f.rename.mock.calls.length).toBe(before + 1);
  }));
  it('distinguishes an exact retained main with no current binding from cold or newly loaded Agents', async () => fixture(async f => {
    const main = await f.mains.open('alpha');
    const session = required(f.ctx.sessions.get(SessionId(main.sessionId)));
    const retained = { session } as Agent;
    const get = vi.spyOn(f.ctx.agents, 'get').mockReturnValue(retained);
    const detached = (createdAt = 10, id = main.sessionId) => f.mains.isDetachedMain('alpha', createdAt, id);
    expect(detached()).toBe(false);
    await f.reopen();
    expect(detached()).toBe(true);
    expect(await f.mains.find('alpha')).toEqual(main);
    expect(detached(11)).toBe(false);
    expect(detached(10, 'other')).toBe(false);
    get.mockReturnValue(undefined);
    expect(detached()).toBe(false);
    get.mockReturnValue({ session } as Agent);
    expect(detached()).toBe(false);
    get.mockReturnValue(retained);
    bindings.set(retained, { botId: 'alpha', botCreatedAt: 10 });
    expect(detached()).toBe(false);
    expect(f.create).toHaveBeenCalledTimes(1);
  }));
  it.each([false, true])('keeps a logged user title without rewriting it on reload (retained Agent: %s)', async retained => fixture(async f => {
    const main = await f.mains.open('alpha');
    const session = required(f.ctx.sessions.get(main.sessionId as SessionId));
    if (retained) vi.spyOn(f.ctx.agents, 'get').mockReturnValue({ session } as Agent);
    const before = session.snapshotEvents().length;
    await f.reopen();
    expect(await f.mains.find('alpha')).toEqual(main);
    expect(await f.mains.open('alpha')).toEqual(main);
    expect(f.rename).toHaveBeenCalledTimes(1);
    expect(session.snapshotEvents()).toHaveLength(before);
    f.ctx.sessionTitle.rename(session, 'Different');
    await vi.waitFor(() => expect(f.ctx.sessionTitle.get(session)?.title).toBe('Alpha'));
    expect(f.rename).toHaveBeenCalledTimes(2);
  }));

  it('still pins a matching automatic title as a user title', async () => fixture(async f => {
    const session = f.add('fallback', 70);
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Alpha' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
    await vi.waitFor(() => expect(f.ctx.sessionTitle.get(session)?.title).toBe('Alpha'));
    expect(f.ctx.sessionTitle.get(session)?.source.kind).not.toBe('user');
    expect(await f.mains.find('alpha')).toEqual({ sessionId: session.id });
    expect(f.ctx.sessionTitle.get(session)?.source.kind).toBe('user');
    expect(f.rename).toHaveBeenCalledTimes(1);
  }));

  it('does not resume an already named cold main just to refresh a directory', async () => fixture(async f => {
    const cold = f.add('cold', 50);
    await f.table.put(JSON.stringify(['alpha', 10]), { botId: 'alpha', botCreatedAt: 10, sessionId: cold.id });
    f.ctx.provide('sessionPersistence', { stat: async () => ({ header: cold.header }) } as unknown as Context['sessionPersistence']);
    vi.spyOn(f.ctx.sessions, 'get').mockReturnValue(undefined);
    const projections = vi.fn(async () => ({
      kind: 'sequenced', asOfSeq: 1, values: { agentPreset: 'bot-alpha', title: 'Alpha' },
    }));
    Object.assign(f.ctx.sessionController, { projections });
    expect(await f.mains.find('alpha', {})).toEqual({ sessionId: 'cold' });
    expect(projections).toHaveBeenCalledTimes(1);
    projections.mockResolvedValue({ kind: 'sequenced', asOfSeq: 2, values: { agentPreset: 'standard', title: 'Alpha' } });
    expect(await f.mains.find('alpha', {})).toBeUndefined();
    expect(projections).toHaveBeenCalledTimes(2);
    expect(f.rename).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
    expect(f.ctx.sessionController.inspect).not.toHaveBeenCalled();
  }));
  it('rechecks a saved cold main activated or superseded during a directory lookup', async () => fixture(async f => {
    const cold = f.add('cold-race', 50);
    await f.table.put(JSON.stringify(['alpha', 10]), { botId: 'alpha', botCreatedAt: 10, sessionId: cold.id });
    f.ctx.provide('sessionPersistence', { stat: async () => ({ header: cold.header }) } as unknown as Context['sessionPersistence']);
    const get = vi.spyOn(f.ctx.sessions, 'get').mockReturnValue(undefined);
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockReturnValue({ values: { agentPreset: 'standard' } } as ReturnType<Context['sessionProjections']['snapshot']>);
    let activate = true;
    Object.assign(f.ctx.sessionController, { projections: async () => {
      if (activate) get.mockRestore();
      else f.change({ createdAt: 11 });
      return { kind: 'sequenced', asOfSeq: 1, values: { agentPreset: 'bot-alpha', title: 'Alpha' } };
    } });
    await expect(f.mains.find('alpha', {})).rejects.toMatchObject({ code: 'bot/conflict' });
    activate = false;
    vi.spyOn(f.ctx.sessions, 'get').mockReturnValue(undefined);
    await expect(f.mains.find('alpha', {})).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(f.rename).not.toHaveBeenCalled();
    expect(f.create).not.toHaveBeenCalled();
  }));
  it('uses stat headers for cold migration without requesting session content', async () => fixture(async f => {
    const cold = f.add('cold', 50);
    const stat = vi.fn(async () => ({ header: cold.header }));
    f.ctx.provide('sessionPersistence', { stat } as unknown as Context['sessionPersistence']);
    Object.assign(f.ctx.sessionController, { projections: vi.fn(async () => ({ kind: 'sequenced', asOfSeq: 0, values: { agentPreset: 'bot-alpha' } })) });
    const originalRename = required(f.rename.getMockImplementation());
    const get = vi.spyOn(f.ctx.sessions, 'get').mockReturnValue(undefined);
    f.rename.mockImplementationOnce(async request => { get.mockRestore(); return originalRename(request); });
    expect(await f.mains.find('alpha')).toEqual({ sessionId: 'cold' });
    expect(stat).toHaveBeenCalledExactlyOnceWith('cold'); expect(f.ctx.sessionController.inspect).not.toHaveBeenCalled();
  }));
  it('rejects an exact-generation open before side effects and rechecks after native title persistence', async () => fixture(async f => {
    await expect(f.mains.open('alpha', 9)).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(f.create).not.toHaveBeenCalled(); expect(f.rename).not.toHaveBeenCalled();
    const rename = required(f.rename.getMockImplementation());
    f.rename.mockImplementationOnce(async input => { const result = await rename(input); f.change({ createdAt: 11 }); return result; });
    await expect(f.mains.open('alpha', 10)).rejects.toMatchObject({ code: 'bot/conflict' });
  }));
  it('refuses the wrong effective preset even when an old matching live Bot binding remains', async () => fixture(async f => {
    const main = await f.mains.open('alpha', 10), session = required(f.ctx.sessions.get(main.sessionId as SessionId));
    const live = { session } as Agent; bindings.set(live, { botId: 'alpha', botCreatedAt: 10 });
    vi.spyOn(f.ctx.agents, 'get').mockReturnValue(live);
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockReturnValue({ values: { agentPreset: 'standard' } } as ReturnType<Context['sessionProjections']['snapshot']>);
    try { expect(await f.mains.find('alpha')).toBeUndefined(); }
    finally { bindings.delete(live); }
  }));
  it('refuses a native creation that returned a different effective preset before binding or renaming', async () => fixture(async f => {
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockReturnValue({ values: { agentPreset: 'standard' } } as ReturnType<Context['sessionProjections']['snapshot']>);
    await expect(f.mains.open('alpha', 10)).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(f.mains.boundSessionIds()).toEqual([]); expect(f.rename).not.toHaveBeenCalled();
  }));
  it.each(['other-preset', 'migration-required', 'unavailable'] as const)('does not open a cold main with %s identity', async kind => fixture(async f => {
    const cold = f.add('cold', 50);
    await f.table.put(JSON.stringify(['alpha', 10]), { botId: 'alpha', botCreatedAt: 10, sessionId: cold.id });
    f.ctx.provide('sessionPersistence', { stat: async () => ({ header: cold.header }) } as unknown as Context['sessionPersistence']);
    vi.spyOn(f.ctx.sessions, 'get').mockReturnValue(undefined);
    const projections = vi.fn(async () => kind === 'unavailable' ? null : { kind: kind === 'migration-required' ? 'migration-required' : 'sequenced', values: { agentPreset: 'standard' }, asOfSeq: 0 });
    Object.assign(f.ctx.sessionController, { projections });
    if (kind === 'other-preset') expect(await f.mains.find('alpha')).toBeUndefined();
    else await expect(f.mains.find('alpha')).rejects.toMatchObject({ code: 'bot/unavailable' });
    expect(projections).toHaveBeenCalledOnce(); expect(f.create).not.toHaveBeenCalled(); expect(f.rename).not.toHaveBeenCalled();
  }));
  it('accepts native title normalization once without repeated writes or repair loops', async () => fixture(async f => {
    f.change({ name: 'Multi   space' });
    const main = await f.mains.open('alpha'); await f.mains.find('alpha');
    expect(f.ctx.sessionTitle.get(required(f.ctx.sessions.get(main.sessionId as SessionId)))?.title).toBe('Multi space');
    expect(f.rename).toHaveBeenCalledTimes(1);
  }));
  it('preserves an unavailable saved main until explicit fresh recovery, without promoting hidden old history', async () => fixture(async f => {
    f.add('older-history', 1); f.add('old-main', 2);
    expect(await f.mains.find('alpha')).toEqual({ sessionId: 'old-main' });
    f.ctx.provide('sessionPersistence', { stat: async () => undefined } as unknown as Context['sessionPersistence']);
    const get = f.ctx.sessions.get.bind(f.ctx.sessions);
    vi.spyOn(f.ctx.sessions, 'get').mockImplementation(id => id === 'old-main' ? undefined : get(id));
    expect(await f.mains.find('alpha')).toBeUndefined();
    await expect(f.mains.open('alpha')).rejects.toMatchObject({ code: 'bot/unavailable' });
    await expect(f.mains.open('alpha', 10)).rejects.toMatchObject({ code: 'bot/unavailable' });
    expect(f.create).not.toHaveBeenCalled();
    expect(f.mains.boundSessionId('alpha', 10)).toBe('old-main');
    const replacement = await f.mains.fresh('alpha', 10, 'old-main');
    expect(replacement.sessionId).not.toBe('older-history'); expect(f.create).toHaveBeenCalledTimes(1);
    expect(get('older-history' as SessionId)).toBeDefined();
  }));
  it('does not create a replacement when a saved native main was downgraded to the standard preset', async () => fixture(async f => {
    const main = await f.mains.open('alpha', 10), count = f.create.mock.calls.length;
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockReturnValue({ values: { agentPreset: 'standard' } } as ReturnType<Context['sessionProjections']['snapshot']>);
    await expect(f.mains.open('alpha', 10)).rejects.toMatchObject({ code: 'bot/unavailable' });
    await expect(f.mains.open('alpha')).rejects.toMatchObject({ code: 'bot/unavailable' });
    expect(f.create).toHaveBeenCalledTimes(count);
    expect(f.mains.boundSessionId('alpha', 10)).toBe(main.sessionId);
  }));
  it('restores its exact blank native main from the default preset only on an exact Bot open', async () => fixture(async f => {
    const main = await f.mains.open('alpha', 10);
    const session = required(f.ctx.sessions.get(main.sessionId as SessionId));
    const runMaintenance = <T>(task: (signal: AbortSignal) => Promise<T>) => task(new AbortController().signal);
    const agent = { session, ctx: f.ctx, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, runMaintenance } as unknown as Agent;
    vi.spyOn(f.ctx.agents, 'get').mockReturnValue(agent);
    let preset = 'standard';
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockImplementation(() =>
      ({ values: { agentPreset: preset } }) as ReturnType<Context['sessionProjections']['snapshot']>);
    const select = vi.fn(async (_agent, value: string) => {
      preset = value;
      return value;
    });
    const prepare = vi.fn(async (agent: Agent, owner: { botId: string; botCreatedAt: number }) => { bindings.set(agent, owner); });
    const preparation = vi.spyOn(botContext, 'blankBotPreparation').mockReturnValue(prepare);
    Object.assign(f.ctx.agentPresets, { defaultId: 'standard', select });

    expect(await f.mains.find('alpha')).toBeUndefined();
    await expect(f.mains.open('alpha')).rejects.toMatchObject({ code: 'bot/unavailable' });
    await expect(f.mains.open('alpha', 9)).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(select).not.toHaveBeenCalled();
    try { expect(await f.mains.open('alpha', 10)).toEqual(main); }
    finally { preparation.mockRestore(); }
    expect(select).toHaveBeenCalledExactlyOnceWith(agent, 'bot-alpha');
    expect(prepare).toHaveBeenCalledExactlyOnceWith(agent, { botId: 'alpha', botCreatedAt: 10 });
    expect(f.flush).toHaveBeenLastCalledWith(session);
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.mains.boundSessionIds()).toEqual([main.sessionId]);
  }));
  it.each(['exact', 'id-only', 'pending', 'another', 'started'] as const)(
    'verifies the Bot again after workspace placement changes its preset (%s)', async mode => fixture(async f => {
      let preset = 'bot-alpha';
      vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockImplementation(() =>
        ({ values: { agentPreset: preset } }) as ReturnType<Context['sessionProjections']['snapshot']>);
      const select = vi.fn(async (_agent, value: string) => { preset = value; return value; });
      Object.assign(f.ctx.agentPresets, { defaultId: 'standard', select });
      const prepare = vi.spyOn(botContext, 'blankBotPreparation').mockReturnValue(async (agent, owner) => {
        bindings.set(agent, owner);
      });
      const place = vi.spyOn(BotWorkspacePlacement.prototype, 'place').mockImplementationOnce(async (_bot, id) => {
        const session = required(f.ctx.sessions.get(SessionId(id)));
        if (mode === 'started') session.append('turn/start', { turn: 1 });
        const runMaintenance = <T>(task: (signal: AbortSignal) => Promise<T>) => task(new AbortController().signal);
        const agent = { ctx: f.ctx, session, status: 'idle', runMaintenance,
          inbox: { nextTurn: mode === 'pending' ? [{}] : [], nextStep: [] } } as unknown as Agent;
        vi.spyOn(f.ctx.agents, 'get').mockReturnValue(agent);
        preset = mode === 'another' ? 'another' : 'standard';
      });
      try {
        const opening = f.mains.open('alpha', mode === 'id-only' ? undefined : 10);
        if (mode === 'exact') {
          const opened = await opening;
          expect(opened.sessionId).toBe(required(f.rows[0]).sessionId);
          expect(preset).toBe('bot-alpha');
          expect(select).toHaveBeenCalledOnce();
        } else {
          await expect(opening).rejects.toMatchObject({ code: 'bot/conflict' });
          expect(select).not.toHaveBeenCalled();
        }
        expect(place).toHaveBeenCalledOnce();
        expect(f.create).toHaveBeenCalledOnce();
      } finally {
        place.mockRestore();
        prepare.mockRestore();
      }
    }),
  );
  it.each(['main', 'channel'] as const)(
    'initializes a newly opened template Bot without onboarding only on its first explicit main open (%s)', origin =>
    fixture(async f => {
      const setup = vi.spyOn(mainPresence, 'ensureMainVisible').mockResolvedValue(true);
      const rename = required(f.rename.getMockImplementation());
      f.rename.mockImplementationOnce(async input => {
        const session = required(f.ctx.sessions.get(input.sessionId));
        const agent = { ctx: f.ctx, session, status: 'idle', id: session.id } as unknown as Agent;
        vi.spyOn(f.ctx.agents, 'get').mockReturnValue(agent);
        bindings.set(agent, { botId: 'alpha', botCreatedAt: 10 });
        return rename(input);
      });
      try {
        const opened = await f.mains.open('alpha', 10, origin);
        expect(await f.mains.open('alpha', 10)).toEqual(opened);
        expect(setup).toHaveBeenCalledTimes(origin === 'main' ? 1 : 0);
      } finally { setup.mockRestore(); }
    }),
  );
  it.each(['exact', 'id-only', 'queued input', 'other preset'] as const)(
    'rechecks a native preset switch during the first main rename (%s)', async mode => fixture(async f => {
      let preset = 'bot-alpha';
      const rename = required(f.rename.getMockImplementation());
      f.rename.mockImplementationOnce(async input => {
        const session = required(f.ctx.sessions.get(input.sessionId));
        const runMaintenance = <T>(task: (signal: AbortSignal) => Promise<T>) => task(new AbortController().signal);
        const agent = { ctx: f.ctx, session, status: 'idle', runMaintenance,
          inbox: { nextTurn: mode === 'queued input' ? [{}] : [], nextStep: [] } } as unknown as Agent;
        vi.spyOn(f.ctx.agents, 'get').mockReturnValue(agent);
        preset = mode === 'other preset' ? 'another' : 'standard';
        vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockImplementation(() =>
          ({ values: { agentPreset: preset } }) as ReturnType<Context['sessionProjections']['snapshot']>);
        return rename(input);
      });
      const select = vi.fn(async (_agent, value: string) => { preset = value; return value; });
      Object.assign(f.ctx.agentPresets, { defaultId: 'standard', select });
      const prepare = vi.spyOn(botContext, 'blankBotPreparation').mockReturnValue(async (agent, owner) => {
        bindings.set(agent, owner);
      });
      try {
        const open = f.mains.open('alpha', mode === 'id-only' ? undefined : 10);
        if (mode === 'exact') {
          expect((await open).sessionId).toEqual(required(f.rows[0]).sessionId);
          expect(select).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'bot-alpha');
        } else {
          await expect(open).rejects.toMatchObject({ code: 'bot/conflict' });
          expect(select).not.toHaveBeenCalled();
        }
        expect(f.create).toHaveBeenCalledOnce();
        expect(f.mains.boundSessionIds()).toEqual([required(f.rows[0]).sessionId]);
      } finally { prepare.mockRestore(); }
    }),
  );
  it.each(['business history', 'queued input', 'other Bot preset', 'retired live Bot generation'] as const)(
    'keeps an unavailable main untouched with %s', async cause => fixture(async f => {
      const main = await f.mains.open('alpha', 10);
      const session = required(f.ctx.sessions.get(main.sessionId as SessionId));
      const pending = createUserMessage({ content: [{ type: 'text', text: 'Pending input' }], source: { kind: 'user' } });
      const agent = { session, status: 'idle', inbox: { nextTurn: cause === 'queued input' ? [pending] : [], nextStep: [] } } as unknown as Agent;
      if (cause === 'business history') session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Existing input' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
      if (cause === 'retired live Bot generation') bindings.set(agent, { botId: 'alpha', botCreatedAt: 9 });
      vi.spyOn(f.ctx.agents, 'get').mockReturnValue(agent);
      const preset = cause === 'other Bot preset' ? 'bot-beta' : 'standard';
      const select = vi.fn();
      Object.assign(f.ctx.agentPresets, { defaultId: preset, select });
      vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockReturnValue({ values: { agentPreset: preset } } as ReturnType<Context['sessionProjections']['snapshot']>);

      await expect(f.mains.open('alpha', 10)).rejects.toMatchObject({ code: 'bot/unavailable' });
      botsWorkspace(f, { listed: [main.sessionId] });
      await expect(f.mains.resolveWorkspaceBlank({ botId: 'alpha', botCreatedAt: 10, sessionId: main.sessionId }))
        .rejects.toMatchObject({ code: 'bot/unavailable' });
      expect(select).not.toHaveBeenCalled();
      expect(f.create).toHaveBeenCalledOnce();
      expect(f.mains.boundSessionIds()).toEqual([main.sessionId]);
    }));
  it('keeps failed recovery unavailable even when native rollback does not restore the default', async () => fixture(async f => {
    const main = await f.mains.open('alpha', 10);
    const session = required(f.ctx.sessions.get(main.sessionId as SessionId));
    const runMaintenance = <T>(task: (signal: AbortSignal) => Promise<T>) => task(new AbortController().signal);
    const agent = { session, ctx: f.ctx, status: 'idle', inbox: { nextTurn: [], nextStep: [] }, runMaintenance } as unknown as Agent;
    vi.spyOn(f.ctx.agents, 'get').mockReturnValue(agent);
    let preset = 'standard';
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockImplementation(() =>
      ({ values: { agentPreset: preset } }) as ReturnType<Context['sessionProjections']['snapshot']>);
    const select = vi.fn(async (_agent, value: string) => {
      if (value === 'standard') throw new Error('Native rollback failed');
      preset = value;
      return value;
    });
    const preparation = vi.spyOn(botContext, 'blankBotPreparation').mockReturnValue(async () => { throw new Error('Setup failed'); });
    Object.assign(f.ctx.agentPresets, { defaultId: 'standard', select });
    try {
      await expect(f.mains.open('alpha', 10)).rejects.toMatchObject({ code: 'bot/unavailable' });
      expect(preset).toBe('bot-alpha');
      expect(await f.mains.find('alpha')).toBeUndefined();
      await expect(f.mains.open('alpha', 10)).rejects.toMatchObject({ code: 'bot/unavailable' });
    } finally { preparation.mockRestore(); }
    expect(select.mock.calls.map(([, value]) => value)).toEqual(['bot-alpha', 'standard']);
    expect(f.create).toHaveBeenCalledOnce();
    expect(f.mains.boundSessionIds()).toEqual([main.sessionId]);
  }));
  it('never reuses the mapping when the same Bot id is recreated', async () => fixture(async f => {
    const previous = await f.mains.open('alpha');
    f.change({ createdAt: Date.now() + 100 });
    const replacement = await f.mains.open('alpha');
    expect(replacement.sessionId).not.toBe(previous.sessionId); expect(f.rows).toHaveLength(2);
  }));
});

describe('explicit fresh native main recovery', () => {
  it('creates and binds a blank native main while retaining the old native history and binding across reopen', async () => fixture(async f => {
    const old = await f.mains.open('alpha'), session = required(f.ctx.sessions.get(old.sessionId as SessionId));
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'Old user history' }], source: { kind: 'user' } }), { surfaceOp: 'append' });
    const before = JSON.stringify(session.snapshotEvents());
    const fresh = await f.mains.fresh('alpha', 10, old.sessionId);
    expect(fresh.sessionId).not.toBe(old.sessionId);
    expect(JSON.stringify(session.snapshotEvents())).toBe(before);
    expect(f.ctx.sessions.get(old.sessionId as SessionId)).toBe(session);
    expect(required(f.ctx.sessions.get(fresh.sessionId as SessionId)).snapshotEvents().some(e => e.type === 'user/message')).toBe(false);
    expect(f.bots.invalidate).toHaveBeenCalledOnce();
    await f.reopen(); expect(await f.mains.open('alpha')).toEqual(fresh);
  }));
  it('serializes concurrent clicks and rejects stale main/generation before creating another session', async () => fixture(async f => {
    const old = await f.mains.open('alpha');
    const results = await Promise.allSettled([f.mains.fresh('alpha', 10, old.sessionId), f.mains.fresh('alpha', 10, old.sessionId)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    const count = f.create.mock.calls.length;
    await expect(f.mains.fresh('alpha', 9, old.sessionId)).rejects.toMatchObject({ code: 'bot/conflict' });
    await expect(f.mains.fresh('alpha', 10, null)).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(f.create).toHaveBeenCalledTimes(count);
  }));
  it('leaves the old main bound when native header flush fails and keeps the unbound new session', async () => fixture(async f => {
    const old = await f.mains.open('alpha'); f.flush.mockResolvedValueOnce(false);
    await expect(f.mains.fresh('alpha', 10, old.sessionId)).rejects.toMatchObject({ code: 'bot/unavailable' });
    expect(await f.mains.find('alpha')).toEqual(old); expect(f.rows).toHaveLength(2);
    expect(f.bots.invalidate).not.toHaveBeenCalled();
  }));
  it('does not override a changed Bot generation or another main binding during native creation', async () => fixture(async f => {
    const old = await f.mains.open('alpha'), original = required(f.create.getMockImplementation());
    f.create.mockImplementationOnce(async () => { const result = await original(); f.change({ createdAt: 30 }); return result; });
    await expect(f.mains.fresh('alpha', 10, old.sessionId)).rejects.toMatchObject({ code: 'bot/conflict' });
    f.change({ createdAt: 10 });
    const other = f.add('other-main', Date.now());
    f.create.mockImplementationOnce(async () => { const result = await original();
      await f.table.put(JSON.stringify(['alpha', 10]), { botId: 'alpha', botCreatedAt: 10, sessionId: other.id }); return result; });
    await expect(f.mains.fresh('alpha', 10, old.sessionId)).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(await f.mains.find('alpha')).toEqual({ sessionId: other.id });
    expect(f.ctx.sessions.get(old.sessionId as SessionId)).toBeDefined();
  }));
  it('refuses native reuse of a different session address without replacing the old binding', async () => fixture(async f => {
    const old = await f.mains.open('alpha'); f.create.mockResolvedValueOnce({ sessionId: old.sessionId as SessionId });
    await expect(f.mains.fresh('alpha', 10, old.sessionId)).rejects.toMatchObject({ code: 'bot/conflict' });
    expect(await f.mains.find('alpha')).toEqual(old); expect(f.bots.invalidate).not.toHaveBeenCalled();
  }));
  it('can explicitly start with no saved binding without adopting legacy history', async () => fixture(async f => {
    const legacy = f.add('legacy', 1);
    const fresh = await f.mains.fresh('alpha', 10, null);
    expect(fresh.sessionId).not.toBe(legacy.id); expect(f.rows).toHaveLength(2);
    expect(await f.mains.find('alpha')).toEqual(fresh);
  }));
});

// Desktop 2026-12-03: a main created while its Bot model was unavailable stayed out of the Bots workspace.
type Fixture = Awaited<ReturnType<typeof setup>>;
function botsWorkspace(f: Fixture, { createdAt = 15, listed = [] as readonly string[] } = {}) {
  const workspace = { id: 'bots', path: '/bots', createdAt: new Date(createdAt).toISOString(), sessionIds: [...listed],
    attachSession: vi.fn(async (id: string) => { workspace.sessionIds.push(id); }) };
  f.ctx.provide('workspaceRegistry', { list: () => [workspace], archivedSessionIds: [], get: (id: string) => id === 'bots' ? workspace : undefined } as unknown as Context['workspaceRegistry']);
  return workspace;
}
describe('Bot main placement in the shared Bots workspace', () => {
  it('refuses an unavailable Bot model before native creation, so no unlisted session is left', async () => fixture(async f => {
    f.ctx.provide('llm', { listProviders: () => [{ id: 'local' }], listModels: async () => [{ id: 'chat' }] } as unknown as Context['llm']);
    f.change({ model: { provider: 'gone', model: 'chat' } });
    await expect(f.mains.open('alpha')).rejects.toMatchObject({ code: 'bot/preset-failed',
      message: "Bot 'alpha' model 'gone/chat' is unavailable: Provider 'gone' is unavailable" });
    f.change({ model: { provider: 'local', model: 'other' } });
    await expect(f.mains.fresh('alpha', 10, null)).rejects.toMatchObject({ code: 'bot/preset-failed',
      message: "Bot 'alpha' model 'local/other' is unavailable: Model 'other' is not advertised by provider 'local'" });
    expect(f.create).not.toHaveBeenCalled(); expect(f.rows).toHaveLength(0); expect(f.mains.boundSessionIds()).toEqual([]);
    f.change({ model: { provider: 'local', model: 'chat' } });
    expect(await f.mains.open('alpha')).toEqual({ sessionId: 'created-0' }); expect(f.create).toHaveBeenCalledOnce();
  }));
  it('attaches an adopted main that no workspace lists', async () => fixture(async f => {
    const workspace = botsWorkspace(f), orphan = f.add('orphan', 5, { cwd: '/bots' });
    expect(await f.mains.open('alpha')).toEqual({ sessionId: orphan.id });
    expect(workspace.attachSession).toHaveBeenCalledExactlyOnceWith(orphan.id); expect(f.create).not.toHaveBeenCalled();
    await f.mains.open('alpha'); expect(workspace.attachSession).toHaveBeenCalledOnce();
  }));
  it('repairs an unlisted bound main on open only, once per process, without blocking the open', async () => fixture(async f => {
    const workspace = botsWorkspace(f), main = f.add('bound', 5, { cwd: '/bots' });
    await f.table.put(JSON.stringify(['alpha', 10]), { botId: 'alpha', botCreatedAt: 10, sessionId: main.id });
    expect(await f.mains.find('alpha')).toEqual({ sessionId: main.id }); expect(workspace.attachSession).not.toHaveBeenCalled();
    workspace.attachSession.mockRejectedValueOnce(new Error('cwd no longer resolves'));
    expect(await f.mains.open('alpha')).toEqual({ sessionId: main.id });
    await f.mains.open('alpha'); expect(workspace.attachSession).toHaveBeenCalledOnce(); expect(workspace.sessionIds).toEqual([]);
    await f.reopen(); await f.mains.open('alpha');
    expect(workspace.attachSession).toHaveBeenCalledTimes(2); expect(workspace.sessionIds).toEqual([main.id]);
  }));
  it.each([
    ['predates the Bots workspace', { createdAt: 25 }, '/bots'],
    ['lives in another directory', {}, '/old-private-home'],
    ['is already listed', { listed: ['main'] }, '/bots'],
  ] as const)('leaves a main that %s where it is', async (_case, options, cwd) => fixture(async f => {
    const workspace = botsWorkspace(f, options), main = f.add('main', 5, { cwd });
    expect(await f.mains.open('alpha')).toEqual({ sessionId: main.id });
    expect(workspace.attachSession).not.toHaveBeenCalled();
  }));
});

describe('ordinary workspace New reused a blank Bot main (#90)', () => {
  async function reusedMain(f: Fixture) {
    const session = f.add('bound-main', 20, { cwd: '/workspace' });
    const target = { botId: 'alpha', botCreatedAt: 10, sessionId: session.id };
    await f.table.put(JSON.stringify(['alpha', 10]), target);
    const workspace = botsWorkspace(f, { listed: [session.id] });
    workspace.id = 'selected-workspace';
    let preset = 'standard';
    const agent = { session, ctx: f.ctx, status: 'idle', inbox: { nextTurn: [], nextStep: [] },
      runMaintenance: (task: (signal: AbortSignal) => Promise<boolean>) => task(new AbortController().signal) } as unknown as Agent;
    vi.spyOn(f.ctx.agents, 'get').mockImplementation(id => id === session.id ? agent : undefined);
    vi.spyOn(f.ctx.sessionProjections, 'snapshot').mockImplementation(() =>
      ({ values: { agentPreset: preset } }) as ReturnType<Context['sessionProjections']['snapshot']>);
    const select = vi.fn(async (_agent: Agent, value: string) => { preset = value; return value; });
    Object.assign(f.ctx.agentPresets, { defaultId: preset, select });
    const prepare = vi.spyOn(botContext, 'blankBotPreparation').mockReturnValue(async (restored, owner) => {
      bindings.set(restored, owner);
    });
    f.create.mockImplementation(async () => ({ sessionId: f.add('ordinary', 30, { agentPreset: 'standard' }).id, agentPreset: 'standard' }));
    return { target, workspace, select, prepare };
  }

  it('restores the Bot identity and gives concurrent New requests one separate ordinary conversation in the selected workspace', async () => fixture(async f => {
    const { target, select, prepare } = await reusedMain(f);
    try {
      const result = await Promise.all([f.mains.resolveWorkspaceBlank(target), f.mains.resolveWorkspaceBlank(target)]);
      expect(result).toEqual([{ sessionId: 'ordinary' }, { sessionId: 'ordinary' }]);
      expect(f.create).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'selected-workspace' });
      expect(select.mock.calls.map(([, id]) => id)).toEqual(['bot-alpha']);
      expect(f.mains.boundSessionIds()).toEqual([target.sessionId]);
      expect(f.ctx.sessions.get(SessionId('ordinary'))?.header?.agentPreset).toBe('standard');
      // A stale unavailable projection may have triggered the guard on an already healthy main.
      expect(await f.mains.resolveWorkspaceBlank(target)).toEqual({ sessionId: target.sessionId });
      expect(f.create).toHaveBeenCalledOnce();
    } finally { prepare.mockRestore(); }
  }));

  it('keeps a failed ordinary creation retryable on the same original binding', async () => fixture(async f => {
    const { target, select, prepare } = await reusedMain(f);
    try {
      f.create.mockRejectedValueOnce(new Error('Native creation failed'));
      await expect(f.mains.resolveWorkspaceBlank(target)).rejects.toMatchObject({ code: 'bot/unavailable' });
      expect(select.mock.calls.map(([, id]) => id)).toEqual(['bot-alpha', 'standard']);
      expect(await f.mains.resolveWorkspaceBlank(target)).toEqual({ sessionId: 'ordinary' });
      expect(f.mains.boundSessionIds()).toEqual([target.sessionId]);
    } finally { prepare.mockRestore(); }
  }));

  it('rejects a stale Bot, a different binding, an archived main or a missing workspace membership before changing the preset', async () => fixture(async f => {
    const { target, workspace, select, prepare } = await reusedMain(f);
    try {
      for (const stale of [{ ...target, botCreatedAt: 9 }, { ...target, sessionId: 'different' }])
        await expect(f.mains.resolveWorkspaceBlank(stale)).rejects.toMatchObject({ code: 'bot/conflict' });
      Object.assign(f.ctx.workspaceRegistry, { archivedSessionIds: [target.sessionId] });
      await expect(f.mains.resolveWorkspaceBlank(target)).rejects.toMatchObject({ code: 'bot/unavailable' });
      Object.assign(f.ctx.workspaceRegistry, { archivedSessionIds: [] });
      workspace.sessionIds.length = 0;
      await expect(f.mains.resolveWorkspaceBlank(target)).rejects.toMatchObject({ code: 'bot/unavailable' });
      expect(select).not.toHaveBeenCalled();
      expect(f.create).not.toHaveBeenCalled();
    } finally { prepare.mockRestore(); }
  }));
});
