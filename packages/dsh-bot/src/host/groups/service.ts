import { realpathSync } from 'node:fs';
import { engineName } from '../../shared/external-dispatch.js';
import { engines } from './engines.js';
import { groupContextId } from './context-flow.js';
import { amend, currentBook, deriveBook, recordsEnabled, storeBook, taskDomain } from './task-records.js';
import { taskChange, type TaskChange, type TaskDetail } from '../../shared/task-records.js';
import { taskMetrics } from './task-metrics.js';
import { sameBot, sameGroupReaders, type BotKey } from '../../shared/identity.js';
import { getGroupWorkerBinding, installWorkerTools, isLiveGroupWorker, workerReservations } from './worker-tool.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { SessionSeq } from '@deepseek-ai/dsh-session';
import { GROUP_ROOT_PRESET, groupSetEngineAccessSchema } from '../../shared/groups.js';
import { need, OperationError, parse } from '../common/operations.js';
import type { Context } from '@deepseek-ai/cordis';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import type { DshBotRegistry } from '../registry.js';

import { groupExportReviewsDomain, type groupsDomain } from './model.js';
import type { RelayDetailsRequest } from '../../shared/group-relay-details.js';
import type { FlowRecord } from '../../shared/managed-flow.js';
import { readRelayDetails } from './relay-details.js';
import { guestDeliveryKey } from './guest-question.js';
import { GroupState } from './state.js';
import { GroupRoots } from './roots.js';
import { GroupDeletionService } from './deletion.js';
import { TeamRecipes } from './team-recipes.js';
import { GroupMembers } from './members.js';
import { operationReceipt } from './operation-receipt.js';
import { GroupMessages } from './messages.js';
import { GroupTurnRunner } from './turn-runner.js';
import { GroupTurns } from './turns.js';
import { GroupRecall } from './recall.js';
import { GroupExportReview } from './export-review.js';
import { outlets } from '../data-flow/tool-guard.js';
import type { ProactiveGroupCopyRef } from '../data-flow/outlets.js';
import { GroupExportSettings } from './export-settings.js';
import type { GroupDelivery, GroupKey, GroupRecord, GroupTurn } from '../../shared/groups.js';
import { supergroupMetadata, validateSupergroupAuthority, type SupergroupAuthority, type SupergroupExpertHandler } from './supergroup-admission.js';
export { groupsDomain } from './model.js';
export interface GroupFactPage {
  group: GroupKey;
  since: number;
  ids: readonly string[];
  offset: number;
}
/** Public facade: compose domain modules and own their coordinated shutdown. */
export class Groups {
  private state: GroupState;
  private roots: GroupRoots;
  private deletion: GroupDeletionService;
  private membership: GroupMembers;
  readonly teamRecipes: TeamRecipes;
  readonly exportReview: GroupExportReview;
  readonly exportSettings: GroupExportSettings;
  private messages: GroupMessages;
  private turns: GroupTurns;
  private recallReader: GroupRecall;
  constructor(ctx: Context, registry: DshBotRegistry, domain: Domain<typeof groupsDomain>, changed: () => void) {
    this.state = new GroupState(ctx, registry, domain, changed);
    this.roots = new GroupRoots(this.state);
    this.deletion = new GroupDeletionService(this.state, this.roots, async (group, mode) => {
      const turns = this.state.turns(group).filter(turn => turn.proactive);
      if (!turns.length) return true;
      const refs = this.proactiveRefs(turns);
      return !!refs && !!await outlets(this.state.registry)?.purgeProactiveGroupCopies(new Set(), refs, mode);
    });
    this.exportSettings = new GroupExportSettings(this.state);
    this.membership = new GroupMembers(this.state, this.roots);
    this.teamRecipes = new TeamRecipes(this.state, this.membership);
    this.messages = new GroupMessages(this.state, this.roots);
    const runner = new GroupTurnRunner(this.state, this.roots, this.messages);
    this.exportReview = new GroupExportReview(this.state, this.roots, t => this.turns.resumeRelay(t),
      t => runner.queueLeaderSummary(t, this.state.deliveries(t.id)), (t, id) => runner.queueReviewedReturns(t, id));
    this.state.offWorkers = installWorkerTools(this.state, runner);
    this.turns = new GroupTurns(this.state, this.roots, this.messages, runner);
    this.recallReader = new GroupRecall(this.state);
  }
  lifecycle() {
    return {
      phase: this.state.shutdownPhase,
      ownedRoots: [...this.state.roots.values()].filter(root => root.ownership === 'owned').length,
      workers: this.state.chains.size,
      activations: this.state.activations.size,
    };
  }
  async start(preset?: Parameters<GroupRoots['start']>[0]) {
    this.state.exportReviews = await this.state.ctx.storageDomain.open(groupExportReviewsDomain);
    this.state.taskRecords = await this.state.ctx.storageDomain.open(taskDomain);
    await this.deletion.recover();
    await this.roots.start(preset);
  }
  setWorkingDirectory(...args: Parameters<GroupRoots['setWorkingDirectory']>) { return this.roots.setWorkingDirectory(...args); }
  open(...args: Parameters<GroupRoots['open']>) { return this.roots.open(...args); }
  /** Whether this session is the root of a known group (including roots created before the `group-root-` ids). */
  dispatchDirectory(target: import('../../shared/external-dispatch.js').DispatchGroup, bot: BotKey) {
    const group = this.state.record({ groupId: target.groupId, groupCreatedAt: target.groupCreatedAt });
    if (this.state.reasons.has(group.id)) return undefined;
    const agent = this.state.roots.get(group.id)?.agent;
    const dir = agent && !group.archived && !group.supergroup && group.state === 'ready' &&
      group.membershipRevision === target.membershipRevision && this.state.members(group).some(m =>
        m.id === target.memberId && m.enabled && m.removedAt === undefined && sameBot(bot, m.bot))
        ? agent.ctx.get('workingDirectory')?.get(agent.session) : undefined;
    if (!dir) return undefined;
    if (typeof this.state.registry.isManagedWorkspacePathSync === 'function' && dir !== group.cwd) {
      try {
        const canonical = realpathSync(dir);
        const canonicalGroup = (() => { try { return realpathSync(group.cwd); } catch { return group.cwd; } })();
        if (canonical !== dir) return undefined;
        if (canonical !== canonicalGroup && this.state.registry.isManagedWorkspacePathSync(canonical)) {
          return undefined;
        }
      } catch {
        return undefined;
      }
    }
    return dir;
  }
  allowsReadOnlyDispatch(target: import('../../shared/external-dispatch.js').DispatchGroup, bot: BotKey, cwd: string) {
    return this.dispatchDirectory(target, bot) === cwd;
  }
  isRoot(sessionId: string): boolean {
    return [...this.state.table('groups').entries()].some(([, group]) => group.rootSessionId === sessionId);
  }
  /** Host-only, synchronous: forgetting already owns the memory queue. Input
   * flow envelopes are erased before verification, so use durable references. */
  groupContextIds(candidates: ReadonlyMap<string, readonly string[]>) {
    const pending = new Map(candidates), verified = new Set<string>();
    const check = (turn: GroupTurn, ref: GroupTurn | GroupDelivery) => {
      const session = ref.inputFlowSessionId;
      const copies = session && pending.get(session);
      if (!session || !copies || !ref.inputFlowId) return;
      const group = this.state.table('groups').get(turn.group.groupId);
      if (!group || group.supergroup || group.createdAt !== turn.group.groupCreatedAt ||
          session !== groupContextId(group.id, group.createdAt, turn.membershipRevision, copies)) return;
      verified.add(session);
      pending.delete(session);
    };
    for (const [, turn] of this.state.table('turns').entries()) {
      check(turn, turn);
      for (const delivery of this.state.deliveries(turn.id)) check(turn, delivery);
      if (!pending.size) break;
    }
    // Deletion removes turns and deliveries. Its durable group generation and
    // final revision still bound every prior membership revision from above.
    for (const [, deletion] of this.state.table('deletions').entries()) {
      if (!pending.size) break;
      const { groupId, groupCreatedAt } = deletion.group;
      for (const [session, copies] of pending) {
        for (let rev = 1; rev <= deletion.revision; rev++) {
          if (session !== groupContextId(groupId, groupCreatedAt, rev, copies)) continue;
          verified.add(session);
          pending.delete(session);
          break;
        }
      }
    }
    return verified;
  }
  /** A worker's receipt identifies its isolated destination, even after the worker has exited. */
  isWorkerInput(flowId: string, source: string, call: string, bot: BotKey, sessions: ReadonlySet<string>) {
    const row = this.state.table('deliveries').get(call);
    if (!row?.childSessionId || row.id !== call || sessions.has(source) || sessions.has(row.childSessionId) || row.inputFlowId !== flowId ||
        row.inputFlowSessionId !== source || !sameBot(row.bot, bot)) return false;
    const turn = this.state.table('turns').get(row.turnId);
    const group = turn && this.state.table('groups').get(turn.group.groupId);
    if (!turn || turn.id !== row.turnId || !group || group.id !== turn.group.groupId || group.createdAt !== turn.group.groupCreatedAt ||
        group.supergroup || sessions.has(group.rootSessionId) || row.childSessionId === group.rootSessionId ||
        turn.proactive || turn.ownerFollowUp) return false;
    const guest = turn.guestQuestion;
    if (!guest) return true;
    // Only the second leg consumes group context. Prove its destination from the
    // original handoff, even if the member has since left or the worker stopped.
    const via = guest.via;
    if (!via || row.ordinal !== 1 || call !== `${turn.id}:1` || row.memberId !== via.memberId ||
        !sameBot(row.bot, via.bot) || sameBot(row.bot, guest.bot) || row.botRevision !== via.botRevision ||
        row.presetId !== via.presetId || turn.orderedMemberIds.length !== 2 || turn.orderedMemberIds[1] !== row.memberId) return false;
    const first = this.state.table('deliveries').get(`${turn.id}:0`);
    return !!first?.childSessionId && first.id === `${turn.id}:0` && first.turnId === turn.id && first.ordinal === 0 &&
      first.memberId === turn.orderedMemberIds[0] && first.memberId === guestDeliveryKey(guest.bot) && sameBot(first.bot, guest.bot) &&
      first.state === 'completed' && first.answeredAt !== undefined && !!first.relayAnswerFlowId && !first.outputMessageId &&
      first.childSessionId !== row.childSessionId && first.childSessionId !== group.rootSessionId && !sessions.has(first.childSessionId);
  }
  /** The guest's answer goes to a new worker, never the member's private main.
   * Prove the destination from the retained handoff without opening its body. */
  isWorkerRelayResult(flow: FlowRecord, bot: BotKey, sessions: ReadonlySet<string>) {
    const e = flow.envelope;
    if (e?.outlet !== 'group-result' || e.binding.target.kind !== 'bot' || !sameBot(e.binding.target.bot, bot)) return false;
    const [source, call, extra] = e.binding.invocation.split('/');
    if (!source || !call?.endsWith(':0:result') || extra !== undefined || sessions.has(source)) return false;
    const first = this.state.table('deliveries').get(call.slice(0, -':result'.length));
    if (!first || first.childSessionId !== source || first.acceptedAt === undefined || !sameBot(first.bot, e.binding.bot) ||
        `${first.id}:result` !== call || first.id !== `${first.turnId}:0` || first.outputMessageId) return false;
    const turn = this.state.table('turns').get(first.turnId), guest = turn?.guestQuestion;
    if (!turn || turn.id !== first.turnId || turn.ownerFollowUp || turn.proactive || turn.memoryStatusOnly ||
        !guest?.via || !sameBot(guest.via.bot, bot) || sameBot(guest.bot, bot) ||
        turn.orderedMemberIds.length !== 2 || turn.orderedMemberIds[0] !== first.memberId || turn.orderedMemberIds[1] !== guest.via.memberId ||
        !sameBot(guest.bot, first.bot) || first.ordinal !== 0 || first.memberId !== guestDeliveryKey(guest.bot) ||
        e.label.readers === 'shared' || !e.label.readers.some(r => sameBot(r, guest.bot))) return false;
    const memberId = `${turn.id}:1`, member = this.state.table('deliveries').get(memberId);
    if (flow.state === 'delivered') {
      return first.relayAnswerFlowId === flow.id && (!!flow.grantUse || e.label.readers.some(r => sameBot(r, bot))) &&
        member?.id === memberId && !!member.inputFlowId && !!member.inputFlowSessionId &&
        this.isWorkerInput(member.inputFlowId, member.inputFlowSessionId, member.id, bot, sessions);
    }
    // A held answer has no recipient session yet. Only its exact pending review
    // can establish non-delivery, never an unknown or interrupted dispatch.
    if (flow.state !== 'awaiting-approval' || flow.grantUse || member || first.state !== 'failed' ||
        first.reasonCode !== 'export-approval-required' || first.exportFlowId !== flow.id || first.relayAnswerFlowId) return false;
    const group = this.state.table('groups').get(turn.group.groupId);
    return e.label.readers.length === 1 && !!group && group.id === turn.group.groupId &&
      group.createdAt === turn.group.groupCreatedAt && !group.supergroup && !sessions.has(group.rootSessionId) &&
      source !== group.rootSessionId;
  }
  /** Lookup only. A matching ID is not evidence of delivery or permission to read the answer. */
  workerGroupHandoff(flow: FlowRecord): string | undefined {
    const e = flow.envelope;
    if (flow.state !== 'delivered' || e?.outlet !== 'group-result' || e.binding.target.kind !== 'group') return;
    const [worker, call, extra] = e.binding.invocation.split('/');
    if (!worker || !call?.endsWith(':1:result') || extra !== undefined) return;
    const turnId = call.slice(0, -':1:result'.length);
    if (turnId) return this.state.table('deliveries').get(`${turnId}:0`)?.relayAnswerFlowId;
  }
  /** Historical routing evidence only. Neither worker used the guest's private
   * main as its execution session. The caller verifies both grants and lineage. */
  isWorkerGroupPost(flow: FlowRecord, handoff: FlowRecord, owner: BotKey, sessions: ReadonlySet<string>): boolean {
    const post = flow.envelope, reply = handoff.envelope;
    if (post?.binding.target.kind !== 'group' || !reply || handoff.state !== 'delivered' ||
        flow.id === handoff.id || this.workerGroupHandoff(flow) !== handoff.id ||
        !sameBot(reply.binding.bot, owner) || reply.binding.userScope !== post.binding.userScope ||
        !this.isWorkerRelayResult(handoff, post.binding.bot, sessions)) return false;
    const call = post.binding.invocation.split('/')[1];
    if (!call) return false;
    const member = this.state.table('deliveries').get(call.slice(0, -':result'.length));
    if (!member?.childSessionId || post.binding.invocation !== `${member.childSessionId}/${member.turnId}:1:result` ||
        member.state !== 'completed' || member.stopReason !== 'completed' || member.acceptedAt === undefined ||
        !member.childMessageId || member.joinedDeliveryId || member.relayAnswerFlowId || member.exportFlowId || member.reasonCode ||
        !member.outputMessageId || member.outputSeq === undefined || !Number.isSafeInteger(member.outputSeq)) return false;
    const turn = this.state.table('turns').get(member.turnId);
    const first = this.state.table('deliveries').get(`${member.turnId}:0`);
    if (!turn || (turn.state !== 'idle' && turn.state !== 'completed') || turn.stoppedMemberIds?.length ||
        !turn.inputFlowId || !turn.inputFlowSessionId || sessions.has(turn.inputFlowSessionId) ||
        !turn.inputMessageId || turn.inputSeq === undefined || member.outputSeq <= turn.inputSeq ||
        !first?.childMessageId || first.joinedDeliveryId || first.stopReason !== 'completed' || first.outputSeq !== undefined ||
        reply.binding.invocation !== `${first.childSessionId}/${turn.id}:0:result` ||
        first.exportFlowId || first.reasonCode || first.answeredAt === undefined || first.answeredAt > member.acceptedAt ||
        !first.inputFlowSessionId || sessions.has(first.inputFlowSessionId) ||
        new Set([turn.inputMessageId, first.childMessageId, member.childMessageId, member.outputMessageId]).size !== 4 ||
        this.state.deliveries(turn.id).length !== 2) return false;
    // Compare the audience recorded at publication, not today's group roster.
    const input = this.state.registry.memoryKernel?.domain.table('flows').get(turn.inputFlowId);
    const question = input?.envelope, target = post.binding.target;
    return input?.id === turn.inputFlowId && input.state === 'delivered' && !input.grantUse &&
      question?.outlet === 'group-input' && question.binding.target.kind === 'group' &&
      question.binding.invocation === `${turn.inputFlowSessionId}/${turn.id}` &&
      question.binding.userScope === post.binding.userScope && post.label.groupCopies?.includes(input.id) === true &&
      [target, question.binding.target].every(t => t.groupId === turn.group.groupId && t.groupCreatedAt === turn.group.groupCreatedAt) &&
      sameGroupReaders(target.members, question.binding.target.members) &&
      target.members.some(reader => sameBot(reader, post.binding.bot)) && !target.members.some(reader => sameBot(reader, owner));
  }
  deleteGroup(key: GroupKey, expectedRevision: number) { return this.deletion.remove(key, expectedRevision); }
  create(value: unknown) { return this.membership.create(value); }
  createSupergroup(value: unknown, authority: SupergroupAuthority) { return this.membership.create(value, authority); }
  editMembers(key: GroupKey, value: unknown) { return this.membership.editMembers(key, value); }
  getMemberEditResult(key: GroupKey, operationId: string) { return this.membership.getMemberEditResult(key, operationId); }
  edit(key: GroupKey, value: unknown) { return this.membership.edit(key, value); }
  editSupergroup(key: GroupKey, value: unknown, authority: SupergroupAuthority) { return this.membership.edit(key, value, authority); }
  refreshSupergroupAuthority(key: GroupKey, authority: SupergroupAuthority) {
    return this.state.queue.run(async () => {
      const group = this.state.record(key), old = group.supergroup, next = supergroupMetadata(authority);
      if (!old || group.archived || group.state !== 'ready' || old.workId !== next.workId ||
          old.originSessionId !== next.originSessionId || JSON.stringify(old.owner) !== JSON.stringify(next.owner) ||
          JSON.stringify(old.readers) !== JSON.stringify(next.readers) ||
          this.state.turns(group).some(turn => this.state.chains.has(turn.id) || ['accepted', 'running'].includes(turn.state)))
        throw new Error('Supergroup authority cannot be refreshed');
      await validateSupergroupAuthority(this.state, authority, authority.groupInput ? { ...group, supergroup: next } : undefined);
      const updated = { ...group, supergroup: next, revision: group.revision + 1, updatedAt: Date.now() };
      await this.state.putGroup(updated);
      this.state.supergroupAuthorities.set(group.id, authority);
      return updated;
    });
  }
  async sendSupergroup(key: GroupKey, value: unknown, authority: SupergroupAuthority) {
    const group = this.state.record(key);
    if (this.state.supergroupAuthorities.get(group.id) !== authority) throw new Error('Supergroup authority unavailable');
    await validateSupergroupAuthority(this.state, authority, group);
    return this.turns.send(key, value, authority);
  }
  async waitForTurn(turnId: string) { await this.state.chains.get(turnId); }
  async drain(key: GroupKey) {
    const group = this.state.record(key);
    await Promise.allSettled(this.state.turns(group).map(turn => this.state.chains.get(turn.id)));
  }
  setExpertHandler(handler: SupergroupExpertHandler) {
    if (this.state.expertHandler) throw new Error('Supergroup expert handler already registered');
    this.state.expertHandler = handler;
    return () => { if (this.state.expertHandler === handler) this.state.expertHandler = undefined; };
  }
  setModel(...args: Parameters<GroupMembers['setModel']>) {
    return this.membership.setModel(...args);
  }
  setReplyMode(...args: Parameters<GroupMembers['setReplyMode']>) { return this.membership.setReplyMode(...args); }
  setConcurrency(...args: Parameters<GroupMembers['setConcurrency']>) { return this.membership.setConcurrency(...args); }
  openAttachment(...args: Parameters<GroupMessages['openAttachment']>) {
    return this.messages.openAttachment(...args);
  }
  markRead(...args: Parameters<GroupMessages['markRead']>) {
    return this.messages.markRead(...args);
  }
  list(...args: Parameters<GroupMessages['list']>) {
    return this.messages.list(...args);
  }
  setEngineAccess(key: GroupKey, input: unknown, signal?: AbortSignal) {
    return this.state.queue.run(async () => {
      signal?.throwIfAborted();
      const g = this.state.record(key);
      if (this.state.reasons.has(g.id)) throw new OperationError('recovery-needed');
      return need(engines.get(this.state.registry)).setAccess(this.state, g, parse(groupSetEngineAccessSchema, input));
    });
  }
  revokeEngineAccess(key: GroupKey, scope: string) {
    return this.state.queue.run(async () => {
      const engine = engines.get(this.state.registry);
      if (!engine) throw new Error('Engine unavailable');
      return engine.revoke(this.state, this.state.record(key), scope);
    });
  }
  inspectEngine(key:GroupKey,scope:string,signal?:AbortSignal) {
    const engine=engines.get(this.state.registry);
    if(!engine) throw new Error('Engine unavailable');
    return engine.inspect(this.state,this.state.record(key),scope,signal);
  }
  private taskSnapshot(key:GroupKey) {
    const g=this.state.record(key);
    if (!recordsEnabled(this.state,g)) throw new Error('Task records unavailable');
    const turns=this.state.turns(g), messages=this.messages.messages(g,turns);
    const book=deriveBook(currentBook(this.state,g),turns,messages);
    return {g,book,messages};
  }
  adjustTask(key:GroupKey,change:TaskChange) {
    return this.state.queue.run(async()=>{
      const {g,book}=this.taskSnapshot(key);
      const next=amend(book,taskChange.parse(change));
      await storeBook(this.state,g,next);
      return next;
    });
  }
  async taskDetails(key:GroupKey,root:string,signal?:AbortSignal):Promise<TaskDetail> {
    const snapshot=()=> {
      const {g,book,messages}=this.taskSnapshot(key);
      const ids=new Set(book.rows.filter(r=>r.root===root).map(r=>r.turnId));
      if (!ids.has(root)) throw new Error('Task unavailable');
      return {revision:book.revision,parent:g.rootSessionId,
        published:messages.filter(m=>ids.has(m.turnId) && (m.authorKind==='user'||m.authorKind==='bot'))
          .map(({id,turnId,text,at})=>({id,turnId,text,at})),
        deliveries:[...ids].flatMap(id=>this.state.deliveries(id))};
    };
    const first=await this.state.queue.run(async()=>snapshot());
    const metrics=await taskMetrics(this.state.ctx,first.parent,first.deliveries,signal);
    return this.state.queue.run(async()=>{
      signal?.throwIfAborted();
      const {revision,published}=snapshot();
      if (revision!==first.revision) throw new Error('Task changed');
      return {root,revision,metrics,published};
    });
  }
  previewSend(key: GroupKey, input: unknown) {
    return this.turns.previewSend(key, input);
  }
  operationReceipt(key: GroupKey, input: unknown, owner = false) {
    return operationReceipt(this.state, key, input, owner);
  }
  historyPage(...args: Parameters<GroupMessages['historyPage']>) {
    return this.messages.historyPage(...args);
  }
  view(...args: Parameters<GroupMessages['view']>) {
    return this.messages.view(...args);
  }
  hasMessage(...args: Parameters<GroupMessages['hasMessage']>) {
    return this.messages.hasMessage(...args);
  }
  recall(...args: Parameters<GroupRecall['query']>) {
    return this.recallReader.query(...args);
  }
  validateRecall(...args: Parameters<GroupRecall['validate']>) {
    return this.recallReader.validate(...args);
  }
  validateRecallReferences(...args: Parameters<GroupRecall['validateReferences']>) {
    return this.recallReader.validateReferences(...args);
  }
  relayDetails(request: RelayDetailsRequest, signal?: AbortSignal) {
    return this.state.queue.run(() => readRelayDetails(this.state, request, signal));
  }
  followUpSubject(key: GroupKey) {
    return this.state.queue.run(async () => structuredClone(this.state.record(key)));
  }
  /** Exact human provenance for a currently owned worker; never borrow its Bot's private main. */
  followUpWorker(agent: Agent) {
    return this.state.queue.run(async () => {
      const binding = getGroupWorkerBinding(agent);
      if (!binding || !isLiveGroupWorker(agent) || this.state.workers.get(agent.session.id) !== binding) return;
      const turn = this.state.table('turns').get(binding.turnId);
      const delivery = this.state.table('deliveries').get(binding.deliveryId);
      if (!turn || turn.proactive || turn.ownerFollowUp || !delivery || delivery.turnId !== turn.id ||
          delivery.childSessionId !== agent.session.id || delivery.presetId !== binding.presetId ||
          !['starting', 'running'].includes(delivery.state)) return;
      const group = this.state.record(turn.group);
      if (group.archived || group.rootSessionId !== binding.rootId) return;
      const member = this.state.table('members').get(delivery.memberId);
      if (!member?.enabled || member.removedAt !== undefined ||
          member.group.groupId !== group.id || member.group.groupCreatedAt !== group.createdAt ||
          member.bot.botId !== delivery.bot.botId || member.bot.botCreatedAt !== delivery.bot.botCreatedAt) return;
      const bot = await this.state.bot(member.bot).catch(() => undefined);
      if (bot?.updatedAt !== delivery.botRevision || !isLiveGroupWorker(agent)) return;
      const root = this.state.roots.get(group.id)?.agent;
      if (!root || root.session.id !== group.rootSessionId || root.session.header.agentPreset !== GROUP_ROOT_PRESET) return;
      const input = turn.inputSeq === undefined ? undefined : root.session.eventAt(SessionSeq(turn.inputSeq));
      if (input?.type !== 'user/message' || input.data.id !== turn.inputMessageId || input.data.source.kind !== 'user') return;
      const source = input.data.source as { group?: GroupKey; turnId?: string };
      if (source.group?.groupId !== group.id || source.group.groupCreatedAt !== group.createdAt || source.turnId !== turn.id) return;
      return { subject: { kind: 'group' as const, group: turn.group }, name: group.name,
        generation: JSON.stringify([group.revision, group.membershipRevision, group.modelRevision, member.id, bot.updatedAt, turn.id, delivery.id]),
        sessionId: root.session.id, messageId: input.data.id };
    });
  }
  /** Synchronous metadata only. Never open a root or expose a message body. */
  workSnapshot(bot:BotKey, children:Set<string>) {
    const items:import('../../shared/work-status.js').WorkItem[]=[];
    if(this.state.stopped)throw new Error('Unavailable');
    for(const [,g] of this.state.table('groups').entries()){
      if(g.archived)continue;
      const members=this.state.members(g).filter(m=>!m.removedAt && m.enabled && sameBot(m.bot,bot));
      if(!members.length)continue;
      for(const turn of this.state.turns(g)){
        if(turn.group.groupCreatedAt!==g.createdAt || turn.group.groupId!==g.id)continue;
        for(const row of this.state.deliveries(turn.id)){
          const m=members.find(member=>member.id===row.memberId);
          if(!m || !sameBot(row.bot,bot) || turn.createdAt<m.joinedAt || row.joinedDeliveryId ||
            row.skipped || row.reasonCode?.startsWith('message-'))continue;
          if(row.childSessionId)children.add(row.childSessionId);
          if(!['starting','pending','running','unknown'].includes(row.state))continue;
          const state=g.state!=='ready'||turn.state==='recovery_needed'||row.state==='unknown'?'unknown':
            row.state==='running'?'running':'queued';
          items.push({kind:g.supergroup?'team':'group',state,engine:row.codex?engineName(row.codex):'DSH',
            at:row.startedAt??row.acceptedAt??turn.createdAt,title:g.name,session:g.rootSessionId});
        }
      }
    }
    return items;
  }
  /** Host-only fact snapshots. No root restoration, model request, or transcript read. */
  followUpFacts(key: GroupKey, request: { turnId?: string; page?: GroupFactPage; since?: number } = {}): Promise<{
    group: GroupRecord;
    rows: { turn: GroupTurn; deliveries: GroupDelivery[] }[];
    next?: GroupFactPage;
  }> {
    return this.state.queue.run(async () => {
      const group = this.state.record(key);
      const read = (id: string) => {
        const turn = this.state.table('turns').get(id);
        return turn && !turn.proactive && !turn.guestQuestion && turn.group.groupId === group.id && turn.group.groupCreatedAt === group.createdAt
          ? [{ turn, deliveries: this.state.deliveries(turn.id).sort((a, b) => a.ordinal - b.ordinal || a.id.localeCompare(b.id)) }] : [];
      };
      if (request.turnId) return structuredClone({ group, rows: read(request.turnId) });
      const since = request.since ?? 0;
      const prior = request.page;
      const page = prior && prior.group.groupId === group.id && prior.group.groupCreatedAt === group.createdAt && prior.since === since
        ? prior
        : { group: key, since, offset: 0, ids: this.state.turns(group).filter(turn => !turn.proactive && !turn.guestQuestion && (
            ['accepted', 'running'].includes(turn.state) || turn.updatedAt >= since ||
            this.state.deliveries(turn.id).some(row => (row.updatedAt ?? row.endedAt ?? row.startedAt ?? 0) >= since)
          )).map(turn => turn.id).sort((a, b) => a.localeCompare(b)) };
      const offset = page.offset + 16;
      return {
        ...structuredClone({ group, rows: page.ids.slice(page.offset, offset).flatMap(read) }),
        ...(offset < page.ids.length ? { next: { ...page, offset } } : {}),
      };
    });
  }
  sendOwner(key: GroupKey, value: unknown) {
    return this.turns.sendOwner(key, value);
  }
  send(...args: Parameters<GroupTurns['send']>) {
    return this.turns.send(...args);
  }
  startProactiveReview(...args: Parameters<GroupTurns['startProactiveReview']>) {
    return this.turns.startProactiveReview(...args);
  }
  ownerFollowUpChoice(...args: Parameters<GroupTurns['ownerFollowUpChoice']>) {
    return this.turns.ownerFollowUpChoice(...args);
  }
  startOwnerFollowUp(...args: Parameters<GroupTurns['startOwnerFollowUp']>) {
    return this.turns.startOwnerFollowUp(...args);
  }
  ownerFollowUpUnstarted(...args: Parameters<GroupTurns['ownerFollowUpUnstarted']>) {
    return this.turns.ownerFollowUpUnstarted(...args);
  }
  abandonOwnerFollowUp<T>(key: GroupKey, operationId: string, abandon: () => Promise<T>) {
    return this.turns.abandonOwnerFollowUp(key, operationId, abandon);
  }
  async waitForProactiveReview(turnId: string) {
    await this.state.chains.get(turnId);
  }
  purgeProactiveCopies(assignmentIds: readonly string[]) {
    if (!assignmentIds.length) return Promise.resolve(true);
    return this.state.queue.run(async () => {
      const flow = outlets(this.state.registry);
      if (!flow) return false;
      const selected = new Set(assignmentIds);
      const turns = Array.from(this.state.table('turns').entries(), ([, turn]) => turn)
        .filter(turn => turn.proactive && selected.has(turn.proactive.assignmentId));
      const refs = this.proactiveRefs(turns);
      return !!refs && flow.purgeProactiveGroupCopies(selected, refs);
    });
  }
  private proactiveRefs(turns: readonly GroupTurn[]) {
    const refs = new Map<string, ProactiveGroupCopyRef>();
    for (const turn of turns) {
      if (this.state.chains.has(turn.id) || !['completed', 'partial', 'cancelled'].includes(turn.state)) return undefined;
      const group = this.state.table('groups').get(turn.group.groupId);
      if (group?.createdAt !== turn.group.groupCreatedAt) return undefined;
      refs.set(turn.id, this.proactiveInputRef(turn, group, turn.id, turn.inputFlowId, turn.inputFlowSessionId));
      const deliveries = this.state.deliveries(turn.id);
      if (deliveries.length !== turn.orderedMemberIds.length ||
          deliveries.some((delivery, index) => delivery.memberId !== turn.orderedMemberIds[index])) return undefined;
      for (const delivery of deliveries) {
        if (['pending', 'starting', 'running', 'unknown'].includes(delivery.state) ||
            this.state.proactiveDrains.get(delivery.id) === false) return undefined;
        refs.set(delivery.id, this.proactiveInputRef(turn, group, delivery.id, delivery.inputFlowId, delivery.inputFlowSessionId, delivery.bot));
        refs.set(`${delivery.id}:result`, { sessionId: delivery.childSessionId, outlet: 'group-result' });
      }
    }
    return refs;
  }
  private proactiveInputRef(turn: import('../../shared/groups.js').GroupTurn, group: import('../../shared/groups.js').GroupRecord,
    call: string, flowId?: string, sessionId?: string, bot?: import('../../shared/identity.js').BotKey): ProactiveGroupCopyRef {
    if (flowId) return { flowId, sessionId, outlet: 'group-input' };
    const flow = outlets(this.state.registry);
    const matches = [...flow?.kernel.domain.table('flows').entries() ?? []].flatMap(([id, row]) => {
      const e = row.envelope;
      if (e?.outlet !== 'group-input' || e.binding.invocation.split('/').at(-1) !== call) return [];
      const session = e.binding.invocation.split('/')[0];
      if (session === group.rootSessionId) return [{ flowId: id, sessionId: session, outlet: 'group-input' as const }];
      // Old projected records predate stored flow IDs. Reconstruct the exact context identity and bind the original input.
      if (session !== groupContextId(group.id, group.createdAt, turn.membershipRevision, e.label.groupCopies ?? [])) return [];
      try {
        if (bot) {
          if (e.binding.target.kind !== 'bot' || JSON.stringify(e.binding.target.bot) !== JSON.stringify(bot) || !e.content.startsWith('Group: ')) return [];
          const content = JSON.parse(e.content.slice(e.content.lastIndexOf('\n') + 1));
          if (content.questionSource?.id !== turn.inputMessageId) return [];
        } else {
          const message = JSON.parse(e.content);
          if (e.binding.target.kind !== 'group' || e.binding.target.groupId !== group.id || e.binding.target.groupCreatedAt !== group.createdAt ||
            message.id !== turn.inputMessageId || message.source?.kind !== 'dsh-bot-group-proactive' ||
            message.source.assignmentId !== turn.proactive?.assignmentId || message.source.turnId !== turn.id ||
            message.source.group?.groupId !== group.id || message.source.group?.groupCreatedAt !== group.createdAt) return [];
        }
        return [{ flowId: id, sessionId: session, outlet: 'group-input' as const }];
      } catch { return []; }
    });
    // Multiple or unverified projected records remain blocked by exact invocation checks in the outlet.
    return matches.length === 1 && matches[0] ? matches[0] : { sessionId: group.rootSessionId, outlet: 'group-input' };
  }
  proactiveRequestAllowance(turnId: string) {
    const deliveries = this.state.deliveries(turnId);
    if (deliveries.length !== 1) return;
    const delivery = deliveries[0];
    if (!delivery) return;
    const allowance = this.state.proactiveAllowances.get(delivery.id);
    if (allowance) return { turnId, deliveryId: delivery.id, ...allowance };
  }
  cancelProactiveRepair(assignmentId: string) {
    for (const [, turn] of this.state.table('turns').entries()) {
      if (!turn.proactive?.repair || turn.proactive.assignmentId !== assignmentId || !this.state.chains.has(turn.id)) continue;
      this.state.cancelledTurns.add(turn.id);
      this.state.wakeTurns.get(turn.id)?.();
      for (const delivery of this.state.deliveries(turn.id)) this.state.controllers.get(delivery.id)?.abort('proactive-repair-cancelled');
    }
  }
  async drainProactiveRepair(assignmentId: string): Promise<boolean> {
    const turns = [...this.state.table('turns').entries()].map(([, turn]) => turn)
      .filter(turn => turn.proactive?.repair && turn.proactive.assignmentId === assignmentId);
    this.cancelProactiveRepair(assignmentId);
    await Promise.allSettled(turns.map(turn => this.state.chains.get(turn.id)));
    // Only this Host's observed create/dispose path proves cleanup. Persisted
    // cancelled/unknown states alone cannot prove an agent has stopped.
    return turns.every(turn => {
      const deliveries = this.state.deliveries(turn.id);
      return deliveries.length > 0 && deliveries.every(delivery => this.state.proactiveDrains.get(delivery.id) === true);
    });
  }
  stopProactiveReviews() {
    for (const turnId of this.state.proactiveChecks.keys())
      for (const delivery of this.state.deliveries(turnId))
        this.state.controllers.get(delivery.id)?.abort('proactive-paused');
  }
  cancel(...args: Parameters<GroupTurns['cancel']>) {
    return this.turns.cancel(...args);
  }
  continueTurn(...args: Parameters<GroupTurns['continueTurn']>) { return this.turns.continueTurn(...args); }
  stopMember(...args: Parameters<GroupTurns['stopMember']>) { return this.turns.stopMember(...args); }
  archive(...args: Parameters<GroupTurns['archive']>) {
    return this.turns.archive(...args);
  }
  close() {
    this.state.closing ??= (async () => {
      this.state.stopped = true;
      this.state.supergroupAuthorities.clear();
      this.state.expertHandler = undefined;
      this.state.shutdownPhase = 'draining-workers';
      this.state.startup.abort();
      for (const c of this.state.controllers.values()) c.abort('host-unloaded');
      for (const wake of this.state.wakeTurns.values()) wake();
      // Pending workers check stopped before starting. Drain all callers before roots and preset.
      const errors: unknown[] = [];
      const attempt = async (fn: () => unknown) => {
        try {
          await fn();
        } catch (e) {
          errors.push(e);
        }
      };
      const chainResults = await Promise.allSettled([...this.state.chains.values()]);
      for (const result of chainResults) {
        if (result.status === 'rejected') errors.push(result.reason);
      }
      this.state.shutdownPhase = 'draining-queue';
      await attempt(() => this.deletion.close());
      await attempt(() => this.state.queue.close());
      await attempt(() => this.state.offTitle?.());
      await attempt(() => this.roots.placement.close());
      await attempt(() => this.state.offWorkers?.());
      await attempt(() => this.state.closeIndex());
      for (const [childId, binding] of this.state.workers) {
        if (workerReservations.get(childId) === binding) workerReservations.delete(childId);
      }
      this.state.workers.clear();
      this.state.proactiveDrains.clear();
      this.state.proactiveAllowances.clear();
      this.state.shutdownPhase = 'disposing-roots';
      for (const [id, activation] of [...this.state.activations]) await attempt(async () => {
        try {
          await activation.dispose();
        } finally {
          if (this.state.activations.get(id) === activation) this.state.activations.delete(id);
        }
      });
      for (const h of this.state.roots.values()) {
        // This permanently closes new child admission until the parent leaves the registry.
        if (h.ownership === 'owned') await attempt(() => this.state.ctx.subagents.drainDescendants([h.agent]));
        await attempt(() => this.roots.flush(h));
        await attempt(() => this.roots.release(h));
      }
      this.state.roots.clear();
      this.state.shutdownPhase = 'unregistering-preset';
      await attempt(() => this.state.unregister?.());
      this.state.shutdownPhase = 'closing-domain';
      await attempt(() => this.state.taskRecords?.close());
      await attempt(() => this.state.exportReviews?.close());
      await attempt(() => this.state.domain.close());
      this.state.shutdownPhase = errors.length ? 'failed' : 'closed';
      if (errors.length) throw new AggregateError(errors, 'Group shutdown failed');
    })();
    return this.state.closing;
  }
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    dshBotGroups: Groups;
  }
}
