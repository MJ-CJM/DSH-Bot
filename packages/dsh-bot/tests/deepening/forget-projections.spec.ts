import { randomUUID } from 'node:crypto';
import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { describe, expect, it, vi } from 'vitest';
import { digest } from '../../src/host/common/operations.js';
import { EgressChecker } from '../../src/host/data-flow/egress.js';
import { OnceGrants } from '../../src/host/data-flow/grants.js';
import { ManagedOutlets } from '../../src/host/data-flow/outlets.js';
import { MemoryForgetting } from '../../src/host/memory/forget-service.js';
import type { DshBotRegistry } from '../../src/host/registry.js';
import type { DataLabel } from '../../src/shared/data-flow.js';
import { fixture } from './fixtures.js';
import { alpha, beta } from './managed-flow-fixture.js';
import { v2Fixture } from './v2-fixtures.js';

const peer: DataLabel = { readers: [alpha, beta], originTrust: 'candidate', sourceVersions: [], grants: [], restrictions: [] };
const group: DataLabel = { ...peer, restrictions: ['no-egress'] };
async function setup(query = true) {
  const f = await fixture(), v = await v2Fixture();
  const flow = new ManagedOutlets(new EgressChecker(v.kernel, new OnceGrants(v.kernel), () => true));
  const memory = await v.alpha.save({ content: 'UNRELATED_PRIVATE_CONTENT' });
  const archived: string[] = [];
  const parents = new Map<string, string>();
  const mains = new Set<string>();
  const removed = new Set<string>();
  const retained = new Set<string>();
  f.ctx.provide('dshBotGroups', {
    groupContextIds: (candidates: ReadonlyMap<string, readonly string[]>) =>
      new Set([...candidates.keys()].filter(id => retained.has(id))),
  } as unknown as Context['dshBotGroups']);
  const readSurface = vi.fn().mockRejectedValue(new Error('Missing native history'));
  if (query) f.ctx.provide('sessionQuery', { listSessions: async () => archived.map(id => ({ header: { id, parentSession: parents.get(id) } })),
    readSurface } as unknown as Context['sessionQuery']);
  const service = new MemoryForgetting(f.ctx, { memoryKernel: v.kernel,
    mainSessions: { boundSessionIds: () => [...mains], removals: { isRemoved: (id: string) => removed.has(id) } },
    memoryAdmission: { sessions: () => [], protect: vi.fn(), drain: async () => {} },
    config: { presetIdPrefix: 'bot-' }, directorySnapshot: () => [] } as unknown as DshBotRegistry);
  vi.spyOn(service, 'roots').mockResolvedValue({ root: v.root, files: [] });
  return { v, f, retained, archived, parents, mains, removed, flow, readSurface, service,
    preview: () => service.previews.create({ memoryId: memory.id, mode: 'version' }),
    async close() { await service.runner.close(); await flow.close(); flow.checker.close(); await f.close(); await v.close(); } };
}

describe('Memory forgetting after native main session removal', () => {
  it('allows stopping use of a memory after verified removal without losing its native read receipt', async () => {
    const x = await setup();
    try {
      const id = 'removed-main';
      x.mains.add(id);
      x.removed.add(id);
      const receipt = randomUUID();
      const read = { id: receipt, state: 'read' as const, sessionId: id, versionIds: [], epoch: x.v.kernel.epoch };
      await x.v.kernel.domain.table('receipts').put(receipt, read);
      const preview = await x.preview();
      expect(preview.sessionIds).toEqual([]);
      const result = await x.service.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
      expect(result).toMatchObject({ stopped: true, sessions: 0 });
      expect(x.readSurface).not.toHaveBeenCalled();
      expect(x.v.kernel.domain.table('receipts').get(receipt)).toMatchObject(read);
    } finally { await x.close(); }
  });

  it('follows descendants before excluding a removed parent, even with reverse inventory order', async () => {
    const x = await setup();
    try {
      x.mains.add('removed-main');
      x.removed.add('removed-main');
      x.parents.set('child', 'removed-main');
      x.parents.set('grandchild', 'child');
      x.archived.push('grandchild', 'child');
      const preview = await x.preview();
      expect(preview.sessionIds).toEqual(['child', 'grandchild']);
      await expect(x.service.choose({ previewRevision: preview.previewRevision, choice: 'stop' }))
        .rejects.toThrow('Missing native history');
      expect(x.readSurface).toHaveBeenCalledExactlyOnceWith(SessionId('child'));
      expect(x.v.kernel.snapshot.forgotten.size).toBe(0);
    } finally { await x.close(); }
  });

  it('checks a missing main without a confirmed removal, even if another main was removed', async () => {
    const x = await setup();
    try {
      x.mains.add('missing-main');
      x.mains.add('removed-main');
      x.removed.add('removed-main');
      const preview = await x.preview();
      expect(preview.sessionIds).toEqual(['missing-main']);
      await expect(x.service.choose({ previewRevision: preview.previewRevision, choice: 'stop' }))
        .rejects.toThrow('Missing native history');
      expect(x.readSurface).toHaveBeenCalledExactlyOnceWith(SessionId('missing-main'));
      expect(x.v.kernel.snapshot.forgotten.size).toBe(0);
    } finally { await x.close(); }
  });

  it('requires a native inventory even with a removal receipt', async () => {
    const x = await setup(false);
    try {
      x.mains.add('removed-main');
      x.removed.add('removed-main');
      expect((await x.preview()).sessionIds).toEqual(['removed-main']);
    } finally { await x.close(); }
  });

  it.each(['inventory', 'live agent', 'loaded session', 'revoked proof'] as const)(
    'rechecks the preview and restores main history checks on %s', async change => {
      const x = await setup();
      try {
        const id = 'returned-main';
        x.mains.add(id);
        x.removed.add(id);
        const preview = await x.preview();
        expect(preview.sessionIds).toEqual([]);
        if (change === 'inventory') x.archived.push(id);
        if (change === 'live agent') await x.f.harness.create(SessionId(id), { provider: 'dp-fixture', model: 'mock' });
        if (change === 'loaded session') x.f.ctx.sessions.create(SessionId(id), { meta: { createdAt: 20, agentPreset: 'bot-alpha' } });
        if (change === 'revoked proof') x.removed.delete(id);
        await expect(x.service.choose({ previewRevision: preview.previewRevision, choice: 'stop' })).rejects.toThrow('preview changed');
        expect((await x.preview()).sessionIds).toEqual([id]);
        expect(x.readSurface).not.toHaveBeenCalled();
        expect(x.v.kernel.snapshot.forgotten.size).toBe(0);
      } finally { await x.close(); }
    });
});

