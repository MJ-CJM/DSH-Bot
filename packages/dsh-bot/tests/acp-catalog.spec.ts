import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { acpOperation, acpRecord, engineDirectory } from '../src/shared/acp.js';
import { catalogName, catalogArgs, catalogIds } from '../src/shared/acp-catalog.js';

describe('local engine catalog', () => {
  it.each(catalogIds)('validates fixed %s arguments and retains the on-disk adapter', (template) => {
    const spec = { template, name: catalogName(template), path: '/test/program', args: catalogArgs(template) };
    const probe = { op: 'probe', consent: true, spec };
    expect(acpOperation.safeParse(probe).success).toBe(true);
    expect(acpOperation.safeParse({ ...probe, spec: { ...spec, args: [...spec.args, '--extra'] } }).success).toBe(
      false,
    );
    expect(acpOperation.safeParse({ ...probe, consent: false }).success).toBe(false);
    const record = {
      ...spec,
      template: template === 'qwen' ? 'qwen' : 'custom',
      id: `acp:${randomUUID()}`,
      revision: randomUUID(),
      version: '1',
      fingerprint: 'test',
      state: 'pending',
    };
    expect(acpRecord.parse(record)).toEqual(record);
    if (template !== 'qwen') expect(acpRecord.safeParse({ ...record, template }).success).toBe(false);
  });

  it('allows only local discovery with no command supplied by the caller', () => {
    expect(acpOperation.safeParse({ op: 'catalog' }).success).toBe(true);
    expect(acpOperation.safeParse({ op: 'catalog', command: 'something' }).success).toBe(false);
    const data = { kind: 'engines', available: true, builtins: [], connections: [] };
    expect(engineDirectory.safeParse({ ...data, detected: { goose: '/bin/goose', kimi: null } }).success).toBe(true);
    for (const detected of [{ goose: 'goose' }, { unknown: '/bin/example' }])
      expect(engineDirectory.safeParse({ ...data, detected }).success).toBe(false);
  });
});
