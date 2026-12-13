import { expect, it } from 'vitest';
import { need } from '../../src/host/common/operations.js';
import { independentPrivateCleanups } from '../../src/host/memory/cleanup-scope.js';
import { independentGroupReads, verifyGroupReads } from '../../src/host/memory/group-reads.js';
import { BotMemoryService } from '../../src/host/memory/service.js';
import { MemoryLineage } from '../../src/host/data-flow/lineage.js';
import { alpha, flowFixture } from './managed-flow-fixture.js';

it('filters the exact fact before ranking and refuses changed, foreign and stopped dependencies', async () => {
  const x = await flowFixture();
  try {
    const { kernel, store } = x.f;
    const previous = need(kernel.snapshot.versions.get(x.privateId));
    await store.update('alpha', x.privateId, { content: 'Current safe version' });
    const current = need(kernel.snapshot.versions.get(x.privateId));
    const other = await x.f.beta.save({ content: 'unrelated' });
    const stopped = need(kernel.snapshot.versions.get(other.id));
    await store.removeByBot('beta');
    const proof = need(independentPrivateCleanups(kernel, new Set(['alpha']), new Set(['worker'])));
    const include = () => independentGroupReads(kernel, proof, alpha);
    const reader = new BotMemoryService(store, 'alpha', undefined, 10, include);
    expect(include()(previous.versionId)).toBe(false);
    expect(include()(current.versionId)).toBe(true);
    expect(include()(stopped.versionId)).toBe(false);
    expect(independentGroupReads(kernel, proof, { ...alpha, botCreatedAt: 99 })(current.versionId)).toBe(false);
    expect(await reader.search({ query: 'Current' })).toMatchObject([{ id: x.privateId }]);
    const reads = new MemoryLineage(kernel);
    await reads.record('worker', [current.versionId]);
    expect(verifyGroupReads(kernel, proof, 'worker', alpha, [], [current.versionId])).toBe(true);
    expect(verifyGroupReads(kernel, proof, 'worker', alpha, [], ['unrecorded'])).toBe(false);
    expect(verifyGroupReads(kernel, proof, 'worker')).toBe(false);
    for (const parentVersionId of [stopped.versionId, current.versionId, 'unknown']) {
      proof.versions.set(current.versionId, { ...current, sourceRefs: [{ parentVersionId }] });
      expect(verifyGroupReads(kernel, proof, 'worker', alpha)).toBe(false);
      expect(await reader.search({ query: 'Current' })).toEqual([]);
      expect(await reader.list({ limit: 1 })).toMatchObject([{ id: x.sharedId }]);
    }
    proof.versions.set(current.versionId, { ...current, labels: { ...current.labels, restrictions: ['revoked'] } });
    expect(include()(current.versionId)).toBe(false);
  } finally { await x.close(); }
});

it('does not return a memory result when the read was cancelled while recording it', async () => {
  const x = await flowFixture();
  try {
    const controller = new AbortController();
    const cancelled = new Error('worker ended');
    await expect(x.f.alpha.list({}, controller.signal, async rows => {
      expect(rows.length).toBeGreaterThan(0);
      controller.abort(cancelled);
    })).rejects.toBe(cancelled);
  } finally { await x.close(); }
});
