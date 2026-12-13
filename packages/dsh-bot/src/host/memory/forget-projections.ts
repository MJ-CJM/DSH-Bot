import type { MemoryKernel } from './op-log.js';

// ManagedOutlets.inherit records both native readers and Host-created labels in
// the same tables. The latter have no Session surface. A name alone never proves
// this: only use the exact writer format, its persisted label and the complete
// live + persisted Session inventory together. Unknown readers remain protected.
const digestKey = /^(group-context|guest-question|group-relay|task-material|proactive-notice)-[a-f0-9]{64}$/;
const peerKey = /^peer-(?:query|status)-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

export function isManagedProjection(kernel: MemoryKernel, id: string, versions: readonly string[], nativeVersions: ReadonlySet<string>): boolean {
  const kind = digestKey.exec(id)?.[1] ?? (peerKey.test(id) ? 'peer' : undefined);
  if (!kind) return false;
  const row = kernel.domain.table('flow_sessions').get(id);
  if (!row || row.sessionId !== id || kernel.domain.table('workspace_children').get(id) ||
      kernel.domain.table('chat_checkpoints').get(id) || kernel.domain.table('recall_reads').get(id)) return false;
  const label = row.label;
  // Deferred notifications inherit their work's lineage. Keep each version
  // protected by a confirmed native reader even after a notice is erased.
  if (kind === 'proactive-notice') return versions.every(version => label.sourceVersions.includes(version)) &&
    label.sourceVersions.every(version => nativeVersions.has(version));
  if (versions.length || label.sourceVersions.length || label.grants.length || label.originTrust !== 'candidate' ||
      label.readers === 'shared' || !label.readers.length || (kind !== 'group-context' && label.groupCopies?.length)) return false;
  if (kind === 'group-context' || kind === 'guest-question')
    return label.restrictions.length === 1 && label.restrictions[0] === 'no-egress';
  return label.restrictions.length === 0 && (kind === 'task-material' || label.readers.length === 2);
}
