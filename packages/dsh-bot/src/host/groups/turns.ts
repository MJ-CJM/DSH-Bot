import { readPresetStatus } from '../registry/snapshot.js';
import { planSend, recheckSendPreview, sendPreview } from './send-plan.js';
import { sendDigest } from './operation-receipt.js';
import { promptGroupFollowup } from './worker-tool.js';
import { discussionInstructions, discussionSpeakers } from './discussion.js';
import { refreshPlan } from './task-plan.js';
import { captureTask } from './task-records.js';
import { relayPreference } from './relay-approval.js';
import { followupInput, groupInput, checkGroupDispatch } from './data-flow.js';
import { outlets } from '../data-flow/tool-guard.js';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { SubagentPromptRequestId } from '@deepseek-ai/dsh-subagent';
import { createUserMessage, type ContentBlock } from '@deepseek-ai/dsh-llm';
import { groupSendSchema, groupUploadedAttachment, ownerFollowUpBindingSchema, sameGroupReplyMode, type GroupKey, type GroupMessage, type GroupTurn, type OwnerFollowUpBinding } from '../../shared/groups.js';
import { OperationError, digest, need, parse, redactedErrorMetadata } from '../common/operations.js';
import { memoryOnlyIntent } from '../../shared/group-memory-intent.js';
import { sameBot } from '../../shared/identity.js';
import { guestPrompt } from './guest-question.js';
import { developmentTeam } from './development.js';
import { reviewTeam, startReview } from './open-review.js';
import { supervised } from './supervision.js';
import { groupContext, groupParticipantLabel, memberPhase } from './routing.js';

