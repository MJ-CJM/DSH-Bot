import { registeredTool } from '../data-flow/tool-definition.js';
import { NATIVE_TOOL_NAMES } from '../data-flow/native-tools.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools';
import { OperationError } from '../common/operations.js';

export type GroupWorkerMode = 'member' | 'guest' | 'memory' | 'supergroup';

const toolsByMode: Record<GroupWorkerMode, readonly string[]> = {
  member: ['bot_task_status', 'bot_knowledge_check', 'group_message', 'bot_follow_up', 'bot_memory_search', 'bot_memory_list', 'bot_memory_save', 'bot_memory_forget'],
  guest: ['bot_memory_search', 'bot_memory_list'],
  memory: ['bot_memory_search', 'bot_memory_list', 'bot_memory_save'],
  supergroup: ['group_message'],
};
const definitions = new WeakMap<Agent, Set<ToolDefinition>>();
const protectedAgents = new WeakSet<Agent>();
const executionGuards = new WeakMap<Agent, (name: string) => boolean>();
const externalCapabilities = new WeakMap<Agent, (name: string) => boolean>();
export const executionWorkerMode = (mode: GroupWorkerMode | undefined): boolean =>
  mode === 'member' || mode === 'guest' || mode === 'supergroup';
/** Only the retained data-flow guard may admit native definitions and managed connectors. */
export function registerWorkerExternalCapabilities(agent: Agent, permits: (name: string) => boolean) {
  externalCapabilities.set(agent, permits);
  return () => { if (externalCapabilities.get(agent) === permits) externalCapabilities.delete(agent); };
}
/** Recheck after asynchronous persistence/approval, immediately before the real tool dispatch. */
export function assertWorkerExecution(agent: Agent, name: string) {
  if (protectedAgents.has(agent) && !executionGuards.get(agent)?.(name)) throw new OperationError('approval-denied');
}
export const groupWorkerPermits = (mode: GroupWorkerMode | undefined, name: string): boolean =>
  mode !== undefined && toolsByMode[mode].includes(name);

/** Remember the actual capability bound to this Agent, never trust a tool name by itself. */
export function registerWorkerCapability(agent: Agent, definition: ToolDefinition) {
  const unregister = agent.ctx.tools.register(definition);
  const owned = definitions.get(agent) ?? new Set<ToolDefinition>();
  definitions.set(agent, owned);
  owned.add(definition);
  return () => { owned.delete(definition); unregister(); };
}
export function ownsWorkerCapability(agent: Agent, name: string): boolean {
  const definition = registeredTool(agent, name);
  return definition !== undefined && definitions.get(agent)?.has(definition) === true;
}

// rc.5 resolves Web readiness per route after the worker mask is installed.
// restrict() accepts a registered inherited candidate before it is visible
// to this Agent. Leave readiness, other masks and pinned identity checks intact.
function workerMask(agent: Agent, mode: GroupWorkerMode | undefined) {
  if (!executionWorkerMode(mode)) return agent.ctx.tools.restrict({ allow: [] });
  const visible = NATIVE_TOOL_NAMES.filter(name => name !== 'send_message' && registeredTool(agent, name) !== undefined);
  const deferred = (['web_search', 'web_fetch'] as const).filter(name => !visible.includes(name));
  // Some presets register only one or neither. Try successively narrower
  // masks; a failure to apply even the original restriction must propagate.
  if (mode === 'member' || mode === 'guest') {
    const candidates = deferred.length > 1 ? [deferred, ...deferred.map(name => [name])] : deferred.map(name => [name]);
    for (const names of candidates) {
      try { return agent.ctx.tools.restrict({ allow: [...visible, ...names] }); }
      catch (error) {
        if (!(error instanceof Error) || !/^tools\.restrict\(\) names unknown (?:global|inherited) tool/u.test(error.message)) throw error;
      }
    }
  }
  return agent.ctx.tools.restrict({ allow: visible });
}

/** The agent owns the guard through unload and loss of the worker reservation. */
export function protectWorkerCapabilities(agent: Agent, currentMode: () => GroupWorkerMode | undefined, initialMode = currentMode(),
  executionPermitted: (name: string) => boolean = () => true,
  inScope: (name: string) => boolean = () => true) {
  if (protectedAgents.has(agent)) return;
  const permits = (name: string) => {
    // Native parent messages would bypass the group's result and approval path.
    if (!inScope(name) || name === 'send_message') return false;
    const mode = currentMode();
    if (groupWorkerPermits(mode, name) && ownsWorkerCapability(agent, name)) return true;
    return executionWorkerMode(mode) && executionPermitted(name) && externalCapabilities.get(agent)?.(name) === true;
  };
  agent.ctx.effect(() => {
    const mask = workerMask(agent, initialMode);
    // rc.2 has selectable PTC presentation. rc.5 moved presentation off ToolRuntime.
    // Dispatch and nested-call isolation are enforced independently on both hosts.
    const presentation = agent.ctx.tools.presentAs?.('native');
    const allowed = (exec: ToolExecution) => exec.agent === agent && exec.parent === undefined && permits(exec.name);
    const reason = 'This task may only use its authorized Bot tools';
    const prepare = agent.ctx.on('tools/pre-execute', async (exec, next) =>
      allowed(exec) ? next() : { kind: 'deny', reason }, { prepend: true });
    const guard = agent.ctx.tools.guard(exec => allowed(exec) ? undefined : reason);
    const dispatch = agent.ctx.on('tools/execute', async (exec, next) => {
      if (!allowed(exec)) throw new OperationError('approval-denied');
      return next();
    }, { prepend: true });
    const prompt = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next();
      return Array.isArray(result.tools) ? { ...result, tools: result.tools.filter(tool => permits(tool.name)) } : result;
    }, { prepend: true });
    executionGuards.set(agent, permits);
    protectedAgents.add(agent);
    return () => { protectedAgents.delete(agent); executionGuards.delete(agent); prompt(); dispatch(); guard(); prepare(); presentation?.(); mask(); };
  }, 'dsh-bot: group worker tool isolation');
}
