import { fork } from 'node:child_process';
import { once } from 'node:events';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { expect, it, vi } from 'vitest';
import { GroupMessages } from '../src/host/groups/messages.js';
import { groupsDomain } from '../src/host/groups/model.js';
import type { GroupRoots } from '../src/host/groups/roots.js';
import { GroupState } from '../src/host/groups/state.js';
import { Config } from '../src/host/registry-config.js';
import { historyResultSchema } from '../src/shared/group-history.js';
import { groupsSpec } from '../src/shared/groups-contract.js';
import { GROUP_ROOT_PRESET, groupDeliverySchema, groupKey, groupRecordSchema, groupTurnSchema,
  type GroupDelivery, type GroupTurn } from '../src/shared/groups.js';
import { alpha, withIntegrations } from './integration-support.js';

const group = groupRecordSchema.parse({
  id: 'history', operationId: 'op', createDigest: 'digest', createdAt: 1, updatedAt: 1, schemaVersion: 1,
  name: 'History', rootSessionId: 'root', rootPresetId: GROUP_ROOT_PRESET, cwd: '/group',
  mode: 'natural', membershipRevision: 1, revision: 1, archived: false, state: 'ready',
});
const key = groupKey(group);
function makeSession() {
  const id = SessionId(group.rootSessionId);
  return Session.create(id, undefined, { id, version: 4, createdAt: 1, isSeeded: false, cwd: group.cwd, agentPreset: GROUP_ROOT_PRESET });
}

function append(session: Session, i: number) {
  const id = `turn:${i}`;
  const input = session.append('user/message', createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: `Question ${i}` }],
  }), { surfaceOp: 'append' });
  const reply = session.append('user/message', createUserMessage({
    source: { kind: 'dsh-bot-group', group: key, turnId: id, memberId: 'member:alpha',
      speaker: { bot: alpha, name: 'Alpha' }, replyTo: input.data.id, causeId: id, stopReason: 'completed' },
    content: [{ type: 'text', text: `Answer ${i}` }],
  }), { surfaceOp: 'append' });
  const turn = groupTurnSchema.parse({
    id, group: key, inputMessageId: input.data.id, inputSeq: input.seq, state: 'completed',
    mode: 'natural', operationId: `op:${i}`, requestDigest: 'digest', revision: 1, schemaVersion: 1, createdAt: i + 1, updatedAt: i + 1,
    orderedMemberIds: ['member:alpha'], contextThroughSeq: input.seq - 1, membershipRevision: 1,
  });
  const delivery = groupDeliverySchema.parse({
    id: `${id}:0`, ordinal: 0, turnId: id, state: 'completed', memberId: 'member:alpha', bot: alpha,
    botRevision: 1, presetId: 'bot-alpha', contextOutputMessageIds: [], contextTruncated: false,
    outputMessageId: reply.data.id, outputSeq: reply.seq, revision: 1,
  });
  return { turn, delivery };
}

function history(state: GroupState, session: Session) {
  state.roots.set(group.id, { ownership: 'borrowed', agent: { session } as Agent });
  return new GroupMessages(state, { restore: async () => {} } as unknown as GroupRoots);
}

// A separate Node process mounts the same Gateway and client query code as the
// desktop plugin. Only the IPC transport and host dispatch are test adapters.
async function measureClient(reader: GroupMessages, total: number, samples: number) {
  const client = fork(new URL('./fixtures/group-history-client.mjs', import.meta.url),
    [JSON.stringify({ key, total, samples })], { execArgv: [], timeout: 45_000 });
  const closed = once(client, 'close');
  const method = 'dshBot.groups/historyPage';
  const spec = groupsSpec.methods[method];
  type Request = { type: 'client-request'; rpcId: string; method: string; payload: { args: { group: unknown; query: unknown } } };
  let results: unknown;
  let failure: unknown;
  client.on('message', async (request: Request | { type: 'measured'; results: unknown }) => {
    try {
      if (request.type === 'measured') { results = request.results; return; }
      if (request.method !== method) throw Error('Unexpected method');
      const group = spec.parameters[0].codec.decode(request.payload.args.group);
      const query = spec.parameters[1].codec.decode(request.payload.args.query);
      const value = spec.result.encode(await reader.historyPage(group, query));
      client.send({ type: 'server-response', rpcId: request.rpcId, result: { ok: true, value } });
    } catch (error) {
      failure = error;
      client.kill();
    }
  });
  const [code] = await closed;
  if (failure) throw failure;
  expect(code).toBe(0);
  expect(results).toHaveLength(3);
  return results;
}