import { blocks, textOf, terminal } from './model.js';
import { settledConcurrentState } from './concurrent.js';
import type { GroupState } from './state.js';
import type { GroupRoots } from './roots.js';
import type { GroupMessages } from './messages.js';
import type { GroupTurnRunner } from './turn-runner.js';
import { ownerFollowUpChoice, verifyOwnerFollowUpChoice } from './owner-follow-up.js';
import { checkSupergroup, checkSupergroupEnqueue, type SupergroupAuthority } from './supergroup-admission.js';
export class GroupTurns {
  constructor(
    private state: GroupState,
    private roots: GroupRoots,
    private messages: GroupMessages,
    private runner: GroupTurnRunner,
  ) {}
  async send(key: GroupKey, value: unknown, authority?: SupergroupAuthority) {
    const input = parse(groupSendSchema, value);
    return this.accept(key, input, undefined, authority);
  }
  previewSend(key: GroupKey, value: unknown) {
    const input = parse(groupSendSchema, value);
    return this.state.queue.run(async () => {
      const g = this.state.record(key);
      if (g.supergroup || input.expectedDecision || input.memoryStatusOnly || memoryOnlyIntent(input.text) ||
          input.followup || input.expectedGuest || input.expectedRelay || input.relayTopic) throw new OperationError('invalid');
      if (g.archived || g.state !== 'ready' || this.state.reasons.has(g.id)) throw new OperationError('recovery-needed');
      if (g.membershipRevision !== input.expectedMembershipRevision || !sameGroupReplyMode(input.expectedReplyMode, g.replyMode))
        throw new OperationError('conflict');
      this.state.checkNewWorkMembers(g);
      const plan = await planSend(this.state, this.messages, g, this.state.roots.get(g.id), input, true, false);
      return sendPreview(this.state, g, input, plan);
    });
  }
  sendOwner(key: GroupKey, value: unknown) {
    return this.accept(key, parse(groupSendSchema, value), undefined, undefined, true);
  }
  startProactiveReview(
    key: GroupKey, value: unknown, review: NonNullable<GroupTurn['proactive']>, check: () => Promise<void>,
  ) {
    return this.accept(key, parse(groupSendSchema, value), { review, check });
  }
  ownerFollowUpChoice(key: GroupKey, predecessorTurnId: string, memberId: string) {
    return this.state.queue.run(() => ownerFollowUpChoice(this.state, key, predecessorTurnId, memberId));
  }
  ownerFollowUpUnstarted(key: GroupKey, operationId: string) {
    return this.state.queue.run(async () => {
      this.state.record(key);
      return !this.state.table('turns').get(`turn:${digest([key, operationId])}`);
    });
  }
  abandonOwnerFollowUp<T>(key: GroupKey, operationId: string, abandon: () => Promise<T>) {
    return this.state.queue.run(async () => {
      this.state.record(key);
      if (this.state.table('turns').get(`turn:${digest([key, operationId])}`)) throw new OperationError('conflict');
      return abandon();
    });
  }
  startOwnerFollowUp(
    key: GroupKey, value: { operationId: string; text: string }, choice: OwnerFollowUpBinding,
    admit: () => Promise<void>, check: () => Promise<void>,
  ) {
    const binding = parse(ownerFollowUpBindingSchema, choice);
    const input = parse(groupSendSchema, { ...value, expectedMembershipRevision: binding.membershipRevision, memberIds: [binding.memberId] });
    if (!input.text || input.followup || input.fileReceiptIds.length || input.replyTo || input.round)
      throw new OperationError('invalid');
    return this.accept(key, input, { binding, admit, check });
  }
  private accept(key: GroupKey, input: ReturnType<typeof groupSendSchema.parse>,
    restricted?: { review: NonNullable<GroupTurn['proactive']>; check: () => Promise<void> }
      | { binding: OwnerFollowUpBinding; admit: () => Promise<void>; check: () => Promise<void> }, authority?: SupergroupAuthority, ownerInput = false) {
    return this.state.queue.run(async () => {
      const proactive = restricted && 'review' in restricted ? restricted : undefined;
      const owner = restricted && 'binding' in restricted ? restricted : undefined;
      const g = this.state.record(key),
        id = `turn:${digest([key, input.operationId])}`,
        hash = sendDigest(input, {
          ...(proactive ? { proactive: proactive.review } : {}), ...(owner ? { ownerFollowUp: owner.binding } : {}),
          ...(g.supergroup ? { supergroup: g.supergroup } : {}) });
      const scoped = g.supergroup ? await checkSupergroup(this.state, g) : undefined;
      checkSupergroupEnqueue(this.state, g);
      if (g.supergroup && (!authority || this.state.supergroupAuthorities.get(g.id) !== authority || restricted ||
          input.followup || input.fileReceiptIds.length || input.replyTo && !authority.groupInput || input.text !== scoped?.text.trim()) || !g.supergroup && authority)
        throw new OperationError('approval-denied');
      const memoryIntent = ownerInput && !g.supergroup && !restricted ? memoryOnlyIntent(input.text) : undefined;
      if (input.expectedDecision && (!ownerInput || g.supergroup || restricted || input.memoryStatusOnly || memoryIntent ||
          input.followup || input.expectedGuest || input.expectedRelay || input.relayTopic)) throw new OperationError('invalid');
      if (input.jointPartnerId && (!ownerInput || g.supergroup || restricted || memoryIntent)) throw new OperationError('approval-denied');
      if (input.memoryStatusOnly && (g.supergroup || restricted || input.followup || input.replyTo && !memoryIntent)) throw new OperationError('invalid');
      const used = this.state.turns(g).flatMap(t => [
        ...(t.operationId === input.operationId ? [{ requestDigest: t.requestDigest }] : []),
        ...(t.followups ?? []).filter(row => row.operationId === input.operationId),
      ]);
      if (used.some(row => row.requestDigest !== hash)) throw new OperationError('conflict');
      if (input.followup && (input.expectedGuest || input.expectedRelay || input.relayTopic || memoryIntent && !used.length)) throw new OperationError('invalid');
      if (input.followup && !restricted) return this.followup(key, input, hash);
      const followUp = proactive?.review.followUp;
      const repair = proactive?.review.repair;
      if (proactive && (input.followup || input.fileReceiptIds.length || input.replyTo || input.round ||
          (followUp && repair) || input.memberIds.length !== (followUp || repair ? 1 : 2) || proactive.review.botRevisions.length !== input.memberIds.length))
        throw new OperationError('invalid');
      const old = this.state.table('turns').get(id);
      if (old) {
        if (old.guestQuestion && !ownerInput) throw new OperationError('approval-denied');
        if (old.requestDigest !== hash) throw new OperationError('conflict');
        return old;
      }
      // A retried receipt above belongs to the original audience. A new owner
      // message must agree with the current picker before it can start work.
      const ordinary = ownerInput && !g.supergroup && !restricted;
      if (ordinary && !sameGroupReplyMode(input.expectedReplyMode, g.replyMode)) throw new OperationError('conflict');
      if (memoryIntent === 'reference' && !input.replyTo && !input.fileReceiptIds.length) throw new OperationError('memory-text-required');
      if (memoryIntent) input = { ...input, memoryStatusOnly: true };
      this.state.checkNewWorkMembers(g);
      if (g.archived || g.state !== 'ready' || this.state.reasons.has(g.id))
        throw new OperationError('recovery-needed');
      if (g.membershipRevision !== input.expectedMembershipRevision) throw new OperationError('conflict');
      if (owner) await verifyOwnerFollowUpChoice(this.state, key, owner.binding);
      if (proactive?.review.modelRevision !== undefined && (g.modelRevision ?? 0) !== proactive.review.modelRevision) throw new OperationError('conflict');
      if (proactive?.review.memberModels && (proactive.review.memberModels.length !== input.memberIds.length || proactive.review.memberModels.some(row => !input.memberIds.includes(row.memberId)))) throw new OperationError('invalid');
      if (followUp && proactive) {
        const parent = this.state.turns(g).find(t => t.id === followUp.predecessorTurnId);
        if (!parent || !['completed', 'partial'].includes(parent.state) ||
            parent.proactive?.assignmentId !== proactive.review.assignmentId ||
            parent.proactive?.ticketId !== proactive.review.ticketId ||
            !this.state.deliveries(parent.id).some(d => d.memberId === input.memberIds[0] && d.state === 'completed'))
          throw new OperationError('conflict');
      }
      if (repair && proactive) {
        if (Date.parse(repair.deadlineAt) <= Date.now() || repair.outputTokens >= repair.maxTokens) throw new OperationError('invalid');
        if (repair.phase === 'plan') { if (repair.predecessorTurnId) throw new OperationError('invalid'); }
        else {
          const parent = this.state.turns(g).find(turn => turn.id === repair.predecessorTurnId);
          if (parent?.state !== 'completed' || parent.proactive?.assignmentId !== proactive.review.assignmentId ||
            parent.proactive.ticketId !== proactive.review.ticketId || parent.proactive.repair?.phase !== (repair.phase === 'implement' ? 'plan' : 'implement')) throw new OperationError('conflict');
        }
      }
      const root = await this.roots.restore(g);
      const plan = await planSend(this.state, this.messages, g, root, input, ownerInput, !!restricted);
      const { replied, memberRows, addressed, guest, text, choice, selected, leaderMemberId, runtime, consents,
        mentionHandoff, delegatedEngines, codex, discussion, partner, review } = plan;
      if (input.expectedDecision && sendPreview(this.state, g, input, plan).decision.id !== input.expectedDecision.id)
        throw new OperationError('conflict');
      const provider = this.state.ctx.subagents.getProvider('spawn');
      if (proactive) await proactive.check();
      else if (!owner && selected.length && (
        !provider ||
        provider.inheritsParentContext ||
        !provider.capabilities.agentPreset ||
        !provider.capabilities.agentOptions ||
        !provider.capabilities.depthLimit
      ))
        throw new OperationError('unsupported');
      const receiptIds = [...new Set(input.fileReceiptIds)];
      const uploads = receiptIds.length ? need(this.state.ctx.get('fileUploads')) : undefined;
      const files = receiptIds.map(receiptId => {
        const staged = uploads?.resolve(root.agent, receiptId as Parameters<NonNullable<typeof uploads>['resolve']>[1]);
        const block = groupUploadedAttachment(staged);
        if (!block) throw new OperationError('invalid');
        return block;
      });
      // Keep native user attribution: fileUploads retires bound receipts by user rpcId.
      // Extra protocol metadata is public JSON source data for the workspace projection.
      const source = scoped && g.supergroup ? { kind: 'dsh-bot-supergroup' as const, group: key, turnId: id,
        workId: g.supergroup.workId, originSessionId: g.supergroup.originSessionId,
        originMessageId: g.supergroup.originMessageId, originSeq: scoped.seq,
      } : proactive ? {
        kind: 'dsh-bot-group-proactive' as const, group: key, turnId: id,
        ticketId: proactive.review.ticketId, assignmentId: proactive.review.assignmentId,
        ...(repair ? { repairPhase: repair.phase } : {}),
        ...(followUp ? { factId: followUp.factId, predecessorTurnId: followUp.predecessorTurnId } : {}),
      } : owner ? { kind: 'dsh-bot-group-owner-followup' as const, group: key, turnId: id,
        groupRootSessionId: g.rootSessionId,
        cardId: owner.binding.cardId, predecessorTurnId: owner.binding.predecessorTurnId,
      } : { kind: 'user' as const, group: key, turnId: id,
        ...(input.replyTo ? { replyTo: input.replyTo } : {}), ...(files.length ? { rpcId: id } : {}) };
      const message = scoped && 'existing' in scoped && !scoped.projected ? scoped.message : createUserMessage({ source,
        content: scoped?.projected ? blocks(scoped.text) : scoped ? scoped.message.content : [...blocks(text),
          // IDs came from the native root-owned receipt and retain their native identity.
          ...files as Extract<ContentBlock, { type: 'file' | 'image' }>[]] });
      const at = Date.now();
      const relayApproval = relayPreference(this.state, g, guest);
      const turn: GroupTurn = {
        id,
        group: key,
        operationId: input.operationId,
        requestDigest: hash,
        inputMessageId: message.id,
        membershipRevision: g.membershipRevision,
        orderedMemberIds: [...selected.map(m => m.id), ...(guest?.via ? [guest.via.memberId] : [])],
        ...(!restricted && !g.supergroup && choice ? { routing: choice.routing } : {}),
        ...(mentionHandoff ? { mentionHandoff: true as const } : {}),
        ...(review ? { jointReplyDigest: review.fingerprint } : {}),
        ...(delegatedEngines.length ? { delegatedEngines } : {}),
        ...(leaderMemberId ? { leaderMemberId, supervised: g.supervision === true } : {}),
        ...(discussion ? { discussion } : {}),
        ...(guest ? { guestQuestion: guest } : {}),
        ...(relayApproval ? { relayApprovalId: relayApproval.id } : {}),
        mode: restricted ? 'round-robin' : g.mode,
        ...(proactive ? { proactive: proactive.review } : {}),
        ...(owner ? { ownerFollowUp: owner.binding } : {}),
        ...(!restricted && (guest || g.mode !== 'round-robin') ? { protocol: 2 as const, automaticExecutions: 0, continuationAllowance: guest ? 0 : this.state.registry.config.groupMaxContinuations } : {}),
        ...(g.modelSelection ? { modelSelection: { ...g.modelSelection } } : {}),
        ...(g.memberModelSelections ? { memberModelSelections: g.memberModelSelections.map(row => ({
          memberId: row.memberId, modelSelection: { ...row.modelSelection },
        })) } : {}),
        ...(input.memoryStatusOnly ? { memoryStatusOnly: true as const } : {}),
        contextThroughSeq: guest || restricted || input.memoryStatusOnly ? -1 : (this.messages.messages(g).at(-1)?.seq ?? -1),
        predecessorTurnIds: repair?.predecessorTurnId ? [repair.predecessorTurnId] : followUp ? [followUp.predecessorTurnId] :
          owner ? [owner.binding.predecessorTurnId] : guest || restricted || input.memoryStatusOnly || g.mode !== 'round-robin' ? [] : this.state.turns(g).filter(t => !terminal(t)).map(t => t.id),
        ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        state: 'accepted',
        revision: 1,
        schemaVersion: 1,
        createdAt: at,
        updatedAt: at,
      };
      // Reject an oversized required question before admitting any native or model side effect.
      const roster = memberRows.filter(m => m.enabled && m.removedAt === undefined);
      const names: string[] = [];
      const preflightParticipantNames = async () => Promise.all(
        roster.map(async (m,i) => {
          try {
            const b = await this.state.bot(m.bot);
            names[i] = b.name;
            return groupParticipantLabel(b, m.id);
          } catch {
            return m.bot.botId;
          }
        }),
      );
      const makePreflightQuestion = (): GroupMessage => ({
        id: message.id,
        seq: 0,
        at,
        text: textOf(message.content),
        turnId: id,
        authorKind: proactive || owner || (scoped && (!('existing' in scoped) || scoped.projected)) ? 'proactive' : 'user',
        ...(files.length ? { attachments: files, hasNonText: true } : {}),
        ...(turn.replyTo && !proactive && !owner && !g.supergroup ? { replyTo: turn.replyTo } : {}),
      });
      if (guest && addressed?.kind === 'match') {
        guestPrompt(input.relayTopic ? `${addressed.question}\n\n${input.relayTopic}` : addressed.question, this.state.registry.config.groupContextMaxBytes, guest.via?.name);
        const via = guest.via;
        if (via) {
          const participantNames = await preflightParticipantNames();
          const preflightQuestion = makePreflightQuestion();
          const viaRole = g.memberRoles?.find(row => sameBot(row.bot, via.bot))?.role;
          groupContext(
            g.name,
            via.name,
            participantNames,
            preflightQuestion,
            [],
            replied ? [replied] : [],
            this.state.registry.config.groupContextMaxBytes,
            viaRole,
            false,
            { from: guest.name, reply: 'x' },
            g.playbook,
          );
        }
      } else {
        const participantNames = await preflightParticipantNames();
        const preflightQuestion = makePreflightQuestion();
        if (partner) this.runner.delegatedPermission(turn, g, partner.member);
        for (const m of partner ? [...selected, partner.member] : selected) {
          const bot = await this.state.bot(m.bot);
          const team = m.id === leaderMemberId && !codex.has(m.id)
            ? developmentTeam(this.state,g,turn,preflightQuestion,roster,names) : undefined;
          const debate = !team && m.id === leaderMemberId && !codex.has(m.id)
            ? reviewTeam(this.state,g,turn,preflightQuestion,roster,names) : undefined;
          const targetRole = g.memberRoles?.find(row => sameBot(row.bot, m.bot))?.role;
          const speakers = discussion && discussionSpeakers(discussion,roster,names);
          groupContext(
            g.name,
            bot.name,
            speakers ?? debate?.labels ?? team?.labels ?? participantNames,
            preflightQuestion,
            [],
            replied ? [replied] : [],
            this.state.registry.config.groupContextMaxBytes,
            targetRole,
            Boolean(turn.memoryStatusOnly),
            undefined,
            g.playbook,
            partner ? (m.id === partner.member.id ? 'joint' : { joint: true, reports: [] }) :
              memberPhase(this.state, turn, g, m.bot, codex.has(m.id), bot.tools.deny) ?? (team ? 'development' : supervised(this.state,turn) ? 'coordinate' : leaderMemberId ? 'lead' : undefined),
            debate ? startReview(debate,/\p{Script=Han}/u.test(preflightQuestion.text)).instructions :
              discussion && speakers ? discussionInstructions(discussion, 0, false, preflightQuestion.text, speakers) : undefined,
            undefined, false, review,
          );
        }
      }
      if (discussion) for (const m of memberRows) {
        if (discussion.memberIds.includes(m.id)) this.runner.delegatedPermission(turn,g,m);
      }
      if (owner) {
        await verifyOwnerFollowUpChoice(this.state, key, owner.binding);
        await owner.admit();
      }
      recheckSendPreview(this.state, g, input, plan);
      const flowId = await groupInput(this.state, g, root.agent, JSON.stringify(message), id);
      const flow = outlets(this.state.registry);
      if (flowId) {
        turn.inputFlowId = flowId;
        turn.inputFlowSessionId = need(flow).get(flowId).envelope?.binding.invocation.split('/')[0];
        await need(flow).persist(flowId, () => this.state.putTurn(turn));
      }
      else await this.state.putTurn(turn);
      let phase: 'deliveries' | 'dispatch' | 'flush' | 'finalize' | 'schedule' = 'deliveries';
      let inputSeq: number | undefined;
      try {
        // The first @ is the coordinator. Reserve its only call for the
        // approved report. Enqueue through the normal permission and budget
        // checks before the scheduler can start any worker or local tool.
        if (partner) await this.runner.enqueue(turn, partner.member.id, message.id,
          `group-handoff:${digest([turn.id, message.id, partner.member.id])}`);
        const statuses = partner ? [] : await readPresetStatus(this.state.registry);
        for (const [ordinal, m] of (partner ? [] : selected).entries()) {
          const bot = await this.state.bot(m.bot);
          if ((proactive && bot.updatedAt !== proactive.review.botRevisions[ordinal]) ||
            (owner && bot.updatedAt !== owner.binding.botRevision))
            throw new OperationError('conflict');
          const status = need(statuses.find((s) => s.id === bot.id));
          if (consents.get(m.id)?.remember) {
            const permission = await need(runtime).remember(this.state, g, need(codex.get(m.id)));
            codex.set(m.id, permission);
          }
          await this.state.putDelivery({
            id: `${id}:${ordinal}`,
            turnId: id,
            memberId: m.id,
            ...(codex.has(m.id)?{codex:codex.get(m.id)}:{}),
            ordinal,
            bot: m.bot,
            botRevision: bot.updatedAt,
            presetId: status.presetId,
            contextOutputMessageIds: [],
            contextTruncated: false,
            state: 'pending',
          });
        }
        phase = 'dispatch';
        using receiptBinding = uploads?.bindPrompt(root.agent, receiptIds as Parameters<NonNullable<typeof uploads>['bindPrompt']>[1], id);
        const append = async () => { await checkGroupDispatch(this.state, g);
          if (scoped && 'existing' in scoped) {
            const event = root.agent.session.snapshotEvents().find(row => row.type === 'user/message' && row.data.id === message.id);
            if (!event || Number(event.seq) !== scoped.seq) throw new OperationError('approval-denied');
            return event;
          }
          return root.agent.session.append('user/message', message, { surfaceOp: 'append' }); };
        const send = restricted ? async () => {
          if (owner) await verifyOwnerFollowUpChoice(this.state, key, owner.binding);
          await restricted.check();
          return append();
        } : append;
        const event = flowId ? await need(flow).dispatch(flowId, send) : restricted ? await send() : await append();
        inputSeq = Number(event.seq);
        receiptBinding?.commit();
        phase = 'flush';
        await this.roots.flush(root);
        phase = 'finalize';
        // An unaddressed message in mentions-only mode is part of the shared
        // history. Finish after the durable append, without scheduling a worker.
        if (!selected.length) return await this.state.putTurn({ ...turn, inputSeq, state: 'completed' });
        const accepted = await this.state.putTurn({ ...turn, inputSeq });
        // A metadata write must never turn an accepted user input into a duplicate send.
        try { await captureTask(this.state,g,()=>this.messages.messages(g)); }
        catch { this.state.ctx.logger.warn('[dsh-bot] Task linkage will be rebuilt from published turns'); }
        if (restricted) this.state.proactiveChecks.set(id, restricted.check);
        phase = 'schedule';
        this.schedule(accepted);
        return accepted;
      } catch (error) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group turn acceptance failed; marking recovery_needed', {
          groupId: g.id, turnId: id, phase, ...redactedErrorMetadata(error),
        });
        try {
          const current = this.state.table('turns').get(id) ?? turn;
          await this.state.putTurn({
            ...current,
            ...(inputSeq !== undefined ? { inputSeq } : {}),
            state: 'recovery_needed',
          });
        } catch (markError) {
          this.state.ctx.logger?.warn?.('[dsh-bot] Failed to persist recovery_needed on group turn', {
            groupId: g.id, turnId: id, phase, ...redactedErrorMetadata(markError),
          });
        }
        throw new OperationError('recovery-needed');
      }
    });
  }
  /** Resume after an exact owner approval, which may arrive while the first worker is settling. */
  resumeRelay(turn: GroupTurn) {
    const run = () => {
      const current = this.state.table('turns').get(turn.id);
      if (!this.state.stopped && current && this.state.deliveries(turn.id).some(d => d.state === 'pending')) this.schedule(current);
    };
    const previous = this.state.chains.get(turn.id);
    if (previous) void previous.then(run, run).catch(() => {});
    else run();
  }
  private schedule(accepted: GroupTurn) {
    const id = accepted.id;
    const limit = accepted.protocol === 2 ? Number.MAX_SAFE_INTEGER : 1;
    const running = this.state.schedule(accepted.group.groupId, limit, async () => {
      try { await this.runner.execute(id); }
      catch (error) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group turn execution failed; marking recovery_needed', {
          groupId: accepted.group.groupId, turnId: id, phase: 'execute', ...redactedErrorMetadata(error),
        });
        await this.state.queue.run(async () => {
          try {
            const t = this.state.table('turns').get(id);
            if (t && !terminal(t)) {
              await this.state.putTurn({ ...t, state: 'recovery_needed' });
              // The runner has drained. Unstarted requests will not get another wake-up.
              for (const d of this.state.deliveries(id)) if (d.state === 'pending')
                await this.state.putDelivery({ ...d, state: 'cancelled', reasonCode: 'previous-result-unknown', endedAt: Date.now() });
            }
          } catch (markError) {
            this.state.ctx.logger?.warn?.('[dsh-bot] Failed to persist recovery_needed after turn execution failure', {
              groupId: accepted.group.groupId, turnId: id, phase: 'execute', ...redactedErrorMetadata(markError),
            });
          }
        });
      }
    });
    this.state.chains.set(id, running);
    void running.finally(() => {
      if (this.state.chains.get(id) === running) this.state.chains.delete(id);
      this.state.proactiveChecks.delete(id);
    }).catch(() => {});
  }
  /** Queue-owned, durable acceptance prevents re-dispatch after an unknown native outcome. */
  private async followup(key: GroupKey, input: ReturnType<typeof groupSendSchema.parse>, hash: string) {
    const g = this.state.record(key), target = need(input.followup);
    const t = this.state.turns(g).find(row => row.id === target.turnId);
    if (!t) throw new OperationError('not-found');
    if (t.proactive || t.ownerFollowUp || t.guestQuestion) throw new OperationError('unsupported');
    const old = t.followups?.find(row => row.operationId === input.operationId);
    if (old) {
      if (old.requestDigest !== hash) throw new OperationError('conflict');
      if (old.state !== 'accepted') throw new OperationError('recovery-needed');
      return t;
    }
    if (t.memoryStatusOnly) throw new OperationError('invalid');
    this.state.checkNewWorkMembers(g);
    if (!input.text || input.fileReceiptIds.length || input.memberIds.length || input.round || input.replyTo)
      throw new OperationError('invalid');
    if (g.membershipRevision !== input.expectedMembershipRevision || t.membershipRevision !== g.membershipRevision)
      throw new OperationError('conflict');
    const d = this.state.deliveries(t.id).find(row => row.id === target.deliveryId);
    const active = d && this.state.activations.get(d.id), controller = d && this.state.controllers.get(d.id);
    const worker = d?.childSessionId && t.protocol === 2 ? this.state.workers.get(d.childSessionId) : undefined;
    const childId = active?.childId ?? (worker?.deliveryId === d?.id && worker?.isActive?.() ? d?.childSessionId : undefined);
    const inputAdmission = d && this.state.inputAdmissions.get(d.id);
    const member = d && this.state.members(g).find(m => m.id === d.memberId && m.enabled && m.removedAt === undefined);
    if (!d || !childId || !controller || !inputAdmission || !member || d.state !== 'running' || d.skipped ||
      this.state.settledInputs.has(d.id) || inputAdmission.signal.aborted || terminal(t) ||
      g.archived || this.state.cancelledTurns.has(t.id) || controller.signal.aborted)
      throw new OperationError('unavailable');
    const admissionSignal = AbortSignal.any([controller.signal, inputAdmission.signal]);
    const assertInputOpen = () => {
      if (admissionSignal.aborted || this.state.stopped || this.state.settledInputs.has(d.id) || (t.protocol === 2 ? this.state.workers.get(childId) !== worker || !worker?.isActive?.() : this.state.activations.get(d.id) !== active))
        throw new OperationError('unavailable');
    };
    await this.state.validateMembers([d.bot]);
    // Validation and native storage can yield while the result settles outside this queue.
    assertInputOpen();
    const root = need(this.state.roots.get(g.id));
    const message = createUserMessage({ source: { kind: 'dsh-bot-group-followup', group: key,
      turnId: t.id, deliveryId: d.id, replyTo: d.triggerMessageId ?? t.inputMessageId }, content: blocks(input.text) });
    const receipt = { operationId: input.operationId, requestDigest: hash, deliveryId: d.id,
      messageId: message.id, state: 'dispatching' as const };
    const flowId = await groupInput(this.state, g, root.agent, JSON.stringify(message), `followup:${input.operationId}`);
    const flow = outlets(this.state.registry);
    assertInputOpen();
    const persist = () => {
      assertInputOpen();
      return this.state.putTurn({ ...t, followups: [...(t.followups ?? []), receipt] });
    };
    if (flowId) await need(flow).persist(flowId, persist); else await persist();
    let phase: 'dispatch' | 'flush' | 'prompt' | 'finalize' = 'dispatch';
    try {
      const append = () => root.agent.session.append('user/message', message, { surfaceOp: 'append' });
      assertInputOpen();
      if (flowId) await need(flow).dispatch(flowId, append, admissionSignal); else append();
      phase = 'flush';
      await this.roots.flush(root);
      phase = 'prompt';
      const childMessageId = await followupInput(this.state, g, root.agent, d.bot, childId,
        input.text, `followup:${input.operationId}`, admissionSignal, () => {
          assertInputOpen();
          const content = blocks(input.text);
          return promptGroupFollowup(worker, input.operationId, content, () => this.state.ctx.subagents.prompt({
            requestId: input.operationId as SubagentPromptRequestId, parentSessionId: root.agent.session.id,
            childSessionId: SessionId(childId), mode: 'continuable', delivery: 'steer', content,
          }, admissionSignal));
        }, [message.id]);
      phase = 'finalize';
      const current = need(this.state.table('turns').get(t.id));
      return this.state.putTurn({ ...current, followups: current.followups?.map(row => row.operationId === input.operationId
        ? { ...row, state: 'accepted', childMessageId: childMessageId.messageId } : row) });
    } catch (error) {
      this.state.ctx.logger?.warn?.('[dsh-bot] Group follow-up dispatch failed; marking unknown', {
        groupId: g.id, turnId: t.id, deliveryId: d.id, phase, ...redactedErrorMetadata(error),
      });
      try {
        const current = need(this.state.table('turns').get(t.id));
        await this.state.putTurn({ ...current, followups: current.followups?.map(row => row.operationId === input.operationId
          ? { ...row, state: 'unknown' } : row) });
      } catch (markError) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Failed to persist unknown state on group follow-up', {
          groupId: g.id, turnId: t.id, deliveryId: d.id, phase, ...redactedErrorMetadata(markError),
        });
      }
      throw new OperationError('recovery-needed');
    }
  }
  async cancel(key: GroupKey, turnId: string, revision: number) {
    return this.state.queue.run(async () => {
      const g = this.state.record(key),
        t = this.state.turns(g).find((t) => t.id === turnId);
      if (!t) throw new OperationError('not-found');
      if (t.revision !== revision) throw new OperationError('conflict');
      if (terminal(t) && t.state !== 'paused') return t;
      this.state.cancelledTurns.add(t.id);
      this.state.wakeTurns.get(t.id)?.();
      for (const d of this.state.deliveries(t.id)) {
        this.state.controllers.get(d.id)?.abort('user-task-stop');
        if (d.state === 'pending') await this.state.putDelivery({ ...d, state: 'cancelled', reasonCode: 'user-task-stop', endedAt: Date.now() });
      }
      const active = this.state.deliveries(t.id).some((d) => ['starting', 'running'].includes(d.state));
      const stopped = await this.state.putTurn({ ...t, state: active ? t.state : 'cancelled' });
      if (this.state.taskRecords && t.leaderMemberId) await refreshPlan(this.state,stopped);
      if (!this.state.chains.has(t.id)) this.state.cancelledTurns.delete(t.id);
      return stopped;
    });
  }
  async continueTurn(key: GroupKey, turnId: string, revision: number) {
    return this.state.queue.run(async () => {
      const g = this.state.record(key), t = need(this.state.turns(g).find(row => row.id === turnId));
      if (g.supergroup || t.memoryStatusOnly) throw new OperationError('approval-denied');
      if (t.revision !== revision || t.membershipRevision !== g.membershipRevision) throw new OperationError('conflict');
      if (t.protocol !== 2 || t.state !== 'paused' || g.archived || this.state.chains.has(t.id)) throw new OperationError('unavailable');
      if (!this.state.registry.config.groupMaxContinuations) throw new OperationError('invalid');
      this.state.checkNewWorkMembers(g);
      await this.roots.restore(g);
      const next = await this.state.putTurn({ ...t, state: 'accepted', continuationAllowance: (t.automaticExecutions ?? 0) + this.state.registry.config.groupMaxContinuations });
      this.schedule(next);
      return next;
    });
  }
  async stopMember(key: GroupKey, turnId: string, memberId: string, revision: number) {
    return this.state.queue.run(async () => {
      const g = this.state.record(key), t = need(this.state.turns(g).find(row => row.id === turnId));
      if (t.revision !== revision) throw new OperationError('conflict');
      if (t.protocol !== 2 || !['accepted', 'running', 'paused'].includes(t.state) || !this.state.members(g).some(m => m.id === memberId)) throw new OperationError('invalid');
      const next = await this.state.putTurn({ ...t, stoppedMemberIds: [...new Set([...(t.stoppedMemberIds ?? []), memberId])] });
      for (const d of this.state.deliveries(t.id).filter(d => d.memberId === memberId)) {
        this.state.controllers.get(d.id)?.abort('user-member-stop');
        if (d.state === 'pending') await this.state.putDelivery({ ...d, state: 'cancelled', endedAt: Date.now(), reasonCode: 'user-member-stop' });
      }
      this.state.wakeTurns.get(t.id)?.();
      if (next.state === 'paused') {
        const state = settledConcurrentState(this.state.deliveries(t.id), false);
        if (state !== 'paused') return this.state.putTurn({ ...next, state });
      }
      return next;
    });
  }
  async archive(key: GroupKey, revision: number) {
    const next = await this.state.queue.run(async () => {
      let g = this.state.record(key);
      if (g.revision !== revision) throw new OperationError('conflict');
      g = await this.roots.reconcilePendingRename(g);
      const next = { ...g, archived: true, revision: g.revision + 1, updatedAt: Date.now() };
      await this.state.putGroup(next);
      const activeTurns = this.state.turns(g).filter((t) => !terminal(t) || t.state === 'paused');
      for (const t of activeTurns) {
        this.state.cancelledTurns.add(t.id);
        this.state.wakeTurns.get(t.id)?.();
        for (const d of this.state.deliveries(t.id)) {
          this.state.controllers.get(d.id)?.abort('user-task-stop');
        }
      }
      for (const t of activeTurns) {
        for (const d of this.state.deliveries(t.id)) {
          if (d.state !== 'pending') continue;
          try {
            await this.state.putDelivery({ ...d, state: 'cancelled', reasonCode: 'user-task-stop', endedAt: Date.now() });
          } catch (error) {
            this.state.ctx.logger?.warn?.('[dsh-bot] Group archive could not persist cancelled delivery', {
              groupId: next.id, turnId: t.id, deliveryId: d.id, phase: 'archive-cancel-delivery', ...redactedErrorMetadata(error),
            });
          }
        }
        if (t.state === 'paused') {
          try {
            await this.state.putTurn({ ...t, state: 'cancelled' });
            this.state.cancelledTurns.delete(t.id);
          } catch (error) {
            this.state.ctx.logger?.warn?.('[dsh-bot] Group archive could not persist cancelled turn', {
              groupId: next.id, turnId: t.id, phase: 'archive-cancel-turn', ...redactedErrorMetadata(error),
            });
          }
        }
      }
      return next;
    });
    const settled = await Promise.allSettled(this.state.turns(next).map(t => this.state.chains.get(t.id)));
    for (const outcome of settled) {
      if (outcome.status === 'rejected') {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group archive observed rejected turn chain', {
          groupId: next.id, phase: 'archive-chains', ...redactedErrorMetadata(outcome.reason),
        });
      }
    }
    await this.state.queue.run(async () => {
      const h = this.state.roots.get(next.id);
      if (!h) return;
      try {
        await this.state.ctx.subagents.drainDescendants([h.agent]);
      } catch (error) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group archive descendant drain failed', {
          groupId: next.id, phase: 'archive-drain', ...redactedErrorMetadata(error),
        });
      }
      try {
        await this.roots.flush(h);
      } catch (error) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group archive root flush failed', {
          groupId: next.id, phase: 'archive-flush', ...redactedErrorMetadata(error),
        });
      }
      let released = h.ownership === 'borrowed';
      try {
        await this.roots.release(h);
        released = true;
      } catch (error) {
        this.state.ctx.logger?.warn?.('[dsh-bot] Group archive root release failed', {
          groupId: next.id, phase: 'archive-release', ...redactedErrorMetadata(error),
        });
      }
      if (released && this.state.roots.get(next.id) === h) this.state.roots.delete(next.id);
    });
    return next;
  }
}
