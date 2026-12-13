import type { Agent } from '@deepseek-ai/dsh-agent';
import { createAssistantMessage, createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import { Session, SessionId, SessionLogOffset, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import { expect, it, vi } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { canListWorkspace, ownsWorkspaceList } from '../src/host/data-flow/workspace-list.js';
import { workspaceRoot } from '../src/host/data-flow/workspace-root-registry.js';
import { workspaceToolCatalog } from '../src/host/data-flow/tool-catalog.js';
import { registeredTool } from '../src/host/data-flow/tool-definition.js';
import { independentSurface } from '../src/host/memory/cleanup-scope.js';
import type { MemoryKernel } from '../src/host/memory/op-log.js';
import type { DshBotRegistry } from '../src/host/registry.js';

const owner = { botId: 'alpha', botCreatedAt: 1 };
const header = 'Subagent capacity: running=1, limit=6';
const line = 'writer [running]';
function fixture() {
  const id = SessionId('parent'), childId = SessionId('child');
  const session = Session.create(id, [], { id, version: 4, createdAt: 3, isSeeded: false, agentPreset: 'bot-alpha' }, SessionLogOffset(0));
  const entry = { owner, parentId: id, parentCreatedAt: 3, childCreatedAt: 4, callId: 'launch' };
  const children = new Map([[childId, entry]]);
  const kernel = { snapshot: { forgotten: new Set(['owner-beta']) },
    domain: { table: (name: string) => name === 'workspace_children' ? children : new Map() } } as unknown as MemoryKernel;
  const tools = { setRoot() {}, get: (_name: string) => undefined as ToolDefinition | undefined };
  const child = { session: { header: { parentSession: id, createdAt: 4 } }, status: 'running' };
  const services = { subagents: { capacityOf: () => ({ running: 1, limit: 6 }) }, agents: { get: () => child } };
  const parent = { id, session, ctx: { tools, get: (key: keyof typeof services) => services[key] } } as unknown as Agent;
  bindings.set(parent, owner);
  const begin = (name: string, key: string, args: string) => {
    const step = { turn: 1, step: key === 'launch' ? 1 : 2 };
    session.append('step/start', step);
    const block = { type: 'tool-call' as const, id: ToolCallId(key), name, arguments: args };
    session.append('assistant/message', { ...step, stream: [], message: createAssistantMessage({
      source: { provider: 'test', model: 'model' }, content: [block],
    }) }, { surfaceOp: 'append' });
    const call = session.append('tool/call', { ...step, callId: block.id, name, arguments: args });
    return (text: string, error?: { code: string; name: string }) => {
      const message = createToolResultMessage({ callId: block.id, isError: !!error, content: [{ type: 'text', text }] });
      session.append('tool/result', { ...step, message, ...(error ? { error } : {}) },
        { surfaceOp: 'append', sourceEventSeqs: [call.seq] });
      session.append('step/end', step);
    };
  };
  session.append('turn/start', { turn: 1 });
  const launched = begin('subagent', 'launch', JSON.stringify({ prompt: 'write', name: 'writer' }));
  const attach = (childId: string, name: string) => session.append('subagent/catalog',
    { version: 3, childId, childCreatedAt: 4, mode: 'continuable', name, label: 'do not disclose' } as unknown as SessionEvent<'subagent/catalog'>['data']);
  attach(childId, 'writer');
  attach('untracked', 'outside');
  launched('started subagent writer');
  const replay = () => independentSurface(parent.ctx, parent, owner, [], false, kernel);
  return { session, parent, kernel, begin, replay, entry, tools, child };
}

it('restores the scoped historical snapshot without consulting current activity, and invalidates it on a mismatched receipt', () => {
  const f = fixture();
  expect(canListWorkspace(f.kernel, f.parent)).toBe(true);
  f.begin('list_agents', 'list', '{}')(`${header}\n${line}`);
  f.child.status = 'inactive';
  expect(f.replay()).toBe(true);
  f.session.append('workspace-root/change' as 'working-directory/change', { cwd: '/other' });
  expect(canListWorkspace(f.kernel, f.parent)).toBe(false);
  expect(f.replay()).toBe(true);
  f.entry.parentCreatedAt++;
  expect(f.replay()).toBe(false);
});

it.each([
  [header, '{}'], [`${header}\n${line} — private detail`, '{}'], [`${header}\n${line}\noutside [inactive]`, '{}'],
  [`${header}\nworker [inactive]`, '{}'], [`${header}\n${line}`, '{"tree":true}'],
])('rejects forged list results or arguments %s %s', (text, args) => {
  const f = fixture();
  f.begin('list_agents', 'list', args)(text);
  expect(f.replay()).toBe(false);
});

it.each([
  ['ToolNotFoundError', 'UNKNOWN_TOOL', 'Error: unknown tool "interrupt_agent"', true],
  ['ToolNotFoundError', 'UNKNOWN_TOOL', 'Error: unknown tool "interrupt_agent"\nprivate', false],
  ['ToolNotFoundError', 'UNKNOWN_TOOL', 'Error: unknown tool "send_message"', false],
  ['Other', 'UNKNOWN_TOOL', 'Error: unknown tool "interrupt_agent"', false],
  ['ToolNotFoundError', 'OTHER', 'Error: unknown tool "interrupt_agent"', false],
] as const)('recognizes only inert native refusals %s %s %s', (name, code, text, expected) => {
  const f = fixture();
  f.begin('interrupt_agent', 'refused', '{}')(text, { name, code });
  expect(f.replay()).toBe(expected);
});

it('0.3 returns the exact scoped entry for native ToolStep and dispatch, without a raw-tree read or a recursive registry lookup', async () => {
  const f = fixture();
  const native = vi.fn(() => { throw new Error('raw tree read'); });
  const tool = Object.freeze({ name: 'list_agents', description: 'tree', parameters: {}, execute: native }) as unknown as ToolDefinition;
  const other = { name: 'interrupt_agent' } as ToolDefinition;
  const defs = [tool, other];
  class NativeToolRegistry {
    getAll() { return defs; }
    get(name: string) { return defs.find(t => t.name === name); }
  }
  const assertToolAllowed = vi.fn();
  const session = { registry: { memoryKernel: f.kernel, memoryAdmission: { assertToolAllowed } } as unknown as DshBotRegistry | undefined };
  const root = workspaceRoot(NativeToolRegistry, f.parent, session, () => name => registeredTool(f.parent, name) === tool,
    (definition, scoped) => workspaceToolCatalog([definition], () => true, scoped)[0] ?? definition);
  f.tools.get = () => { throw new Error('nested root query'); };
  expect(root.getAll({})).toBe(defs);
  const [list] = root.getAll(f.parent);
  expect(list).toBeDefined();
  if (!list) throw new Error('Scoped tool missing');
  expect(list).toBe(root.get('list_agents', f.parent));
  expect(list).not.toBe(tool);
  expect(root.getAll(f.parent)).toEqual([list]);
  f.tools.get = name => root.get(name, f.parent);
  const exec = { agent: f.parent, arguments: {}, definition: list, signal: new AbortController().signal };
  expect(ownsWorkspaceList(f.parent, exec)).toBe(true);
  expect(ownsWorkspaceList(f.parent, { ...exec, arguments: { full: true } })).toBe(false);
  const stale = { ...exec, definition: tool };
  expect(ownsWorkspaceList(f.parent, stale)).toBe(false);
  expect(registeredTool(f.parent, 'list_agents')).toBe(tool);
  await expect(list.execute({}, exec as never)).resolves.toEqual({
    running: 1, limit: 6, agents: [{ name: 'writer', status: 'running' }],
  });
  expect(assertToolAllowed).toHaveBeenCalledWith(exec);
  f.child.session.header.createdAt++;
  await expect(list.execute({}, exec as never)).rejects.toThrow(/identity/);
  session.registry = undefined;
  expect(root.getAll(f.parent)).toBe(defs);
  await expect(list.execute({}, exec as never)).rejects.toThrow(/expired/);
  expect(native).not.toHaveBeenCalled();
});
