import zh from "../../../locale/zh.json" with { type: "json" };
import { reportCounts, workStatus } from '../work-status.js';
import { peerEngines, peerRoute, type PeerRoute } from '../external-dispatch/peer.js';
import type { EngineUsage } from '../../shared/engine-usage.js';
import { addressedPeerMaterial, asksForSpecificReply } from './peer-task.js';
import { requiresScopedExchange, EXCHANGE_FAILED, reserveExchangeSource } from '../memory/exchange-lease.js';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { SubagentActivation, SubagentResult } from '@deepseek-ai/dsh-subagent';
import { randomUUID } from 'node:crypto';
import type { BotKey } from '../../shared/identity.js';
import { effectiveSupergroupMemberLimit } from '../../shared/group-limits.js';
import type { DshBotRegistry } from '../registry.js';
import { committedBot, readPresetStatus } from '../registry/snapshot.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { outlets } from '../data-flow/tool-guard.js';
import { reserveDelegate } from '../delegate/continuation.js';
import { ownsWorkerCapability } from '../groups/worker-capabilities.js';
import { digest, need, OperationError, redactedErrorMetadata } from '../common/operations.js';
import { assertBotRoute, botAgentOptions, isModelCatalog } from '../common/model-routes.js';
import { compatibleActivationSpec, nativeRelayContent, supportsContinuableSpawn } from '../common/subagent-activation.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import type { HumanAnswer } from '../common/human-answers.js';
import { assertAssignmentFile, hasAssignmentFileTool, registerAssignmentWorkspace, type AssignmentWorkspace } from './workspace-files.js';
import { HARMONY_TOOL, ownsHarmonyTool, registerHarmonyTool } from '../extensions/harmony/harmony-tool.js';
import type { HarmonyWork } from '../extensions/harmony/harmony-run.js';
import { installWorkerApproval, workerApprovalMatches } from '../groups/worker-approval.js';
import en from '../../../locale/en.json' with { type: 'json' };

/** Issued only by the existing Supergroup work owner, never reconstructed from tool arguments. */
export interface CollaborationScope {
  workId: string;
  operationId: string;
  origin: Agent;
  messageId: string;
  text: string;
  owner: BotKey;
  readers: readonly BotKey[];
  expiresAt: number;
  signal: AbortSignal;
  workspace?: AssignmentWorkspace;
  harmony?: HarmonyWork;
  check(): Promise<void>;
  /** Authority check for idempotent receipt reads after execution cleanup. */
  checkReceipt?(signal?: AbortSignal): Promise<void>;
}
/** Selected by the work owner from the current human turn, bound to one Bot incarnation. */
export interface PeerTask {
  messageId: string;
  inputDigest: string;
  target: BotKey;
  text: string;
  validate?(): Promise<void>;
}
export interface CollaborationResult {
  workId: string;
  operationId: string;
  childId: string;
  status: string;
  result: string;
  engine?: string;
  actualRequest?: string;
  from?: BotKey;
  to?: BotKey;
  requestMessageId?: string;
  replyMessageId?: string;
  errorCode?: string;
  diagnostic?: string;
  deliveryMode?: 'ask' | 'notify';
}
export interface CollaborationHooks {
  peerTask?(agent: Agent, targetBotId: string, args: unknown, signal: AbortSignal): Promise<PeerTask | undefined>;
  hasSharedWork?(agent: Agent, targetBotId: string): Promise<boolean>;
  /** The person's card answers that `args.answerIds` names for this message, checked as for a peer task. */
  sharedAnswers?(agent: Agent, args: unknown): HumanAnswer[];
  authorize(agent: Agent, targetBotId: string, callId: string, signal: AbortSignal, argumentDigest: string, peer?: PeerTask): Promise<CollaborationScope>;
  reserve(scope: CollaborationScope): Promise<void>;
  finish(scope: CollaborationScope, result: CollaborationResult): Promise<void>;
}
export interface ScopedCollaborationBinding {
  scope: CollaborationScope;
  parent: Agent;
  bot: BotKey;
  presetId: string;
  path: readonly BotKey[];
  promptDigest: string;
  input?: { id: string; kind: 'user' | 'agent-message' };
  phase?: 'draft' | 'reply';
  workspace?: AssignmentWorkspace;
  failureCode?: string;
  agent?: Agent;
  active(): boolean;
}
export interface CollaborationPrepared {
  agent: Agent;
  target: BotKey;
  route?: PeerRoute;
  progress?: boolean;
  report?: boolean;
  revision: number;
  presetId: string;
  senderPresetId: string;
  scope: CollaborationScope;
  callId: string;
  argumentDigest: string;
  path: readonly BotKey[];
  promptText: string;
  /** Card answers the Bot named for this exchange of a shared work; the draft receives them with the task. */
  userAnswers?: readonly HumanAnswer[];
  maxDepth: number;
  mode: 'ask' | 'notify';
  assignment?: boolean;
  childId?: string;
  requestMessageId?: string;
  /** Set once the recipient's native execution was accepted. Before that, nothing ran for the recipient. */
  recipientStarted?: boolean;
}
const reservations = new Map<string, ScopedCollaborationBinding>();
const same = (a: BotKey, b: BotKey) => a.botId === b.botId && a.botCreatedAt === b.botCreatedAt;

