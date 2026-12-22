import type { Context } from '@deepseek-ai/cordis';
import type { TableValueOf } from '@deepseek-ai/dsh-storage-domain';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { retiredShard } from '../src/host/memory/shards.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { inspectSessionFile, moveSessionFile, wasSessionMoved } from '../src/host/registry/native-session-files.js';
import { NativeSessionRemoval, sessionRemovalDomain } from '../src/host/registry/native-session-removal.js';
import type { BotKey } from '../src/shared/identity.js';
import { botCreateSchema, botSchema } from '../src/shared/schema.js';

vi.mock('@deepseek-ai/dsh-home-paths', () => ({ resolveDshHome: () => '/fixture/dsh' }));
vi.mock('../src/host/memory/shards.js', () => ({ retiredShard: vi.fn() }));
vi.mock('../src/host/registry/native-session-files.js', () => ({
  inspectSessionFile: vi.fn(), moveSessionFile: vi.fn(), wasSessionMoved: vi.fn(),
}));

type Ticket = TableValueOf<typeof sessionRemovalDomain, 'tickets'>;
const id = 'session-22222222-3333-4444-8555-666666666666';
const bot = botSchema.parse({ ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha' }), createdAt: 10, updatedAt: 15, schemaVersion: 1 });
const owner = { botId: bot.id, botCreatedAt: bot.createdAt };
const preset = 'bot-alpha';
const digest = 'a'.repeat(64);
const prepared: Ticket = {
  ...owner, sessionId: id, sessionCreatedAt: 20, preset, fingerprint: digest,
  status: 'prepared', wasArchived: false, wasPinned: true,
};

// The table survives service restarts. Use the production schema for each durable write.
async function fixture() {
  const events: string[] = [];
  const rows = new Map<string, Ticket>();
  const table = {
    entries: () => rows.entries(),
    get: (key: string) => rows.get(key),
    put: vi.fn(async (key: string, row: Ticket) => {
      rows.set(key, sessionRemovalDomain.tables.tickets.valueSchema.parse(row));
      events.push(row.status);
    }),
    delete: vi.fn(async (key: string) => { rows.delete(key); }),
  };
  const domain = {
    table: (name: string) => {
      if (name !== 'tickets') throw new Error('Unexpected table');
      return table;
    },
    close: vi.fn(async () => {}),
  };
  const state = {
    linked: true, exists: true, retired: false, hot: false, archived: false, pinned: true,
    source: true, moved: false, fingerprint: digest,
    agent: undefined as { status: string; inbox: { nextStep: string[]; nextTurn: string[] } } | undefined,
    header: { id, createdAt: 20, agentPreset: preset, isSeeded: false, delegationDepth: 0 },
  };
  const inspect = vi.mocked(inspectSessionFile).mockReset().mockImplementation(async () => state.fingerprint);
  const move = vi.mocked(moveSessionFile).mockReset().mockImplementation(async (_home, _id, _snapshot, fingerprint) => {
    if (fingerprint !== state.fingerprint) throw new Error('Log changed');
    events.push('move');
    state.source = false;
    state.moved = true;
  });
  const moved = vi.mocked(wasSessionMoved).mockReset().mockImplementation(async () => state.moved);
  vi.mocked(retiredShard).mockReset().mockImplementation((_kernel, key) =>
    state.retired && key.botId === owner.botId && key.botCreatedAt === owner.botCreatedAt);
  const snapshot = { header: state.header, revision: 'opaque', sizeBytes: 512 };
  const stat = vi.fn(async () => state.source ? snapshot : undefined);
  const lock = { close: vi.fn(async () => { events.push('unlock'); }) };
  const open = vi.fn(async () => { events.push('lock'); return lock; });
  const workspaces: Array<{ sessionIds: string[]; detachSession: (sid: string) => Promise<void> }> = [];
  const ws = {
    list: () => workspaces,
    get archivedSessionIds() { return state.archived ? [id] : []; },
    get pinnedSessionIds() { return state.pinned ? [id] : []; },
    archiveSession: vi.fn(async () => { events.push('archive'); state.archived = true; state.pinned = false; }),
    unarchiveSession: vi.fn(async () => { state.archived = false; }),
    pinSession: vi.fn(async () => { state.pinned = true; }),
  };
  const ctx = {
    emit: vi.fn(),
    storageDomain: { open: vi.fn(async () => domain) },
    sessionPersistence: { stat, open },
    sessions: { get: () => state.hot ? { id, header: state.header } : undefined, flush: vi.fn(async () => true) },
    agents: { get: () => state.agent },
    workspaceRegistry: ws,
    logger: { warn: vi.fn() },
  };
  const bots = {
    config: { presetIdPrefix: 'bot-' }, memoryKernel: {},
    botSnapshot: (key: string, at: number) => state.exists && key === bot.id && at === bot.createdAt ? bot : undefined,
  };
  const binding = vi.fn((key: BotKey) => state.linked && key.botId === bot.id && key.botCreatedAt === bot.createdAt ? id : undefined);
  const eligible = vi.fn(async () => true);
  const commit = vi.fn(async () => { events.push('commit'); state.exists = false; state.retired = true; });
  const create = () => new NativeSessionRemoval(ctx as unknown as Context, bots as unknown as DshBotRegistry, binding, eligible);
  let service = create();
  await service.start();
  onTestFinished(async () => { await service.close(); });
  async function restart() {
    await service.close();
    service = create();
    await service.start();
  }
  return { state, events, rows, table, domain, ctx, ws, workspaces, stat, open, lock, snapshot, binding, eligible, commit,
    inspect, move, moved, run: () => service.run(bot, commit), removed: () => service.isRemoved(id),
    release: (sid: string) => service.retryReleased(sid), restart };
}

describe('Bot removal with an exact native main session', () => {
  it('notifies the native list only after cold recovery and never repeats a completed removal', async () => {
    const f = await fixture();
    f.state.hot = true;
    await expect(f.run()).resolves.toBe(false);
    expect(f.ctx.emit).not.toHaveBeenCalled();
    f.state.hot = false;
    await f.restart();
    expect(f.ctx.emit).toHaveBeenCalledExactlyOnceWith('api-session/removed', id);
    expect(f.ctx.emit).toHaveBeenCalledAfter(f.ws.unarchiveSession);
    expect(f.ctx.emit).toHaveBeenCalledAfter(f.table.put);
    await f.restart();
    expect(f.ctx.emit).toHaveBeenCalledOnce();
  });
  it('does not announce removal while the backend still reports a session after the move', async () => {
    const f = await fixture();
    f.move.mockImplementationOnce(async () => { f.state.moved = true; });
    await expect(f.run()).resolves.toBe(true);
    expect(f.removed()).toBe(false);
    expect(f.ctx.emit).not.toHaveBeenCalled();
    expect(f.ws.unarchiveSession).not.toHaveBeenCalled();
  });
  it('journals admission before commit, moves under a write lease, then records completion exactly once', async () => {
    const f = await fixture();
    expect(f.ctx.storageDomain.open).toHaveBeenCalledWith(expect.objectContaining({ name: 'dsh_bot_session_removal' }));
    await expect(f.run()).resolves.toBe(false);
    expect(f.binding).toHaveBeenCalledWith(owner);
    expect(f.eligible).toHaveBeenCalledWith(id, bot);
    expect(f.ws.archiveSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.table.put.mock.calls[0]).toEqual([id, prepared]);
    expect(f.events).toEqual(['prepared', 'archive', 'commit', 'committed', 'lock', 'move', 'unlock', 'removed']);
    expect(f.open).toHaveBeenCalledExactlyOnceWith(id, 'write');
    expect(f.move).toHaveBeenCalledExactlyOnceWith('/fixture/dsh', id, f.snapshot, digest);
    expect(f.ws.unarchiveSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.ws.unarchiveSession).toHaveBeenCalledAfter(f.lock.close);
    expect(f.state.archived).toBe(false);
    expect(f.rows.get(id)).toEqual({ ...prepared, status: 'removed' });
    expect(f.removed()).toBe(true);
    await f.restart();
    expect(f.domain.close).toHaveBeenCalledOnce();
    expect(f.move).toHaveBeenCalledOnce();
    expect(f.removed()).toBe(true);
    f.state.linked = false;
    expect(f.removed()).toBe(false);
  });

  it('detaches only the removed session from its owning workspace after the move', async () => {
    const f = await fixture();
    const detach = vi.fn(async () => {});
    const unrelated = vi.fn(async () => {});
    f.workspaces.push({ sessionIds: ['other'], detachSession: unrelated }, { sessionIds: ['sibling', id], detachSession: detach });
    await expect(f.run()).resolves.toBe(false);
    expect(detach).toHaveBeenCalledExactlyOnceWith(id);
    expect(detach).toHaveBeenCalledAfter(f.move);
    expect(unrelated).not.toHaveBeenCalled();
    expect(f.state.archived).toBe(false);
    expect(f.state.pinned).toBe(false);
  });

  it('retries a released committed main without waiting for restart and ignores other release events', async () => {
    const f = await fixture();
    f.state.hot = true;
    await expect(f.run()).resolves.toBe(false);
    expect(f.state.archived).toBe(true);
    await f.release(id);
    f.state.hot = false;
    await f.release('unrelated');
    expect(f.open).not.toHaveBeenCalled();
    await f.release(id);
    await f.release(id);
    expect(f.move).toHaveBeenCalledOnce();
    expect(f.ws.unarchiveSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.state.archived).toBe(false);
    expect(f.removed()).toBe(true);
    expect(f.commit).toHaveBeenCalledOnce();
  });

  it('retries failed workspace cleanup using recovery evidence without moving the file again', async () => {
    const f = await fixture();
    f.ws.unarchiveSession.mockRejectedValueOnce(new Error('Workspace unavailable'));
    await expect(f.run()).resolves.toBe(true);
    expect(f.rows.get(id)?.status).toBe('committed');
    expect(f.state.archived).toBe(true);
    await f.restart();
    expect(f.moved).toHaveBeenCalledExactlyOnceWith('/fixture/dsh', id, digest);
    expect(f.move).toHaveBeenCalledOnce();
    expect(f.state.archived).toBe(false);
    expect(f.removed()).toBe(true);
  });

  it('refuses a modified log before acquiring a writer during restart recovery', async () => {
    const f = await fixture();
    f.state.hot = true;
    await expect(f.run()).resolves.toBe(false);
    Object.assign(f.state, { hot: false, fingerprint: 'c'.repeat(64) });
    await f.restart();
    expect(f.open).not.toHaveBeenCalled();
    expect(f.move).not.toHaveBeenCalled();
    expect(f.removed()).toBe(false);
    expect(f.state.archived).toBe(true);
    expect(f.rows.get(id)).toEqual({ ...prepared, status: 'committed' });
  });

  it('leaves unrelated native sessions untouched when the Bot has no binding', async () => {
    const f = await fixture();
    f.state.linked = false;
    await expect(f.run()).resolves.toBe(false);
    expect(f.events).toEqual(['commit']);
    expect(f.stat).not.toHaveBeenCalled();
    expect(f.eligible).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
    expect(f.removed()).toBe(false);
  });

  it('flushes an idle live session and defers the move until all native owners have released it', async () => {
    const f = await fixture();
    f.state.hot = true;
    f.state.agent = { status: 'idle', inbox: { nextStep: [], nextTurn: [] } };
    await expect(f.run()).resolves.toBe(false);
    expect(f.ctx.sessions.flush).toHaveBeenCalledOnce();
    expect(f.rows.get(id)).toEqual({ ...prepared, status: 'committed' });
    expect(f.removed()).toBe(false);
    f.state.hot = false;
    await f.restart();
    expect(f.open).not.toHaveBeenCalled();
    f.state.agent = undefined;
    await f.restart();
    expect(f.move).toHaveBeenCalledOnce();
    expect(f.removed()).toBe(true);
  });

  it.each([
    { id: 'other' }, { createdAt: 9 }, { agentPreset: 'bot-beta' }, { parentSession: 'parent' },
    { isSeeded: true }, { origin: 'subagent' }, { delegationDepth: 1 },
  ])('rejects an unrelated header %j before native admission', async patch => {
    const f = await fixture();
    Object.assign(f.state.header, patch);
    await expect(f.run()).rejects.toMatchObject({ code: 'bot/session-removal-blocked' });
    expect(f.inspect).not.toHaveBeenCalled();
    expect(f.ws.archiveSession).not.toHaveBeenCalled();
    expect(f.commit).not.toHaveBeenCalled();
  });

  it.each(['running', 'nextStep', 'nextTurn', 'ineligible', 'flush', 'unsupported', 'absent', 'journal'] as const)(
    'refuses unsafe preflight (%s) without changing the Bot or session', async reason => {
      const f = await fixture();
      if (reason === 'running' || reason === 'nextStep' || reason === 'nextTurn')
        f.state.agent = { status: reason === 'running' ? 'running' : 'idle',
          inbox: { nextStep: reason === 'nextStep' ? ['pending'] : [], nextTurn: reason === 'nextTurn' ? ['pending'] : [] } };
      if (reason === 'ineligible') f.eligible.mockResolvedValue(false);
      if (reason === 'flush') { f.state.hot = true; f.ctx.sessions.flush.mockResolvedValue(false); }
      if (reason === 'unsupported') f.inspect.mockRejectedValue(new Error('Private path'));
      if (reason === 'absent') f.state.source = false;
      if (reason === 'journal') f.table.put.mockRejectedValueOnce(new Error('Disk full'));
      await expect(f.run()).rejects.toMatchObject({ code: 'bot/session-removal-blocked', details: {} });
      expect(f.ws.archiveSession).not.toHaveBeenCalled();
      expect(f.commit).not.toHaveBeenCalled();
      expect(f.move).not.toHaveBeenCalled();
      expect(f.rows.size).toBe(0);
    });

  it('honors a native activity veto without forcing a stop', async () => {
    const f = await fixture();
    f.ws.archiveSession.mockRejectedValueOnce(Object.assign(new Error('Busy'), { name: 'WorkspaceActiveSessionError' }));
    await expect(f.run()).rejects.toMatchObject({ code: 'bot/session-removal-blocked' });
    expect(f.ws.archiveSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.ws.unarchiveSession).not.toHaveBeenCalled();
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
  });

  it.each(['log', 'eligibility', 'running'] as const)('restores the original pin if %s changes during admission', async reason => {
    const f = await fixture();
    f.ws.archiveSession.mockImplementationOnce(async () => {
      f.state.archived = true;
      f.state.pinned = false;
      if (reason === 'log') f.state.fingerprint = 'b'.repeat(64);
      if (reason === 'eligibility') f.eligible.mockResolvedValue(false);
      if (reason === 'running') f.state.agent = { status: 'running', inbox: { nextStep: [], nextTurn: [] } };
    });
    await expect(f.run()).rejects.toMatchObject({ code: 'bot/session-removal-blocked' });
    expect(f.ws.unarchiveSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.ws.pinSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.commit).not.toHaveBeenCalled();
    expect(f.rows.size).toBe(0);
  });

  it.each([false, true])('rolls back a rejected Bot commit preserving the prior archive state (%s)', async archived => {
    const f = await fixture();
    f.state.archived = archived;
    f.state.pinned = !archived;
    const error = new Error('Bot persistence failed');
    f.commit.mockRejectedValueOnce(error);
    await expect(f.run()).rejects.toBe(error);
    expect(f.state.archived).toBe(archived);
    expect(f.state.pinned).toBe(!archived);
    expect(f.ws.unarchiveSession).toHaveBeenCalledTimes(archived ? 0 : 1);
    expect(f.rows.size).toBe(0);
    expect(f.move).not.toHaveBeenCalled();
  });

  it('restores the sidebar on restart if archive succeeded but the Bot still exists', async () => {
    const f = await fixture();
    f.rows.set(id, prepared);
    f.state.archived = true;
    f.state.pinned = false;
    await f.restart();
    expect(f.ws.unarchiveSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.ws.pinSession).toHaveBeenCalledExactlyOnceWith(id);
    expect(f.rows.size).toBe(0);
    expect(f.move).not.toHaveBeenCalled();
  });

  it('resumes a prepared ticket only after verifying the exact retired generation', async () => {
    const f = await fixture();
    f.rows.set(id, prepared);
    Object.assign(f.state, { exists: false, archived: true, pinned: false });
    await f.restart();
    expect(f.rows.get(id)).toEqual(prepared);
    expect(f.open).not.toHaveBeenCalled();
    f.state.retired = true;
    await f.restart();
    expect(f.move).toHaveBeenCalledOnce();
    expect(f.removed()).toBe(true);
  });

  it.each(['lease', 'rebound', 'createdAt', 'unarchived', 'pinned', 'live', 'log'] as const)(
    'retains a committed ticket if %s prevents the final move', async reason => {
      const f = await fixture();
      f.open.mockImplementationOnce(async () => {
        if (reason === 'lease') throw new Error('Writer owns session');
        if (reason === 'rebound') f.state.linked = false;
        if (reason === 'createdAt') f.state.header.createdAt++;
        if (reason === 'unarchived') f.state.archived = false;
        if (reason === 'pinned') f.state.pinned = true;
        if (reason === 'live') f.state.hot = true;
        if (reason === 'log') f.state.fingerprint = 'b'.repeat(64);
        return f.lock;
      });
      await expect(f.run()).resolves.toBe(true);
      expect(f.commit).toHaveBeenCalledOnce();
      expect(f.lock.close).toHaveBeenCalledTimes(reason === 'lease' ? 0 : 1);
      expect(f.state.source).toBe(true);
      expect(f.rows.get(id)).toEqual({ ...prepared, status: 'committed' });
      expect(f.removed()).toBe(false);
      if (reason === 'log') expect(f.move).toHaveBeenCalledWith('/fixture/dsh', id, f.snapshot, digest);
      else expect(f.move).not.toHaveBeenCalled();
      if (reason === 'lease') {
        await f.restart();
        expect(f.removed()).toBe(true);
      }
    });

  it('requires recovery evidence after a missing source and never moves the session twice', async () => {
    const f = await fixture();
    f.lock.close.mockRejectedValueOnce(new Error('Interrupted after move'));
    await expect(f.run()).resolves.toBe(true);
    expect(f.rows.get(id)?.status).toBe('committed');
    expect(f.state.source).toBe(false);
    f.moved.mockResolvedValueOnce(false);
    await f.restart();
    expect(f.moved).toHaveBeenCalledExactlyOnceWith('/fixture/dsh', id, digest);
    expect(f.removed()).toBe(false);
    await f.restart();
    expect(f.removed()).toBe(true);
    expect(f.move).toHaveBeenCalledOnce();
    expect(f.commit).toHaveBeenCalledOnce();
  });
});
