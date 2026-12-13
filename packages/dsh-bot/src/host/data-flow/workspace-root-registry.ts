import { bindWorkspaceList } from './workspace-list.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolSchema } from '@deepseek-ai/dsh-llm';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import type { DshBotRegistry } from '../registry.js';
import { requiresScopedExchange } from '../memory/exchange-lease.js';
import { describeRegistrations, presentTool } from './tool-definition.js';

interface Root {
  get(name: string, scope?: unknown): ToolDefinition | undefined;
  getAll(scope?: unknown): ToolDefinition[];
}
export interface RootService { setRoot?(root: Root): () => void }
interface NativeRegistryModule { NativeToolRegistry: new () => Root }
const registryModule = '@deepseek-ai/dsh-tools/pipeline';
export async function nativeRegistry() {
  return (await import(registryModule) as NativeRegistryModule).NativeToolRegistry;
}

/** 0.3 captures a ToolStep *before* prompt assembly. The native root is given
 * inherited registrations, including restrictions and tool replacements.
 * Preserve that resolution, the host layer above it and native dispatch. */
export function workspaceRoot(NativeToolRegistry: NativeRegistryModule['NativeToolRegistry'], agent: Agent, session: { registry?: DshBotRegistry },
  permits: (registry: DshBotRegistry) => (name: string) => boolean,
  narrow: (tool: ToolDefinition, scoped: boolean) => ToolSchema): Root {
  const open = new WeakMap<ToolDefinition, ToolDefinition>();
  const restricted = new WeakMap<ToolDefinition, ToolDefinition>();
  function entry(tool: ToolDefinition) {
    const scoped = requiresScopedExchange(session.registry?.memoryKernel);
    const cache = scoped ? restricted : open;
    const prior = cache.get(tool);
    if (prior) return prior;
    const projected = narrow(tool, scoped);
    const result = projected === tool ? tool : presentTool(tool, projected.description, projected.parameters);
    if (scoped && tool.name === 'list_agents' && result !== tool) bindWorkspaceList(result, agent, () => session.registry);
    cache.set(tool, result);
    return result;
  }
  return new class extends NativeToolRegistry {
    override get(name: string, scope?: unknown) {
      const tool = super.get(name, scope);
      return tool && scope === agent && session.registry ? entry(tool) : tool;
    }
    override getAll(scope?: unknown) {
      const tools = super.getAll(scope), registry = session.registry;
      if (!registry || scope !== agent) return tools;
      return describeRegistrations(agent, tools, () => {
        const allowed = permits(registry);
        return tools.filter(tool => allowed(tool.name)).map(entry);
      });
    }
  }();
}
