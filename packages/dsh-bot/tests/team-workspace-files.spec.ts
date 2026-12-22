import { mkdtemp, mkdir, writeFile, symlink, link, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realpathSync } from 'node:fs';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { expect, it } from 'vitest';
import { assignmentWorkspace, assertAssignmentFile, hasAssignmentFileTool, registerAssignmentWorkspace } from '../src/host/supergroup/workspace-files.js';

it('confines assignment tools to a live native workspace and denies aliases to other files', async () => {
  const base = await mkdtemp(join(tmpdir(), 'assignment-files-'));
  try {
    const root = realpathSync(base), inside = join(root, 'workspace');
    await mkdir(inside);
    const outside = join(root, 'outside.txt'), file = join(inside, 'source.txt');
    await writeFile(outside, 'outside');
    await writeFile(file, 'inside');
    await symlink(outside, join(inside, 'symbolic.txt'));
    await link(outside, join(inside, 'linked.txt'));
    let active = true, mode = 'workspace-write';
    const agent = { session: { header: { cwd: inside } },
      ctx: { get: () => ({ resolve: () => ({ mode, workspaceRoot: inside }) }) } } as unknown as Agent;
    const unregister = registerAssignmentWorkspace(agent, assignmentWorkspace(inside), () => active);
    const check = (name: string, file_path: string, parent?: ToolExecution['parent']) => assertAssignmentFile(agent,
      { name, arguments: { file_path }, ...(parent !== undefined ? { parent } : {}) });
    expect(() => check('read', file)).not.toThrow();
    expect(() => check('edit', file)).not.toThrow();
    expect(() => check('write', join(inside, 'entry', 'new.txt'))).not.toThrow();
    for (const path of [outside, join(inside, 'symbolic.txt'), join(inside, 'linked.txt'), join(inside, '.env.local'), 'source.txt']) {
      expect(() => check('read', path)).toThrow();
      expect(() => check('write', path)).toThrow();
    }
    expect(() => check('bash', file)).toThrow();
    mode = 'read-only';
    expect(() => check('read', file)).not.toThrow();
    expect(() => check('write', file)).toThrow();
    mode = 'danger-full-access';
    expect(() => check('read', file)).toThrow();
    active = false;
    expect(hasAssignmentFileTool(agent, 'read')).toBe(false);
    unregister();
    expect(hasAssignmentFileTool(agent, 'read')).toBe(false);
  } finally { await rm(base, { recursive: true, force: true }); }
});
