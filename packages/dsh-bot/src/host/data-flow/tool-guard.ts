import { ownsWorkerCapability, registerWorkerExternalCapabilities } from '../groups/worker-capabilities.js';
import { computerTool, ownsComputerTool } from '../bot-computer/chat.js';
import { currentSetup } from '../main-presence.js';
import { ownsHarmonyTool } from '../extensions/harmony/harmony-tool.js';
import { isAdmittedSupergroupInput } from '../supergroup/input-capability.js';
import { graphCapability } from './graph-capability.js';
import { connectorDestination, connectorDispatch } from './connector-boundary.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { BotKey } from '../../shared/identity.js';
import type { DshBotRegistry } from '../registry.js';
import { unknownLabel } from './labels.js';
import type { ManagedOutlets } from './outlets.js';
import { nativePolicy } from './native-policy.js';
import { localBotTools as local, projectAgentCatalog } from './tool-catalog.js';
import { isOwnedGroupTool, isAdmittedGroupInput, liveMemberState } from '../groups/worker-tool.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { isWorkspaceJobNotice } from '../common/workspace-job-notice.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { isScopedCollaborationInput } from '../supergroup/collaboration.js';
import { isAdmittedDelegateInput } from '../delegate/continuation.js';
import { observeWorkspaceChildResults, waitWorkspaceChildNotices, workspaceChildNotice } from '../delegate/workspace-child-proof.js';

/** Missing real Host infrastructure fails closed; older isolated unit fixtures have no memory kernel. */
export function outlets(registry: DshBotRegistry): ManagedOutlets | undefined {
  if (!registry.memoryKernel) return;
  if (!registry.memoryOutlets) throw new Error('Managed outlet service unavailable');
  return registry.memoryOutlets;
}
/** Native schedule payloads have no human authority. Only the current Bot's exact root main
 * can retain its existing audience when its own scheduler inserts a candidate notice.
 * All persistence still uses mergeLabels: an old unknown/no-egress label is never repaired here.
 */
