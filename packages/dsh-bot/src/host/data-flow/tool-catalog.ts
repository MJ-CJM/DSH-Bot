import { ownsWorkerCapability } from '../groups/worker-capabilities.js';
import { computerTool, offersComputerTool } from '../bot-computer/chat.js';
import { ownsHarmonyTool } from '../extensions/harmony/harmony-tool.js';
import { nativeRegistry, workspaceRoot, type RootService } from './workspace-root-registry.js';
import { registeredTool } from './tool-definition.js';
import { requiresScopedExchange } from '../memory/exchange-lease.js';
import en from '../../../locale/en.json' with { type: 'json' };
import { isDeepStrictEqual } from 'node:util';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope';
import type { ToolSchema } from '@deepseek-ai/dsh-llm';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { BotKey } from '../../shared/identity.js';
import { BOT_ID_PATTERN } from '../../shared/ids.js';
import type { DshBotRegistry } from '../registry.js';
import { getGroupWorkerBinding, groupWorkerMode, isLiveGroupWorker, isOwnedGroupTool } from '../groups/worker-tool.js';
import { connectorDestination } from './connector-boundary.js';
import { getBotBinding } from './agent-binding.js';
import { ownsNativeTool } from './native-policy.js';
import { WORKSPACE_CHILD_FIELDS } from './native-tools.js';

export const localBotTools = new Set(['bot_task_status', 'bot_knowledge_check', 'bot_memory_save', 'bot_memory_search', 'bot_memory_list', 'bot_memory_forget',
  'bot_dispatch_agent', 'bot_message', 'bot_delegate', 'bot_notify', 'bot_follow_up', 'bot_group_recall', 'bot_supergroup']);

function catalogFilter(agent: Agent, registry: DshBotRegistry, owner = getBotBinding(agent)) {
  const denied = owner && registry.botSnapshot?.(owner.botId, owner.botCreatedAt)?.tools.deny;
  const scoped = requiresScopedExchange(registry.memoryKernel);
  const memory = registry.memoryAdmission?.toolFilterDuringCleanup?.(agent);
  return (name: string) => {
    if (!owner || denied?.includes(name) || memory && !memory(name) || !registeredTool(agent, name)) return false;
    if (name === 'bot_dispatch_agent') return ownsWorkerCapability(agent, name);
    if (name === computerTool) return offersComputerTool(agent, name);
    if (scoped && name === 'bot_delegate' && !registry.config.supergroup.enabled) return false;
    if (name === 'subagent') return ownsNativeTool(agent, name) && registry.memoryAdmission?.offersWorkspaceSubagent?.(agent) === true;
    return localBotTools.has(name) || ownsHarmonyTool(agent, name) || isOwnedGroupTool(agent, name) || ownsNativeTool(agent, name) || !!connectorDestination(agent, name);
  };
}

export function offersCatalogTool(agent: Agent, registry: DshBotRegistry, name: string): boolean {
  return catalogFilter(agent, registry)(name);
}

/** Apply the same callable boundaries before the Host logs the request's tool header. */
export function workspaceToolCatalog(tools: readonly ToolSchema[], permits: (name: string) => boolean, scoped = false): ToolSchema[] {
  return tools.filter(tool => permits(tool.name)).map(tool => {
    if (scoped && tool.name === 'list_agents') return { ...tool, description: en.tools['list_agents.scopedGuidance'] };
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
    const allowed = new Set<string>(WORKSPACE_CHILD_FIELDS);
    const properties = Object.entries(tool.parameters.properties ?? {}).filter(([key]) => allowed.has(key));
    const required = Array.isArray(tool.parameters.required) ? tool.parameters.required.filter(key => allowed.has(key)) : undefined;
    return { ...tool,
      parameters: { ...tool.parameters, properties: Object.fromEntries(properties), ...(required ? { required } : {}), additionalProperties: false } };
  });
}

// On 0.2.2 the executor owns schema projection. The 0.2.1 runtime uses the assembly hook.
interface Executor {
  describe(tools: readonly ToolDefinition[]): { schemas: ToolSchema[] };
  execute(input: unknown): Promise<unknown>;
}
interface ExecutorRegistry { setExecutor?(executor: Executor): () => void }
// This public host package is only present on releases with pluggable executors.
const executorModule = '@deepseek-ai/dsh-tool-executor-native';
interface NativeExecutorModule { NativeToolExecutor: new (ctx: Context) => Executor }
interface EffectLabel { label: string; children: EffectLabel[] }
function contributes(effects: readonly EffectLabel[], label: string): boolean {
  return effects.some(effect => effect.label === label || contributes(effect.children, label));
}

/** Use the public registration diagnostics to preserve the nearest executor, including
 * a custom one presenting exactly the same tools as the deployment's native executor. */
