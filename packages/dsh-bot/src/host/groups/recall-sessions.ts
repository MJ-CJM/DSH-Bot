import { SessionId, SessionSeq, type Session as NativeSession, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session';
import { Session } from '../common/session-store.js';
import type { Context } from '@deepseek-ai/cordis';
import { GROUP_ROOT_PRESET } from '../../shared/groups.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';

export type UserEvent = Extract<SessionEvent, { type: 'user/message' }>;
type ReadBudget = { maxSessionBytes: number; maxSessionEvents: number };

/** Owner-requested reconciliation only: no Agent activation, tool replay or model call. */
export async function readCompletedChild(ctx: Context, binding: {
  childSessionId: string; rootSessionId: string; presetId: string; childMessageId: string; startedAt: number;
}, budget: ReadBudget, signal: AbortSignal) {
  const id = SessionId(binding.childSessionId);
  const accepts = (h: SessionHeader) => h.id === id && h.parentSession === binding.rootSessionId && h.agentPreset === binding.presetId && h.origin === 'subagent' && !h.isSeeded;
  await preflight(ctx, id, budget, signal, accepts);
  return inspect(ctx, id, signal, accepts, session => {
    const events = session.snapshotEvents();
    if (events.length > budget.maxSessionEvents) throw new Error('Group history exceeds read budget');
    const input = events.find(e => e.type === 'user/message' && e.data.id === binding.childMessageId);
    const end = events.findLast(e => e.type === 'turn/end'), answer = events.findLast(e => e.type === 'assistant/message');
    if (!input || !end || end.type !== 'turn/end' || end.time < binding.startedAt || end.data.reason.kind !== 'completed' ||
      !answer || answer.type !== 'assistant/message' || answer.data.interrupted || answer.data.turn !== end.data.turn ||
      events.some(e => e.seq > input.seq && e.type === 'user/message' && !isNativeAmbientMessage(e.data)) || input.seq > answer.seq)
      throw new Error('No exact completed child reply');
    return answer.data.message.content.filter(block => block.type === 'text');
  });
}

/** Some public exact reads have no abort argument. Stop waiting and do not start another read. */
export async function untilAbort<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let stop = () => {};
  const abort = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  try { return await Promise.race([run(), abort]); }
  finally { signal.removeEventListener('abort', stop); }
}

/** An unpublished fallback for minimal hosts. Opening a read handle does not restore an Agent. */
async function inspect<T>(ctx: Context, id: SessionId, signal: AbortSignal, accepts: (header: SessionHeader) => boolean,
  read: (session: NativeSession) => T): Promise<T> {
  const live = ctx.get('sessions')?.get(id);
  if (live) {
    if (!accepts(live.header)) throw new Error('Group history identity unavailable');
    return read(live);
  }
  const persistence = ctx.get('sessionPersistence');
  if (!persistence) throw new Error('Group history unavailable');
  const handle = await persistence.open(id, 'read', { signal });
  try {
    if (handle.id !== id || !accepts(handle.header)) throw new Error('Group history identity unavailable');
    const snapshot = await handle.read(undefined, undefined, { signal });
    signal.throwIfAborted();
    const attached = ctx.get('sessions')?.get(id);
    const restored = attached ?? await Session.create(ctx, id, snapshot.events, handle.header, handle.inheritedEventCount);
    signal.throwIfAborted();
    const current = ctx.get('sessions')?.get(id) ?? restored;
    if (!accepts(current.header) || current.header.createdAt !== handle.header.createdAt)
      throw new Error('Group history identity unavailable');
    return read(current);
  } finally { await handle.close(); }
}

async function preflight(ctx: Context, id: SessionId, budget: ReadBudget, signal: AbortSignal, accepts: (header: SessionHeader) => boolean) {
  const live = ctx.get('sessions')?.get(id);
  const stored = live ? undefined : await ctx.get('sessionPersistence')?.stat(id, { signal });
  const header = live?.header ?? stored?.header;
  if (header && !accepts(header)) throw new Error('Group history identity unavailable');
  if ((live?.seq ?? stored?.eventCount ?? 0) > budget.maxSessionEvents || (stored?.sizeBytes ?? 0) > budget.maxSessionBytes)
    throw new Error('Group history exceeds read budget');
  return header;
}

const rootHeader = (header: SessionHeader, id: SessionId) => header.id === id && header.agentPreset === GROUP_ROOT_PRESET &&
  !header.parentSession && !header.isSeeded;

// No dynamic names, arguments, outputs or transcript excerpts cross this boundary.
// A recorded invocation is evidence of an attempt, never of its outcome.
const activityKinds = new Map([
  ['read', 'read'], ['read_image', 'read'], ['glob', 'search'], ['grep', 'search'], ['web_search', 'search'],
  ['bash', 'command'], ['pwsh', 'command'], ['edit', 'edit'], ['write', 'edit'], ['apply_patch', 'edit'],
  ['subagent', 'delegate'], ['bot_delegate', 'delegate'],
]);

