import { registeredTool } from '../data-flow/tool-definition.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools';
import en from '../../../locale/en.json' with { type: 'json' };
import { getBotBinding } from '../data-flow/agent-binding.js';
import { OperationError } from '../common/operations.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import { supergroupCandidateIds, supergroupInputSchema } from './service.js';

export const SUPERGROUP_TOOL = 'bot_supergroup';
const ownedSupergroupTools = new WeakMap<Agent, ToolDefinition>();
export function ownsSupergroupTool(agent: Agent, name: string): boolean {
  const definition = ownedSupergroupTools.get(agent);
  return name === SUPERGROUP_TOOL && !!definition && registeredTool(agent, name) === definition;
}
/** Agent-owned watcher survives late Host service activation and volatile mode updates. */
export function registerSupergroupTool(agent: Agent) {
  const ctx = agent.ctx;
  return ctx.effect(() => {
    let release: (() => void) | undefined, releasePrompt: (() => void) | undefined, releaseContinuation: (() => void) | undefined;
    const definition = defineTool({ name: SUPERGROUP_TOOL, description: en.tools['bot_supergroup.description'],
      parameters: { action: { type: 'string', required: true, enum: ['assign', 'dispatch', 'start', 'continue', 'status', 'cancel'] },
        botId: { type: 'string', description: 'For dispatch, use the Bot named by the user or an allowed member when the Host has authorized this leader to select a recipient.' },
        memberIds: { type: 'array', items: { type: 'string' }, description: 'For assign, choose one or more authorized specialists suited to the goal. Each gets a separate task. For start, choose two or more existing Bots to discuss a shared task.' },
        workId: { type: 'string', description: 'Only for continue, status or cancel. Omit to use the latest work in this conversation.' } },
      output: { schema: { type: 'object', additionalProperties: true }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(_args, exec) {
        exec.signal.throwIfAborted();
        const registry = ctx.get('dshBots'), binding = getBotBinding(agent);
        if (exec.agent !== agent || exec.parent !== undefined || ctx.tools.get(exec.name, agent) !== definition ||
          !binding || !registry?.supergroup || !registry.config.supergroup.enabled) throw new OperationError('approval-denied');
        const header = agent.session.header;
        if (header.parentSession || header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0) throw new OperationError('approval-denied');
        const input = supergroupInputSchema.parse(exec.arguments);
        try {
          return JSON.parse(JSON.stringify(await registry.supergroup.invoke(agent, input, exec.signal)));
        } catch (error) {
          if (input.action === 'assign' || input.action === 'dispatch' || input.action === 'continue') {
            if (hasOperationCode(error, 'dispatch-recipient-unconfirmed')) return { state: 'blocked', code: error.code, reason: en.tools['bot_supergroup.dispatchRecipientUnconfirmed'] };
            if (hasOperationCode(error, 'dispatch-task-unconfirmed')) return { state: 'blocked', code: error.code, reason: en.tools[input.action === 'assign'
              ? 'bot_supergroup.teamGoalUnconfirmed' : 'bot_supergroup.dispatchTaskUnconfirmed'] };
            if (hasOperationCode(error, 'dispatch-material-unapproved')) return { state: 'blocked', code: error.code, reason: en.tools['bot_supergroup.dispatchMaterialUnapproved'] };
            if (input.action !== 'continue' && hasOperationCode(error, 'unavailable'))
              return { state: 'blocked', code: error.code, reason: en.tools['bot_supergroup.dispatchMemberUnavailable'] };
          }
          throw error;
        }
      },
    });
    const sync = () => {
      const registry = ctx.get('dshBots'), binding = getBotBinding(agent);
      const enabled = !!binding && !!registry?.supergroup && !!registry.config.supergroup.enabled
        && !agent.session.header.parentSession && !agent.session.header.origin;
      // Bot deny policy is checked against the current committed record, not a stale preset copy.
      const bot = enabled && binding && registry?.onboardingSnapshot(binding.botId, binding.botCreatedAt);
      releasePrompt?.(); releasePrompt = undefined; releaseContinuation?.(); releaseContinuation = undefined;
      if (enabled && registry && binding && bot && !bot.tools.deny.includes(SUPERGROUP_TOOL)) {
        if (!release) {
          const unregister = ctx.tools.register(definition);
          ownedSupergroupTools.set(agent, definition);
          release = () => { ownedSupergroupTools.delete(agent); unregister(); };
        }
        const available = registry.directorySnapshot();
        let ids: string[] = [];
        const config = registry.config.supergroup;
        try { ids = supergroupCandidateIds(binding.botId, available, config); }
        catch { /* An explicitly oversized configuration grants no discoverable pool. */ }
        const directory = ids.flatMap(id => available.filter(row => row.id === id));
        const policy = config.leaderDispatch;
        const allowed = policy?.leader.botId === binding.botId && policy.leader.botCreatedAt === binding.botCreatedAt
          ? policy.members.filter(member => ids.includes(member.botId) &&
              registry.onboardingSnapshot(member.botId, member.botCreatedAt)).map(member => member.botId) : [];
        const workspace = config.leaderWorkspace
          ? `\nWorkspace for assigned file tasks: ${JSON.stringify(config.leaderWorkspace)}. ${en.tools['bot_supergroup.leaderWorkspace']}`
          : '';
        const harmonyConfig = config.leaderHarmony;
        const harmony = harmonyConfig && allowed.length
          ? `\n${en.tools['bot_harmony_verify.leader'].replace('{project}', () => JSON.stringify(harmonyConfig.projectName))
            .replace('{operators}', () => JSON.stringify(harmonyConfig.operators.filter(key => allowed.includes(key.botId)).map(key => key.botId)))}`
          : '';
        const leaderGuidance = allowed.length ? `\n${en.tools['bot_supergroup.leaderDispatchInstructions']} ${JSON.stringify(allowed)}${workspace}${harmony}` : '';
        releasePrompt = ctx.systemPrompt.section({ name: 'dsh-bot:supergroup', order: 9050,
          text: `${en.tools['bot_supergroup.instructions']}\n${JSON.stringify(directory)}${leaderGuidance}` });
        if (registry.supergroup?.continuationInstruction) releaseContinuation = ctx.systemPrompt.context({ name: 'dsh-bot:original-task-continuation', order: 9051, required: true, interpolate: false,
          text: () => ctx.get('dshBots')?.supergroup?.continuationInstruction(agent) ?? '' });
      } else { release?.(); release = undefined; }
    };
    const offInput = ctx.on('agent/pre-step', async (payload, next) => {
      await ctx.get('dshBots')?.supergroup?.checkContinuation?.(agent, payload.messages); return next();
    });
    const offStatus = ctx.on('agent/status', ({ status }) => {
      if (status === 'idle') void ctx.get('dshBots')?.supergroup?.observeContinuation?.(agent)?.catch(() => {});
    });
    const off = ctx.on('dsh-bot/supergroup-changed', sync);
    const offBots = ctx.on('dsh-bot/changed', sync);
    sync();
    return () => { off(); offBots(); releaseContinuation?.(); offInput(); offStatus(); release?.(); releasePrompt?.(); release = undefined; };
  }, 'dsh-bot: current conversation Supergroup tool');
}
