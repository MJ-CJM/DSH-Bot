import type { Context } from '@deepseek-ai/cordis';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { requireValue } from './client/test-required.js';
import { ExternalDispatch } from '../src/host/external-dispatch/service.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { capabilityRequest, capabilityResult } from '../src/shared/capabilities-contract.js';
import type { DispatchRow } from '../src/shared/external-dispatch.js';

const query = { action: 'dispatchSummary' } as const;
const key = (n: number) => ({ botId: `bot-${n}`, botCreatedAt: n + 1 });
function receipt(n: number, patch: Partial<DispatchRow> = {}): DispatchRow {
  const bot = key(n % 50);
  const row: DispatchRow = {
    id: randomUUID(), bot, sessionId: `main-${bot.botId}`, executor: 'codex', createdAt: n, generation: 'private',
    memoryEpoch: 1, state: 'completed', messageId: `human-${n}`, directory: 'private', digest: 'private', ...patch,
  };
  for (const field of ['directory', 'digest', 'output', 'sentText', 'userText', 'receiptFingerprint', 'grantId']) {
    Object.defineProperty(row, field, { enumerable: true, get() { throw Error(`Summary read ${field}`); } });
  }
  return row;
}
function fixture(receipts: DispatchRow[]) {
  const data = new Map(receipts.map(r => [r.id, r]));
  const entries = vi.fn(() => data.entries());
  const get = vi.fn((id: string) => data.get(id));
  const kernel = {
    domain: { table: (name: string) => { expect(name).toBe('external_dispatches'); return { entries, get }; } },
    assertReadable: vi.fn(), assertOwnership: vi.fn(), blocked: false, epoch: 1,
  };
  const records = new Map(receipts.map(({ bot }) => [bot.botId,
    { id: bot.botId, createdAt: bot.botCreatedAt, allowedExecutors: ['codex'] }]));
  const dispatchAccessSnapshot = vi.fn((_id?: string) => records);
  const boundMainSnapshot = vi.fn((id: string) => ({ sessionId: `main-${id}` }));
  const config = { externalDispatch: { enabled: true } };
  const registry = { dispatchAccessSnapshot, config, memoryOutlets: { kernel }, mainSessions: { boundMainSnapshot } };
  const ctx = { get: vi.fn(() => { throw Error('Unexpected agent or provider lookup'); }) };
  const service = new ExternalDispatch(ctx as unknown as Context, registry as unknown as DshBotRegistry);
  return { service, get, entries, kernel, config, records, dispatchAccessSnapshot, boundMainSnapshot };
}

it('reads one metadata scan for 50 Bots and 1,000 receipts, bounds wire pages and rejects mixed revisions', () => {
  const rows = Array.from({ length: 1_000 }, (_, i) => receipt(i, i < 41 ? { state: 'unknown' } : {}));
  const f = fixture(rows);
  const start = performance.now();
  const first = f.service.summary(query);
  const ms = performance.now() - start;
  const bytes = Buffer.byteLength(JSON.stringify(first));
  console.info('M1 50 Bots / 1000 receipts:', { ms, bytes, returned: first.rows.length, scans: f.entries.mock.calls.length });
  expect(bytes).toBeLessThan(16_384);
  expect(f.entries).toHaveBeenCalledTimes(1);
  expect(f.dispatchAccessSnapshot).toHaveBeenCalledTimes(1);
  expect(f.boundMainSnapshot).toHaveBeenCalledTimes(50);
  expect(f.kernel.assertReadable).toHaveBeenCalledTimes(1);
  expect(f.kernel.assertOwnership).toHaveBeenCalledTimes(1);
  expect(capabilityResult.parse(first)).toEqual(first);
  expect(first).toMatchObject({ total: 1000, pending: 41, coverage: 'ready' });
  expect(first.rows).toHaveLength(30);
  expect(first.rows[0]?.id).toBe(rows[40]?.id);
  const second = f.service.summary({ ...query, cursor: first.next });
  expect(second).toMatchObject({ total: 1000, pending: 41, revision: first.revision });
  expect(new Set([...first.rows, ...second.rows].map(r => r.id)).size).toBe(60);
  expect(f.service.summary({ ...query, knownRevision: first.revision })).toMatchObject({ unchanged: true, rows: [] });
  expect(f.service.summary({ ...query, cursor: first.next, limit: 100 }).coverage).toBe('stale');
  requireValue(f.records.get('bot-0')).allowedExecutors = [];
  expect(f.service.summary({ ...query, cursor: first.next })).toMatchObject({ coverage: 'stale', rows: [] });
  expect(f.service.summary({ ...query, knownRevision: first.revision })).toMatchObject({ total: 980, pending: 40 });
});

