import { sameBot, type BotKey } from '../../shared/identity.js';
import { independentPrivateCleanups } from './cleanup-scope.js';
import { consolidationReadable } from './consolidation-source.js';
import type { MemoryKernel } from './op-log.js';
import { effective } from './temporal.js';

type Cleanup = NonNullable<ReturnType<typeof independentPrivateCleanups>>;

/** After recovery the global barrier is open, but workspace admission still
 * requires independent reads. Apply the same test before ranking or rendering
 * pinned facts. Once observed, a version cannot be removed from the receipt. */
export function recoveredMemberReads(kernel: MemoryKernel, owner: BotKey, rootId: string, sessionId: string) {
  if (!kernel.contextsRecovered || kernel.blocked) return;
  const cleanup = independentPrivateCleanups(kernel, new Set([owner.botId]), new Set([rootId, sessionId]));
  return cleanup ? independentGroupReads(kernel, cleanup, owner) : () => false;
}

/** A read is local to this worker. Never derive permission to read a guest's
 * memory from the grant to receive one particular answer from that guest. */
export function independentGroupReads(kernel: MemoryKernel, cleanup: Cleanup, owner: BotKey) {
  const { targets, versions } = cleanup, snapshot = kernel.snapshot;
  const now = Date.now(), checked = new Set<string>(), visiting = new Set<string>();
  const independent = (id: string): boolean => {
    if (checked.has(id)) return true;
    const v = versions.get(id);
    if (!v || visiting.has(id) || targets.has(v.memoryId) || v.userScope !== kernel.scope.scope.id ||
        v.status !== 'active' || !kernel.domain.table('payloads').get(v.contentRef) ||
        v.labels.grants.length || v.labels.groupCopies?.length || v.labels.restrictions.some(r => r !== 'no-egress') ||
        (v.shard !== 'user' && snapshot.retired.has(JSON.stringify(v.shard)))) return false;
    if (v.scope === 'private') {
      if (!sameBot(v.ownerBotKey, owner) || v.labels.readers === 'shared' || v.labels.readers.length !== 1 ||
          !v.labels.readers.every(reader => sameBot(reader, owner))) return false;
    } else if (v.labels.readers !== 'shared' || v.trust === 'candidate') return false;
    visiting.add(id);
    const dependencies = [...v.labels.sourceVersions, ...(v.consolidation?.sourceIds ?? [])];
    for (const ref of v.sourceRefs) {
      if (ref.parentVersionId) dependencies.push(ref.parentVersionId);
      if (ref.entryReceiptId) {
        const receipt = kernel.domain.table('receipts').get(ref.entryReceiptId);
        if (receipt?.state !== 'read' || receipt.epoch > kernel.epoch ||
            (ref.sessionId && receipt.sessionId !== ref.sessionId)) return false;
        dependencies.push(...receipt.versionIds);
      }
    }
    if (!dependencies.every(independent)) return false;
    visiting.delete(id); checked.add(id);
    return true;
  };
  return (id: string) => {
    const v = versions.get(id), payload = v && kernel.domain.table('payloads').get(v.contentRef);
    return !!v && !!payload && snapshot.versions.get(v.memoryId)?.versionId === id &&
      effective(payload, now) && consolidationReadable(kernel, v, now) && independent(id);
  };
}

/** Inherited versions are justified separately by memberInput's exact, checked
 * guest result. All other versions must have been read by this very worker. */
export function verifyGroupReads(kernel: MemoryKernel, cleanup: Cleanup, source: string, owner?: BotKey,
  inherited: readonly string[] = [], observed: readonly string[] = []) {
  const seen = new Set<string>();
  for (const [, read] of kernel.domain.table('receipts').entries()) {
    if (read.sessionId !== source) continue;
    if (read.state !== 'read' || (read.versionIds.length && (!owner || read.epoch !== kernel.epoch))) return false;
    for (const id of read.versionIds) seen.add(id);
  }
  if (!observed.every(id => seen.has(id)) || !inherited.every(id => seen.has(id))) return false;
  if (!seen.size) return true;
  if (!owner) return false;
  const allowed = independentGroupReads(kernel, cleanup, owner);
  return [...seen].every(id => inherited.includes(id) || allowed(id));
}
