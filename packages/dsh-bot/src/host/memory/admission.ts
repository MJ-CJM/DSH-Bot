import { consolidationReadable } from './consolidation-source.js';
import { MemoryLineage } from '../data-flow/lineage.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { isAgentLoopRequest, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { preserveInbox } from './preserve-inbox.js';
import { removalNotice } from './history.js';
import type { MemoryKernel } from './op-log.js';
import { beginStoppedChat, matchesStoppedStep, stoppedChatOwner, type StoppedChatStep } from './stopped-chat.js';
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
  private readonly releaseGuards = new WeakMap<Agent, () => Promise<void>>();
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
  assertToolAllowed(exec: { agent?: Agent; callId: string; name: string }): void {
    if (this.stopped || !this.ready) throw new Error('Memory admission stopped');
    this.kernel?.assertOwnership();
    if (exec.agent && exec.name === 'mcp__bot_memory_graph__read_graph' && this.cleanupReads.get(exec.callId) === exec.agent) return;
    this.assertAllowed();
    if (exec.agent) this.assertDerivedSources(exec.agent.session.id);
    // Raw events are intentionally retained. After forgetting, unreviewed readers and side-effect tools stay closed.
    if (this.kernel?.snapshot.forgotten.size && !['bot_memory_save', 'bot_memory_search', 'bot_memory_list', 'bot_memory_forget',
      'bot_group_recall',
      'mcp__bot_memory_graph__read_graph', 'mcp__bot_memory_graph__search_nodes',
      'mcp__bot_memory_graph__open_nodes'].includes(exec.name)) throw new Error('Raw history access is restricted after memory cleanup');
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
  }
  start(kernel: MemoryKernel): void {
    this.kernel = kernel; this.startupFailed = false; this.ready = true;
    kernel.listeners.add(this.changed);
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
  private changed = () => {
    for (const agent of this.agents.values()) {
      try { this.assertDerivedSources(agent.session.id); } catch { agent.cancel({ kind: 'hook', reason: 'Derived memory source changed' }, { keepInbox: true }); }
    }
    if (!this.kernel?.blocked && !this.stopped) return;
    // No whenIdle here: forget can be called from the very turn being cancelled.
    for (const agent of this.agents.values()) {
      try { this.assertChatAllowed(agent); }
      catch { agent.cancel({ kind: 'hook', reason: 'Memory admission blocked' }, { keepInbox: true }); }
    }
  };
  assertAllowed(): void {
    if (!this.ready || this.stopped || !this.kernel || this.kernel.blocked) throw new Error('Memory admission blocked');
    this.kernel.assertReadable();
    this.kernel.assertOwnership();
  }
  isStoppedChat(agent: Agent): boolean {
    const kernel = this.kernel;
    // The native loop can render the prompt before pre-step. Never project a
    // memory into a potential text-only request, even on its first attempt.
    return !!kernel?.blocked && !this.audits.has(agent.session.id) && !!this.cleanChatOwner(agent, kernel);
  }
  private cleanChatOwner(agent: Agent, kernel: MemoryKernel) {
    if (!this.ready || this.stopped || this.agents.get(agent.session.id) !== agent || this.seen.get(agent.session.id)?.length) return;
    kernel.assertOwnership(); kernel.assertReadable();
    const owner = stoppedChatOwner(this.ctx, agent, kernel, this.presetPrefix);
    if (owner && onlyStoppedPrivateCleanups(kernel, owner.botId)) return owner;
  }
  private assertChatAllowed(agent: Agent): void {
    const kernel = this.kernel, proof = this.chatSteps.get(agent);
    if (kernel?.blocked && proof?.epoch === kernel.epoch) {
      const owner = this.cleanChatOwner(agent, kernel);
      if (owner?.botId === proof.owner.botId && owner.botCreatedAt === proof.owner.botCreatedAt) return;
    }
    this.assertAllowed();
  }
  observed(sessionId: string, versionIds: string[]): void {
    this.seen.set(sessionId, [...new Set([...(this.seen.get(sessionId) ?? []), ...versionIds])]);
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
      const offStep = agent.ctx.on('agent/pre-step', async (payload, next) => {
        const decision = await next();
        if (payload.agent !== agent) return decision;
        admission.chatSteps.delete(agent);
        const audit = admission.audits.get(id);
        if (audit && payload.messages.length === 1 && payload.messages[0]?.id === audit.inputId) {
          audit.admitted = true; return decision;
        }
        try {
          const kernel = admission.kernel;
          if (kernel?.blocked && decision.kind === 'enter') {
            const owner = admission.cleanChatOwner(agent, kernel);
            const proof = owner && beginStoppedChat(admission.ctx, agent, kernel, owner, decision.messages, payload.turn, payload.step);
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
        if (admission.auditRequest(options)) { yield { type: 'finish', reason: { kind: 'stop' } }; return; }
        if (options.sessionId === id) admission.assertChatAllowed(agent); else admission.assertAllowed();
        yield* next();
      });
      const offTools = agent.ctx.tools.guard(exec => {
        try { admission.assertToolAllowed(exec); } catch { return 'Memory cleanup pending; tool access blocked'; }
      });
      return () => {
        offStep(); offStream(); offTools(); inbox.dispose();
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
  private assertSurface(agent: Agent, options: GenerateOptions): void {
    if (this.kernel?.snapshot.forgotten.size && !matchesNativeSurface(agent, options)) throw new Error('Stale memory request epoch or surface');
    const proof = this.chatSteps.get(agent);
    if (proof && this.kernel?.blocked && !matchesStoppedStep(agent, proof)) throw new Error('Stale memory request epoch or surface');
  }
  private async *stream(options: GenerateOptions, next: () => AsyncIterable<StreamChunk>,
    capturedEpoch: number | undefined): AsyncIterable<StreamChunk> {
    if (this.auditRequest(options)) { yield { type: 'finish', reason: { kind: 'stop' } }; return; }
    const agent = options.sessionId ? this.agents.get(options.sessionId) : undefined;
    if (!agent) {
      const kernel = this.kernel;
      if (kernel?.snapshot.forgotten.size) {
        const live = options.sessionId ? this.ctx.get('agents')?.get(options.sessionId) : undefined;
        if (capturedEpoch === kernel.epoch && live && live.session.id === options.sessionId &&
            matchesNativeSurface(live, options) && this.isIndependentRoot(live, kernel) &&
            (!kernel.blocked || onlyStoppedPrivateCleanups(kernel))) {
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
      if (this.startupFailed && !this.stopped && presetKnown && !preset?.startsWith(this.presetPrefix)) {
        yield* next(); return;
      }
      // During startup, unknown ownership, a pending cleanup or shutdown, block the whole runtime.
      try { this.assertAllowed(); } catch (error) { this.denied++; throw error; }
      if (preset?.startsWith(this.presetPrefix)) { this.denied++; throw new Error(BOT_NOT_ATTACHED); }
      yield* next(); return;
    }
    const kernel = this.kernel;
    if (!kernel) throw new Error('Memory admission is not ready');
    this.assertSurface(agent, options); this.assertDerivedSources(agent.session.id);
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
        if (proof && kernel.blocked) await kernel.domain.table('chat_checkpoints').put(agent.session.id, {
          owner: proof.owner, epoch: proof.epoch, createdAt: agent.session.header.createdAt,
          nextSeq: agent.session.seq, turn: proof.turn, step: proof.step });
        this.assertChatAllowed(agent);
        this.leases.set(id, { agent, done, finish });
      });
      this.assertChatAllowed(agent); this.assertSurface(agent, options); this.assertDerivedSources(agent.session.id);
      if (epoch !== kernel.epoch) throw new Error('Stale memory request epoch');
      yield* next();
    } catch (error) { this.denied++; throw error; }
    finally { this.leases.delete(id); finish(); }
  }
  async close(): Promise<void> {
    this.stopped = true; this.changed();
    if (this.kernel) this.kernel.listeners.delete(this.changed);
    await Promise.all([...this.leases.values()].map(l => l.done));
  }
}
