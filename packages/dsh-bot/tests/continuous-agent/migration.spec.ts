import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { domainTable } from '@deepseek-ai/dsh-storage-domain';
import { v2Fixture } from '../deepening/v2-fixtures.js';
import { memoryDomain } from '../../src/host/memory/domain-v2.js';
it('new memory domain retains state across reopen and rejects an old strict v2 reader before silent downgrade', async () => {
  const f = await v2Fixture();
  try {
    await f.alpha.save({ content: 'MIGRATION_CANARY', kind: 'fact', tags: [], pinned: false });
    const before = f.kernel.seq; const reopened = await f.reopen(); expect(f.kernel.seq).toBe(before);
    expect((await reopened.alpha.query({ query: 'MIGRATION_CANARY' }))[0]?.content).toBe('MIGRATION_CANARY');
    const old = { ...memoryDomain, version: 2, compatibleVersions: [], tables: { ...memoryDomain.tables,
      layout: domainTable(z.strictObject({ phase: z.enum(['copied', 'ready']) })) } };
    // Open through a separate context after closing the owner is tested below by the direct public domain opener.
    await f.kernel.domain.close();
    await expect(f.ctx.storageDomain.open(old)).rejects.toThrow();
    await f.reopen(); expect(f.kernel.seq).toBe(before);
  } finally { await f.close(); }
});

it('blocks a pre-ACP v3 reader and reopens the connection under the storage-safe UUID key', async () => {
  const f = await v2Fixture();
  try {
    const key = randomUUID();
    const record = {
      id: 'acp:' + key, revision: randomUUID(), template: 'custom', name: 'Pine', args: [],
      path: '/opt/agents/pine', version: 'abc', fingerprint: 'fixture', state: 'pending',
    } as const;
    await f.kernel.domain.table('acp_connections').put(key, { ...record, args: [] });
    await f.kernel.domain.table('layout').put('acp-fence', { phase: 'ready', acpVersion: 1 });
    const old = { ...memoryDomain, tables: { ...memoryDomain.tables,
      layout: domainTable(z.strictObject({ phase: z.enum(['copied', 'ready']), extensionVersion: z.literal(3).optional() })) } };
    await f.kernel.domain.close();
    await expect(f.ctx.storageDomain.open(old)).rejects.toThrow();
    await f.reopen();
    expect(f.kernel.domain.table('acp_connections').get(key)).toEqual(record);
  } finally { await f.close(); }
});
