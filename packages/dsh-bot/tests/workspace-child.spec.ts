import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolExecution, ToolDefinition } from '@deepseek-ai/dsh-tools';
import { createAssistantMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session';
import { describe, expect, it } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { nativePolicy } from '../src/host/data-flow/native-policy.js';
import { independentSurface } from '../src/host/memory/cleanup-scope.js';
import { claimWorkspaceChild, isWorkspaceChildRequest, runWorkspaceChildCall, workspaceChildInput, workspaceChildIsLive } from '../src/host/delegate/workspace-child.js';

const owner = { botId: 'alpha', botCreatedAt: 5 };
const noop = () => {};
function host(root: string) {
  const registry = new Map<string, Agent>();
  const definitions = new Map(['read', 'read_image', 'grep', 'glob', 'write', 'subagent', 'bash'].map(name => [name, { name } as ToolDefinition]));
  const scope = (id: string, parent?: Agent, provider = 'spawn') => {
    type Call = (...args: never[]) => unknown;
    const hooks = new Map<string, Call>();
    let guard: ((exec: ToolExecution) => string | undefined) | undefined, dispose: () => void = noop;
    const tools = { get: (n: string) => definitions.get(n), restrict: () => noop, guard(fn: typeof guard) { guard = fn; return noop; } };
    const services: Record<string, unknown> = { agents: registry, workingDirectory: { get: () => root },
      sandboxPolicy: { resolve: () => ({ workspaceRoot: root, mode: 'workspace-write' }) }, approval: { overrideOf: () => 'never' },
      subagents: { getProvider: () => ({ inheritsParentContext: false }) },
      fs: { resolve: async (path: string) => resolve(root, path), processPath: (path: string) => path, processPathFromHostPath: (path: string) => path } };
    const ctx = { tools, get: (key: string) => services[key], effect: (fn: () => () => void) => { dispose = fn(); },
      on: (name: string, cb: Call) => { hooks.set(name, cb); return noop; } };
    const agent = { id, ctx, session: { id, header: { cwd: root, parentSession: parent?.id, origin: 'subagent', isSeeded: false, delegationDepth: 1 },
      snapshotEvents: () => [{ type: 'subagent/descriptor', data: { provider, mode: 'continuable' } }] } } as unknown as Agent;
    registry.set(id, agent);
    return { agent, guard: (name: string, args: unknown) => guard?.({ agent, name, arguments: args } as ToolExecution),
      send: (name: string, ...args: unknown[]) => hooks.get(name)?.(...args as never[]), services, dispose: () => dispose() };
  };
  const parent = scope('main').agent; bindings.set(parent, owner);
  const managed = nativePolicy(parent, owner, {} as never, {} as never); managed.registerWorkspaceTools();
  const exec = (prompt: string, name = 'subagent'): ToolExecution => ({ agent: parent, name, arguments: { prompt },
    callId: ToolCallId(`call-${prompt}`), rootCallId: ToolCallId(`call-${prompt}`), token: Symbol(), signal: AbortSignal.timeout(2000) }) as ToolExecution;
  return { parent, scope, exec, definitions };
}

describe('same-workspace native research children', () => {
  it('can continue reading after its guard refused bash, and rejects a successful or modified result', async () => {
    const f = host(resolve('.'));
    await runWorkspaceChildCall(f.exec('inspect'), owner, async () => {
      const child = f.scope('reader', f.parent);
      claimWorkspaceChild(child.agent, 'startup');
      const denied = child.guard('bash', { command: 'pwd' });
      expect(denied).toContain('narrow the pattern');
      const historical = 'This project research task can only read files in its assigned directory.';
      for (const [isError, text, allowed] of [[true, denied, true], [true, historical, true], [false, denied, false], [true, `${denied} extra`, false]] as const) {
        const id = SessionId(child.agent.id), history = Session.create(id, [], { id, version: 4, createdAt: 1, isSeeded: false }, SessionLogOffset(0));
        child.agent.session.snapshotEvents = history.snapshotEvents.bind(history);
        const step = { turn: 1, step: 1 }, callId = ToolCallId('shell'), args = JSON.stringify({ command: 'pwd' });
        history.append('step/start', step);
        history.append('assistant/message', { ...step, stream: [], message: createAssistantMessage({ source: { provider: 'mock', model: 'mock' },
          content: [{ type: 'tool-call', id: callId, name: 'bash', arguments: args }] }) }, { surfaceOp: 'append' });
        const call = history.append('tool/call', { ...step, callId, name: 'bash', arguments: args });
        history.append('tool/result', { ...step, message: createToolResultMessage({ callId, isError,
          content: [{ type: 'text', text: `Error: ${text}` }] }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
        expect(independentSurface(child.agent.ctx, child.agent, owner, [])).toBe(allowed);
      }
      expect(child.guard('glob', { pattern: '*.ts' })).toBeUndefined();
    });
  });
  it('accepts ordinary native prompts and denies a different directory, backend, preset or unsupported option', () => {
    expect(isWorkspaceChildRequest({ prompt: 'read', description: 'source inventory', name: 'inspect', cwd: '.' })).toBe(true);
    for (const args of [{ prompt: '' }, { prompt: 'read', cwd: '/other' }, { prompt: 'task', provider: 'other' },
      { prompt: 'task', agent_preset: 'admin' }, { prompt: 'task', parent: 'other' }]) expect(isWorkspaceChildRequest(args)).toBe(false);
  });
  it('binds each simultaneous startup and first input, permits local reads, and keeps retired workers closed', async () => {
    const base = resolve('../../.dsh-dev'); await mkdir(base, { recursive: true });
    const dir = await mkdtemp(join(base, 'workspace-child-'));
    try {
      const root = join(dir, 'project'), file = join(root, 'local.txt'), external = join(dir, 'private');
      await mkdir(root); await writeFile(file, 'allowed'); await writeFile(external, 'outside project'); await symlink(external, join(root, 'link'));
      const f = host(root);
      await Promise.all(['one', 'two', 'three'].map(prompt => runWorkspaceChildCall(f.exec(prompt), owner, async () => {
        await Promise.resolve();
        const child = f.scope(prompt, f.parent), binding = claimWorkspaceChild(child.agent, 'startup');
        expect(binding?.callId).toBe(`call-${prompt}`);
        expect(workspaceChildIsLive(child.agent)).toBe(true);
        const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] });
        child.send('agent/inbox/inserted', { agent: child.agent, message: input });
        expect(workspaceChildInput(child.agent, input)).toBe(true);
        expect(workspaceChildInput(child.agent, { ...input, content: [{ type: 'text', text: 'other' }] })).toBe(false);
        expect(child.guard('read', { file_path: 'local.txt' })).toBeUndefined();
        expect(child.guard('glob', { pattern: '*.txt' })).toBeUndefined();
        for (const [name, args] of [['read', { file_path: '../private' }], ['read', { file_path: 'link' }], ['grep', { path: dir }],
          ['write', { file_path: file }], ['bash', {}], ['subagent', {}]] as const) expect(child.guard(name, args)).toBeTruthy();
        const exec = { agent: child.agent, name: 'read', arguments: { file_path: 'local.txt' } };
        await expect(child.send('tools/execute', exec, async () => 'project content')).resolves.toBe('project content');
        child.services.fs = { resolve: async () => external, processPath: (path: string) => path, processPathFromHostPath: (path: string) => path };
        await expect(child.send('tools/execute', exec, async () => 'unexpected')).rejects.toThrow();
        child.dispose(); expect(workspaceChildIsLive(child.agent)).toBe(false);
      })));
      const fork = f.scope('fork', f.parent, 'fork');
      await expect(runWorkspaceChildCall(f.exec('new'), owner, async () => claimWorkspaceChild(fork.agent, 'startup'))).rejects.toThrow();
      expect(claimWorkspaceChild(f.scope('unreserved', f.parent).agent, 'startup')).toBeUndefined();
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
});
