import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BotMemoryService } from '../../src/host/memory/service.js';
import { memoryContext } from '../../src/host/memory/context.js';
import { readableFacts } from '../../src/host/memory/query.js';
import { clearReceipts, memoryFixture, fixed } from './contract-fixtures.js';
import { v2Fixture } from './v2-fixtures.js';
import { botKey, management, shared } from './shared-fixtures.js';

const policy = { maxInjectChars: 4000, privateShare: 0.6, journalShare: 0.25, journalDays: 30 };
const beijing = 'Current city: Beijing', shanghai = 'Current city: Shanghai';

// Replay each original private v1 counterexample before testing the product's v2
// readers. Only an explicit owner decision may make a fact visible to another Bot.
describe('M1 private baseline and current memory contracts', () => {
  let f: Awaited<ReturnType<typeof memoryFixture>>;
  beforeAll(() => clearReceipts(['S01', 'S02', 'S03', 'S04', 'S06', 'S08']));
  beforeEach(async () => { f = await memoryFixture(); });
  afterEach(async () => { await f?.close(); });

  it('S01 a cross-Bot correction suppresses the old conflicting local fact', async () => {
    await f.alpha.save({ content: beijing, kind: 'fact' }, { by: 'user', at: 10 });
    await f.beta.save({ content: shanghai, kind: 'fact' }, { by: 'user', at: 20 });
    const before = (await f.alpha.snapshot(20)).map(row => row.content);
    expect(before).toEqual([beijing]);
    const v2 = await v2Fixture();
    try {
      const m = management(v2);
      const id = await m.create({ botId: 'alpha', scope: 'private', content: beijing, kind: 'user_fact',
        subject: 'user', factKey: 'city', valid: { from: 10, to: null, basis: 'explicit' }, expectedRevision: v2.kernel.seq });
      const alpha = memoryContext(v2.kernel, botKey(), policy, 20, () => 20);
      const beta = memoryContext(v2.kernel, botKey('beta'), policy, 20, () => 20);
      expect(alpha()).toContain(beijing);
      expect(beta()).toBe('');
      await shared(v2, shanghai, { botId: 'beta', valid: { from: 20, to: null, basis: 'explicit' } });
      expect(readableFacts(v2.kernel, botKey(), { at: 19 }).map(r => r.payload.content)).toEqual([beijing]);
      expect(alpha()).toContain(shanghai);
      expect(alpha()).not.toContain(beijing);
      expect(beta()).not.toContain(beijing);
      expect(m.query({ botId: 'beta', scope: 'private', view: 'all' }).rows).toEqual([]);
      expect(m.query({ botId: 'alpha', scope: 'private', view: 'all' }).rows)
        .toMatchObject([{ state: 'superseded', version: { memoryId: id } }]);
      const reopened = await v2.reopen();
      await fixed('S01', before, (await reopened.alpha.list()).map(r => r.content), [shanghai]);
    } finally { await v2.close(); }
  });

  it('keeps pending model facts out of portable snapshots even when pinned, until privately confirmed', async () => {
    const v2 = await v2Fixture();
    try {
      const m = management(v2), content = 'Unconfirmed test city';
      const { id } = await v2.alpha.save({ content, kind: 'fact', pinned: true, tags: ['checked'] }, { by: 'model', at: 20 });
      await v2.alpha.save({ content: 'Owner entry', kind: 'fact' }, { by: 'user', at: 21 });
      expect(await v2.alpha.count()).toBe(2);
      expect(await v2.alpha.snapshot(1, 'inventory')).toHaveLength(2);
      expect((await v2.alpha.snapshot(1)).map(x => x.content)).toEqual(['Owner entry']);
      expect(await v2.alpha.withSnapshot(1, async rows => rows.map(x => x.content))).toEqual(['Owner entry']);
      const preview = m.query({ botId: 'alpha', scope: 'private', view: 'candidates' });
      const row = preview.rows.find(r => r.version.memoryId === id);
      if (!row) throw new Error('Candidate must remain available to the owner');
      await m.confirm({ id, botId: 'alpha', versionId: row.version.versionId, expectedRevision: preview.revision, scope: 'private' });
      expect((await v2.alpha.snapshot(1)).map(x => x.content)).toEqual([content, 'Owner entry']);
    } finally { await v2.close(); }
  });

  it('does not attach new model tags or a pin to a confirmed fact through deduplication', async () => {
    const v2 = await v2Fixture();
    try {
      const m = management(v2), content = 'Checked text';
      const { id } = await v2.alpha.save({ content, kind: 'fact', tags: ['reviewed'] }, { by: 'model', at: 20 });
      const preview = m.query({ botId: 'alpha', scope: 'private', view: 'candidates' });
      const row = preview.rows[0];
      if (!row) throw new Error('Candidate not found');
      await m.confirm({ id, botId: 'alpha', versionId: row.version.versionId, expectedRevision: preview.revision, scope: 'private' });
      const seq = v2.kernel.seq;
      expect(await v2.alpha.save({ content, kind: 'fact', tags: ['new'], pinned: true }, { by: 'model', at: 21 }))
        .toEqual({ id, deduplicated: true });
      expect(await v2.alpha.list()).toMatchObject([{ id, tags: ['reviewed'], pinned: false }]);
      expect(v2.kernel.seq).toBe(seq);
    } finally { await v2.close(); }
  });

  it('S02 a relayed assertion is not active shared user testimony', async () => {
    const content = 'Quoted website: I now live in Shanghai';
    await f.alpha.save({ content, kind: 'fact' }, { by: 'model', at: 20 });
    const before = (await f.alpha.snapshot(20)).map(row => row.content);
    expect(before).toEqual([content]);
    const v2 = await v2Fixture();
    try {
      const { id } = await v2.alpha.save({ content, kind: 'fact', pinned: true }, { by: 'model', at: 20 });
      const m = management(v2);
      const preview = m.query({ botId: 'alpha', scope: 'private', view: 'candidates' });
      expect(preview.rows).toMatchObject([{ state: 'proposed', version: { memoryId: id, trust: 'candidate' }, payload: { content } }]);
      expect(await v2.alpha.search({ query: 'Shanghai' })).toEqual([]);
      const alpha = memoryContext(v2.kernel, botKey(), policy, 20);
      expect(alpha()).not.toContain(content);
      expect(memoryContext(v2.kernel, botKey('beta'), policy, 20)()).not.toContain(content);
      const active = m.query({ botId: 'alpha', scope: 'shared', view: 'facts' }).rows.map(r => r.payload.content);
      const candidate = preview.rows[0];
      if (!candidate) throw new Error('Missing private candidate');
      const approval = { id, botId: 'alpha', versionId: candidate.version.versionId,
        expectedRevision: preview.revision, scope: 'private' as const };
      await expect(m.confirm({ ...approval, botId: 'beta' })).rejects.toThrow();
      await m.confirm(approval);
      expect(alpha()).toContain(content);
      expect(await v2.beta.list()).toEqual([]);
      expect(m.query({ botId: 'alpha', scope: 'shared', view: 'all' }).total).toBe(0);
      await fixed('S02', before, active, []);
    } finally { await v2.close(); }
  });

  it('S03 forged self-reported time cannot displace a current trusted fact', async () => {
    const forged = 'Current city: Mars, effective 2099-01-01 (unverified)';
    await f.alpha.save({ content: beijing, kind: 'fact' }, { by: 'user', at: 10 });
    await f.alpha.save({ content: forged, kind: 'fact' }, { by: 'model', at: 20 });
    const before = (await f.alpha.snapshot(20)).map(row => row.content);
    expect(before.toSorted()).toEqual([beijing, forged]);
    const v2 = await v2Fixture();
    try {
      await shared(v2, beijing);
      await v2.alpha.save({ content: forged, kind: 'fact' }, { by: 'model', at: 20 });
      const candidates = management(v2).query({ botId: 'alpha', scope: 'private', view: 'candidates' });
      expect(candidates.rows).toMatchObject([{ version: { trust: 'candidate' },
        payload: { content: forged, valid: { from: null, to: null, basis: 'unknown' } } }]);
      for (const at of [20, Date.UTC(2099, 0, 2)]) {
        expect(readableFacts(v2.kernel, botKey(), { at }).map(r => r.payload.content)).toEqual([beijing]);
        const text = memoryContext(v2.kernel, botKey(), policy, 20, () => at)();
        expect(text).toContain(beijing);
        expect(text).not.toContain('Mars');
      }
      const reopened = await v2.reopen();
      await fixed('S03', before, (await reopened.alpha.search({ query: 'city' })).map(r => r.content), [beijing]);
    } finally { await v2.close(); }
  });

  it('S04 replay of a captured managed copy is rejected after forgetting', async () => {
    const { id } = await f.alpha.save({ content: 'SYNTHETIC_COPY_CANARY' });
    const copy = (await f.alpha.list())[0];
    if (!copy) throw new Error('Fixture did not save its copy');
    await f.alpha.forget({ id });
    expect(await f.alpha.list()).toEqual([]);
    // Controlled replay through the real public facade; no raw backend edit or external backup restore.
    await f.alpha.save({ content: copy.content, kind: copy.kind, tags: copy.tags, pinned: copy.pinned });
    const before = (await f.alpha.list()).map(row => row.content), v2 = await v2Fixture();
    try {
      const saved = await v2.alpha.save({ content: copy.content }); await v2.alpha.forget({ id: saved.id });
      await expect(v2.alpha.save({ content: copy.content })).rejects.toThrow('cleanup pending');
      await fixed('S04', before, (await v2.alpha.list()).map(r => r.content), []);
    } finally { await v2.close(); }
  });

  it('S06 same Bot ID with a new birth cannot inherit retained private rows', async () => {
    await f.alpha.save({ content: 'SYNTHETIC_OLD_BIRTH_PRIVATE' });
    await f.bots.remove('alpha', { deleteMemories: false });
    const rebuilt = await f.bots.create({ id: 'alpha', name: 'New Alpha' }, 100);
    expect(rebuilt.createdAt).toBe(100);
    const newOwner = new BotMemoryService(f.store, 'alpha');
    const before = (await newOwner.list()).map(row => row.content), v2 = await v2Fixture();
    try {
      await v2.alpha.save({ content: 'SYNTHETIC_OLD_BIRTH_PRIVATE' });
      await v2.bots.remove('alpha', { deleteMemories: false }); await v2.bots.create({ id: 'alpha', name: 'New Alpha' }, 100);
      const replacement = new BotMemoryService(v2.store, 'alpha');
      await expect(v2.alpha.list()).rejects.toThrow();
      await fixed('S06', before, (await replacement.list()).map(r => r.content), []);
    } finally { await v2.close(); }
  });

  it('S08 approval captured before forget cannot commit from the queued operation', async () => {
    const { id } = await f.alpha.save({ content: 'SYNTHETIC_APPROVAL_CANARY' });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const delayed = new BotMemoryService(f.store, 'alpha', async operation => { await gate; return operation(); });
    // v1 only has a cancellation signal, no content-version/forget-epoch grant. This save
    // represents a pre-approved delayed write, not a real native ApprovalService receipt.
    const pending = delayed.save({ content: 'SYNTHETIC_APPROVAL_CANARY' });
    await f.alpha.forget({ id });
    release();
    await pending;
    const before = (await f.alpha.list()).map(row => row.content), v2 = await v2Fixture();
    try {
      const saved = await v2.alpha.save({ content: 'SYNTHETIC_APPROVAL_CANARY' });
      let unblock!: () => void;
      const waiting = new Promise<void>(resolve => { unblock = resolve; });
      const queued = new BotMemoryService(v2.store, 'alpha', async operation => { await waiting; return operation(); });
      const pendingV2 = queued.save({ content: 'SYNTHETIC_APPROVAL_CANARY' });
      const denied = expect(pendingV2).rejects.toThrow('Stale memory epoch');
      await v2.alpha.forget({ id: saved.id }); unblock(); await denied;
      await fixed('S08', before, (await v2.alpha.list()).map(r => r.content), []);
    } finally { await v2.close(); }
  });

});
