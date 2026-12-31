import type { Context } from '@deepseek-ai/cordis';
import { SessionSeq, type SessionEvent, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session';
import type {} from '@deepseek-ai/dsh-session-persistence';
import { chatMarker, syncCommand } from '../../shared/channel-chat.js';
import { sessionReceipt } from '../proactive/session-receipt.js';

// Public event from @deepseek-ai/dsh-session-environment (0.4). The adapter
// below is used only when the workspace registry supports saved environments.
declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    'environment/change': { id: string };
  }
}

export interface PrivateSession {
  id: SessionId;
  home: string;
  environmentId: string;
  botCreatedAt: number;
  preset: string;
  blank: boolean;
  archivedKeys?: ReadonlySet<string>;
}

const blankEvents = new Set(['permission/preset', 'sandbox/mode', 'approval/policy', 'environment/change', 'session/end-seed']);

// Only successful, server-issued display commands on this exact main prove
// that an old read-only transcript was copied. No task or model is restarted.
export async function mirroredKeys(ctx: Context, main: SessionId) {
  const { meta, events } = await sessionReceipt(ctx, main);
  const keys = new Set<string>();
  if (meta.id !== main) return keys;
  const prefix = `${syncCommand}:`;
  for (const event of events) {
    if (event.type === 'command/done' && event.data.kind === 'success' && event.data.text?.startsWith(prefix))
      keys.add(event.data.text.slice(prefix.length));
  }
  return keys;
}

function archivedMarkers(events: readonly SessionEvent[], keys: ReadonlySet<string>) {
  const marker = (message: { source: unknown; content: readonly { type: string; text?: string }[] }) => {
    const source = chatMarker.safeParse(message.source);
    return source.success && keys.has(source.data.key) && message.content.length === 1 &&
      message.content[0]?.type === 'text' && message.content[0].text === 'Feishu';
  };
  let present = false;
  for (const event of events) {
    if (blankEvents.has(event.type) || event.type === 'session/title' || event.type === 'turn/start') continue;
    if (event.type === 'turn/end' && event.data.reason.kind === 'completed') continue;
    if (event.type === 'agent/inbox/spliced' && event.data.inserted.every(marker)) continue;
    if (event.type !== 'user/message' || !marker(event.data)) return false;
    present = true;
  }
  return present;
}

export function idleSession(ctx: Context, id: SessionId) {
  const agent = ctx.agents.get(id);
  return !agent || (agent.status === 'idle' && !agent.inbox.nextTurn.length && !agent.inbox.nextStep.length);
}

function inspect(expected: PrivateSession, header: SessionHeader, events: readonly SessionEvent[]) {
  if (header.id !== expected.id || header.cwd !== expected.home || header.agentPreset !== expected.preset ||
    !(header.createdAt >= expected.botCreatedAt) || header.parentSession || header.origin === 'subagent' ||
    header.isSeeded || (header.delegationDepth ?? 0) > 0) return 'skip';
  if (expected.blank && events.some(event => !blankEvents.has(event.type))) return 'skip';
  if (events.findLast(event => event.type === 'turn/start' || event.type === 'turn/end')?.type === 'turn/start')
    return 'skip';
  const followed = events.findLast(event => event.type === 'environment/change');
  // An archive must already have its private environment. Never append to it.
  if (expected.archivedKeys && (!followed || !archivedMarkers(events, expected.archivedKeys))) return 'skip';
  if (followed) return followed.data.id === expected.environmentId ? 'ready' : 'skip';
  return events.every((event, i) => event.seq === i) ? 'record' : 'skip';
}

/** On first use DSH would otherwise follow the *new* owner's environment
 * and give the Bot the entire Bots directory. Record only its own verified
 * environment, while it still belongs to its private workspace. DSH preserves
 * that choice and the session's original cwd when the registration goes away.
 * Never resume an Agent, change an explicit choice, or send a turn here. */
export async function preparePrivateSession(
  ctx: Context, expected: PrivateSession, mayRecord: () => boolean, dryRun = false,
) {
  const { id, environmentId } = expected;
  if (!idleSession(ctx, id)) return false;
  const live = ctx.sessions.get(id);
  if (live) {
    const status = inspect(expected, live.header, live.snapshotEvents());
    if (status === 'skip' || (status === 'record' && !mayRecord())) return false;
    if (dryRun) return true;
    if (status === 'record') live.append('environment/change', { id: environmentId });
    return await ctx.sessions.flush(live) && idleSession(ctx, id) &&
      inspect(expected, live.header, live.snapshotEvents()) === 'ready';
  }

  // Use the native single-writer lease only for missing records. Repeat the
  // read under that lease, so a concurrent open or append cannot be lost.
  const persistence = ctx.get('sessionPersistence');
  if (!persistence) return false;
  for (const access of ['read', 'write'] as const) {
    const handle = await persistence.open(id, access);
    try {
      const { events } = await handle.read();
      const status = inspect(expected, handle.header, events);
      if (status !== 'record') return status === 'ready';
      if (!mayRecord() || ctx.sessions.get(id) || !idleSession(ctx, id)) return false;
      if (dryRun) return true;
      if (access === 'write') {
        await handle.append([{
          type: 'environment/change', seq: SessionSeq(events.length), time: Date.now(), data: { id: environmentId },
        }]);
        await handle.flush();
        return true;
      }
    } finally {
      await handle.close();
    }
  }
  return false;
}