function turnActivities(events: readonly SessionEvent[], turn: number, visible: ReadonlySet<SessionSeq>) {
  let human = false, final = false;
  const activities = new Set<string>();
  const calls = new Map<string, { step: number; name: string; seq?: SessionSeq }>();
  for (const e of events) {
    if (e.type === 'user/message') {
      if (isNativeAmbientMessage(e.data)) continue;
      // Native desktop sends attach RPC metadata. Group uploads use the same
      // user kind but carry group and turn identifiers, which are not allowed.
      if (e.data.source.kind !== 'user' || Object.keys(e.data.source).some(k => !['kind', 'rpcId', 'clientTimeZone'].includes(k)) ||
          e.surfaceOp !== 'append' || !visible.has(e.seq) || !e.data.content.some(b => b.type === 'text' && b.text.trim())) return;
      human = true;
      final = false;
    } else if (e.type === 'assistant/message') {
      if (!human || e.data.turn !== turn || e.data.interrupted || e.surfaceOp !== 'append' || !visible.has(e.seq)) return;
      final = e.data.message.content.some(b => b.type === 'text' && b.text.trim());
      for (const b of e.data.message.content) if (b.type === 'tool-call') {
        if (calls.has(b.id)) return;
        calls.set(b.id, { step: e.data.step, name: b.name });
        final = false;
      }
    } else if (e.type === 'tool/call') {
      const call = calls.get(e.data.callId);
      if (!call || call.seq !== undefined || e.data.turn !== turn || e.data.step !== call.step || call.name !== e.data.name) return;
      call.seq = e.seq;
      const kind = activityKinds.get(call.name);
      if (kind) activities.add(kind);
    } else if (e.type === 'tool/result') {
      const call = calls.get(e.data.message.toolCallId);
      if (call?.seq === undefined || e.data.turn !== turn || e.data.step !== call.step || e.surfaceOp !== 'append' ||
          !visible.has(e.seq) || e.sourceEventSeqs?.length !== 1 || e.sourceEventSeqs[0] !== call.seq) return;
      calls.delete(e.data.message.toolCallId);
    }
  }
  if (human && final && !calls.size) return activities.size ? [...activities] : ['conversation'];
}

/** The caller owns the Bot binding and disclosure checks. Only use the native
 * log for turn boundaries and provenance, never to recover removed messages. */
export async function readMainActivity(ctx: Context, binding: {
  sessionId: string; presetId: string; botCreatedAt: number;
}, budget: ReadBudget | undefined, signal: AbortSignal,
  validate?: (session: NativeSession) => boolean): Promise<{ at: number; activities: string[] }[]> {
  signal.throwIfAborted();
  if (!budget || !Number.isSafeInteger(budget.maxSessionBytes) || !Number.isSafeInteger(budget.maxSessionEvents)) return [];
  const id = SessionId(binding.sessionId);
  const available = () => ctx.get('workspaceRegistry')?.archivedSessionIds.includes(id) === false;
  const accepts = (h: SessionHeader) => h.id === id && h.createdAt >= binding.botCreatedAt && h.agentPreset === binding.presetId &&
    !h.parentSession && h.origin !== 'subagent' && h.isSeeded === false && (h.delegationDepth ?? 0) === 0;
  return untilAbort(async () => {
    if (!available()) return [];
    const header = await preflight(ctx, id, budget, signal, accepts);
    signal.throwIfAborted();
    if (!header || !available()) return [];
    const snapshot = await inspect(ctx, id, signal, h => accepts(h) && h.createdAt === header.createdAt, session => {
      const events = session.snapshotEvents();
      if (session.id !== id || session.inheritedEventCount !== 0 || events.length > budget.maxSessionEvents ||
          events.some(e => e.type === 'agent-preset/selected' && e.data.agentPreset !== binding.presetId) || (validate && !validate(session))) return;
      const visible = new Set(session.surface.nodes);
      const rows: { at: number; activities: string[] }[] = [];
      let end: SessionEvent<'turn/end'> | undefined;
      for (let i = events.length - 1; i >= 0; i--) {
        const event = events[i];
        if (event?.type === 'turn/end') end = event;
        if (event?.type !== 'turn/start' || !end) continue;
        if (end.data.turn === event.data.turn && end.data.reason.kind === 'completed' &&
            Number.isSafeInteger(end.time) && end.time >= session.header.createdAt && end.time >= event.time) {
          const activities = turnActivities(events.slice(i + 1, end.seq), event.data.turn, visible);
          if (activities) {
            // Keep the two newest chats. If all three were just conversation,
            // reserve one slot for the most recent earlier concrete attempt.
            const row = { at: end.time, activities };
            if (rows.length < 3) rows.push(row);
            else if (activities[0] !== 'conversation') rows[2] = row;
            if (rows.length === 3 && rows.some(r => r.activities[0] !== 'conversation')) break;
          }
        }
        end = undefined;
      }
      return { session, seq: session.seq, rows: rows.sort((a, b) => b.at - a.at) };
    });
    signal.throwIfAborted();
    const current = ctx.get('sessions')?.get(id);
    if (!snapshot || !available() || (current && current !== snapshot.session) || snapshot.session.seq !== snapshot.seq) return [];
    return snapshot.rows;
  }, signal);
}

