import { consolidationReadable } from '../memory/consolidation-source.js';
import { randomUUID } from 'node:crypto';
import type { DataLabel } from '../../shared/data-flow.js';
import type { MemoryVersion } from '../../shared/memory-v2.js';
import type { MemoryKernel } from '../memory/op-log.js';
import { mergeLabels, unknownLabel } from './labels.js';

/** Durable, monotone session taint. Cleanup cannot narrow it without a separately verified recomputation. */
export class MemoryLineage {
  constructor(private readonly kernel: MemoryKernel) {}
  seen(sessionId: string): string[] {
    return [...new Set([...this.kernel.domain.table('receipts').entries()]
      .filter(([, r]) => r.sessionId === sessionId && r.state === 'read').flatMap(([, r]) => r.versionIds))];
  }
  versions(versionIds: readonly string[]): Map<string, MemoryVersion> {
    const ids = new Set(versionIds), found = new Map<string, MemoryVersion>();
    if (!ids.size) return found;
    for (const [, op] of this.kernel.domain.table('ops').entries()) {
      for (const v of op.versions) if (ids.has(v.versionId)) found.set(v.versionId, v);
    }
    return found;
  }
  label(versionIds: string[]): DataLabel {
    const found = new Map<string, DataLabel>();
    for (const [versionId, v] of this.versions(versionIds)) {
      found.set(versionId, { ...v.labels, sourceVersions: [...new Set([...v.labels.sourceVersions, v.versionId])],
        restrictions: this.kernel.snapshot.forgotten.has(v.memoryId) || !consolidationReadable(this.kernel, v) ? [...v.labels.restrictions, 'revoked'] : v.labels.restrictions });
    }
    return mergeLabels(...versionIds.map(id => found.get(id) ?? unknownLabel()));
  }
  async record(sessionId: string, versionIds: string[]): Promise<DataLabel> {
    return this.kernel.serial(async () => {
      this.kernel.assertReadable(); this.kernel.assertOwnership();
      const all = [...new Set([...this.seen(sessionId), ...versionIds])];
      const id = randomUUID();
      await this.kernel.domain.table('receipts').put(id, { id, sessionId, versionIds: all, epoch: this.kernel.epoch, state: 'read' });
      return this.label(all);
    });
  }
}
