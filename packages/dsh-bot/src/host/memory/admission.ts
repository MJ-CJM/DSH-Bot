import { ownsSupergroupTool } from '../supergroup/tool.js';
import { retainedHistoryMessageInput } from '../../shared/messaging.js';
import { ownsHarmonyTool } from '../extensions/harmony/harmony-tool.js';
import { hasAssignmentFileTool } from '../supergroup/workspace-files.js';
import { beginMemberStep, cleanMember, cleanMemberTool, isMemberStep } from '../groups/cleanup-admission.js';
import { independentGroupReads } from './group-reads.js';
import { hasGroupParent, isOwnedGroupTool } from '../groups/worker-tool.js';
import type { BotKey } from '../../shared/identity.js';
import { getScopedCollaborationBinding, isScopedCollaborationInput } from '../supergroup/collaboration.js';
import { liveExchangeSource, scopedDelegateCalls } from './exchange-lease.js';
import { ownsWorkerCapability } from '../groups/worker-capabilities.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { consolidationReadable } from './consolidation-source.js';
import { MemoryLineage } from '../data-flow/lineage.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SessionId } from '@deepseek-ai/dsh-session';
import { isAgentLoopRequest, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { ToolReplay, type RequestProjection } from '../messaging/tool-replay.js';
import { observeReport } from './timeline-health.js';
import { TimelineRequests, timelineRequest } from './timeline-request.js';
import { matchesNativeAuxiliary } from './native-auxiliary.js';
import { preserveInbox } from './preserve-inbox.js';
import { displayOnlyRequest, pendingDisplayHead } from '../messaging/display-turn.js';
import { removalNotice } from './history.js';
import type { MemoryKernel } from './op-log.js';
import type { ForgetJob } from '../../shared/memory-forget.js';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { canListWorkspace, ownsWorkspaceList } from '../data-flow/workspace-list.js';
import { ownsNativeTool, ownsWorkspaceTool } from '../data-flow/native-policy.js';
import { allowsWorkspaceChildTool, claimWorkspaceChild, isWorkspaceChildRequest, workspaceChildIsLive, workspaceChildOf } from '../delegate/workspace-child.js';
import { isRecordedWorkspaceChild, recordWorkspaceChild, waitWorkspaceChildNotices } from '../delegate/workspace-child-proof.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { boundMemoryOwner, independentMemoryOwner, independentMemoryScope, independentSurface, MEMORY_TOOL_BLOCKED } from './cleanup-scope.js';
import { beginStoppedChat, beginWorkspaceStep, matchesStoppedStep, matchesWorkspaceCall, stoppedChatOwner, type StoppedChatStep } from './stopped-chat.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };

/**
 * A Bot-preset request whose Agent was never prepared in this plugin generation: a
 * generation left over from a reload, or a preparation that failed or is still
 * running. The Host cannot tell the UI language here, so both languages are shown.
 */
export const BOT_NOT_ATTACHED = `${zh.tools['bot_context.notAttached']}\n${en.tools['bot_context.notAttached']}`;

function matchesNativeSurface(agent: Agent, options: GenerateOptions): boolean {
  return isAgentLoopRequest(options) && isDeepStrictEqual(options.messages, agent.session.deriveMessages()) &&
    isDeepStrictEqual(options.toolHistory, agent.session.toolHistory());
}

class RetainedHistoryToolError extends Error {}
const reviewedAfterCleanup = new Set(['bot_knowledge_check', 'bot_memory_save', 'bot_memory_search', 'bot_memory_list', 'bot_memory_forget',
  'bot_group_recall', 'mcp__bot_memory_graph__read_graph', 'mcp__bot_memory_graph__search_nodes', 'mcp__bot_memory_graph__open_nodes']);

/** Only a settled "stop" for identifiable private memories can spare unrelated sessions.
 * Older barriers stamped every scope as private. Read the versions in the authoritative log. */
function onlyStoppedPrivateCleanups(kernel: MemoryKernel, unrelatedBotId?: string): boolean {
  const jobs = kernel.domain.table('forget_jobs');
  const barriers = kernel.domain.table('barriers');
  const pending = new Set<string>();
  for (const [id, job] of jobs.entries()) {
    if (job.phase === 'verified') continue;
    const barrier = barriers.get(id);
    if (job.phase !== 'stopped' || job.choice !== 'stop' || !job.targets.length ||
        !barrier || (barrier.state !== 'blocked' && barrier.state !== 'stopped') || barrier.scope !== 'private' ||
        barrier.epoch !== job.epoch || !isDeepStrictEqual(job.targets, barrier.targets)) return false;
    for (const target of job.targets) pending.add(target);
  }
  for (const [id, barrier] of barriers.entries())
    if (barrier.state !== 'verified' && jobs.get(id)?.phase !== 'stopped') return false;
  if (!pending.size) return false;
  const known = new Set<string>();
  for (const [, op] of kernel.domain.table('ops').entries()) {
    for (const version of op.versions) {
      if (!pending.has(version.memoryId)) continue;
      if (version.scope !== 'private' || (unrelatedBotId && version.ownerBotKey.botId === unrelatedBotId)) return false;
      known.add(version.memoryId);
    }
  }
  return known.size === pending.size;
}

export class MemoryAdmission {
  private kernel?: MemoryKernel;
  private stopped = false;
  private ready = false;
  private startupFailed = false;
  private readonly agents = new Map<string, Agent>();
  private readonly timeline = new TimelineRequests();
  private readonly replay = new ToolReplay();
  registerToolReplay(agent: Agent, project?: RequestProjection) { return this.replay.register(agent, project); }
  private readonly archivedChildren = new WeakSet<Agent>();
  private readonly releaseGuards = new WeakMap<Agent, () => Promise<void>>();
  // A stop can commit while the native provider is streaming an ordinary step.
  private readonly nativeSteps = new WeakMap<Agent, StoppedChatStep>();
  private readonly claimedTools = new WeakMap<StoppedChatStep, Map<string, symbol>>();
  private readonly chatSteps = new WeakMap<Agent, StoppedChatStep>();
  private readonly leases = new Map<string, { agent: Agent; done: Promise<void>; finish: () => void }>();
  private readonly seen = new Map<string, string[]>();
  private readonly audits = new Map<string, { inputId: string; admitted: boolean; request?: GenerateOptions }>();
  private readonly cleanupReads = new Map<string, Agent>();
  denied = 0;
  /** Exact one-call capability: no arbitrary tool or model bypass while the barrier is held. */
  async cleanupRead<T>(agent: Agent, callId: string, read: () => Promise<T>): Promise<T> {
    this.cleanupReads.set(callId, agent);
    try { return await read(); } finally { this.cleanupReads.delete(callId); }
  }
  canServeExchange(agent: Agent, target: BotKey): boolean {
    const kernel = this.kernel, proof = this.chatSteps.get(agent);
    if (!kernel || !this.ready || this.stopped || kernel.stopped || kernel.frozen || !proof?.workspace ||
        proof.epoch !== kernel.epoch || this.agents.get(agent.session.id) !== agent) return false;
    return !!independentMemoryOwner(this.ctx, agent, kernel, this.presetPrefix,
      this.seen.get(agent.session.id) ?? [], undefined, proof.nextSeq, target);
  }
  get restrictsHistory(): boolean { return !!this.kernel?.contextsRecovered && !this.kernel.blocked; }
  private recoveredTool(agent: Agent, name: string) {
    return this.restrictsHistory && this.agents.get(agent.session.id) === agent &&
      (ownsSupergroupTool(agent, name) || isOwnedGroupTool(agent, name) ||
       hasAssignmentFileTool(agent, name) || ownsHarmonyTool(agent, name) ||
       name === 'bot_message' && ownsWorkerCapability(agent, name));
  }
  assertToolAllowed(exec: { agent?: Agent; callId: string; name: string } & Partial<Omit<ToolExecution, 'callId'>>): void {
    if (this.stopped || !this.ready) throw new Error('Memory admission stopped');
    this.kernel?.assertOwnership();
    if (exec.agent && exec.name === 'mcp__bot_memory_graph__read_graph' && this.cleanupReads.get(exec.callId) === exec.agent) return;
    const agent = exec.agent, kernel = this.kernel;
    if (agent && kernel?.contextsRecovered) kernel.assertSessionContext(agent.session);
    if (agent && this.archivedChildren.has(agent)) throw new Error('Workspace child authorization expired');
    if (agent && kernel?.snapshot.forgotten.size && this.agents.get(agent.session.id) === agent) {
      const proof = this.chatSteps.get(agent) ?? this.nativeSteps.get(agent);
      const args = exec.arguments as { action?: string; mode?: string; priority?: string; sharePrivate?: boolean; answerIds?: string[] } | undefined;
      const exchange = (exec.name === 'bot_delegate' && scopedDelegateCalls.has(exec) ||
        exec.name === 'bot_message' && args?.action === 'send' && args.mode === 'ask' && !args.sharePrivate &&
        !args.answerIds?.length && (!args.priority || args.priority === 'normal')) && ownsWorkerCapability(agent, exec.name);
      const permitted = workspaceChildOf(agent) ? allowsWorkspaceChildTool(agent, exec.name)
        : exec.name === 'subagent' ? ownsNativeTool(agent, exec.name) && isWorkspaceChildRequest(exec.arguments)
        : exec.name === 'list_agents' ? ownsNativeTool(agent, exec.name) && ownsWorkspaceList(agent, exec) && canListWorkspace(kernel, agent)
        : exchange || ownsWorkspaceTool(agent, exec.name);
      const candidate = proof && isMemberStep(proof) && proof.epoch === kernel.epoch
        ? cleanMember(kernel, agent, this.seen.get(agent.session.id) ?? []) : undefined;
      const member = candidate && cleanMemberTool(agent, exec.name, candidate.localOnly) ? candidate : undefined;
      const owner = member?.owner ?? (proof?.workspace && permitted
        ? independentMemoryOwner(this.ctx, agent, kernel, this.presetPrefix, this.seen.get(agent.session.id) ?? []) : undefined);
      if (proof && owner && proof.owner.botId === owner.botId && proof.owner.botCreatedAt === owner.botCreatedAt &&
          (member || independentSurface(this.ctx, agent, owner, [], true, kernel)) && matchesWorkspaceCall(agent, proof, exec) && exec.token) {
        const claims = this.claimedTools.get(proof) ?? new Map<string, symbol>();
        if (claims.has(exec.callId) && claims.get(exec.callId) !== exec.token) throw new Error('Native call already claimed');
        claims.set(exec.callId, exec.token); this.claimedTools.set(proof, claims);
        this.assertDerivedSources(agent.session.id); return;
      }
    }
    this.assertAllowed();
    if (exec.agent) this.assertDerivedSources(exec.agent.session.id);
    if (agent && exec.parent === undefined && this.recoveredTool(agent, exec.name) &&
        (exec.name !== 'bot_message' || retainedHistoryMessageInput(exec.arguments))) return;
    // Raw events are intentionally retained. After forgetting, unreviewed readers and side-effect tools stay closed.
    if (this.kernel?.snapshot.forgotten.size && !reviewedAfterCleanup.has(exec.name)) throw new RetainedHistoryToolError('Raw history access is restricted after memory cleanup');
  }
  /** Native request assembly, captured at final admission without reaching any provider or executing a tool. */
  async verifyRequest(agent: Agent): Promise<GenerateOptions> {
    if (this.audits.has(agent.session.id)) throw new Error('Request verification busy');
    if (agent.inbox.nextStep.length || agent.inbox.nextTurn.length) throw new Error('Inbox requires review');
    const input = removalNotice(), audit = { inputId: input.id, admitted: false, request: undefined as GenerateOptions | undefined };
    this.audits.set(agent.session.id, audit);
    try {
      agent.followup(input); await agent.whenIdle();
      if (!audit.request) throw new Error('No complete native request captured');
      return audit.request;
    } finally { this.audits.delete(agent.session.id); }
  }
  private auditRequest(options: GenerateOptions): boolean {
    const audit = options.sessionId ? this.audits.get(options.sessionId) : undefined;
    const agent = options.sessionId ? this.agents.get(options.sessionId) : undefined;
    if (!audit?.admitted || !agent || !isAgentLoopRequest(options) ||
      !isDeepStrictEqual(options.messages, agent.session.deriveMessages()) ||
      !options.messages.some(message => 'id' in message && message.id === audit.inputId)) return false;
    if (audit.request) throw new Error('Duplicate verification request');
    audit.request = options; return true;
  }
  get inFlight(): number { return this.leases.size; }
  sessions(): Agent[] { return [...this.agents.values()]; }
  async drain(): Promise<void> {
    this.changed();
    await Promise.all([...this.leases.values()].map(l => l.done));
  }
  constructor(private readonly ctx: Context, private readonly presetPrefix = 'bot-') {
    ctx.effect(() => ctx.on('llm/stream', (options, next) => this.stream(options, next, this.kernel?.epoch)),
      'dsh-bot: memory final admission');
    ctx.effect(() => ctx.on('agent/created', async ({ agent, source }) => {
      if (this.stopped || !this.ready || !agent.session.header.parentSession) return;
      if (!claimWorkspaceChild(agent, source)) {
        if (this.kernel && isRecordedWorkspaceChild(this.kernel, agent)) this.protectArchivedChild(agent);
        return;
      }
      this.protect(agent);
      const child = workspaceChildOf(agent), kernel = this.kernel;
      const flow = this.ctx.get('dshBots')?.memoryOutlets;
      if (!child || !kernel || !flow || this.agents.get(child.parent.session.id) !== child.parent)
        throw new Error('Workspace child owner is unavailable');
      if (kernel.settlingStop) await kernel.settlingStop;
      await flow.inherit(agent.session.id, flow.label(child.parent.session.id));
      await recordWorkspaceChild(kernel, agent, child);
    }), 'dsh-bot: same-owner workspace child');
  }
  start(kernel: MemoryKernel): void {
    this.kernel = kernel; this.startupFailed = false;
    // A surviving child can predate this plugin activation (or be announced
    // while the ledger opens). Restore the archive guard before opening the gate.
    for (const id of kernel.domain.table('workspace_children').keys()) {
      const child = this.ctx.get('agents')?.get(SessionId(id));
      if (child) this.protectArchivedChild(child);
    }
    this.ready = true;
    kernel.listeners.add(this.changed);
  }
  private protectArchivedChild(agent: Agent): void {
    this.archivedChildren.add(agent);
    this.protect(agent);
  }
  /** Permanent startup failure can never produce managed Agents. Recording it
   * lets the final admission release positively unrelated sessions instead of
   * gating the whole runtime forever on a kernel that will never arrive. */
  markStartupFailed(): void {
    if (!this.ready) this.startupFailed = true;
  }
  private assertDerivedSources(sessionId: string) {
    if (!this.kernel) return;
    const ids = new Set([...new MemoryLineage(this.kernel).seen(sessionId), ...(this.seen.get(sessionId) ?? [])]);
    for (const [, op] of this.kernel.domain.table('ops').entries()) for (const v of op.versions)
      if (ids.has(v.versionId) && !consolidationReadable(this.kernel, v)) throw new Error('Derived memory source changed; start a fresh request context');
  }
  private changed = (pendingStop?: ForgetJob) => {
    const kernel = this.kernel;
    for (const agent of this.agents.values()) {
      try { this.assertDerivedSources(agent.session.id); }
      catch { agent.cancel({ kind: 'hook', reason: 'Derived memory source changed' }, { keepInbox: true }); continue; }
      if (!pendingStop && !kernel?.blocked && !this.stopped) continue;
      // A provider can already be streaming when another Bot chooses stop. Reuse
      // the same ownership and history checks before and after the durable commit.
      try {
        if (kernel && this.ready && !this.stopped && !kernel.frozen && !kernel.stopped) {
          const owner = independentMemoryOwner(this.ctx, agent, kernel, this.presetPrefix,
            this.seen.get(agent.session.id) ?? [], pendingStop);
          if (owner && independentSurface(this.ctx, agent, owner, [], true, kernel)) continue;
        }
        if (pendingStop) throw new Error('Affected by pending memory stop');
        this.assertChatAllowed(agent);
      }
      catch { agent.cancel({ kind: 'hook', reason: 'Memory admission blocked' }, { keepInbox: true }); }
    }
  };
  assertAllowed(): void {
    if (!this.ready || this.stopped || !this.kernel || this.kernel.blocked) throw new Error('Memory admission blocked');
    this.kernel.assertReadable();
    this.kernel.assertOwnership();
  }
  /** Compute the catalog once per assembly. The live guard rechecks the exact call. */
  toolFilterDuringCleanup(agent: Agent): ((name: string) => boolean) | undefined {
    const kernel = this.kernel;
    if (!this.ready || this.stopped || !kernel || kernel.frozen || kernel.stopped || this.archivedChildren.has(agent)) return () => false;
    if (!kernel.blocked && !kernel.snapshot.forgotten.size) return;
    if (this.agents.get(agent.session.id) !== agent) return () => false;
    kernel.assertOwnership();
    const id = agent.session.id, proof = this.chatSteps.get(agent);
    const owner = independentMemoryScope(this.ctx, agent, kernel, this.presetPrefix,
      this.seen.get(id) ?? [], undefined, proof?.nextSeq, undefined, 'catalog')?.owner;
    const workspace = !!owner && independentSurface(this.ctx, agent, owner, [], true, kernel);
    const child = workspaceChildOf(agent);
    const reviewed = !kernel.blocked;
    const member = cleanMember(kernel, agent, this.seen.get(id) ?? []);
    return name => {
      if (child) return workspace && allowsWorkspaceChildTool(agent, name);
      if (reviewed && reviewedAfterCleanup.has(name)) return true;
      if (this.recoveredTool(agent, name)) return true;
      if (member) return cleanMemberTool(agent, name, member.localOnly);
      if (workspace && (name === 'bot_delegate' || name === 'bot_message') && typeof agent.ctx.tools.get === 'function' &&
          ownsWorkerCapability(agent, name)) return true;
      if (name === 'list_agents') return workspace && ownsNativeTool(agent, name) && canListWorkspace(kernel, agent);
      return workspace && (name === 'subagent' ? ownsNativeTool(agent, name) : ownsWorkspaceTool(agent, name));
    };
  }
  offersToolDuringCleanup(agent: Agent, name: string): boolean {
    return this.toolFilterDuringCleanup(agent)?.(name) ?? true;
  }
  offersWorkspaceSubagent(agent: Agent): boolean {
    const kernel = this.kernel;
    return !!kernel && this.ready && !this.stopped && !kernel.frozen && !kernel.stopped &&
      this.agents.get(agent.session.id) === agent && !!boundMemoryOwner(this.ctx, agent, kernel, this.presetPrefix) &&
      this.offersToolDuringCleanup(agent, 'subagent');
  }
  /** The cleanup barrier is global. Only describe a queued main as blocked
   * when that session itself lacks a valid independent history. This hint
   * never supplies a proof to the native step or tool guards. */
  hasBlockedInput(sessionId: string): boolean {
    const agent = this.agents.get(sessionId);
    if (!agent || !this.kernel?.blocked ||
        ![...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(m => m.source.kind === 'user')) return false;
    try { return this.isStoppedChat(agent); } catch { return true; }
  }
  isStoppedChat(agent: Agent): boolean {
    return !!this.kernel?.blocked && !this.memoryFilterDuringCleanup(agent);
  }
  memoryFilterDuringCleanup(agent: Agent): ((versionId: string) => boolean) | undefined {
    const kernel = this.kernel;
    // Rendering may precede admission, or run again after step/start. Never mark
    // an unrelated version as read just because the Host requested a preview.
    if (!kernel?.blocked || !this.ready || this.stopped || kernel.frozen || kernel.stopped ||
        hasGroupParent(agent) || this.archivedChildren.has(agent) || this.agents.get(agent.session.id) !== agent) return;
    kernel.assertOwnership(); kernel.assertReadable();
    const scope = independentMemoryScope(this.ctx, agent, kernel, this.presetPrefix,
      this.seen.get(agent.session.id) ?? [], undefined, this.chatSteps.get(agent)?.nextSeq);
    if (scope && independentSurface(this.ctx, agent, scope.owner, [], true, kernel)) return scope.include;
  }
  private cleanChatOwner(agent: Agent, kernel: MemoryKernel) {
    if (!this.ready || this.stopped || this.agents.get(agent.session.id) !== agent || this.seen.get(agent.session.id)?.length) return;
    kernel.assertOwnership(); kernel.assertReadable();
    const owner = stoppedChatOwner(this.ctx, agent, kernel, this.presetPrefix);
    if (owner && onlyStoppedPrivateCleanups(kernel, owner.botId)) return owner;
  }
  private assertChatAllowed(agent: Agent): void {
    if (!this.ready || this.stopped || this.agents.get(agent.session.id) !== agent || this.archivedChildren.has(agent) ||
        (workspaceChildOf(agent) && !workspaceChildIsLive(agent))) throw new Error('Memory admission blocked');
    const kernel = this.kernel, proof = this.chatSteps.get(agent);
    if (kernel?.contextsRecovered) kernel.assertSessionContext(agent.session);
    if (kernel?.blocked && proof?.epoch === kernel.epoch) {
      kernel.assertReadable(); kernel.assertOwnership();
      if (isMemberStep(proof) && cleanMember(kernel, agent, this.seen.get(agent.session.id) ?? [])) return;
      if (proof.scoped && liveExchangeSource(kernel, agent.session.id) && getScopedCollaborationBinding(agent)?.agent === agent) return;
      const owner = proof.workspace
        ? independentMemoryOwner(this.ctx, agent, kernel, this.presetPrefix, this.seen.get(agent.session.id) ?? [], undefined, proof.nextSeq)
        : this.cleanChatOwner(agent, kernel);
      if (owner?.botId === proof.owner.botId && owner.botCreatedAt === proof.owner.botCreatedAt) return;
    }
    this.assertAllowed();
  }
  observed(sessionId: string, versionIds: string[]): void {
    this.seen.set(sessionId, [...new Set([...(this.seen.get(sessionId) ?? []), ...versionIds])]);
  }
  /** Recheck the live authorization after waiting on the Bot store queue and
   * after recording the exact read, before any tool result reaches the model. */
  groupReadScope(agent: Agent) {
    const kernel = this.kernel;
    if (!kernel?.blocked) return;
    const proof = this.chatSteps.get(agent) ?? this.nativeSteps.get(agent);
    if (!this.ready || this.stopped || this.agents.get(agent.session.id) !== agent || !proof ||
        !isMemberStep(proof) || proof.epoch !== kernel.epoch) throw new Error(MEMORY_TOOL_BLOCKED);
    kernel.assertOwnership();
    const member = cleanMember(kernel, agent, this.seen.get(agent.session.id) ?? []);
    if (!member || !isDeepStrictEqual(member.owner, proof.owner)) throw new Error(MEMORY_TOOL_BLOCKED);
    return independentGroupReads(kernel, member.cleanup, member.owner);
  }
  async recordRead(sessionId: string, versionIds: string[]): Promise<void> {
    if (!this.kernel) throw new Error('Memory lineage unavailable');
    await new MemoryLineage(this.kernel).record(sessionId, versionIds); this.observed(sessionId, versionIds);
  }
  /** Retained across preset/Host teardown, except for an explicitly abandoned blank Bot selection. */
  protect(agent: Agent): void {
    const id = agent.session.id;
    if (this.agents.get(id) === agent) return;
    this.agents.set(id, agent);
    const admission = this;
    const dispose = agent.ctx.effect(() => {
      const inbox = preserveInbox(agent, () => {
        try { admission.assertChatAllowed(agent); return false; } catch { return true; }
      });
      // Refresh only when a human input remains queued at idle, or that
      // queue drains. Restored inboxes may already have entries at attachment.
      let queued = false;
      const refreshQueue = () => {
        if (admission.stopped || admission.kernel?.stopped) return;
        const pending = !!admission.kernel?.blocked && !agent.session.header.parentSession &&
          [...agent.inbox.nextStep, ...agent.inbox.nextTurn].some(m => m.source.kind === 'user');
        if (pending === queued) return;
        queued = pending;
        admission.ctx.get('dshBots')?.invalidate?.();
      };
      refreshQueue();
      const offIdle = agent.ctx.on('agent/status', ({ status }) => { if (status === 'idle') refreshQueue(); });
      const offDiscard = agent.ctx.on('agent/inbox/discarded', refreshQueue);
      const offStep = agent.ctx.on('agent/pre-step', async (payload, next) => {
        // A retained native Agent does not switch to the next plugin's
        // storage or grants. Leave its claim queued for the original session.
        if (payload.agent === agent && (admission.stopped || admission.kernel?.stopped)) {
          inbox.restore(payload.messages);
          throw new Error(BOT_NOT_ATTACHED);
        }
        if (payload.agent === agent && admission.kernel?.settlingStop) await admission.kernel.settlingStop;
        if (payload.agent === agent && admission.kernel) {
          const writing = waitWorkspaceChildNotices(admission.kernel, agent);
          if (writing) await writing;
        }
        const decision = await next();
        if (payload.agent !== agent) return decision;
        if (admission.kernel?.settlingStop) await admission.kernel.settlingStop;
        admission.chatSteps.delete(agent);
        admission.nativeSteps.delete(agent);
        const audit = admission.audits.get(id);
        if (audit && payload.messages.length === 1 && payload.messages[0]?.id === audit.inputId) {
          audit.admitted = true; return decision;
        }
        try {
          const kernel = admission.kernel;
          // A first-contact display has no model step or tools. Only let the
          // authenticated projection create the native head. Keep its empty
          // read lineage so the next human turn can verify the complete history.
          if (kernel && admission.ready && !admission.stopped && !kernel.stopped && !kernel.frozen &&
              decision.kind === 'enter' && admission.agents.get(id) === agent &&
              pendingDisplayHead(agent, decision.messages) && boundMemoryOwner(admission.ctx, agent, kernel, admission.presetPrefix)) {
            await admission.recordRead(id, []);
            if (!pendingDisplayHead(agent, decision.messages)) throw new Error('Display projection expired');
            return decision;
          }
          if (kernel?.snapshot.forgotten.size && decision.kind === 'enter') {
            const independent = independentMemoryOwner(admission.ctx, agent, kernel, admission.presetPrefix, admission.seen.get(id) ?? []);
            let proof = independent && beginWorkspaceStep(admission.ctx, agent, kernel, independent, decision.messages, payload.turn, payload.step);
            // A prompt preview can observe pinned facts before the first model
            // request. Persist those dependencies before checking the member's
            // first step. The same version and cleanup checks still apply.
            if (!proof && hasGroupParent(agent) && kernel.isFreshAfterRecovery(agent.session)) {
              const observed = admission.seen.get(id) ?? [];
              if (observed.length) {
                const recorded = new Set(new MemoryLineage(kernel).seen(id));
                if (observed.some(version => !recorded.has(version))) await admission.recordRead(id, observed);
              }
            }
            proof ??= beginMemberStep(kernel, agent, admission.seen.get(id) ?? [], decision.messages, payload.turn, payload.step);
            if (!proof && kernel.blocked && liveExchangeSource(kernel, id)) {
              const binding = getScopedCollaborationBinding(agent);
              const inputs = decision.messages.filter(m => !isNativeAmbientMessage(m) && !isWorkingDirectoryNotice(agent, m));
              if (binding?.agent === agent && !agent.session.header.isSeeded && inputs.length === 1 && inputs[0] &&
                  !agent.session.snapshotEvents().some(e => e.surfaceOp || e.type === 'step/start') &&
                  await isScopedCollaborationInput(agent, inputs[0])) {
                proof = { owner: binding.bot, scoped: true, epoch: kernel.epoch, nextSeq: agent.session.seq,
                  turn: payload.turn, step: payload.step, inputs: new Map([[inputs[0].id, inputs[0]]]) };
              }
            }
            if (!proof && kernel.blocked) {
              const owner = admission.cleanChatOwner(agent, kernel);
              proof = owner && beginStoppedChat(admission.ctx, agent, kernel, owner, decision.messages, payload.turn, payload.step);
            }
            if (proof) admission.chatSteps.set(agent, proof);
          }
          admission.assertChatAllowed(agent);
        } catch {
          inbox.restore(payload.messages);
          return { kind: 'reject' as const, reason: 'Memory admission blocked' };
        }
        return decision;
      });
      const offStream = agent.ctx.on('llm/stream', async function* (options, next) {
        // The Host can deliver another live session's waterfall through this
        // context as well. Its own guards and the global final admission apply.
        if (options.sessionId && options.sessionId !== id) { yield* next(); return; }
        if (admission.auditRequest(options) || displayOnlyRequest(agent, options)) {
          yield { type: 'finish', reason: { kind: 'stop' } }; return;
        }
        if (options.sessionId === id) admission.assertChatAllowed(agent); else admission.assertAllowed();
        yield* next();
      });
      const offTools = agent.ctx.tools.guard(exec => {
        try { admission.assertToolAllowed(exec); } catch (error) {
          if (error instanceof RetainedHistoryToolError && admission.restrictsHistory)
            return en.tools['bot_supergroup.retainedHistoryToolRestriction'];
          // A model may remember an older, broader schema. Do not authorize a
          // lookup or suggest that an unsent question is pending cleanup.
          const action = (exec.arguments as { action?: unknown } | undefined)?.action;
          if (exec.agent === agent && exec.name === 'bot_message' && !exec.parent &&
              (action === 'query' || action === 'result') && admission.kernel?.blocked && admission.chatSteps.get(agent)?.workspace) {
            const last = agent.session.snapshotEvents().findLast(e => e.type === 'user/message' && e.data.source.kind === 'user');
            const chinese = last?.type === 'user/message' && last.data.content.some(b => b.type === 'text' && /\p{Script=Han}/u.test(b.text));
            return (chinese ? zh : en).tools['bot_message.scopedStatusUnavailable'];
          }
          return MEMORY_TOOL_BLOCKED;
        }
      });
      // Tool guards are synchronous. Let a call arriving during the durable
      // write reach them once the new projection and its barrier agree.
      const offPrepare = agent.ctx.on('tools/pre-execute', async (exec, next) => {
        if (exec.agent === agent && admission.kernel?.settlingStop) await admission.kernel.settlingStop;
        return next();
      }, { prepend: true });
      return () => {
        offStep(); offStream(); offTools(); offPrepare(); offIdle(); offDiscard(); inbox.dispose();
        if (admission.agents.get(id) === agent) {
          admission.agents.delete(id);
          admission.seen.delete(id);
        }
        admission.releaseGuards.delete(agent);
        admission.chatSteps.delete(agent);
      };
    }, 'dsh-bot: retained memory guard');
    this.releaseGuards.set(agent, dispose);
  }
  /** The preset owner invokes this only after a real blank-mode exit: no turn, input, or tool result. */
  async releaseBlank(agent: Agent): Promise<void> {
    const dispose = this.releaseGuards.get(agent);
    if (dispose && this.kernel && this.isIndependentRoot(agent, this.kernel)) await dispose();
  }
  private isIndependentRoot(agent: Agent, kernel: MemoryKernel): boolean {
    const { id, header } = agent.session;
    const preset = this.ctx.get('agentPresets')?.composedPreset(agent.ctx);
    if (!this.ready || this.stopped || this.ctx.get('agents')?.get(id) !== agent ||
        (preset !== 'standard' && preset !== 'minimal') || preset.startsWith(this.presetPrefix) ||
        (header.agentPreset !== 'standard' && header.agentPreset !== 'minimal') ||
        header.id !== id || header.isSeeded !== false || header.parentSession || header.origin || header.delegationDepth)
      return false;
    kernel.assertReadable(); kernel.assertOwnership();
    // A Bot main binding survives its deletion. Reads (even empty receipts), labels and cleanup
    // inventories can also survive a preset switch or a Host restart.
    const mains = this.ctx.get('dshBots')?.mainSessions;
    if (!mains || mains.boundSessionIds().includes(id) || this.seen.get(id)?.length || kernel.domain.table('flow_sessions').get(id))
      return false;
    for (const [, r] of kernel.domain.table('receipts').entries()) if (r.state === 'read' && r.sessionId === id) return false;
    for (const [, j] of kernel.domain.table('forget_jobs').entries()) if (j.sessionIds.includes(id) || j.blockedHeads?.includes(id)) return false;
    for (const [, b] of kernel.domain.table('barriers').entries())
      if (b.affectedSessionIds.includes(id) || (b.scope === 'shared' && b.state !== 'verified')) return false;
    return true;
  }
  private matchesRequest(agent: Agent, options: GenerateOptions, epoch: number, dispatch = false): boolean {
    if (timelineRequest(options)) return this.timeline.matches(agent, options, epoch, dispatch);
    if (options.purpose !== undefined) return matchesNativeAuxiliary(agent, options, dispatch);
    return matchesNativeSurface(agent, options);
  }
  private assertSurface(agent: Agent, options: GenerateOptions, dispatch = false): void {
    const kernel = this.kernel;
    if (kernel?.snapshot.forgotten.size && !this.matchesRequest(agent, options, kernel.epoch, dispatch))
      throw new Error('Stale memory request epoch or surface');
    // Only the loop drives the chat step. A verified background report may
    // finish after the step and cannot create a tool grant or a checkpoint.
    const proof = this.chatSteps.get(agent);
    if (options.purpose === undefined && proof && kernel?.blocked && !matchesStoppedStep(agent, proof))
      throw new Error('Stale memory request epoch or surface');
  }
  private async *stream(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>,
    capturedEpoch: number | undefined): AsyncIterable<StreamChunk> {
    if (this.replay.resume(options)) { yield* next(); return; }
    const owner = options.sessionId && this.agents.get(options.sessionId);
    if (owner && timelineRequest(options)) {
      let admitted = false;
      const source = this.authorizedStream(options, () => { admitted = true; return next(); }, capturedEpoch);
      yield* observeReport(owner, options.signal, source, () => admitted);
      return;
    }
    yield* this.authorizedStream(options, next, capturedEpoch);
  }
  private async *authorizedStream(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>,
    capturedEpoch: number | undefined): AsyncIterable<StreamChunk> {
    if (this.auditRequest(options)) { yield { type: 'finish', reason: { kind: 'stop' } }; return; }
    const agent = options.sessionId ? this.agents.get(options.sessionId) : undefined;
    if (agent && displayOnlyRequest(agent, options)) {
      yield { type: 'finish', reason: { kind: 'stop' } }; return;
    }
    if (!agent) {
      const kernel = this.kernel;
      if (kernel?.snapshot.forgotten.size) {
        const live = options.sessionId ? this.ctx.get('agents')?.get(options.sessionId) : undefined;
        if (capturedEpoch === kernel.epoch && live && live.session.id === options.sessionId &&
            this.isIndependentRoot(live, kernel) && (!kernel.blocked || onlyStoppedPrivateCleanups(kernel)) &&
            this.matchesRequest(live, options, kernel.epoch, true)) {
          this.timeline.admitted(live, options, kernel.epoch, live.session.seq - 1);
          yield* next(); return;
        }
        this.denied++;
        throw new Error('Memory admission blocked: request ownership unknown after cleanup');
      }
      let preset: string | undefined, presetKnown = false;
      try {
        const live = options.sessionId ? this.ctx.get('agents')?.get(options.sessionId) : undefined;
        preset = live && this.ctx.get('agentPresets')?.composedPreset(live.ctx);
        presetKnown = true;
      } catch {
        // Ownership stays unknown; the gate below still applies.
      }
      if (this.startupFailed && presetKnown && !preset?.startsWith(this.presetPrefix)) {
        yield* next(); return;
      }
      // During startup, unknown ownership, a pending cleanup or shutdown, block the whole runtime.
      try { this.assertAllowed(); } catch (error) { this.denied++; throw error; }
      if (preset?.startsWith(this.presetPrefix)) { this.denied++; throw new Error(BOT_NOT_ATTACHED); }
      yield* next(); return;
    }
    const kernel = this.kernel;
    if (!kernel) throw new Error('Memory admission is not ready');
    // Timeline can enqueue its report while the originating loop call waits
    // for its read receipt. Validate it in FIFO order under the same kernel.
    const contextSeq = agent.session.seq - 1;
    if (!timelineRequest(options)) this.assertSurface(agent, options);
    this.assertDerivedSources(agent.session.id);
    const epoch = capturedEpoch, id = randomUUID();
    if (epoch === undefined) throw new Error('Memory request predates readiness');
    let finish!: () => void;
    const done = new Promise<void>(resolve => { finish = resolve; });
    try {
      await kernel.serial(async () => {
        this.assertChatAllowed(agent); this.assertSurface(agent, options); this.assertDerivedSources(agent.session.id);
        if (epoch !== kernel.epoch) throw new Error('Stale memory request epoch');
        // Every managed request records its actual context dependencies before dispatch.
        await kernel.domain.table('receipts').put(id, { id, epoch, sessionId: agent.session.id,
          versionIds: [...new Set([...new MemoryLineage(kernel).seen(agent.session.id), ...(this.seen.get(agent.session.id) ?? [])])], state: 'read' });
        const proof = this.chatSteps.get(agent);
        if (options.purpose === undefined && !proof && !kernel.blocked && matchesNativeSurface(agent, options)) {
          const owner = getBotBinding(agent) ?? workspaceChildOf(agent)?.owner;
          const tail = owner && agent.session.snapshotEvents().findLast(e => e.type === 'step/start' || e.type === 'step/end' || e.type === 'turn/end');
          if (owner && tail?.type === 'step/start') this.nativeSteps.set(agent, {
            owner, epoch: kernel.epoch, nextSeq: agent.session.seq, turn: tail.data.turn, step: tail.data.step, inputs: new Map(), workspace: true,
          });
        }
        if (options.purpose === undefined && proof && kernel.blocked) await kernel.domain.table('chat_checkpoints').put(agent.session.id, {
          owner: proof.owner, epoch: proof.epoch, createdAt: agent.session.header.createdAt,
          nextSeq: agent.session.seq, turn: proof.turn, step: proof.step });
        this.assertChatAllowed(agent);
        this.leases.set(id, { agent, done, finish });
      });
      this.assertChatAllowed(agent); this.assertDerivedSources(agent.session.id);
      if (epoch !== kernel.epoch) throw new Error('Stale memory request epoch');
      this.assertSurface(agent, options, true);
      if (kernel.snapshot.forgotten.size) this.timeline.admitted(agent, options, epoch, contextSeq);
      yield* this.replay.admitted(options, agent, () => {
        options.signal?.throwIfAborted();
        if (!this.leases.has(id) || kernel !== this.kernel || epoch !== kernel.epoch)
          throw new Error('Stale memory request epoch');
        this.assertChatAllowed(agent); this.assertDerivedSources(agent.session.id);
        // Auxiliary records were consumed once, on the original request.
        if (options.purpose === undefined) this.assertSurface(agent, options);
      }, next);
    } catch (error) { this.denied++; throw error; }
    finally { this.leases.delete(id); finish(); }
  }
  async close(): Promise<void> {
    this.startupFailed = false;
    this.stopped = true; this.changed();
    if (this.kernel) this.kernel.listeners.delete(this.changed);
    await Promise.all([...this.leases.values()].map(l => l.done));
  }
}
