import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { usesStockNativeExecutor } from '../data-flow/tool-catalog.js';
import { nativeRegistry, type RootService } from '../data-flow/workspace-root-registry.js';

/** On 0.3 the desktop registers CUA directly on each Agent, so an inherited
 * allow: [] restriction leaves it visible. Narrow both lookup and declaration
 * for these dedicated, restricted Agents only. Keep the native restrictions,
 * execution guards and final empty-catalog checks independent. */
export async function restrictLocalPrograms(agent: Agent, beforeAgentCreated = false) {
  const runtime = agent.ctx.tools as typeof agent.ctx.tools & RootService;
  if (!runtime.setRoot || (!beforeAgentCreated && !runtime.get('cua_run_code', agent))) return;
  const Native = await nativeRegistry();
  if (!usesStockNativeExecutor(agent, true)) return;
  const root = new class extends Native {
    override get(name: string, scope?: unknown) {
      if (scope === agent && name === 'cua_run_code') return;
      return super.get(name, scope);
    }
    override getAll(scope?: unknown) {
      const entries = super.getAll(scope);
      return scope === agent ? entries.filter(tool => tool.name !== 'cua_run_code') : entries;
    }
  }();
  // A bare agent.ctx shares its factory's fiber. Own the registration in
  // this Agent's scope so parallel siblings still see their stock registry.
  const provider = agent.ctx.plugin({ name: 'dsh-bot-restricted-catalog', inject: ['tools'], apply(owner: Context) {
    const scoped = owner.tools as typeof owner.tools & RootService;
    if (scoped.setRoot && usesStockNativeExecutor(agent, true)) scoped.setRoot(root);
  } });
  await provider.await();
}
