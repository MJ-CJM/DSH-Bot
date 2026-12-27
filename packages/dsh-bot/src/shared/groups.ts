import { executor } from './external-dispatch.js';
import { engineUsage } from './engine-usage.js';
import { taskBook } from './task-records.js';
import { z } from 'zod';
import { botKeySchema, resourceId } from './integrations.js';
import { BOT_NAME_MAX_CHARS, botRecordFields, utf8Bytes } from './schema.js';
import { GROUP_MEMBER_LIMIT } from './group-limits.js';
import { concurrentMembersSchema } from './group-concurrency.js';
export const GROUP_ROOT_PRESET = 'dsh-bot-group-root';
/** Every group root session id has carried this prefix since groups were introduced. */
export const GROUP_ROOT_SESSION_PREFIX = 'group-root-';
export const GROUP_ATTACHMENT_LIMIT = 16;
export const GROUP_TEXT_MAX_BYTES = 65536;
export const GROUP_PLAYBOOK_MAX_BYTES = 4096;
export const GROUP_STARTER_MAX_CHARS = 512;
export const GROUP_ROLE_MAX_CHARS = 64;
export const GROUP_TIMELINE_LIMIT = 200;
const groupPlaybookField = z.string().trim().min(1).refine(v => utf8Bytes(v) <= GROUP_PLAYBOOK_MAX_BYTES, 'Playbook exceeds 4 KiB');
const groupStarterField = z.string().trim().min(1).max(GROUP_STARTER_MAX_CHARS);
const groupTownCardField = z.string().trim().min(1).max(64);
const rev = z.number().int().positive();
export const groupKeySchema = z.strictObject({ groupId: resourceId, groupCreatedAt: z.number().nonnegative() });
export const groupModeSchema = z.enum(['natural', 'mention', 'round-robin']);
/** Optional owner preference for ordinary group messages. Member IDs bind one specific membership. */
export const groupReplyModeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('member'), memberId: resourceId }),
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('mentions') }),
]);
export type GroupReplyMode = z.output<typeof groupReplyModeSchema>;
export function sameGroupReplyMode(a: GroupReplyMode | undefined, b: GroupReplyMode | undefined) {
  if (a?.kind === 'member') return b?.kind === 'member' && a.memberId === b.memberId;
  return a?.kind === b?.kind;
}
export const groupSetReplyModeSchema = z.strictObject({
  expectedRevision: rev,
  replyMode: groupReplyModeSchema.nullable(),
  /** Only for an explicit switch from a legacy fallback to local one-member routing. */
  automatic: z.literal(true).optional(),
}).refine(value => !value.automatic || value.replyMode === null);
/** A group override is optional; absent records preserve each Bot's model defaults. */
export const groupModelSelectionSchema = z.strictObject({
  provider: z.string().trim().min(1),
  model: z.string().trim().min(1),
  reasoningEffort: z.string().trim().min(1).optional(),
});
export const groupMemberModelSelectionsSchema = z.array(z.strictObject({
  memberId: resourceId,
  modelSelection: groupModelSelectionSchema,
})).max(GROUP_MEMBER_LIMIT).refine(rows => new Set(rows.map(row => row.memberId)).size === rows.length);
export const groupSetModelSchema = z.strictObject({
  expectedModelRevision: z.number().int().nonnegative(),
  memberId: resourceId.optional(),
  modelSelection: groupModelSelectionSchema.nullable(),
});
export const groupExportApprovalInputSchema = z.strictObject({
  bot: botKeySchema,
  enabled: z.boolean(),
  expectedRevision: rev,
  expectedMembershipRevision: rev,
});
const relayPairSchema = z.strictObject({ guest: botKeySchema, via: botKeySchema, toolsOnly: z.literal(true).optional(), includeActivity: z.literal(true).optional() });
export const groupExportApprovalSettingsSchema = z.strictObject({
  groupRevision: rev,
  membershipRevision: rev,
  readers: z.array(z.strictObject({ bot: botKeySchema, name: z.string() })),
  eligibleBots: z.array(botKeySchema),
  enabledBots: z.array(botKeySchema),
  relayApprovals: z.array(relayPairSchema).optional(),
  canEnable: z.boolean(),
});
const name = botRecordFields.shape.name;
/** Only generated titles may be shortened. User-entered names must pass the same code-point limit as the Host. */
export const GROUP_NAME_MAX_CHARS = BOT_NAME_MAX_CHARS;
export function generatedGroupName(value: string) {
  return [...value.trim()].slice(0, GROUP_NAME_MAX_CHARS).join('').trimEnd();
}
export const groupRoleSchema = z.array(z.strictObject({ bot: botKeySchema, role: z.string().trim().min(1).max(GROUP_ROLE_MAX_CHARS) })).max(GROUP_MEMBER_LIMIT);
export const groupRoutingSchema = z.strictObject({
  strategy: z.enum(['leader', 'explicit', 'legacy', 'local-role', 'fallback']), version: z.literal(1),
  candidateMemberIds: z.array(resourceId), selectedMemberIds: z.array(resourceId),
  reason: z.enum(['leader', 'mention', 'reply', 'round', 'disabled', 'mode', 'role-match', 'no-match', 'failed', 'preference', 'unmentioned']),
  modelRequests: z.number().int().nonnegative().optional(),
  deciderCalls: z.literal(0), plannedCalls: z.number().int().nonnegative(),
});
export const groupRecordSchema = z.strictObject({
  id: resourceId,
  operationId: resourceId,
  createDigest: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  schemaVersion: z.literal(1),
  name,
  rootSessionId: z.string().min(1),
  rootPresetId: z.literal(GROUP_ROOT_PRESET),
  cwd: z.string(),
  mode: groupModeSchema,
  replyMode: groupReplyModeSchema.optional(),
  onDemand: z.boolean().optional(),
  supervision: z.boolean().optional(),
  leader: botKeySchema.optional(),
  memberRoles: groupRoleSchema.optional(),
  townCardId: groupTownCardField.optional(),
  playbook: groupPlaybookField.optional(),
  starterPrompt: groupStarterField.optional(),
  modelSelection: groupModelSelectionSchema.optional(),
  memberModelSelections: groupMemberModelSelectionsSchema.optional(),
  modelRevision: z.number().int().nonnegative().optional(),
  /** This group's own simultaneous-member limit; absent (including older records) uses the plugin default. */
  concurrentMembers: concurrentMembersSchema.optional(),
  nextMemberId: resourceId.optional(),
  membershipRevision: rev,
  relayApprovals: z.array(relayPairSchema.extend({
    id: z.uuid(), group: groupKeySchema, membershipRevision: rev, viaMemberId: resourceId,
    members: z.array(botKeySchema).min(1), approvedTurnId: resourceId, enabledAt: z.number().int().nonnegative(),
  })).optional(),
  exportApprovals: z.array(z.strictObject({ bot: botKeySchema, membershipRevision: rev,
    members: z.array(botKeySchema).min(1), enabledAt: z.number().int().nonnegative() })).optional(),
  revision: rev,
  archived: z.boolean(),
  state: z.enum(['creating', 'ready', 'recovery_needed']),
  supergroup: z.strictObject({ workId: resourceId, originSessionId: z.string().min(1), originMessageId: z.string().min(1),
    owner: botKeySchema, readers: z.array(botKeySchema).min(1).max(65), expiresAt: z.number().finite() }).optional(),
});
export const groupMemberSchema = z.strictObject({
  id: resourceId,
  group: groupKeySchema,
  bot: botKeySchema,
  order: z.number().int().nonnegative(),
  joinedAt: z.number(),
  removedAt: z.number().optional(),
  enabled: z.boolean(),
});
export const ownerFollowUpChoiceSchema = z.strictObject({
  predecessorTurnId: resourceId,
  predecessorTurnRevision: rev,
  membershipRevision: rev,
  modelRevision: z.number().int().nonnegative(),
  memberId: resourceId,
  bot: botKeySchema,
  botRevision: z.number(),
  modelSelection: groupModelSelectionSchema,
});
export const ownerFollowUpBindingSchema = ownerFollowUpChoiceSchema.extend({
  cardId: resourceId,
  cardRevision: z.number().int().nonnegative(),
});
const codexPermission = z.strictObject({
  engine: executor.optional(),
  memberId: resourceId, scope: z.string().min(1).max(128), write: z.boolean(), instructions: z.boolean(),
});
export const groupTurnSchema = z.strictObject({
  id: resourceId,
  group: groupKeySchema,
  operationId: resourceId,
  requestDigest: z.string(),
  inputMessageId: z.string(),
  inputFlowId: z.uuid().optional(),
  inputFlowSessionId: z.string().optional(),
  ownerFollowUp: ownerFollowUpBindingSchema.optional(),
  relayApprovalId: z.uuid().optional(),
  guestQuestion: z.strictObject({ bot: botKeySchema, name, builtinRole: z.enum(['chief', 'sidekick', 'tally']).optional(), via: z.strictObject({ bot: botKeySchema, name, builtinRole: z.enum(['chief', 'sidekick', 'tally']).optional(), memberId: resourceId, botRevision: z.number(), presetId: z.string().min(1) }).optional() }).optional(),
  proactive: z.strictObject({
    ticketId: resourceId, assignmentId: resourceId,
    memberModels: groupMemberModelSelectionsSchema.optional(),
    modelRevision: z.number().int().nonnegative().optional(),
    provider: z.string().min(1), model: z.string().min(1),
    botRevisions: z.union([z.tuple([z.number(), z.number()]), z.tuple([z.number()])]),
    followUp: z.strictObject({ predecessorTurnId: resourceId, factId: resourceId }).optional(),
    requestBudget: z.strictObject({ maxTokens: z.number().int().min(1).max(32768), outputTokens: z.number().int().min(1).max(32768), deadlineAt: z.iso.datetime() }).optional(),
    repair: z.strictObject({ phase: z.enum(['plan', 'implement', 'review']), predecessorTurnId: resourceId.optional(), maxTokens: z.number().int().min(1).max(1000000), outputTokens: z.number().int().min(1).max(32768), deadlineAt: z.iso.datetime() }).optional(),
  }).optional(),
  inputSeq: z.number().int().nonnegative().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  revision: rev,
  schemaVersion: z.literal(1),
  membershipRevision: rev,
  orderedMemberIds: z.array(resourceId),
  mode: groupModeSchema,
  routing: groupRoutingSchema.optional(),
  leaderMemberId: resourceId.optional(),
  supervised: z.boolean().optional(),
  discussion: z.strictObject({
    rounds: z.number().int().positive().max(32),
    memberIds: z.array(resourceId).min(2).max(GROUP_MEMBER_LIMIT),
  }).optional(),
  mentionHandoff: z.literal(true).optional(),
  /** A digest of the immutable, published review target, never a copy of its text. */
  jointReplyDigest: z.string().length(64).optional(),
  delegatedEngines: z.array(codexPermission.extend({write:z.literal(false), engineName:z.string().max(48).optional()})).max(GROUP_MEMBER_LIMIT).optional(),
  contextThroughSeq: z.number().int(),
  modelSelection: groupModelSelectionSchema.optional(),
  memberModelSelections: groupMemberModelSelectionsSchema.optional(),
  predecessorTurnIds: z.array(resourceId).optional(),
  followups: z.array(z.strictObject({
    operationId: resourceId, requestDigest: z.string(), deliveryId: resourceId,
    messageId: z.string(), childMessageId: z.string().optional(),
    state: z.enum(['dispatching', 'accepted', 'unknown']),
  })).optional(),
  replyTo: z.string().optional(),
  protocol: z.literal(2).optional(),
  memoryStatusOnly: z.literal(true).optional(),
  automaticExecutions: z.number().int().nonnegative().optional(),
  continuationAllowance: z.number().int().nonnegative().optional(),
  stoppedMemberIds: z.array(resourceId).optional(),
  state: z.enum(['accepted', 'running', 'idle', 'paused', 'completed', 'partial', 'cancelled', 'recovery_needed']),
});
export const GROUP_FAILURE_MESSAGE_MAX = 1000;
/** Native `LlmFailure` facts from a member's own failed `turn/end`; never tool input or file content. */
export const groupFailureSchema = z.strictObject({
  code: z.string().min(1).max(64).optional(),
  requestId: z.string().min(1).max(128).optional(),
  status: z.number().int().optional(),
  message: z.string().max(GROUP_FAILURE_MESSAGE_MAX),
});
export const groupDeliverySchema = z.strictObject({
  codex: codexPermission.extend({ engineName: z.string().max(48).optional(), once: z.boolean() }).optional(),
  /** The authorized first implementation started in an empty workspace. */
  startedEmpty: z.literal(true).optional(),
  /** Turn-scoped fingerprints only. An accepted repair must repeat these checks. */
  verificationSuite: z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  verificationChecks: z.array(z.string().length(64)).optional(),
  /** No command output or unpublished test data. Bound to one approved failure. */
  expectationReview: z.strictObject({
    inputsDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    expectedDigest: z.string().regex(/^[a-f0-9]{64}$/u),
    artifact: z.string().regex(/^[a-f0-9]{64}$/u),
  }).optional(),
  reviewVerdict: z.enum(['pass','fail']).optional(),
  codexThread: z.string().optional(),
  codexUsage: engineUsage.optional(),
  id: resourceId,
  /** Monotonic committed delivery revision; absent on records written before 0.6.6. */
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  updatedAt: z.number().int().nonnegative().optional(),
  turnId: resourceId,
  memberId: resourceId,
  ordinal: z.number().int().nonnegative(),
  bot: botKeySchema,
  botRevision: z.number(),
  presetId: z.string(),
  contextOutputMessageIds: z.array(z.string()),
  contextTruncated: z.boolean(),
  state: z.enum(['pending', 'starting', 'running', 'completed', 'skipped', 'failed', 'cancelled', 'unknown']),
  automatic: z.boolean().optional(),
  acceptedAt: z.number().optional(),
  answeredAt: z.number().optional(),
  relayAnswerFlowId: z.uuid().optional(),
  privateActivity: z.literal(true).optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  nativeRunId: z.string().optional(),
  childMessageId: z.string().optional(),
  joinedDeliveryId: z.string().optional(),
  childSessionId: z.string().optional(),
  inputFlowId: z.uuid().optional(),
  inputFlowSessionId: z.string().optional(),
  triggerMessageId: z.string().optional(),
  returnMemberId: resourceId.optional(),
  requestDigest: z.string().optional(),
  skipped: z.boolean().optional(),
  outputMessageId: z.string().optional(),
  outputSeq: z.number().int().optional(),
  stopReason: z.string().optional(),
  reasonCode: z.string().optional(),
  /** Publishing an explanation cannot authorize a rejected plan or a denied native action. */
  heldReasonCode: z.enum(['plan-rejected', 'native-approval-denied', 'handoff-blocked', 'member-reported-blocker']).optional(),
  /** Body stays in the memory domain so source revocation/forget also removes pending exports. */
  exportFlowId: z.uuid().optional(),
  memoryWriteStatus: z.enum(['saved', 'failed', 'unverified']).optional(),
  failure: groupFailureSchema.optional(),
});
export const groupCreateSchema = z.strictObject({
  operationId: resourceId,
  name,
  members: z.array(botKeySchema).min(2).max(GROUP_MEMBER_LIMIT),
  mode: groupModeSchema,
  cwd: z.string().min(1).optional(),
  historyConfirmed: z.literal(true),
  autoAllowExport: z.boolean().optional(),
  onDemand: z.boolean().optional(),
  supervision: z.boolean().optional(),
  leader: botKeySchema.optional(),
  memberRoles: groupRoleSchema.optional(),
  townCardId: groupTownCardField.optional(),
  playbook: groupPlaybookField.optional(),
  starterPrompt: groupStarterField.optional(),
});
export const groupEditSchema = z.strictObject({
  expectedRevision: rev,
  expectedMembershipRevision: rev,
  name,
  mode: groupModeSchema,
  members: z.array(botKeySchema).min(2).max(GROUP_MEMBER_LIMIT),
  historyConfirmed: z.boolean().optional(),
  onDemand: z.boolean().optional(),
  supervision: z.boolean().optional(),
  leader: botKeySchema.nullable().optional(),
  memberRoles: groupRoleSchema.optional(),
  townCardId: groupTownCardField.optional(),
  playbook: groupPlaybookField.nullable().optional(),
  starterPrompt: groupStarterField.nullable().optional(),
});
export const groupMemberEditSchema = z.strictObject({
  operationId: resourceId,
  expectedRevision: rev,
  expectedMembershipRevision: rev,
  members: z.array(botKeySchema).min(2).max(GROUP_MEMBER_LIMIT),
  historyConfirmed: z.boolean().optional(),
  memberRoles: groupRoleSchema.optional(),
});
export const groupMemberEditOptionsSchema = z.strictObject({ operationId: resourceId, historyConfirmed: z.boolean().optional() });
export const groupMemberEditResultSchema = z.strictObject({
  operationId: resourceId, status: z.enum(['saved', 'unknown', 'not-found']), group: groupRecordSchema.optional(),
}).refine(row => row.status === 'saved' ? Boolean(row.group) : row.group === undefined);
export type GroupMemberEditResult = z.infer<typeof groupMemberEditResultSchema>;
export const groupEngineReceiptSchema = z.strictObject({
  scope: z.string().length(64), proof: z.string().length(64),
});
export const groupSetEngineAccessSchema = groupEngineReceiptSchema.extend({
  write: z.boolean(), instructions: z.boolean(), remember: z.boolean(),
});
export type GroupSetEngineAccess = z.infer<typeof groupSetEngineAccessSchema>;
export const groupDecisionSchema = z.strictObject({ version: z.literal(1), id: z.string().regex(/^[a-f0-9]{64}$/u) });
export const groupSendSchema = z.strictObject({
  /** Bound to one owner request. Never serves as authorization or an operation receipt. */
  expectedDecision: groupDecisionSchema.optional(),
  expectedReplyMode: groupReplyModeSchema.optional(),
  engines: z.array(codexPermission.extend({
    delegate: z.literal(true).optional(), defaultTarget: z.literal(true).optional(), remember: z.literal(true).optional(),
  })).max(GROUP_MEMBER_LIMIT).optional(),
  expectedGuest: botKeySchema.optional(),
  expectedRelay: botKeySchema.optional(),
  relayTopic: z.string().trim().min(1).max(2048).optional(),
  operationId: resourceId,
  expectedMembershipRevision: rev,
  text: z
    .string()
    .trim()
    .refine((s) => new TextEncoder().encode(s).length <= GROUP_TEXT_MAX_BYTES)
    .default(''),
  fileReceiptIds: z.array(z.string().min(1)).max(GROUP_ATTACHMENT_LIMIT).default([]),
  memberIds: z.array(resourceId).max(GROUP_MEMBER_LIMIT).default([]),
  round: z.boolean().default(false),
  memoryStatusOnly: z.literal(true).optional(),
  followup: z.strictObject({ turnId: resourceId, deliveryId: resourceId }).optional(),
  replyTo: z.string().min(1).optional(),
  /** Explicit second recipient for a quoted joint review. Old quoted messages keep their original meaning. */
  jointPartnerId: resourceId.optional(),
}).refine(input => Boolean(input.text) || input.fileReceiptIds.length > 0)
  .refine(input => !input.jointPartnerId || (input.replyTo && input.memberIds.length === 1 &&
    input.memberIds[0] !== input.jointPartnerId && !input.round && !input.fileReceiptIds.length && !input.followup &&
    !input.memoryStatusOnly && !input.expectedGuest && !input.expectedRelay && !input.relayTopic &&
    (!input.engines?.length || (input.engines.length === 1 && input.engines[0]?.memberId === input.jointPartnerId &&
      input.engines[0]?.delegate && !input.engines[0].write && !input.engines[0].remember && !input.engines[0].defaultTarget))));
