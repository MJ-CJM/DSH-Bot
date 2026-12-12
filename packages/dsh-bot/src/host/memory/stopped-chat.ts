import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { SessionLogOffset } from '@deepseek-ai/dsh-session';
import { isDeepStrictEqual } from 'node:util';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { boundMemoryOwner, independentSurface, isSystemPromptRefresh } from './cleanup-scope.js';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { isNativeAmbientSource } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import type { MemoryKernel } from './op-log.js';

export interface StoppedChatStep {
  owner: BotKey; epoch: number; nextSeq: number; turn: number; step: number; inputs: ReadonlyMap<string, UserMessage>; workspace?: boolean; scoped?: boolean;
}

/** A native main chat may carry a conservative no-egress label even when an
 * opening was rejected before any model step. Leave that label and all tool
 * guards intact. Establish the input and the model surface independently. */
export function stoppedChatOwner(ctx: Context, agent: Agent, kernel: MemoryKernel, prefix: string): BotKey | undefined {
  const owner = boundMemoryOwner(ctx, agent, kernel, prefix), id = agent.session.id;
  if (!owner) return;
  const label = kernel.domain.table('flow_sessions').get(id)?.label;
  if (label && (label.sourceVersions.length || label.grants.length || label.groupCopies?.length ||
      label.restrictions.some(r => r !== 'no-egress') ||
      (label.readers !== 'shared' && label.readers.some(reader => !sameBot(reader, owner))))) return;
  if (kernel.domain.table('recall_reads').get(id)) return;
  for (const [, receipt] of kernel.domain.table('receipts').entries())
    if (receipt.sessionId === id && (receipt.state !== 'read' || receipt.epoch !== kernel.epoch || receipt.versionIds.length)) return;
  for (const [, job] of kernel.domain.table('forget_jobs').entries())
    if (job.sessionIds.includes(id) || job.blockedHeads?.includes(id)) return;
  for (const [, barrier] of kernel.domain.table('barriers').entries())
    if (barrier.affectedSessionIds.includes(id)) return;
  return owner;
}

export function beginStoppedChat(ctx: Context, agent: Agent, kernel: MemoryKernel, owner: BotKey,
  messages: readonly UserMessage[], turn: number, step: number): StoppedChatStep | undefined {
  const inputs = messages.filter(m => !isNativeAmbientSource(m.source.kind) && !isWorkingDirectoryNotice(agent, m));
  if (!inputs.length || !inputs.every(m => m.content.every(block => block.type === 'text') &&
      (m.source.kind === 'user' ||
      (m.source.kind === 'dsh-bot-onboarding' && ctx.get('dshBots')?.onboarding?.owns(agent, owner, m))))) return;
  const { session } = agent;
  const prior = kernel.domain.table('chat_checkpoints').get(session.id);
  if (prior && (!sameBot(prior.owner, owner) || prior.epoch !== kernel.epoch ||
      prior.createdAt !== session.header.createdAt || prior.nextSeq > session.seq)) return;
  const label = kernel.domain.table('flow_sessions').get(session.id)?.label;
  const unknownAudience = label && label.readers !== 'shared' && !label.readers.length;
  let openingSeen = false;
  // A blank session may contain rejected turns and queued inputs, but no old
  // model surface. Later turns accept only the reply to our admitted step.
  let replySeen = false;
  for (const ev of session.snapshotEvents(SessionLogOffset(prior?.nextSeq ?? 0))) {
    if (unknownAudience && ev.type === 'agent/inbox/spliced') for (const queued of ev.data.inserted) {
      if (queued.source.kind === 'user' && queued.content.every(block => block.type === 'text')) continue;
      if (isNativeAmbientSource(queued.source.kind) || isWorkingDirectoryNotice(agent, queued)) continue;
      if (queued.source.kind !== 'dsh-bot-onboarding' || !ctx.get('dshBots')?.onboarding?.inputState(agent, owner, queued)) return;
      openingSeen = true;
    }
    if (ev.type === 'assistant/message' && !replySeen && prior && ev.data.turn === prior.turn &&
        ev.data.step === prior.step && ev.surfaceOp === 'append') { replySeen = true; continue; }
    if (ev.surfaceOp || ev.type === 'step/start' || ev.type === 'request/header') return;
  }
  // rc.4 could mark a rejected, later requeued opening unknown. Require its
  // actual persisted source before admitting the first text-only request.
  if (unknownAudience && !prior && !openingSeen) return;
  return { owner, epoch: kernel.epoch, nextSeq: session.seq, turn, step, inputs: new Map(inputs.map(m => [m.id, m])) };
}

