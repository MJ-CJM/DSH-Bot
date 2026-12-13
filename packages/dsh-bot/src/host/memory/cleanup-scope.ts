import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolCallBlock, UserMessage } from '@deepseek-ai/dsh-llm';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { isDeepStrictEqual } from 'node:util';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { historicalDisplay, isolatedWorkerInput, knownExchangeFailure, reviewedHistoryResult } from './historical-exchange.js';
import { reviewedLocalResult } from './historical-local-tools.js';
import type { MessageRecord } from '../../shared/messaging.js';
import type { ForgetJob } from '../../shared/memory-forget.js';
import { workspaceListResult } from '../data-flow/workspace-list.js';
import { isWorkspaceSourceTool, WORKSPACE_CHILD_REQUIRED } from '../data-flow/native-policy.js';
import type { MemoryVersion } from '../../shared/memory-v2.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { hasJobSource, isWorkspaceChildJobNotice, isWorkspaceJobNotice } from '../common/workspace-job-notice.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import { getBotBinding } from '../data-flow/agent-binding.js';
import { allowsWorkspaceChildTool, isWorkspaceChildScopeDenial, workspaceChildInput, workspaceChildIsLive, workspaceChildOf } from '../delegate/workspace-child.js';
import { matchesWorkspaceChildReceipt, workspaceChildCallResult, workspaceChildNameConflict, workspaceChildNotice } from '../delegate/workspace-child-proof.js';
import { historicalGroupPost } from './historical-group-post.js';
import { MainHistory, type HistorySubject } from './history-subject.js';
import type { MemoryKernel } from './op-log.js';

export const MEMORY_TOOL_BLOCKED = 'Memory cleanup pending; tool access blocked';
const memoryDenial = [{ type: 'text', text: `Error: ${MEMORY_TOOL_BLOCKED}` }];
const subagentDenials = [WORKSPACE_CHILD_REQUIRED, 'This Bot can start a fresh reader in its current workspace only', 'Data export blocked: unaudited tool boundary']
  .map(reason => [{ type: 'text', text: `Error: ${reason}` }]);

/** A provider may call a tool from an earlier, broader header. Only the
 * native unexecuted rejection, echoing that exact name and no data, is inert. */
function undeclaredTool(call: SessionEvent<'tool/call'>, result: SessionEvent<'tool/result'>): boolean {
  const { message, error } = result.data;
  return error?.code === 'UNKNOWN_TOOL' && error.name === 'ToolNotFoundError' &&
    message.source?.kind === 'tool' && message.source.callId === call.data.callId &&
    isDeepStrictEqual(message.content, [{ type: 'text', text: `Error: unknown tool "${call.data.name}"` }]);
}

export function boundMemoryOwner(ctx: Context, agent: Agent, kernel: MemoryKernel, prefix: string): BotKey | undefined {
  const owner = getBotBinding(agent), registry = ctx.get('dshBots');
  const { id, header } = agent.session;
  if (owner && !kernel.snapshot.retired.has(JSON.stringify(owner)) && registry?.botSnapshot?.(owner.botId, owner.botCreatedAt) &&
      header.id === id && header.agentPreset === prefix + owner.botId && header.isSeeded === false &&
      ctx.get('agentPresets')?.composedPreset(agent.ctx) === header.agentPreset &&
      registry.mainSessions?.isBoundLiveMain(owner.botId, owner.botCreatedAt, agent)) return owner;
}

function ownInput(ctx: Context, agent: HistorySubject, owner: BotKey, message: UserMessage, historical: boolean, kernel?: MemoryKernel) {
  if (isNativeAmbientMessage(message) || isWorkingDirectoryNotice(agent, message)) return true;
  if (!(agent instanceof MainHistory) && workspaceChildOf(agent)) return workspaceChildInput(agent, message) ||
    (hasJobSource(message) && workspaceChildIsLive(agent) && isWorkspaceChildJobNotice(agent, message));
  if (message.source.kind === 'user' || isWorkspaceJobNotice(agent, message)) return true;
  if (kernel && workspaceChildNotice(kernel, agent, message)) return true;
  if (message.source.kind !== 'dsh-bot-onboarding') return false;
  const state = ctx.get('dshBots')?.onboarding?.inputState(agent, owner, message);
  return state === 'active' || (historical && state === 'settled');
}

