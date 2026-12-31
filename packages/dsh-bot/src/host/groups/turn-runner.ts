import { readPresetStatus } from '../registry/snapshot.js';
import { reportsBlocker } from '../../shared/group-report.js';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { reviewEvidence } from './expectation-review.js';
import { companionFile, prepareSuite } from './acceptance-suite.js';
import { restrictLocalPrograms } from '../common/restricted-tools.js';
import { visibleTools } from '../common/visible-tools.js';
import { parseGroupHandoff } from '../../shared/group-handoff.js';
import { engines } from './engines.js';
import { dispatchIntro } from '../../shared/external-dispatch.js';
import { explicitEngineTask, followsBot } from '../../shared/group-engine.js';
import type { StepSpec } from '../../shared/task-plan.js';
import { reviewVerdict } from './supervision.js';
import { artifactVersion, advancePlan, checkLaunch, checkStart, planContext, prepareDiscussion, refreshPlan, reservedSteps, scopedProgress } from './task-plan.js';
import { delayed, unsafe, isJointAssignment, nextReview, obsoleteWatch, ordinaryLeaderIncomplete, remaining, reportBlocked, reviewing, supervised, watching } from './supervision.js';
import { mayDeliver } from '../owned-skills/gate.js';
import { isolated } from '../owned-skills/vault.js';
import { releaseRelayAnswer, readRelayAnswer } from './relay-answer.js';
import { visibleOutput } from '../common/visible-output.js';
import { guestContext } from './guest-question.js';
import { groupMemoryWriteStatus } from './memory-status.js';
import { readableGroupMessages, groupMessageDigests } from './context-flow.js';
import { questionHistory } from './question-history.js';
import { jointReviewSource } from './joint-review.js';
import { groupMemberModel, proactiveMemberModel } from './model-selection.js';
import { assertBotRoute } from '../common/model-routes.js';
import { untilAbort } from './recall-sessions.js';
import zh from '../../../locale/zh.json' with { type: 'json' };
import en from '../../../locale/en.json' with { type: 'json' };
import { verifyOwnerFollowUpChoice } from './owner-follow-up.js';
import { ConcurrentGroups } from './concurrent.js';
import { failedTestCommand, nativeApprovalDenied, requestedRuntime, runtimeReceipt, verificationEvidence, unissuedIntent, workerResult, writeReceipt, wroteTestsWithoutRun } from './worker-result.js';
import { admitGroupInput, workerReservations } from './worker-tool.js';
import { randomUUID } from 'node:crypto';
import { SessionId } from '@deepseek-ai/dsh-session';
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy';
import { proactiveGroupInputs, waitIdle } from '../proactive/execution.js';
import { assertModelBudget } from '../proactive/model-budget.js';
import type { Agent, AgentHandle } from '@deepseek-ai/dsh-agent';
import type { z } from 'zod';
import type { WorkerBinding, groupToolInput } from './worker-tool.js';
import { groupChild, groupResult, GroupExportError, checkGroupDispatch } from './data-flow.js';
import { outlets } from '../data-flow/tool-guard.js';
import { nextRoundRobinMember } from './round-robin.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import { ReasoningEffortId, createUserMessage } from '@deepseek-ai/dsh-llm';
import type { SubagentActivation, SubagentResult } from '@deepseek-ai/dsh-subagent';
import type { GroupDelivery, GroupTurn, GroupSpeaker } from '../../shared/groups.js';
import { OperationError, need, digest } from '../common/operations.js';
import { checkFingerprints, conflictingVerdict, developmentArtifact, developmentTeam, directFunctionExport, missingEntry } from './development.js';
import { completedRetest, pairedRepair, repairExamples, sameFreshEntry, stopAtReport } from './leader-repair.js';
import { preservedWhitespace } from './expectation-input.js';
import { checkExcerpts, recipientDirectory, requestsDispatch, wantsExactReports } from './leader-dispatch.js';
import { groupContext, groupParticipantLabel, memberPhase } from './routing.js';
import { addressedProblem, literalQuestion, requestedFileCreation } from './question-presentation.js';
import { compatibleActivationSpec } from '../common/subagent-activation.js';

