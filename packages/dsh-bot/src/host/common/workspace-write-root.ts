import { isAbsolute, relative, sep } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { DirectoryAccess } from '../../shared/capabilities-contract.js';
import { isDirectoryChange } from './working-directory-notice.js';

export function directoryAccess(agent: Agent, cwd: string): DirectoryAccess {
  const service = agent.ctx.get('sandboxPolicy');
  const policy = service?.resolve({ session: agent.session });
  if (!policy) return 'unknown';
  if (policy.mode === 'read-only') return 'readOnly';
  if (policy.mode === 'danger-full-access') return 'writable';
  if (policy.mode !== 'workspace-write') return 'unknown';
  const extra = (policy as { additionalWritableRoots?: readonly string[] }).additionalWritableRoots ?? [];
  const within = [policy.workspaceRoot, ...extra].some(root => {
    if (!root || !isAbsolute(root) || !isAbsolute(cwd)) return false;
    const suffix = relative(root, cwd);
    return !isAbsolute(suffix) && suffix !== '..' && !suffix.startsWith(`..${sep}`);
  });
  if (within) return 'writable';
  return writableRootPolicy(agent) ? 'needsGrant' : 'unsupported';
}

interface WritableRootPolicy {
  registerWritableRoot(session: Agent['session'], directory: string): () => void;
}

/** This public per-session registration is available on newer desktop hosts. */
export function writableRootPolicy(agent: Agent): WritableRootPolicy | undefined {
  const policy = agent.ctx.get('sandboxPolicy') as Partial<WritableRootPolicy> | undefined;
  if (typeof policy?.registerWritableRoot === 'function') return policy as WritableRootPolicy;
}

// A child rechecks its parent on every tool call. Identical immutable native
// snapshots share the lookup even when many child tools run in parallel.
const directoryRevisions = new WeakMap<readonly unknown[], number>();
export function directoryRevision(session: Agent['session']): number {
  const events = session.snapshotEvents();
  const cached = directoryRevisions.get(events);
  if (cached !== undefined) return cached;
  const revision = events.findLast(event => isDirectoryChange(event.type))?.seq ?? -1;
  directoryRevisions.set(events, revision);
  return revision;
}
