import { z } from 'zod';
import { resourceId } from './identity.js';
import { GROUP_TIMELINE_LIMIT, groupKeySchema, groupReplyModeSchema, groupViewSchema } from './groups.js';

const operation = z.strictObject({ group: groupKeySchema, operationId: resourceId });
export const operationReceiptSchema = z.discriminatedUnion('status', [
  operation.extend({ status: z.literal('accepted'), turnId: resourceId, deliveryId: resourceId.optional() }),
  operation.extend({ status: z.literal('absent'), membershipRevision: z.number().int().positive(),
    replyMode: groupReplyModeSchema.optional(), targetEnded: z.boolean().optional() }),
  operation.extend({ status: z.literal('unknown') }),
  operation.extend({ status: z.literal('conflict') }),
]);
export type GroupOperationReceipt = z.output<typeof operationReceiptSchema>;

// Keep paging metadata outside the strict, legacy GroupView wire format.
const seq = z.number().int().nonnegative();
const slice = z.strictObject({
  throughSeq: seq.optional(), afterDeliveryId: resourceId.optional(),
  limit: z.number().int().min(1).max(GROUP_TIMELINE_LIMIT).optional(),
});
export const historyQuerySchema = z.discriminatedUnion('scope', [
  slice.extend({ scope: z.literal('messages'), beforeSeq: seq.optional() }),
  slice.extend({ scope: z.literal('message'), messageId: z.string().min(1) }),
  slice.extend({ scope: z.literal('turn'), turnId: resourceId }),
  slice.extend({ scope: z.literal('activity'), beforeTurnId: resourceId.optional() }),
  slice.extend({ scope: z.literal('directory'), beforeTurnId: resourceId.optional(), taskPage: z.literal(true).optional() }),
  z.strictObject({ scope: z.literal('route') }),
]);
export const historyResultSchema = z.strictObject({
  view: groupViewSchema,
  throughSeq: seq,
  nextTurn: resourceId.optional(),
  // Returned only to clients opting into paged task lists. Legacy codecs are strict.
  taskNumbers: z.array(z.number().int().positive()).optional(),
  nextDelivery: resourceId.optional(),
});
export type GroupHistoryQuery = z.input<typeof historyQuerySchema>;
export type GroupHistoryResult = z.output<typeof historyResultSchema>;
