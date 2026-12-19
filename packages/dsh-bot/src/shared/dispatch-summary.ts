import { z } from 'zod';
import { dispatchRow } from './external-dispatch.js';
import { botKeySchema } from './identity.js';

const revision = z.string().regex(/^[a-f0-9]{64}$/);
const cursor = z.string().regex(/^[a-f0-9]{64}:[1-9][0-9]{0,14}$/);

/** A scoped lookup rechecks the original Bot incarnation before navigation. */
export const dispatchSummaryRequest = z.strictObject({
  action: z.literal('dispatchSummary'),
  bot: botKeySchema.optional(),
  id: z.uuid().optional(),
  limit: z.number().int().min(1).max(100).optional(),
  cursor: cursor.optional(),
  knownRevision: revision.optional(),
}).refine(r => !r.id || (!!r.bot && !r.cursor));
export type DispatchSummaryRequest = z.infer<typeof dispatchSummaryRequest>;

// Deliberately allowlist metadata. A directory, prompt, grant or execution
// output has no place in a directory-wide query, including its revision hash.
const dispatchSummaryRow = dispatchRow.pick({
  id: true, bot: true, sessionId: true, executor: true, state: true, createdAt: true,
  messageId: true, timelineCommandId: true, resolvedAt: true,
}).extend({ chat: z.boolean(), historical: z.boolean() });
export type DispatchSummaryRow = z.infer<typeof dispatchSummaryRow>;

export const dispatchSummaryPage = z.strictObject({
  kind: z.literal('dispatchSummary'),
  coverage: z.enum(['ready', 'disabled', 'stale']),
  revision,
  rows: z.array(dispatchSummaryRow).max(100),
  total: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  next: cursor.optional(),
  unchanged: z.literal(true).optional(),
});
export type DispatchSummaryPage = z.infer<typeof dispatchSummaryPage>;
