import type { Context } from '@deepseek-ai/cordis';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { EgressChecker } from '../../src/host/data-flow/egress.js';
import { OnceGrants } from '../../src/host/data-flow/grants.js';
import { ManagedOutlets } from '../../src/host/data-flow/outlets.js';
import { groupContextId } from '../../src/host/groups/context-flow.js';
import { Groups } from '../../src/host/groups/service.js';
import { MemoryForgetting } from '../../src/host/memory/forget-service.js';
import type { DshBotRegistry } from '../../src/host/registry.js';
import { alpha, beta } from './managed-flow-fixture.js';
import { v2Fixture } from './v2-fixtures.js';

async function fixture() {
  const f = await v2Fixture();
  const flow = new ManagedOutlets(new EgressChecker(f.kernel, new OnceGrants(f.kernel), () => true));
  const saved = await f.alpha.save({ content: 'FORGET_GROUP_TARGET' });
  const group = { id: 'example-group', createdAt: 33 };
  const key = { groupId: group.id, groupCreatedAt: group.createdAt };
  const flowId = randomUUID(), deliveryId = randomUUID();
  const input = groupContextId(group.id, group.createdAt, 2, []);
  const context = groupContextId(group.id, group.createdAt, 2, [flowId]);
  const label = { readers: [alpha, beta], originTrust: 'candidate' as const, sourceVersions: [],
    restrictions: ['no-egress' as const], grants: [] };
  await flow.inherit(input, label);
  await flow.inherit(context, { ...label, groupCopies: [flowId] });
  const flows = f.kernel.domain.table('flows');
  for (const [id, session] of [[flowId, input], [deliveryId, context]] as const)
    await flows.put(id, { id, state: 'delivered',
      envelope: flow.draft('group-input', alpha, session, 'turn', { kind: 'bot', bot: alpha }, 'PRIVATE_GROUP_BODY') });
  const turn = { id: 'turn', group: key, membershipRevision: 2, inputFlowId: flowId, inputFlowSessionId: input };
  const tables = {
    groups: new Map([[group.id, group]]), turns: new Map([[turn.id, turn]]),
    deletions: new Map<string, { group: typeof key; revision: number; complete: boolean }>(),
  };
  const state = { table: (name: keyof typeof tables) => tables[name],
    deliveries: () => [{ turnId: turn.id, inputFlowId: deliveryId, inputFlowSessionId: context }] };
  const groups = Object.assign(Object.create(Groups.prototype), { state });
  const corpus: { header: { id: string } }[] = [];
  const resolveAgent = vi.fn(async (_id: string) => ({ error: { code: 'session/agent-busy' } }));
  const readSurface = vi.fn(async (_id: string) => undefined);
  const services = new Map<string, unknown>([
    ['dshBotGroups', groups], ['sessionQuery', { listSessions: async () => corpus, readSurface }],
    ['dshBotReferenceMemory', { forgetInventory: async () => ({ count: 0, stamp: '' }), forgetCleanup: async () => {} }],
  ]);
  const ctx = { get: (name: string) => services.get(name), sessionController: { resolveAgent } } as unknown as Context;
  const registry = { memoryKernel: f.kernel, memoryAdmission: { sessions: () => [], drain: async () => {} },
    config: { presetIdPrefix: 'bot-' }, directorySnapshot: () => [], cleanBotFileReferences: async () => {} } as unknown as DshBotRegistry;
  const forget = new MemoryForgetting(ctx, registry);
  vi.spyOn(forget, 'roots').mockResolvedValue({ root: f.root, files: [] });
  const preview = () => forget.previews.create({ memoryId: saved.id, mode: 'version' });
  return { input, context, flows, forget, preview, tables, key, corpus, services, flow, label, resolveAgent, readSurface,
    async close() { await forget.runner.close(); await flow.close(); flow.checker.close(); await f.close(); } };
}

it.each([false, true])('erases group copies and verifies without resolving logical inputs, deleted=%s', async deleted => {
  const f = await fixture();
  try {
    if (deleted) {
      f.tables.deletions.set(f.key.groupId, { group: f.key, revision: 4, complete: true });
      f.tables.groups.clear();
      f.tables.turns.clear();
    }
    const preview = await f.preview();
    expect(preview.sessionIds).toEqual([]);
    expect(await f.forget.choose({ choice: 'clean', previewRevision: preview.previewRevision }))
      .toMatchObject({ stopped: true, strong: true, sessions: 0 });
    expect(f.resolveAgent).not.toHaveBeenCalled();
    expect([...f.flows.entries()].map(([, row]) => row.envelope)).toEqual([undefined, undefined]);
    expect(f.flow.kernel.domain.table('flow_sessions').size).toBe(2);
    expect([...f.flow.kernel.domain.table('receipts').entries()].filter(([, r]) => r.state === 'read')).toHaveLength(2);
  } finally { await f.close(); }
});

it('keeps worker history mandatory and refuses to commit before acquiring the native maintenance owner', async () => {
  const f = await fixture();
  try {
    const worker = randomUUID();
    await f.flow.inherit(worker, f.label);
    const preview = await f.preview();
    expect(preview.sessionIds).toEqual([worker]);
    await expect(f.forget.choose({ choice: 'clean', previewRevision: preview.previewRevision })).rejects.toThrow('History unavailable');
    expect(f.readSurface).toHaveBeenCalledExactlyOnceWith(worker);
    expect(f.resolveAgent).not.toHaveBeenCalled();
    expect(f.flow.kernel.epoch).toBe(0);
    expect(f.flow.kernel.blocked).toBe(false);
    expect(f.flow.kernel.domain.table('forget_jobs').size).toBe(0);
    expect([...f.flows.entries()].every(([, row]) => row.envelope?.content === 'PRIVATE_GROUP_BODY')).toBe(true);
  } finally { await f.close(); }
});

it('refuses a native collision and never exempts a prefix or stale group digest', async () => {
  const f = await fixture();
  try {
    const fake = 'group-context-' + 'a'.repeat(64);
    await f.flow.inherit(fake, f.label);
    f.corpus.push({ header: { id: f.input } });
    const preview = await f.preview();
    expect(preview.sessionIds).toEqual([fake, f.input].sort());
    await expect(f.forget.choose({ choice: 'clean', previewRevision: preview.previewRevision })).rejects.toThrow('History unavailable');
    expect(f.flow.kernel.epoch).toBe(0);
    f.corpus.length = 0;
    const turn = f.tables.turns.get('turn');
    if (!turn) throw new Error('Missing group turn fixture');
    turn.membershipRevision++;
    expect((await f.preview()).sessionIds).toContain(f.context);
    turn.membershipRevision--;
    f.services.delete('sessionQuery');
    expect((await f.preview()).sessionIds).toContain(f.input);
  } finally { await f.close(); }
});
