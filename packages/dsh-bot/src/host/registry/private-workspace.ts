import type { Context } from '@deepseek-ai/cordis';

type WorkspaceRegistryLike = Context['workspaceRegistry'];

// 0.4 moved the main directory to the workspace's default environment.
// Never fall back to a legacy path when the environment cannot be verified.
export function workspaceDirectory(registry: WorkspaceRegistryLike, row: {path?:string; defaultEnvironmentId?:string}) {
  if (!('defaultEnvironmentId' in row)) return row.path;
  const store = (registry as unknown as {environments?:{mainDirectory(id:string):string}}).environments;
  if (!row.defaultEnvironmentId || !store?.mainDirectory) return;
  const directory = store.mainDirectory(row.defaultEnvironmentId);
  if (row.path !== undefined && row.path !== directory) return;
  return directory;
}

export interface CapturedPrivateWorkspace {
  id: string;
  path: string;
}

/**
 * Resolve a Bot's managed private workspace registration BEFORE deleting its
 * directory on disk. Real `@deepseek-ai/dsh-workspace`'s `resolveByPath()`
 * calls `fs.realpath()`, which inevitably throws `ENOENT` after directory
 * removal.
 */
export async function capturePrivateWorkspace(
  wsRegistry: WorkspaceRegistryLike | undefined,
  privateHomePath: string | undefined,
): Promise<CapturedPrivateWorkspace | undefined> {
  if (!wsRegistry || !privateHomePath) return undefined;
  try {
    const resolved = typeof wsRegistry.resolveByPath === 'function'
      ? await wsRegistry.resolveByPath(privateHomePath).catch(() => undefined)
      : undefined;
    const ws = resolved ?? (typeof wsRegistry.list === 'function'
      ? wsRegistry.list().find(entry => workspaceDirectory(wsRegistry,entry) === privateHomePath)
      : undefined);
    if (!ws || workspaceDirectory(wsRegistry,ws) !== privateHomePath) return undefined;
    return { id: ws.id, path: privateHomePath };
  } catch {
    return undefined;
  }
}

/**
 * Best-effort cleanup of a Bot's managed private workspace registration AFTER
 * its private home directory has been deleted from disk. Looks up the live
 * workspace entity by captured ID or canonical path in the in-memory registry
 * rather than calling `resolveByPath()` on the already-deleted directory.
 */
export async function cleanupDeletedPrivateWorkspace(
  wsRegistry: WorkspaceRegistryLike | undefined,
  privateHomePath: string | undefined,
  captured?: CapturedPrivateWorkspace,
): Promise<boolean> {
  if (!wsRegistry || !privateHomePath || typeof wsRegistry.delete !== 'function') return false;
  try {
    const byId = captured && typeof wsRegistry.get === 'function'
      ? wsRegistry.get(captured.id as Parameters<typeof wsRegistry.get>[0])
      : undefined;
    const byList = typeof wsRegistry.list === 'function'
      ? wsRegistry.list().find(entry => workspaceDirectory(wsRegistry,entry) === privateHomePath)
      : undefined;
    const ws = (byId && workspaceDirectory(wsRegistry,byId) === privateHomePath ? byId : undefined) ?? byList;
    if (!ws || workspaceDirectory(wsRegistry,ws) !== privateHomePath) return false;
    const archived = new Set(wsRegistry.archivedSessionIds ?? []);
    const hasActiveSession = ws.sessionIds.some(sessionId => !archived.has(sessionId));
    if (hasActiveSession) return false;
    return await wsRegistry.delete(ws.id);
  } catch {
    return false;
  }
}

/**
 * Execute post-commit private-home and bot-files deletion, guaranteeing that an
 * already-deleted private home's workspace registration is cleaned up even if
 * `removeFiles()` fails, while preserving the registration if `removeHome()` itself fails.
 */
export async function finalizePrivateHomeRemoval(params: {
  removeHome?: () => Promise<void>;
  removeFiles?: () => Promise<void>;
  wsRegistry: WorkspaceRegistryLike | undefined;
  privateHomePath: string | undefined;
  privateWorkspace?: CapturedPrivateWorkspace;
}): Promise<void> {
  let homeRemoved = false;
  try {
    if (params.removeHome) {
      await params.removeHome();
      homeRemoved = true;
    }
    if (params.removeFiles) {
      await params.removeFiles();
    }
  } finally {
    if (homeRemoved) {
      await cleanupDeletedPrivateWorkspace(params.wsRegistry, params.privateHomePath, params.privateWorkspace);
    }
  }
}
