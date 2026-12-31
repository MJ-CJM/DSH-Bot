import type { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session';
import type { Workspace } from '@deepseek-ai/dsh-workspace';
import { preparePrivateSession, type PrivateSession } from './private-environment.js';
import { workspaceDirectory } from './private-workspace.js';

type SavedWorkspace = Workspace & { readonly defaultEnvironmentId: string };
export type Registry = Context['workspaceRegistry'] & {
  resolveBySession(id: SessionId): Workspace | undefined;
  environments: {
    get(id: string): { resources: readonly { kind: string; path: string }[] } | undefined;
    mainDirectory(id: string): string;
  };
};

export function environmentRegistry(ctx: Context) {
  const registry = ctx.get?.('workspaceRegistry') as Registry | undefined;
  if (typeof registry?.environments?.get === 'function' && typeof registry.environments.mainDirectory === 'function' &&
    typeof registry.resolveBySession === 'function' && typeof registry.delete === 'function') return registry;
}

export function privateSource(registry: Registry, row: Workspace | undefined, home: string, title: string): row is SavedWorkspace {
  const environment = (row as SavedWorkspace | undefined)?.defaultEnvironmentId;
  if (!row || !environment || row.title !== title ||
    workspaceDirectory(registry, row) !== home) return false;
  const resources = registry.environments.get(environment)?.resources;
  return resources?.length === 1 && resources[0]?.kind === 'dir' && resources[0].path === home;
}

// 0.4 allows several workspaces to reference the same directory. Do not
// select the first one on behalf of the user when ownership is ambiguous.
export function uniqueDirectory(registry: Registry, row: Workspace, path: string) {
  return workspaceDirectory(registry, row) === path &&
    !registry.list().some(other => other.id !== row.id && workspaceDirectory(registry, other) === path);
}

async function transfer(
  registry: Registry, source: Workspace, target: Workspace, id: SessionId,
  valid: () => boolean, recovering: boolean,
) {
  const owner = () => registry.resolveBySession(id)?.id;
  if (!valid() || (owner() !== source.id && !(recovering && !owner()))) return false;
  try {
    if (owner() === source.id) await source.detachSession(id);
    if (!valid() || owner()) throw new Error('Bot workspace membership changed');
    await target.attachSession(id);
    if (owner() !== target.id) throw new Error('Bot workspace attachment unconfirmed');
    return true;
  } catch (error) {
    // Never overwrite a third-party move. A failed restoration leaves its
    // durable intent for the next start, for this one session only.
    if (!owner() && registry.get(source.id) === source) await source.attachSession(id);
    throw error;
  }
}

interface WorkspaceTransfer {
  registry: Registry;
  source: Workspace;
  target: Workspace;
  root: string;
  sessions: readonly PrivateSession[];
  interrupted?: string;
  validSource(): boolean;
  record(moving: SessionId): Promise<void>;
}

/** Membership and execution directory are distinct only on environment-aware
 * hosts. Persist the private environment before detaching, and write a receipt
 * for each individual transfer so a recovery cannot appropriate an unlisted ID. */
export async function transferSessions(ctx: Context, transferPlan: WorkspaceTransfer) {
  const { registry, source, target, root, sessions, interrupted, validSource, record } = transferPlan;
  if (!sessions.length || source.id === target.id) return false;
  let moving = interrupted;
  const belongs = (id: SessionId) => validSource() && registry.resolveBySession(id)?.id === source.id;
  const valid = () => validSource() && registry.get(target.id) === target &&
    uniqueDirectory(registry, target, root) && sessions.every(({ id }) => {
      const owner = registry.resolveBySession(id);
      return owner ? owner.id === source.id || owner.id === target.id : id === moving;
    });
  if (!valid()) return false;
  for (const entry of sessions) {
    if (!(await preparePrivateSession(ctx, entry, () => belongs(entry.id)))) return false;
  }
  if (!valid() || (!interrupted && !sessions.every(({ id }) => belongs(id)))) return false;
  // DSH prepends new membership. Keep the original order of the batch.
  for (const { id } of [...sessions].reverse()) {
    if (!valid()) return false;
    if (registry.resolveBySession(id)?.id === target.id) continue;
    if (moving !== id) {
      await record(id);
      moving = id;
    }
    if (!(await transfer(registry, source, target, id, valid, interrupted === id))) return false;
  }
  if (!valid() || source.sessionIds.length || !sessions.every(({ id }) => registry.resolveBySession(id)?.id === target.id))
    return false;
  // This unregisters an empty sidebar entry, never a folder on disk.
  await registry.delete(source.id);
  return !registry.get(source.id);
}
