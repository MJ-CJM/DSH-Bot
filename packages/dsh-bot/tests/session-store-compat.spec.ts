import type { Context } from '@deepseek-ai/cordis';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Session as NativeSession, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Session, foldSurface } from '../src/host/common/session-store.js';
import { readCompletedChild } from '../src/host/groups/recall-sessions.js';

const id = SessionId('isolated-history');
const header = { id, version: 4 as const, createdAt: 1, isSeeded: false };
const cut = SessionLogOffset(0);

describe('native detached session reads across DSH versions', () => {
  afterEach(() => {
    vi.doUnmock('@deepseek-ai/dsh-session');
    vi.doUnmock('@deepseek-ai/dsh-session-store');
    vi.doUnmock('@deepseek-ai/dsh-session-data');
    vi.resetModules();
  });

  it('replays a 0.2 log with the native surface and checks the requested identity', async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const live = NativeSession.create(id, [], header);
    live.append('user/message', createUserMessage({ source: { kind: 'user' },
      content: [{ type: 'text', text: 'historical input' }] }), { surfaceOp: 'append' });
    const events = live.snapshotEvents();
    const cold = await Session.create(ctx, id, events, header, cut);
    expect(cold.deriveMessages()).toEqual(live.deriveMessages());
    expect(cold.toolHistory()).toEqual(live.toolHistory());
    expect(cold.surface.nodes).toEqual((await foldSurface(events)).nodes);
    await expect(Session.create(ctx, SessionId('wrong-session'), events, header, cut)).rejects.toThrow();
  });

  it('uses the 0.3 native validator, in-memory data and projections without opening a write handle', async () => {
    const service = {}, projections = [{}], log = {};
    const ctx = { get: (name: string) => name === 'sessions' ? { messageProjections: projections } :
      name === 'sessionData' ? service : undefined } as unknown as Context;
    const checkSessionLog = vi.fn(() => log);
    const fromData = vi.fn(), fold = vi.fn();
    class ArraySessionData {
      constructor(readonly log: unknown, readonly service: unknown) {}
    }
    vi.doMock('@deepseek-ai/dsh-session', () => ({ checkSessionLog }));
    vi.doMock('@deepseek-ai/dsh-session-store', () => ({ Session: { fromData }, foldSurface: fold }));
    vi.doMock('@deepseek-ai/dsh-session-data', () => ({ ArraySessionData }));
    vi.resetModules();
    const split = await import('../src/host/common/session-store.js');
    await split.foldSurface([]);
    expect(fold).toHaveBeenCalledWith([]);
    await split.Session.create(ctx, id, [], header, cut);
    expect(checkSessionLog).toHaveBeenCalledWith(id, header, [], cut, 'snapshot');
    expect(fromData).toHaveBeenCalledWith(new ArraySessionData(log, service), { mode: 'restore', projections });
    const absent = { get: () => undefined } as unknown as Context;
    await expect(split.Session.create(absent, id, [], header, cut)).rejects.toThrow(/session data service/);
    checkSessionLog.mockImplementationOnce(() => { throw new Error('invalid log'); });
    await expect(split.Session.create(ctx, id, [], header, cut)).rejects.toThrow('invalid log');
    expect(fromData).toHaveBeenCalledTimes(1);
  });

  it('leaves the Host importable without optional cold-read modules and isolates data failures from surface reads', async () => {
    const ctx = { get: () => undefined } as unknown as Context;
    const store = vi.fn(() => ({ foldSurface: () => ({ nodes: [] }), Session: {} }));
    const data = vi.fn(() => { throw new Error('missing session data'); });
    vi.doMock('@deepseek-ai/dsh-session', () => ({}));
    vi.doMock('@deepseek-ai/dsh-session-store', store);
    vi.doMock('@deepseek-ai/dsh-session-data', data);
    vi.resetModules();
    const split = await import('../src/host/common/session-store.js');
    expect(store).not.toHaveBeenCalled();
    expect(data).not.toHaveBeenCalled();
    expect(await split.foldSurface([])).toEqual({ nodes: [] });
    expect(data).not.toHaveBeenCalled();
    await expect(split.Session.create(ctx, id, [], header, cut)).rejects.toThrow();
    expect(data).toHaveBeenCalledOnce();
    expect(await split.foldSurface([])).toEqual({ nodes: [] });
  });

  it('does not read a different archive even if the returned header names the expected child', async () => {
    const child = { ...header, parentSession: SessionId('root'), origin: 'subagent', agentPreset: 'bot-original' };
    const close = vi.fn(), read = vi.fn();
    const sessionPersistence = { stat: async () => ({ header: child }), open: async () => ({
      id: SessionId('other'), header: child, inheritedEventCount: cut, close, read,
    }) };
    const ctx = { get: (key: string) => key === 'sessionPersistence' ? sessionPersistence : undefined } as unknown as Context;
    await expect(readCompletedChild(ctx, { childSessionId: id, rootSessionId: 'root', presetId: 'bot-original',
      childMessageId: 'message', startedAt: 2 }, { maxSessionEvents: 20, maxSessionBytes: 4096 },
    new AbortController().signal)).rejects.toThrow('Group history identity unavailable');
    expect(read).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  });

  it('rejects a different child attached while its archive was being read and closes the handle', async () => {
    const child = { ...header, parentSession: SessionId('root'), origin: 'subagent', agentPreset: 'bot-original' };
    let attached = false;
    const close = vi.fn();
    const sessions = { get: () => attached ? { header: { ...child, agentPreset: 'bot-other' } } : undefined };
    const sessionPersistence = { stat: async () => ({ header: child }), open: async () => ({
      id, header: child, inheritedEventCount: cut, close, read: async () => { attached = true; return { events: [] }; },
    }) };
    const ctx = { get: (key: string) => key === 'sessions' ? sessions : sessionPersistence } as unknown as Context;
    await expect(readCompletedChild(ctx, { childSessionId: id, rootSessionId: 'root', presetId: 'bot-original',
      childMessageId: 'message', startedAt: 2 }, { maxSessionEvents: 20, maxSessionBytes: 4096 },
    new AbortController().signal)).rejects.toThrow('Group history identity unavailable');
    expect(close).toHaveBeenCalledOnce();
  });
});