// Seed the documented JSON single-unit format inside a fresh test directory,
// then reopen with the actual DSH storage plugin. Do not gate CI on wall time.
it('projects the latest and an earlier page without replaying every completed delivery', () => withIntegrations(async f => {
  const benchmark = process.env.DSH_BOT_HISTORY_BENCH === '1';
  const total = benchmark ? 10_000 : 120;
  const session = makeSession();
  const turns: Record<string, GroupTurn> = {}, deliveries: Record<string, GroupDelivery> = {};
  for (let i = 0; i < total; i++) {
    const pair = append(session, i);
    turns[pair.turn.id] = pair.turn;
    deliveries[pair.delivery.id] = pair.delivery;
  }
  const unit = { name: groupsDomain.name, version: groupsDomain.version };
  await writeFile(join(f.root, `${unit.name}.json`), JSON.stringify({ unit, global: null, tables: {
    turns, deliveries, groups: { [group.id]: group },
  } }), { flag: 'wx' });
  Object.assign(f.registry, { config: Config({ dataDir: f.root }) });
  const open = performance.now();
  const domain = await f.ctx.storageDomain.open(groupsDomain);
  const start = performance.now();
  const state = new GroupState(f.ctx, f.registry, domain, vi.fn());
  const indexMs = performance.now() - start;
  try {
    const reader = history(state, session);
    const gateway = await measureClient(reader, total, benchmark ? 9 : 1);
    if (benchmark) console.log('GROUP_GATEWAY', JSON.stringify({ total, openMs: start - open, indexMs, gateway }));
    const probes = [
      { scope: 'messages', limit: 1 },
      { scope: 'messages', beforeSeq: turns['turn:2']?.inputSeq, limit: 2 },
      { scope: 'messages', limit: 100 },
      { scope: 'activity' },
    ] as const;
    for (const query of probes) {
      const value = await reader.historyPage(key, query);
      historyResultSchema.parse(value);
      const elapsed = [];
      for (let i = 0; i < (benchmark ? 9 : 1); i++) {
        const at = performance.now();
        await reader.historyPage(key, query);
        elapsed.push(performance.now() - at);
      }
      const deliveryReads = vi.spyOn(state.table('deliveries'), 'get');
      const turnReads = vi.spyOn(state.table('turns'), 'get');
      await reader.historyPage(key, query);
      const counts = { turns: turnReads.mock.calls.length, deliveries: deliveryReads.mock.calls.length };
      turnReads.mockRestore();
      deliveryReads.mockRestore();
      if (benchmark) console.log('GROUP_WINDOW', JSON.stringify({ total, events: session.seq, query,
        indexMs, medianMs: elapsed.sort((a, b) => a - b)[Math.floor(elapsed.length / 2)], counts, bytes: Buffer.byteLength(JSON.stringify(value)) }));
      const limit = query.scope === 'messages' ? query.limit : 0;
      expect(counts.turns).toBeLessThanOrEqual(2 * limit + 2);
      expect(counts.deliveries).toBeLessThanOrEqual(limit + 1);
      expect(value.view.latest?.seq).toBe(session.seq - 1);
      if (query.scope === 'messages') {
        expect(value.view.messages).toHaveLength(query.limit);
        expect(value.view.messages.at(-1)?.text).toBe(`Answer ${query.limit === 2 ? 1 : total - 1}`);
        expect(value.view.deliveries).toHaveLength(Math.ceil(query.limit / 2));
      } else expect(value.view.turns).toHaveLength(0);
    }
  } finally {
    state.closeIndex();
    await domain.close();
  }
}), 60_000);

