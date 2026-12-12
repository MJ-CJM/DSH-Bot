import { requiresScopedExchange } from '../memory/exchange-lease.js';
import en from '../../../locale/en.json' with { type: 'json' };
import { isDeepStrictEqual } from 'node:util';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope';
import type { ToolSchema } from '@deepseek-ai/dsh-llm';
import * as hostTools from '@deepseek-ai/dsh-tools';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { BotKey } from '../../shared/identity.js';
import { BOT_ID_PATTERN } from '../../shared/ids.js';
import type { DshBotRegistry } from '../registry.js';
import { getGroupWorkerBinding, groupWorkerMode, isLiveGroupWorker, isOwnedGroupTool } from '../groups/worker-tool.js';
import { connectorDestination } from './connector-boundary.js';
import { getBotBinding } from './agent-binding.js';
import { ownsNativeTool } from './native-policy.js';

export const localBotTools = new Set(['bot_memory_save', 'bot_memory_search', 'bot_memory_list', 'bot_memory_forget',
  'bot_message', 'bot_delegate', 'bot_notify', 'bot_follow_up', 'bot_group_recall', 'bot_supergroup']);

function catalogFilter(agent: Agent, registry: DshBotRegistry, owner = getBotBinding(agent)) {
  const denied = owner && registry.botSnapshot?.(owner.botId, owner.botCreatedAt)?.tools.deny;
  const scoped = requiresScopedExchange(registry.memoryKernel);
  const memory = registry.memoryAdmission?.toolFilterDuringCleanup?.(agent);
  return (name: string) => {
    if (!owner || denied?.includes(name) || memory && !memory(name) || !agent.ctx.tools.get(name, agent)) return false;
    if (scoped && name === 'bot_delegate' && !registry.config.supergroup.enabled) return false;
    if (name === 'subagent') return ownsNativeTool(agent, name) && registry.memoryAdmission?.offersWorkspaceSubagent?.(agent) === true;
    return localBotTools.has(name) || isOwnedGroupTool(agent, name) || ownsNativeTool(agent, name) || !!connectorDestination(agent, name);
  };
}

export function offersCatalogTool(agent: Agent, registry: DshBotRegistry, name: string): boolean {
  return catalogFilter(agent, registry)(name);
}

/** Apply the same callable boundaries before the Host logs the request's tool header. */
export function workspaceToolCatalog(tools: readonly ToolSchema[], permits: (name: string) => boolean, scoped = false): ToolSchema[] {
  return tools.filter(tool => permits(tool.name)).map(tool => {
    if (scoped && tool.name === 'bot_message') return { ...tool, description: en.tools['bot_message.scopedGuidance'],
      parameters: { type: 'object', additionalProperties: false, required: ['action', 'mode', 'to', 'content'], properties: {
        action: { type: 'string', enum: ['send'] }, mode: { type: 'string', enum: ['ask'] },
        to: { type: 'string', pattern: BOT_ID_PATTERN.source }, content: { type: 'string' }, priority: { type: 'string', enum: ['normal'] },
      } } };
    if (scoped && tool.name === 'bot_delegate') {
      const properties = tool.parameters.properties as Record<string, unknown>;
      return { ...tool, description: en.tools['bot_delegate.scopedGuidance'],
        parameters: { ...tool.parameters, properties: { ...properties, task: { type: 'string' } } } };
    }
    if (tool.name !== 'subagent') return tool;
    const allowed = new Set(['prompt', 'name', 'description']);
    const properties = Object.entries(tool.parameters.properties ?? {}).filter(([key]) => allowed.has(key));
    const required = Array.isArray(tool.parameters.required) ? tool.parameters.required.filter(key => allowed.has(key)) : undefined;
    return { ...tool, description: 'Start a fresh read-only research assistant in the current working directory. Its final findings return to this conversation automatically.',
      parameters: { ...tool.parameters, properties: Object.fromEntries(properties), ...(required ? { required } : {}), additionalProperties: false } };
  });
}

// On 0.2.2 the executor owns schema projection. The 0.2.1 runtime uses the assembly hook.
interface Executor {
  describe(tools: readonly ToolDefinition[]): { schemas: ToolSchema[] };
  execute(input: unknown): Promise<unknown>;
}
interface ExecutorRegistry { setExecutor?(executor: Executor): () => void }
const pipelineModule = '@deepseek-ai/dsh-tools/pipeline';
interface NativePipeline {
  ToolExecutionPipeline: new (ctx: Context) => object;
  executeToolBatch(input: unknown, pipeline: object, maxParallel: () => number): Promise<unknown>;
}
interface EffectLabel { label: string; children: EffectLabel[] }
function contributesExecutor(effects: readonly EffectLabel[]): boolean {
  return effects.some(effect => effect.label === 'tools.setExecutor()' || contributesExecutor(effect.children));
}

/** Use the public registration diagnostics to preserve the nearest executor, including
 * a custom one presenting exactly the same tools as the deployment's native executor. */