/** Older hosts labelled native inbox deliveries as unknown, even when a job
 * completed normally. Reconcile claims against the actual queue and the native
 * log. This never changes the persisted audience or grants export rights. */
function verifiedLegacyInbox(ctx: Context, agent: HistorySubject, owner: BotKey, kernel: MemoryKernel, launchCallId?: string): boolean {
  const queues: Record<'next-step' | 'next-turn', UserMessage[]> = { 'next-step': [], 'next-turn': [] };
  const claimed = new Map<string, UserMessage>();
  const directoryIds = new Map<string, boolean>();
  let activeTurn: number | undefined, awaitingStep = false;
  let directoryClaim: UserMessage[] | undefined, directoryRestored = false;
  let committing: UserMessage[] = [];
  let restored = false, witnessed = false;
  const events = agent.session.snapshotEvents();
  for (const e of events) {
    // A non-fork child receives the prompt at its own native launch. Later
    // messages queued for the parent cannot become inputs to that child.
    if (launchCallId && e.type === 'tool/call' && e.data.name === 'subagent' && e.data.callId === launchCallId) return witnessed;
    if (e.type === 'turn/start') activeTurn = e.data.turn;
    if (e.type === 'turn/start' || e.type === 'step/start' || e.type === 'step/end' || e.type === 'turn/end') {
      if (committing.length) return false;
      // Without a pending stop the old Host actually committed the input.
      // Require the same ordered notice batch in the step that claimed it.
      if (e.type === 'step/start' && activeTurn === e.data.turn)
        committing = directoryClaim?.filter(m => directoryIds.get(m.id)) ?? [];
    }
    if (e.type === 'user/message' && directoryIds.get(e.data.id)) {
      if (e.surfaceOp !== 'append' || !isDeepStrictEqual(committing.shift(), e.data)) return false;
      if (!committing.length) witnessed = true;
    }
    if (e.type === 'turn/start' || e.type === 'step/start' || e.type === 'step/end' || e.surfaceOp) {
      awaitingStep = e.type === 'turn/start' || (e.type === 'step/end' && activeTurn === e.data.turn);
      directoryClaim = undefined;
      directoryRestored = false;
    }
    if (e.type === 'agent/inbox/spliced') {
      const { target, start, inserted, removedCount } = e.data;
      const queue = queues[target];
      if (start < 0 || start > queue.length || (removedCount ?? 0) < 0 || (removedCount ?? 0) > queue.length - start) return false;
      const removed = queue.splice(start, removedCount ?? 0, ...inserted);
      // The 0.3 workspace notice used to narrow an otherwise clean main to
      // unknown. A rejected step instead restores the exact next-step batch.
      const returning = target === 'next-step' && start === 0 && !removed.length && !e.data.outcome &&
        !!directoryClaim && isDeepStrictEqual(directoryClaim, inserted);
      if (returning) {
        directoryRestored = inserted.some(m => directoryIds.get(m.id));
        directoryClaim = undefined;
      } else if (target === 'next-step' && awaitingStep && start === 0 && !queue.length &&
          !e.data.outcome && removed.some(m => directoryIds.has(m.id))) directoryClaim = removed;
      for (const m of removed) {
        if (e.data.outcome === 'canceled') claimed.delete(m.id);
        else if (hasJobSource(m) || m.source.kind === 'dsh-bot-onboarding') claimed.set(m.id, m);
      }
      for (const m of inserted) {
        if (!ownInput(ctx, agent, owner, m, true, kernel)) return false;
        if (m.source.kind === 'working-directory') {
          if (target !== 'next-step' || directoryIds.has(m.id) !== returning) return false;
          // Old 0.2 directory notices were already recognised by rc.31.
          if (!returning) directoryIds.set(m.id, String(events[e.seq - 1]?.type) === 'workspace-root/change');
        }
        const prior = claimed.get(m.id);
        if (prior) {
          if (!isDeepStrictEqual(prior, m)) return false;
          claimed.delete(m.id);
          restored = true;
        }
      }
    }
    if (e.type === 'user/message' && hasJobSource(e.data)) {
      if (!isDeepStrictEqual(claimed.get(e.data.id), e.data) || !isWorkspaceJobNotice(agent, e.data)) return false;
      claimed.delete(e.data.id);
      witnessed = true;
    }
    if (e.type === 'turn/end') {
      if (e.data.reason.kind === 'blocked' && (restored || (directoryRestored && activeTurn === e.data.turn))) witnessed = true;
      activeTurn = undefined;
      awaitingStep = false;
      directoryClaim = undefined;
      directoryRestored = false;
      restored = false;
      claimed.clear();
    }
  }
  return !launchCallId && witnessed && independentSurface(ctx, agent, owner, [], !(agent instanceof MainHistory), kernel);
}

