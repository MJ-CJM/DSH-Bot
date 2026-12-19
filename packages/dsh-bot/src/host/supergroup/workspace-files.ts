import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { Session } from '@deepseek-ai/dsh-session';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-sandbox-policy';
import { OperationError } from '../common/operations.js';

export const ASSIGNMENT_FILE_TOOLS: readonly string[] = ['read', 'write', 'edit'];
export interface AssignmentWorkspace { root: string; device: number; inode: number }
const leases = new WeakMap<Agent, { workspace: AssignmentWorkspace; active(): boolean }>();

export function assignmentWorkspace(path: string): AssignmentWorkspace {
  if (!isAbsolute(path) || resolve(path) !== path) throw new OperationError('unavailable');
  const root = realpathSync(path), stat = lstatSync(root);
  if (root !== path || root === sep || root === homedir() || !stat.isDirectory()) throw new OperationError('unavailable');
  return { root, device: stat.dev, inode: stat.ino };
}

export function registerAssignmentWorkspace(agent: Agent, workspace: AssignmentWorkspace, active: () => boolean) {
  const sandbox = agent.ctx.get('sandboxPolicy') as (Agent['ctx']['sandboxPolicy'] & {
    registerWritableRoot?(session: Session, directory: string): () => void;
  }) | undefined;
  const releaseRoot = sandbox?.registerWritableRoot?.(agent.session, workspace.root);
  const lease = { workspace, active };
  leases.set(agent, lease);
  return () => {
    if (leases.get(agent) === lease) leases.delete(agent);
    releaseRoot?.();
  };
}

function verifiedWorkspace(agent: Agent, name: string) {
  const lease = leases.get(agent);
  if (!lease?.active() || !ASSIGNMENT_FILE_TOOLS.includes(name)) return;
  const { root, device, inode } = lease.workspace;
  const policy = agent.ctx.get('sandboxPolicy')?.resolve({ session: agent.session }) as
    { mode: string; workspaceRoot: string; additionalWritableRoots?: readonly string[] } | undefined;
  if (!policy || (policy.mode !== 'workspace-write' && !(name === 'read' && policy.mode === 'read-only'))) return;
  if (name !== 'read' && policy.workspaceRoot !== root && !policy.additionalWritableRoots?.includes(root)) return;
  try {
    const current = lstatSync(root);
    if (!current.isDirectory() || current.dev !== device || current.ino !== inode || realpathSync(root) !== root) return;
  } catch { return; }
  return root;
}

export const hasAssignmentFileTool = (agent: Agent, name: string) => verifiedWorkspace(agent, name) !== undefined;

/** The file itself and every path component must remain within the shared task root. */
export function assertAssignmentFile(agent: Agent, exec: Pick<ToolExecution, 'name' | 'arguments' | 'parent'>) {
  const root = verifiedWorkspace(agent, exec.name);
  const args = exec.arguments as { file_path?: unknown };
  if (!root || exec.parent !== undefined || typeof args?.file_path !== 'string' || !isAbsolute(args.file_path))
    throw new OperationError('approval-denied');
  const file = resolve(root, args.file_path);
  if (file !== args.file_path) throw new OperationError('approval-denied');
  const fromRoot = relative(root, file);
  if (!fromRoot || isAbsolute(fromRoot) || fromRoot === '..' || fromRoot.startsWith('..' + sep))
    throw new OperationError('approval-denied');
  const segments = fromRoot.split(sep);
  if (segments.some(part => /^(?:\.git|\.dsh|\.ssh|\.npmrc|\.netrc)$|^\.env(?:\.|$)/iu.test(part)))
    throw new OperationError('approval-denied');
  let current = root;
  for (const [index, part] of segments.entries()) {
    current = join(current, part);
    try {
      const stat = lstatSync(current);
      if (index < segments.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
        throw new OperationError('approval-denied');
    } catch (error) {
      if (exec.name === 'write' && (error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw new OperationError('approval-denied');
    }
  }
}