export async function readRootMessages(ctx: Context, sessionId: string, wanted: ReadonlySet<string>, budget: ReadBudget, signal: AbortSignal) {
  const id = SessionId(sessionId);
  const query = ctx.get('sessionQuery');
  const accepts = (header: SessionHeader) => rootHeader(header, id);
  const exact = (header: SessionHeader, events: Iterable<SessionEvent>): Map<string, UserEvent> => {
    if (!accepts(header)) throw new Error('Group root identity unavailable');
    const result = new Map<string, UserEvent>();
    const duplicates = new Set<string>();
    for (const event of events) {
      if (event.type !== 'user/message' || !wanted.has(event.data.id) || duplicates.has(event.data.id)) continue;
      if (result.delete(event.data.id)) duplicates.add(event.data.id);
      else result.set(event.data.id, event);
    }
    return result;
  };
  return untilAbort(async () => {
    await preflight(ctx, id, budget, signal, accepts);
    signal.throwIfAborted();
    if (query) {
      const surface = await query.readSurface(id);
      if ((surface.capturedThroughSeq ?? -1) + 1 > budget.maxSessionEvents) throw new Error('Group history exceeds read budget');
      return exact(surface.session, surface.events);
    }
    return inspect(ctx, id, signal, accepts, session => {
      if (session.seq > budget.maxSessionEvents) throw new Error('Group history exceeds read budget');
      return exact(session.header, session.surface.nodes.flatMap(seq => session.eventAt(seq) ?? []));
    });
  }, signal);
}

/** Close the window between the detached async surface observation and the final live disclosure. */
export function checkLiveRoot(ctx: Context, sessionId: string, check: (read: (seq: number) => UserEvent | undefined) => boolean) {
  const id = SessionId(sessionId);
  const live = ctx.get('sessions')?.get(id);
  if (!live) return true;
  if (!rootHeader(live.header, id)) return false;
  return check(value => {
    const seq = SessionSeq(value);
    if (!live.surface.nodes.includes(seq)) return;
    const event = live.eventAt(seq);
    if (event?.type === 'user/message') return event;
  });
}

/** The child supplies only proof that the recorded input reached a real step. */
export async function readChildInput(ctx: Context, binding: {
  childSessionId: string; rootSessionId: string; presetId: string; childMessageId?: string;
}, budget: ReadBudget, signal: AbortSignal): Promise<UserEvent | undefined> {
  const id = SessionId(binding.childSessionId);
  const query = ctx.get('sessionQuery');
  const accepts = (header: SessionHeader) => header.id === id && header.parentSession === binding.rootSessionId && header.agentPreset === binding.presetId &&
    header.origin === 'subagent' && !header.isSeeded;
  const entered = (events: readonly SessionEvent[]) => {
    if (events.length > budget.maxSessionEvents) return;
    let inStep = false;
    let input: UserEvent | undefined;
    for (const event of events) {
      if (event.type === 'step/start') inStep = true;
      else if (event.type === 'step/end' || event.type === 'turn/end' || event.type === 'turn/start') inStep = false;
      else if (event.type === 'user/message') {
        if (binding.childMessageId === undefined) {
          // Legacy one-shot launches used the first user input. Never skip a
          // relay with no receipt to accept a later lookalike human message.
          if (!inStep || isNativeAmbientMessage(event.data)) continue;
          return event.surfaceOp === 'append' && event.data.source.kind === 'user' ? event : undefined;
        }
        if (event.data.id !== binding.childMessageId) continue;
        if (!inStep || input || event.surfaceOp !== 'append') return;
        input = event;
      }
    }
    return input;
  };
  return untilAbort(async () => {
    await preflight(ctx, id, budget, signal, accepts);
    signal.throwIfAborted();
    if (query) {
      const observation = await query.observeSession(id, { signal, projectionMode: 'none' });
      try { return accepts(observation.header) ? entered(observation.events) : undefined; }
      finally { observation[Symbol.dispose](); }
    }
    return inspect(ctx, id, signal, accepts, session => accepts(session.header) ? entered(session.snapshotEvents()) : undefined);
  }, signal);
}
