import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';

// A 0.3 root may only read the registrations the Host supplied it. Re-entering
// ctx.tools from getAll is an inclusion cycle. Keep this view synchronous and
// local to the one Agent being described, never across approval or dispatch.
const describing = new WeakMap<Agent, Map<string, ToolDefinition>>();
const originals = new WeakMap<ToolDefinition, ToolDefinition>();

export function describeRegistrations<T>(agent: Agent, tools: readonly ToolDefinition[], read: () => T): T {
  const prior = describing.get(agent);
  describing.set(agent, new Map(tools.map(tool => [tool.name, tool])));
  try { return read(); }
  finally { if (prior) describing.set(agent, prior); else describing.delete(agent); }
}

export function registeredTool(agent: Agent, name: string): ToolDefinition | undefined {
  const entries = describing.get(agent);
  if (entries) return entries.get(name);
  const tool = agent.ctx.tools.get(name, agent);
  return tool && (originals.get(tool) ?? tool);
}

export function matchesRegistration(agent: Agent, name: string, pinned: ToolDefinition): boolean {
  const visible = registeredTool(agent, name);
  // An execution-host registry may wrap the root's entry after getAll.
  // Only use its origin to describe the tool. Actual dispatch always checks identity.
  return !!visible && (visible === pinned || (describing.has(agent) &&
    (pinned as ToolDefinition & { origin?: ToolDefinition }).origin === visible));
}

/** Preserve getters and the entire native execution contract. Only the schema
 * varies. Both get and getAll must return this same entry for a captured step. */
export function presentTool(tool: ToolDefinition, description: string, parameters: ToolDefinition['parameters']): ToolDefinition {
  const descriptors = Object.getOwnPropertyDescriptors(tool);
  const entry = Object.create(Object.getPrototypeOf(tool), { ...descriptors,
    ...(descriptors.execute ? { execute: { ...descriptors.execute, configurable: true } } : {}),
    description: { value: description, enumerable: true }, parameters: { value: parameters, enumerable: true } }) as ToolDefinition;
  originals.set(entry, tool);
  return entry;
}
