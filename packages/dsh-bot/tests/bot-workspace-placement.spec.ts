import type { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import type { DshBotRegistry } from '../src/host/registry.js';
import { BotWorkspacePlacement } from '../src/host/registry/bot-workspace.js';
import type { BotRecord } from '../src/shared/schema.js';
import { syncCommand, transcriptPreset } from '../src/shared/channel-chat.js';

type Event = { type: string; seq: number; data: { id?: string; [key: string]: unknown } };
const environment = (id = 'own-env'): Event => ({ type: 'environment/change', seq: 0, data: { id } });

function required<T>(value: T | undefined) {
  if (!value) throw new Error('Missing fixture entry');
  return value;
}

function fixture(cold = false) {
  const root = '/data/bots', home = `${root}/one/home`;
  const bot = { id: 'one', createdAt: 110, name: 'One' } as BotRecord;
  const bindings = [{ botId: 'one', botCreatedAt: 110, sessionId: 'main' }];
  const history = new Map<string, Event[]>([['main', []], ['blank', []]]);
  const header = (id: string) => ({ id, cwd: home, createdAt: 140, agentPreset: id === 'main' ? 'p/one' : 'standard' });
  const headers = new Map(['main', 'blank'].map(id => [id, header(id)]));
  const calls: string[] = [];
  const append = (id: string, event: Event) => {
    calls.push(`record/${id}`);
    history.get(id)?.push(event);
  };
  const session = (id: string) => ({
    header: headers.get(id), snapshotEvents: () => history.get(id),
    append: (type: string, data: Event['data']) => append(id, { type, data, seq: history.get(id)?.length ?? -1 }),
  });
  const persistence = {
    open: vi.fn(async (id: string, access: string) => ({
      id,
      header: headers.get(id), read: async () => ({ events: history.get(id) }),
      append: async (events: Event[]) => {
        expect(access).toBe('write');
        for (const event of events) append(id, event);
      },
      flush: async () => { calls.push(`durable/${id}`); },
      close: async () => { calls.push(`closed/${access}`); },
    })),
  };
  const workspace = (id: string, title: string, sessionIds: string[]) => ({
    id, title, sessionIds, defaultEnvironmentId: `${id}-env`,
    detachSession: vi.fn(async (sid: string) => {
      calls.push(`detach/${sid}`);
      const pos = sessionIds.indexOf(sid);
      if (pos !== -1) sessionIds.splice(pos, 1);
    }),
    attachSession: vi.fn(async (sid: string) => {
      calls.push(`attach/${id}/${sid}`);
      if (!sessionIds.includes(sid)) sessionIds.unshift(sid);
    }),
  });
  const source = workspace('own', 'One', ['main']);
  const target = workspace('shared', 'Bots', ['legacy']);
  const workspaces = new Map([source, target].map(row => [row.id, row]));
  const directories = new Map([['own-env', home], ['shared-env', root]]);
  const resources = [{ kind: 'dir', path: home }];
  const registry = {
    get: (id: string) => workspaces.get(id),
    list: () => [...workspaces.values()],
    resolveBySession: (id: string) => [...workspaces.values()].find(w => w.sessionIds.includes(id)),
    environments: {
      get: () => ({ resources }),
      mainDirectory: (id: string) => directories.get(id),
    },
    archivedSessionIds: [] as string[], pinnedSessionIds: [] as string[],
    delete: vi.fn(async (id: string) => {
      expect(id).toBe(source.id);
      expect(source.sessionIds).toEqual([]);
      calls.push('unregister');
      return workspaces.delete(id);
    }),
  };
  const journal = new Map<string, unknown>();
  const table = {
    get: (key: string) => journal.get(key),
    put: vi.fn(async (key: string, value: unknown) => {
      calls.push('intent');
      journal.set(key, structuredClone(value));
    }),
    delete: async (key: string) => journal.delete(key),
  };
  const close = vi.fn();
  const store = { open: vi.fn(async () => ({ table: () => table, close })) };
  const sessions = {
    get: (id: string) => cold ? undefined : session(id),
    flush: vi.fn(async ({ header }: { header: { id: string } }) => {
      calls.push(`durable/${header.id}`);
      return true;
    }),
  };
  const agents = new Map<string, { status: string }>();
  const services = { workspaceRegistry: registry, sessionPersistence: persistence };
  const ctx = {
    sessionController: {}, sessionPersistence: persistence,
    sessions, agents, agentPresets: { defaultId: 'standard' }, storageDomain: store,
    get: (name: keyof typeof services) => services[name], logger: { warn: vi.fn() },
  };
  const bots = {
    config: { presetIdPrefix: 'p/' }, botSnapshot: vi.fn(() => bot),
    existingBotDirectories: vi.fn(async () => ({ root, home })),
    ensureBotsWorkspace: vi.fn(async () => ({ workspaceId: target.id })),
  };
  const eligible = vi.fn(async () => true);
  const create = () => new BotWorkspacePlacement(
    ctx as unknown as Context, bots as unknown as DshBotRegistry, () => [...bindings], eligible,
  );
  const run = async () => {
    const placement = create();
    await placement.start();
    await placement.close();
  };
  return {
    root, home, bot, bindings, history, headers, calls, persistence, source, target, workspaces, workspace,
    directories, resources, registry, table, journal, store, close, sessions, agents, bots, eligible, create, run,
  };
}

function legacyFixture(cold = true) {
  const f = fixture(cold);
  const id = `fs-chat-${'d'.repeat(48)}`;
  const key = 'a'.repeat(64);
  const marker = {
    source: { kind: 'dsh-bot-feishu', form: 'notice', summary: 'Feishu', key },
    content: [{ type: 'text', text: 'Feishu' }],
  };
  f.source.sessionIds.unshift(id, 'blank');
  f.registry.archivedSessionIds.push(id);
  f.headers.set(id, { ...required(f.headers.get('main')), id, agentPreset: transcriptPreset });
  f.history.set('main', [environment(), {
    type: 'command/done', seq: 1, data: { kind: 'success', text: `${syncCommand}:${key}` },
  }]);
  f.history.set('blank', [{ type: 'session/end-seed', seq: 0, data: {} }]);
  f.history.set(id, [
    environment(),
    { type: 'agent/inbox/spliced', seq: 1, data: { inserted: [marker] } },
    { type: 'user/message', seq: 2, data: marker },
  ]);
  return { ...f, id };
}

describe('direct native Bot workspace membership', () => {
  it.each([true, false])('retains a mirrored read-only archive and its environment (cold %s)', async (cold) => {
    const f = legacyFixture(cold);
    const before = structuredClone(f.history.get(f.id));
    await f.run();
    await f.run();
    expect(f.target.sessionIds).toEqual([f.id, 'blank', 'main', 'legacy']);
    expect(f.registry.archivedSessionIds).toEqual([f.id]);
    expect(f.history.get(f.id)).toEqual(before);
    expect(f.history.get('blank')?.at(-1)).toMatchObject({ ...environment(), seq: 1 });
    expect(f.journal.size).toBe(0);
    expect(f.registry.delete).toHaveBeenCalledOnce();
  });

  const unsafe: Record<string, (f: ReturnType<typeof legacyFixture>) => void> = {
    'missing main marker': f => { f.history.set('main', [environment()]); },
    'failed main marker': f => { required(f.history.get('main')?.[1]).data.kind = 'error'; },
    'non-marker input': f => { required(f.history.get(f.id)?.[2]).data.content = [{ type: 'text', text: 'mine' }]; },
    'unrelated inbox': f => { required(f.history.get(f.id)?.[1]).data.inserted = [{ source: { kind: 'user' } }]; },
    'tool call': f => { f.history.get(f.id)?.push({ type: 'tool/call', seq: 3, data: {} }); },
    'missing private environment': f => { f.history.get(f.id)?.shift(); },
    'unarchived transcript': f => { f.registry.archivedSessionIds.length = 0; },
    'another preset': f => { required(f.headers.get(f.id)).agentPreset = 'standard'; },
  };
  it.each(Object.entries(unsafe))('keeps legacy registration on %s', async (_reason, change) => {
    const f = legacyFixture();
    change(f);
    const before = structuredClone(f.history);
    await f.run();
    expect(f.source.sessionIds).toEqual([f.id, 'blank', 'main']);
    expect(f.history).toEqual(before);
    expect(f.registry.delete).not.toHaveBeenCalled();
  });

  it('puts a new main directly under Bots only after its actual private environment is durable', async () => {
    const f = fixture();
    const entry = f.bindings.splice(0);
    const placement = f.create();
    await placement.start();
    f.bindings.push(...entry);
    await placement.place(f.bot, 'main');
    await placement.place(f.bot, 'main');
    await placement.close();
    expect(f.history.get('main')).toEqual([environment()]);
    expect(f.target.sessionIds).toEqual(['main', 'legacy']);
    expect(f.calls).toEqual(['record/main', 'durable/main', 'intent', 'detach/main', 'attach/shared/main', 'unregister']);
    expect(f.journal.size).toBe(0);
    expect(f.registry.delete).toHaveBeenCalledOnce();
    expect(f.close).toHaveBeenCalledOnce();
    expect(f.persistence.open).not.toHaveBeenCalled();
  });

  it.each([false, true])('can restore the same transferred main once on explicit open (cold: %s)', async cold => {
    const f = fixture(cold);
    const placement = f.create();
    await placement.start();
    await f.target.detachSession('main');
    const history = structuredClone(f.history);
    f.calls.length = 0;
    await placement.place(f.bot, 'main');
    expect(f.target.sessionIds).toEqual(['legacy']);
    await placement.rejoin(f.bot, 'main');
    expect(f.target.sessionIds).toEqual(['main', 'legacy']);
    expect(f.history).toEqual(history);
    expect(f.calls).toEqual([...(cold ? ['closed/read'] : []), 'attach/shared/main']);
    await f.target.detachSession('main');
    await placement.rejoin(f.bot, 'main');
    expect(f.target.sessionIds).toEqual(['legacy']);
    expect(f.bots.ensureBotsWorkspace).toHaveBeenCalledOnce();
    await placement.close();
  });

  const refusedRejoin: Record<string, (f: ReturnType<typeof fixture>) => void> = {
    'another owner': f => { f.workspaces.set('project', f.workspace('project', 'Mine', ['main'])); },
    'archived': f => { f.registry.archivedSessionIds.push('main'); },
    'replacement Bot': f => { f.bot.createdAt++; },
    'replaced main': f => { f.bindings.length = 0; },
    'active turn': f => { f.agents.set('main', { status: 'running' }); },
    'missing environment': f => { f.history.set('main', []); },
    'changed environment': f => { f.history.set('main', [environment('another-env')]); },
    'removed Bots workspace': f => { f.workspaces.delete('shared'); },
    'changed Bots directory': f => { f.directories.set('shared-env', '/elsewhere'); },
    'registered private workspace': f => { f.workspaces.set('own', f.source); },
    'ambiguous Bot root': f => {
      f.workspaces.set('other', f.workspace('other', 'Other', []));
      f.directories.set('other-env', f.root);
    },
  };
  it.each(Object.entries(refusedRejoin))('does not reattach a transferred main on %s', async (_reason, change) => {
    const f = fixture();
    const placement = f.create();
    await placement.start();
    await f.target.detachSession('main');
    change(f);
    const history = structuredClone(f.history);
    f.calls.length = 0;
    await placement.rejoin(f.bot, 'main');
    expect(f.calls).toEqual([]);
    expect(f.history).toEqual(history);
    expect(f.target.sessionIds).toEqual(['legacy']);
    await placement.close();
  });

  it('keeps cold transcripts, native blank and manual order without starting an Agent', async () => {
    const f = fixture(true);
    f.source.sessionIds.push('blank');
    f.history.set('main', [environment(), { type: 'user/message', data: {}, seq: 1 }]);
    f.history.set('blank', [{ type: 'approval/policy', data: {}, seq: 0 }]);
    await f.run();
    await f.run();
    expect(f.target.sessionIds).toEqual(['main', 'blank', 'legacy']);
    expect(f.history.get('main')).toHaveLength(2);
    expect(f.history.get('blank')?.at(-1)).toMatchObject({ ...environment(), seq: 1 });
    expect(f.persistence.open.mock.calls.filter(([, mode]) => mode === 'write')).toEqual([['blank', 'write']]);
    expect(f.calls.indexOf('closed/write')).toBeLessThan(f.calls.indexOf('detach/blank'));
    expect(f.journal.size).toBe(0);
    expect(f.close).toHaveBeenCalledTimes(2);
  });

  it('keeps an already recorded environment without a second write or a new ID', async () => {
    const f = fixture(true);
    f.history.set('main', [environment()]);
    await f.run();
    expect(f.persistence.open.mock.calls).toEqual([['main', 'read']]);
    expect(f.history.get('main')).toEqual([environment()]);
    expect(f.target.sessionIds).toEqual(['main', 'legacy']);
  });

  it('does nothing on a legacy host that couples workspace and cwd', async () => {
    const f = fixture();
    Reflect.deleteProperty(f.registry, 'environments');
    await f.run();
    expect(f.store.open).not.toHaveBeenCalled();
    expect(f.source.sessionIds).toEqual(['main']);
    expect(f.calls).toEqual([]);
  });

  const guards: Record<string, (f: ReturnType<typeof fixture>) => void> = {
    'custom project': f => { f.bot.defaultCwd = '/user/project'; },
    'different source title': f => { f.source.title = 'User project'; },
    'ambiguous binding': f => { f.bindings.push({ botId: 'other', botCreatedAt: 120, sessionId: 'main' }); },
    'stale generation': f => { required(f.bindings[0]).botCreatedAt++; },
    'different preset': f => { required(f.headers.get('main')).agentPreset = 'standard'; },
    'moved session': f => { required(f.headers.get('main')).cwd = '/elsewhere'; },
    'changed identity': f => { f.eligible.mockResolvedValue(false); },
    'ambiguous root': f => {
      f.workspaces.set('copy', f.workspace('copy', 'Other', []));
      f.directories.set('copy-env', f.root);
    },
    'extra directory': f => { f.resources.push({ kind: 'dir', path: '/user/project' }); },
    'detached by user': f => { f.source.sessionIds.length = 0; },
    'archived': f => { f.registry.archivedSessionIds.push('main'); },
    'running agent': f => { f.agents.set('main', { status: 'running' }); },
    'unfinished cold turn': f => { f.history.set('main', [{ type: 'turn/start', data: {}, seq: 0 }]); },
    'changed environment': f => { f.history.set('main', [environment('different-env')]); },
    'shared workspace with ordinary conversation': f => {
      f.source.sessionIds.push('blank');
      f.history.set('blank', [{ type: 'user/message', seq: 0, data: {} }]);
    },
    'pinned standard session': f => { f.source.sessionIds.push('blank'); f.registry.pinnedSessionIds.push('blank'); },
    'environment main directory mismatch': f => { f.directories.set('own-env', '/other'); },
    'invalid target': f => { f.directories.set('shared-env', '/another'); },
  };
  it.each(Object.entries(guards))('preserves %s', async (_case, change) => {
    const f = fixture();
    change(f);
    const before = structuredClone(f.source.sessionIds);
    await f.run();
    expect(f.source.sessionIds).toEqual(before);
    expect(f.target.sessionIds).toEqual(['legacy']);
    expect(f.registry.delete).not.toHaveBeenCalled();
    expect(f.calls).toEqual([]);
  });

  it('leaves a private workspace intact if environment persistence fails', async () => {
    const f = fixture();
    f.sessions.flush.mockResolvedValue(false);
    await f.run();
    expect(f.source.sessionIds).toEqual(['main']);
    expect(f.source.detachSession).not.toHaveBeenCalled();
    expect(f.table.put).not.toHaveBeenCalled();
  });

  it('never appends after a competing environment choice', async () => {
    const f = fixture(true);
    const original = required(f.persistence.open.getMockImplementation());
    f.persistence.open.mockImplementation(async (id, access) => {
      if (access === 'write') f.history.set(id, [environment('user-chosen')]);
      return original(id, access);
    });
    await f.run();
    expect(f.calls).toEqual(['closed/read', 'closed/write']);
    expect(f.history.get('main')).toEqual([environment('user-chosen')]);
    expect(f.source.sessionIds).toEqual(['main']);
  });

  it('leaves the session with the original owner if its writer lease is unavailable', async () => {
    const f = fixture(true);
    const original = required(f.persistence.open.getMockImplementation());
    f.persistence.open.mockImplementation(async (id, access) => {
      if (access === 'write') throw new Error('writer busy');
      return original(id, access);
    });
    await f.run();
    expect(f.calls).toEqual(['closed/read']);
    expect(f.history.get('main')).toEqual([]);
    expect(f.source.sessionIds).toEqual(['main']);
  });

  it('requires a durable intent before detaching', async () => {
    const f = fixture();
    f.table.put.mockRejectedValueOnce(new Error('cannot save'));
    await f.run();
    expect(f.source.detachSession).not.toHaveBeenCalled();
    expect(f.source.sessionIds).toEqual(['main']);
  });

  it('restores a failed attachment and completes the move on restart', async () => {
    const f = fixture();
    f.target.attachSession.mockRejectedValueOnce(new Error('conflict'));
    await f.run();
    expect(f.source.sessionIds).toEqual(['main']);
    expect(f.journal.size).toBe(1);
    await f.run();
    expect(f.target.sessionIds).toEqual(['main', 'legacy']);
    expect(f.journal.size).toBe(0);
    expect(f.history.get('main')).toEqual([environment()]);
  });

  it('repairs only a journaled interruption between detach and attach', async () => {
    const f = fixture(true);
    f.target.attachSession.mockRejectedValueOnce(new Error('interrupted'));
    f.source.attachSession.mockRejectedValueOnce(new Error('interrupted'));
    await f.run();
    expect(f.source.sessionIds).toEqual([]);
    expect(f.target.sessionIds).toEqual(['legacy']);
    expect(f.journal.get('main')).toMatchObject({ moving: 'main', source: 'own', target: 'shared' });
    await f.run();
    expect(f.target.sessionIds).toEqual(['main', 'legacy']);
    expect(f.journal.size).toBe(0);
  });

  it('keeps a concurrent user move and leaves the original registration alone', async () => {
    const f = fixture();
    const other = f.workspace('third', 'Personal', []);
    f.workspaces.set('third', other);
    f.source.detachSession.mockImplementationOnce(async id => {
      f.source.sessionIds.splice(0);
      other.sessionIds.push(id);
    });
    await f.run();
    await f.run();
    expect(other.sessionIds).toEqual(['main']);
    expect(f.target.sessionIds).toEqual(['legacy']);
    expect(f.source.sessionIds).toEqual([]);
    expect(f.registry.delete).not.toHaveBeenCalled();
  });

  it('never unregisters a newly populated folder', async () => {
    const f = fixture();
    f.target.attachSession.mockImplementationOnce(async id => {
      f.target.sessionIds.push(id);
      f.source.sessionIds.push('another');
    });
    await f.run();
    await f.run();
    expect(f.registry.delete).not.toHaveBeenCalled();
    expect(f.source.sessionIds).toEqual(['another']);
  });

  it('retries empty-folder cleanup after an interruption without reattaching any chat', async () => {
    const f = fixture();
    f.registry.delete.mockRejectedValueOnce(new Error('interrupted'));
    await f.run();
    expect(f.journal.size).toBe(1);
    await f.run();
    expect(f.target.attachSession).toHaveBeenCalledOnce();
    expect(f.registry.delete).toHaveBeenCalledTimes(2);
    expect(f.journal.size).toBe(0);
  });
});
