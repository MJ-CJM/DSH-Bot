import type { TaskChange } from '../../shared/task-records.js';
import type { RelayDetailsRequest } from '../../shared/group-relay-details.js';
import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry';
import { GROUPS_REMOTE } from '../../shared/groups-contract.js';
import type { GroupKey } from '../../shared/groups.js';
import type { Groups } from './service.js';
import { botKeySchema, type BotKey } from '../../shared/identity.js';
import { groupRecallInputSchema, type GroupRecallInput } from '../../shared/group-recall.js';
export const GROUPS_HOST = {
  package: 'dsh-bot/groups',
  face: 'host',
  schemas: [],
  get invocations() {
    return GROUPS_REMOTE.descriptors;
  },
  model: { services: [], events: [], objects: [] },
} satisfies TypertContribution;
export class GroupsRemote extends TypertRemoteService {
  constructor(
    ctx: Context,
    private groups: Groups,
  ) {
    super(ctx, 'dshBotGroupsRemote', { namespace: 'dshBot.groups' });
  }
  private owner() {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
  }
  @Remote async getRelayDetails(request: RelayDetailsRequest) {
    this.owner(); return this.groups.relayDetails(request, this.ctx.invocation?.signal);
  }
  @Remote async getExportApprovalSettings(group: GroupKey) {
    this.owner(); return this.groups.exportSettings.get(group, this.ctx.invocation?.signal);
  }
  @Remote async setExportApproval(group: GroupKey, bot: BotKey, enabled: boolean, expectedRevision: number, expectedMembershipRevision: number) {
    this.owner(); return this.groups.exportSettings.set(group, bot, enabled, expectedRevision, expectedMembershipRevision, this.ctx.invocation?.signal);
  }
  @Remote async reviewExport(group: GroupKey, deliveryId: string) {
    this.owner(); return this.groups.exportReview.review(group, deliveryId, this.ctx.invocation?.signal);
  }
  @Remote async decideExport(group: GroupKey, deliveryId: string, token: string, allow: boolean | 'always' | 'relay-always' | 'relay-tools') {
    this.owner(); return this.groups.exportReview.decide(group, deliveryId, token, allow, this.ctx.invocation?.signal);
  }
  @Remote async revokeRelayApproval(group: GroupKey, guest: BotKey, via: BotKey, expectedRevision: number, expectedMembershipRevision: number) {
    this.owner(); return this.groups.exportSettings.revokeRelay(group, guest, via, expectedRevision, expectedMembershipRevision, this.ctx.invocation?.signal);
  }
  @Remote async revokeExport(group: GroupKey, bot: BotKey) {
    this.owner(); return this.groups.exportReview.revoke(group, bot);
  }
  @Remote async discardExport(group: GroupKey, deliveryId: string, expectedRevision: number) {
    this.owner(); return this.groups.exportReview.discard(group, deliveryId, expectedRevision, this.ctx.invocation?.signal);
  }
  @Remote async closeStaleExports(group: GroupKey, expectedMembershipRevision: number) {
    this.owner(); return this.groups.exportReview.closeStale(group, expectedMembershipRevision, this.ctx.invocation?.signal);
  }
  @Remote async teamList() { this.owner(); return this.groups.teamRecipes.list(); }
  @Remote async teamCapture(group: GroupKey, name: string) { this.owner(); return this.groups.teamRecipes.capture(group, name); }
  @Remote async teamSave(recipe: unknown) { this.owner(); return this.groups.teamRecipes.save(recipe); }
  @Remote async teamRemove(id: string) { this.owner(); return this.groups.teamRecipes.remove(id); }
  @Remote async teamPreview(recipe: unknown, mappings: unknown) { this.owner(); return this.groups.teamRecipes.preview(recipe, mappings); }
  @Remote async teamApply(group: GroupKey, recipe: unknown, mappings: unknown, expectedRevision: number, expectedMembershipRevision: number) {
    this.owner(); return this.groups.teamRecipes.apply(group, recipe, mappings, expectedRevision, expectedMembershipRevision);
  }
  @Remote async teamApplyMembers(group: GroupKey, recipe: unknown, mappings: unknown, expectedRevision: number, expectedMembershipRevision: number, options: unknown) {
    this.owner(); return this.groups.teamRecipes.applyMembers(group, recipe, mappings, expectedRevision, expectedMembershipRevision, options);
  }
  @Remote async editMembers(group: GroupKey, input: unknown) { this.owner(); return this.groups.editMembers(group, input); }
  @Remote async getMemberEditResult(group: GroupKey, operationId: string) { this.owner(); return this.groups.getMemberEditResult(group, operationId); }
  @Remote async recallForBot(bot: BotKey, input: GroupRecallInput) {
    const invocation = this.ctx.invocation;
    if (invocation?.peer.principal.kind !== 'owner') throw new Error('Owner access required');
    return this.groups.recall(botKeySchema.parse(bot), groupRecallInputSchema.parse(input), invocation.signal);
  }
  @Remote async setWorkingDirectory(group: GroupKey, expectedCwd: string, path: string) {
    this.owner();
    return this.groups.setWorkingDirectory(group, expectedCwd, path, this.ctx.invocation?.signal);
  }
  @Remote async open(group: GroupKey) { return this.groups.open(group); }
  @Remote async openAttachment(group: GroupKey, messageId: string, attachmentId: string) {
    return this.groups.openAttachment(group, messageId, attachmentId);
  }
  @Remote async markRead(group: GroupKey, throughSeq: number, expectedRevision: number) {
    return this.groups.markRead(group, throughSeq, expectedRevision);
  }
  @Remote async list() {
    return this.groups.list();
  }
  @Remote async create(input: unknown) {
    return this.groups.create(input);
  }
  @Remote async edit(group: GroupKey, input: unknown) {
    return this.groups.edit(group, input);
  }
  @Remote async setModel(group: GroupKey, input: unknown) {
    return this.groups.setModel(group, input);
  }
  @Remote async setReplyMode(group: GroupKey, input: unknown) {
    this.owner(); return this.groups.setReplyMode(group, input);
  }
  @Remote async setConcurrency(group: GroupKey, input: unknown) {
    this.owner(); return this.groups.setConcurrency(group, input);
  }
  @Remote async setEngineAccess(group: GroupKey, input: unknown) {
    this.owner();
    return this.groups.setEngineAccess(group, input, this.ctx.invocation?.signal);
  }
  @Remote async revokeEngineAccess(group: GroupKey, scope: string) {
    this.owner();
    return this.groups.revokeEngineAccess(group, scope);
  }
  @Remote async inspectEngine(group:GroupKey, scope:string) {
    this.owner();
    return this.groups.inspectEngine(group,scope,this.ctx.invocation?.signal);
  }
  @Remote async taskDetails(group: GroupKey,root:string) {
    this.owner(); return this.groups.taskDetails(group,root,this.ctx.invocation?.signal);
  }
  @Remote async adjustTask(group: GroupKey,edit:TaskChange) {
    this.owner(); return this.groups.adjustTask(group,edit);
  }
  @Remote async previewSend(group: GroupKey, input: unknown) {
    this.owner();
    return this.groups.previewSend(group, input);
  }
  @Remote async operationReceipt(group: GroupKey, input: unknown) {
    return this.groups.operationReceipt(group, input, this.ctx.invocation?.peer.principal.kind === 'owner');
  }
  @Remote async historyPage(group: GroupKey, query: unknown) {
    return this.groups.historyPage(group, query, this.ctx.invocation?.peer.principal.kind === 'owner');
  }
  @Remote async view(group: GroupKey, page: unknown) {
    return this.groups.view(group, page, this.ctx.invocation?.peer.principal.kind==='owner');
  }
  @Remote async send(group: GroupKey, input: unknown) {
    if (this.ctx.invocation?.peer.principal.kind === 'owner') return this.groups.sendOwner(group, input);
    return this.groups.send(group, input);
  }
  @Remote async cancel(group: GroupKey, turnId: string, expectedRevision: number) {
    return this.groups.cancel(group, turnId, expectedRevision);
  }
  @Remote async continueTurn(group: GroupKey, turnId: string, expectedRevision: number) { return this.groups.continueTurn(group, turnId, expectedRevision); }
  @Remote async stopMember(group: GroupKey, turnId: string, memberId: string, expectedRevision: number) { return this.groups.stopMember(group, turnId, memberId, expectedRevision); }
  @Remote async archive(group: GroupKey, expectedRevision: number) {
    return this.groups.archive(group, expectedRevision);
  }
  @Remote async deleteGroup(group: GroupKey, expectedRevision: number) {
    this.owner();
    return this.groups.deleteGroup(group, expectedRevision);
  }
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    dshBotGroupsRemote: GroupsRemote;
  }
}