export function usesStockNativeExecutor(agent: Agent): boolean {
  const scopes = [...scopeChainOf(scopeOf(agent.ctx)), undefined];
  let nearest = scopes.length;
  let stock = false;
  for (const runtime of agent.ctx.registry.values()) {
    for (const fiber of runtime.fibers) {
      const rank = scopes.indexOf(scopeOf(fiber.ctx));
      if (rank < 0 || rank > nearest || !contributesExecutor(fiber.getEffects())) continue;
      stock = rank < nearest && runtime.name === 'native-tool-executor';
      nearest = rank;
    }
  }
  return stock;
}

const noop = () => {};
interface SessionCatalog { registry?: DshBotRegistry }
const sessionCatalogs = new WeakMap<Agent, SessionCatalog>();

export async function installWorkspaceCatalog(agent: Agent, registry: DshBotRegistry): Promise<() => void> {
  const runtime: ExecutorRegistry = agent.ctx.tools as typeof agent.ctx.tools & ExecutorRegistry;
  if (!runtime.setExecutor || !getBotBinding(agent)) return noop;
  const member = agent.session.header.parentSession && getGroupWorkerBinding(agent);
  const mode = member && groupWorkerMode(agent, member);
  if (agent.session.header.parentSession &&
      ((mode !== 'member' && mode !== 'guest') || !requiresScopedExchange(registry.memoryKernel))) return noop;
  const previous = sessionCatalogs.get(agent);
  if (previous) {
    previous.registry = registry;
    return () => { if (previous.registry === registry) delete previous.registry; };
  }
  const project = (hostTools as typeof hostTools & { projectToolSchema?: (tool: ToolDefinition, detach: boolean) => ToolSchema }).projectToolSchema;
  if (!project || !usesStockNativeExecutor(agent)) return noop;
  const projection = agent.ctx.tools.schemas(agent);
  const current = await agent.ctx.systemPrompt.assemble({ scope: agent });
  const ordered = (schemas: readonly ToolSchema[]) => [...schemas].sort((a, b) => a.name.localeCompare(b.name));
  // A PTC transport, preset-owned catalog or deployment-specific tool provider keeps its presentation and execution.
  if (!isDeepStrictEqual(ordered(current.tools), ordered(projection))) return noop;
  const { ToolExecutionPipeline, executeToolBatch } = await import(pipelineModule) as NativePipeline;
  const pipeline = new ToolExecutionPipeline(agent.ctx);
  // The stock NativeToolExecutor uses this public batch scheduler with a fallback
  // of ten; native per-batch concurrency overrides still take precedence.
  const session: SessionCatalog = { registry };
  const executor: Executor = {
    describe: tools => {
      const raw = tools.map(tool => project(tool, false));
      return { schemas: session.registry ? workspaceToolCatalog(raw, catalogFilter(agent, session.registry), requiresScopedExchange(session.registry.memoryKernel)) : raw };
    },
    execute: input => executeToolBatch(input, pipeline, () => 10),
  };
  // A bare agent.ctx shares the factory's Cordis fiber. Give the registration its own
  // fiber so its effect and its executor carry the same Agent scope when inspected.
  let installed = false;
  const provider = agent.ctx.plugin({ name: 'dsh-bot-workspace-catalog', inject: ['tools'], apply(owner: Context) {
    const ownedRuntime = owner.tools as typeof owner.tools & ExecutorRegistry;
    let attempted = false;
    const install = () => {
      if (attempted || !session.registry) return;
      if (member ? !isLiveGroupWorker(agent) : !registry.mainSessions?.boundSessionIds().includes(agent.session.id)) return;
      attempted = true;
      if (!usesStockNativeExecutor(agent)) return;
      try {
        if (!ownedRuntime.setExecutor) return;
        ownedRuntime.setExecutor(executor);
        installed = true;
        sessionCatalogs.set(agent, session);
      } catch (error) {
        // An executor already mounted directly on this Agent owns its dispatch.
        if (!(error instanceof Error) || !error.message.includes('Only one tool executor may be registered')) throw error;
      }
    };
    owner.effect(() => {
      const observe = owner.on('session/event', (subject, event) => {
        if (subject === agent.session && event.type === 'turn/start') install();
      });
      if (agent.session.snapshotEvents().some(event => event.type === 'turn/start')) install();
      return () => { observe(); if (sessionCatalogs.get(agent) === session) sessionCatalogs.delete(agent); };
    }, 'dsh-bot: session tool catalog');
  } });
  await provider.await();
  return () => {
    if (session.registry === registry) delete session.registry;
    // setExecutor leaves an unavailable scope on disposal. Once a turn has locked
    // the preset, the native execution fiber remains Agent-owned until Agent teardown.
    if (!installed) void provider.dispose();
  };
}

export function projectAgentCatalog(agent: Agent, registry: DshBotRegistry, tools: readonly ToolSchema[], owner: BotKey): ToolSchema[] {
  return workspaceToolCatalog(tools, catalogFilter(agent, registry, owner), requiresScopedExchange(registry.memoryKernel));
}