describe('Memory forgetting distinguishes native history from managed outlet labels', () => {
  it('stops an unrelated private memory after group, guest, relay, task and peer traffic', async () => {
    const x = await setup();
    try {
      const context = 'group-context-' + digest(['group', 1, 1, []]);
      const withCopies = 'group-context-' + digest('copies');
      x.retained.add(context);
      x.retained.add(withCopies);
      await x.flow.inherit(context, group);
      await x.flow.inherit(context, peer);
      await x.flow.inherit(withCopies, { ...group, groupCopies: [randomUUID()] });
      await x.flow.inherit('guest-question-' + digest('guest'), group);
      await x.flow.inherit('group-relay-' + digest('relay'), peer);
      await x.flow.inherit('task-material-' + digest('file'), peer);
      await x.flow.inherit('peer-query-' + randomUUID(), peer);
      await x.flow.inherit('peer-status-' + randomUUID(), peer);
      const preview = await x.preview();
      expect(preview.sessionIds).toEqual([]);
      const result = await x.service.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
      expect(result.stopped).toBe(true);
      expect(x.readSurface).not.toHaveBeenCalled();
      expect(x.flow.label(context)).toEqual(group);
      expect([...x.v.kernel.domain.table('receipts').entries()].filter(([, r]) => r.state === 'read')).toHaveLength(7);
    } finally { await x.close(); }
  });

  it('retains unconfirmed readers and native sessions even with a matching projection key and label', async () => {
    const x = await setup();
    try {
      const unlabeled = 'group-context-' + digest('missing'), receipt = randomUUID();
      await x.v.kernel.domain.table('receipts').put(receipt, { id: receipt, state: 'read',
        sessionId: unlabeled, versionIds: [], epoch: x.v.kernel.epoch });
      const archived = 'group-context-' + digest('archived'), live = 'group-relay-' + digest('live');
      const malformed = 'group-context-partial', mismatch = 'guest-question-' + digest('mismatch');
      const contaminated = 'group-context-' + digest('version');
      await x.flow.inherit(archived, group); x.archived.push(archived);
      await x.flow.inherit(live, peer);
      await x.f.harness.create(SessionId(live), { provider: 'dp-fixture', model: 'mock' });
      await x.flow.inherit(malformed, group);
      await x.flow.inherit(mismatch, peer);
      await x.flow.inherit(contaminated, { ...group, sourceVersions: [randomUUID()] });
      const preview = await x.preview();
      expect(preview.sessionIds).toEqual([archived, live, malformed, mismatch, unlabeled, contaminated].sort());
      await expect(x.service.choose({ previewRevision: preview.previewRevision, choice: 'stop' }))
        .rejects.toThrow('Missing native history');
      expect(x.v.kernel.snapshot.forgotten.size).toBe(0);
    } finally { await x.close(); }
  });

  it('revalidates the complete inventory and the projection receipts before commit', async () => {
    const x = await setup();
    try {
      const key = 'group-context-' + digest('source');
      x.retained.add(key);
      await x.flow.inherit(key, group);
      const preview = await x.preview();
      await x.flow.inherit('guest-question-' + digest('later'), group);
      await expect(x.service.choose({ previewRevision: preview.previewRevision, choice: 'stop' })).rejects.toThrow('preview changed');
      const updated = await x.preview();
      x.archived.push(key);
      await expect(x.service.choose({ previewRevision: updated.previewRevision, choice: 'stop' })).rejects.toThrow('preview changed');
      expect(x.v.kernel.snapshot.forgotten.size).toBe(0);
    } finally { await x.close(); }
  });

  it('requires a native inventory before excluding any projection', async () => {
    const x = await setup(false);
    try {
      const id = 'group-context-' + digest('no-query');
      await x.flow.inherit(id, group);
      expect((await x.preview()).sessionIds).toEqual([id]);
    } finally { await x.close(); }
  });

  it('keeps every version of a deferred notice covered by its original native reader', async () => {
    const x = await setup();
    try {
      const key = 'proactive-notice-' + digest(randomUUID());
      const label = { ...peer, sourceVersions: [randomUUID()] };
      await x.flow.inherit(key, label);
      expect((await x.preview()).sessionIds).toEqual([key]);
      await x.flow.inherit('original-work', label);
      x.archived.push('original-work');
      expect((await x.preview()).sessionIds).toEqual(['original-work']);
    } finally { await x.close(); }
  });
});
