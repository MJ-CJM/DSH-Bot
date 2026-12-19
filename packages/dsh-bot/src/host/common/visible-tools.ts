import type { Agent } from '@deepseek-ai/dsh-agent';

type Entry = { readonly name: string };
interface ToolCatalog {
  schemas?(agent: Agent): readonly Entry[];
  getAll?(agent: Agent): readonly Entry[];
}

/** Read the selected root for this Agent. A missing or failed registry must
 * never be interpreted as proof that a restricted worker has no tools. */
export function visibleTools(agent: Agent, tools: ToolCatalog = agent.ctx.tools): readonly Entry[] {
  if (typeof tools.schemas === 'function') return tools.schemas(agent);
  if (typeof tools.getAll === 'function') return tools.getAll(agent);
  throw new Error('Host tool catalog unavailable');
}
