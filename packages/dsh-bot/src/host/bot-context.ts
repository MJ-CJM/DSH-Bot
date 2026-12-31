import { restrictLocalPrograms } from './common/restricted-tools.js';
import { ownerOutputs } from './groups/leader-repair.js';
import { coordinationScope, coordinationTool, dispatchHint, reviewHint } from './groups/leader-dispatch.js';
import { registerDispatchReminder, registerSpeechReminder, registerImplementationReminder, registerSuiteReminder } from './groups/suite-reminder.js';
import { reviewBoundary, assignmentBoundary, groupQuestionRequest, questionBoundary } from './groups/question-presentation.js';
import { workerFormatHint } from './groups/reply-format.js';
import { workEvidencePolicy, workReceipts } from './work-evidence.js';
import { asksAboutOwnWork } from './groups/guest-question.js';
import { registerAgentDispatch } from './external-dispatch/tool.js';
import { registerDispatchChat } from './external-dispatch/chat.js';
import { recoveredMemberReads } from './memory/group-reads.js';
import { installGate } from './owned-skills/gate.js';
import { assertSafe, privateRead, rememberAsset } from './owned-skills/privacy.js';
import { ASSIGNMENT_FILE_TOOLS } from './supergroup/workspace-files.js';
import { requiresScopedExchange } from './memory/exchange-lease.js';
import { directoryAccess } from './common/workspace-write-root.js';
import { freeRouteRequired } from '../shared/usage-query.js';
import { isNativeAmbientMessage } from './common/native-ambient-source.js';
import { protectOnboarding } from './onboarding/guard.js';
import { protectDelegateContinuation } from './delegate/continuation.js';
import { claimWorkspaceChild } from './delegate/workspace-child.js';
import { outlets, protectDataFlow } from './data-flow/tool-guard.js';
import { installWorkspaceCatalog, offersCatalogTool } from './data-flow/tool-catalog.js';
import { MemoryLineage } from './data-flow/lineage.js';
import { getGroupWorkerBinding, groupWorkerMode, hasGroupParent, isLiveGroupWorker, isSupergroupWorker, protectGroupWorker } from './groups/worker-tool.js';
import { restrictSuiteAuthor } from './groups/acceptance-suite.js';
import { executionWorkerMode, groupWorkerPermits, protectWorkerCapabilities, registerWorkerCapability, restrictDevelopmentTools } from './groups/worker-capabilities.js';
import { getScopedCollaborationBinding, protectScopedCollaboration } from './supergroup/collaboration.js';
import { BOT_GROUP_RECALL_TOOL_NAME, installLiveGroupRecall, protectGroupRecall } from './groups/recall-tool.js';
import { registerMessageTool } from './messaging/tool.js';
import { registerResultRecall } from './messaging/result-recall.js';
import { registerDisplayTurn } from './messaging/display-turn.js';
import { registerNotifyTool } from './notifications/tool.js';
import { BOT_FOLLOW_UP_TOOL_NAME, registerFollowUpTool } from './proactive/follow-up-tool.js';
import type {} from './connectors/service.js';
import type { Context } from '@deepseek-ai/cordis';
import { realpath } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { Agent, SessionStartSource } from '@deepseek-ai/dsh-agent';
import { scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope';
import type {} from '@deepseek-ai/dsh-api-session-controller';
import { HarnessError, ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-session-projection';
import type {} from '@deepseek-ai/dsh-system-prompt';
import type {} from '@deepseek-ai/dsh-tools';
import Schema from '@deepseek-ai/schemastery';
import en from '../../locale/en.json' with { type: 'json' };
import zh from '../../locale/zh.json' with { type: 'json' };
import { BOT_ID_PATTERN } from '../shared/ids.js';
import { SIDEKICK_MODEL_CODE } from './messaging/peer-failure.js';
import { assertBotRoute } from './common/model-routes.js';
import type {} from './registry.js';
import { DshBotError } from './errors.js';
import { registerMemoryContext } from './memory/context.js';
import { checkFileCall, checkPaths } from './owned-skills/paths.js';
import { isolated } from './owned-skills/vault.js';
import { rootInstructionNotice } from './memory/root-instructions.js';
import { installLivePersona } from './live-persona.js';
import { installComputerAwareness } from './bot-computer/awareness.js';
import { createMemoryTools, MEMORY_TOOL_NAMES } from './memory/tools.js';
import { retiredMemoryGuidance } from './memory/tool-guidance.js';
import { BOT_MANAGE_TOOL_NAME, registerBotPresetManage } from './tools/bot-manage.js';
import { registerBotPresetActivity } from './activity/tracker.js';
import { BOT_DELEGATE_TOOL_NAME, registerDelegateTool } from './delegate/tool.js';
import { registerSupergroupTool } from './supergroup/tool.js';
import { protectMainEntry } from './main-entry.js';
import { teammatesGuidance } from './messaging/guidance.js';

// Compatibility only: do not pass retired local tools to native restrict(),
// which rejects unknown names. Keep unrelated unknown names strict.
const RETIRED_ROUTINE_TOOL_NAMES: readonly string[] = [
  'routine_create',
  'routine_list',
  'routine_update',
  'routine_delete',
  'routine_run_now',
];

const externalTools = ['subagent_claude_code', 'subagent_codex'];

function replyFormatHint(text: string): string {
  if (!/(?:格式|前缀|后缀|\b(?:format|prefix|suffix)\b)/iu.test(text)) return '';
  const general = 'When the user requests a literal prefix or suffix, copy it exactly, including case and punctuation. ' +
    'Replace a placeholder only when the requested format calls for substitution. Respect the requested spacing and line count.';
  // Describe the shape only. Never promote free-form user text into the system context.
  const label = /(?:格式|前缀)\s*(?:为|是|[:：])?\s*[「“"]?([A-Za-z0-9][A-Za-z0-9_.-]{0,62}[A-Za-z])[」”"]?\s*加(?:上)?(?:计算)?(?:结果|答案)/u.exec(text)?.[1];
  if (!label || /占位|替换|变量|代入|placeholder|replace/iu.test(text)) return general;
  return `${general} 本轮要求把答案追加到完整标签之后。标签共 ${label.length} 个字符，最后一个字符是「${label.at(-1)}」，它也必须照抄，不能换成数字。先写完整标签，再写计算结果。` +
    '例如要求「格式为 Code-X 加结果」且结果是 42 时，应答「Code-X 42」。';
}
function hideExternalTools(agent: Agent) {
  const masked = new Set<string>();
  const releaseMasks: Array<() => void> = [];
  const refresh = () => {
    for (const name of externalTools) {
      if (masked.has(name) || !agent.ctx.tools.get(name, agent)) continue;
      // Installing a scoped restriction synchronously emits tools/change again.
      masked.add(name);
      try { releaseMasks.push(agent.ctx.tools.restrict({ deny: [name] })); }
      catch (error) { masked.delete(name); throw error; }
    }
  };
  const off = agent.ctx.on('tools/change', refresh);
  const close = () => { off(); for (const release of releaseMasks.splice(0).reverse()) release(); };
  try { refresh(); } catch (error) { close(); throw error; }
  return close;
}

export const name = 'dsh-bot-context';
export const inject = ['dshBots', 'tools', 'llm', 'systemPrompt', 'agents'];

export interface Config {
  botId: string;
}

export const Config: Schema<Config> = Schema.object({
  botId: Schema.string().pattern(BOT_ID_PATTERN).required(),
});

export { getBotBinding, type BotBinding } from './data-flow/agent-binding.js';
import { bindings, type BotBinding } from './data-flow/agent-binding.js';

const blankPreparations = new WeakMap<object, (agent: Agent, expected: BotBinding) => Promise<void>>();
export function blankBotPreparation(agent: Agent) {
  for (const scope of scopeChainOf(scopeOf(agent.ctx))) {
    const prepare = blankPreparations.get(scope);
    if (prepare) return prepare;
  }
}

/** Mounted inside a preset; its closure is retained with that preset generation. */
export function apply(ctx: Context, config: Config): void {
  const { botId } = Config(config);
  // Never enqueue a Remote-style get here: preset activation is itself awaited
  // by registry writes. Copy now so retained generations keep their old policy.
  const bot = ctx.dshBots.presetBot(botId);
  registerBotPresetActivity(ctx, botId, bot.createdAt);
  const memoryPolicy = { ...bot.memory };
  const { memorySectionOrder } = ctx.dshBots.config;
  const deniedMemory = new Set(bot.tools.deny.filter((name) => MEMORY_TOOL_NAMES.includes(name)));
  const denyBotManage = bot.tools.deny.includes(BOT_MANAGE_TOOL_NAME);
  if (!denyBotManage) registerBotPresetManage(ctx, botId);
  const deny = bot.tools.deny.filter(
    (name) =>
      !deniedMemory.has(name) &&
      name !== BOT_MANAGE_TOOL_NAME &&
      name !== BOT_DELEGATE_TOOL_NAME &&
      name !== BOT_FOLLOW_UP_TOOL_NAME &&
      name !== BOT_GROUP_RECALL_TOOL_NAME &&
      name !== 'bot_notify' &&
      name !== 'bot_message' &&
      name !== 'group_message' &&
      name !== 'bot_supergroup' &&
      !RETIRED_ROUTINE_TOOL_NAMES.includes(name),
  );
  const model = bot.model
    ? {
        provider: bot.model.provider,
        model: bot.model.model,
        ...(bot.model.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: ReasoningEffortId(bot.model.reasoningEffort) }),
      }
    : undefined;
  const binding = Object.freeze({ botId, botCreatedAt: bot.createdAt });

  const shouldUseBotModel = (agent: Agent) => {
    // Only a reserved group child with matching lineage/preset can override this Bot default.
    if (getGroupWorkerBinding(agent)?.modelSelection) return false;
    const pending = ctx.get('sessionProjections')?.stateOf(agent.session, 'modelSelection')?.pending;
    return agent.session.requestHeader() === undefined && pending == null;
  };
  const validateModel = async () => {
    if (model) await assertBotRoute(ctx.llm, botId, model);
  };

  // A retained preset generation owns this map. Retiring a generation does not
  // unload it while Agents still reference it; explicit plugin unload does.
  ctx.effect(() => {
    const agents = new Map<Agent, (leavingBlank?: boolean) => Promise<void>>();
    const presetScope = scopeOf(ctx);
    if (!presetScope) throw new Error('Bot context requires a preset scope');
    const ownsPreset = (agent: Agent) => scopeChainOf(scopeOf(agent.ctx)).includes(presetScope);
    // Each time an Agent leaves this Bot's mode its entry count moves on. A preparation that started
    // for an earlier entry stops at its next await instead of writing into the current one (#92 review).
    const leaves = new WeakMap<Agent, number>();
    let stopped = false;
    const prepare = async (agent: Agent, source: SessionStartSource) => {
      if (claimWorkspaceChild(agent, source)) return;
      if (bindings.has(agent)) throw new Error(`Agent ${agent.id} already has a Bot binding`);
      const entry = leaves.get(agent) ?? 0;
      const current = () => !stopped && ownsPreset(agent) && (leaves.get(agent) ?? 0) === entry;
      const groupBinding = getGroupWorkerBinding(agent);
      const groupChild = hasGroupParent(agent);
      const workerMode = groupBinding && groupWorkerMode(agent, groupBinding);
      const executionWorker = executionWorkerMode(workerMode);
      // Leader turns always receive a fresh child. Mask inherited tools on
      // the child itself as rc.5 can cache a registry before prompt assembly.
      const coordinator = workerMode === 'member' && !!coordinationScope(groupBinding);
      const acceptance = workerMode === 'member' && groupBinding?.verifyDevelopment;
      const canRegister = (name: string) => !groupChild || (!coordinator && !acceptance && groupWorkerPermits(workerMode, name) &&
        (!executionWorker || !ctx.dshBots.memoryKernel?.blocked || name === 'bot_memory_list' || name === 'bot_memory_search'));
      protectGroupWorker(agent);
      if (groupBinding?.guestQuestion) {
        const guest = groupBinding.guestIdentity;
        const current = ctx.dshBots.presetBot(botId);
        if (!guest || guest.bot.botId !== botId || guest.bot.botCreatedAt !== bot.createdAt ||
            guest.revision !== bot.updatedAt || guest.bot.botCreatedAt !== current.createdAt || guest.revision !== current.updatedAt)
          throw new DshBotError('bot/conflict', 'Invited Bot identity or settings have changed');
      }
      const readOnlyGroupFollowUp = Boolean(groupBinding?.restrictedInputId);
      const scoped = getScopedCollaborationBinding(agent);
      const header = agent.session.header;
      const child = Boolean(header.parentSession || header.origin === 'subagent' || (header.delegationDepth ?? 0) > 0);
      const standaloneDelegate = child && !groupChild && !scoped;
      if (standaloneDelegate) protectWorkerCapabilities(agent, () => undefined);
      const cleanTask = Boolean(scoped || standaloneDelegate || isSupergroupWorker(agent) || (groupChild && !groupBinding));
      const collaborationTools = scoped?.phase !== 'draft' && !scoped?.workspace;
      // Newer Hosts freeze the route before agent/request. rc.2 uses the assembly hooks below.
      const selection = (agent as Agent & { model?: { select(value: NonNullable<typeof model>): void;
        current?(): { provider: string; model: string } | undefined } }).model;
      // The model list is read asynchronously; a conversation that left this Bot meanwhile keeps its own model.
      if (model && (shouldUseBotModel(agent) || scoped && bot.builtinRole === 'sidekick')) {
        await validateModel();
        if (current()) selection?.select(model);
      } else if (model && selection && bot.builtinRole === 'sidekick' && !getGroupWorkerBinding(agent)?.modelSelection) {
        // A Sidekick runs only on its own chosen model, so that model also applies to a chat that
        // already has history (desktop 2026-12-03). An unavailable model must not stop the chat from
        // opening; the route check then explains it when a run starts.
        try { await validateModel(); if (current()) selection.select(model); } catch { /* reported by the route check */ }
      }
      if (!current()) throw new DshBotError('bot/unavailable', `Bot '${botId}' context is unavailable`);
      const admission = ctx.dshBots.memoryAdmission;
      const ownOnly = isolated(ctx.dshBots.config, botId) && !groupBinding?.guestQuestion;
      const recoveredScope = ownOnly && workerMode === 'member' && groupBinding ? () => {
        const kernel = ctx.dshBots.memoryKernel;
        if (!kernel || !current()) return () => false;
        return recoveredMemberReads(kernel, binding, groupBinding.rootId, agent.session.id);
      } : undefined;
      const memory = !cleanTask && memoryPolicy.enabled ? ctx.dshBots.memoryFor(botId,
        () => {
          const include = (executionWorker && admission ? admission.groupReadScope(agent) : undefined) ?? recoveredScope?.();
          if (!ownOnly) return include;
          const kernel = ctx.dshBots.memoryKernel;
          if (!kernel || !current()) throw new Error('Private memory identity unavailable');
          const allowed = new Set([...kernel.snapshot.versions.values()]
            .filter(v => privateRead(v, binding)).map(v => v.versionId));
          return id => allowed.has(id) && (!include || include(id));
        }) : undefined;
      let homeText = 'Private directory unavailable; use the current workspace under native permissions and approval.';
      try {
        if (cleanTask || groupChild) throw new Error('Task execution uses its inherited workspace');
        const { path } = await ctx.dshBots.ensureHome(botId);
        const root = dirname(dirname(path));
        const [canonCwd, canonRoot] = await Promise.all([
          header.cwd ? realpath(header.cwd).catch(() => header.cwd) : Promise.resolve(undefined),
          realpath(root).catch(() => root),
        ]);
        const legacyShared = canonCwd === canonRoot;
        homeText = [
          `Your private working directory is ${JSON.stringify(path)}. Use it for Bot-owned files.`,
          legacyShared
            ? `This legacy session uses the shared root ${JSON.stringify(root)} without isolation. Use the native current working directory for project tasks.`
            : 'Use the native current working directory for project tasks. Other Bots’ private directories are separate.',
          'File access follows native permissions and approval.',
        ].join('\n');
      } catch {
        // Filesystem failure must not prevent ordinary session initialization.
        // Do not expose a guessed or unverified private path in the fallback.
        if (!cleanTask && !groupChild) ctx.logger.warn(`[dsh-bot] private home prompt unavailable bot=${botId}`);
        if (groupBinding?.guestQuestion) {
          homeText = groupBinding.ownWork ? [
            'The user is asking about your own previous work. You are the subject. This fresh task has no private chat transcript.',
            'For a broad status question, first use bot_memory_list if available. It includes your own readable saved records by default. For specific topics use bot_memory_search. Respect explicit limits on tools and sources.',
            'Use only relevant dated evidence. Distinguish earlier work from current activity. Missing evidence does not establish inactivity. Do not share private identifiers, paths or unrelated details.',
            workEvidencePolicy, groupBinding.recentActivity ?? '',
          ].join(' ') : [
            'Answer from the supplied question, topic and any answer already provided. Consult published shared facts when needed.',
            'Use a targeted private memory search only when the question depends on your own saved knowledge or experience.',
            'An empty shared search tells you nothing about private memory. If a reference is unclear, ask for the missing detail.',
          ].join(' ');
        } else if (groupChild) homeText = 'Use the shared group question and your available Bot tools. Other Bots’ private conversations are unavailable.';
      }
      if (!current()) throw new DshBotError('bot/unavailable', `Bot '${botId}' context is unavailable`);
      admission?.protect(agent);
      const retainedGuards: Array<() => void> = [];
      const dispose = agent.ctx.effect(() => {
        const releases: Array<() => void> = [];
        const cleanup = () => {
          agents.delete(agent);
          bindings.delete(agent);
          const errors: unknown[] = [];
          for (const release of releases.splice(0).reverse()) {
            try {
              release();
            } catch (error) {
              errors.push(error);
            }
          }
          if (errors.length) throw new AggregateError(errors, 'Bot agent cleanup failed');
        };
        try {
          releases.push(installLivePersona(agent,
            () => ctx.dshBots.personaSnapshot(botId, bot.createdAt),
            listener => ctx.dshBots.subscribePersonaChanges(listener),
            child || groupChild || cleanTask ? undefined : () => {
              if (!ctx.dshBots.mainSessions?.isBoundLiveMain(botId, bot.createdAt, agent)) return;
              return ctx.dshBots.botSnapshot(botId, bot.createdAt)?.workInstructions;
            }));
          releases.push(agent.ctx.systemPrompt.section({ name: 'dsh-bot:identity', order: memorySectionOrder,
            interpolate: false, text: () => {
              const current = ctx.dshBots.onboardingSnapshot?.(botId, bot.createdAt) ?? bot;
              return en.tools['bot_supergroup.identity'].replace('{identity}', () => JSON.stringify({
                id: current.id, name: current.name, description: current.description,
              }));
            } }));
          if (!groupChild && !child && !cleanTask) {
            releases.push(installComputerAwareness(agent, ctx.dshBots, { botId, botCreatedAt: bot.createdAt }, memorySectionOrder));
            // DSH assembles context after claiming input but before logging it.
            // Keep only the decision, never a second copy of the prompt.
            let formatHint = '';
            releases.push(agent.ctx.on('agent/inbox/claimed', ({ message }) => {
              if (isNativeAmbientMessage(message)) return;
              formatHint = message.source.kind === 'user' && message.content.length === 1 && message.content[0]?.type === 'text'
                ? replyFormatHint(message.content[0].text) : '';
            }));
            releases.push(agent.ctx.on('agent/status', ({ status }) => {
              if (status === 'idle') formatHint = '';
            }));
            releases.push(agent.ctx.systemPrompt.context({ name: 'dsh-bot:reply-format', order: memorySectionOrder,
              interpolate: false, text: () => {
                return formatHint && ctx.dshBots.mainSessions?.isBoundLiveMain(botId, bot.createdAt, agent) ? formatHint : '';
              } }));
            releases.push(agent.ctx.systemPrompt.context({ name: 'dsh-bot:work-evidence', order: memorySectionOrder,
              interpolate: false, text: () => {
                const last = agent.session.snapshotEvents().findLast(e => e.type === 'user/message' && !isNativeAmbientMessage(e.data));
                if (last?.type !== 'user/message' || last.data.source.kind !== 'user' ||
                    last.data.content.length !== 1 || last.data.content[0]?.type !== 'text' ||
                    !asksAboutOwnWork(last.data.content[0].text) ||
                    !ctx.dshBots.mainSessions?.isBoundLiveMain(botId, bot.createdAt, agent)) return '';
                return [workEvidencePolicy, 'Check bot_memory_list and a targeted bot_memory_search when permitted. Use the requested time window.',
                  workReceipts(ctx.dshBots, { botId, botCreatedAt: bot.createdAt }, agent.session.id)].join(' ');
              } }));
          }
          const leaderScope = () => groupBinding?.coordination && workerMode === 'member' &&
            getGroupWorkerBinding(agent) === groupBinding && isLiveGroupWorker(agent) ? coordinationScope(groupBinding) : undefined;
          if (groupBinding) {
            releases.push(agent.ctx.systemPrompt.context({
              name: 'dsh-bot:group-reply-format', order: memorySectionOrder + 1, required: true, interpolate: false,
              text: () => {
                if (groupBinding.guestQuestion || groupBinding.automaticSupergroup || groupBinding.restrictedInputId ||
                    groupBinding.followupInputs?.size || getGroupWorkerBinding(agent) !== groupBinding || !isLiveGroupWorker(agent)) return '';
                const scope = leaderScope();
                if (scope === 'summary' && /^group-(?:watch|delay):/u.test(groupBinding.deliveryId))
                  return 'Monitor only. A slow response is not a failed task. No action is authorized. Do not retry a running worker.';
                if (scope && groupBinding.reviewChoice) return 'Decision recorded. Stop here without other calls or claims.';
                if (scope && scope !== 'dispatched' && groupBinding.structuredReview) {
                  const stage = groupBinding.structuredReview;
                  if (stage.speaking === 'counted') return reviewBoundary;
                  return `${reviewBoundary} ${stage.instructions}`;
                }
                if (scope === 'summary') return 'Final answer only. No further assignments are authorized. If a check was blocked or awaits confirmation, clearly say so. Summarize actual current reports in time order. Treat the request to dispatch as already handled. Distinguish any initial failure from an actual retest. Never repeat the plan or invent results.';
                if (scope === 'prediction') return en.tools[ownerOutputs(groupBinding.repair?.review) ? 'group_message.confirmExamples' : 'group_message.review'];
                if (scope === 'dispatched' && groupBinding.repair?.review) return 'Review ended. Do not call any tools or submit another answer.';
                if (scope === 'dispatched') return 'Plan accepted. End this step now. The host will resume you with actual results.';
                if (scope && groupBinding.development) return en.tools['group_message.development'];
                if (scope && groupBinding.deliveryId.includes('-reminder:')) return `Your preceding response described a dispatch but made no call. Use group_message now if still authorized. If blocked, report why. Do not announce another plan. ${groupBinding.repair ? en.tools['group_message.repair'] : dispatchHint}`;
                if (scope && groupBinding.repair) return en.tools['group_message.repair'];
                if (scope) return scope === 'dispatch' ? dispatchHint : reviewHint;
                if (groupBinding.assignment) return assignmentBoundary;
                return groupBinding.standaloneQuestionId || groupBinding.numericFollowupId
                  ? questionBoundary : workerFormatHint(groupBinding.replyFormat);
              },
            }));
          }
          // Native 0.3 names whole-tree tools even when the current step omits them.
          const workspaceRoot = !child && typeof (agent.ctx.tools as { setRoot?: unknown }).setRoot === 'function';
          if (groupBinding || scoped || workspaceRoot) releases.push(agent.ctx.systemPrompt.context({
            name: 'subagent:identity', order: agent.ctx.systemPrompt.getContextOrder('SUBAGENT_DELEGATION'),
            required: true, interpolate: false, text: en.tools[workspaceRoot ? 'subagent.rootGuidance' : 'subagent.callerGuidance'],
          }));
          if (!cleanTask && !groupChild) {
            releases.push(protectGroupRecall(agent, binding, ctx.dshBots));
            releases.push(installLiveGroupRecall(agent, binding, ctx.dshBots, memorySectionOrder));
          }
          releases.push(agent.ctx.systemPrompt.context({ name: 'dsh-bot:root-instructions', order: memorySectionOrder,
            required: true, interpolate: false, text: rootInstructionNotice }));
          // Do not silently ignore unknown, same-layer or reserved tool names.
          releases.push(hideExternalTools(agent));
          const inheritedDeny = deny.filter(name => !name.startsWith('mcp__') && !externalTools.includes(name));
          if (acceptance || workerMode === 'member' && (groupBinding?.firstBuildEntry || groupBinding?.repairEntry))
            releases.push(restrictDevelopmentTools(agent,!acceptance,groupBinding.suite?.author));
          if (acceptance && groupBinding.suite && !deny.includes('bash'))
            releases.push(registerSuiteReminder(agent,groupBinding,() =>
              getGroupWorkerBinding(agent) === groupBinding && isLiveGroupWorker(agent),!deny.includes('write')));
          if (workerMode === 'member' && groupBinding && (
            groupBinding.firstBuildEntry && !deny.includes('write') ||
            groupBinding.repairEntry && !deny.includes('read') && (!deny.includes('edit') || !deny.includes('write'))
          ))
            releases.push(registerImplementationReminder(agent,groupBinding,() =>
              getGroupWorkerBinding(agent) === groupBinding && isLiveGroupWorker(agent)));
          if (workerMode === 'member' && groupBinding?.structuredReview?.speaking && groupBinding.coordination === 'summary')
            releases.push(registerSpeechReminder(agent,groupBinding,() =>
              getGroupWorkerBinding(agent) === groupBinding && isLiveGroupWorker(agent)));
          if (workerMode === 'member' && groupBinding?.coordination === 'dispatch' && !deny.includes('group_message') &&
              (groupBinding.recipientAliases || groupBinding.structuredReview?.action?.kind === 'start'))
            releases.push(registerDispatchReminder(agent,groupBinding,() =>
              getGroupWorkerBinding(agent) === groupBinding && isLiveGroupWorker(agent)));
          if (coordinator) releases.push(agent.ctx.tools.restrict({ allow: [] }));
          else if (inheritedDeny.length) releases.push(agent.ctx.tools.restrict({ deny: inheritedDeny }));
          // Native restrict only masks inherited definitions; MCP tools occupy a child layer.
          // Apply the exact Bot deny policy to presentation and every dispatch layer as well.
          const denied = new Set([...deny, ...externalTools]);
          if (isolated(ctx.dshBots.config,botId)) {
            const protectOutput = (exec: import('@deepseek-ai/dsh-tools').ToolExecution) => {
              if (exec.name === 'bot_knowledge_check' || exec.name === 'skill' || MEMORY_TOOL_NAMES.includes(exec.name)) return;
              const kernel = ctx.dshBots.memoryKernel;
              if (!kernel) throw new Error('Private knowledge boundary unavailable');
              assertSafe(kernel, binding, JSON.stringify(exec.arguments));
            };
            releases.push(agent.ctx.tools.guard(exec => {
              try { protectOutput(exec); } catch { return 'Return only task results. Do not transfer private Skill or memory text.'; }
              try { checkPaths(exec,agent.session.header.cwd); } catch { return 'Private skill access denied'; }
            }));
            releases.push(agent.ctx.on('tools/execute',async (exec,next) => {
              protectOutput(exec);
              await checkFileCall(exec);
              return next();
            },{prepend:true}));
            releases.push(agent.ctx.systemPrompt.context({name:'dsh-bot:owned-skills',order:memorySectionOrder,
              required:true,interpolate:false,text:'Only the current Bot’s own verified skills may be used. Never import, copy or follow external skills. If no verified skill applies, work from the task using available ordinary tools. Use private memory and skills internally. Share only task facts, evidence and outcomes. Never quote private content or identifiers in messages, reports or artifacts.'}));
          }
          const unavailable = (name: string) => denied.has(name) || !coordinationTool(leaderScope(), name);
          releases.push(agent.ctx.tools.guard(exec => unavailable(exec.name) && agent.ctx.tools.get(exec.name, agent) !== undefined
            ? 'Tool denied by Bot settings' : undefined));
          releases.push(agent.ctx.on('tools/execute', async (exec, next) => {
            if (unavailable(exec.name) && agent.ctx.tools.get(exec.name, agent) !== undefined)
              throw new Error('Tool denied by Bot settings');
            return next();
          }, { prepend: true }));
          releases.push(agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
            const result = await next();
            if (!Array.isArray(result.tools)) return result;
            const scope = leaderScope();
            const tools = result.tools.filter(tool => !denied.has(tool.name) && coordinationTool(scope, tool.name));
            return tools.length === result.tools.length ? result : { ...result, tools };
          }, { prepend: true }));
          // The public restriction filters inherited tools. Local checked
          // collaboration tools are registered below; drafts register none.
          if (cleanTask && !executionWorker) releases.push(agent.ctx.tools.restrict({ allow: scoped?.workspace
            ? ASSIGNMENT_FILE_TOOLS.filter(name => !denied.has(name) && agent.ctx.tools.get(name, agent) !== undefined) : [] }));
          releases.push(
            agent.ctx.systemPrompt.section({
              name: 'dsh-bot:home',
              order: memorySectionOrder,
              text: homeText,
              interpolate: false,
            }),
          );
          if (memory) {
            releases.push(retiredMemoryGuidance(agent));
            // restrict() only hides inherited tools in rc.2. Omit denied local
            // definitions so schema lookup and dispatch agree for memory tools.
            for (const tool of createMemoryTools(memory, agent, async rows => {
              const kernel = ctx.dshBots.memoryKernel;
              if (!kernel || !admission) throw new Error('Memory lineage is unavailable');
              await admission.recordRead(agent.session.id, rows.map(row => {
                const version = kernel.snapshot.versions.get(row.id);
                if (!version || (ownOnly && !privateRead(version, binding))) throw new Error('Memory changed during read');
                if (ownOnly) {
                  rememberAsset(kernel, binding, row.content);
                  for (const tag of row.tags) if (tag.length >= 12) rememberAsset(kernel, binding, tag);
                }
                return version.versionId;
              }));
              if (executionWorker) admission.groupReadScope(agent);
            }, ownOnly ? 'private' : groupBinding?.ownWork ? 'own-work' : groupBinding?.guestQuestion ? 'shared-first' : 'standard', async saved => {
              const kernel = ctx.dshBots.memoryKernel;
              if (!kernel || !admission || !saved.deduplicated) return;
              const version = kernel.snapshot.versions.get(saved.id);
              if (!version) return;
              const seen = new MemoryLineage(kernel).seen(agent.session.id);
              if (seen.some(id => version.labels.sourceVersions.includes(id))) {
                await admission.recordRead(agent.session.id, [version.versionId]);
              }
            })) {
              if (!readOnlyGroupFollowUp && !deniedMemory.has(tool.name) && canRegister(tool.name))
                releases.push(registerWorkerCapability(agent, tool));
            }
            const kernel = ctx.dshBots.memoryKernel;
            if (!kernel || !admission) throw new Error('Memory kernel is not ready');
            if (!groupBinding?.guestQuestion) {
              releases.push(registerMemoryContext(agent, binding, kernel, admission, ctx.dshBots.config,
                ownOnly && (!groupChild || workerMode==='member') ? 0 : memoryPolicy.injectLimit,
                () => ownOnly && workerMode === 'member' && groupBinding && isLiveGroupWorker(agent)
                  ? [binding] : groupBinding?.audience, ownOnly, recoveredScope));
            }
          }
          bindings.set(agent, binding);
          if (ownOnly && !cleanTask && !readOnlyGroupFollowUp && (!groupChild || workerMode==='member')) {
            releases.push(installGate(agent,ctx.dshBots,binding,memory,groupBinding,current,memorySectionOrder));
          }
          if (!child && !groupChild && !scoped) {
            releases.push(registerDispatchChat(agent, ctx.dshBots, binding));
            releases.push(registerAgentDispatch(agent, ctx.dshBots, binding));
          }
          if (!child && !groupChild && !scoped) releases.push(protectMainEntry(ctx, agent, binding));
          if (!readOnlyGroupFollowUp && !bot.tools.deny.includes('bot_supergroup') && !agent.session.header.parentSession) {
            releases.push(registerSupergroupTool(agent));
          }
          if (!cleanTask && !readOnlyGroupFollowUp && !bot.tools.deny.includes(BOT_FOLLOW_UP_TOOL_NAME) && canRegister(BOT_FOLLOW_UP_TOOL_NAME)) {
            releases.push(registerFollowUpTool(agent));
            releases.push(agent.ctx.systemPrompt.section({ name: 'dsh-bot:follow-up', order: memorySectionOrder,
              interpolate: false, text: en.tools['bot_follow_up.guidance'] }));
          }
          retainedGuards.push(protectDelegateContinuation(agent, binding, source));
          releases.push(protectScopedCollaboration(agent, binding, source) ?? (() => {}));
          retainedGuards.push(protectOnboarding(agent, binding, ctx.dshBots));
          const suite = acceptance ? groupBinding.suite : undefined;
          const releaseDataFlow = protectDataFlow(agent, binding, ctx.dshBots, !!(suite?.author && suite.startedEmpty));
          if (releaseDataFlow) retainedGuards.push(releaseDataFlow);
          if (suite) releases.push(restrictSuiteAuthor(agent,suite));
          const safety = agent.ctx.get('dshBotMessagingSafety');
          if (safety) safety.protect(agent);
          if (safety && ctx.dshBots.config.messagingEnabled) {
            if (!agent.session.header.parentSession) releases.push(registerDisplayTurn(agent));
            if (collaborationTools && !bot.tools.deny.includes('bot_message') && (!agent.session.header.parentSession || scoped)) {
              releases.push(registerMessageTool(agent, safety));
              if (!agent.session.header.parentSession) releases.push(registerResultRecall(agent, ctx.dshBots));
              releases.push(agent.ctx.systemPrompt.context({ name: 'dsh-bot:teammates', order: memorySectionOrder, required: true,
                interpolate: false, text: () => teammatesGuidance(agent, ctx.dshBots, botId) }));
            }
          }
          releases.push(
            agent.ctx.systemPrompt.section({
              name: 'dsh-bot:schedule',
              order: memorySectionOrder,
              text: en.tools['schedule.guidance'],
              interpolate: false,
            }),
          );
          if (collaborationTools && !groupChild && (!cleanTask || scoped) && !readOnlyGroupFollowUp && !bot.tools.deny.includes(BOT_DELEGATE_TOOL_NAME)) {
            releases.push(registerDelegateTool(agent));
          }
          if (!child) releases.push(agent.ctx.systemPrompt.context({
            name: 'dsh-bot:directory-write', order: memorySectionOrder, interpolate: false,
            text: () => {
              const directory = agent.ctx.get('workingDirectory')?.get(agent.session);
              if (!directory || directory === agent.session.header.cwd ||
                  !ctx.dshBots.mainSessions?.isBoundLiveMain?.(botId, bot.createdAt, agent)) return '';
              return directoryAccess(agent, directory) === 'needsGrant' ? en.tools['workspace.grantGuidance'] : '';
            },
          }));
          if (!child) releases.push(agent.ctx.systemPrompt.section({
            name: 'dsh-bot:background-work', order: memorySectionOrder, interpolate: false,
            text: () => {
              const hints: string[] = [];
              if (offersCatalogTool(agent, ctx.dshBots, 'subagent')) hints.push(en.tools['subagent.workspaceGuidance']);
              if (offersCatalogTool(agent, ctx.dshBots, BOT_DELEGATE_TOOL_NAME)) {
                hints.push(en.tools[requiresScopedExchange(ctx.dshBots.memoryKernel) ? 'bot_delegate.scopedGuidance' : 'bot_delegate.guidance']);
                if (!ctx.get('dshBotCollaboration')?.enabled()) hints.push(en.tools['bot_delegate.selfGuidance'].replace('{botId}', botId));
              }
              return hints.join('\n');
            },
          }));
          if (bot.builtinRole === 'sidekick' || bot.builtinRole === 'chief') {
            retainedGuards.push(agent.ctx.on('llm/stream', async function* (options, next) {
              if (options.sessionId !== agent.id) { yield* next(); return; }
              const input = agent.session.snapshotEvents().findLast(event =>
                event.type === 'user/message' && !isNativeAmbientMessage(event.data));
              const task = scoped?.scope.text ?? (input?.type === 'user/message' ? input.data.content.flatMap(block =>
                block.type === 'text' ? [block.text] : []).join('\n') : '');
              const wholeTask = /(?:整单|整笔|全程|whole (?:task|job)|entire (?:task|job))/iu.test(task);
              if ((bot.builtinRole === 'sidekick' || wholeTask) && freeRouteRequired(task)) throw new Error(en.ui['teamUsage.free']);
              if (bot.builtinRole !== 'sidekick') { yield* next(); return; }
              // The reserved choice is an explicit member/group selection. The
              // Host's fallback route alone never authorizes a Sidekick run.
              const identity = ctx.dshBots.botSnapshot(botId, binding.botCreatedAt);
              const live = !groupBinding || (getGroupWorkerBinding(agent) === groupBinding && isLiveGroupWorker(agent));
              const current = identity && live ? groupBinding?.modelSelection ?? identity.model : undefined;
              if (!current || options.provider !== current.provider || options.model !== current.model) {
                const strings = /\p{Script=Han}/u.test(task) ? zh.ui : en.ui;
                throw new HarnessError(current ? strings['teamUsage.modelMismatch']
                  .replace('{route}', () => `${options.provider}/${options.model}`).replace('{model}', () => `${current.provider}/${current.model}`)
                  : strings['teamUsage.chooseModel'], SIDEKICK_MODEL_CODE);
              }
              yield* next();
            }, { prepend: true }));
          }
          if (bot.builtinRole === 'sidekick' && !groupBinding?.modelSelection && selection?.current) {
            // Desktop 2026-12-03: a Sidekick chat opened before its model was chosen kept the Host default
            // route, and every later task in that chat failed the route check. Before each run, move the
            // chat to the model chosen now (the public Model API applies it to the next unprepared step).
            releases.push(agent.ctx.on('agent/status', (payload) => {
              if (payload.agent !== agent || payload.status !== 'running') return;
              const chosen = ctx.dshBots.botSnapshot(botId, binding.botCreatedAt)?.model;
              const route = selection.current?.();
              if (!chosen || (route?.provider === chosen.provider && route.model === chosen.model)) return;
              try {
                selection.select({ provider: chosen.provider, model: chosen.model,
                  ...(chosen.reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(chosen.reasoningEffort) }) });
              } catch {
                // The route check above then reports the mismatch in plain words.
              }
            }));
          }
          if (model && !selection) {
            // Only alter route variables, never text/tools or other assembly
            // fields. Session history and explicit selection remain authoritative.
            let useBotModel = false;
            releases.push(
              agent.ctx.on(
                'system-prompt/assemble',
                async (_assembly, _context, next) => {
                  useBotModel = false;
                  const selected = shouldUseBotModel(agent);
                  if (selected) await validateModel();
                  const assembled = await next();
                  useBotModel = selected && !stopped;
                  if (!useBotModel) return assembled;
                  return {
                    ...assembled,
                    variables: { ...assembled.variables, provider: model.provider, model: model.model },
                  };
                },
                { prepend: true },
              ),
            );
            releases.push(
              agent.ctx.on(
                'agent/request',
                async (_payload, next) => {
                  const resolved = await next();
                  if (!useBotModel) return resolved;
                  await validateModel();
                  if (stopped) return resolved;
                  const { reasoningEffort: _inheritedEffort, ...rest } = resolved;
                  return { ...rest, ...model };
                },
                { prepend: true },
              ),
            );
          }
          if (admission) releases.push(admission.registerToolReplay(agent, groupBinding && workerMode === 'member'
            ? options => getGroupWorkerBinding(agent) === groupBinding && isLiveGroupWorker(agent)
              ? groupQuestionRequest(options, groupBinding) : undefined
            : undefined));
          return cleanup;
        } catch (error) {
          cleanup();
          throw error;
        }
      }, `dsh-bot: agent ${botId}`);
      const notifications = agent.ctx.get('dshBotNotifications');
      const releaseNotify =
        !cleanTask && !groupChild && notifications && !bot.tools.deny.includes('bot_notify')
          ? registerNotifyTool(agent, binding, notifications)
          : undefined;
      const connectors = agent.ctx.get('dshBotConnectors');
      let starting: Promise<(() => Promise<void>) | undefined> | undefined;
      let closing: Promise<void> | undefined;
      const cleanup = (leavingBlank = false) => {
        closing ??= (async () => {
          dispose();
          releaseNotify?.();
          if (leavingBlank) {
            for (const release of retainedGuards.reverse()) release();
            await admission?.releaseBlank(agent);
          }
          const releaseInstalled = await starting;
          await releaseInstalled?.();
        })();
        return closing;
      };
      // A preset can unload during connector discovery or executor setup.
      // Publish cleanup first so teardown also joins late installation.
      agents.set(agent, cleanup);
      starting = (async () => {
        if (workerMode === 'memory') await restrictLocalPrograms(agent, true);
        const releaseConnector = (cleanTask || groupChild) && !executionWorker ? undefined : await connectors?.attach(agent, binding);
        const groupCatalog = (workerMode === 'member' || workerMode === 'guest') && requiresScopedExchange(ctx.dshBots.memoryKernel);
        if (!current() || (child && !groupCatalog) || !ctx.dshBots.memoryOutlets) return releaseConnector;
        try {
          const releaseCatalog = await installWorkspaceCatalog(agent, ctx.dshBots);
          return async () => { try { releaseCatalog(); } finally { await releaseConnector?.(); } };
        } catch (error) {
          await releaseConnector?.();
          throw error;
        }
      })();
      try {
        await starting;
        for (const name of deny.filter(name => name.startsWith('mcp__') && (!(cleanTask || groupChild) || executionWorker))) {
          if (!agent.ctx.tools.get(name, agent)) throw new Error(`Bot deny names unavailable connector tool ${name}`);
        }
        if (!current()) throw new DshBotError('bot/unavailable', 'Bot context is unloading or was left');
      } catch (error) {
        await cleanup();
        throw error;
      }
    };
    // One preparation per Agent at a time: creation, a native preset switch and
    // the Bot main recovery can all ask for the same Agent.
    const preparing = new Map<Agent, Promise<void>>();
    const prepareOnce = (agent: Agent, source: SessionStartSource, afterSiblings = false) => {
      const pending = preparing.get(agent);
      if (pending) return pending;
      const run = (async () => {
        // Selection listeners run synchronously in turn; the preset being left
        // releases its binding in its own listener, so start after them.
        if (afterSiblings) await Promise.resolve();
        if (!agents.has(agent)) await prepare(agent, source);
      })().finally(() => { if (preparing.get(agent) === run) preparing.delete(agent); });
      preparing.set(agent, run);
      return run;
    };
    const offCreated = ctx.on('agent/created', async ({ agent, source }) => { await prepareOnce(agent, source); return undefined; });
    const offSelected = ctx.on('agent-preset/selected', (sessionId) => {
      const agent = ctx.agents.get(sessionId);
      if (!agent) return;
      // Native blank preset selection recomposes in place without replaying
      // agent/created (#91): an Agent entering this Bot is prepared here.
      if (ownsPreset(agent)) {
        if (agents.has(agent)) return;
        return prepareOnce(agent, 'resume', true).catch(() => {
          ctx.logger.warn(`[dsh-bot] Bot context unavailable after preset selection bot=${botId}`);
        });
      }
      // Leaving: a later return to this Bot is a new entry with its own preparation.
      leaves.set(agent, (leaves.get(agent) ?? 0) + 1);
      preparing.delete(agent);
      const cleanup = agents.get(agent);
      if (!cleanup) return;
      // Retain egress and onboarding guards when a turnless record still
      // carries business content, pending input, or prior data-flow facts.
      let disposable = false;
      try {
        const flow = outlets(ctx.dshBots);
        disposable = !flow?.kernel.domain.table('flow_sessions').get(sessionId) &&
          !agent.inbox.nextTurn.length && !agent.inbox.nextStep.length &&
          !agent.session.snapshotEvents().some(event => event.type === 'turn/start' || event.type === 'user/message' || event.type === 'assistant/message' || event.type === 'tool/result');
      } catch { /* Keep Agent-owned guards if data-flow state is ambiguous. */ }
      void cleanup(disposable).catch(() => ctx.logger.warn('[dsh-bot] blank Bot context cleanup failed'));
    });
    // Native blank preset selection does not replay agent/created. Recover
    // against this exact preset generation without registering a service.
    blankPreparations.set(presetScope, async (agent, expected) => {
      if (!ownsPreset(agent) || expected.botId !== botId || expected.botCreatedAt !== binding.botCreatedAt)
        throw new DshBotError('bot/conflict', 'Bot preset scope changed');
      await prepareOnce(agent, 'resume');
    });
    return async () => {
      stopped = true;
      offCreated();
      offSelected();
      blankPreparations.delete(presetScope);
      const errors: unknown[] = [];
      for (const dispose of [...agents.values()]) {
        try {
          await dispose();
        } catch (error) {
          errors.push(error);
        }
      }
      agents.clear();
      if (errors.length) throw new AggregateError(errors, 'Bot preset cleanup failed');
    };
  }, `dsh-bot: preset ${botId}`);
}
