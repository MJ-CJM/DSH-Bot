import { expect, it, vi } from 'vitest';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import type { GroupState } from '../src/host/groups/state.js';
import { workerResult } from '../src/host/groups/worker-result.js';
import { digest } from '../src/host/common/operations.js';

const steer = (rpcId = 'send:1', text = 'more') => createUserMessage({
  source: { kind: 'user', rpcId }, content: [{ type: 'text', text }],
});
const splice = (inserted: UserMessage[], removedCount = 0, outcome?: 'canceled') => ({
  type: 'agent/inbox/spliced', data: { target: 'next-step', start: 0, inserted, removedCount, outcome },
});
const start = { type: 'turn/start', data: { turn: 1 } };
const end = { type: 'turn/end', data: { turn: 1, reason: { kind: 'blocked' } } };
const reject = (message: UserMessage) => [start, splice([message]), splice([], 1), splice([message]), end];

function fixture() {
  const remove = vi.fn(), off = vi.fn(), events: unknown[] = [];
  const admission = new AbortController(), controller = new AbortController();
  const message = steer();
  const receipt = { operationId: 'send:1', deliveryId: 'current', state: 'accepted', childMessageId: String(message.id) };
  const pending: { digest: string; id?: string } = { digest: digest(message.content), id: message.id };
  const worker = { turnId: 'turn', deliveryId: 'current', rootId: 'group', presetId: 'member', resumeAllowed: true,
    followupInputs: new Map([['send:1', pending]]) };
  let publish!: (session: unknown, event: unknown) => void;
  const session = { id: 'child', header: { parentSession: 'group', agentPreset: 'member' }, snapshotEvents: () => events };
  const agent = { id: 'child', session, inbox: { remove }, ctx: {
    effect: (install: () => unknown) => install(),
    on: (_: string, handler: typeof publish) => { publish = handler; return off; },
  } };
  const state = {
    workers: new Map([['child', worker]]), ctx: { agents: new Map([['child', agent]]), subagents: {} },
    table: () => new Map([['turn', { followups: [receipt] }]]),
  } as unknown as GroupState;
  const run = () => workerResult(state, 'child', 'initial', new Promise(() => {}), controller.signal, admission);
  const emit = (event: unknown) => { events.push(event); publish(session, event); };
  return { remove, off, events, admission, controller, message, receipt, pending, worker, run, emit };
}

it('settles when a claimed steer is returned before prompt resolves, preserving other pending inputs', async () => {
  const f = fixture();
  f.receipt.state = 'dispatching'; delete f.pending.id;
  const result = f.run();
  const batch = [steer('other'), f.message];
  for (const event of [start, splice(batch), splice([], 2), splice(batch), end]) f.emit(event);
  expect(f.admission.signal.aborted).toBe(true);
  await expect(result).resolves.toMatchObject({ stopReason: 'refusal' });
  expect(f.remove.mock.calls).toEqual([[f.message.id]]);
  expect(f.off).toHaveBeenCalledOnce();
});

it('recognizes a returned accepted supplement after turn/end and preserves native activation cleanup', async () => {
  const f = fixture();
  f.worker.resumeAllowed = false;
  f.events.push(start, splice([f.message]), splice([], 1), end);
  const result = f.run();
  expect(f.admission.signal.aborted).toBe(false);
  f.emit(splice([f.message]));
  await expect(result).resolves.toMatchObject({ stopReason: 'refusal' });
  expect(f.remove).not.toHaveBeenCalled();
});

it('keeps the original activation input covered without a supplement receipt', async () => {
  const f = fixture();
  f.events.push(...reject({ ...f.message, id: 'initial' as UserMessage['id'] }));
  await expect(f.run()).resolves.toMatchObject({ stopReason: 'refusal' });
  expect(f.remove.mock.calls).toEqual([['initial']]);
});

it.each(['wrong rpc', 'wrong content', 'wrong inbox id', 'stale delivery', 'unknown', 'receipt mismatch',
  'canceled', 'consumed', 'earlier turn', 'changed on return', 'not dispatched'])('ignores %s without canceling any input', async scenario => {
  const f = fixture();
  const m = f.message;
  if (scenario === 'stale delivery') f.receipt.deliveryId = 'previous';
  if (scenario === 'unknown') f.receipt.state = 'unknown';
  if (scenario === 'not dispatched') f.worker.followupInputs.clear();
  if (scenario === 'receipt mismatch') f.receipt.childMessageId = 'other';
  const input = scenario === 'wrong rpc' ? { ...steer('other'), id: m.id }
    : scenario === 'wrong content' ? { ...steer('send:1', 'different'), id: m.id }
    : scenario === 'wrong inbox id' ? steer() : m;
  f.events.push(start, splice([input]), splice([], 1, scenario === 'canceled' ? 'canceled' : undefined));
  if (scenario === 'consumed') f.events.push({ type: 'step/start' });
  f.events.push(splice([scenario === 'changed on return' ? { ...m, content: [] } : input]), end);
  if (scenario === 'earlier turn') f.events.push({ type: 'turn/start', data: { turn: 2 } });
  const result = f.run();
  expect(f.admission.signal.aborted).toBe(false);
  f.controller.abort('stop');
  await expect(result).rejects.toBe('stop');
  expect(f.remove).not.toHaveBeenCalled();
  expect(f.off).toHaveBeenCalledOnce();
});
