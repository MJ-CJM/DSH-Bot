import { required } from '../fixtures/required.js';
import { describe, expect, it } from 'vitest';
import { command, v2Fixture } from './v2-fixtures.js';

describe('I09 durable op commit', () => {
  it('verifies the full stop ledger before a private addition, including after cold recovery', async () => {
    const f = await v2Fixture();
    try {
      const { id } = await f.alpha.save({ content: 'Stopped private note' });
      await f.alpha.forget({ id });
      const { beta } = await f.reopen();
      await beta.saveManual({ content: 'New note after restart' });
      const jobs = f.kernel.domain.table('forget_jobs');
      const [key, job] = required([...jobs.entries()][0]);
      const seq = f.kernel.seq;
      await jobs.put(key, { ...job, phase: 'cleaning', choice: 'clean' });
      await expect(beta.saveManual({ content: 'During cleaning' })).rejects.toThrow('cleanup pending');
      await jobs.put(key, job);
      const barriers = f.kernel.domain.table('barriers');
      const barrier = required(barriers.get(key));
      await barriers.put(key, { ...barrier, scope: 'shared' });
      await expect(beta.saveManual({ content: 'Shared barrier' })).rejects.toThrow('cleanup pending');
      await barriers.delete(key);
      await expect(beta.saveManual({ content: 'Missing barrier' })).rejects.toThrow('cleanup pending');
      expect(f.kernel.seq).toBe(seq);
      expect(await beta.count()).toBe(1);
    } finally { await f.close(); }
  });
  it('reuses opId exactly once and rejects a changed payload under that identity', async () => {
    const f = await v2Fixture();
    try {
      const c = command(f); const first = await f.kernel.commit(c);
      expect(await f.kernel.commit(c)).toEqual(first);
      expect(f.kernel.seq).toBe(1); expect(f.kernel.domain.table('ops').size).toBe(1);
      expect(() => f.kernel.snapshot.versions.clear()).toThrow('immutable');
      const changed = structuredClone(c); required(changed.payloads[required(c.versions[0]).contentRef]).content = 'different';
      await expect(f.kernel.commit(changed)).rejects.toThrow('opId reused');
      const serialized = JSON.stringify([...f.kernel.domain.table('ops').entries()]);
      expect(serialized).not.toContain('SYNTHETIC_V2');
    } finally { await f.close(); }
  });
  it('serializes concurrent normalized saves and enforces epoch/CAS before persistent writes', async () => {
    const f = await v2Fixture();
    try {
      const results = await Promise.all(['Ｕｓｅ  tea', 'Use\ttea'].map(content => f.alpha.save({ content })));
      expect(new Set(results.map(r => r.id)).size).toBe(1);
      const c = command(f); await f.alpha.save({ content: 'other' });
      await expect(f.kernel.commit(c)).rejects.toThrow('revision conflict');
      const { id } = required(results[0]); await f.alpha.forget({ id });
      expect(f.kernel.epoch).toBe(1); expect(f.kernel.blocked).toBe(true);
      expect((await f.alpha.list()).some(r => r.id === id)).toBe(false);
      await expect(f.alpha.save({ content: 'Use tea' })).rejects.toThrow('cleanup pending');
    } finally { await f.close(); }
  });
});
