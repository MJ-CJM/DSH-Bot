import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ForgetPreviews, type ForgetInventory } from '../../src/host/memory/forget-preview.js';
import { ForgetRunner } from '../../src/host/memory/forget-runner.js';
import { forgetChoiceSchema } from '../../src/shared/memory-forget.js';
import { command, v2Fixture } from './v2-fixtures.js';
import { alpha, beta, flowFixture } from './managed-flow-fixture.js';

export const inventory = (): ForgetInventory => ({ sessionIds: ['alpha-session', 'beta-session', 'gamma-session'],
  historyNodes: 10, summaries: 1, copies: 3, pendingMessages: 1, conservative: true, rootInstructions: false, stamp: 1 });
describe('I15 preview closure and atomic CAS', () => {
  it.each(['stop', 'clean'] as const)('counts and retires private external turns and reviews across Bots on %s', async choice => {
    const fixture = await flowFixture();
    try {
      const { f, flow, privateId } = fixture;
      const table = f.kernel.domain.table('external_dispatches');
      const reviewId = await flow.holdForReview(flow.draft('external-dispatch', alpha, 'clean', randomUUID(),
        { kind: 'external', destination: 'codex' }, 'EXTERNAL_PREVIEW_CANARY'));
      const row = { bot: alpha, executor: 'codex' as const, sessionId: 'clean', directory: '/DO_NOT_RETURN',
        digest: 'synthetic', generation: 'synthetic', memoryEpoch: f.kernel.epoch, createdAt: 1 };
      const turn = randomUUID(), task = randomUUID(), empty = randomUUID(), oldBot = randomUUID();
      await table.put(reviewId, { ...row, id: reviewId, state: 'review' });
      await table.put(task, { ...row, id: task, bot: beta, sessionId: 'beta-session', state: 'completed', output: 'EXTERNAL_RESULT' });
      await table.put(turn, { ...row, id: turn, chatId: randomUUID(), state: 'running', userText: 'EXTERNAL_DRAFT' });
      await table.put(oldBot, { ...row, id: oldBot, bot: { ...alpha, botCreatedAt: 99 }, sessionId: 'previous-main',
        chatId: randomUUID(), state: 'completed', sentText: 'EXTERNAL_CONTEXT', output: 'EXTERNAL_TURN' });
      await table.put(empty, { ...row, id: empty, sessionId: 'already-redacted', state: 'stopped' });
      const previews = new ForgetPreviews(f.kernel, async () => inventory());
      const preview = await previews.create({ memoryId: privateId, mode: 'version' });
      expect(preview.external).toEqual({ bots: 3, sessions: 3, turns: 2, dispatches: 2 });
      expect(JSON.stringify(preview)).not.toMatch(/EXTERNAL_|DO_NOT_RETURN|previous-main/);
      const runner = new ForgetRunner(f.kernel, previews, { drain: async () => {}, history: async () => [],
        copies: async () => {}, verifyInventory: async () => [] });
      await runner.choose({ previewRevision: preview.previewRevision, choice });
      expect(table.size).toBe(5);
      expect(JSON.stringify([...table.entries()])).not.toContain('EXTERNAL_');
      expect(flow.get(reviewId).envelope).toBeUndefined();
      expect(table.get(turn)?.state).toBe('running');
      await runner.close();
    } finally { await fixture.close(); }
  });
  it.each(['before-choice', 'during-head-capture'])('requires another preview after a same-count receipt change %s', async when => {
    const f = await v2Fixture();
    try {
      const id = randomUUID(), table = f.kernel.domain.table('external_dispatches');
      const change = (output: string) => table.put(id, { id, bot: beta, sessionId: 'beta', directory: '/synthetic',
        executor: 'codex', digest: 'synthetic', generation: 'synthetic', memoryEpoch: 0, createdAt: 1, state: 'completed', output });
      await change('before');
      const saved = await f.alpha.save({ content: 'KEEP_ME' });
      const previews = new ForgetPreviews(f.kernel, async () => inventory());
      const preview = await previews.create({ memoryId: saved.id, mode: 'version' });
      if (when === 'before-choice') await change('after');
      const runner = new ForgetRunner(f.kernel, previews, {
        captureHeads: async () => { if (when === 'during-head-capture') await change('after'); return []; },
        drain: async () => {}, history: async () => [], copies: async () => {}, verifyInventory: async () => [],
      });
      await expect(runner.choose({ previewRevision: preview.previewRevision, choice: 'stop' })).rejects.toThrow(/preview/);
      expect(f.kernel.epoch).toBe(0);
      expect(f.kernel.domain.table('forget_jobs').size).toBe(0);
      expect(table.get(id)?.output).toBe('after');
      await runner.close();
    } finally { await f.close(); }
  });
  it('finds exact duplicates and transitive derived versions but keeps private Bot boundaries', async () => {
    const f = await v2Fixture();
    try {
      const first = await f.alpha.save({ content: 'SYNTHETIC_FACT' });
      const duplicate = await f.store.add({ botId: 'alpha', content: 'SYNTHETIC_FACT', kind: 'note', tags: [], pinned: false });
      const other = await f.beta.save({ content: 'SYNTHETIC_FACT' });
      const seed = f.kernel.snapshot.versions.get(first.id);
      if (!seed) throw new Error('Missing seed');
      const op = command(f, 'DERIVED');
      const derived = op.versions[0];
      if (!derived) throw new Error('Missing derived version');
      derived.labels.sourceVersions = [seed.versionId];
      await f.kernel.commit(op);
      const previews = new ForgetPreviews(f.kernel, async () => inventory());
      const one = await previews.create({ memoryId: first.id, mode: 'version' });
      expect(one.targets).toEqual([first.id]);
      const all = await previews.create({ memoryId: first.id, mode: 'related' });
      expect(all.targets).toEqual([first.id, duplicate.id, op.subjectIds[0]].sort());
      expect(all.targets).not.toContain(other.id);
      expect(JSON.stringify(all)).not.toContain('SYNTHETIC_FACT');
    } finally { await f.close(); }
  });
  it.each(['log', 'inbox', 'copy', 'history', 'root'] as const)('invalidates a preview on %s changes without committing', async change => {
    const f = await v2Fixture();
    try {
      const saved = await f.alpha.save({ content: 'KEEP_ME' }), data = inventory();
      const previews = new ForgetPreviews(f.kernel, async () => data);
      const preview = await previews.create({ memoryId: saved.id, mode: 'related' });
      if (change === 'log') await f.beta.save({ content: 'NEW_DEPENDENCY' });
      else data.stamp = { changed: change };
      const runner = new ForgetRunner(f.kernel, previews, { drain: async () => {}, captureHeads: async () => [], history: async () => [],
        copies: async () => {}, verifyInventory: async () => [] });
      await expect(runner.choose({ previewRevision: preview.previewRevision, choice: 'clean' })).rejects.toThrow(/preview|revision/i);
      expect(f.kernel.epoch).toBe(0);
      expect(f.kernel.snapshot.versions.has(saved.id)).toBe(true);
      expect(f.kernel.domain.table('forget_jobs').size).toBe(0);
    } finally { await f.close(); }
  });
  it('does not accept caller-supplied targets or verification flags', () => {
    expect(() => forgetChoiceSchema.parse({ previewRevision: randomUUID(), choice: 'clean', targets: [randomUUID()] })).toThrow();
    expect(() => forgetChoiceSchema.parse({ previewRevision: randomUUID(), choice: 'clean', verified: true })).toThrow();
  });
});