it('rebuilds after reopen and tracks additions, replacements, publication and deletion without caching reader grants', () =>
  withIntegrations(async f => {
    const flowId = crypto.randomUUID();
    const held = { id: flowId, state: 'awaiting-approval' };
    Object.defineProperty(held, 'envelope', { get() { throw Error('Private body was read'); } });
    const flows = new Map<string, object>([[flowId, held]]);
    const kernel = { assertReadable() {}, assertOwnership() {}, domain: { table: () => flows } };
    Object.assign(f.registry, { config: Config({ dataDir: f.root }), memoryKernel: kernel, memoryOutlets: { kernel } });
    const session = makeSession();
    const open = async () => new GroupState(f.ctx, f.registry, await f.ctx.storageDomain.open(groupsDomain), vi.fn());
    let state = await open();
    try {
      await state.table('groups').put(group.id, group);
      const first = append(session, 0), second = append(session, 1);
      const running = { ...second.turn, state: 'running' as const };
      await state.putTurn(first.turn);
      await state.putTurn(running);
      await state.putDelivery({ ...first.delivery, state: 'failed', outputMessageId: undefined, outputSeq: undefined,
        reasonCode: 'export-approval-required', exportFlowId: flowId });
      await state.putDelivery(second.delivery);
      const firstPage = await history(state, session).historyPage(key, { scope: 'activity' });
      expect(firstPage.view.exportPendingCount).toBe(1);
      expect(firstPage.view.running).toBe(true);
      state.closeIndex();
      await state.domain.close();
      state = await open();
      const reader = history(state, session);
      const activity = async () => (await reader.historyPage(key, { scope: 'activity' })).view;
      expect(await activity()).toEqual(firstPage.view);
      const next = (await reader.historyPage(key, { scope: 'activity', limit: 1 })).nextTurn;
      expect(next).toBe(second.turn.id);
      await state.putTurn(second.turn);
      const older = await reader.historyPage(key, { scope: 'activity', beforeTurnId: next });
      expect(older.view.turns.map(t => t.id)).toEqual([first.turn.id]);
      expect(older.view.running).toBe(false);
      expect((await reader.list())[0]).toMatchObject({ exportPendingCount: 1, running: false });
      await state.table('groups').put(group.id, { ...group, membershipRevision: 2 });
      expect((await activity()).exportPendingCount).toBe(0);
      expect((await activity()).turns).toHaveLength(1);
      flows.set(flowId, { id: flowId, state: 'cancelled' });
      expect((await activity()).turns).toHaveLength(0);
      await state.putDelivery({ ...first.delivery, state: 'unknown', reasonCode: 'native-failure',
        outputMessageId: undefined, outputSeq: undefined });
      expect((await activity()).turns.map(t => t.id)).toEqual([first.turn.id]);
      await state.table('deliveries').delete(first.delivery.id);
      expect((await activity()).turns).toHaveLength(0);
      await state.putDelivery({ ...first.delivery, codexThread: 'private-thread',
        codex: { memberId: 'member:alpha', once: false, write: false, instructions: false, scope: 'owner-scope' } });
      const query = { scope: 'message', messageId: first.turn.inputMessageId };
      expect((await reader.historyPage(key, query, true)).view.deliveries[0]?.codex?.scope).toBe('owner-scope');
      const member = await reader.historyPage(key, query, false);
      expect(member.view.deliveries[0]?.codex?.scope).toBe('redacted');
      expect(JSON.stringify(member)).not.toContain('private-thread');
      await state.putTurn({ ...first.turn, inputMessageId: 'different-input' });
      expect(await reader.hasMessage(key, first.turn.inputMessageId)).toBe(false);
      await state.putTurn({ ...first.turn, state: 'paused', group: { ...key, groupCreatedAt: 2 } });
      expect(await reader.hasMessage(key, first.turn.inputMessageId)).toBe(false);
      expect((await activity()).turns).toHaveLength(0);
      await state.putTurn({ ...first.turn, state: 'paused' });
      expect(await reader.hasMessage(key, first.turn.inputMessageId)).toBe(true);
      expect((await activity()).turns).toHaveLength(1);
      await state.table('turns').delete(first.turn.id);
      expect(await reader.hasMessage(key, first.turn.inputMessageId)).toBe(false);
      expect((await activity()).turns).toHaveLength(0);
    } finally {
      state.closeIndex();
      await state.domain.close();
    }
  }), 30_000);