/** Codes only: native exceptions may contain private request bodies or credentials. */
function safeErrorCode(error: unknown): string | undefined {
  const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
  return /^[a-zA-Z0-9_./-]{1,128}$/.test(code) ? code : undefined;
}

/** Available before Bot preset initialization, but only for the reserved parent and preset. */
export function getScopedCollaborationBinding(agent: Agent): ScopedCollaborationBinding | undefined {
  const binding = reservations.get(agent.session.id);
  return binding?.active() && agent.session.header.parentSession === binding.parent.session.id &&
    agent.session.header.agentPreset === binding.presetId && (!binding.agent || binding.agent === agent) ? binding : undefined;
}
export function isLiveScopedCollaboration(agent: Agent): boolean {
  return getScopedCollaborationBinding(agent)?.agent === agent;
}
export async function isScopedCollaborationInput(agent: Agent, message: UserMessage): Promise<boolean> {
  const binding = getScopedCollaborationBinding(agent);
  if (!binding || binding.agent !== agent || !message.id) return false;
  const { source, content } = message;
  if (binding.input && (binding.input.id !== message.id || binding.input.kind !== source.kind)) return false;
  if (source.kind === 'user') {
    if (digest(content) !== binding.promptDigest) return false;
  } else if (source.kind === 'agent-message' && source.form === 'relay' && source.senderSessionId === binding.parent.session.id) {
    // DSH 0.3 wraps caller-delivered tasks in a separately attributed parent relay.
    // Verify the reserved prompt and the entire native envelope before claiming the id.
    const prompt = content.slice(1);
    if (source.senderSessionId !== binding.parent.id || binding.parent.ctx.get('agents')?.get(binding.parent.id) !== binding.parent ||
        digest(prompt) !== binding.promptDigest) return false;
    try {
      if (digest(content) !== digest(nativeRelayContent(binding.parent, prompt))) return false;
    } catch { return false; }
  } else return false;
  binding.input ??= { id: message.id, kind: source.kind };
  await binding.scope.check();
  return true;
}
/** Both native task formats require the same live Host reservation. */
export function protectScopedCollaboration(agent: Agent, bot: BotKey, source: string) {
  const binding = getScopedCollaborationBinding(agent);
  if (!binding) return;
  if (source !== 'startup' || binding.agent || !same(binding.bot, bot)) throw new OperationError('approval-denied');
  binding.agent = agent;
  return agent.ctx.effect(() => {
    const releaseApproval = binding.workspace ? installWorkerApproval(agent, () =>
      isLiveScopedCollaboration(agent) ? binding.scope.origin : undefined) : undefined;
    const releaseWorkspace = binding.workspace ? registerAssignmentWorkspace(agent, binding.workspace, () =>
      isLiveScopedCollaboration(agent) && workerApprovalMatches(agent)) : undefined;
    const releaseHarmony = binding.workspace && binding.scope.harmony
      ? registerHarmonyTool(agent, binding.scope.harmony, {
        active: () => binding.phase === 'reply' && isLiveScopedCollaboration(agent),
        signal: binding.scope.signal, check: () => binding.scope.check(),
      }) : undefined;
    const offStep = agent.ctx.on('agent/pre-step', async (payload, next) => {
      if (!isLiveScopedCollaboration(agent)) return { kind: 'reject' as const, reason: en.tools['bot_supergroup.collaborationRevoked'] };
      await binding.scope.check();
      const directoryNotices = new Set<string>();
      let hasTask = false;
      for (const message of payload.messages) {
        if (isWorkingDirectoryNotice(agent, message)) { directoryNotices.add(message.id); continue; }
        if (isNativeAmbientMessage(message)) continue;
        if (!await isScopedCollaborationInput(agent, message))
          return { kind: 'reject' as const, reason: en.tools['bot_supergroup.unadmittedInput'] };
        hasTask = true;
      }
      if (!directoryNotices.size) return next();
      if (!hasTask) return { kind: 'reject' as const, reason: en.tools['bot_supergroup.unadmittedInput'] };
      // A native child can inherit its parent's effective cwd before its reserved
      // task arrives. The transition itself is neither work nor a shared message.
      const decision = await next();
      return decision.kind === 'enter' ? { ...decision, messages: decision.messages.filter(m => !directoryNotices.has(m.id)) } : decision;
    }, { prepend: true });
    // restrict() hides inherited definitions only. Filter the public final assembly as well,
    // so local native/preset tools are absent from the model's advertised schemas.
    const offPrompt = agent.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const assembled = await next();
      if (!isLiveScopedCollaboration(agent)) throw new OperationError('approval-denied');
      await binding.scope.check();
      if (binding.phase === 'draft') return { ...assembled, tools: [] };
      // Older Hosts expose initialized schemas here. Newer Hosts may assemble
      // them later: preserve that public shape instead of inventing an empty set.
      return Array.isArray(assembled.tools) ? { ...assembled,
        tools: assembled.tools.filter(tool => binding.workspace ? hasAssignmentFileTool(agent, tool.name) || ownsHarmonyTool(agent, tool.name) :
          ['bot_message', 'bot_delegate'].includes(tool.name)) } : assembled;
    }, { prepend: true });
    const offError = agent.ctx.on('agent/error', ({ agent: failed, error }) => {
      if (failed === agent) binding.failureCode ??= safeErrorCode(error);
    });
    const offRequest = agent.ctx.on('agent/request', async (_payload, next) => {
      if (!isLiveScopedCollaboration(agent)) throw new OperationError('approval-denied');
      await binding.scope.check();
      const collaboration = agent.ctx.get('dshBotCollaboration');
      if (!collaboration) throw new OperationError('unavailable');
      try { await collaboration.reserve(binding.scope); }
      catch (error) { binding.failureCode = safeErrorCode(error); throw error; }
      return next();
    }, { prepend: true });
    const guard = agent.ctx.tools.guard(exec => {
      if (exec.agent !== agent || exec.parent !== undefined || !isLiveScopedCollaboration(agent) || binding.phase === 'draft')
        return en.tools['bot_supergroup.textToolBoundary'];
      if (!binding.workspace) return ['bot_message', 'bot_delegate'].includes(exec.name) && ownsWorkerCapability(agent, exec.name)
        ? undefined : en.tools['bot_supergroup.textToolBoundary'];
      if (ownsHarmonyTool(agent, exec.name)) return;
      try { assertAssignmentFile(agent, exec); } catch { return en.tools['bot_supergroup.workspaceToolBoundary']; }
    });
    const offFile = binding.workspace ? agent.ctx.on('tools/execute', async (exec, next) => {
      if (exec.agent !== agent) throw new OperationError('approval-denied');
      await binding.scope.check();
      if (!ownsHarmonyTool(agent, exec.name)) assertAssignmentFile(agent, exec);
      return next();
    }, { prepend: true }) : undefined;
    return () => { offFile?.(); offStep(); offRequest(); offPrompt(); offError(); guard(); releaseHarmony?.(); releaseWorkspace?.(); releaseApproval?.(); };
  }, 'dsh-bot: scoped collaboration input and tools');
}