/** Host evidence of a private stop, including the original op when a historical
 * barrier only said "private". The preview's sessionIds are an inventory of
 * possible readers; the positive evidence is the read lineage and blocked heads. */
export function independentMemoryOwner(ctx: Context, agent: Agent, kernel: MemoryKernel, prefix: string,
  observed: readonly string[], prospective?: Pick<ForgetJob, 'id' | 'targets' | 'epoch' | 'revision'>,
  admittedAt: number = agent.session.seq, peer?: BotKey): BotKey | undefined {
  return independentMemoryScope(ctx, agent, kernel, prefix, observed, prospective, admittedAt, peer)?.owner;
}

/** Use the same dependency proof for prospective prompt rows and for actual
 * reads. Never drop an already observed dependency to make a session pass. */
export function independentMemoryScope(ctx: Context, agent: Agent, kernel: MemoryKernel, prefix: string,
  observed: readonly string[], prospective?: Pick<ForgetJob, 'id' | 'targets' | 'epoch' | 'revision'>,
  admittedAt: number = agent.session.seq, peer?: BotKey, purpose: 'admission' | 'catalog' = 'admission') {
  return proveScope(ctx, agent, kernel, prefix, observed, prospective, admittedAt, peer, purpose);
}

/** No live execution rights are derived from a persisted Session. Only the
 * private activity projection may ask for this boolean, never a read lease. */
export function verifiedMainActivity(ctx: Context, session: Agent['session'], owner: BotKey, kernel: MemoryKernel): boolean {
  const registry = ctx.get('dshBots');
  if (registry?.memoryKernel !== kernel || !kernel.blocked || kernel.snapshot.retired.has(JSON.stringify(owner))) return false;
  const history = MainHistory.bound(ctx, session, owner);
  return !!history && !!proveScope(ctx, history, kernel, registry.config.presetIdPrefix, [], undefined,
    session.seq, undefined, 'admission');
}

