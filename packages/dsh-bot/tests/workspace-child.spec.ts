import { resolve } from 'node:path';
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
function host(root: string, deny: string[] = []) {
  const registry = new Map<string, Agent>();
  const definitions = new Map(['read', 'read_image', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'subagent', 'bash', 'pwsh', 'job_output', 'job_list', 'job_kill', 'send_message', 'bot_manage'].map(name => [name, { name } as ToolDefinition]));
  const scope = (id: string, parent?: Agent, provider = 'spawn') => {
    type Call = (...args: never[]) => unknown;
    const hooks = new Map<string, Call>();
    let guard: ((exec: ToolExecution) => string | undefined) | undefined, dispose: () => void = noop;
    const tools = { get: (n: string) => definitions.get(n), restrict: () => noop, guard(fn: typeof guard) { guard = fn; return noop; } };
    const services: Record<string, unknown> = { agents: registry, workingDirectory: { get: () => root },
      sandboxPolicy: { resolve: () => ({ workspaceRoot: root, mode: 'workspace-write' }) }, approval: { overrideOf: () => 'never' },
      subagents: { getProvider: () => ({ inheritsParentContext: false }) } };
    const ctx = { tools, get: (key: string) => services[key], effect: (fn: () => () => void) => { dispose = fn(); },
      on: (name: string, cb: Call) => { hooks.set(name, cb); return noop; } };
    const agent = { id, ctx, session: { id, header: { cwd: root, parentSession: parent?.id, origin: 'subagent', isSeeded: false, delegationDepth: 1 },
      snapshotEvents: () => [{ type: 'subagent/descriptor', data: { provider, mode: 'continuable' } }] } } as unknown as Agent;
    registry.set(id, agent);
    return { agent, guard: (name: string, args: unknown) => guard?.({ agent, name, arguments: args } as ToolExecution),
      send: (name: string, ...args: unknown[]) => hooks.get(name)?.(...args as never[]), services, dispose: () => dispose() };
  };
  const main = scope('main'), parent = main.agent; bindings.set(parent, owner);
  const managed = nativePolicy(parent, owner, { botSnapshot: () => ({ tools: { deny } }) } as never, {} as never); managed.registerWorkspaceTools();
  const exec = (prompt: string, name = 'subagent'): ToolExecution => ({ agent: parent, name, arguments: { prompt },
    callId: ToolCallId(`call-${prompt}`), rootCallId: ToolCallId(`call-${prompt}`), token: Symbol(), signal: AbortSignal.timeout(2000) }) as ToolExecution;
  return { main, parent, scope, exec, definitions };
}