export const speakerSchema = z.strictObject({
  bot: botKeySchema,
  name,
  avatar: botRecordFields.shape.avatar,
  avatarColor: botRecordFields.shape.avatarColor,
  avatarVariant: botRecordFields.shape.avatarVariant,
});
const dimensions = z.strictObject({ width: z.number().int().positive(), height: z.number().int().positive() });
const groupFileBlock = z.strictObject({ type: z.literal('file'), attachment: z.strictObject({ attachmentId: z.string().min(1), name: z.string(), bytes: z.number().int().nonnegative() }) });
const groupImageBlock = z.strictObject({ type: z.literal('image'), attachment: z.strictObject({ attachmentId: z.string().min(1),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']), bytes: z.number().int().nonnegative(),
  width: z.number().int().positive(), height: z.number().int().positive(), name: z.string().optional(), originalDimensions: dimensions.optional() }), offloaded: z.literal(true).optional() });
export const groupAttachmentSchema = z.discriminatedUnion('type', [groupFileBlock, groupImageBlock]);
export type GroupAttachment = z.output<typeof groupAttachmentSchema>;
// rc.5 resolves a complete staged block. Image receipts also include the
// encoded byte count for prompt admission, which is not part of a stored image.
const stagedAttachment = z.union([groupAttachmentSchema, groupImageBlock.extend({ encodedBytes: z.number().int().nonnegative() })
  .transform(({ attachment, offloaded }): GroupAttachment => ({ type: 'image', attachment, ...(offloaded ? { offloaded } : {}) }))]);