function proveScope(ctx: Context, agent: HistorySubject, kernel: MemoryKernel, prefix: string, observed: readonly string[],
  prospective: Pick<ForgetJob, 'id' | 'targets' | 'epoch' | 'revision'> | undefined, admittedAt: number,
  peer: BotKey | undefined, purpose: 'admission' | 'catalog') {
  const child = agent instanceof MainHistory ? undefined : workspaceChildOf(agent);
  const root = child?.parent ?? agent;
  const owner = root instanceof MainHistory ? root.owner : boundMemoryOwner(ctx, root, kernel, prefix);
  if (!owner) return;
  // A fresh native child has its own Agent, transcript and tools. Its authority
  // originates in the exact parent call; both transcripts and both sets of
  // dependencies must survive a stop. A parentSession string alone is insufficient.
  if (child && (agent instanceof MainHistory || !workspaceChildIsLive(agent) || !sameBot(owner, child.owner) ||
      !independentSurface(ctx, child.parent, owner, [], true, kernel))) return;
  const id = agent.session.id, domain = kernel.domain;
  const sessions = new Set<string>([root.session.id, id]);
  const rootLabel = domain.table('flow_sessions').get(root.session.id)?.label;
  // DSH describes the tools before pre-step binds the first human input to
  // the private main. Preview that intersection only for a blank conversation
  // or one containing exclusively verified display copies. Never persist it or
  // use it for model context, execution, a child, or an exchange authorization.
  const catalog = purpose === 'catalog' && !child && !agent.session.header.parentSession && !observed.length;
  let recoveredRoot = false;
  const labelled: string[] = [];
  for (const session of sessions) {
    const label = domain.table('flow_sessions').get(session)?.label;
    if (catalog && !label && !domain.table('recall_reads').get(session) &&
        !agent.session.snapshotEvents().some(e => e.surfaceOp || e.type === 'step/start' || e.type === 'request/header')) continue;
    if (!label || label.readers === 'shared' ||
        label.groupCopies?.length || label.grants.length || label.restrictions.some(r => r !== 'no-egress') ||
        domain.table('recall_reads').get(session)) return;
    const known = label.readers.length === 1 && label.readers.every(reader => sameBot(reader, owner));
    if (!known) {
      if (catalog && label.readers.some(reader => sameBot(reader, owner)) && label.originTrust === 'candidate' &&
          !label.sourceVersions.length && !label.restrictions.length && displayHistoryOnly(ctx, agent, owner, kernel)) continue;
      if (session === root.session.id) {
        if (label.readers.length || label.originTrust !== 'candidate' || !label.restrictions.includes('no-egress') ||
            (child && !matchesWorkspaceChildReceipt(kernel, child)) ||
            !verifiedLegacyInbox(ctx, root, owner, kernel, child?.callId)) return;
        recoveredRoot = true;
      } else if (!recoveredRoot || !isDeepStrictEqual(label, rootLabel)) return;
    }
    labelled.push(...label.sourceVersions);
  }
  // A directed exchange must be independent for both participants at the same epoch.
  const owners = new Set([owner.botId]);
  if (peer) owners.add(peer.botId);
  const cleanup = independentPrivateCleanups(kernel, owners, sessions, prospective);
  if (!cleanup) return;
  const { targets, versions } = cleanup;
  const reads = domain.table('receipts');
  const checked = new Set<string>(), visiting = new Set<string>();
  const independent = (versionId: string): boolean => {
    if (checked.has(versionId)) return true;
    const v = versions.get(versionId);
    if (!v || targets.has(v.memoryId) || visiting.has(versionId) || v.scope !== 'private' ||
        !sameBot(v.ownerBotKey, owner) || v.labels.grants.length || v.labels.groupCopies?.length ||
        v.labels.restrictions.some(r => r !== 'no-egress')) return false;
    visiting.add(versionId);
    const parents = [...v.labels.sourceVersions, ...(v.consolidation?.sourceIds ?? [])];
    for (const ref of v.sourceRefs) {
      if (ref.sessionId && !sessions.has(ref.sessionId)) return false;
      if (ref.parentVersionId) parents.push(ref.parentVersionId);
      if (ref.entryReceiptId) {
        const receipt = reads.get(ref.entryReceiptId);
        if (receipt?.state !== 'read' || !sessions.has(receipt.sessionId)) return false;
        parents.push(...receipt.versionIds);
      }
    }
    if (!parents.every(independent)) return false;
    visiting.delete(versionId); checked.add(versionId); return true;
  };
  const readSessions = new Set<string>();
  for (const [, receipt] of reads.entries()) if (sessions.has(receipt.sessionId)) {
    if (receipt.state !== 'read' || receipt.epoch > kernel.epoch || !receipt.versionIds.every(independent)) return;
    readSessions.add(receipt.sessionId);
  }
  if (child && !readSessions.has(child.parent.session.id)) return;
  if (!readSessions.has(id) && agent.session.snapshotEvents().some(event => event.seq < admittedAt &&
      (event.surfaceOp || event.type === 'step/start' || event.type === 'request/header'))) return;
  if (!labelled.every(independent) || !observed.every(independent)) return;
  for (const [flowId, flow] of domain.table('flows').entries()) {
    const envelope = flow.envelope;
    if (!envelope) continue;
    const { binding } = envelope;
    const addressed = binding.target.kind === 'bot' && sameBot(binding.target.bot, owner);
    const fromSession = binding.sourceRefs.some(ref => ref.sessionId && sessions.has(ref.sessionId));
    if (!addressed && !fromSession) continue;
    if (flow.state === 'cancelled') continue;
    if (fromSession && !addressed && flow.id === flowId && envelope.label.groupCopies?.length &&
        historicalGroupPost(ctx, kernel, owner, sessions, flow, versions, independent)) continue;
    // A guest result carries the guest's real memory lineage to the relay
    // worker. Keep checking all reads by the private session independently.
    if (addressed && envelope.outlet === 'group-result' &&
        (binding.sourceVersions.length || envelope.label.sourceVersions.length || binding.sourceRefs.length)) {
      // A completed delivery remains historical evidence after another unrelated
      // stop. This grants no readback or dispatch authority for the old epoch.
      if (fromSession || flow.id !== flowId || binding.userScope !== kernel.scope.scope.id ||
          (flow.state === 'delivered' ? binding.epoch > kernel.epoch : binding.epoch !== kernel.epoch) ||
          envelope.label.groupCopies?.length || envelope.label.grants.length ||
          !isDeepStrictEqual(envelope.label.restrictions, ['no-egress']) ||
          !isDeepStrictEqual(binding.sourceVersions, envelope.label.sourceVersions) ||
          !binding.sourceVersions.every(id => {
            const version = versions.get(id);
            return version && !targets.has(version.memoryId);
          }) ||
          !isDeepStrictEqual(binding.sourceRefs, binding.sourceVersions.flatMap(id => versions.get(id)?.sourceRefs ?? [])) ||
          (flow.grantUse && (!kernel.snapshot.grantUses.has(flow.grantUse) || domain.table('ops').get(flow.id)?.grantUse !== flow.grantUse)) ||
          !ctx.get('dshBotGroups')?.isWorkerRelayResult?.(flow, owner, sessions)) return;
      continue;
    }
    // A group child is addressed by Bot identity, but its published context is not input to the private main.
    if (addressed && envelope.outlet === 'group-input' && sameBot(binding.bot, owner) &&
        !flow.grantUse && !binding.sourceRefs.length && !binding.sourceVersions.length && !envelope.label.sourceVersions.length &&
        !envelope.label.grants.length && isDeepStrictEqual(envelope.label.restrictions, ['no-egress']) &&
        binding.userScope === kernel.scope.scope.id && binding.epoch <= kernel.epoch) {
      const [source, call, extra] = binding.invocation.split('/');
      if (source && call && extra === undefined && !sessions.has(source) &&
          ctx.get('dshBotGroups')?.isWorkerInput?.(flow.id, source, call, owner, sessions)) continue;
    }
    if (flow.state === 'unknown' && !flow.grantUse && isolatedWorkerInput(kernel, owner, sessions, envelope)) continue;
    if (flow.state === 'unknown' || envelope.label.grants.length || envelope.label.groupCopies?.length ||
        envelope.label.restrictions.some(r => r !== 'no-egress') || !binding.sourceVersions.every(independent) ||
        !envelope.label.sourceVersions.every(independent) || binding.sourceRefs.some(ref =>
          ref.parentVersionId && !independent(ref.parentVersionId))) return;
  }
  return { owner, include: independent };
}

