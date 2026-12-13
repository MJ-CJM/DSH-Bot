import type { Context } from '@deepseek-ai/cordis';
import * as native from '@deepseek-ai/dsh-session';
import type { Session as NativeSession, SessionEvent, SessionHeader, SessionId, SessionLogOffset,
  SessionMessageProjection } from '@deepseek-ai/dsh-session';

// DSH 0.3 split session replay from the log. Resolve these public Host
// modules only for the cold read that needs them, never during plugin boot.
const storeModule = '@deepseek-ai/dsh-session-store';
const dataModule = '@deepseek-ai/dsh-session-data';
type SplitStore = {
  Session: { fromData(data: unknown, options: {
    mode: 'restore'; projections?: readonly SessionMessageProjection[];
  }): NativeSession };
  foldSurface: typeof native.foldSurface;
};

export async function foldSurface(...args: Parameters<typeof native.foldSurface>) {
  const store = Object.hasOwn(native, 'foldSurface') ? native : await import(storeModule) as SplitStore;
  return store.foldSurface(...args);
}

export const Session = {
  async create(ctx: Context, id: SessionId, events: readonly SessionEvent[], header: SessionHeader,
    inherited: SessionLogOffset): Promise<NativeSession> {
    if (header.id !== id) throw new Error('Session identity mismatch');
    if (Object.hasOwn(native, 'Session'))
      return native.Session.create(id, events, header, inherited, ctx.get('sessions')?.messageProjections);
    const { Session } = await import(storeModule) as SplitStore;
    const { ArraySessionData } = await import(dataModule) as {
      ArraySessionData: new (log: unknown, service: unknown) => unknown;
    };
    const { checkSessionLog } = native as unknown as {
      checkSessionLog(id: SessionId, header: SessionHeader, events: readonly SessionEvent[],
        inherited: SessionLogOffset, mode: 'snapshot'): unknown;
    };
    const service: unknown = ctx.get('sessionData');
    if (!service) throw new Error('Native session data service unavailable');
    // The native restore may append an end-seed marker. Give it an owned
    // copy, never a live Session or a persistence-backed writer.
    const log = checkSessionLog(id, header, events, inherited, 'snapshot');
    return Session.fromData(new ArraySessionData(log, service), {
      mode: 'restore', projections: ctx.get('sessions')?.messageProjections,
    });
  },
};