const legacyWrappedUpload = z.strictObject({ type: z.literal('file'), attachment: stagedAttachment });
export function groupUploadedAttachment(value: unknown): GroupAttachment | undefined {
  // The pinned rc.2 Host resolves a bare file reference instead.
  return stagedAttachment.safeParse(value).data ?? groupFileBlock.safeParse({ type: 'file', attachment: value }).data;
}
export function groupMessageAttachment(value: unknown, recoverLegacyUpload: boolean): GroupAttachment | undefined {
  const canonical = groupAttachmentSchema.safeParse(value).data;
  return canonical ?? (recoverLegacyUpload ? legacyWrappedUpload.safeParse(value).data?.attachment : undefined);
}
export const groupMessageSchema = z.strictObject({
  executor: executor.optional(),
  id: z.string(),
  seq: z.number().int(),
  at: z.number(),
  text: z.string(),
  hasNonText: z.boolean().optional(),
  attachments: z.array(groupAttachmentSchema).optional(),
  turnId: z.string(),
  replyTo: z.string().optional(),
  authorKind: z.enum(['user', 'bot', 'proactive']).optional(),
  causeId: z.string().optional(),
  speaker: speakerSchema.optional(),
  guestReply: z.literal(true).optional(),
  relayReply: z.literal(true).optional(),
  childSessionId: z.string().optional(),
  stopReason: z.string().optional(),
  failure: groupFailureSchema.optional(),
});
export const groupReadSchema = z.strictObject({
  id: resourceId,
  group: groupKeySchema,
  throughSeq: z.number().int(),
  revision: rev,
  createdAt: z.number(),
  updatedAt: z.number(),
  schemaVersion: z.literal(1),
});
export const groupSummarySchema = z.strictObject({
  /** Owner-actionable held replies only; no preview text or content digest. */
  exportPendingCount: z.number().int().nonnegative().optional(),
  latest: z.strictObject({ seq: z.number().int(), at: z.number(), speaker: speakerSchema.optional() }).optional(),
  unread: z.boolean().default(false),
  readRevision: z.number().int().nonnegative().default(0),
  group: groupRecordSchema,
  members: z.array(groupMemberSchema),
  unavailableMemberIds: z.array(z.string()),
  running: z.boolean(),
  reason: z.enum(['root-owned-elsewhere', 'root-unavailable', 'recovery-needed']).optional(),
});
const groupViewDeliverySchema = groupDeliverySchema.extend({
  relayMarker: z.enum(['unavailable', 'unconfirmed']).optional(),
  /** Projected from review receipts. Historical delivery records retain their original shape. */
  staleExportClosedAt: z.number().int().nonnegative().optional(),
});
export const groupViewSchema = groupSummarySchema.extend({
  /** The owner can include an explicit jointPartnerId with a public replyTo. */
  jointReply: z.literal(true).optional(),
  engines: z.array(z.strictObject({
    engine: executor.optional(), engineName: z.string().max(48).optional(), files:z.array(z.string()).optional(),editable:z.string().optional(), memberId: resourceId, scope: z.string(), inherited: z.boolean(), directory: z.string(), writable: z.boolean(),
    rememberable: z.literal(true).optional(),
    hostReview: z.strictObject({ writable: z.boolean() }).optional(),
    access: z.strictObject({ proof: z.string().length(64), write: z.boolean(), instructions: z.boolean() }).optional(),
  })).optional(),
  taskIndex: taskBook.optional(),
  /** Computed by the current Host; older responses omit it. */
  memberLimit: z.number().int().min(2).max(GROUP_MEMBER_LIMIT).optional(),
  /** Plugin default used when the group has no `concurrentMembers`; older Hosts omit it. */
  concurrentMembersDefault: concurrentMembersSchema.optional(),
  turns: z.array(groupTurnSchema),
  deliveries: z.array(groupViewDeliverySchema),
  messages: z.array(groupMessageSchema),
  hasEarlier: z.boolean(),
});
export const groupPageSchema = z.strictObject({
  beforeSeq: z.number().int().nonnegative().optional(),
  limit: z.number().int().min(1).max(GROUP_TIMELINE_LIMIT).default(100),
});
export type GroupModelSelection = z.output<typeof groupModelSelectionSchema>;
export type OwnerFollowUpChoice = z.output<typeof ownerFollowUpChoiceSchema>;
export type OwnerFollowUpBinding = z.output<typeof ownerFollowUpBindingSchema>;
export type GroupSetModel = z.input<typeof groupSetModelSchema>;
export type GroupKey = z.output<typeof groupKeySchema>;
export type GroupRecord = z.output<typeof groupRecordSchema>;
export type GroupMember = z.output<typeof groupMemberSchema>;
export type GroupTurn = z.output<typeof groupTurnSchema>;
export type GroupDelivery = z.output<typeof groupDeliverySchema>;
export type GroupViewDelivery = z.output<typeof groupViewDeliverySchema>;
export type GroupFailure = z.output<typeof groupFailureSchema>;
export type GroupMessage = z.output<typeof groupMessageSchema>;
export type GroupView = z.output<typeof groupViewSchema>;
export type GroupSummary = z.output<typeof groupSummarySchema>;
export type GroupCreate = z.input<typeof groupCreateSchema>;
export type GroupEdit = z.input<typeof groupEditSchema>;
export type GroupSend = z.input<typeof groupSendSchema>;
export type GroupSpeaker = z.output<typeof speakerSchema>;
export const groupKey = (g: GroupRecord): GroupKey => ({ groupId: g.id, groupCreatedAt: g.createdAt });