it('filters by exact incarnation, permission and memory epoch before counting, with typed chat and task anchors', () => {
  const chat = { chatId: randomUUID(), timelineCommandId: 'cmd' };
  const f = fixture([
    receipt(0, chat), receipt(1, { ...chat, state: 'stopped' }), receipt(2, { ...chat, state: 'failed' }),
    receipt(3, { ...chat, state: 'review' }), receipt(4, { state: 'unknown', resolvedAt: 7 }),
    receipt(5, { state: 'running', sessionId: 'previous' }), receipt(6, { state: 'review' }),
    receipt(7, { state: 'unknown', executor: 'claude-code' }), receipt(8, { state: 'unknown', memoryEpoch: 0 }),
    receipt(9, { state: 'unknown' }), receipt(10, { state: 'unknown' }),
  ]);
  f.records.delete('bot-9');
  requireValue(f.records.get('bot-10')).createdAt++;
  const page = f.service.summary(query);
  expect(page).toMatchObject({ total: 5, pending: 1, rows: [
    { bot: key(5), state: 'unknown', chat: false, historical: true, messageId: 'human-5' },
    { bot: key(6), state: 'expired' }, { bot: key(4), state: 'unknown', resolvedAt: 7 },
    { bot: key(2), state: 'failed', chat: true, timelineCommandId: 'cmd' },
    { bot: key(1), state: 'stopped', chat: true, timelineCommandId: 'cmd' },
  ] });
  expect(page.rows.at(-1)).not.toHaveProperty('messageId');
  expect(() => f.service.summary({ ...query, bot: key(10) })).toThrow('conflict');
  f.kernel.blocked = true;
  expect(() => f.service.summary(query)).toThrow('unavailable');
  f.config.externalDispatch.enabled = false;
  expect(f.service.summary(query)).toMatchObject({ coverage: 'disabled', rows: [] });
});

it('requires Bot identity for direct lookup, rechecks access, reads only the requested row and rejects extra fields', () => {
  const row = receipt(0, { chatId: randomUUID(), timelineCommandId: 'cmd' });
  const task = receipt(0);
  const f = fixture([row, task, receipt(1)]);
  const direct = { ...query, bot: row.bot, id: row.id };
  expect(capabilityRequest.parse(direct)).toEqual(direct);
  for (const invalid of [{ ...query, id: row.id }, { ...query, limit: 101 }, { ...query, cursor: '0' },
    { ...query, output: 'bad' }, { ...direct, cursor: `${'0'.repeat(64)}:30` }])
    expect(capabilityRequest.safeParse(invalid).success).toBe(false);
  expect(f.service.summary(direct)).toMatchObject({ rows: [{ chat: true, state: 'completed', timelineCommandId: 'cmd' }] });
  expect(f.get).toHaveBeenCalledExactlyOnceWith(row.id);
  expect(f.dispatchAccessSnapshot).toHaveBeenCalledExactlyOnceWith(row.bot.botId);
  expect(f.service.summary({ ...direct, bot: key(1) }).rows).toEqual([]);
  expect(f.entries).not.toHaveBeenCalled();
  requireValue(f.records.get('bot-0')).allowedExecutors = [];
  expect(f.service.summary(direct).rows).toMatchObject([{ chat: true, timelineCommandId: 'cmd' }]);
  expect(f.service.summary({ ...direct, id:task.id }).rows).toEqual([]);
});
