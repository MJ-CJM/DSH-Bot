import type { BotRecord } from './schema.js';
import { z } from 'zod';
import { botKeySchema } from './identity.js';

export const executorIds = ['claude-code', 'codex'] as const;
export const executor = z.enum(executorIds);
export type Executor = z.infer<typeof executor>;
export const executorNames = { 'claude-code': 'Claude Code', codex: 'Codex' };
export const executorList = z.array(executor).max(executorIds.length).refine(ids => new Set(ids).size === ids.length);
const access = z.enum(['read-only', 'workspace-write']);
const receiptSelection = z.strictObject({ id: z.uuid(), excerpt: z.string().min(1).max(65536) });
export type DispatchAccess = z.infer<typeof access>;
export const mainChatPreference = z.object({ id: z.uuid(), bot: botKeySchema, directory: z.string() });
const chatInspection = z.object({ inspectionId: z.string(), directory: z.string(), account: z.string(), model: z.string(), sources: z.array(z.string()) });
const chatView = chatInspection.omit({ inspectionId: true }).extend({ id: z.uuid(), access, includeRole: z.boolean(),
  includeInstructions: z.boolean(), contextSent: z.boolean().optional(), remainingTaskChars: z.number().int().nonnegative().optional() });
const historyWindow = {
  cursor: z.string().max(64).optional(), visible: z.array(z.string().max(512)).max(1024).optional(),
};
export const dispatchOperation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('list'), sessionId: z.string().min(1).optional(), ...historyWindow, known: z.string().max(64).optional() }),
  z.strictObject({ op: z.literal('refreshConnections') }),
  z.strictObject({ op: z.literal('resolveUnknown'), id: z.uuid() }),
  z.strictObject({ op: z.literal('inspectChat'), sessionId: z.string().min(1), directory: z.string().min(1) }),
  z.strictObject({ op: z.literal('openChat'), sessionId: z.string().min(1), directory: z.string().min(1), access: access.optional(),
    includeRole: z.boolean().optional(), includeInstructions: z.boolean().optional(), expectedBotRevision: z.number().optional(),
    expectedAccount: z.string().min(1).optional(), expectedModel: z.string().min(1).optional(), replaceChatId: z.uuid().optional(),
    inspectionId: z.string().min(1).optional(), restart: z.literal(true).optional() }),
  z.strictObject({ op: z.literal('closeChat'), sessionId: z.string().min(1), chatId: z.uuid() }),
  z.strictObject({ op: z.literal('prepare'), chatId: z.uuid().optional(), includeRole: z.boolean().optional(), receipt: receiptSelection.optional(), sessionId: z.string().min(1), executor, messageId: z.string().min(1).max(256).optional(), access: access.optional(), directory: z.string().min(1), text: z.string().min(1).max(65536), includeInstructions: z.boolean() }),
  z.strictObject({ op: z.literal('sendChat'), ...historyWindow, sessionId: z.string().min(1), chatId: z.uuid(), operationId: z.uuid(), text: z.string().min(1).max(65536), receipt: receiptSelection.optional() }),
  z.strictObject({ op: z.literal('confirm'), id: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ op: z.literal('review'), id: z.uuid() }),
  z.strictObject({ op: z.literal('cancel'), id: z.uuid() }),
]);
export type DispatchOperation = z.infer<typeof dispatchOperation>;
export const dispatchRow = z.strictObject({
  id: z.uuid(), bot: botKeySchema, sessionId: z.string(), executor, messageId: z.string().min(1).max(256).optional(), access: access.optional(), directory: z.string(), digest: z.string(),
  chatId: z.uuid().optional(), sentText: z.string().optional(), turnId: z.string().optional(), generation: z.string(), memoryEpoch: z.number().int().nonnegative(), createdAt: z.number(), grantId: z.string().optional(), childId: z.string().optional(),
  state: z.enum(['review', 'accepted', 'running', 'stopping', 'stopped', 'completed', 'failed', 'unknown', 'expired']),
  operationId: z.uuid().optional(), startsMainChat: z.boolean().optional(), engineModel: z.string().min(1).optional(), receiptFingerprint: z.string().optional(), userText: z.string().optional(), timelineCommandId: z.string().min(1).optional(),
  timelineSeq: z.number().int().nonnegative().optional(), timelineOrder: z.number().int().nonnegative().optional(),
  output: z.string().optional(), resolvedAt: z.number().int().nonnegative().optional(),
  progress: z.enum(['thinking', 'command', 'editing']).optional(),
});
export type DispatchRow = z.infer<typeof dispatchRow>;
export const dispatchPage = z.object({
  kind: z.literal('dispatch'), enabled: z.boolean(), sessionId: z.string().optional(), online: z.boolean(), historical: z.boolean().optional(),
  maxTaskChars: z.number().int().positive().optional(), cursor: z.string().optional(), revision: z.string().optional(), unchanged: z.boolean().optional(),
  unresolved: z.array(dispatchRow.pick({ id: true, sessionId: true, directory: true, executor: true, createdAt: true })).optional(),
  inspection: chatInspection.optional(), preference: mainChatPreference.optional(), chatAvailable: z.boolean().optional(), chat: chatView.optional(), previewChars: z.number(), taskCount: z.number().int().nonnegative().optional(), legacyCount: z.number().int().nonnegative().optional(), connections: z.array(z.object({ executor, status: z.enum(['absent', 'unverified', 'verified']) })),
  rows: z.array(dispatchRow), preview: z.object({ id: z.uuid(), digest: z.string(), executor, messageId: z.string().min(1).max(256).optional(), access: access.optional(), directory: z.string(), text: z.string(), version: z.string().optional(), mode: z.string().optional(), model: z.string().optional() }).optional(),
});
export type DispatchPage = z.infer<typeof dispatchPage>;

/** The settings preview and the Host must charge the same prefix, including separators. */
export function dispatchIntro(record: BotRecord, shareName: boolean, includeRole?: boolean, includeInstructions?: boolean) {
  return [shareName && 'Your Bot name is ' + JSON.stringify(record.name) + '.',
    includeRole && record.persona.prefix, includeInstructions && record.workInstructions].filter(Boolean).join('\n\n');
}

export function remainingTaskChars(maximum: number, prefix: string) {
  return Math.max(0, maximum - (prefix ? [...prefix].length + 2 : 0));
}