/** Fresh native execution only. Long-lived Bot main history is never a payload source. */
export class ScopedCollaboration {
  private readonly lifetime = new AbortController();
  private readonly sources = new WeakMap<CollaborationPrepared, Array<() => void>>();
  // Keep a live reference only until the attempt settles. Never retain the agent in the replay cache.
  private readonly inflight = new Map<string,CollaborationPrepared>();
  workActivity(workId:string,operationId:string){
    const active=this.inflight.get(`${workId}/${operationId}`);
    if(!active)return;
    return {started:!!active.recipientStarted,child:active.childId,engine:active.route?.name??'DSH'};
  }
  private readonly operations = new Map<string, { digest: string; promise: Promise<CollaborationResult> }>();
  private readonly preparations = new WeakMap<Agent, Map<string, { target: string; digest: string; task: Promise<CollaborationPrepared> }>>();
  private readonly activations = new Set<SubagentActivation>();
  constructor(private readonly ctx: Context, private readonly registry: DshBotRegistry, private readonly hooks: CollaborationHooks) {}
  enabled() { return !this.lifetime.signal.aborted && this.registry.config.supergroup.enabled; }
  reserve(scope: CollaborationScope) { return this.hooks.reserve(scope); }
  private messaging() {
    const service = this.ctx.get('dshBotMessaging');
    if (!service || typeof service.projectScoped !== 'function' || typeof service.finishScoped !== 'function')
      throw new OperationError('unavailable');
    return service;
  }
  async preparePeer(agent: Agent, targetBotId: string, callId: string, args: unknown, signal: AbortSignal) {
    signal.throwIfAborted();
    const named = ((args as { answerIds?: readonly string[] }).answerIds ?? []).length > 0;
    if (getScopedCollaborationBinding(agent)) {
      // A clean worker has no card answers of its own: refuse answerIds rather than ignore them (review on #92).
      if (named) throw new OperationError('answers-not-sent');
      return this.prepare(agent, targetBotId, callId, args, signal);
    }
    const peer = await this.hooks.peerTask?.(agent, targetBotId, args, signal);
    if (peer) return this.prepare(agent, targetBotId, callId, args, signal, peer);
    if (this.preparations.get(agent)?.has(callId))
      return this.prepare(agent, targetBotId, callId, args, signal);
    // Only an independently established work can authorize an unaddressed task.
    // A global setting alone must never turn an unrelated DM into a shared prompt.
    // An exchange of a shared work drafts from that work's task: the answers the Bot names go with it, checked as
    // for a peer task, instead of being dropped while the exchange still completes (review on #92).
    if (this.enabled() && await this.hooks.hasSharedWork?.(agent, targetBotId))
      return this.prepare(agent, targetBotId, callId, args, signal, undefined, named ? this.hooks.sharedAnswers?.(agent, args) ?? [] : []);
    return undefined;
  }
  async prepare(agent: Agent, targetBotId: string, callId: string, args: unknown, signal: AbortSignal, peer?: PeerTask,
    userAnswers: readonly HumanAnswer[] = []): Promise<CollaborationPrepared> {
    if (this.lifetime.signal.aborted || !(peer ? this.registry.config.messagingEnabled : this.enabled())) throw new OperationError('approval-denied');
    signal.throwIfAborted();
    let rows = this.preparations.get(agent);
    if (!rows) { rows = new Map(); this.preparations.set(agent, rows); }
    const prior = rows.get(callId), argumentDigest = digest(args);
    if (prior) {
      if (prior.target !== targetBotId || prior.digest !== argumentDigest) throw new OperationError('conflict');
      const prepared = await prior.task;
      const key = `${prepared.scope.workId}/${prepared.scope.operationId}`;
      if (this.operations.has(key) && prepared.scope.checkReceipt) {
        await prepared.scope.checkReceipt(signal);
      } else {
        await prepared.scope.check();
      }
      signal.throwIfAborted();
      return prepared;
    }
    const task = this.prepareFresh(agent, targetBotId, callId, args, signal, peer, userAnswers);
    rows.set(callId, { target: targetBotId, digest: argumentDigest, task });
    try { return await task; } catch (error) { rows.delete(callId); throw error; }
  }
  async assign(agent: Agent, target: BotKey, scope: CollaborationScope, signal: AbortSignal): Promise<CollaborationResult> {
    if (!this.enabled() || scope.origin !== agent || !scope.readers.some(reader => same(reader, target))) throw new OperationError('approval-denied');
    const args = { mode: 'ask' };
    const prepared = await this.prepareFresh(agent, target.botId, scope.operationId, args, signal, undefined, [], scope);
    if (!same(prepared.target, target)) throw new OperationError('conflict');
    return this.execute(prepared, args, signal);
  }
  private async prepareFresh(agent: Agent, targetBotId: string, callId: string, args: unknown, signal: AbortSignal,
    peer?: PeerTask, userAnswers: readonly HumanAnswer[] = [], assignmentScope?: CollaborationScope): Promise<CollaborationPrepared> {
    this.messaging();
    const from = getBotBinding(agent), parent = getScopedCollaborationBinding(agent);
    if (!from || parent && (parent.agent !== agent || parent.phase === 'draft')) throw new OperationError('approval-denied');
    const target = await this.registry.get(targetBotId), to = { botId: target.id, botCreatedAt: target.createdAt };
    const route = peerRoute(this.registry,to);
    const path = parent?.path ?? [from];
    if (path.some(key => same(key, to))) throw new OperationError('route-loop');
    if (path.length >= effectiveSupergroupMemberLimit(this.registry.config.supergroup.maxMembers)) throw new OperationError('member-limit');
    const statuses = await readPresetStatus(this.registry);
    const status = statuses.find(row => row.id === target.id), senderStatus = statuses.find(row => row.id === from.botId);
    const provider = this.ctx.subagents?.getProvider('spawn');
    if (status?.preset.state !== 'ok' || senderStatus?.preset.state !== 'ok' || !provider || !supportsContinuableSpawn(provider) || provider.inheritsParentContext ||
      !provider.capabilities.agentPreset || !provider.capabilities.depthLimit) throw new OperationError('unavailable');
    const scope = assignmentScope ?? await this.hooks.authorize(agent, targetBotId, callId, signal, digest(args), peer);
    try {
      await scope.check();
      if (!scope.readers.some(key => same(key, to))) throw new OperationError('approval-denied');
      const maxDepth = Math.min(scope.readers.length, effectiveSupergroupMemberLimit(this.registry.config.supergroup.maxMembers)) - 1;
      if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || path.length > maxDepth) throw new OperationError('approval-denied');
      const proposed = args as { task?: unknown; content?: unknown; mode?: unknown };
      const question = typeof proposed.task === 'string' ? proposed.task : typeof proposed.content === 'string' ? proposed.content : '';
      // Only an exact clean worker may supply a narrower question. Its data-flow label is checked again at dispatch.
      const promptText = parent ? question : scope.text;
      return { agent, target: to, route, report:(args as {topic?:string}).topic==='report', progress:['progress','report'].includes((args as {topic?:string}).topic??''), revision: target.updatedAt, presetId: status.presetId, senderPresetId: senderStatus.presetId, scope, callId,
        argumentDigest: digest(args), path: [...path, to], promptText, ...(!parent && userAnswers.length ? { userAnswers } : {}),
        ...(assignmentScope ? { assignment: true } : {}), maxDepth, mode: proposed.mode === 'notify' ? 'notify' : 'ask' };
    } catch (error) {
      // An admission revoked between the work receipt and final preflight must not remain forever prepared.
      await this.hooks.finish(scope, { workId: scope.workId, operationId: scope.operationId,
        childId: '', status: 'blocked', result: '' }).catch(error => this.recordFailure('collaboration-finish-blocked', error));
      throw error;
    }
  }
  /** A status write-back that fails must still leave a (redacted) trace for recovery and support. */
  private recordFailure(phase: string, error: unknown): void {
    this.ctx.logger.warn('[dsh-bot] collaboration status write-back failed', { phase, ...redactedErrorMetadata(error) });
  }
  async execute(prepared: CollaborationPrepared, args: unknown, signal: AbortSignal): Promise<CollaborationResult> {
    if (prepared.argumentDigest !== digest(args)) throw new OperationError('conflict');
    const key = `${prepared.scope.workId}/${prepared.scope.operationId}`;
    const prior = this.operations.get(key);
    if (prior) {
      if (prior.digest !== prepared.argumentDigest) throw new OperationError('conflict');
      return prior.promise;
    }
    const releases: Array<() => void> = [];
    this.sources.set(prepared, releases);
    this.inflight.set(key,prepared);
    const task = this.run(prepared, signal).catch(async error => {
      const aborted = signal.aborted || prepared.scope.signal.aborted || this.lifetime.signal.aborted;
      // A failure before the recipient's execution was accepted (for example an unavailable
      // model route) is known not to have run there. Record it as failed so the same human
      // request can be retried; anything later stays unknown because it may have run.
      const notStarted = !aborted && !prepared.recipientStarted;
      if (prepared.requestMessageId) await this.ctx.get('dshBotMessaging')?.finishScoped(prepared.requestMessageId, {
        workId: prepared.scope.workId, operationId: prepared.scope.operationId, errorCode: safeErrorCode(error),
        status: aborted ? 'cancelled' : notStarted ? 'failed' : 'unknown',
      }).catch(failure => this.recordFailure('collaboration-finish-message', failure));
      await this.hooks.finish(prepared.scope, { workId: prepared.scope.workId, operationId: prepared.scope.operationId,
        childId: prepared.childId ?? '', status: aborted ? 'aborted' : notStarted ? 'blocked' : 'unknown', result: '',
        ...(notStarted ? { errorCode: safeErrorCode(error) } : {}) }).catch(failure => this.recordFailure('collaboration-finish-work', failure));
      throw error;
    }).finally(() => {
      for (const release of releases) release();
      this.inflight.delete(key);
      this.sources.delete(prepared);
    });
    this.operations.set(key, { digest: prepared.argumentDigest, promise: task });
    return task;
  }
  private async run(prepared: CollaborationPrepared, signal: AbortSignal): Promise<CollaborationResult> {
    const { scope, agent, target } = prepared;
    const messaging = this.messaging();
    const workSignal = AbortSignal.any([signal, scope.signal, this.lifetime.signal]);
    const check = async () => {
      workSignal.throwIfAborted();
      if (!(scope.workId.startsWith('peer:') ? this.registry.config.messagingEnabled : this.enabled())) throw new OperationError('approval-denied');
      await scope.check();
      const current = await committedBot(this.registry, target);
      if (!current || current.updatedAt !== prepared.revision || peerRoute(this.registry,target)?.stamp !== prepared.route?.stamp) throw new OperationError('conflict');
    };
    await check();
    const from = getBotBinding(agent);
    if (!from) throw new OperationError('approval-denied');
    const sender = await this.registry.get(from.botId), recipient = await this.registry.get(target.botId);
    const identities = { sender: { id: sender.id, name: sender.name }, recipient: { id: recipient.id, name: recipient.name } };
    let exactQuestion: string | undefined;
    const restricted = requiresScopedExchange(this.registry.memoryKernel);
    const peer = scope.workId.startsWith('peer:');
    if (restricted || (peer && prepared.mode === 'ask' && asksForSpecificReply(scope.text))) {
      const human = agent.session.snapshotEvents().findLast(e => e.type === 'user/message' && e.data.source.kind === 'user');
      if (scope.origin !== agent || prepared.userAnswers?.length || human?.type !== 'user/message' ||
          human.data.id !== scope.messageId || (restricted && !this.registry.memoryAdmission?.canServeExchange(agent, target))) {
        throw new Error(EXCHANGE_FAILED);
      }
      const humanText = human.data.content.map(b => b.type === 'text' ? b.text : '').join('\n');
      const directed = peer ? addressedPeerMaterial(humanText, target.botId, await this.registry.list()) : undefined;
      if (restricted && scope.text !== humanText && scope.text !== directed?.text) throw new Error(EXCHANGE_FAILED);
      if ((directed?.quoted || directed?.directQuestion) && scope.text === directed.text && prepared.mode === 'ask') {
        exactQuestion = directed.text;
      }
    }
    let actualRequest = prepared.promptText; let labelSessionId: string = agent.session.id;
    const external = prepared.mode === 'ask' ? prepared.route : undefined;
    const drafted = !getScopedCollaborationBinding(agent);
    let progress: string | undefined;
    if (external) {
      const flow = outlets(this.registry);
      if (!flow || flow.kernel.blocked || !peerEngines.has(this.registry.config)) throw new OperationError('unavailable');
      // Do not send the sender model's draft. Only the work owner's checked task is eligible.
      if (drafted) {
        if (prepared.userAnswers?.length) actualRequest = JSON.stringify({request:scope.text,userAnswers:prepared.userAnswers});
        labelSessionId = SessionId(randomUUID());
        await flow.inherit(labelSessionId, { readers:[...scope.readers],originTrust:'candidate',sourceVersions:[],restrictions:[],grants:[] });
      }
      if (peer && (prepared.progress || /进度|进展|在忙|在做什么|状态|\b(progress|status)\b/iu.test(actualRequest))) {
        // Only the settlement of the previous shared exchange is disclosable, never the DM or its files.
        prepared.progress = true;
        const prior = await messaging.peerResult(agent,target.botId,undefined,true);
        const latest = prior.status === 'ambiguous' ? prior.candidates[0] : undefined;
        progress = latest ? (await messaging.peerResult(agent,target.botId,latest.requestId,true)).status : prior.status;
      }
    } else if (drafted) {
      // A clean sender creates the actual outbound question. The main chat's private proposal is not a payload.
      const draftPrompt = JSON.stringify({ kind: 'dsh-bot-message-draft', mode: prepared.mode,
        instruction: en.tools[prepared.assignment ? 'bot_supergroup.assignmentDraft' : 'bot_supergroup.messageDraftInstructions'], ...identities,
        recipient: { ...identities.recipient, description: recipient.description ?? '' },
        userTask: prepared.userAnswers?.length ? JSON.stringify({ request: scope.text, userAnswers: prepared.userAnswers }) : scope.text });
      const draft = await this.child(prepared, workSignal, from, prepared.senderPresetId, draftPrompt, 'draft');
      if (draft.status !== 'completed') {
        const failed: CollaborationResult = { workId: scope.workId, operationId: scope.operationId,
          childId: draft.childId, status: draft.status, result: '', actualRequest: '', from, to: target,
          errorCode: draft.errorCode, diagnostic: draft.diagnostic };
        await this.hooks.finish(scope, failed); return failed;
      }
      // Preserve the verified draft session and its delivery checks. Rewriting
      // a complete question can reverse who is asking and invent a status report.
      actualRequest = exactQuestion ?? draft.text.trim(); labelSessionId = draft.childId;
    }
    if (!actualRequest.trim()) throw new OperationError('invalid');
    await check();
    const request = await messaging.projectScoped({ workId: scope.workId, operationId: scope.operationId,
      origin: { bot: scope.owner, sessionId: scope.origin.session.id, userMessageId: scope.messageId },
      peerEngine:external?.name, from, to: target, content: actualRequest, kind: 'request', mode: prepared.mode, labelSessionId, drafted,
      readers: scope.readers, check, signal: workSignal });
    prepared.requestMessageId = request.messageId;
    if (prepared.mode === 'notify') {
      const notified: CollaborationResult = { workId: scope.workId, operationId: scope.operationId,
        childId: labelSessionId, status: 'completed', result: en.tools['bot_supergroup.messageNotified'],
        actualRequest, from, to: target, requestMessageId: request.messageId, deliveryMode: 'notify' };
      await check(); await this.hooks.finish(scope, notified); return notified;
    }
    let verifiedWork:ReturnType<typeof reportCounts>|undefined;
    if (peer && prepared.report && drafted) {
      const [row] = await workStatus(this.ctx,this.registry,{topic:'progress',bot:target});
      await check();
      verifiedWork = row && reportCounts(row);
    }
    const receiverPrompt = JSON.stringify({ kind: 'dsh-bot-message-request',
      instruction: en.tools[prepared.assignment ? 'bot_supergroup.assignmentWorker' : 'bot_supergroup.messageReceiverInstructions'],
      ...identities, question: actualRequest,
      ...(prepared.assignment && scope.workspace ? {
        workspace: scope.workspace.root, workspaceInstruction: en.tools[scope.harmony
          ? 'bot_harmony_verify.workerWorkspace' : 'bot_supergroup.assignmentWorkspace'],
        ...(scope.harmony ? { harmonyAction: scope.harmony.deviceAllowed ? 'verify' : 'build', harmonyTool: HARMONY_TOOL } : {}),
      } : {}),
      ...(verifiedWork ? {currentWorkCounts:verifiedWork,scopeNote:(/\p{Script=Han}/u.test(scope.text)?zh:en).tools['bot_message.reportScope']} : progress ? {previousSharedExchange: progress, evidenceLimit: en.tools['bot_message.progressEvidence']} : {}) });
    const answer = await this.child(prepared, workSignal, target, prepared.presetId, receiverPrompt, 'reply', labelSessionId);
    const result: CollaborationResult = { workId: scope.workId, operationId: scope.operationId,
      ...(external ? {engine:external.name} : {}), childId: answer.childId, status: answer.status, result: answer.text, actualRequest, from, to: target, deliveryMode: 'ask',
      ...(request ? { requestMessageId: request.messageId } : {}),
      ...(answer.errorCode ? { errorCode: answer.errorCode } : {}), ...(answer.diagnostic ? { diagnostic: answer.diagnostic } : {}) };
    const flow = outlets(this.registry);
    await check();
    const reply = await messaging.projectScoped({ workId: scope.workId, operationId: scope.operationId,
      origin: { bot: scope.owner, sessionId: scope.origin.session.id, userMessageId: scope.messageId },
      peerEngine:external?.name, peerModel:answer.model,peerUsage:answer.usage, from: target, to: from, content: answer.status === 'completed' ? answer.text
        : [answer.diagnostic || en.tools['bot_supergroup.messageEmptyReply'], answer.text].filter(Boolean).join('\n\n'), kind: 'reply',
      ...(request ? { requestId: request.messageId } : {}), labelSessionId: answer.childId,
      readers: scope.readers, check, signal: workSignal });
    if (reply) result.replyMessageId = reply.messageId;
    const output = flow?.draft('delegate-result', target, answer.childId, scope.operationId, { kind: 'bot', bot: from }, JSON.stringify(result));
    const flowId = output && flow ? await flow.admit(output, undefined, workSignal) : undefined;
    if (flow && output && flowId) {
      await flow.inherit(agent.session.id, output.label);
      return flow.dispatch(flowId, async () => { await this.hooks.finish(scope, result); return result; }, workSignal, check);
    }
    await this.hooks.finish(scope, result); return result;
  }
  /** Native task execution with an exact reservation and a checked source label. */
  private async child(prepared: CollaborationPrepared, signal: AbortSignal, bot: BotKey, presetId: string,
    promptText: string, phase: 'draft' | 'reply', sourceSessionId?: string): Promise<{
      model?:string; usage?: EngineUsage; childId: string; status: string; text: string; errorCode?: string; diagnostic?: string;
    }> {
    const { scope, agent } = prepared;
    const check = async () => { signal.throwIfAborted(); await scope.check(); };
    await check();
    const childId = SessionId(randomUUID()); prepared.childId = childId;
    const prompt = [{ type: 'text' as const, text: promptText }];
    const workspace = phase === 'reply' && prepared.assignment ? scope.workspace : undefined;
    const binding: ScopedCollaborationBinding = { scope, parent: agent, bot, presetId, phase, ...(workspace ? { workspace } : {}),
      path: phase === 'draft' ? [scope.owner] : prepared.path, promptDigest: digest(prompt),
      active: () => !signal.aborted && (scope.workId.startsWith('peer:') ? this.registry.config.messagingEnabled : this.enabled()) };
    const from = getBotBinding(agent); if (!from) throw new OperationError('approval-denied');
    const flow = outlets(this.registry); let inputId: string | undefined;
    if (flow) {
      const kernel = this.registry.memoryKernel;
      if (kernel?.blocked) {
        if (flow.kernel !== kernel) throw new Error(EXCHANGE_FAILED);
        const releases = need(this.sources.get(prepared));
        const release = reserveExchangeSource(childId, kernel, {
          workId: scope.workId, operationId: scope.operationId, from, to: prepared.target, phase,
        }, () =>
          !signal.aborted && this.registry.memoryAdmission?.canServeExchange(agent, prepared.target) === true);
        releases.push(release);
      }
      if (!sourceSessionId) await flow.inherit(childId, { readers: [...scope.readers], originTrust: 'candidate',
        sourceVersions: [], restrictions: [], grants: [] });
      const input = flow.draft('delegate-input', from, sourceSessionId ?? childId,
        `${scope.operationId}:${phase}`, { kind: 'bot', bot }, JSON.stringify(prompt));
      flow.checker.check(input, undefined, undefined, signal, scope.readers);
      inputId = await flow.admit(input, undefined, signal); await flow.inherit(childId, input.label);
    }
    if (phase === 'reply' && prepared.route) {
      const engine = peerEngines.get(this.registry.config);
      if (!engine || !inputId || !flow) throw new OperationError('unavailable');
      const route = prepared.route;
      await this.hooks.reserve(scope);
      // Do not hold the managed dispatch lock during an external model turn.
      const accepted = await flow.dispatch(inputId, () => true, signal, check);
      if (!accepted) throw new OperationError('approval-denied');
      const answer = await engine.run({agent,bot,revision:prepared.revision,route,childId,signal,check,
        prompt:promptText,start:()=>{prepared.recipientStarted=true;}});
      return {childId,status:'completed',text:answer.text,model:answer.model,usage:answer.usage};
    }
    reservations.set(childId, binding);
    const releaseDelegate = reserveDelegate(childId, agent, from, bot, presetId);
    let activation: SubagentActivation | undefined;
    const dispose = () => { if (activation) void activation.dispose().catch(() => {}); };
    signal.addEventListener('abort', dispose, { once: true });
    try {
      const start = async (dispatchSignal: AbortSignal) => {
        await check();
        const current = await committedBot(this.registry, bot);
        if (!current) throw new OperationError('conflict');
        const agentOptions = botAgentOptions(current);
        if (agentOptions) {
          const provider = this.ctx.subagents?.getProvider('spawn');
          if (!provider?.capabilities.agentOptions) throw new OperationError('unavailable');
          const llm = this.ctx.get('llm');
          if (isModelCatalog(llm)) await assertBotRoute(llm, current.id, agentOptions, dispatchSignal);
          dispatchSignal.throwIfAborted();
          await check();
        }
        return this.ctx.subagents.startActivation(compatibleActivationSpec({ childId, provider: 'spawn', delivery: 'caller',
          label: current.name, signal: dispatchSignal,
          request: { parent: agent, agentPreset: presetId, ...(agentOptions ? { agentOptions } : {}), prompt, maxDepth: prepared.maxDepth, ...(workspace ? { cwd: workspace.root } : {}) } }));
      };
      const accept = async () => {
        await check();
        return inputId && flow ? flow.dispatch(inputId, (_input, dispatchSignal) => start(dispatchSignal), signal, check) : start(signal);
      };
      activation = await this.messaging().exclusiveTarget(bot, accept);
      if (phase === 'reply') prepared.recipientStarted = true;
      this.activations.add(activation); signal.throwIfAborted();
      const value: SubagentResult = await activation.result;
      await check();
      const text = value.output.filter(block => block.type === 'text').map(block => block.text).join('\n');
      const status = value.stopReason === 'completed' && !text.trim() ? 'error' : value.stopReason;
      const errorCode = status === 'completed' ? undefined : binding.failureCode ??
        (value.stopReason === 'completed' ? 'subagent/empty-output' : `subagent/${status}`);
      const diagnostic = status === 'completed' ? undefined : value.diagnostic?.trim() ||
        (value.stopReason === 'completed' ? en.tools['bot_supergroup.messageEmptyReply']
          : en.tools['bot_supergroup.messageFailed'].replace('{code}', errorCode ?? 'subagent/error'));
      return { childId: activation.childId, status, text, ...(errorCode ? { errorCode } : {}), ...(diagnostic ? { diagnostic } : {}) };
    } finally {
      signal.removeEventListener('abort', dispose); releaseDelegate(); reservations.delete(childId);
      if (activation) { this.activations.delete(activation); await activation.dispose(); }
    }
  }
  async close() {
    this.lifetime.abort('collaboration-unloaded');
    await Promise.allSettled([...this.activations].map(activation => activation.dispose()));
    await Promise.allSettled([...this.operations.values()].map(row => row.promise));
    this.operations.clear();
  }
}
declare module '@deepseek-ai/cordis' { interface Context { dshBotCollaboration: ScopedCollaboration; } }