function displayHistoryOnly(ctx: Context, agent: HistorySubject, owner: BotKey, kernel: MemoryKernel): boolean {
  let display = false;
  for (const event of agent.session.snapshotEvents()) {
    // The native loop persists an empty assistant message for our local stop.
    if (event.type === 'assistant/message' && event.data.message.content.length) return false;
    if (event.type === 'tool/call' || event.type === 'tool/result') return false;
    if (event.type !== 'user/message' || isNativeAmbientMessage(event.data)) continue;
    if (!historicalDisplay(ctx, agent, owner, kernel, event)) return false;
    display = true;
  }
  return display;
}

/** A native prompt refresh replaces a single earlier system node during an
 * actual step. It cannot erase a user input, a tool result, or a range of history. */
export function isSystemPromptRefresh(agent: HistorySubject, event: SessionEvent, active?: { turn: number; step: number }): boolean {
  const op = event.surfaceOp;
  if (event.type !== 'system/message' || !active || event.data.turn !== active.turn || event.data.step !== active.step ||
      event.data.message.source.kind !== 'system-prompt' || !op || op === 'append' || op.op !== 'replace' ||
      op.startSeq !== op.endSeq || op.startSeq >= event.seq || event.sourceEventSeqs?.length !== 1 ||
      event.sourceEventSeqs[0] !== op.startSeq) return false;
  const prior = agent.session.eventAt(op.startSeq);
  return prior?.type === 'system/message' && prior.data.message.source.kind === 'system-prompt';
}

