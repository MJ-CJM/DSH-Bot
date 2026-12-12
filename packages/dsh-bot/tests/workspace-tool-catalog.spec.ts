import { Context } from '@deepseek-ai/cordis';
import { createScope } from '@deepseek-ai/dsh-scope';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolSchema } from '@deepseek-ai/dsh-llm';
import { expect, it } from 'vitest';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { nativePolicy } from '../src/host/data-flow/native-policy.js';
import { offersCatalogTool, usesStockNativeExecutor, workspaceToolCatalog } from '../src/host/data-flow/tool-catalog.js';
import type { DshBotRegistry } from '../src/host/registry.js';

it('offers only a scoped question during cleanup and keeps the unrestricted definitions intact', () => {
  const tools: ToolSchema[] = [
    { name: 'bot_message', description: 'notify', parameters: { properties: { sharePrivate: {}, answerIds: {} } } },
    { name: 'bot_delegate', description: 'delegate', parameters: { properties: { task: { description: 'private' }, targetBotId: {} } } },
  ];
  const originals = structuredClone(tools);
  const [send, delegate] = workspaceToolCatalog(tools, () => true, true);
  expect(send?.parameters).toEqual({ type: 'object', additionalProperties: false, required: ['action', 'mode', 'to', 'content'],
    properties: { action: { type: 'string', enum: ['send'] }, mode: { type: 'string', enum: ['ask'] },
      to: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{1,31}$' }, content: { type: 'string' }, priority: { type: 'string', enum: ['normal'] } } });
  expect(delegate?.parameters.properties).toEqual({ task: { type: 'string' }, targetBotId: {} });
  expect(workspaceToolCatalog(tools, () => true)).toEqual(originals);
});

it('projects only the callable schema and leaves native declarations and logged history intact', () => {
  const tools: ToolSchema[] = ['read', 'subagent', 'subagent_fork', 'bot_delegate'].map(name => ({ name,
    description: 'Native tool', parameters: { type: 'object', properties: { prompt: { type: 'string' },
      name: { type: 'string' }, description: { type: 'string' }, cwd: { type: 'string' }, model: { type: 'string' } },
      required: ['description', 'prompt'] } }));
  const history = structuredClone(tools);
  const result = workspaceToolCatalog(tools, name => name === 'read' || name === 'subagent');
  expect(result.map(tool => tool.name)).toEqual(['read', 'subagent']);
  expect(result[0]).toBe(tools[0]);
  expect(result[1]?.description).toContain('read-only');
  expect(result[1]?.parameters).toMatchObject({ required: ['description', 'prompt'], additionalProperties: false });
  expect(Object.keys(result[1]?.parameters.properties ?? {})).toEqual(['prompt', 'name', 'description']);
  expect(tools).toEqual(history);
});

it('two Agents sharing definitions get separate policy, and an unreviewed name never becomes a model tool', () => {
  const defs = new Map(['read', 'write', 'subagent', 'subagent_fork', 'bot_message', 'mcp__bot_memory_graph__read_graph', 'thirdparty'].map(name => [name, { name }]));
  const first = { botId: 'reader', botCreatedAt: 1 }, second = { botId: 'writer', botCreatedAt: 2 };
  const create = (id: string) => ({ id, session: { id }, ctx: { get: () => undefined, tools: { get: (name: string) => defs.get(name) } } }) as unknown as Agent;
  const reader = create(first.botId), writer = create(second.botId);
  const registry = { botSnapshot: (id: string) => ({ tools: { deny: id === first.botId ? ['write'] : [] } }),
    memoryAdmission: { offersWorkspaceSubagent: () => true,
      toolFilterDuringCleanup: (agent: Agent) => agent === reader ? (name: string) => name === 'read' || name === 'subagent' : undefined } } as unknown as DshBotRegistry;
  bindings.set(reader, first); bindings.set(writer, second);
  const offA = nativePolicy(reader, first, registry, {} as never).registerWorkspaceTools();
  const offB = nativePolicy(writer, second, registry, {} as never).registerWorkspaceTools();
  try {
    const visible = (agent: Agent) => [...defs.keys()].filter(name => offersCatalogTool(agent, registry, name));
    expect(visible(reader)).toEqual(['read', 'subagent']);
    expect(visible(writer)).toEqual(['read', 'write', 'subagent', 'bot_message']);
  } finally { offA(); offB(); }
});

it('keeps an equally shaped custom executor in the nearest preset and ignores a sibling preset', async () => {
  const root = new Context();
  const presetKey = {}, preset = createScope(root, presetKey), main = createScope(root, {}, { parent: presetKey });
  const sibling = createScope(root, {});
  const contributor = (name: string) => ({ name, apply(ctx: Context) { ctx.effect(() => () => {}, 'tools.setExecutor()'); } });
  const agent = { ctx: main.ctx } as Agent;
  try {
    await root.plugin(contributor('native-tool-executor')).await();
    await sibling.ctx.plugin(contributor('ptc-tool-executor')).await();
    expect(usesStockNativeExecutor(agent)).toBe(true);
    await preset.ctx.plugin(contributor('custom-executor')).await();
    expect(usesStockNativeExecutor(agent)).toBe(false);
  } finally { await root.fiber.dispose(); }
});

it('scopes a main catalog registration to its own Agent so a second Bot keeps its stock executor', async () => {
  const host = new Context(), template = {}, first = createScope(host, {}, { parent: template }), second = createScope(host, {}, { parent: template });
  const firstAgent = { ctx: first.ctx } as Agent, secondAgent = { ctx: second.ctx } as Agent;
  const registration = (ctx: Context) => ctx.effect(() => () => {}, 'tools.setExecutor()');
  try {
    await host.plugin({ name: 'native-tool-executor', apply(ctx: Context) { registration(ctx); } }).await();
    const unscopedDiagnostic = registration(first.ctx);
    expect(usesStockNativeExecutor(secondAgent)).toBe(false);
    unscopedDiagnostic();
    await first.ctx.plugin({ name: 'dsh-bot-workspace-catalog', apply(ctx: Context) { registration(ctx); } }).await();
    expect(usesStockNativeExecutor(firstAgent)).toBe(false);
    expect(usesStockNativeExecutor(secondAgent)).toBe(true);
    await second.ctx.plugin({ name: 'custom-tool-executor', apply(ctx: Context) { registration(ctx); } }).await();
    expect(usesStockNativeExecutor(secondAgent)).toBe(false);
  } finally { await host.fiber.dispose(); }
});