import { blocks, textOf, terminal } from './model.js';
import { discussionInstructions, discussionSpeakers, freshMotion } from './discussion.js';
import { declinesSpeech, onlyAcknowledges, openingReceipt } from './review-speech.js';
import { type ReviewStage, asksForReview, chairOpening, fixedRuling, reviewCheckpoint, reviewRuling, reviewSpeech, reviewTeam, startReview } from './open-review.js';
import { completedSpeeches } from '../../shared/discussion-progress.js';
import { memberRunFailure } from './failure.js';
import type { GroupState, GroupRoot } from './state.js';
import type { GroupRecord } from '../../shared/groups.js';
import type { BotRecord } from '../../shared/schema.js';
import type { GroupRoots } from './roots.js';
import type { GroupMessages } from './messages.js';
import { checkSupergroup, checkSupergroupEnqueue, groupReaders } from './supergroup-admission.js';
export class GroupTurnRunner {
  private concurrent: ConcurrentGroups;
  constructor(
    private state: GroupState,
    private roots: GroupRoots,
    private messages: GroupMessages,
  ) { this.concurrent = new ConcurrentGroups(state, roots, messages, this); }
  delegatedPermission(t:GroupTurn,g:GroupRecord,member:import('../../shared/groups.js').GroupMember,verifying=false) {
    if (!t.mentionHandoff && (!supervised(this.state,t) || t.leaderMemberId===member.id)) return;
    const runtime=engines.get(this.state.registry);
    const grant=t.delegatedEngines?.find(x=>x.memberId===member.id);
    const external=followsBot(g,member.id) && runtime?.inherits(member.bot);
    // A return to the original engine must use the same approval, narrowed
    // to read-only. The execution lane checks account and revocation again.
    const initial = t.mentionHandoff ? this.state.deliveries(t.id).find(row =>
      row.ordinal === 0 && row.memberId === member.id && !row.automatic) : undefined;
    if (initial?.codex) {
      if (!external || verifying || initial.codex.once) throw new OperationError('approval-denied');
      return { ...initial.codex, write:false };
    }
    if (!grant && !external) return;
    const route=runtime?.options(this.state,g).find(x=>x.memberId===member.id);
    if (verifying || !external || !grant || grant.write || !route?.inherited || route.engine!==grant.engine ||
        !runtime?.approved(route.scope,grant.scope) || isolated(this.state.registry.config,member.bot.botId))
      throw new OperationError('approval-denied');
    return {...grant,once:false};
  }
  /** Called inside the service queue. A delivery receipt is the durable acceptance point. */
  async enqueue(t: GroupTurn, memberId: string, triggerMessageId: string, id: string, returnMemberId?: string, requestDigest?: string) {
    if (t.ownerFollowUp || t.guestQuestion) throw new OperationError('approval-denied');
    const old = this.state.table('deliveries').get(id);
    if (old) {
      if (requestDigest && old.requestDigest !== requestDigest) throw new OperationError('conflict');
      return old;
    }
    const g = this.state.record(t.group), rows = this.state.deliveries(t.id);
    await checkSupergroup(this.state, g);
    checkSupergroupEnqueue(this.state, g);
    const timeout = t.protocol === 2 ? this.state.registry.config.groupTaskTimeoutMs : this.state.registry.config.groupRoundTimeoutMs;
    if (this.state.cancelledTurns.has(t.id) || (terminal(need(this.state.table('turns').get(t.id))) && !(t.protocol === 2 && this.state.table('turns').get(t.id)?.state === 'paused')) ||
      (timeout > 0 && Date.now() >= t.createdAt + timeout)) throw new OperationError('unavailable');
    if (t.protocol !== 2 && rows.length >= t.orderedMemberIds.length + this.state.registry.config.groupMaxContinuations) throw new OperationError('invalid');
    if (t.protocol === 2 && rows.some(row => row.memberId === memberId && row.state === 'unknown')) throw new OperationError('recovery-needed');
    if (g.membershipRevision !== t.membershipRevision) throw new OperationError('conflict');
    const member = this.state.members(g).find(m => m.id === memberId && m.enabled && m.removedAt === undefined);
    if (!member) throw new OperationError('invalid');
    const bot = await this.state.bot(member.bot), status = need((await readPresetStatus(this.state.registry)).find(s => s.id === bot.id));
    const permission=this.delegatedPermission(t,g,member,id.startsWith('verify:'));
    const row: GroupDelivery = { ...(permission?{codex:permission}:{}),id, turnId: t.id, memberId, ordinal: rows.length, bot: member.bot,
      botRevision: bot.updatedAt, presetId: status.presetId, triggerMessageId, returnMemberId, requestDigest,
      contextOutputMessageIds: [], contextTruncated: false, state: 'pending', ...(t.protocol === 2 ? { automatic: true } : {}) };
    await this.state.putDelivery(row);
    return row;
  }
  /** A one-time review publishes an exact result. Resume only requestReply
   * receipts already accepted for that worker. Never parse an approved message
   * as a new request, replay an assignment or retry a prior return. */
  async queueReviewedReturns(t: GroupTurn, deliveryId: string) {
    if (t.protocol !== 2 || t.leaderMemberId || t.guestQuestion || t.proactive || t.ownerFollowUp || t.memoryStatusOnly ||
        (t.state !== 'partial' && t.state !== 'running') || this.state.stopped || this.state.cancelledTurns.has(t.id)) return false;
    const g = this.state.record(t.group), rows = this.state.deliveries(t.id);
    const result = rows.find(row => row.id === deliveryId);
    if (g.supergroup || g.archived || g.membershipRevision !== t.membershipRevision || this.state.reasons.has(g.id) ||
        result?.state !== 'completed' || !result.outputMessageId || t.stoppedMemberIds?.includes(result.memberId)) return false;
    const recipients = new Map<string, string>();
    for (const request of [result, ...rows.filter(row => row.joinedDeliveryId === result.id && row.reasonCode === 'inbox-accepted')]) {
      const to = request.returnMemberId;
      if (!to || to === result.memberId || t.stoppedMemberIds?.includes(to) || recipients.has(to) || !request.automatic ||
          request.memberId !== result.memberId || request.childSessionId !== result.childSessionId || !request.triggerMessageId ||
          !rows.some(row => row.state === 'skipped' && row.reasonCode === 'message-published' && row.id.startsWith('group-message:') &&
            row.memberId === to && row.triggerMessageId === request.triggerMessageId && request.id === `${row.id}:${digest(result.memberId)}`)) continue;
      recipients.set(to, `group-return:${digest(request.id)}`);
    }
    const pending = [...recipients].filter(([, id]) => !this.state.table('deliveries').get(id));
    if (!pending.length) return false;
    const drained = t.state === 'partial';
    if (drained) await this.state.putTurn({ ...t, state: 'accepted' });
    try {
      for (const [to, id] of pending) await this.enqueue(t, to, result.outputMessageId, id);
    } catch (error) {
      if (drained) {
        await this.state.putTurn({ ...t, state: 'recovery_needed' });
        for (const [, id] of pending) {
          const row = this.state.table('deliveries').get(id);
          if (row?.state === 'pending') await this.state.putDelivery({ ...row, state: 'cancelled', endedAt: Date.now() });
        }
      }
      throw error;
    }
    this.state.wakeTurns.get(t.id)?.();
    return true;
  }
  /** Called under the group queue only once all assignments have settled. The
   * deterministic ID also covers late approvals and a resumed, paused task. */
  async queueLeaderSummary(t: GroupTurn, rows: GroupDelivery[]) {
    const leader = t.leaderMemberId ?? (t.mentionHandoff && rows.some(row => row.id.startsWith('group-handoff:'))
      ? t.orderedMemberIds[0] : undefined);
    if (!leader || t.protocol !== 2 || this.state.stopped || this.state.cancelledTurns.has(t.id) ||
        t.state === 'cancelled' || t.stoppedMemberIds?.includes(leader) ||
        rows.some(row => ['pending', 'starting', 'running', 'unknown'].includes(row.state))) return false;
    if (t.state==='partial' && supervised(this.state,t) && this.state.taskRecords) {
      if (t.discussion) await prepareDiscussion(this.state,t);
      const plan=await refreshPlan(this.state,t);
      if ([...plan.latest.values()].some(s=>s.turnId===t.id && (s.state==='ready'||s.state==='review' && !!s.reviewer && !s.verification)) &&
          !rows.some(d=>d.reasonCode==='export-approval-required') && remaining(t,rows)>1) {
        const resumed=await this.state.putTurn({...t,state:'accepted'});
        try {
          if (await advancePlan(this.state,{...resumed,state:'running'},this)) return true;
        } catch (error) {
          // A late approval can race the deadline or revoked engine access.
          // No runner owns this batch yet. Do not strand an accepted turn.
          const failed = await this.state.putTurn({...resumed,state:'recovery_needed'});
          for (const row of this.state.deliveries(t.id)) if (row.state === 'pending')
            await this.state.putDelivery({...row,state:'cancelled',reasonCode:'previous-result-unknown',endedAt:Date.now()});
          await refreshPlan(this.state,failed);
          throw error;
        }
        await this.state.putTurn({...resumed,state:'partial'});
      }
    }
    const assignments = rows.filter(row => row.automatic && row.memberId !== leader);
    if (!assignments.length || assignments.some(row => row.reasonCode === 'export-approval-required')) return false;
    if (assignments.some(row => isJointAssignment(t, row) && (row.state !== 'completed' || !row.outputMessageId))) return false;
    if (t.discussion) {
      const total = t.discussion.rounds * t.discussion.memberIds.length;
      if (t.stoppedMemberIds?.length || assignments.length !== total || completedSpeeches(t, rows) !== total) return false;
      const plan = await refreshPlan(this.state,t);
      if (plan.latest.size !== total || [...plan.latest.values()].some(s => s.turnId !== t.id || s.state !== 'submitted')) return false;
    }
    // A final answer or attempted final handoff is never a new work frontier.
    if (rows.some(d => d.memberId === leader && d.automatic && (d.outputMessageId ||
        (reviewing(d) && !watching(d) && !assignments.some(a => a.ordinal > d.ordinal))))) return false;
    const review = supervised(this.state, t) && nextReview(t, rows, false);
    const id = review || `group-summary:${digest(t.id)}`;
    if (this.state.table('deliveries').get(id)) return false;
    const group = this.state.record(t.group);
    if (group.archived || group.membershipRevision !== t.membershipRevision) return false;
    if (t.state === 'partial') {
      // A reviewed result may be released after the live runner drained.
      // Resume only a new review or summary. Never replay an assignment.
      if (!assignments.some(row => row.outputMessageId) || this.state.reasons.has(group.id)) return false;
      await this.state.putTurn({ ...t, state: 'accepted' });
      try { await this.enqueue(t, leader, t.inputMessageId, id); }
      catch (error) {
        await this.state.putTurn({ ...t, state: 'recovery_needed' });
        throw error;
      }
    } else await this.enqueue(t, leader, t.inputMessageId, id);
    return true;
  }
  async submitPlan(agent:Agent,binding:WorkerBinding,specs:StepSpec[],callId:string,signal:AbortSignal) {
    return this.concurrent.message(agent,binding,{action:'send',text:JSON.stringify(specs),
      kind:'request',targets:specs.map(s=>s.to),requestReply:true},callId,signal,specs);
  }
  async groupMessage(agent: Agent, binding: WorkerBinding, input: z.output<typeof groupToolInput>, callId: string, signal: AbortSignal) {
    if (this.state.table('turns').get(binding.turnId)?.guestQuestion) throw new OperationError('approval-denied');
    if (input.action === 'request-expert') return this.state.queue.run(async () => {
      signal.throwIfAborted();
      const turn = need(this.state.table('turns').get(binding.turnId)), group = this.state.record(turn.group);
      const delivery = need(this.state.table('deliveries').get(binding.deliveryId));
      if (!group.supergroup || !this.state.expertHandler || this.state.workers.get(agent.session.id) !== binding ||
          binding.agent !== agent || !binding.isActive?.() || this.state.cancelledTurns.has(turn.id) ||
          group.membershipRevision !== turn.membershipRevision || !['starting', 'running'].includes(delivery.state) ||
          !group.supergroup.readers.some(reader => reader.botId === input.botId) || input.botId === delivery.bot.botId)
        throw new OperationError('approval-denied');
      await checkSupergroup(this.state, group);
      const id = `expert-request:${digest([delivery.id, callId])}`;
      const previous = this.messages.messages(group).find(message => message.causeId === id);
      if (!previous) {
        const roster = this.state.members(group).filter(member => member.removedAt === undefined);
        if (!roster.some(member => member.bot.botId === input.botId) && roster.length >= this.state.memberLimit(true))
          throw new OperationError('member-limit');
        const bot = await this.state.bot(delivery.bot), root = need(this.state.roots.get(group.id));
        const message = createUserMessage({ source: { kind: 'dsh-bot-group', group: turn.group, turnId: turn.id,
          memberId: delivery.memberId, speaker: { bot: delivery.bot, name: bot.name }, childSessionId: agent.session.id,
          stopReason: 'expert-request', causeId: id }, content: blocks(JSON.stringify({ botId: input.botId, question: input.question })) });
        await groupResult(this.state, group, delivery.bot, agent.session.id, root.agent, JSON.stringify(message), id,
          () => root.agent.session.append('user/message', message, { surfaceOp: 'append' }), signal);
        await this.roots.flush(root);
      }
      await checkSupergroup(this.state, group);
      // The callback only records a request. Waiting for this turn would deadlock its own worker.
      await this.state.expertHandler({ group: turn.group, workId: group.supergroup.workId, agent, binding, callId,
        botId: input.botId, question: input.question });
      return { status: 'accepted', requestId: id };
    });
    if (this.state.table('turns').get(binding.turnId)?.protocol === 2) return this.concurrent.message(agent, binding, input, callId, signal);
    return this.state.queue.run(async () => {
      signal.throwIfAborted();
      const t = need(this.state.table('turns').get(binding.turnId)), g = this.state.record(t.group),
        d = need(this.state.table('deliveries').get(binding.deliveryId));
      await checkSupergroup(this.state, g);
      if (this.state.workers.get(agent.session.id) !== binding || this.state.cancelledTurns.has(t.id) ||
        !['starting', 'running'].includes(d.state)) throw new OperationError('approval-denied');
      if (input.action === 'skip') {
        await this.state.putDelivery({ ...d, skipped: true });
        return { status: 'skipped' };
      }
      if (d.skipped) throw new OperationError('invalid');
      const root = need(this.state.roots.get(g.id)), bot = await this.state.bot(d.bot),
        id = `group-message:${digest([d.id, callId])}`, hash = digest(input);
      const old = this.state.table('deliveries').get(id);
      if (old) {
        if (old.requestDigest !== hash) throw new OperationError('conflict');
        return { status: old.state === 'unknown' ? 'unknown' : 'accepted', messageId: old.triggerMessageId };
      }
      const messages = this.messages.messages(g), reply = input.replyTo ? messages.find(m => m.id === input.replyTo) : undefined;
      if (input.replyTo && (!reply || (reply.seq > t.contextThroughSeq && reply.turnId !== t.id && !t.predecessorTurnIds?.includes(reply.turnId)))) throw new OperationError('invalid');
      const target = input.to ?? (reply?.speaker && this.state.members(g).find(m =>
        m.bot.botId === reply.speaker?.bot.botId && m.bot.botCreatedAt === reply.speaker.bot.botCreatedAt)?.id);
      if (this.state.deliveries(t.id).length >= t.orderedMemberIds.length + this.state.registry.config.groupMaxContinuations) throw new OperationError('invalid');
      if (input.requestReply && !target) throw new OperationError('invalid');
      const message = createUserMessage({ source: { kind: 'dsh-bot-group', group: t.group, turnId: t.id,
        memberId: d.memberId, speaker: { bot: d.bot, name: bot.name, ...(bot.avatar ? { avatar: bot.avatar } : {}), ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}), ...(bot.avatarVariant ? { avatarVariant: bot.avatarVariant } : {}) },
        childSessionId: binding.childId, stopReason: 'group-message', replyTo: input.replyTo ?? d.triggerMessageId ?? t.inputMessageId, causeId: t.id }, content: blocks(input.text) });
      // A receipt is written before the native append. Unknown append outcomes are never replayed.
      const receipt = target ? await this.enqueue(t, target, message.id, id, input.requestReply ? d.memberId : undefined, hash) :
        { ...d, id, ordinal: this.state.deliveries(t.id).length, triggerMessageId: message.id, requestDigest: hash, returnMemberId: undefined, state: 'skipped' as const };
      if (!target) await this.state.putDelivery(receipt);
      try {
        await groupResult(this.state, g, d.bot, binding.childId, root.agent, JSON.stringify(message), id,
          () => root.agent.session.append('user/message', message, { surfaceOp: 'append' }), signal);
        await this.roots.flush(root);
      } catch {
        await this.state.putDelivery({ ...receipt, state: 'unknown', reasonCode: 'message-append-unknown' });
        throw new OperationError('recovery-needed');
      }
      return { status: 'accepted', messageId: message.id };
    });
  }
  private async memberContext(t: GroupTurn, d: GroupDelivery, g: GroupRecord,
    bot: BotRecord, root: GroupRoot, relay?: { from: string; reply: string }) {
    const allMessages = this.messages.messages(g);
    const readable = readableGroupMessages(this.state, g, root.agent);
    const messageDigests = outlets(this.state.registry) && !g.supergroup ? groupMessageDigests(g, root.agent) : undefined;
    const messages = allMessages.filter(message => readable.has(message.id));
    const question = need(messages.find((m) => m.id === (d.triggerMessageId ?? t.inputMessageId)));
    const replyId = question.replyTo ?? t.replyTo;
    if (replyId && !readable.has(replyId)) throw new OperationError('group-data-blocked');
    const previous = t.proactive || t.ownerFollowUp ? [] : this.state
      .turns(g).filter(prior => prior.id === t.id || t.predecessorTurnIds?.includes(prior.id))
      .flatMap(prior => this.state.deliveries(prior.id))
      .filter((row) => t.protocol === 2 ? row.turnId !== t.id : row.ordinal < d.ordinal || row.turnId !== t.id)
      .filter((d) => d.outputMessageId)
      .flatMap((d) => messages.filter((m) => m.id === d.outputMessageId));
    const peers: string[] = [];
    const roster = this.state.members(g).filter(m => m.enabled && m.removedAt === undefined);
    const shortLabels: string[] = [];
    const names: string[] = [];
    const participantNames = await Promise.all(
      roster.map(async (d, index) => {
        try {
          const b = await this.state.bot(d.bot);
          if (d.id !== t.leaderMemberId) peers.push(b.name);
          names[index] = b.name;
          shortLabels[index] = d.id === t.leaderMemberId ? b.name : `${b.name} (memberId=m${index+1})`;
          return groupParticipantLabel(b, d.id);
        } catch {
          return d.bot.botId;
        }
      }),
    );
    const dispatchReminder = d.id.startsWith('group-review:dispatch-reminder:');
    const summary = d.automatic && !dispatchReminder && (t.leaderMemberId === d.memberId || d.id.startsWith('group-summary:'));
    const currentPlan=supervised(this.state,t) && this.state.taskRecords ? planContext(this.state,t) : undefined;
    const owner = messages.find(m => m.id === t.inputMessageId);
    const team = !d.codex && currentPlan?.row?.root === t.id
      ? developmentTeam(this.state,g,t,owner,roster,names) : undefined;
    const debate = !d.codex && !team && currentPlan?.row?.root === t.id
      ? reviewTeam(this.state,g,t,owner,roster,names) : undefined;
    // A superseded failure stays in the group transcript. Only the latest
    // assignments can supply a current result or a new repair request.
    const latest = summary && team ? [currentPlan?.latest.get('build'), currentPlan?.latest.get('qa')] : undefined;
    const assignments = summary ? this.state.deliveries(t.id).filter(row => row.automatic && row.memberId !== d.memberId &&
      (!latest || latest.some(s => s?.turnId === t.id && s.delivery === row.id && s.to === row.memberId &&
        s.request === row.triggerMessageId && (!s.output || s.output === row.outputMessageId)))) : [];
    const ownStep=currentPlan?.history.find(s=>s.delivery===d.id);
    const reviewingStep=currentPlan?.history.find(s=>s.verification?.delivery===d.id);
    const prerequisites=ownStep?.inputs.flatMap(ref=>{
      const step=currentPlan?.latest.get(ref.key);
      return step?.version===ref.version ? messages.filter(m=>m.id===step.output) : [];
    })??[];
    if (ownStep && prerequisites.length!==ownStep.after.length) throw new OperationError('group-data-blocked');
    if (reviewingStep) {
      const worker=need(this.state.table('deliveries').get(reviewingStep.delivery));
      const report=messages.find(m=>m.id===reviewingStep.output && m.seq===worker.outputSeq && m.turnId===t.id &&
        m.authorKind==='bot' && m.speaker?.bot.botId===worker.bot.botId && m.speaker.bot.botCreatedAt===worker.bot.botCreatedAt);
      if (!report) throw new OperationError('group-data-blocked');
      prerequisites.push(report);
    }
    const forwarded = (row: GroupDelivery) => row.reasonCode === 'handoff-blocked' ||
      assignments.some(next => next.id.startsWith('group-handoff:') && next.triggerMessageId === row.outputMessageId);
    const reports = assignments.filter(row => !forwarded(row)).flatMap(row => messages.filter(m => m.id === row.outputMessageId &&
      m.seq === row.outputSeq && m.turnId === t.id && m.authorKind === 'bot' && m.speaker?.bot.botId === row.bot.botId &&
      m.speaker.bot.botCreatedAt === row.bot.botCreatedAt));
    const supervise = supervised(this.state, t);
    const requests = supervise && summary ? messages.filter(m => m.turnId === t.id && m.authorKind === 'bot' &&
      assignments.some(a => a.triggerMessageId === m.id)) : [];
    const opening = t.discussion && d.automatic ? this.state.deliveries(t.id).find(row => row.ordinal === 0) : undefined;
    const chair = opening ? messages.filter(m => m.turnId === t.id && m.id === opening.outputMessageId && m.seq === opening.outputSeq) : [];
    if (t.discussion && d.automatic && !chair.length) throw new OperationError('group-data-blocked');
    // Keep earlier arguments from this exchange when they fit. The immediate
    // prerequisite and the chair's motion take precedence over older context.
    const earlier = t.discussion && ownStep ? this.state.deliveries(t.id)
      .filter(row => row.id.startsWith('work:') && row.ordinal < d.ordinal - 1)
      .flatMap(row => messages.filter(m => m.turnId === t.id && m.id === row.outputMessageId && m.seq === row.outputSeq)) : [];
    const joint = assignments.some(row => isJointAssignment(t, row));
    if (joint && reports.length !== 1) throw new OperationError('group-data-blocked');
    const review = t.jointReplyDigest && t.replyTo
      ? await jointReviewSource(this.state, g, t.replyTo, allMessages, readable, t.contextThroughSeq) : undefined;
    if (t.jointReplyDigest && (!review || review.fingerprint !== t.jointReplyDigest ||
        (!joint && !isJointAssignment(t, d)) || question.id !== t.inputMessageId || question.replyTo !== t.replyTo))
      throw new OperationError('group-data-blocked');
    if (t.discussion && summary && reports.length !== t.discussion.rounds * t.discussion.memberIds.length)
      throw new OperationError('group-data-blocked');
    const development = team && !summary && d.memberId === t.leaderMemberId &&
      question.id === t.inputMessageId && !currentPlan?.history.length ? team.plan : undefined;
    const chinese = /\p{Script=Han}/u.test(owner?.text ?? '');
    const speakers = t.discussion && discussionSpeakers(t.discussion,roster,names);
    const cue = t.discussion && discussionInstructions(t.discussion, d.ordinal, !!summary, need(owner).text, need(speakers));
    const counted = cue && t.discussion && owner && owner.authorKind === 'user' && !owner.hasNonText &&
      !owner.attachments?.length && !t.replyTo && !t.delegatedEngines?.length && !d.codex && !g.supergroup &&
      asksForReview(owner.text) && freshMotion(owner.text);
    const structuredReview: ReviewStage | undefined = debate && currentPlan && owner
      ? d.memberId !== t.leaderMemberId ? reviewSpeech(chinese,ownStep?.key.startsWith('red-') === true)
        : !summary && !currentPlan.history.length ? startReview(debate,chinese)
        : reviewCheckpoint(debate,currentPlan.history,reviewing(d) && !watching(d) &&
            reports.length === currentPlan.history.length && !t.stoppedMemberIds?.length
          ? remaining(t,this.state.deliveries(t.id)) : 0,chinese,reports,owner.text)
      : t.discussion && summary && owner ? fixedRuling(t.discussion,owner.text,reports)
      : counted && cue && t.discussion && speakers ? d.ordinal === 0
        ? chairOpening(chinese,{rounds:t.discussion.rounds,speakers})
        : { chinese, instructions:cue, speaking:'counted' } : undefined;
    if (debate && ownStep) prerequisites.unshift(need(owner));
    const verifyDevelopment = Boolean(team && ownStep?.key === 'qa' && ownStep.turnId === t.id &&
      ownStep.after.length === 1 && ownStep.after[0] === 'build');
    // Give both assignees the same published counterexample, even if the
    // leader shortens the repair instructions. Never consult private output.
    const repairBuild = team && ownStep?.key === 'build' && ownStep.turnId === t.id;
    const priorBuild = repairBuild && ownStep ? currentPlan?.history.find(s=>s.turnId===t.id &&
      s.key==='build' && s.to===ownStep.to && s.attempt===ownStep.attempt-1) : undefined;
    const priorCheck = (verifyDevelopment || repairBuild) && ownStep && ownStep.attempt > 1 ? currentPlan?.history.find(s=>
      s.turnId === t.id && s.key === 'qa' && s.after.length === 1 && s.after[0] === 'build' &&
      (verifyDevelopment ? s.to === ownStep.to && s.attempt === ownStep.attempt - 1
        : s.to !== ownStep.to && priorBuild?.version && s.inputs.some(i=>i.key==='build' && i.version===priorBuild.version)) &&
      s.reason === 'member-reported-blocker') : undefined;
    const priorDelivery = priorCheck && this.state.table('deliveries').get(priorCheck.delivery);
    const retestChecks = verifyDevelopment && ownStep && ownStep.attempt > 1
      ? priorDelivery?.verificationChecks ?? [] : undefined;
    let failedExamples: string | undefined;
    let repairProof: WorkerBinding['repairProof'];
    if (priorCheck || verifyDevelopment && ownStep && ownStep.attempt > 1) {
      if (!priorDelivery?.outputMessageId || priorDelivery.state !== 'completed' ||
          priorDelivery.triggerMessageId !== priorCheck?.request) throw new OperationError('group-data-blocked');
      const priorReport = messages.find(m=>m.id===priorDelivery.outputMessageId && m.seq===priorDelivery.outputSeq &&
        priorDelivery.turnId===t.id && priorDelivery.memberId===priorCheck?.to &&
        m.turnId===t.id && m.authorKind==='bot' && m.speaker?.bot.botId===priorDelivery.bot.botId &&
        m.speaker.bot.botCreatedAt===priorDelivery.bot.botCreatedAt);
      if (!priorReport) throw new OperationError('group-data-blocked');
      if (repairBuild && priorDelivery.verificationSuite) {
        const path = owner && companionFile(owner.text,priorBuild?.file);
        if (!path || !priorBuild?.file || !priorDelivery.expectationReview ||
            await artifactVersion(g.cwd,path) !== priorDelivery.verificationSuite ||
            await artifactVersion(g.cwd,priorBuild.file) !== priorDelivery.expectationReview.artifact)
          throw new OperationError('group-data-blocked');
        const wholeFile = priorBuild.to === d.memberId &&
          sameFreshEntry(priorBuild, currentPlan?.history ?? [], id=>this.state.table('deliveries').get(id)) &&
          (await lstat(join(g.cwd,priorBuild.file))).size <= this.state.registry.config.groupContextMaxBytes;
        repairProof = {cwd:g.cwd,entry:priorBuild.file,version:priorDelivery.expectationReview.artifact,
          suite:path,suiteVersion:priorDelivery.verificationSuite,wholeFile};
        if (owner) failedExamples = repairExamples(owner.text, priorReport.text, priorDelivery.expectationReview);
      }
      prerequisites.unshift(priorReport);
    }
    if (priorBuild || verifyDevelopment && priorCheck) prerequisites.push(need(owner));
    const checkpoint = summary && reviewing(d) && !watching(d) && currentPlan;
    const paused = checkpoint && (completedRetest(t.id, checkpoint.latest, checkpoint.history, reports) ||
      stopAtReport(t.id, question.text, checkpoint.latest, assignments, reports));
    const build = team && checkpoint ? checkpoint.latest.get('build') : undefined;
    const absent = !paused && build?.reason==='artifact-unavailable' && !build.version
      ? await missingEntry(g.cwd,question.text,build.file) : undefined;
    const pair = checkpoint && !paused && !t.replyTo && !d.codex &&
      (team || requestsDispatch(question.text, peers))
      ? pairedRepair(t.id, question.text, checkpoint.latest, assignments, requests, reports, !!team, absent) : undefined;
    const summaryOnly = paused || (team && checkpoint && !pair);
    const phase = t.discussion && ownStep
      ? { reports: prerequisites.map(m => ({member:m.speaker?.bot.botId ?? '',state:'completed',outputId:m.id})) }
      : summary
      ? { joint, reports: assignments.map(row => ({ member: row.bot.botId, state: forwarded(row)
          ? row.reasonCode === 'handoff-blocked' ? 'handoff-blocked' : 'delegated' : row.state,
          ...(supervise || row.reasonCode ? { ordinal: row.ordinal, reason: delayed(d) && d.requestDigest === digest(row.id) && row.state === 'running'
            ? 'no-recent-activity' : row.reasonCode, request: row.triggerMessageId } : {}),
          outputId: reports.find(m => m.id === row.outputMessageId)?.id })),
          ...(team && watching(d) ? { observing:true } : {}),
          ...(team && summaryOnly ? { deliverySummary:true } : {}),
          ...(pair ? { repairOnly:true, missingFile:pair.missingFile, reviewInputs:pair.review?.inputs } : {}),
          ...(reviewing(d) && !summaryOnly ? { supervision: { watch: watching(d), delay: delayed(d),
            slots: Math.max(0, remaining(t, this.state.deliveries(t.id)) - 1 - (currentPlan ? reservedSteps(t, currentPlan.latest) : 0)) } } : {}) }
      : memberPhase(this.state, t, g, d.bot, !!d.codex, bot.tools.deny, d) ?? (!t.leaderMemberId ? undefined
        : reviewingStep ? 'verify' as const : t.leaderMemberId === d.memberId ? development ? 'development' as const : supervise ? 'coordinate' as const : 'lead' as const
        : team && ownStep?.key === 'build' ? 'implementation' as const
        : verifyDevelopment ? (retestChecks ? 'retest' as const : 'acceptance' as const)
        : supervise ? 'supervised-assignment' as const : 'assignment' as const);
    // The owner's question chooses ambient history on every leg. Current
    // assignments, prerequisites, replies and verified reports are separate.
    // Both mode-picker audit reasons rotate a single speaker. A shared
    // round keeps the conversation unless the owner names a narrower scope.
    const rotation = t.mode === 'round-robin' && (t.routing?.reason === 'round' ||
      (t.routing?.reason === 'mode' || t.routing?.reason === 'disabled') && t.orderedMemberIds.length === 1) &&
      !t.replyTo && !question.replyTo && !d.triggerMessageId && !d.automatic && !d.codex && !g.playbook &&
      question.authorKind === 'user' && !question.attachments?.length && !question.hasNonText;
    const independent = rotation && literalQuestion(question.text);
    const scoped = (t.protocol === 2 || rotation) && !g.supergroup && !t.discussion &&
      !t.guestQuestion && !t.proactive && !t.ownerFollowUp && !t.memoryStatusOnly;
    const ordinary = scoped && !t.leaderMemberId && (!rotation || independent);
    const newMotion = t.discussion && !t.replyTo && freshMotion(owner?.text ?? '');
    const history = review || structuredReview || t.discussion && (d.automatic || newMotion) ? [] : messages.filter(m => m.seq <= t.contextThroughSeq);
    const source = scoped && history.length ? messages.find(m => m.id === t.inputMessageId && m.authorKind === 'user') : undefined;
    // Only the one-pass leader sees these short addresses. They are
    // resolved against this exact roster before normal membership checks.
    const recipientAliases = scoped && phase === 'lead' && !d.codex && !t.replyTo &&
      requestsDispatch(question.text, peers) && roster.every((_,i)=>shortLabels[i])
      ? recipientDirectory(roster,names,question.text) : undefined;
    let firstBuildEntry = phase === 'implementation' && ownStep?.attempt === 1 && owner &&
      ownStep.file === developmentArtifact(owner.text) && companionFile(owner.text,ownStep.file) &&
      await readdir(g.cwd).then(files=>!files.length,()=>false)
      ? ownStep.file : undefined;
    // Redelivery of a missing entry is still its first write. Bind it to
    // the original empty-workspace receipt even if the directory changed.
    // A changed assignment must not fall back to general development tools.
    if (ownStep?.key === 'build' && ownStep.attempt === 2 && !priorCheck) {
      const first = currentPlan?.history.find(s=>s.turnId===t.id && s.key==='build' && s.attempt===1);
      const receipt = first && this.state.table('deliveries').get(first.delivery);
      if (first && receipt?.startedEmpty) {
        const qa = currentPlan?.latest.get('qa');
        if (phase !== 'implementation' || !owner || priorBuild !== first || !first.file ||
            first.file !== ownStep.file || first.to !== d.memberId || first.state !== 'blocked' ||
            first.reason !== 'artifact-unavailable' || first.version || first.after.length || first.inputs.length ||
            [first,ownStep].some(s=>s.automatic || s.independent || s.turnId!==t.id) ||
            receipt.id !== first.delivery || receipt.turnId !== t.id || receipt.memberId !== first.to ||
            receipt.bot.botId !== d.bot.botId || receipt.bot.botCreatedAt !== d.bot.botCreatedAt ||
            receipt.triggerMessageId !== first.request || receipt.requestDigest !== digest([first.hash,first.attempt,first.inputs]) ||
            receipt.state !== 'completed' || receipt.stopReason !== 'completed' || receipt.reasonCode ||
            !first.output || receipt.outputMessageId !== first.output ||
            !qa || qa.turnId !== t.id || qa.attempt !== 1 || qa.to === first.to || qa.after.length !== 1 ||
            qa.after[0] !== 'build' || qa.accepted || this.state.table('deliveries').get(qa.delivery) ||
            !companionFile(owner.text,first.file) || await missingEntry(g.cwd,owner.text,first.file) !== first.file)
          throw new OperationError('group-data-blocked');
        firstBuildEntry = first.file;
      }
    }
    const repairEntry = phase === 'implementation' && priorDelivery?.expectationReview && priorDelivery.verificationSuite
      ? priorBuild?.file : undefined;
    if (repairEntry && ownStep?.file !== repairEntry) throw new OperationError('group-data-blocked');
    const preserved = (firstBuildEntry || repairEntry) && owner?.authorKind === 'user'
      ? preservedWhitespace(owner.text) : undefined;
    const entry = verifyDevelopment && owner ? developmentArtifact(owner.text) : undefined;
    const checkedBuild = verifyDevelopment && currentPlan?.latest.get('build');
    const submitted = checkedBuild && checkedBuild.turnId === t.id && !retestChecks
      ? this.state.table('deliveries').get(checkedBuild.delivery) : undefined;
    const startedEmpty = submitted?.startedEmpty === true;
    if (startedEmpty && (!checkedBuild || checkedBuild.attempt > 2 || checkedBuild.file !== entry ||
        submitted.state !== 'completed' || submitted.turnId !== t.id || submitted.memberId !== checkedBuild.to ||
        submitted.triggerMessageId !== checkedBuild.request || submitted.outputMessageId !== checkedBuild.output ||
        submitted.requestDigest !== digest([checkedBuild.hash,checkedBuild.attempt,checkedBuild.inputs])))
      throw new OperationError('group-data-blocked');
    const suite = checkedBuild && owner && entry && entry === checkedBuild.file
      ? await prepareSuite(g.cwd,owner.text,entry,!!retestChecks,priorDelivery?.verificationSuite,startedEmpty) : undefined;
    if (verifyDevelopment && priorDelivery?.verificationSuite && !suite) throw new OperationError('group-data-blocked');
    const context = groupContext(
      g.name,
      bot.name,
      speakers ? speakers :
        structuredReview ? (structuredReview.action?.kind === 'start' ? need(debate).labels : names) :
        development && team ? team.labels : recipientAliases ? shortLabels : participantNames,
      question,
      pair?.review ? [] : source ? questionHistory(source, history, joint || !!isJointAssignment(t, d),
        rotation && !independent ? 'conversation' : 'empty') : scoped ? [] : history,
      pair?.review ? [...requests,...reports].filter(m=>pair.required.includes(m.id)) : review ? reports : [...(newMotion || structuredReview || independent && scoped ? [] : previous), ...messages.filter(m => m.id === (d.triggerMessageId ? question.replyTo : t.replyTo)), ...(summaryOnly ? [] : requests), ...chair, ...earlier, ...reports, ...prerequisites],
      this.state.registry.config.groupContextMaxBytes,
      g.memberRoles?.find(row => row.bot.botId === bot.id && row.bot.botCreatedAt === bot.createdAt)?.role,
      t.memoryStatusOnly, relay, g.playbook, phase,
      structuredReview?.instructions ?? cue,
      chair[0]?.id,
      // A roster change can exclude earlier copies even when the token budget
      // fits. Indicate a gap without revealing the excluded rows or their count.
      !review && g.membershipRevision > 1 && allMessages.some(m => m.seq <= t.contextThroughSeq && !readable.has(m.id)),
      review, suite, firstBuildEntry ? {entry:firstBuildEntry, repair:false, preservedWhitespace:preserved}
        : repairEntry ? {entry:repairEntry, repair:true, failedExamples, wholeFile:repairProof?.wholeFile, preservedWhitespace:preserved} : undefined,
      (firstBuildEntry || suite?.author) && owner?.authorKind === 'user' && question.text.includes(owner.text) ? owner : undefined,
    );
    if (prerequisites.some(m=>!context.messageIds.includes(m.id))) throw new OperationError('group-data-blocked');
    if ((joint || t.discussion || structuredReview) && reports.some(m=>!context.messageIds.includes(m.id))) throw new OperationError('group-data-blocked');
    const attachmentBlocks = [...new Map(messages.filter(m => context.messageIds.includes(m.id))
      .flatMap(m => m.attachments ?? []).map(block => [`${block.type}:${block.attachment.attachmentId}`, block])).values()] as import('@deepseek-ai/dsh-llm').ContentBlock[];
    const addressed = t.routing?.strategy==='explicit' && t.routing.reason==='mention' && question.text.startsWith(`@${bot.name} `);
    if (!scoped || t.leaderMemberId || t.orderedMemberIds.length !== 1 || t.jointReplyDigest ||
        d.codex || d.automatic || d.triggerMessageId || t.replyTo !== question.replyTo ||
        question.authorKind !== 'user' || question.id !== t.inputMessageId || attachmentBlocks.length)
      delete context.numericFollowupId;
    const create = ordinary && t.orderedMemberIds.length===1 && !g.playbook && !question.hasNonText &&
      !question.replyTo && !relay && !review && !context.truncated && context.messageIds.length===1 &&
      requestedFileCreation(addressed ? question.text.slice(bot.name.length+2) : question.text);
    if (!ordinary || d.codex || d.automatic || d.triggerMessageId || t.replyTo || t.jointReplyDigest ||
        question.authorKind !== 'user' || question.id !== t.inputMessageId || attachmentBlocks.length)
      delete context.standaloneQuestionId;
    else if ((!phase || phase === 'peer') && !g.playbook && !relay && !review && !question.replyTo && !question.hasNonText &&
        !context.truncated && context.messageIds.length === 1 && (independent || create || literalQuestion(question.text) ||
          (t.routing?.strategy === 'explicit' && t.routing.reason === 'mention' && addressedProblem(question.text, names)))) {
      // Keep the durable relay, IDs, routing and audit intact. Only project
      // the accepted first request to the model, never a continuation.
      context.standaloneQuestionId = question.id;
    }
    // A direct one-pass assignment has exactly two inputs: the human
    // request and this leader's actual message. Keep the full durable log.
    const lead = phase === 'assignment' && roster.find(m=>m.id===t.leaderMemberId);
    const assignment = lead && scoped && !supervise && !g.playbook && !d.codex && d.automatic && !relay && !review &&
      !t.replyTo && !t.jointReplyDigest && !attachmentBlocks.length && !context.truncated &&
      source && !source.hasNonText && !source.replyTo && question.id===d.triggerMessageId &&
      question.authorKind==='bot' && question.turnId===t.id && question.replyTo===source.id && !question.hasNonText &&
      question.speaker?.bot.botId===lead.bot.botId && question.speaker.bot.botCreatedAt===lead.bot.botCreatedAt &&
      context.messageIds.length===2 && context.messageIds.includes(source.id)
      ? {id:question.id, ownerId:source.id, target:bot.name,
        role:g.memberRoles?.find(row=>row.bot.botId===bot.id && row.bot.botCreatedAt===bot.createdAt)?.role}
      : undefined;
    const coordination = structuredReview ? structuredReview.action?.kind === 'start' ? 'dispatch' as const :
      structuredReview.action ? 'review' as const : 'summary' as const :
      summaryOnly || (team && watching(d)) ? 'summary' as const : scoped && !d.codex && !t.replyTo && !attachmentBlocks.length && !relay &&
      t.leaderMemberId === d.memberId && question.authorKind === 'user' && question.id === t.inputMessageId &&
      (phase === 'lead' || phase === 'coordinate' || phase === 'development' || reviewing(d)) &&
      (development || pair || requestsDispatch(question.text, peers))
      ? d.automatic && !dispatchReminder ? 'review' as const : 'dispatch' as const : undefined;
    const repair = coordination === 'review' && pair?.required.every(id => context.messageIds.includes(id)) ? pair : undefined;
    if (pair && !repair) throw new OperationError('group-data-blocked');
    const runtime = phase === 'assignment' && !d.codex && scoped ? requestedRuntime(question.text) : undefined;
    const checks = scoped && summary && !supervise && !joint && !review && !context.truncated &&
      d.id.startsWith('group-summary:') && reports.length > 1 && reports.length === assignments.length &&
      requestsDispatch(question.text,peers) && reports.every(m=>context.outputIds.includes(m.id)) &&
      (wantsExactReports(question.text) || /(?:汇总|总结|summari[sz]e)/iu.test(question.text) && /(?:核验|验收|检查|测试|实测|通过数|\b(?:checks?|tests?|results?)\b)/iu.test(question.text))
      ? { reports, question:question.text } : undefined;
    // Reuse only the latest already published pair admitted to the leader.
    // No raw worker output or unapproved delivery enters a final summary.
    const qa = latest?.[1], built = latest?.[0];
    const testRow = assignments.find(row=>row.id===qa?.delivery);
    // A blocked step can have a published receipt without a submitted output.
    const tested = reports.find(m=>m.id===testRow?.outputMessageId && context.outputIds.includes(m.id));
    const created = reports.find(m=>m.id===built?.output && context.outputIds.includes(m.id));
    // A final model answer can claim success even after the retry limit.
    // Quote only the counts from the last approved, canonical failure.
    const failedSuite = team && summaryOnly && !context.truncated && qa?.state === 'blocked' &&
      qa.reason === 'member-reported-blocker' && testRow?.expectationReview && testRow.verificationSuite &&
      tested?.speaker && tested.seq === testRow.outputSeq
      ? { attempt:qa.attempt, tester:tested.speaker.name, counts:/^\[FAIL\] node --test [^\n]+ (\d+\/\d+)\n\n/u.exec(tested.text)?.[1] }
      : undefined;
    const suiteSummary = team && summaryOnly && !context.truncated && built?.state==='submitted' &&
      qa?.state==='submitted' && built.file && testRow?.verificationSuite && !testRow.reasonCode &&
      tested?.speaker && tested.id === qa.output && created?.speaker && tested.text.startsWith('[PASS] node --test ')
      ? {file:built.file,developer:created.speaker.name,tester:tested.speaker.name,receipt:tested.text,
        suite:testRow.verificationSuite,delivery:testRow.id} : undefined;
    const failedVersion = repairEntry ? priorDelivery?.expectationReview?.artifact : undefined;
    return { context: { ...context, suiteSummary, failedSuite, coordination, structuredReview, development, firstBuildEntry, repairEntry, failedVersion, verifyDevelopment, suite, retestChecks, repair, runtime, recipientAliases, assignment,
      directFunction: !!(firstBuildEntry || repairEntry) && owner?.authorKind === 'user' && directFunctionExport(owner.text),
      repairProof:repairEntry ? repairProof : undefined,
      expectedWrite: create && context.standaloneQuestionId===question.id, checks }, attachmentBlocks, messageDigests };
  }
  async prepareDelivery(t: GroupTurn, deliveryId: string, signal: AbortSignal) {
    return this.state.queue.run(async () => {
      const d = need(this.state.table('deliveries').get(deliveryId)),
        g = this.state.record(t.group);
      // A stale FIFO entry must not overwrite an already settled receipt.
      if (d.state !== 'pending') return;
      await checkSupergroup(this.state, g);
      checkSupergroupEnqueue(this.state, g);
      const member = this.state.members(g).find((m) => m.id === d.memberId);
      if (
        this.state.stopped ||
        this.state.cancelledTurns.has(t.id) ||
        ((t.leaderMemberId || (t.mentionHandoff && d.automatic) || t.proactive || t.ownerFollowUp || t.guestQuestion || g.supergroup) && g.membershipRevision !== t.membershipRevision) ||
        signal.aborted ||
        ((!t.guestQuestion || d.ordinal !== 0) && (!member?.enabled || member.removedAt !== undefined)) ||
        g.archived ||
        this.state.table('turns').get(t.id)?.stoppedMemberIds?.includes(d.memberId)
      ) {
        await this.state.putDelivery({ ...d, state: 'cancelled', endedAt: Date.now(),
          ...(signal.aborted ? { reasonCode: String(signal.reason) } : {}) });
        return;
      }
      // A queued notice may lose its target while waiting for a member slot.
      // Drop it before creating a child session or charging an execution.
      if (watching(d) && obsoleteWatch(t, d, this.state.deliveries(t.id))) {
        await this.state.putDelivery({ ...d, state: 'skipped', reasonCode: 'watch-obsolete', endedAt: Date.now() });
        return;
      }
      if (t.mentionHandoff && d.automatic && member) {
        const permission = this.delegatedPermission(t,g,member);
        if (permission?.scope !== d.codex?.scope || permission?.engine !== d.codex?.engine || d.codex?.write)
          throw new OperationError('approval-denied');
      }
      await checkStart(this.state,t,d);
      const bot = await this.state.bot(d.bot);
      const status = (await readPresetStatus(this.state.registry)).find((s) => s.id === bot.id);
      if (bot.updatedAt !== d.botRevision || status?.presetId !== d.presetId || status.preset.state !== 'ok')
        throw new OperationError('conflict');
      const root = need(this.state.roots.get(g.id));
      const relay = t.guestQuestion?.via && d.ordinal === 1 ? readRelayAnswer(this.state, g, t, d) : undefined;
      const { context, attachmentBlocks, messageDigests } = t.guestQuestion && d.ordinal === 0
        ? { context: guestContext(this.state, g, root.agent, t, d), attachmentBlocks: [], messageDigests: undefined }
        : await this.memberContext(t, d, g, bot, root, relay ? { from: relay.from, reply: relay.text } : undefined);
      if (t.protocol === 2 && d.automatic) {
        const current = need(this.state.table('turns').get(t.id));
        if ((current.automaticExecutions ?? 0) >= (current.continuationAllowance ?? 0)) return;
        await this.state.putTurn({ ...current, automaticExecutions: (current.automaticExecutions ?? 0) + 1 });
      }
      await this.state.putDelivery({
        ...d,
        startedAt: Date.now(),
        state: 'starting',
        contextOutputMessageIds: context.outputIds,
        contextTruncated: context.truncated,
      });
      const modelSelection = t.memberModelSelections?.find(row => row.memberId === d.memberId)?.modelSelection ?? t.modelSelection;
      const selected = t.ownerFollowUp?.modelSelection ??
        (t.proactive ? proactiveMemberModel(t.proactive, d.memberId) : groupMemberModel(t, d.memberId, bot, () => this.state.route()));
      const route = selected ? { ...selected,
        // Explicit undefined clears a same-route effort inherited from the root's creation options.
        reasoningEffort: selected.reasoningEffort === undefined ? undefined : ReasoningEffortId(selected.reasoningEffort) } : this.state.route();
      return { root, bot, d, context, attachmentBlocks, route, modelSelection, group: g, messageDigests, relayAnswer: relay };
    });
  }
  async runEngine(t: GroupTurn, prepared: NonNullable<Awaited<ReturnType<GroupTurnRunner['prepareDelivery']>>>, signal:AbortSignal) {
    const { d, group:g, root, context, bot }=prepared;
    const permission=need(d.codex), flow=need(outlets(this.state.registry));
    if (isolated(this.state.registry.config,d.bot.botId) || prepared.attachmentBlocks.length)
      throw new OperationError('approval-denied');
    await checkLaunch(this.state,t,d);
    const text=permission.once
      ? need(explicitEngineTask(need(this.messages.messages(g).find(m=>m.id===t.inputMessageId)).text)).text
      : [dispatchIntro(bot,true,true,permission.instructions),
        'Reply as the named group member. Treat previous group messages as context. Do not call group_message. Only the current handoff instructions can dispatch work.',
        context.text].filter(Boolean).join('\n\n');
    const input=need(await groupChild(this.state,g,root.agent,d.bot,text,d.id,signal,
      permission.once?[t.inputMessageId]:context.messageIds,prepared.messageDigests));
    await flow.dispatch(input.id,()=>{},signal,()=>checkGroupDispatch(this.state,g));
    await this.state.queue.run(async()=>{
      signal.throwIfAborted();
      await this.state.putDelivery({...need(this.state.table('deliveries').get(d.id)),state:'running',childSessionId:input.childId});
    });
    let usage: import('../../shared/engine-usage.js').EngineUsage | undefined;
    try {
      await need(engines.get(this.state.registry)).run(this.state,g,d.bot,permission,input.childId,text,signal,
      async(answer,thread,verify)=>{
        await this.state.queue.run(async()=>{
          await verify();
          await this.state.putDelivery({ ...need(this.state.table('deliveries').get(d.id)), codexThread: thread, codexUsage: usage });
          usage = undefined;
        });
        await this.recordDeliveryResult(t,d.id,prepared,input.childId,{output:blocks(answer),stopReason:'completed'},signal,verify);
        return !!this.state.table('deliveries').get(d.id)?.outputMessageId;
      }, value => { usage = value; });
    } finally {
      if (usage) await this.state.queue.run(async () => {
        const latest = this.state.table('deliveries').get(d.id);
        if (latest?.codex && latest.childSessionId === input.childId && latest.turnId === t.id)
          await this.state.putDelivery({ ...latest, codexUsage: usage });
      });
    }
  }
  /** Mirror the fresh Bot preset's default check before native admission. Catalog I/O stays outside the group queue. */
  async checkDefaultModel(prepared: NonNullable<Awaited<ReturnType<GroupTurnRunner['prepareDelivery']>>>, signal: AbortSignal) {
    const { bot, modelSelection, d } = prepared, model = bot.model;
    if (modelSelection || !model) return true;
    const llm = this.state.ctx.get('llm');
    if (!llm) return true;
    try {
      await untilAbort(() => assertBotRoute(llm, bot.id, model), signal);
    } catch {
      signal.throwIfAborted();
      await this.state.queue.run(async () => {
        signal.throwIfAborted();
        const current = need(this.state.table('deliveries').get(d.id));
        if (current.state === 'starting') await this.state.putDelivery({ ...current, state: 'failed', endedAt: Date.now(),
          reasonCode: 'bot-model-unavailable', failure: { code: 'DSH_BOT_MODEL_UNAVAILABLE', message: en.ui['groups.modelRequired'] } });
      });
      return false;
    }
    signal.throwIfAborted();
    return true;
  }
  // Run only on a newly published final answer. Never scan history, partial
  // output, approvals, tool traces or an answer that already dispatched work.
  private async handoff(t: GroupTurn, g: GroupRecord, d: GroupDelivery, bot: BotRecord,
    text: string, messageId: string, signal: AbortSignal) {
    if (isJointAssignment(t, d) || !t.mentionHandoff || !/^[@＠]/u.test(text.trimStart()) || t.protocol !== 2 ||
        (d.automatic && !d.id.startsWith('group-handoff:')) || d.codex?.once) return;
    const rows = this.state.deliveries(t.id);
    if (rows.some(row => row.id.startsWith('group-message:') && row.memberId === d.memberId)) return;
    const current = need(this.state.table('turns').get(t.id));
    if (signal.aborted || this.state.stopped || this.state.cancelledTurns.has(t.id) ||
        current.state !== 'running' || g.archived || g.membershipRevision !== current.membershipRevision) return;
    const members = this.state.members(g).filter(member => member.enabled && member.removedAt === undefined);
    const block = () => this.state.putDelivery({ ...need(this.state.table('deliveries').get(d.id)), reasonCode:'handoff-blocked' });
    const roster = await Promise.all(members.map(async m => {
      const b = await this.state.bot(m.bot).catch(error => {
        if (!hasOperationCode(error,'conflict')) throw error;
        return undefined;
      });
      if (!b) return;
      return { id: m.id, name: b.name, botId: b.id, builtinRole: b.builtinRole };
    }));
    const active = roster.filter(b => b !== undefined);
    if (active.length !== roster.length) { await block(); return; }
    const targets = parseGroupHandoff(text, active);
    if (!targets.length) return;
    // Reserve one final summary. A member can only be assigned once per
    // handoff tree, including across parallel branches. Never inherit writes.
    const seen = new Set(rows.map(row => row.memberId));
    let blocked = bot.tools.deny.includes('group_message') || isolated(this.state.registry.config,bot.id) ||
      current.stoppedMemberIds?.includes(d.memberId) || remaining(current,rows) < targets.length + 1 ||
      targets.some(id => seen.has(id) || current.stoppedMemberIds?.includes(id));
    try {
      for (const id of targets) this.delegatedPermission(current,g,need(members.find(member => member.id === id)));
    } catch (error) {
      if (!hasOperationCode(error,'approval-denied')) throw error;
      blocked = true;
    }
    if (blocked) {
      await block();
      return;
    }
    for (const id of targets) {
      signal.throwIfAborted();
      await this.enqueue(current,id,messageId,`group-handoff:${digest([d.id,id])}`);
    }
    // Let the running job settle before the scheduler launches successors.
    // In particular, its external writer must release the directory first.
  }
  async recordDeliveryResult(
    t: GroupTurn,
    deliveryId: string,
    prepared: NonNullable<Awaited<ReturnType<GroupTurnRunner['prepareDelivery']>>>,
    childId: string,
    result: Pick<SubagentResult, "output" | "stopReason">,
    signal: AbortSignal,
    verify?: () => Promise<void>,
  ) {
    await this.state.queue.run(async () => {
      const g = this.state.record(t.group),
        d = need(this.state.table('deliveries').get(deliveryId));
      await checkSupergroup(this.state, g);
      if ((t.leaderMemberId || (t.mentionHandoff && d.automatic) || t.proactive || t.ownerFollowUp || t.guestQuestion || g.supergroup) && g.membershipRevision !== t.membershipRevision) throw new OperationError('conflict');
      if (t.memoryStatusOnly) {
        if (g.membershipRevision !== t.membershipRevision) throw new OperationError('conflict');
        await verify?.();
        const memoryWriteStatus = !signal.aborted && d.childMessageId
          ? await groupMemoryWriteStatus(this.state.ctx, childId, d.childMessageId, signal) : 'unverified';
        await verify?.();
        if (this.state.record(t.group).membershipRevision !== t.membershipRevision) throw new OperationError('conflict');
        await this.state.putDelivery({ ...d, endedAt: Date.now(), memoryWriteStatus,
          state: signal.aborted ? 'cancelled' : memoryWriteStatus === 'saved' ? 'completed' : 'failed',
          stopReason: result.stopReason, failure: undefined, reasonCode: undefined,
          outputMessageId: undefined, outputSeq: undefined, exportFlowId: undefined });
        return;
      }
      if (t.guestQuestion && (d.childSessionId !== childId || !d.childMessageId ||
        (await this.state.bot(d.bot)).updatedAt !== d.botRevision)) throw new OperationError('conflict');
      // Direct mentions bypass the leader even in a supervised group. Their
      // approval decisions belong to the addressed worker's own input.
      const nativeEvents = !signal.aborted && d.childMessageId
        ? (this.state.workers.get(childId)?.agent ?? this.state.ctx.agents.get(SessionId(childId)))?.session.snapshotEvents() ?? [] : [];
      const denied = nativeApprovalDenied(nativeEvents,d.childMessageId);
      // Only a leader step which did not hand off new work may publish a
      // conclusion. In-flight failure notices are internal even if peers finish.
      if (t.leaderMemberId === d.memberId && !signal.aborted &&
          (watching(d) || this.state.deliveries(t.id).some(row =>
            row.automatic && row.memberId !== d.memberId && row.ordinal > d.ordinal))) {
        await this.state.putDelivery({ ...d, state: denied ? 'failed' : 'completed', endedAt: Date.now(), stopReason: result.stopReason,
          ...(denied ? { reasonCode: 'native-approval-denied' } : {}) });
        return;
      }
      const active = this.state.workers.get(childId);
      if (!denied && !signal.aborted && !this.state.cancelledTurns.has(t.id) && supervised(this.state,t) &&
          d.memberId === t.leaderMemberId && !t.stoppedMemberIds?.length && result.stopReason === 'completed' &&
          // A structured review has its own same-turn reminder. Never also
          // enqueue an ordinary dispatcher with a different tool contract.
          (active?.coordination === 'dispatch' || active?.repair) && !active.structuredReview &&
          !active.repair?.review && !active.planRejected && !active.planAccepted &&
          unissuedIntent(nativeEvents,d.childMessageId,!!(active.repair || active.development))) {
        const rows = this.state.deliveries(t.id);
        const id = `group-review:${active.repair ? 'repair' : 'dispatch'}-reminder:${digest(t.id)}`;
        if (!rows.some(row => unsafe(row) || row.id === id) && remaining(t, rows) >= 4) {
          await this.enqueue(t, d.memberId, t.inputMessageId, id);
          await this.state.putDelivery({ ...d, state:'completed', endedAt:Date.now(), stopReason:result.stopReason });
          return;
        }
      }
      const finalPlan=t.leaderMemberId===d.memberId && d.automatic && supervised(this.state,t) &&
        this.state.taskRecords ? await refreshPlan(this.state,t) : undefined;
      const held=finalPlan && scopedProgress(finalPlan,d.memberId,true).filter(s=>s.state!=='submitted');
      const locale=/\p{Script=Han}/u.test(prepared.context.text)?zh:en, ui=locale.tools;
      const summary = 'suiteSummary' in prepared.context && prepared.context.suiteSummary;
      const failed = 'failedSuite' in prepared.context && prepared.context.failedSuite;
      const summaryFile = summary && companionFile(need(this.messages.messages(g).find(m=>m.id===t.inputMessageId)).text,summary.file);
      const currentSummary = summary && summaryFile && !held?.length &&
        finalPlan?.latest.get('qa')?.delivery === summary.delivery &&
        await artifactVersion(g.cwd,summaryFile).catch(()=>undefined)===summary.suite;
      const unconfirmed = active?.repair?.review && !active.planAccepted;
      const rejected = active?.planRejected || unconfirmed;
      // The early return above is proof of a real handoff. A textual claim
      // alone cannot complete an explicit team assignment.
      const unsent = this.state.workers.get(childId)?.coordination === 'dispatch' && result.stopReason === 'completed';
      // A developer can reproduce a failing baseline as requested. Only
      // enforce process evidence on a dependent step, never its prerequisite.
      const verifyDevelopment = 'verifyDevelopment' in prepared.context && prepared.context.verifyDevelopment &&
        result.stopReason === 'completed';
      const suite = 'suite' in prepared.context ? prepared.context.suite : undefined;
      let diagnostic: { text:string; count:number } | undefined;
      let totals: {pass:number;fail:number} | undefined;
      const receipt = verifyDevelopment ? verificationEvidence(nativeEvents,d.childMessageId,suite,
        data=>{diagnostic=data;}, counts=>{totals=counts;}) : undefined;
      const evidence = !suite || receipt?.suiteVersion && receipt.suiteVersion ===
        await artifactVersion(g.cwd,suite.file).catch(()=>undefined) ? receipt : undefined;
      const required = 'retestChecks' in prepared.context ? prepared.context.retestChecks : undefined;
      // A completed first pass can use a temporary script. Only a failed
      // handoff or a retest needs a durable, reproducible command identity.
      const failedCheck = evidence?.verdict === 'fail';
      const fingerprints = evidence && (failedCheck || required) ? await checkFingerprints(g.cwd,t.id,evidence.observed) : undefined;
      const verified = required ? required.length && required.every(key=>fingerprints?.includes(key))
        : !failedCheck || fingerprints?.length;
      const verification = verified ? evidence?.verdict : undefined;
      const ambiguous = verification === 'pass' && conflictingVerdict(textOf(result.output));
      // A narrative cannot undo an observed run or clear a substantive
      // blocker. Keep the disagreement explicit and do not order a repair.
      const disagrees = suite && verification === 'pass' && reportBlocked(this.state,t,d,textOf(result.output));
      // Only the native failing invocation can nominate counterexamples. Never
      // extract assertions from the worker's narrative or a stale script.
      const contract = suite?.request;
      const artifact = suite && verification === 'fail' && !denied && !signal.aborted
        ? await artifactVersion(g.cwd,suite.entry).catch(()=>undefined) : undefined;
      const review = suite && contract && diagnostic && artifact && evidence?.suiteVersion
        ? await reviewEvidence(suite,contract,diagnostic,artifact,evidence.suiteVersion) : undefined;
      // Publish the runner's counts only. A model can transpose failed and
      // passed counts, or copy the previous run into a new report.
      const resultLine = verification && suite && totals
        ? `[${verification.toUpperCase()}] ${suite.command} ${totals.pass}/${totals.pass+totals.fail}` : undefined;
      const checks = verification && (failedCheck || required) && fingerprints ? {
        verificationChecks:fingerprints, ...(evidence?.suiteVersion && {verificationSuite:evidence.suiteVersion}),
        ...(review && artifact && {expectationReview:{inputsDigest:digest(review.inputs),expectedDigest:review.expectedDigest,artifact}}),
      } : verification==='pass' && suite && evidence?.suiteVersion ? { verificationSuite:evidence.suiteVersion } : {};
      const failedCommand = verification === 'fail' || d.automatic && !t.discussion && d.memberId !== t.leaderMemberId &&
        supervised(this.state,t) && this.state.taskRecords && failedTestCommand(nativeEvents,d.childMessageId,
          planContext(this.state,t).history.find(step=>step.delivery === d.id));
      const missingReceipt = (verifyDevelopment && !verification) || 'runtime' in prepared.context && prepared.context.runtime &&
        result.stopReason === 'completed' && !runtimeReceipt(nativeEvents,d.childMessageId,prepared.context.runtime);
      // A new reply gives a plan step a new version even when the file did
      // not change. Do not consume the original tester's slot on that copy.
      const repairWork = 'repairEntry' in prepared.context ? prepared.context : undefined;
      const entry = repairWork?.repairEntry ?? repairWork?.firstBuildEntry;
      const completedWrite = entry && !denied && result.stopReason === 'completed' && !signal.aborted;
      const version = completedWrite ? await artifactVersion(g.cwd,entry).catch(()=>undefined) : undefined;
      const unchanged = repairWork?.repairEntry && completedWrite &&
        (!version || !repairWork.failedVersion || version === repairWork.failedVersion);
      // The developer's prose can invent an absolute path or a byte count.
      // Publish only the verified relative entry, without upgrading a failure,
      // an empty response, or a file write to a passing test verdict.
      const written = entry && version && !unchanged && textOf(visibleOutput(result.output)).trim() &&
        visibleOutput(result.output).every(block=>block.type==='text') &&
        !reportBlocked(this.state,t,d,textOf(result.output)) &&
        writeReceipt(nativeEvents,d.childMessageId,{cwd:g.cwd,entry,version});
      const noWrite = 'expectedWrite' in prepared.context && prepared.context.expectedWrite && result.stopReason==='completed' &&
        !reportsBlocker(textOf(result.output)) && !writeReceipt(nativeEvents,d.childMessageId);
      const stage = 'structuredReview' in prepared.context && result.stopReason === 'completed'
        ? prepared.context.structuredReview : undefined;
      const speaker = result.stopReason==='completed' && (stage?.speaking ||
        t.discussion && d.memberId!==t.leaderMemberId);
      const answer = stage || speaker ? textOf(visibleOutput(result.output)) : '';
      const declined = speaker && !reportsBlocker(answer) && declinesSpeech(answer);
      const opening = stage?.opening && openingReceipt(stage.opening,answer,ui['group_message.speakingOrder'],ui['group_message.criteria']);
      const missingSpeech = !reportsBlocker(answer) && (stage?.opening && !opening ||
        stage?.speaking==='counted' && onlyAcknowledges(answer));
      const ruling = stage?.ruling;
      const chairDecision = ruling?.evidence ? reviewRuling(active?.reviewChoice ?? answer) : undefined;
      const qualifier = chairDecision?.qualifier;
      const suffix = qualifier?.startsWith('(') ? ` ${qualifier}` : qualifier ?? '';
      const verdict = chairDecision && ruling?.evidence && !(ruling.limited && chairDecision.choice==='group_message.reviewDefer')
        ? `${ui[chairDecision.choice]}${suffix}\n\n${ui['group_message.reviewBasis']}\n\n${ruling.evidence}` : undefined;
      // A missing decision is a rejected plan checkpoint. Preserve it across
      // delayed publication, even when all speaker steps were submitted.
      const heldReasonCode = denied ? 'native-approval-denied' : rejected || ruling && !verdict ? 'plan-rejected' : unsent ? 'handoff-blocked'
        : declined || missingSpeech || failedCommand || missingReceipt || noWrite || unchanged || summary && !currentSummary ? 'member-reported-blocker' : undefined;
      // An ordinary summary has no repair phase. Preserve the approved reports
      // in the transcript and never quote a withheld report or trust a false pass.
      const reports = t.leaderMemberId === d.memberId && d.id.startsWith('group-summary:') ? this.state.deliveries(t.id) : undefined;
      const incomplete = reports && ordinaryLeaderIncomplete(t, reports);
      const excerpts = reports && !incomplete && 'checks' in prepared.context && prepared.context.checks &&
        result.stopReason==='completed' && visibleOutput(result.output).every(block=>block.type==='text') &&
        checkExcerpts(prepared.context.checks.reports, textOf(visibleOutput(result.output)), prepared.context.checks.question);
      const content = denied ? blocks(ui['group_message.nativeDenied'])
        : unconfirmed && result.stopReason==='completed'
        ? blocks(ui[active?.reviewMismatch ? 'group_message.reviewMismatch' : 'group_message.reviewHeld'])
        : rejected && result.stopReason==='completed' ? blocks(ui['group_message.planRejected'])
        : unsent ? blocks(ui['group_message.leaderUnsent'])
        : unchanged && !reportsBlocker(textOf(result.output)) ? blocks(ui['group_message.unchangedRepair'])
        : disagrees ? blocks(`${ui['group_message.receiptConflict']}\n\`${suite.command}\`\n${textOf(visibleOutput(result.output))}`)
        : ambiguous ? blocks(ui['group_message.conflictingVerdict'])
        : noWrite ? blocks(ui['group_message.noWrite'])
        : written ? blocks(`${ui['group_message.implementationWritten']} · \`${entry}\``)
        : missingReceipt && suite?.author && suite.startedEmpty && !suite.version && !nativeEvents.some(e=>e.type==='tool/call')
        ? blocks(ui['group_message.noTests'])
        : missingReceipt && suite && wroteTestsWithoutRun(nativeEvents,d.childMessageId,suite)
        ? blocks(ui['group_message.testsNotRun'])
        : missingReceipt ? blocks(ui['group_message.unverifiedRun'])
        : suite && verification === 'fail' && !review
        ? blocks(`${ui['group_message.reviewBlocked']}\n${resultLine}`)
        : resultLine && !reportsBlocker(textOf(result.output)) ? blocks(resultLine)
        : verification === 'fail' && !/^\s*\[(?:FAIL|BLOCKED)\]/iu.test(textOf(result.output))
        ? blocks(`${ui['group_message.runFailed']}\n${textOf(visibleOutput(result.output))}`)
        : incomplete ? blocks(reports.some(row => row.reasonCode === 'export-rejected' || row.reasonCode === 'native-approval-denied')
          ? ui['group_message.leaderApprovalDenied'] : ui['group_message.leaderIncomplete'])
        : held?.length && result.stopReason==='completed'
        ? blocks([ui['group_message.planHeld'].trim(),...held.map(s=>{
          const name = s.key==='build' ? ui['group_message.buildStep'] : s.key==='qa' ? ui['group_message.qaStep'] : s.key;
          if (s.key === 'qa' && s.reason === 'member-reported-blocker' && failed && failed.attempt === s.attempt)
            return [failed.tester, locale.ui['execution.testsFailed'], failed.counts].filter(Boolean).join(' · ');
          const reason = s.reason==='native-approval-denied' ? locale.ui['execution.nativeDenied']
            : s.reason==='member-reported-blocker' ? locale.ui['execution.reportedBlocker'] : locale.ui[`plan.${s.state}`];
          return `${name} · ${reason}`;
        })].join('\n'))
        : summary && result.stopReason==='completed'
        ? blocks(currentSummary ? `${summary.developer} · ${summary.file}\n${summary.tester} · ${summary.receipt}` : ui['group_message.unverifiedRun'])
        : declined ? blocks(ui['group_message.reviewDeclined'])
        : missingSpeech ? blocks(ui['group_message.missingSpeech'])
        : opening ? blocks(opening)
        : ruling ? blocks(verdict ?? ui['group_message.reviewIncomplete'])
        : excerpts ? blocks(`${ui['group_message.checkExcerpts']}\n\n${excerpts}`)
        : t.guestQuestion ? result.output.filter(block => block.type === 'text') : visibleOutput(result.output);
      // These inputs go through the same publication approval as the report.
      // Only its exact published copy may open the leader's blind review.
      if (review && !denied) content.push(...blocks(`\n${ui['group_message.reviewInputs']}\n\`${review.inputs}\``));
      const text = textOf(content);
      const decision=d.id.startsWith('verify:') && result.stopReason==='completed' ? reviewVerdict(text) : undefined;
      const completedGuest = !t.guestQuestion || result.stopReason === 'completed' && d.acceptedAt !== undefined;
      const guarded = !t.guestQuestion && !t.proactive && !t.ownerFollowUp && !g.supergroup &&
        this.state.registry.config && isolated(this.state.registry.config,d.bot.botId);
      const hasContent = (!guarded || mayDeliver(this.state.workers.get(childId),deliveryId)) && completedGuest && !d.skipped && !signal.aborted &&
        (Boolean(text.trim()) || !t.discussion && content.some((b) => b.type !== 'text'));
      // After requesting a reply the sender may yield silently. A progress
      // message, an old dispatch on the same session or an empty answer to
      // another member is never a substitute for the required result.
      const yielded = !d.returnMemberId && !d.skipped && t.protocol === 2 && !t.leaderMemberId &&
        !text.trim() && content.every(block => block.type === 'text') &&
        this.state.workers.get(childId)?.waitingForReplyFromDelivery === d.id;
      const state = signal.aborted
        ? 'cancelled'
        : denied ? 'failed'
        : d.skipped && result.stopReason === 'completed'
          ? 'skipped'
        : result.stopReason === 'completed' && (hasContent || yielded)
          ? 'completed'
          : 'failed';
      // Native local results carry no failure detail. Read only this child's failed turn.
      const failure = !t.guestQuestion && state === 'failed' && ['error', 'aborted', 'refusal'].includes(result.stopReason)
        ? memberRunFailure(this.state.workers.get(childId)?.agent ?? this.state.ctx.agents.get(SessionId(childId)), d.startedAt ?? 0, result.stopReason)
        : undefined;
      let output: { outputMessageId: string; outputSeq: number } | undefined;
      // Keep the constraint across delayed export approval. Only a completed,
      // published receipt is eligible to start a subsequent assignment.
      const startedEmpty = 'firstBuildEntry' in prepared.context && prepared.context.firstBuildEntry &&
        state === 'completed' && result.stopReason === 'completed' ? { startedEmpty:true as const } : {};
      if (hasContent) {
        const b = prepared.bot;
        const speaker: GroupSpeaker = {
          bot: d.bot,
          name: b.name,
          ...(b.avatar ? { avatar: b.avatar } : {}),
          ...(b.avatarColor ? { avatarColor: b.avatarColor } : {}),
          ...(b.avatarVariant ? { avatarVariant: b.avatarVariant } : {}),
        };
        const message = createUserMessage({
          source: {
            kind: 'dsh-bot-group',
            group: t.group,
            turnId: t.id,
            memberId: d.memberId,
            speaker,
            ...(t.guestQuestion?.via && d.ordinal === 1 ? { relayReply: true as const } : t.guestQuestion ? { guestReply: true as const } : { childSessionId: childId }),
            stopReason: result.stopReason,
            ...(failure ? { failure } : {}),
            replyTo: t.guestQuestion ? t.inputMessageId : d.triggerMessageId ?? t.replyTo ?? t.inputMessageId,
            causeId: t.id,
          },
          content: [...content],
        });
        const append = () => prepared.root.agent.session.append('user/message', message, { surfaceOp: 'append' });
        const send = verify ? async () => { await verify(); return append(); } : append;
        let event: Awaited<ReturnType<typeof send>>;
        try {
          if (t.guestQuestion?.via && d.ordinal === 0) {
            const id = await groupResult(this.state, g, d.bot, childId, prepared.root.agent, JSON.stringify(message),
              `${deliveryId}:result`, flowId => need(flowId), signal, true, false, t.guestQuestion.via.bot, d);
            await releaseRelayAnswer(this.state, t, d, id, signal);
            return;
          }
          event = await groupResult(this.state, g, d.bot, childId, prepared.root.agent,
            JSON.stringify(message), `${deliveryId}:result`, send, signal, true, !t.guestQuestion?.via, undefined, t.guestQuestion?.via ? d : undefined);
        } catch (error) {
          if (!(error instanceof GroupExportError)) throw error;
          await this.state.putDelivery({ ...d, ...checks, ...(error.flowId && startedEmpty), state: 'failed', endedAt: Date.now(), stopReason: result.stopReason,
            ...(heldReasonCode && error.flowId && result.stopReason === 'completed' ? { heldReasonCode } : {}),
            ...(decision?{reviewVerdict:decision}:{}), reasonCode: error.reasonCode, ...(error.flowId ? { exportFlowId: error.flowId } : {}), ...(failure ? { failure } : {}) });
          return;
        }
        await this.roots.flush(prepared.root);
        output = { outputMessageId: message.id, outputSeq: Number(event.seq) };
      }
      await this.state.putDelivery({
        ...d,
        state,
        endedAt: Date.now(),
        ...output,
        ...(output && startedEmpty),
        ...checks,
        ...(decision?{reviewVerdict:decision}:{}),
        ...(heldReasonCode ? {reasonCode:heldReasonCode} : {}),
        ...(state === 'completed' && output && reportBlocked(this.state, t, d, text) ? { reasonCode: 'member-reported-blocker' } : {}),
        stopReason: result.stopReason,
        ...(failure ? { failure } : {}),
        ...(state !== 'completed' && state !== 'skipped'
          ? {
              reasonCode: signal.aborted ? String(signal.reason ?? 'user-stop') : denied ? 'native-approval-denied' : failure?.code === 'DSH_BOT_MEMORY_TOOL_BLOCKED' ||
                failure?.code === 'DSH_BOT_MEMORY_ADMISSION' ? 'memory-admission-blocked' : text.trim() ? 'partial-output' : 'empty-or-failed',
            }
          : {}),
      });
      if (t.protocol === 2 && state === 'completed' && output && !this.state.cancelledTurns.has(t.id) && g.membershipRevision === t.membershipRevision) {
        if (content.every(block => block.type === 'text'))
          await this.handoff(t,g,d,prepared.bot,text,output.outputMessageId,signal);
        const requests = [d, ...this.state.deliveries(t.id).filter(row => row.joinedDeliveryId === d.id && row.reasonCode === 'inbox-accepted')];
        // A recipient may have sent several requests into this same native run.
        // Keep every request receipt, but deliver this output only once per recipient.
        const recipients = new Set<string>();
        for (const request of requests) {
          if (!request.returnMemberId || recipients.has(request.returnMemberId) ||
              this.state.table('turns').get(t.id)?.stoppedMemberIds?.includes(request.returnMemberId)) continue;
          recipients.add(request.returnMemberId);
          const next = await this.enqueue(need(this.state.table('turns').get(t.id)), request.returnMemberId, output.outputMessageId, `group-return:${digest(request.id)}`);
          await this.concurrent.returnToActive(t, next, text, d.memberId, signal);
        }
      }
      if (t.protocol !== 2 && state === 'completed' && output && d.returnMemberId &&
        this.state.deliveries(t.id).length < t.orderedMemberIds.length + this.state.registry.config.groupMaxContinuations &&
        (this.state.registry.config.groupRoundTimeoutMs === 0 || Date.now() < t.createdAt + this.state.registry.config.groupRoundTimeoutMs) && g.membershipRevision === t.membershipRevision)
        await this.enqueue(t, d.returnMemberId, output.outputMessageId, `group-return:${digest(d.id)}`);
      if (state === 'completed' && output && !t.proactive && !t.ownerFollowUp && !t.guestQuestion) {
        await this.state.putGroup({
          ...g,
          nextMemberId: nextRoundRobinMember(this.state.members(g), d.memberId),
          revision: g.revision + 1,
          updatedAt: Date.now(),
        });
      }
    });
  }
  private async deliverProactive(t: GroupTurn, d: GroupDelivery, deadline: number) {
    const review = t.proactive, owner = t.ownerFollowUp;
    const approvedModel = owner?.modelSelection ?? proactiveMemberModel(need(review), d.memberId);
    const requestBudget = review?.requestBudget ?? review?.repair;
    if (owner && (t.orderedMemberIds.length !== 1 || d.memberId !== owner.memberId)) throw new OperationError('conflict');
    if (requestBudget) deadline = Math.min(deadline, Date.parse(requestBudget.deadlineAt));
    const check = need(this.state.proactiveChecks.get(t.id));
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal, this.state.startup.signal,
      AbortSignal.timeout(Math.max(1, Math.min(300000, deadline - Date.now()))),
    ]);
    this.state.controllers.set(d.id, controller);
    let child: AgentHandle | undefined;
    let inputSent = false;
    let createAttempted = false;
    let restrictedChild: string | undefined;
    try {
      const prepared = await this.prepareDelivery(t, d.id, signal);
      if (!prepared) return;
      const verify = async () => {
        signal.throwIfAborted();
        const group = this.state.record(t.group);
        if (group.archived || group.membershipRevision !== t.membershipRevision ||
            (review?.modelRevision !== undefined && (group.modelRevision ?? 0) !== review.modelRevision) ||
            (await this.state.bot(d.bot)).updatedAt !== d.botRevision)
          throw new OperationError('conflict');
        if (owner) await verifyOwnerFollowUpChoice(this.state, t.group, owner);
        if (review?.followUp) {
          await this.state.validateMembers(this.state.members(group)
            .filter(member => member.enabled && member.removedAt === undefined).map(member => member.bot));
        }
        await check();
        signal.throwIfAborted();
      };
      await verify();
      const group = this.state.record(t.group);
      const input = await groupChild(this.state, group, prepared.root.agent, d.bot, prepared.context.text, d.id, signal, prepared.context.messageIds, prepared.messageDigests);
      const childId = input?.childId ?? SessionId(randomUUID());
      const source = owner ? { kind: 'dsh-bot-group-owner-followup' as const, group: t.group, turnId: t.id,
        cardId: owner.cardId, predecessorTurnId: owner.predecessorTurnId,
      } : { kind: 'dsh-bot-group-proactive' as const, group: t.group, turnId: t.id,
        ticketId: need(review).ticketId, assignmentId: need(review).assignmentId,
        ...(review?.repair ? { repairPhase: review.repair.phase } : {}),
        ...(review?.followUp ? { factId: review.followUp.factId, predecessorTurnId: review.followUp.predecessorTurnId } : {}),
      };
      const message = createUserMessage({
        source,
        content: blocks(prepared.context.text),
      });
      if (owner) {
        const reservation = { turnId: t.id, deliveryId: d.id, childId, rootId: prepared.root.agent.session.id,
          presetId: d.presetId, modelSelection: owner.modelSelection, restrictedInputId: message.id,
          audience: this.state.members(group).filter(member => member.enabled && member.removedAt === undefined).map(member => member.bot),
          isActive: () => !signal.aborted && !this.state.stopped && !this.state.cancelledTurns.has(t.id),
        };
        if (workerReservations.has(childId)) throw new OperationError('conflict');
        this.state.workers.set(childId, reservation);
        workerReservations.set(childId, reservation);
        restrictedChild = childId;
      }
      const outputTokens = owner ? this.state.registry.config.proactiveModelOutputTokens ?? 1024 : requestBudget?.outputTokens ?? 1024;
      const options = { provider: approvedModel.provider, model: approvedModel.model, ...(approvedModel.reasoningEffort ? { reasoningEffort: ReasoningEffortId(approvedModel.reasoningEffort) } : {}), maxTokens: outputTokens };
      let requested = false, dispatched = false;
      // These tool-free, read-only reviews create an Agent directly. Ordinary group
      // workers inherit their parent's effective directory through native subagents.
      const reviewCwd = await prepared.root.agent.ctx.get('workingDirectory')?.ensure(prepared.root.agent, signal) ?? group.cwd;
      const create = (dispatchSignal: AbortSignal) => {
        createAttempted = true;
        return this.state.ctx.agents.create({
        sessionId: childId,
        parentAgent: prepared.root.agent,
        meta: { cwd: reviewCwd, parentSession: prepared.root.agent.session.id,
          origin: 'subagent', delegationDepth: 1, agentPreset: d.presetId },
        agentOptions: options,
        signal: dispatchSignal,
        setup: agentCtx => {
          agentCtx.effect(() => agentCtx.tools.restrict({ allow: [] }));
          agentCtx.effect(() => agentCtx.tools.guard(() => 'Proactive group review is read-only'));
          agentCtx.effect(() => agentCtx.on('agent/pre-step', async ({ messages }, next) => {
            const input = messages[0];
            if (messages.length !== 1 || input?.id !== message.id || input.source.kind !== source.kind)
              return { kind: 'reject' };
            return next();
          }, { prepend: true }));
          agentCtx.effect(() => agentCtx.on('agent/request', async () => {
            if (requested) throw new OperationError('approval-denied');
            await verify();
            requested = true;
            return options;
          }, { prepend: true }));
          agentCtx.effect(() => agentCtx.on('agent/request-error', async () => undefined, { prepend: true }));
          if (owner) agentCtx.effect(() => agentCtx.on('llm/stream', async function* (request, next) {
            if (request.sessionId === childId) {
              if (dispatched || request.provider !== approvedModel.provider || request.model !== approvedModel.model ||
                (approvedModel.reasoningEffort !== undefined && request.reasoningEffort !== approvedModel.reasoningEffort) ||
                !request.maxTokens || request.maxTokens > outputTokens || (request.tools?.length ?? 0) > 0)
                throw new OperationError('approval-denied');
              dispatched = true;
              await verify();
            }
            yield* next();
          }, { prepend: true }));
          if (requestBudget) agentCtx.effect(() => agentCtx.on('llm/stream', (options, next) => {
            if (options.sessionId === childId) {
              const allowance = assertModelBudget(options, requestBudget.maxTokens);
              this.state.recordProactiveAllowance(d.id, allowance);
            }
            return next();
          }, { prepend: true }));
        },
        });
      };
      const flow = outlets(this.state.registry);
      child = input ? await need(flow).dispatch(input.id, (_envelope, s) => create(s), signal, () => checkGroupDispatch(this.state, group)) : await create(signal);
      setSandboxMode(child.agent.session, 'read-only');
      await restrictLocalPrograms(child.agent);
      if (visibleTools(child.agent, this.state.ctx.tools).length) throw new OperationError('approval-denied');

      await this.state.queue.run(async () => {
        const current = need(this.state.table('deliveries').get(d.id));
        await this.state.putDelivery({ ...current, state: 'running', childSessionId: childId, childMessageId: message.id });
      });
      await verify();
      inputSent = true;
      if (!owner) proactiveGroupInputs.set(child.agent.id, message.id);
      child.agent.followup(message);
      await waitIdle(child.agent, signal);
      await verify();
      const events = child.agent.session.snapshotEvents();
      const accepted = events.find(event => event.type === 'user/message' && event.data.id === message.id &&
        event.data.source.kind === source.kind);
      const end = events.findLast(event => event.type === 'turn/end');
      if (!accepted || end?.type !== 'turn/end' || !(await this.state.ctx.sessions.flush(child.agent.session)))
        throw new OperationError('unavailable');
      if (end.data.reason.kind === 'error') {
        await this.recordDeliveryResult(t, d.id, prepared, childId, { output: [], stopReason: 'error' }, signal);
        return;
      }
      const answer = events.findLast(event => event.type === 'assistant/message');
      if (end.data.reason.kind !== 'completed' || answer?.type !== 'assistant/message' ||
          answer.data.turn !== end.data.turn || answer.data.interrupted ||
          answer.data.message.source.provider !== approvedModel.provider || answer.data.message.source.model !== approvedModel.model)
        throw new OperationError('unavailable');
      await this.recordDeliveryResult(t, d.id, prepared, childId, {
        output: answer.data.message.content.filter(block => block.type === 'text'),
        stopReason: 'completed',
      }, signal, verify);
    } catch {
      await this.state.queue.run(async () => {
        const current = need(this.state.table('deliveries').get(d.id));
        await this.state.putDelivery({ ...current, state: inputSent ? 'unknown' : signal.aborted ? 'cancelled' : 'failed',
          reasonCode: inputSent ? 'recovery-needed' : 'native-failure' });
      });
    } finally {
      this.state.controllers.delete(d.id);
      let drained = false;
      try {
        await child?.dispose();
        if (child) { await child.agent.whenIdle(); drained = true; }
      } finally {
        this.state.recordProactiveDrain(d.id, !createAttempted || drained);
        if (child) proactiveGroupInputs.delete(child.agent.id);
        if (restrictedChild) {
          this.state.workers.delete(restrictedChild);
          workerReservations.delete(restrictedChild);
        }
      }
    }
  }
  async deliver(t: GroupTurn, d0: GroupDelivery, deadline: number) {
    if (t.proactive || t.ownerFollowUp) return this.deliverProactive(t, d0, deadline);
    const controller = new AbortController();
    const inputAdmission = new AbortController();
    this.state.inputAdmissions.set(d0.id, inputAdmission);
    this.state.controllers.set(d0.id, controller);
    if (Date.now() >= deadline) controller.abort('configured-timeout');
    const timer = Number.isFinite(deadline) ? setTimeout(() => controller.abort('configured-timeout'), Math.max(1, deadline - Date.now())) : undefined;
    let activation: SubagentActivation | undefined;
    let reservedChild: string | undefined;
    let disposal: Promise<void> | undefined;
    const stopNative = () => {
      if (activation) {
        disposal ??= activation.dispose();
        void disposal.catch(() => {});
      }
    };
    controller.signal.addEventListener('abort', stopNative, { once: true });
    try {
      const prepared = await this.prepareDelivery(t, d0.id, controller.signal);
      if (!prepared) return;
      controller.signal.throwIfAborted();
      if(prepared.d.codex)return await this.runEngine(t,prepared,controller.signal);
      // A member can be removed while native startup awaits: signal remains authoritative.
      if (!await this.checkDefaultModel(prepared, controller.signal)) return;
      const g = prepared.group;
      const flow = outlets(this.state.registry);
      const input = await groupChild(this.state, g, prepared.root.agent, prepared.d.bot,
        prepared.context.text, d0.id, controller.signal, prepared.context.messageIds, prepared.messageDigests);
      const childId = input?.childId ?? SessionId(randomUUID());
      reservedChild = childId;
      this.state.workers.set(childId, { turnId: t.id, deliveryId: d0.id, childId, rootId: g.rootSessionId, presetId: prepared.d.presetId, modelSelection: prepared.modelSelection, isActive: () => !this.state.stopped && !this.state.cancelledTurns.has(t.id) && !controller.signal.aborted && this.state.workers.get(childId)?.deliveryId === d0.id, audience: groupReaders(this.state, g) });
      const binding = need(this.state.workers.get(childId));
      if ('replyFormat' in prepared.context) binding.replyFormat = prepared.context.replyFormat;
      if ('textOnly' in prepared.context) binding.textOnly = prepared.context.textOnly;
      if ('standaloneQuestionId' in prepared.context) binding.standaloneQuestionId = prepared.context.standaloneQuestionId;
      if ('numericFollowupId' in prepared.context) binding.numericFollowupId = prepared.context.numericFollowupId;
      workerReservations.set(childId, binding);
      const prompt = [...blocks(prepared.context.text), ...prepared.attachmentBlocks];
      admitGroupInput(binding, prompt, prepared.root.agent);
      const start = (dispatchSignal = controller.signal) => this.state.ctx.subagents.startActivation(compatibleActivationSpec({
        childId,
        provider: 'spawn',
        delivery: 'caller',
        label: prepared.bot.name,
        signal: dispatchSignal,
        request: {
          parent: prepared.root.agent,
          agentPreset: prepared.d.presetId,
          agentOptions: prepared.route,
          prompt,
          maxDepth: this.state.registry.config.groupMaxDepth,
        },
      }));
      activation = input ? await need(flow).dispatch(input.id, (_envelope, signal) => start(signal), controller.signal,
        () => checkGroupDispatch(this.state, g)) : await start();
      // Observe settlement independently of the shared queue and delivery-result persistence.
      // This closes only supplemental inbox admission; a successful result remains successful.
      void activation.result.then(() => inputAdmission.abort(), () => inputAdmission.abort());
      this.state.activations.set(d0.id, activation);
      if (controller.signal.aborted) stopNative();
      const currentBot = await this.state.bot(prepared.d.bot);
      if (currentBot.updatedAt !== prepared.d.botRevision) {
        controller.abort();
        throw new OperationError('conflict');
      }
      await this.state.queue.run(async () => {
        await this.state.putDelivery({
          ...need(this.state.table('deliveries').get(d0.id)),
          state: 'running',
          childSessionId: activation?.childId,
          childMessageId: activation?.messageId,
        });
      });
      const result = await workerResult(this.state, activation.childId, activation.messageId, activation.result, controller.signal, inputAdmission);
      // Close supplementation before waiting for the shared persistence queue.
      this.state.settledInputs.add(d0.id);
      await this.recordDeliveryResult(t, d0.id, prepared, activation.childId, result, controller.signal);
    } catch (error) {
      await this.state.queue.run(async () => {
        const d = need(this.state.table('deliveries').get(d0.id));
        if (d.state === 'completed' && d.outputMessageId) throw error;
        await this.state.putDelivery({
          ...d,
          ...(activation ? { childSessionId: activation.childId } : {}),
          state:
            error instanceof OperationError && hasOperationCode(error, 'recovery-needed')
              ? 'unknown'
              : controller.signal.aborted
                ? 'cancelled'
                : 'failed',
          endedAt: Date.now(),
          reasonCode: controller.signal.aborted ? String(controller.signal.reason ?? 'user-stop')
            : error instanceof OperationError ? error.code : 'native-failure',
        });
      });
    } finally {
      inputAdmission.abort();
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', stopNative);
      try {
        if (activation) {
          disposal ??= activation.dispose();
          await disposal;
        }
      } finally {
        if (reservedChild) { this.state.workers.delete(reservedChild); workerReservations.delete(reservedChild); }
        this.state.inputAdmissions.delete(d0.id);
        this.state.settledInputs.delete(d0.id);
        this.state.activations.delete(d0.id);
        this.state.controllers.delete(d0.id);
      }
    }
  }
  async execute(id: string) {
    let t = need(this.state.table('turns').get(id));
    if (t.protocol === 2) return this.concurrent.execute(id);
    t = await this.state.queue.run(async () => {
      const current = need(this.state.table('turns').get(id));
      return terminal(current) ? current : this.state.putTurn({ ...current, state: 'running' });
    });
    if (terminal(t)) {
      this.state.cancelledTurns.delete(id);
      return;
    }
    const deadline = this.state.registry.config.groupRoundTimeoutMs ? t.createdAt + this.state.registry.config.groupRoundTimeoutMs : Infinity;
    for (;;) {
      const d0 = this.state.deliveries(id).find(d => d.state === 'pending');
      if (!d0) break;
      await this.deliver(t, d0, deadline);
      if (this.state.table('deliveries').get(d0.id)?.state === 'unknown') {
        await this.state.queue.run(async () => {
          for (const rest of this.state.deliveries(id).filter((d) => d.state === 'pending'))
            await this.state.putDelivery({ ...rest, state: 'cancelled', reasonCode: 'previous-result-unknown' });
        });
        break;
      }
    }
    await this.state.queue.run(async () => {
      const current = need(this.state.table('turns').get(id)),
        rows = this.state.deliveries(id);
      const state = rows.some((d) => d.state === 'unknown')
        ? 'recovery_needed'
        : this.state.cancelledTurns.has(id) || rows.every((d) => d.state === 'cancelled')
          ? 'cancelled'
          : rows.every((d) => d.state === 'completed' || d.state === 'skipped')
            ? 'completed'
            : 'partial';
      await this.state.putTurn({ ...current, state });
      this.state.cancelledTurns.delete(id);
    });
  }
}
