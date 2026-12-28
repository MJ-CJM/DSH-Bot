import type { StepSpec } from '../../shared/task-plan.js';
import { discussionComplete } from '../../shared/discussion-progress.js';
import { artifactVersion, checkLaunch, addSteps, advancePlan, commitSteps, planContext, refreshPlan, reservedSteps, scopedProgress, stepHash, validateSteps } from './task-plan.js';
import { canCoordinate, jointIncomplete, live, needsAttention, nextReview, ordinaryLeaderIncomplete, remaining, supervised } from './supervision.js';
import { guestActivity } from './guest-activity.js';
import { markRelay, readRelayAnswer, assertRelayMember } from './relay-answer.js';
import { bindRelayPrompt } from './cleanup-admission.js';
import { nativeApprovalDenied, workerResult } from './worker-result.js';
import { randomUUID } from 'node:crypto';
import { SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { SubagentActivation, SubagentResult } from '@deepseek-ai/dsh-subagent';
import type { z } from 'zod';
import type { GroupDelivery, GroupTurn } from '../../shared/groups.js';
import { OperationError, digest, need } from '../common/operations.js';
import { outlets } from '../data-flow/tool-guard.js';
import { blocks } from './model.js';
import { followupInput, guestQuestionInput, groupChild, groupResult, GroupExportError, checkGroupDispatch } from './data-flow.js';
import { workerReservations, admitGroupInput, type WorkerBinding, type groupToolInput } from './worker-tool.js';
import type { GroupState } from './state.js';
import type { GroupRoots } from './roots.js';
import type { GroupMessages } from './messages.js';
import type { GroupTurnRunner } from './turn-runner.js';
import { compatibleActivationSpec } from '../common/subagent-activation.js';
import { checkSupergroup, groupReaders } from './supergroup-admission.js';
import { effectiveConcurrentMembers } from '../../shared/group-concurrency.js';

export function settledConcurrentState(rows: GroupDelivery[], cancelled: boolean): GroupTurn['state'] {
  if (rows.some(d => d.state === 'unknown')) return 'recovery_needed';
  if (cancelled || rows.filter(d => d.reasonCode !== 'message-published').every(d => d.state === 'cancelled')) return 'cancelled';
  if (rows.some(d => d.state === 'pending')) return 'paused';
  return rows.some(d => d.state === 'failed' || d.reasonCode === 'configured-timeout') ? 'partial' : 'idle';
}

/** Task-local single ownership; the shared FIFO bounds native work across tasks. */
export class ConcurrentGroups {
  constructor(private state: GroupState, private roots: GroupRoots, private messages: GroupMessages, private runner: GroupTurnRunner) {}
  async message(agent: Agent, binding: WorkerBinding, input: z.output<typeof groupToolInput>, callId: string, signal: AbortSignal, specs?:StepSpec[]) {
    if (input.action === 'request-expert') throw new OperationError('approval-denied');
    return this.state.queue.run(async () => {
      signal.throwIfAborted();
      const t = need(this.state.table('turns').get(binding.turnId)), g = this.state.record(t.group),
        d = need(this.state.table('deliveries').get(binding.deliveryId));
      await checkSupergroup(this.state, g);
      if (this.state.workers.get(agent.session.id) !== binding || !binding.isActive?.() || !['starting', 'running'].includes(d.state)) throw new OperationError('approval-denied');
      if (t.leaderMemberId && (!canCoordinate(this.state, t, d) || input.action === 'skip' ||
          (d.childMessageId && nativeApprovalDenied(agent.session.snapshotEvents(), d.childMessageId))))
        throw new OperationError('approval-denied');
      if (input.action === 'skip') { await this.state.putDelivery({ ...d, skipped: true }); return { status: 'skipped' }; }
      if (d.skipped) throw new OperationError('invalid');
      const all = this.messages.messages(g), reply = input.replyTo ? all.find(m => m.id === input.replyTo) : undefined;
      if (input.replyTo && (!reply || (reply.seq > t.contextThroughSeq && reply.turnId !== t.id))) throw new OperationError('invalid');
      const target = input.to ?? (reply?.speaker && this.state.members(g).find(m => m.bot.botId === reply.speaker?.bot.botId && m.bot.botCreatedAt === reply.speaker.bot.botCreatedAt)?.id);
      const aliases = binding.recipientAliases;
      if (aliases && (specs || t.supervised || d.memberId !== t.leaderMemberId ||
          t.membershipRevision !== g.membershipRevision)) throw new OperationError('conflict');
      const resolve = (id: string) => aliases?.get(id) ?? id;
      const requested = [...new Set((input.targets ?? (target ? [target] : [])).map(resolve))];
      if (aliases && input.to && input.targets && !requested.includes(resolve(input.to))) throw new OperationError('invalid');
      const progress = input.kind === 'progress' || !requested.length;
      if (t.leaderMemberId && (progress || requested.some(id => t.stoppedMemberIds?.includes(id)))) throw new OperationError('invalid');
      if (input.requestReply && progress) throw new OperationError('invalid');
      const members = this.state.members(g).filter(m => m.enabled && m.removedAt === undefined);
      if (requested.some(id => id === d.memberId || !members.some(m => m.id === id))) throw new OperationError('invalid');
      // A broadcast is a progress update: only already active peers receive it.
      const recipients = progress ? members.filter(m => m.id !== d.memberId && this.active(t.id, m.id)).map(m => m.id) : requested;
      if (specs && (!supervised(this.state,t) || !this.state.taskRecords)) throw new OperationError('approval-denied');
      const controlled=supervised(this.state,t) && !!this.state.taskRecords;
      const plan=controlled ? await refreshPlan(this.state,t) : undefined;
      if (plan && (!plan.row || t.membershipRevision!==g.membershipRevision || t.state!=='running')) throw new OperationError('conflict');
      const review = binding.repair?.review;
      if (review) {
        const build = plan?.latest.get('build'), test = plan?.latest.get('qa');
        if (!specs || !binding.planRejected || binding.planAccepted || binding.followupInputs?.size || binding.restrictedInputId ||
            build?.state !== 'submitted' || build.version !== review.version || test?.state !== 'blocked' ||
            test.delivery !== review.delivery || test.reason !== 'member-reported-blocker' ||
            await artifactVersion(g.cwd,review.suite) !== review.suiteVersion ||
            await artifactVersion(g.cwd,review.file) !== review.artifact) throw new OperationError('conflict');
        signal.throwIfAborted();
      }
      if (plan?.history.some(x=>x.state==='unknown')) throw new OperationError('recovery-needed');
      const tasks:StepSpec[]=specs??recipients.map(to=>{
        const last=plan && [...plan.latest.values()].reverse().find(x=>x.automatic && x.to===to && x.state==='blocked');
        return {key:last?.key??`work-${digest([to,input.text]).slice(0,12)}`,to,text:input.text,after:[],criteria:'Published work report',independent:false,
          ...(last?{replaces:last.attempt}:{})};
      });
      if (plan) {
        if (plan.history.some(s=>this.state.table('turns').get(s.turnId)?.membershipRevision!==t.membershipRevision))
          throw new OperationError('conflict');
        if (!specs && plan.history.some(x=>!x.automatic)) throw new OperationError('conflict');
        if (specs && plan.history.some(x=>x.automatic)) throw new OperationError('conflict');
        for (const task of tasks) {
          this.runner.delegatedPermission(t,g,need(members.find(m=>m.id===task.to)));
          if (task.reviewer) this.runner.delegatedPermission(t,g,need(members.find(m=>m.id===task.reviewer)),true);
        }
        if (tasks.every(s=>plan.latest.get(s.key)?.hash===stepHash(s) && !s.replaces))
          return {status:'duplicate',steps:scopedProgress(plan,d.memberId,true)};
        validateSteps(plan.history,tasks,new Set(members.filter(m=>m.id!==d.memberId && !t.stoppedMemberIds?.includes(m.id)).map(m=>m.id)));
        const required = reservedSteps(t, plan.latest, tasks) + tasks.length + tasks.filter(s => s.independent).length + 1;
        if (remaining(t, this.state.deliveries(t.id)) < required)
          throw new OperationError('budget-exhausted');
      }
      const root = need(this.state.roots.get(g.id)), bot = await this.state.bot(d.bot),
        id = `group-message:${digest([d.id, callId])}`, hash = digest(input);
      const old = this.state.table('deliveries').get(id);
      if (old) {
        if (old.requestDigest !== hash) throw new OperationError('conflict');
        if (old.state === 'failed') throw new GroupExportError(old.reasonCode === 'export-approval-required' ? 'export-approval-required' : 'export-blocked', old.exportFlowId);
        return { status: old.state === 'unknown' ? 'unknown' : 'accepted', messageId: old.triggerMessageId };
      }
      if (t.leaderMemberId) {
        const assigned = this.state.deliveries(t.id).filter(row => row.automatic);
        if (!t.supervised) {
          // A leader may repeat an accepted tool call with a fresh call ID.
          // Match only this turn's exact task and reply context, before writing
          // another public request or joining a running specialist's inbox.
          const replyTo = input.replyTo ?? d.triggerMessageId ?? t.inputMessageId;
          const duplicates = new Set(assigned.filter(row => requested.includes(row.memberId) && all.some(m =>
            m.id === row.triggerMessageId && m.replyTo === replyTo && m.text.trim() === input.text.trim(),
          )).map(row => row.memberId));
          if (duplicates.size === requested.length) return { status: 'duplicate' };
          // Keep a mixed request atomic. Do not silently drop any of its targets.
          if (duplicates.size) throw new OperationError('conflict');
        }
        if (!specs && supervised(this.state, t)) {
          // A second call ID must not duplicate completed work or write into a
          // running worker's inbox. A repair needs new evidence/instructions.
          const same = assigned.filter(row => requested.includes(row.memberId));
          if (same.some(live)) throw new OperationError('conflict');
          // Do not repeatedly start a failing specialist for the same turn.
          for (const memberId of requested) {
            const attempts = same.filter(row => row.memberId === memberId);
            if (attempts.length >= 2 && attempts.slice(-2).every(needsAttention))
              throw new OperationError('budget-exhausted');
          }
          if (same.some(row => all.some(m => m.id === row.triggerMessageId && m.text.trim() === input.text.trim())))
            throw new OperationError('conflict');
        }
        if (remaining(t, assigned) < requested.length + 1) throw new OperationError('budget-exhausted');
      }
      // Reject an unapproved engine before writing a public request or starting
      // any sibling. An approval failure is not an uncertain native append.
      if (!progress && !plan && t.mentionHandoff) {
        for (const memberId of recipients)
          this.runner.delegatedPermission(t,g,need(members.find(m => m.id === memberId)));
      }
      const publish=async (body:string,id:string)=>{
      const message = createUserMessage({ source: { kind: 'dsh-bot-group', group: t.group, turnId: t.id, memberId: d.memberId,
        speaker: { bot: d.bot, name: bot.name, ...(bot.avatar ? { avatar: bot.avatar } : {}), ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}), ...(bot.avatarVariant ? { avatarVariant: bot.avatarVariant } : {}) },
        childSessionId: binding.childId, stopReason: progress ? 'group-progress' : 'group-request', replyTo: input.replyTo ?? d.triggerMessageId ?? t.inputMessageId, causeId: t.id }, content: blocks(body) });
      const receipt: GroupDelivery = { ...d, automatic: undefined, id, ordinal: this.state.deliveries(t.id).length, state: 'unknown',
        reasonCode: 'message-dispatch-unknown', requestDigest: hash, triggerMessageId: message.id, returnMemberId: undefined,
        outputMessageId: undefined, outputSeq: undefined, joinedDeliveryId: undefined };
      await this.state.putDelivery(receipt);
      try {
        await groupResult(this.state, g, d.bot, binding.childId, root.agent, JSON.stringify(message), id,
          () => root.agent.session.append('user/message', message, { surfaceOp: 'append' }), signal);
        await this.roots.flush(root);
        await this.state.putDelivery({ ...receipt, state: 'skipped', reasonCode: 'message-published' });
        let expectsReply = false;
        if (!plan) for (const memberId of recipients) {
          if (t.stoppedMemberIds?.includes(memberId)) continue;
          const active = this.active(t.id, memberId);
          if (progress && !active) continue;
          const next = await this.runner.enqueue(t, memberId, message.id, `${id}:${digest(memberId)}`, !t.leaderMemberId && input.requestReply ? d.memberId : undefined);
          if (next.returnMemberId === d.memberId) expectsReply = true;
          const joined = active && await this.bridge(t, next, active, input.text, d.memberId, signal);
          if (progress && !joined) await this.state.putDelivery({ ...next, state: 'skipped', reasonCode: 'progress-peer-idle' });
        }
        if (expectsReply) binding.waitingForReplyFromDelivery = d.id;
        this.state.wakeTurns.get(t.id)?.();
        return { status: 'accepted', messageId: message.id };
      } catch (error) {
        await this.state.putDelivery({ ...receipt, state: error instanceof GroupExportError ? 'failed' : 'unknown',
          reasonCode: error instanceof GroupExportError ? error.reasonCode : 'message-dispatch-unknown' });
        this.state.wakeTurns.get(t.id)?.();
        if (error instanceof GroupExportError) throw error;
        throw error instanceof OperationError ? error : new OperationError('recovery-needed');
      }
      };
      if (!plan) return publish(input.text,id);
      const requests:string[]=[];
      if (specs) {
        for (const [i,s] of specs.entries()) {
          signal.throwIfAborted();
          const chinese=/\p{Script=Han}/u.test(s.text);
          const body=[`[${s.key}] ${s.text}`,
            ...(s.text.trim()===s.criteria.trim() ? [] : [(chinese?'交付条件 · ':'Criteria · ')+s.criteria]),
            ...(s.file?[(chinese?'交付文件 · ':'Output · ')+s.file]:[]),...(s.after.length?[(chinese?'前置任务 · ':'Prerequisites · ')+s.after.join(', ')]:[])].join('\n');
          const receipt=await publish(body,`group-message:${digest([id,i])}`);
          requests.push(receipt.messageId);
        }
      } else {
        const receipt=await publish(input.text,id);
        for (const _ of tasks) requests.push(receipt.messageId);
      }
      signal.throwIfAborted();
      addSteps(plan,t,tasks,requests,!specs);
      await commitSteps(this.state,plan);
      await advancePlan(this.state,t,this.runner);
      return {status:'accepted',messageId:requests[0],steps:scopedProgress(await refreshPlan(this.state,t),d.memberId,true)};
    });
  }
  async returnToActive(t: GroupTurn, receipt: GroupDelivery, text: string, author: string, signal: AbortSignal) {
    const active = this.active(t.id, receipt.memberId);
    if (active) await this.bridge(t, receipt, active, text, author, signal);
    this.state.wakeTurns.get(t.id)?.();
  }
  private active(turnId: string, memberId: string) {
    return this.state.deliveries(turnId).find(d => !d.codex && d.memberId === memberId && d.state === 'running' &&
      d.childSessionId && !d.skipped && !this.state.settledInputs.has(d.id) && !this.state.inputAdmissions.get(d.id)?.signal.aborted);
  }
  /** Called under the queue; the receipt is durable before an uncertain native effect. */
  private async bridge(t: GroupTurn, receipt: GroupDelivery, active: GroupDelivery, text: string, author: string, signal: AbortSignal) {
    const g = this.state.record(t.group), root = need(this.state.roots.get(g.id));
    const admission = this.state.inputAdmissions.get(active.id), controller = this.state.controllers.get(active.id);
    if (!admission || !controller || admission.signal.aborted || controller.signal.aborted) return false;
    const joined = { ...receipt, joinedDeliveryId: active.id, childSessionId: active.childSessionId, state: 'unknown' as const, reasonCode: 'inbox-dispatch-unknown' };
    await this.state.putDelivery(joined);
    const acceptedSignal = AbortSignal.any([signal, admission.signal, controller.signal]);
    const content = JSON.stringify({ taskId: t.id, messageId: receipt.triggerMessageId, authorMemberId: author, text });
    try {
      const childMessageId = await followupInput(this.state, g, root.agent, active.bot, need(active.childSessionId), content, receipt.id, acceptedSignal,
        () => { admitGroupInput(need(this.state.workers.get(need(active.childSessionId))), blocks(content), root.agent); return this.state.ctx.subagents.sendMessage(root.agent, SessionId(need(active.childSessionId)), blocks(content), { signal: acceptedSignal }); }, [need(receipt.triggerMessageId)]);
      await this.state.putDelivery({ ...need(this.state.table('deliveries').get(receipt.id)), childMessageId, state: 'skipped', reasonCode: 'inbox-accepted' });
      return true;
    } catch { throw new OperationError('recovery-needed'); }
  }
  async execute(id: string) {
    const running = new Map<string, Promise<void>>();
    const overdue = new Set<string>();
    let failure: { error: unknown } | undefined;
    let wake!: () => void;
    let changed = new Promise<void>(resolve => { wake = resolve; });
    this.state.wakeTurns.set(id, () => wake());
    try {
      await this.state.queue.run(async () => {
        const t = need(this.state.table('turns').get(id));
        if (['accepted', 'paused'].includes(t.state)) await this.state.putTurn({ ...t, state: 'running' });
      });
      for (;;) {
        if (failure) throw failure.error;
        let t = need(this.state.table('turns').get(id));
        // Wake the leader on a known failure without waiting for a slow peer.
        if (running.size && !running.has(t.leaderMemberId ?? '') && supervised(this.state, t) &&
            (overdue.size || this.state.deliveries(id).some(needsAttention))) {
          await this.state.queue.run(async () => {
            const current = need(this.state.table('turns').get(id));
            const leader = current.leaderMemberId, rows = this.state.deliveries(id);
            if (!leader || this.state.stopped || this.state.cancelledTurns.has(id)) return;
            const reserved = this.state.taskRecords ? reservedSteps(current, planContext(this.state, current).latest) : 0;
            const failed = nextReview(current, rows, true, undefined, reserved);
            if (failed && !this.state.table('deliveries').get(failed)) {
              await this.runner.enqueue(current, leader, current.inputMessageId, failed);
              return;
            }
            for (const deliveryId of overdue) {
              overdue.delete(deliveryId);
              const key = nextReview(current, rows, true, deliveryId, reserved);
              if (key && !this.state.table('deliveries').get(key)) {
                await this.runner.enqueue(current, leader, current.inputMessageId, key, undefined, digest(deliveryId));
                break;
              }
            }
          });
        }
        if (this.state.taskRecords && supervised(this.state,t)) {
          await this.state.queue.run(()=>advancePlan(this.state,need(this.state.table('turns').get(id)),this.runner));
        }
        const pending = this.state.deliveries(id).filter(d => d.state === 'pending');
        let available = Math.max(0, (t.continuationAllowance ?? 0) - (t.automaticExecutions ?? 0));
        for (const d of pending) {
          if (running.has(d.memberId)) continue;
          if (d.automatic && available <= 0 && !this.state.cancelledTurns.has(id) && !this.state.stopped) continue;
          if (d.automatic) available--;
          // A wake-up can win the race with a rejected job. Retain the first failure until the loop observes it.
          const promise = this.scheduleMember(t, d, () => { overdue.add(d.id); wake(); }).catch(error => { failure ??= { error }; })
            .finally(() => { running.delete(d.memberId); wake(); });
          running.set(d.memberId, promise);
        }
        if (!running.size) {
          // The shared queue serializes the idle decision with incoming requests.
          const settled = await this.state.queue.run(async () => {
            t = need(this.state.table('turns').get(id));
            const rows = this.state.deliveries(id), remaining = rows.filter(d => d.state === 'pending');
            if (remaining.some(d => !d.automatic || (t.automaticExecutions ?? 0) < (t.continuationAllowance ?? 0)) && !this.state.stopped && !this.state.cancelledTurns.has(id)) return false;
            if (!remaining.length && await advancePlan(this.state,t,this.runner)) return false;
            if (!remaining.length && await this.runner.queueLeaderSummary(t, rows)) return false;
            const outcome = settledConcurrentState(rows, this.state.stopped || this.state.cancelledTurns.has(id));
            const plan=this.state.taskRecords && supervised(this.state,t) ? await refreshPlan(this.state,t) : undefined;
            const held=plan && [...plan.latest.values()].some(s=>s.turnId===id && s.state!=='submitted');
            const missingVerdict = t.discussion && !discussionComplete(t, rows);
            const state = outcome==='idle' && (missingVerdict || held || ordinaryLeaderIncomplete(t, rows) || jointIncomplete(t, rows) ||
              rows.some(r=>r.reasonCode==='plan-rejected' || r.reasonCode==='handoff-blocked')) ? 'partial' : outcome;
            await this.state.putTurn({ ...t, state }); return true;
          });
          if (settled) break;
          // The queue itself can add a summary when there are no live workers left to wake this loop.
          continue;
        }
        await Promise.race([...running.values(), changed]);
        changed = new Promise<void>(resolve => { wake = resolve; });
      }
    } finally {
      try {
        await Promise.allSettled(running.values());
      } finally {
        this.state.wakeTurns.delete(id); this.state.cancelledTurns.delete(id);
        // Idle children have durable history but no continued tool capability.
        for (const [childId, binding] of this.state.workers) if (binding.turnId === id) {
          this.state.workers.delete(childId);
          if (workerReservations.get(childId) === binding) workerReservations.delete(childId);
        }
      }
    }
  }
  /** The task window includes FIFO wait. The individual worker window starts only after admission. */
  private async scheduleMember(t: GroupTurn, d: GroupDelivery, notify: () => void) {
    const controller = new AbortController();
    this.state.controllers.set(d.id, controller);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Time awaiting human approval does not consume the relay recipient's window.
      const timeout = this.state.registry.config.groupTaskTimeoutMs;
      const admittedAt = t.guestQuestion?.via && d.ordinal === 1 ? need(this.state.table('deliveries').get(`${t.id}:0`)?.answeredAt) : t.createdAt;
      const deadline = timeout ? admittedAt + timeout : Infinity;
      if (Date.now() >= deadline) controller.abort('configured-timeout');
      else if (timeout) timer = setTimeout(() => controller.abort('configured-timeout'), deadline - Date.now());
      await this.state.schedule(`members:${t.group.groupId}`, () => effectiveConcurrentMembers(
        this.state.table('groups').get(t.group.groupId) ?? {}, this.state.registry.config.groupConcurrentMembers),
        async () => {
          if (Date.now() >= deadline) controller.abort('configured-timeout');
          if (controller.signal.aborted) return;
          const interval = this.state.registry.config.groupLeaderStallNoticeMs;
          let alarm: ReturnType<typeof setTimeout> | undefined;
          // Observe timestamps only. Never read worker text, interrupt a slow
          // execution, or infer that a pending native side effect is safe to replay.
          if (interval && d.automatic && d.memberId !== t.leaderMemberId && supervised(this.state, t) && !t.discussion &&
              effectiveConcurrentMembers(this.state.record(t.group), this.state.registry.config.groupConcurrentMembers) > 1) {
            const check = () => {
              if (controller.signal.aborted || this.state.stopped) return;
              const row = this.state.table('deliveries').get(d.id);
              if (!row || !live(row)) return;
              const session = row.childSessionId ? this.state.workers.get(row.childSessionId)?.agent?.session : undefined;
              const at = session?.snapshotEvents().at(-1)?.time || row.startedAt || Date.now();
              const left = at + interval - Date.now();
              if (row.state === 'running' && left <= 0) notify();
              else alarm = setTimeout(check, left > 0 ? left : interval);
            };
            alarm = setTimeout(check, interval);
          }
          try { await this.deliver(need(this.state.table('turns').get(t.id)), d, controller); }
          finally { clearTimeout(alarm); }
        }, controller.signal);
      if (controller.signal.aborted) await this.state.queue.run(async () => {
        const row = this.state.table('deliveries').get(d.id);
        if (row?.state === 'pending') await this.state.putDelivery({ ...row, state: 'cancelled',
          reasonCode: String(controller.signal.reason), endedAt: Date.now() });
      });
    } finally {
      clearTimeout(timer);
      this.state.controllers.delete(d.id);
    }
  }
  private async deliver(t: GroupTurn, d0: GroupDelivery, controller: AbortController) {
    const admission = new AbortController();
    this.state.inputAdmissions.set(d0.id, admission);
    let nativeDispatchStarted = false, refusedFollowup = false;
    let activation: SubagentActivation | undefined, childId: string | undefined, runId: string | undefined;
    let disposal: Promise<void> | undefined;
    let acceptedMessageId: string | undefined;
    let releaseEvents = () => {}, timer: ReturnType<typeof setTimeout> | undefined;
    const cleanupErrors: unknown[] = [];
    const stop = () => {
      if (activation) {
        disposal ??= activation.dispose();
        void disposal.catch(() => {});
        return;
      }
      if (!childId) return;
      const root = this.state.roots.get(t.group.groupId);
      if (!root) return;
      try {
        void Promise.resolve(this.state.ctx.subagents.interrupt(SessionId(childId), { kind: 'ancestor', agent: root.agent })).catch(() => {});
      } catch {
        /* Drain in finally handles remaining child cleanup. */
      }
    };
    controller.signal.addEventListener('abort', stop);
    try {
      const prepared = await this.runner.prepareDelivery(t, d0.id, controller.signal);
      if (!prepared) return;
      controller.signal.throwIfAborted();
      const timeout = this.state.registry.config.groupMemberTimeoutMs;
      if (timeout) timer = setTimeout(() => controller.abort('configured-timeout'), timeout);
      const g = prepared.group;
      if(prepared.d.codex)return await this.runner.runEngine(t,prepared,controller.signal);
      // A late owner review can restart a drained turn. Its old worker no
      // longer owns a reservation. Use a fresh, verified projection instead.
      const prior = t.guestQuestion || t.leaderMemberId || d0.id.startsWith('group-summary:') ? undefined :
        this.state.deliveries(t.id).find(d => d.memberId === d0.memberId && !d.codex && d.childSessionId &&
          this.state.workers.has(d.childSessionId) && !d.joinedDeliveryId && ['completed', 'skipped'].includes(d.state));
      if (!prior && !await this.runner.checkDefaultModel(prepared, controller.signal)) return;
      const flow = outlets(this.state.registry);
      const input = t.guestQuestion && d0.ordinal === 0 ? await guestQuestionInput(this.state, g, prepared.root.agent, t, d0, prepared.context.text, controller.signal)
        : prior ? undefined : await groupChild(this.state, g, prepared.root.agent, prepared.d.bot,
          'groupInputText' in prepared.context ? prepared.context.groupInputText ?? prepared.context.text : prepared.context.text,
          d0.id, controller.signal, prepared.context.messageIds, prepared.messageDigests);
      childId = prior?.childSessionId ?? input?.childId ?? SessionId(randomUUID());
      // The original Bot's readers and source versions still constrain A's answer to the group.
      if (prepared.relayAnswer) await need(flow).inherit(childId, prepared.relayAnswer.label);
      const ownWork = t.guestQuestion && d0.ordinal === 0 && 'ownWork' in prepared.context && prepared.context.ownWork;
      const recentActivity = ownWork ? await guestActivity(this.state, d0, childId, g.rootSessionId, controller.signal) : undefined;
      const previous = this.state.workers.get(childId);
      const binding: WorkerBinding = previous ?? { turnId: t.id, deliveryId: d0.id, childId, rootId: g.rootSessionId, presetId: prepared.d.presetId, audience: [] };
      if (prepared.relayAnswer) bindRelayPrompt(binding, prepared.relayAnswer.id, prepared.context.text);
      Object.assign(binding, {
        planAccepted: undefined,
        reviewChoice: undefined,
        development: 'development' in prepared.context ? prepared.context.development : undefined,
        structuredReview: 'structuredReview' in prepared.context ? prepared.context.structuredReview : undefined,
        firstBuildEntry: 'firstBuildEntry' in prepared.context ? prepared.context.firstBuildEntry : undefined,
        directFunction: 'directFunction' in prepared.context && prepared.context.directFunction,
        repairEntry: 'repairEntry' in prepared.context ? prepared.context.repairEntry : undefined,
        repairProof: 'repairProof' in prepared.context ? prepared.context.repairProof : undefined,
        buildDirectory: 'firstBuildEntry' in prepared.context && (prepared.context.firstBuildEntry || prepared.context.repairEntry)
          ? g.cwd : undefined,
        suite: 'suite' in prepared.context ? prepared.context.suite : undefined,
        verifyDevelopment: 'verifyDevelopment' in prepared.context ? prepared.context.verifyDevelopment : undefined,
        repair: 'repair' in prepared.context ? prepared.context.repair : undefined,
        reviewMismatch: undefined,
        recipientAliases: 'recipientAliases' in prepared.context ? prepared.context.recipientAliases : undefined,
        assignment: 'assignment' in prepared.context ? prepared.context.assignment : undefined,
        coordination: 'coordination' in prepared.context ? prepared.context.coordination : undefined,
        replyFormat: 'replyFormat' in prepared.context ? prepared.context.replyFormat : undefined,
        textOnly: 'textOnly' in prepared.context ? prepared.context.textOnly : undefined,
        standaloneQuestionId: !prior && !previous && 'standaloneQuestionId' in prepared.context
          ? prepared.context.standaloneQuestionId : undefined,
        numericFollowupId: !prior && !previous && 'numericFollowupId' in prepared.context
          ? prepared.context.numericFollowupId : undefined,
        deliveryId: d0.id, guestQuestion: t.guestQuestion ? true : undefined,
        ownWork: ownWork ? true : undefined, recentActivity,
        guestIdentity: t.guestQuestion ? { bot: d0.bot, revision: d0.botRevision } : undefined, modelSelection: prepared.modelSelection, audience: groupReaders(this.state, g),
        resumeAllowed: Boolean(prior), isActive: () => !this.state.stopped && !this.state.cancelledTurns.has(t.id) && !controller.signal.aborted &&
          !admission.signal.aborted && this.state.workers.get(need(childId)) === binding });
      if (binding.agent !== this.state.ctx.agents.get(SessionId(childId))) binding.agent = undefined;
      this.state.workers.set(childId, binding); workerReservations.set(childId, binding);
      let ended!: (result: SubagentResult) => void;
      const end = new Promise<SubagentResult>(resolve => { ended = resolve; });
      const abortEnd = () => {
        admission.abort();
        ended({ stopReason: 'aborted', output: [] });
      };
      releaseEvents = this.state.ctx.effect(() => {
        const offStart = this.state.ctx.on('subagent/start', info => { if (info.id === childId) runId = info.runId; });
        const offEnd = this.state.ctx.on('subagent/end', info => {
          if (info.id !== childId || runId === undefined || info.runId !== runId) return;
          admission.abort(); ended({ stopReason: info.stopReason, output: info.lastAssistantMessage ?? [] });
        });
        controller.signal.addEventListener('abort', abortEnd, { once: true });
        return () => { offStart(); offEnd(); controller.signal.removeEventListener('abort', abortEnd); };
      }, 'dsh-bot: exact group activation result');
      if (controller.signal.aborted) abortEnd();
      await this.state.queue.run(async () => this.state.putDelivery({ ...need(this.state.table('deliveries').get(d0.id)),
        childSessionId: childId, ...(recentActivity ? { privateActivity: true as const } : {}) }));
      if (prior) {
        acceptedMessageId = await followupInput(this.state, g, prepared.root.agent, prepared.d.bot, childId, prepared.context.text, d0.id, controller.signal,
          () => { const content = [...blocks(prepared.context.text), ...prepared.attachmentBlocks]; admitGroupInput(binding, content, prepared.root.agent); nativeDispatchStarted = true; return this.state.ctx.subagents.sendMessage(prepared.root.agent, SessionId(need(childId)), content, { signal: controller.signal }); }, prepared.context.messageIds, prepared.messageDigests, false);
      } else {
        const start = (signal = controller.signal) => {
          const prompt = [...blocks(prepared.context.text), ...prepared.attachmentBlocks];
          admitGroupInput(binding, prompt, prepared.root.agent);
          nativeDispatchStarted = true;
          return this.state.ctx.subagents.startActivation(compatibleActivationSpec({
            childId: SessionId(need(childId)), provider: 'spawn', delivery: 'caller', label: prepared.bot.name, signal,
            request: { parent: prepared.root.agent, agentPreset: prepared.d.presetId, agentOptions: prepared.route,
              prompt, maxDepth: this.state.registry.config.groupMaxDepth },
          }));
        };
        activation = input ? await need(flow).dispatch(input.id, (_e, signal) => start(signal), controller.signal,
          async () => {
            await checkGroupDispatch(this.state, g);
            await checkLaunch(this.state,t,d0);
            if (t.guestQuestion?.via) assertRelayMember(this.state, t);
            if (prepared.relayAnswer && readRelayAnswer(this.state, g, t, d0).id !== prepared.relayAnswer.id)
              throw new OperationError('group-data-blocked');
          }) : await start();
        if (t.guestQuestion && (activation.childId !== childId || !activation.messageId)) throw new OperationError('recovery-needed');
        acceptedMessageId = activation.messageId;
        this.state.activations.set(d0.id, activation);
        void activation.result.then(() => admission.abort(), () => admission.abort());
      }
      if (controller.signal.aborted) stop();
      if ((await this.state.bot(prepared.d.bot)).updatedAt !== prepared.d.botRevision) { controller.abort('bot-changed'); throw new OperationError('conflict'); }
      await this.state.queue.run(async () => {
        await this.state.putDelivery({ ...need(this.state.table('deliveries').get(d0.id)), state: 'running',
          nativeRunId:runId,childMessageId:acceptedMessageId,...(t.guestQuestion||d0.id.startsWith('work:') ? {acceptedAt:Date.now()}:{}) });
        if (d0.id.startsWith('work:')) await refreshPlan(this.state,t);
      });
      if (t.guestQuestion?.via) await markRelay(this.state, g, t, d0.ordinal === 0 ? 'request' : 'reply', controller.signal);
      const result = await workerResult(this.state, childId, acceptedMessageId, activation?.result ?? end, controller.signal, admission);
      refusedFollowup = !activation && result.stopReason === 'refusal';
      this.state.settledInputs.add(d0.id);
      await this.runner.recordDeliveryResult(t, d0.id, prepared, childId, result, controller.signal);
    } catch (error) {
      await this.state.queue.run(async () => {
        const current = need(this.state.table('deliveries').get(d0.id));
        // Recovery belongs to the turn once the answer itself has been published and recorded.
        if (current.state === 'completed' && current.outputMessageId) throw error;
        await this.state.putDelivery({ ...current,
          state: controller.signal.aborted ? 'cancelled' : nativeDispatchStarted || error instanceof OperationError && error.code === 'dsh-bot/recovery-needed' ? 'unknown' : 'failed',
          endedAt: Date.now(), reasonCode: controller.signal.aborted ? String(controller.signal.reason ?? 'user-stop') : error instanceof OperationError ? error.code : 'native-failure' });
      });
    } finally {
      admission.abort(); clearTimeout(timer); releaseEvents(); controller.signal.removeEventListener('abort', stop);
      try {
        try {
          await (disposal ?? activation?.dispose());
        } catch (error) {
          cleanupErrors.push(error);
        }
        if ((controller.signal.aborted || refusedFollowup) && childId) {
          const root = this.state.roots.get(t.group.groupId);
          if (root && typeof this.state.ctx.subagents?.drainChildren === 'function') {
            try {
              await this.state.ctx.subagents.drainChildren(root.agent, [SessionId(childId)]);
            } catch (error) {
              cleanupErrors.push(error);
            }
          }
        }
      } finally {
        this.state.inputAdmissions.delete(d0.id); this.state.activations.delete(d0.id); this.state.settledInputs.delete(d0.id);
      }
    }
    if (cleanupErrors.length === 1) throw cleanupErrors[0];
    if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'Group delivery cleanup failed');
  }
}
