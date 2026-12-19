import type { Context } from '@deepseek-ai/cordis';

type WorkspaceRegistryLike = Context['workspaceRegistry'];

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
      ? wsRegistry.list().find(entry => entry.path === privateHomePath)
      : undefined);
    if (!ws || ws.path !== privateHomePath) return undefined;
    return { id: ws.id, path: ws.path };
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
      ? wsRegistry.list().find(entry => entry.path === privateHomePath)
      : undefined;
    const ws = (byId?.path === privateHomePath ? byId : undefined) ?? byList;
    if (!ws || ws.path !== privateHomePath) return false;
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