describe('same-workspace native children', () => {
  it('accepts only the checked 0.3 parent relay and native delivery guidance on the first turn', async () => {
    const f = host(resolve('.'));
    Object.assign(f.main.services.subagents as object, { namesOf: () => ({ self: 'lead' }) });
    await runWorkspaceChildCall(f.exec('write docs'), owner, async () => {
      const child = f.scope('writer', f.parent);
      claimWorkspaceChild(child.agent, 'startup');
      const relay = createUserMessage({
        source: { kind: 'agent-message', form: 'relay', senderSessionId: SessionId('main') },
        content: [
          { type: 'text', text: 'Agent lead sent a message: ' },
          { type: 'text', text: 'write docs' },
          { type: 'text', text: 'Your final answer is delivered automatically if your parent is still online. Include the result and relevant evidence in that answer; the parent does not receive your full transcript, tool output, or reasoning. If your last action is a message to your parent, the completion notice omits your final answer; include the result and relevant evidence in that message.' },
        ],
      });
      const step = (turn: number) => child.send('agent/pre-step', { agent: child.agent, turn },
        async () => ({ kind: 'enter', messages: [relay] }));
      for (const bad of [
        { ...relay, source: { ...relay.source, senderSessionId: SessionId('stranger') } },
        { ...relay, source: { ...relay.source, form: 'notice' } },
        ...relay.content.map((_, index) => ({ ...relay, content: relay.content.map((b, i) => i === index ? { type: 'text', text: 'changed' } : b) })),
        { ...relay, content: [...relay.content, { type: 'text', text: 'another request' }] },
      ]) {
        child.send('agent/inbox/inserted', { agent: child.agent, message: bad });
        await expect(step(1)).resolves.toMatchObject({ kind: 'reject' });
      }
      child.send('agent/inbox/inserted', { agent: child.agent, message: relay });
      expect(workspaceChildInput(child.agent, relay)).toBe(true);
      await expect(step(1)).resolves.toMatchObject({ kind: 'enter' });
      expect(child.guard('write', { file_path: 'docs/test.md' })).toBeUndefined();
      await expect(step(2)).resolves.toMatchObject({ kind: 'reject' });
      child.dispose();
    });
  });
  it('can continue reading after its guard refused messaging, and rejects a successful or modified result', async () => {
    const f = host(resolve('.'));
    await runWorkspaceChildCall(f.exec('inspect'), owner, async () => {
      const child = f.scope('reader', f.parent);
      claimWorkspaceChild(child.agent, 'startup');
      const denied = child.guard('send_message', {});
      expect(denied).toContain('unavailable');
      const historical = 'This project research task can only read files in its assigned directory.';
      for (const [isError, text, allowed] of [[true, denied, true], [true, historical, true], [false, denied, false], [true, `${denied} extra`, false]] as const) {
        const id = SessionId(child.agent.id), history = Session.create(id, [], { id, version: 4, createdAt: 1, isSeeded: false }, SessionLogOffset(0));
        child.agent.session.snapshotEvents = history.snapshotEvents.bind(history);
        const step = { turn: 1, step: 1 }, callId = ToolCallId('message'), args = '{}';
        history.append('step/start', step);
        history.append('assistant/message', { ...step, stream: [], message: createAssistantMessage({ source: { provider: 'mock', model: 'mock' },
          content: [{ type: 'tool-call', id: callId, name: 'send_message', arguments: args }] }) }, { surfaceOp: 'append' });
        const call = history.append('tool/call', { ...step, callId, name: 'send_message', arguments: args });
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
  it('binds concurrent spawns and passes file creation, shell and missing-path results to DSH', async () => {
    const f = host(resolve('.'));
    await Promise.all(['one', 'two', 'three'].map(prompt => runWorkspaceChildCall(f.exec(prompt), owner, async () => {
      await Promise.resolve();
      const child = f.scope(prompt, f.parent), binding = claimWorkspaceChild(child.agent, 'startup');
      expect(binding?.callId).toBe(`call-${prompt}`);
      expect(workspaceChildIsLive(child.agent)).toBe(true);
      const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: prompt }] });
      child.send('agent/inbox/inserted', { agent: child.agent, message: input });
      expect(workspaceChildInput(child.agent, input)).toBe(true);
      expect(workspaceChildInput(child.agent, { ...input, content: [{ type: 'text', text: 'other' }] })).toBe(false);
      for (const name of ['glob', 'read', 'read_image', 'grep', 'write', 'edit', 'apply_patch', 'bash', 'pwsh', 'job_output', 'job_list', 'job_kill'])
        expect(child.guard(name, { file_path: 'docs/new.md' })).toBeUndefined();
      for (const name of ['subagent', 'bot_manage', 'send_message', 'unknown']) expect(child.guard(name, {})).toBeTruthy();
      const exec = { agent: child.agent, name: 'read', arguments: { file_path: 'docs/new.md' } };
      await expect(child.send('tools/execute', exec, async () => { throw new Error('ENOENT'); })).rejects.toThrow('ENOENT');
      const create = { ...exec, name: 'write' };
      await expect(child.send('tools/execute', create, async () => 'created')).resolves.toBe('created');
      for (const bad of [{ ...create, parent: {} }, { ...create, agent: f.parent }])
        await expect(child.send('tools/execute', bad, async () => 'unexpected')).rejects.toThrow();
      child.send('session/event', child.agent.session, { type: 'turn/end' });
      expect(child.guard('write', {})).toBeTruthy();
      child.dispose(); expect(workspaceChildIsLive(child.agent)).toBe(false);
    })));
    const fork = f.scope('fork', f.parent, 'fork');
    await expect(runWorkspaceChildCall(f.exec('new'), owner, async () => claimWorkspaceChild(fork.agent, 'startup'))).rejects.toThrow();
    expect(claimWorkspaceChild(f.scope('unreserved', f.parent).agent, 'startup')).toBeUndefined();
  });
  it('does not expand the parent preset and rejects policy changes, replacements and stale directory generations', async () => {
    const deny = ['bash'];
    const f = host(resolve('.'), deny);
    await runWorkspaceChildCall(f.exec('write'), owner, async () => {
      const child = f.scope('writer', f.parent);
      claimWorkspaceChild(child.agent, 'startup');
      expect(child.guard('bash', {})).toBeTruthy();
      deny.pop();
      expect(child.guard('bash', {})).toBeTruthy();
      expect(child.guard('write', {})).toBeUndefined();
      deny.push('write');
      expect(child.guard('write', {})).toBeTruthy();
      f.definitions.set('edit', { name: 'edit' } as ToolDefinition);
      expect(child.guard('edit', {})).toBeTruthy();
      expect(child.guard('glob', {})).toBeUndefined();
      f.parent.session.snapshotEvents = () => [{ type: 'working-directory/change', seq: 2 }] as never;
      expect(child.guard('glob', {})).toBeTruthy();
      child.dispose();
    });
  });
});
