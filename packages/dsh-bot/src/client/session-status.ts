import type { Context } from '@deepseek-ai/cordis';

interface SessionStatusStore {
  getSnapshot(): ReadonlyMap<string, { running?: boolean; pendingInteraction?: unknown }>;
  subscribe(listener: () => void): () => void;
}

/** 0.3 exposes status as a separate service. On 0.2 the observable is a
 * property of uiSession. Never probe a missing property through Cordis's
 * namespace proxy, which would require a declared child injection. */
export function sessionStatusStore(ctx: Context): SessionStatusStore | undefined {
  const split = ctx.get('uiSession.sessionStatus') as SessionStatusStore | undefined;
  if (split) return split;
  const legacy = ctx.get('uiSession') as { sessionStatus?: SessionStatusStore } | undefined;
  return legacy && 'sessionStatus' in legacy ? legacy.sessionStatus : undefined;
}