/** Match durable results to their native assistant call and source event.
 * No model-supplied call ID, tool result or imported user message establishes
 * session ownership. Ordinary tools still execute through their owning policy. */
export function independentSurface(ctx: Context, agent: HistorySubject, owner: BotKey, inputs: readonly UserMessage[], allowPending = false,
  kernel?: MemoryKernel): boolean {
  if (!inputs.every(m => ownInput(ctx, agent, owner, m, false, kernel))) return false;
  const child = agent instanceof MainHistory ? undefined : workspaceChildOf(agent);
  const workspaceTool = (name: string) => child && !(agent instanceof MainHistory) ? allowsWorkspaceChildTool(agent, name) : isWorkspaceSourceTool(name);
  const displays = new Map<string, MessageRecord>();
  const calls = new Map<string, { block: ToolCallBlock; turn: number; step: number; event?: SessionEvent<'tool/call'> }>();
  let active: { turn: number; step: number } | undefined;
  for (const ev of agent.session.snapshotEvents()) {
    if (ev.type === 'step/start') active = ev.data;
    if (ev.type === 'turn/end' || ev.type === 'step/end') active = undefined;
    if (ev.surfaceOp && ev.surfaceOp !== 'append' && !isSystemPromptRefresh(agent, ev, active)) return false;
    if (ev.type === 'user/message' && !ownInput(ctx, agent, owner, ev.data, true, kernel)) {
      const row = !child && kernel && historicalDisplay(ctx, agent, owner, kernel, ev);
      if (!row) return false;
      displays.set(row.envelope.id, row);
    }
    if (ev.type === 'assistant/message') {
      for (const block of ev.data.message.content) if (block.type === 'tool-call') {
        if (ev.surfaceOp !== 'append' || calls.has(block.id)) return false;
        calls.set(block.id, { block, turn: ev.data.turn, step: ev.data.step });
      }
    } else if (ev.type === 'tool/call') {
      const call = calls.get(ev.data.callId);
      if (!call || call.event || call.turn !== ev.data.turn || call.step !== ev.data.step ||
          call.block.name !== ev.data.name || call.block.arguments !== ev.data.arguments) return false;
      call.event = ev;
    } else if (ev.type === 'tool/result') {
      const call = calls.get(ev.data.message.toolCallId);
      if (!call?.event || call.turn !== ev.data.turn || call.step !== ev.data.step || ev.surfaceOp !== 'append' ||
          ev.sourceEventSeqs?.length !== 1 || ev.sourceEventSeqs[0] !== call.event.seq) return false;
      const result = ev.data.message;
      const only = result.content.length === 1 ? result.content[0] : undefined;
      const knownDenial = result.isError && (undeclaredTool(call.event, ev) || (!child && only?.type === 'text' && knownExchangeFailure(call.block.name, call.block.arguments, only.text)) || isDeepStrictEqual(result.content, memoryDenial) || (child && !(agent instanceof MainHistory) && isWorkspaceChildScopeDenial(agent, result)) || (call.block.name === 'subagent' &&
        subagentDenials.some(content => isDeepStrictEqual(result.content, content))));
      const reviewedResult = !child && (['bot_memory_search', 'bot_memory_list'].includes(call.block.name) ||
        (kernel && only?.type === 'text' && reviewedLocalResult(call.block.name, call.block.arguments,
          only.text, !!result.isError, owner, kernel, agent.session.id)) ||
        (kernel && call.block.name === 'list_agents' && workspaceListResult(kernel, agent, call.event, ev)) ||
        (kernel && call.block.name === 'subagent' && (result.isError
          ? workspaceChildNameConflict(kernel, agent, call.event, ev)
          : workspaceChildCallResult(kernel, agent, call.block.id, result))));
      if (!workspaceTool(call.block.name) && !knownDenial && !reviewedResult) {
        const [block] = result.content;
        if (child || !kernel || result.isError || result.content.length !== 1 || block?.type !== 'text' ||
            !reviewedHistoryResult(call.block.name, call.block.arguments, block.text, displays, agent.session.id)) return false;
      }
      calls.delete(ev.data.message.toolCallId);
    } else if (ev.type === 'tool/ptc-dispatch' || ev.type === 'tool/ptc-dispatch-start') return false;
  }
  // Sibling proposals in this same open step have added no result data. Each
  // must still pass its own execution guard. At the next model boundary every
  // result must be paired and verified, including errors.
  return !calls.size || (allowPending && !!active &&
    [...calls.values()].every(call => call.turn === active.turn && call.step === active.step));
}