export async function inheritOwnSchedule(agent: Agent, bot: BotKey, registry: DshBotRegistry, flow: ManagedOutlets): Promise<boolean> {
  const header = agent.session.header;
  if (header.parentSession || header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0) return false;
  try {
    const current = await registry.get(bot.botId);
    if (current.createdAt !== bot.botCreatedAt) return false;
    const main = await registry.mainSessions?.find(bot.botId);
    if (main?.sessionId !== agent.session.id) return false;
    await flow.inherit(agent.session.id, { readers: [bot], originTrust: 'candidate', sourceVersions: [], restrictions: [], grants: [] });
    return true;
  } catch { return false; }
}
/** Own lifetime is the Agent. Unload does not remove protection from surviving Agents. */
export function protectDataFlow(agent: Agent, bot: BotKey, registry: DshBotRegistry, pinBeforeTemporaryMask = false) {
  const flow = outlets(registry); if (!flow) return;
  const native = nativePolicy(agent, bot, registry, flow);
  const legacy = !flow.kernel.domain.table('flow_sessions').get(agent.session.id) &&
    agent.session.snapshotEvents().some(e => ['user/message', 'assistant/message', 'tool/result'].includes(e.type));
  return agent.ctx.effect(() => {
    // A blind author temporarily hides bash until the verified write. Pin
    // the permanent catalog now. Dispatch still checks the live definition.
    if (pinBeforeTemporaryMask) native.capture();
    const releaseWorkspace = native.registerWorkspaceTools();
    const releaseResults = observeWorkspaceChildResults(agent, flow.kernel);
    const releaseExternal = registerWorkerExternalCapabilities(agent, name => native.candidate(name) ? native.owns(name) : Boolean(connectorDestination(agent, name)));
    const off = agent.ctx.on('agent/pre-step', async (payload, next) => {
      if (payload.agent !== agent) return next();
      native.capture();
      if (payload.messages.some(m => m.source.kind === 'subagent-settled')) await waitWorkspaceChildNotices(flow.kernel, agent);
      const persisted = flow.kernel.domain.table('flow_sessions').get(agent.session.id);
      if (!persisted) await flow.inherit(agent.session.id, legacy || payload.messages.some(m =>
        ['dsh-bot-message', 'dsh-bot-message-sent', 'dsh-bot-group'].includes(m.source.kind)) ? unknownLabel() : {
        readers: 'shared', originTrust: 'candidate', sourceVersions: [], restrictions: [], grants: [],
      });
      for (const message of payload.messages) {
        // This exact transient title notice is consumed before model admission.
        if (currentSetup(agent, message)) continue;
        if (isWorkingDirectoryNotice(agent, message) || isWorkspaceJobNotice(agent, message) || workspaceChildNotice(flow.kernel, agent, message) || await isScopedCollaborationInput(agent, message)) continue;
        if (message.source.kind === 'user' && !agent.session.header.parentSession) {
          await flow.inherit(agent.session.id, { readers: [bot], originTrust: 'candidate',
            sourceVersions: [], restrictions: [], grants: [] });
        } else if (message.source.kind === 'dsh-bot-onboarding') {
          const state = registry.onboarding?.inputState(agent, bot, message);
          if (state === 'active') await flow.inherit(agent.session.id, { readers: [bot], originTrust: 'candidate', sourceVersions: [], restrictions: [], grants: [] });
          else if (state !== 'settled') await flow.inherit(agent.session.id, unknownLabel());
        } else if ((message.source as { kind: string }).kind === 'schedule') {
          if (!await inheritOwnSchedule(agent, bot, registry, flow)) await flow.inherit(agent.session.id, unknownLabel());
        } else if (message.source.kind === 'dsh-bot-supergroup-result') {
          if (!await isAdmittedSupergroupInput(agent, message)) throw new Error('Supergroup result capability unavailable');
        } else if (isAdmittedGroupInput(agent, message) || isAdmittedDelegateInput(agent, message)) {
          // Already inherited by the exact-content parent bridge before native delivery.
        } else if (!isNativeAmbientMessage(message) && !['user', 'dsh-bot-message', 'dsh-bot-message-sent',
          'dsh-bot-message-wake', 'dsh-bot-group', 'dsh-bot-delegate'].includes(message.source.kind)) {
          await flow.inherit(agent.session.id, unknownLabel());
        }
      }
      return next();
    }, { prepend: true });
    const catalog = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next();
      if (!Array.isArray(result.tools)) return result;
      return { ...result, tools: projectAgentCatalog(agent, registry, result.tools, bot) };
    }, { prepend: true });
    const guard = agent.ctx.tools.guard(exec => {
      if (exec.agent !== agent) return 'Wrong data-flow owner';
      if (exec.name === computerTool) return exec.parent === undefined && ownsComputerTool(agent, exec.name)
        ? undefined : 'A direct call to the original Bot Computer tool is required';
      if (exec.name === 'bot_dispatch_agent' && (exec.parent !== undefined || !ownsWorkerCapability(agent, exec.name)))
        return 'External delegation requires the original top-level Bot tool';
      if (exec.name === 'bot_message' && exec.parent !== undefined) return 'bot_message disabled inside run_code';
      if (isOwnedGroupTool(agent, exec.name)) return exec.parent === undefined ? undefined : 'group_message disabled inside run_code';
      if (ownsHarmonyTool(agent, exec.name)) return exec.parent === undefined ? undefined : 'Nested HarmonyOS execution is unavailable';
      if (local.has(exec.name) || graphCapability(agent, exec.callId)) return;
      if (connectorDestination(agent, exec.name)) return;
      if (native.candidate(exec.name)) return native.reason(exec);
      // Unknown tools, generic PTC and unmanaged external MCP remain closed.
      if (flow.label(agent.session.id).sourceVersions.length ||
        flow.label(agent.session.id).readers !== 'shared') return 'Data export blocked: unaudited tool boundary';
      return 'Data export blocked: unknown tool destination';
    });
    const result = agent.ctx.on('tools/execute', async (exec, next) => {
      if (connectorDestination(agent, exec.name)) return connectorDispatch(agent, bot, registry, flow, exec, next);
      if (native.candidate(exec.name)) return native.dispatch(exec, next, !!liveMemberState(agent));
      if (exec.name === 'group_message' && (!isOwnedGroupTool(agent, exec.name) || exec.parent !== undefined))
        throw new Error('Group tool identity changed or unavailable');
      const value = await next();
      if (ownsComputerTool(agent, exec.name)) return value;
      if (!local.has(exec.name) && !isOwnedGroupTool(agent, exec.name) && !ownsHarmonyTool(agent, exec.name) && !graphCapability(agent, exec.callId))
        await flow.inherit(agent.session.id, unknownLabel());
      return value;
    }, { prepend: true });
    return () => { catalog(); releaseResults(); releaseWorkspace(); releaseExternal(); off(); guard(); result(); };
  }, 'dsh-bot: retained data-flow guard');
}