it('seeks past non-message events and rechecks guest release even when the session snapshot has not changed', () =>
  withIntegrations(async f => {
    Object.assign(f.registry, { config: Config({ dataDir: f.root }) });
    const session = makeSession();
    const state = new GroupState(f.ctx, f.registry, await f.ctx.storageDomain.open(groupsDomain), vi.fn());
    try {
      const reader = history(state, session);
      await state.table('groups').put(group.id, group);
      const first = append(session, 0);
      await state.putTurn(first.turn);
      await state.putDelivery(first.delivery);
      session.append('turn/start', { turn: 1 });
      const input = session.append('user/message', createUserMessage({
        source: { kind: 'user' }, content: [{ type: 'text', text: 'Question for a guest' }],
      }), { surfaceOp: 'append' });
      const id = 'turn:guest';
      await state.putTurn({ ...first.turn, id, inputMessageId: input.data.id, inputSeq: input.seq,
        guestQuestion: { bot: alpha, name: 'Guest' }, operationId: 'ask-guest', createdAt: 2 });
      const reply = session.append('user/message', createUserMessage({
        source: { kind: 'dsh-bot-group', group: key, turnId: id, memberId: 'guest:alpha', guestReply: true,
          speaker: { bot: alpha, name: 'Guest' }, replyTo: input.data.id, causeId: id, stopReason: 'completed' },
        content: [{ type: 'text', text: 'Released answer' }],
      }), { surfaceOp: 'append' });
      const receipt = { ...first.delivery, id: `${id}:0`, turnId: id, outputMessageId: reply.data.id, outputSeq: reply.seq };
      const recent = async () => (await reader.historyPage(key, { scope: 'messages', limit: 1 })).view;
      expect((await recent()).latest?.seq).toBe(input.seq);
      await state.putDelivery(receipt);
      expect((await recent()).latest?.seq).toBe(reply.seq);
      expect(await reader.hasMessage(key, reply.data.id)).toBe(true);
      const earlier = await reader.historyPage(key, { scope: 'messages', beforeSeq: input.seq, throughSeq: reply.seq, limit: 2 });
      expect(earlier.view.messages.map(row => row.text)).toEqual(['Question 0', 'Answer 0']);
      expect(earlier.view.hasEarlier).toBe(false);
      await state.putDelivery({ ...receipt, state: 'cancelled' });
      expect((await recent()).latest?.seq).toBe(input.seq);
      expect(await reader.hasMessage(key, reply.data.id)).toBe(false);
      await expect(reader.markRead(key, reply.seq, 0)).rejects.toMatchObject({ code: 'dsh-bot/invalid' });
      await expect(reader.historyPage(key, { scope: 'messages', throughSeq: reply.seq })).rejects.toMatchObject({ code: 'dsh-bot/recovery-needed' });
      expect((await reader.historyPage(key, { scope: 'message', messageId: reply.data.id })).view.messages).toHaveLength(0);
      expect((await reader.historyPage(key, { scope: 'messages', beforeSeq: 0 })).view.messages).toHaveLength(0);
      await expect(reader.markRead(key, input.seq, 0)).resolves.toBe(true);
      state.closeIndex();
      await expect(recent()).rejects.toMatchObject({ code: 'dsh-bot/unavailable' });
    } finally {
      state.closeIndex();
      await state.domain.close();
    }
  }), 30_000);