/** A private cleanup can only spare a set of readers if all committed targets,
 * their original owners and any verification receipts agree. */
export function independentPrivateCleanups(kernel: MemoryKernel, owners: ReadonlySet<string>, sessions: ReadonlySet<string>,
  prospective?: Pick<ForgetJob, 'id' | 'targets' | 'epoch' | 'revision'>) {
  const domain = kernel.domain;
  const stopped = kernel.snapshot.forgotten, targets = new Set<string>(), proven = new Set<string>();
  if (!stopped.size && !prospective) return;
  const jobs = domain.table('forget_jobs'), barriers = domain.table('barriers'), ops = domain.table('ops');
  for (const [key, job] of jobs.entries()) {
    const barrier = barriers.get(key), op = ops.get(key);
    if (key === prospective?.id && !op && !barrier) {
      if (job.choice !== 'stop' || job.phase !== 'intent' || job.blockedHeads?.some(session => sessions.has(session)) ||
          job.epoch !== prospective.epoch || job.revision !== prospective.revision || !isDeepStrictEqual(job.targets, prospective.targets)) return;
      continue;
    }
    if (job.blockedHeads?.some(session => sessions.has(session)) || barrier?.affectedSessionIds.some(session => sessions.has(session)) || !op || op.kind !== 'forget' ||
        !barrier || barrier.scope !== 'private' || barrier.epoch !== job.epoch || op.forgetEpoch !== job.epoch ||
        !job.targets.length || !isDeepStrictEqual(job.targets, barrier.targets) || !isDeepStrictEqual(job.targets, op.subjectIds)) return;
    const receipt = job.verificationReceipt && domain.table('receipts').get(job.verificationReceipt);
    const settled = job.phase === 'verified' && barrier.state === 'verified' && receipt && receipt.state === 'verified' &&
      receipt.epoch === job.epoch && barrier.receipts.includes(receipt.id);
    if (!settled && !(job.choice === 'stop' && job.phase === 'stopped' && ['stopped', 'blocked'].includes(barrier.state))) return;
    for (const target of job.targets) targets.add(target);
  }
  if (targets.size !== stopped.size || [...stopped].some(key => !targets.has(key))) return;
  if (prospective) {
    if (prospective.epoch !== kernel.epoch + 1 || prospective.revision !== kernel.seq || !prospective.targets.length) return;
    for (const target of prospective.targets) targets.add(target);
  }
  for (const [key] of barriers.entries()) if (!jobs.get(key)) return;
  const versions = new Map<string, MemoryVersion>();
  for (const [, op] of ops.entries()) {
    if (op.kind === 'forget' && !jobs.get(op.opId)) return;
    for (const v of op.versions) {
      versions.set(v.versionId, v);
      if (!targets.has(v.memoryId)) continue;
      if (v.scope !== 'private' || owners.has(v.ownerBotKey.botId) || v.sourceRefs.some(ref => ref.sessionId && sessions.has(ref.sessionId))) return;
      proven.add(v.memoryId);
    }
  }
  if (proven.size !== targets.size) return;
  return { targets, versions };
}