export function usesStockNativeExecutor(agent: Agent, root = false): boolean {
  const scopes = [...scopeChainOf(scopeOf(agent.ctx)), undefined];
  let nearest = scopes.length;
  let stock = false;
  for (const runtime of agent.ctx.registry.values()) {
    for (const fiber of runtime.fibers) {
      const rank = scopes.indexOf(scopeOf(fiber.ctx));
      if (rank < 0 || rank > nearest || !contributes(fiber.getEffects(), root ? 'tools.setRoot()' : 'tools.setExecutor()')) continue;
      stock = rank < nearest && runtime.name === (root ? 'native-tool-registry' : 'native-tool-executor');
      nearest = rank;
    }
  }
  return stock;
}

const noop = () => {};
interface SessionCatalog { registry?: DshBotRegistry }
const sessionCatalogs = new WeakMap<Agent, SessionCatalog>();

async function workspaceExecutor(agent: Agent, session: SessionCatalog) {
  const projection = agent.ctx.tools.schemas(agent);
  const current = await agent.ctx.systemPrompt.assemble({ scope: agent });
  const ordered = (schemas: readonly ToolSchema[]) => [...schemas].sort((a, b) => a.name.localeCompare(b.name));
  // A PTC transport, preset-owned catalog or deployment-specific tool provider keeps its presentation and execution.
  if (!isDeepStrictEqual(ordered(current.tools), ordered(projection))) return;
  const { NativeToolExecutor } = await import(executorModule) as NativeExecutorModule;
  // Only narrow the advertised schemas. The host owns scheduling, execution and settlement.
  class WorkspaceExecutor extends NativeToolExecutor {
    override describe(tools: readonly ToolDefinition[]) {
      const raw = super.describe(tools);
      if (!session.registry) return raw;
      return { ...raw, schemas: workspaceToolCatalog(raw.schemas, catalogFilter(agent, session.registry),
        requiresScopedExchange(session.registry.memoryKernel)) };
    }
  }
  return new WorkspaceExecutor(agent.ctx);
}

export async function installWorkspaceCatalog(agent: Agent, registry: DshBotRegistry): Promise<() => void> {
  const runtime = agent.ctx.tools as typeof agent.ctx.tools & ExecutorRegistry & RootService;
  const useRoot = !runtime.setExecutor && !!runtime.setRoot;
  if ((!runtime.setExecutor && !useRoot) || !getBotBinding(agent)) return noop;
  const member = agent.session.header.parentSession && getGroupWorkerBinding(agent);
  const mode = member && groupWorkerMode(agent, member);
  if (agent.session.header.parentSession &&
      ((mode !== 'member' && mode !== 'guest') || !requiresScopedExchange(registry.memoryKernel))) return noop;
  const previous = sessionCatalogs.get(agent);
  if (previous) {
    previous.registry = registry;
    return () => { if (previous.registry === registry) delete previous.registry; };
  }
  if (!usesStockNativeExecutor(agent, useRoot)) return noop;
  const session: SessionCatalog = { registry };
  const executor = useRoot ? undefined : await workspaceExecutor(agent, session);
  const root = useRoot ? workspaceRoot(await nativeRegistry(), agent, session, current => catalogFilter(agent, current),
    (tool, scoped) => workspaceToolCatalog([tool], () => true, scoped)[0] ?? tool) : undefined;
  if (!root && !executor) return noop;
  // A bare agent.ctx shares the factory's Cordis fiber. Give the registration its own
  // fiber so its effect and its executor carry the same Agent scope when inspected.
  let installed = false;
  const provider = agent.ctx.plugin({ name: 'dsh-bot-workspace-catalog', inject: ['tools'], apply(owner: Context) {
    const ownedRuntime = owner.tools as typeof owner.tools & ExecutorRegistry & RootService;
    let attempted = false;
    const install = () => {
      if (attempted || !session.registry) return;
      if (member ? !isLiveGroupWorker(agent) : !registry.mainSessions?.boundSessionIds().includes(agent.session.id)) return;
      attempted = true;
      if (!usesStockNativeExecutor(agent, useRoot)) return;
      try {
        if (root && ownedRuntime.setRoot) {
          // Pin exact host definitions before the first root projection.
          ownsNativeTool(agent, 'subagent');
          ownedRuntime.setRoot(root);
        } else if (executor && ownedRuntime.setExecutor) ownedRuntime.setExecutor(executor);
        else return;
        installed = true;
        sessionCatalogs.set(agent, session);
      } catch (error) {
        // An executor already mounted directly on this Agent owns its dispatch.
        if (!(error instanceof Error) || !/Only one (?:tool executor may be registered|root tool registry may be installed)/.test(error.message)) throw error;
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
    // Both root and executor registration leave an unavailable scope on disposal. Once a turn has locked
    // the preset, the native execution fiber remains Agent-owned until Agent teardown.
    if (!installed) void provider.dispose();
  };
}

export function projectAgentCatalog(agent: Agent, registry: DshBotRegistry, tools: readonly ToolSchema[], owner: BotKey): ToolSchema[] {
  return workspaceToolCatalog(tools, catalogFilter(agent, registry, owner), requiresScopedExchange(registry.memoryKernel));
}
