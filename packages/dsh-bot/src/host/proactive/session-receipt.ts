import type { Context } from '@deepseek-ai/cordis';
import type { SessionEvent, SessionHeader, SessionId } from '@deepseek-ai/dsh-session';

type Receipt = { meta: SessionHeader; events: readonly SessionEvent[] };

/** Read the existing log only. Activating a cold agent could change the evidence. */
export async function sessionReceipt(ctx: Context, id: SessionId): Promise<Receipt> {
  // Older hosts supply the complete inspection. Never retry a refused inspection.
  if (typeof ctx.sessionController.inspect === 'function') return ctx.sessionController.inspect(id);
  const live = (stored?: SessionHeader): Receipt | undefined => {
    const session = ctx.sessions.get(id);
    if (!session) return;
    if (session.header.id !== id || (stored && stored.createdAt !== session.header.createdAt))
      throw new Error('Native session identity changed');
    return { meta: session.header, events: session.snapshotEvents() };
  };
  const attached = live();
  if (attached) return attached;
  const reader = await ctx.sessionPersistence.open(id, 'read');
  try {
    if (reader.id !== id || reader.header.id !== id) throw new Error('Native session identity changed');
    const { events } = await reader.read();
    return live(reader.header) ?? { meta: reader.header, events };
  } finally {
    await reader.close();
  }
}
