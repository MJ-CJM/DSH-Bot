import { describe, expect, it, vi } from 'vitest';
import { ForgetPreviews } from '../../src/host/memory/forget-preview.js';
import { ForgetRunner, type ForgetIO } from '../../src/host/memory/forget-runner.js';
import { verifyLegacySaveSource } from '../../src/host/memory/legacy-forget-proof.js';
import { v2Fixture } from './v2-fixtures.js';
import { deferred } from '../fixtures/registry.js';
const inventory = async () => ({ sessionIds: ['alpha-session'], historyNodes: 1, summaries: 0,
  copies: 3, pendingMessages: 0, conservative: false, rootInstructions: false, stamp: 1 });
const io = (): ForgetIO => ({ drain: vi.fn(async () => {}), captureHeads: vi.fn(async () => []), history: vi.fn(async () => []),
  copies: vi.fn(async () => {}), verifyInventory: vi.fn(async () => []) });
describe('I18 durable two-level forgetting with explicit audited test seams', () => {
  it('announces the exact stop target before I/O and publishes the tombstone and settled job together', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'private stop target' });
      const previews = new ForgetPreviews(f.kernel, inventory);
      const runner = new ForgetRunner(f.kernel, previews, { ...io(), captureHeads: async () => ['affected'] });
      const preview = await previews.create({ memoryId: row.id, mode: 'version' });
      const states: unknown[] = [];
      f.kernel.listeners.add(intent => {
        if (f.kernel.stopped) return;
        const job = [...f.kernel.domain.table('forget_jobs').entries()][0]?.[1];
        states.push([intent?.targets, job?.phase, job?.blockedHeads, f.kernel.snapshot.versions.has(row.id),
          job && f.kernel.domain.table('barriers').get(job.id)?.state]);
      });
      await runner.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
      expect(states).toEqual([
        [[row.id], 'intent', ['affected'], true, undefined],
        [undefined, 'stopped', ['affected'], false, 'blocked'],
      ]);
    } finally { await f.close(); }
  });

  it('revokes selective admission when a pending private stop fails to commit', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'private stop target' });
      const states: unknown[] = [];
      f.kernel.listeners.add(intent => states.push([intent?.targets, f.kernel.frozen]));
      vi.spyOn(f.kernel.domain.table('ops'), 'put').mockRejectedValueOnce(new Error('synthetic I/O failure'));
      await expect(f.store.removeByBot('alpha')).rejects.toThrow('commit outcome unknown');
      expect(states).toEqual([[[row.id], false], [undefined, true]]);
      expect(() => f.kernel.snapshot).toThrow('reconciliation required');
    } finally { await f.close(); }
  });

  it('wakes callers waiting during a stop only after the durable state settles', async () => {
    const f = await v2Fixture();
    const entered = deferred(), release = deferred();
    try {
      const row = await f.alpha.save({ content: 'private stop target' });
      const ops = f.kernel.domain.table('ops'), put = ops.put.bind(ops);
      vi.spyOn(ops, 'put').mockImplementationOnce(async (id, op) => {
        entered.resolve(); await release.promise; await put(id, op);
      });
      const stopping = f.store.removeByBot('alpha');
      await entered.promise;
      expect(f.kernel.frozen).toBe(true);
      const writing = f.kernel.settlingStop;
      expect(writing).toBeInstanceOf(Promise);
      release.resolve(); await writing;
      expect(f.kernel.settlingStop).toBeUndefined();
      expect(f.kernel.snapshot.forgotten.has(row.id)).toBe(true);
      expect(await stopping).toBe(1);
    } finally { release.resolve(); await f.close(); }
  });

  it('refuses legacy retries without rewriting history or removing copies, including after reopening', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'LEGACY_FORGET_CANARY' });
      const deps = io(), previews = new ForgetPreviews(f.kernel, inventory);
      const runner = new ForgetRunner(f.kernel, previews, deps);
      const preview = await previews.create({ memoryId: row.id, mode: 'version' });
      const stopped = await runner.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
      const jobs = f.kernel.domain.table('forget_jobs'), legacy = jobs.get(stopped.id);
      if (!legacy) throw new Error('Missing legacy job fixture');
      const { blockedHeads: _heads, pendingInbox: _inbox, ...legacyFields } = legacy;
      await jobs.put(stopped.id, { ...legacyFields, choice: 'clean' });
      await runner.close();
      await f.reopen();
      const cold = new ForgetRunner(f.kernel, new ForgetPreviews(f.kernel, inventory), deps);
      await cold.recover();
      expect(await cold.resume(stopped.id)).toMatchObject({
        phase: 'blocked', stopped: true, strong: false, reasons: ['inventory', 'legacy-proof'],
      });
      for (const operation of [deps.drain, deps.history, deps.copies, deps.verifyInventory])
        expect(operation).not.toHaveBeenCalled();
      expect(f.kernel.blocked).toBe(true);
      expect(f.kernel.snapshot.forgotten.has(row.id)).toBe(true);
    } finally { await f.close(); }
  });

  it('validates an original native save without restoring its payload or advancing a stopped legacy job', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'LEGACY_TOOL_CONTENT' }, { by: 'model', sessionId: 'alpha-session', at: 1 });
      const deps = io(), previews = new ForgetPreviews(f.kernel, inventory);
      const runner = new ForgetRunner(f.kernel, previews, deps);
      const preview = await previews.create({ memoryId: row.id, mode: 'version' });
      const result = await runner.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
      const jobs = f.kernel.domain.table('forget_jobs'), saved = jobs.get(result.id);
      if (!saved) throw Error('Missing fixture job');
      const { blockedHeads: _heads, pendingInbox: _inbox, ...legacy } = saved;
      await jobs.put(result.id, legacy);
      const source = {
        header: { id: 'alpha-session', isSeeded: false, agentPreset: 'bot-alpha' },
        events: [
          { seq: 1, type: 'tool/call', data: { turn: 1, step: 1, callId: 'save', name: 'bot_memory_save',
            arguments: JSON.stringify({ content: 'LEGACY_TOOL_CONTENT' }) } },
          { seq: 2, type: 'tool/result', data: { turn: 1, step: 1,
            message: { toolCallId: 'save', content: [{ type: 'text', text: JSON.stringify({ id: row.id, deduplicated: false }) }] } } },
        ],
      } as unknown as NonNullable<Awaited<ReturnType<Parameters<typeof verifyLegacySaveSource>[3]>>>;
      await expect(verifyLegacySaveSource(f.kernel, legacy, 'bot-', async () => source)).resolves.toBe(true);
      await expect(verifyLegacySaveSource(f.kernel, legacy, 'bot-', async () => ({
        ...source, header: { ...source.header, isSeeded: true },
      }))).resolves.toBe(false);
      deps.inspectLegacy = async job => ({
        sourceVerified: await verifyLegacySaveSource(f.kernel, job, 'bot-', async () => source),
        pendingInbox: true,
      });
      expect(await runner.resume(result.id)).toMatchObject({
        phase: 'stopped', strong: false, reasons: ['legacy-proof', 'inbox'], legacySourceVerified: true,
      });
      expect(jobs.get(result.id)).toEqual(legacy);
      expect(f.kernel.domain.table('payloads').size).toBe(0);
      expect(f.kernel.blocked).toBe(true);
      expect(deps.history).not.toHaveBeenCalled();
      expect(deps.copies).not.toHaveBeenCalled();
    } finally { await f.close(); }
  });

  it('stop choice commits a tombstone, excludes payloads, and never claims strong verification', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'SYNTHETIC_ERASE_ME' });
      const version = f.kernel.snapshot.versions.get(row.id);
      if (!version) throw new Error('Missing version');
      await f.kernel.domain.table('migration_items').put('SYNTHETIC_OLD_ID', {
        legacyId: 'SYNTHETIC_OLD_ID', memoryId: row.id, versionId: version.versionId,
        contentRef: version.contentRef, opId: row.id, quarantine: false,
      });
      const previews = new ForgetPreviews(f.kernel, inventory), deps = io();
      const runner = new ForgetRunner(f.kernel, previews, deps);
      const preview = await previews.create({ memoryId: row.id, mode: 'related' });
      const result = await runner.choose({ previewRevision: preview.previewRevision, choice: 'stop' });
      expect(result).toMatchObject({ stopped: true, strong: false, phase: 'stopped' });
      expect(deps.history).not.toHaveBeenCalled(); expect(f.kernel.blocked).toBe(true);
      expect(f.kernel.domain.table('payloads').size).toBe(0);
      expect(f.kernel.domain.table('migration_items').size).toBe(0);
      expect(JSON.stringify([...f.kernel.domain.table('forget_jobs').entries()])).not.toContain('SYNTHETIC_ERASE_ME');
      const reopened = await f.reopen();
      expect(f.kernel.blocked).toBe(true); expect(await reopened.alpha.list({})).toEqual([]);
      expect(f.kernel.snapshot.forgotten.has(row.id)).toBe(true);
    } finally { await f.close(); }
  });
  it('keeps unreachable copies blocked through cold recovery; retry is idempotent after verification', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'COPY_CANARY' });
      const previews = new ForgetPreviews(f.kernel, inventory), deps = io();
      deps.copies = vi.fn(async () => { throw new Error('offline'); });
      const runner = new ForgetRunner(f.kernel, previews, deps);
      const p = await previews.create({ memoryId: row.id, mode: 'version' });
      const blocked = await runner.choose({ previewRevision: p.previewRevision, choice: 'clean' });
      expect(blocked).toMatchObject({ stopped: true, strong: false, phase: 'blocked', reasons: ['copies'] });
      await runner.close(); await f.reopen();
      const healthy = io(), cold = new ForgetRunner(f.kernel, new ForgetPreviews(f.kernel, inventory), healthy);
      await cold.recover();
      expect(cold.status(blocked.id).strong).toBe(true); expect(f.kernel.blocked).toBe(false);
      const count = f.kernel.domain.table('receipts').size;
      await cold.resume(blocked.id); await cold.recover();
      expect(f.kernel.domain.table('receipts').size).toBe(count);
      expect(healthy.copies).toHaveBeenCalledTimes(1);
      expect(f.kernel.domain.table('payloads').size).toBe(0);
    } finally { await f.close(); }
  });
  it('does not release after a failed barrier write and reconciles the same receipt on reopen', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'SAFE_TEST' });
      const previews = new ForgetPreviews(f.kernel, inventory), runner = new ForgetRunner(f.kernel, previews, io());
      const p = await previews.create({ memoryId: row.id, mode: 'version' });
      const table = f.kernel.domain.table('barriers'), put = table.put.bind(table);
      const spy = vi.spyOn(table, 'put').mockImplementation(async (key, value) => {
        if (value.state === 'verified') throw new Error('synthetic barrier write failure');
        await put(key, value);
      });
      await expect(runner.choose({ previewRevision: p.previewRevision, choice: 'clean' })).rejects.toThrow('barrier write failure');
      expect(f.kernel.blocked).toBe(true); spy.mockRestore(); await f.reopen();
      const cold = new ForgetRunner(f.kernel, new ForgetPreviews(f.kernel, inventory), io());
      await cold.recover(); expect(f.kernel.blocked).toBe(false);
      expect(cold.statuses()[0]?.strong).toBe(true);
    } finally { await f.close(); }
  });
  it('retains the durable Inbox dependency even when a reopened native queue appears empty', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'PENDING_INBOX_TARGET' });
      const previews = new ForgetPreviews(f.kernel, async () => ({ ...await inventory(), pendingMessages: 1 }));
      const runner = new ForgetRunner(f.kernel, previews, io());
      const p = await previews.create({ memoryId: row.id, mode: 'version' });
      const stopped = await runner.choose({ previewRevision: p.previewRevision, choice: 'clean' });
      expect(stopped).toMatchObject({ strong: false, phase: 'blocked', reasons: ['inbox'] });
      await runner.close(); await f.reopen();
      const cold = new ForgetRunner(f.kernel, new ForgetPreviews(f.kernel, inventory), io());
      await cold.recover();
      expect(cold.status(stopped.id)).toMatchObject({ strong: false, phase: 'blocked', reasons: ['inbox'] });
      expect(f.kernel.blocked).toBe(true);
    } finally { await f.close(); }
  });
  it('retains system-head/raw-read/inventory reasons and leaves strong false', async () => {
    const f = await v2Fixture();
    try {
      const row = await f.alpha.save({ content: 'SYSTEM_CANARY' });
      const previews = new ForgetPreviews(f.kernel, inventory), deps = io();
      deps.history = async () => ['system-head', 'raw-read-policy']; deps.verifyInventory = async () => ['inventory'];
      const runner = new ForgetRunner(f.kernel, previews, deps), p = await previews.create({ memoryId: row.id, mode: 'version' });
      const result = await runner.choose({ previewRevision: p.previewRevision, choice: 'clean' });
      expect(result.strong).toBe(false); expect(result.reasons).toEqual(['system-head', 'raw-read-policy', 'inventory', 'history']);
      expect(f.kernel.blocked).toBe(true);
    } finally { await f.close(); }
  });
});
