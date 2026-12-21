import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, vi } from 'vitest';
import type * as Core from '../coordinator/core.mjs';

// Exercise the actual bundle including esbuild's resolution of the verified core.
const { Engine, MemoryRepositories } = await import(
  pathToFileURL(resolve('lib/proactive-coordinator/core.mjs')).href
) as typeof Core;

const start = '2026-11-07T00:00:00.000Z';
const accept = { kind: 'accept', title: 'Review', scope: 'local', reason: 'requested' } as const;
const main = { source: 'local', id: 'main' };
function message(id: string, fields: Partial<Core.Trigger> = {}): Core.Trigger {
  return {
    id, at: start, source: main.source, actor: { source: main.source, id: 'user' },
    human: true, threads: [main], text: id, meta: {},
    channel: { source: main.source, thread: main.id, address: { id } }, ...fields,
  };
}

function setup() {
  const repo = new MemoryRepositories();
  const send = vi.fn();
  let clock = Date.parse(start);
  const engine = new Engine({
    repo, now: () => new Date(clock).toISOString(),
    scope: { scope: () => ({ listened: true, observed: false }) },
    policy: () => ({
      version: '1', paused: false, evalTimeoutMs: 1000,
      gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }),
      revalidate: () => true, admitsInferred: () => false,
    }),
    assessor: { request: vi.fn() },
    executor: { start: vi.fn(), deliver: vi.fn(), stop: vi.fn() },
    outbox: { send, withdraw: vi.fn(), status: () => undefined },
  });
  return { repo, engine, send, tick: () => { clock += 1001; } };
}

test('a replayed accept keeps its first ticket and records why pending replay was ignored', () => {
  const { repo, engine } = setup();
  engine.receive(message('first'));
  const original = engine.decide('first', accept);
  assert.ok(original.ticketId);
  expect(engine.decide('first', accept)).toEqual(original);
  const thread = repo.threads.get('local:main');
  assert.ok(thread);
  repo.threads.save({ ...thread, pending: ['first'] });
  engine.evaluateDue();
  expect(repo.decisions.byThread(thread.key)).toEqual([original, expect.objectContaining({
    kind: 'ignore', reason: [{ code: 'startedTicket', triggerId: 'first', values: { ticket: original.ticketId } }],
  })]);
  expect(repo.tickets.list().map(ticket => ticket.id)).toEqual([original.ticketId]);
  expect(repo.threads.active()).toEqual([]);
});

test('only delivered evaluations expire, with two requeues then one terminal timeout', () => {
  const { repo, engine, tick } = setup();
  engine.receive(message('slow'));
  engine.evaluateDue();
  const seen = new Set<string>();
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = engine.candidate('slow');
    assert.ok(current);
    seen.add(current.evalId);
    tick();
    engine.evaluateDue();
    expect(engine.candidate('slow')?.evalId).toBe(current.evalId);
    engine.candidateDelivered(current.evalId);
    tick();
    engine.evaluateDue();
  }
  expect(seen.size).toBe(3);
  expect(engine.candidate('slow')).toBeUndefined();
  expect(repo.decisions.byThread('local:main')).toEqual([expect.objectContaining({
    kind: 'unavailable', triggerIds: ['slow'], reason: [{ code: 'timeout' }],
  })]);
});

test('rejects a corrupt stored trigger and rolls back all five repository maps', () => {
  const { repo, engine } = setup();
  repo.triggers.save(message('old', { threads: [] }));
  expect(() => repo.atomic(() => {
    engine.receive(message('fresh'));
    engine.decide('fresh', accept);
    expect(repo.tickets.list()).toHaveLength(1);
    engine.decide('old', accept);
  })).toThrow('A trigger must belong to at least one thread');
  expect(repo.triggers.get('old')?.threads).toEqual([]);
  expect(repo.triggers.get('fresh')).toBeUndefined();
  expect(repo.triggers.disposition('fresh')).toBeUndefined();
  expect(repo.tickets.list()).toEqual([]);
  expect(repo.threads.list()).toEqual([]);
  expect(repo.decisions.byThread('local:main')).toEqual([]);
});

