import { matchesRegistration, registeredTool } from './tool-definition.js';
import { assertWorkerExecution } from '../groups/worker-capabilities.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition, ToolExecution } from '@deepseek-ai/dsh-tools';
import type { BotKey } from '../../shared/identity.js';
import type { DshBotRegistry } from '../registry.js';
import type { ManagedOutlets } from './outlets.js';
import { canReadLabel } from './labels.js';
import { isWorkspaceChildRequest, runWorkspaceChildCall } from '../delegate/workspace-child.js';
import { assertAssignmentFile, hasAssignmentFileTool } from '../supergroup/workspace-files.js';

/** Browser provider registration only publishes a name in rc.2; it exposes no exact
 * Session-owned ToolDefinition catalog. Never infer browser authority from providerName,
 * mcp__ prefix, description or schema. Per-Bot browser MCP may instead use the existing
 * explicitly assigned managed connector boundary.
 */

/** Closed catalog verified against the rc.2 preset's public tools. No namespace/prefix admission.
 * A fresh same-Bot workspace child is bound during the native subagent call. Cross-Bot
 * delegation uses bot_delegate, which records its audience before startup.
 * run_code remains closed: its transport and all nested dispatches need a separate audit.
 */
export { NATIVE_TOOL_NAMES } from './native-tools.js';
import { NATIVE_TOOL_NAMES, WORKSPACE_TOOL_NAMES } from './native-tools.js';

/** Host registration is trusted, not third-party plugin isolation. rc.2 exposes exact definitions
 * via tools.get, but no public publisher identity. Pin all visible definitions once after preset
 * initialization (first pre-step, or first direct dispatch); reject subsequent shadow/replacements.
 */
const privateSourceTools = new Set<string>(WORKSPACE_TOOL_NAMES);
export const WORKSPACE_CHILD_REQUIRED = 'This Bot can start a fresh subagent in its current workspace only';

const workspaceOwners = new WeakMap<Agent, (name: string) => boolean>();
export const isWorkspaceSourceTool = (name: string): boolean => privateSourceTools.has(name);
export function ownsWorkspaceTool(agent: Agent, name: string): boolean {
  return privateSourceTools.has(name) && ownsNativeTool(agent, name);
}
export function ownsNativeTool(agent: Agent, name: string): boolean { return workspaceOwners.get(agent)?.(name) === true; }

export function nativePolicy(agent: Agent, bot: BotKey, registry: DshBotRegistry, flow: ManagedOutlets) {
  let definitions: Map<string, ToolDefinition> | undefined;
  const enabled = () => registry.config?.nativeToolPolicy !== 'restricted';
  const capture = () => {
    if (definitions) return;
    definitions = new Map();
    // Keep subagent separate from the catalog inherited by group workers.
    for (const name of [...NATIVE_TOOL_NAMES, 'subagent']) {
      const definition = registeredTool(agent, name);
      if (definition) definitions.set(name, definition);
    }
  };
  const owns = (name: string) => {
    if (!enabled()) return false;
    capture();
    const definition = definitions?.get(name);
    // The 0.3 tool resolves a name within the agent tree. Its "agent" is not a
    // session ID, so an audience checked against agent_id cannot authorize it.
    if (name === 'send_message') {
      const fields = definition?.parameters.properties;
      if (!fields || !Object.hasOwn(fields, 'agent_id') || Object.hasOwn(fields, 'agent')) return false;
    }
    return definition !== undefined && matchesRegistration(agent, name, definition);
  };
  const assertAllowed = (exec: ToolExecution) => {
    exec.signal.throwIfAborted();
    if (exec.agent !== agent || !owns(exec.name)) throw new Error('Native tool identity changed or unavailable');
    assertWorkerExecution(agent, exec.name, exec);
    if (exec.name === 'subagent' && (exec.parent !== undefined || !isWorkspaceChildRequest(exec.arguments) ||
        !registry.memoryAdmission?.offersWorkspaceSubagent(agent))) throw new Error(WORKSPACE_CHILD_REQUIRED);
    flow.kernel.assertReadable(); flow.kernel.assertOwnership();
    const label = flow.label(agent.session.id);
    if (label.restrictions.some(r => ['revoked', 'pending-cleanup', 'secret'].includes(r)))
      throw new Error('Restricted native execution source');
    return label;
  };
  return {
    capture, owns,
    registerWorkspaceTools() {
      // A new child shares the parent's preset, but not its Agent-local deny guard.
      const permitted = (name: string) => owns(name) && !registry.botSnapshot?.(bot.botId, bot.botCreatedAt)?.tools?.deny.includes(name);
      workspaceOwners.set(agent, permitted);
      return () => { if (workspaceOwners.get(agent) === permitted) workspaceOwners.delete(agent); };
    },
    candidate: (name: string) => name === 'subagent' || (NATIVE_TOOL_NAMES as readonly string[]).includes(name),
    reason(exec: ToolExecution): string | undefined {
      try { assertAllowed(exec); } catch (error) { return error instanceof Error ? error.message : 'Native execution unavailable'; }
    },
    async dispatch<T>(exec: ToolExecution, next: () => Promise<T>, groupWorker = false): Promise<T> {
      const label = assertAllowed(exec);
      if (hasAssignmentFileTool(agent, exec.name)) {
        assertAssignmentFile(agent, exec);
        // An exact admitted workspace path shares the task's existing audience.
        // Preserve any narrower label and check the path again after later hooks.
        return next();
      }
      // File, shell and job results can contain the Bot's private data. Narrow before
      // execution so group return must pass the existing exact-content approval boundary.
      // Keep the worker's inherited input distinct from its own memory reads.
      // flow.label still includes every durable receipt on both dispatch and export.
      const input = groupWorker && (flow.kernel.blocked || flow.kernel.isFreshAfterRecovery(agent.session))
        ? flow.kernel.domain.table('flow_sessions').get(agent.session.id)?.label : undefined;
      await flow.inherit(agent.session.id, { ...(input ?? label), readers: privateSourceTools.has(exec.name) ||
        (exec.name === 'skill' && registry.config.selfSkillBotIds?.includes(bot.botId)) || label.readers === 'shared' ? [bot] : label.readers,
        originTrust: 'candidate' });
      if (exec.name === 'send_message') {
        const args = exec.arguments as { agent_id?: unknown };
        const id = args?.agent_id;
        if (typeof id !== 'string' || !id || 'agent' in args) throw new Error('Missing or ambiguous native message target');
        const source = flow.label(agent.session.id), target = flow.label(id);
        if (target.readers === 'shared' ? source.readers !== 'shared' :
          !target.readers.length || !target.readers.every(reader => canReadLabel(source, reader)))
          throw new Error('Native message audience exceeds current data scope');
        await flow.inherit(id, source);
        if (exec.arguments !== args || args.agent_id !== id || 'agent' in args) throw new Error('Native message target changed');
      }
      assertAllowed(exec); // asynchronous persistence must not permit policy/definition changes
      if (exec.name === 'subagent') return runWorkspaceChildCall(exec, bot, next);
      return next();
    },
  };
}