/** A verified root takes its normal native tools through the existing data-flow
 * policy. A zero-input step is a continuation only after the previous native
 * assistant call has completed in this same turn. */
export function beginWorkspaceStep(ctx: Context, agent: Agent, kernel: MemoryKernel, owner: BotKey,
  messages: readonly UserMessage[], turn: number, step: number): StoppedChatStep | undefined {
  if (!independentSurface(ctx, agent, owner, messages, false, kernel)) return;
  const inputs = messages.filter(m => !isNativeAmbientSource(m.source.kind) && !isWorkingDirectoryNotice(agent, m));
  if (!inputs.length) {
    const latest = agent.session.snapshotEvents().findLast(e => e.surfaceOp || e.type === 'turn/start' || e.type === 'turn/end');
    if (latest?.type !== 'tool/result' || latest.data.turn !== turn || latest.data.step + 1 !== step) return;
  }
  return { owner, epoch: kernel.epoch, nextSeq: agent.session.seq, turn, step, workspace: true,
    inputs: new Map(inputs.map(m => [m.id, m])) };
}

/** Check the exact native model-issued call in the admitted step; PTC,
 * anonymous direct calls, stale call IDs and substituted arguments do not match. */
export function matchesWorkspaceCall(agent: Agent, proof: StoppedChatStep, exec: {callId: string} & Partial<Omit<ToolExecution, 'callId'>>): boolean {
  if (!proof.workspace || exec.parent !== undefined || exec.rootCallId !== exec.callId || typeof exec.token !== 'symbol') return false;
  let requested = false, pending = false;
  for (const ev of agent.session.snapshotEvents(SessionLogOffset(proof.nextSeq))) {
    if (ev.type === 'turn/end' || ev.type === 'step/end') return false;
    if (ev.type === 'assistant/message' && ev.surfaceOp === 'append' && ev.data.step === proof.step && ev.data.turn === proof.turn) {
      requested = ev.data.message.content.some(block => block.type === 'tool-call' && block.id === exec.callId && block.name === exec.name);
    }
    if (ev.type === 'tool/call' && ev.data.callId === exec.callId) {
      if (!requested || pending || ev.data.name !== exec.name || ev.data.turn !== proof.turn || ev.data.step !== proof.step) return false;
      try { pending = isDeepStrictEqual(JSON.parse(ev.data.arguments), exec.arguments); } catch { return false; }
    }
    if (ev.type === 'tool/result' && ev.data.message.toolCallId === exec.callId) return false;
  }
  return pending;
}

/** Recheck the exact surface appended after pre-step. A labelled/bound session
 * alone is insufficient authority for a direct call, a replay, or a tool result. */
export function matchesStoppedStep(agent: Agent, proof: StoppedChatStep): boolean {
  const seen = new Set<string>();
  let stepSeen = false;
  for (const ev of agent.session.snapshotEvents(SessionLogOffset(proof.nextSeq))) {
    if (ev.type === 'step/start') {
      if (stepSeen || ev.data.step !== proof.step || ev.data.turn !== proof.turn) return false;
      stepSeen = true;
    } else if (ev.type === 'step/end' || ev.type === 'turn/end' || ev.type === 'turn/start') return false;
    else if (ev.surfaceOp) {
      if (ev.surfaceOp !== 'append') {
        if (proof.workspace && stepSeen && isSystemPromptRefresh(agent, ev, proof)) continue;
        return false;
      }
      if (ev.type === 'user/message') {
        const input = proof.inputs.get(ev.data.id);
        if (input && isDeepStrictEqual(input, ev.data)) seen.add(ev.data.id);
        else if (!isNativeAmbientSource(ev.data.source.kind) && !isWorkingDirectoryNotice(agent, ev.data)) return false;
      } else if (ev.type !== 'system/message' && ev.type !== 'developer/message') return false;
    }
  }
  return stepSeen && seen.size === proof.inputs.size;
}