test('a context and direct subscription deliver once, and stale callbacks cannot acknowledge the input', () => {
  const { repo, engine } = setup();
  engine.receive(message('first'));
  const { ticketId } = engine.decide('first', accept);
  assert.ok(ticketId);
  const assignment = repo.tickets.get(ticketId)?.assignments[0];
  assert.ok(assignment);
  engine.assignmentStarted(ticketId, assignment.id);
  const secondary = { source: 'local', id: 'related' };
  engine.followForContext(ticketId, secondary);
  engine.receive(message('follow', { threads: [secondary, main] }));
  const disposition = repo.triggers.disposition('follow');
  expect(disposition?.fanout).toEqual([ticketId]);
  expect(disposition?.context).toBeUndefined();
  const ticket = repo.tickets.get(ticketId);
  assert.ok(ticket);
  expect(ticket.undelivered).toHaveLength(1);
  engine.inputsDelivered(ticketId, 'stale', ticket.undelivered);
  engine.turnEnded(ticketId, 'stale');
  expect(repo.tickets.get(ticketId)).toEqual(ticket);
  engine.inputsDelivered(ticketId, assignment.id, ticket.undelivered);
  engine.turnEnded(ticketId, assignment.id);
  expect(repo.tickets.get(ticketId)).toMatchObject({
    undelivered: [], assignments: [{ id: assignment.id, deliveredAt: start, idleAt: start }],
  });
});

test('a missing handback trigger is reported explicitly and never requeues a phantom request', () => {
  const { repo, engine } = setup();
  engine.receive(message('first'));
  const { ticketId } = engine.decide('first', accept);
  assert.ok(ticketId);
  engine.receive(message('follow'));
  const get = repo.triggers.get;
  repo.triggers.get = id => id === 'follow' ? undefined : get(id);
  expect(() => engine.handback(ticketId, 'follow', 'out of scope')).toThrow(expect.objectContaining({ code: 'unknownTrigger' }));
  expect(repo.triggers.disposition('follow')?.handbacks).toBeUndefined();
  expect(repo.threads.active()).toEqual([]);
});

test('answers require a human trigger and its own channel', () => {
  const { repo, engine, send } = setup();
  const answer = (triggerId: string) => engine.reply({ purpose: 'answer', triggerId, text: 'ok' });
  repo.triggers.save(message('bot', { human: false }));
  repo.triggers.save(message('silent', { channel: undefined }));
  repo.triggers.save(message('human'));
  expect(() => answer('bot')).toThrow(expect.objectContaining({ code: 'notQuestion' }));
  expect(() => answer('silent')).toThrow(expect.objectContaining({ code: 'noChannel' }));
  expect(send).not.toHaveBeenCalled();
  answer('human');
  expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ channel: message('human').channel }));
});

test.each([true, false])('closing followed threads respects ownership (%s) and equal-time order', (own) => {
  const { engine, repo } = setup();
  engine.receive(message('first'));
  const { ticketId } = engine.decide('first', accept);
  assert.ok(ticketId);
  const other = { source: 'local', id: 'other' };
  const context = { source: 'local', id: 'context' };
  engine.bindThread(ticketId, main, own);
  engine.bindThread(ticketId, other, own);
  engine.bindThread(ticketId, context, false);
  engine.threadClosed(other, 'merged', start);
  expect(repo.tickets.get(ticketId)?.ended).toBeUndefined();
  engine.threadClosed(main, 'closed', start);
  if (!own) {
    expect(repo.tickets.get(ticketId)?.ended).toBeUndefined();
    engine.threadClosed(context, 'closed', start);
  }
  expect(repo.tickets.get(ticketId)?.ended).toMatchObject({
    at: start, by: 'executor', outcome: own ? 'merged' : 'closed',
  });
});
