import { stepRecord } from './task-plan.js';
import { checkReceipt } from './knowledge-check.js';
import { z } from 'zod';
import { resourceId } from './identity.js';

export const taskKinds = ['new', 'supplement', 'progress', 'repair', 'verify', 'chat', 'pending'] as const;
export const taskKind = z.enum(taskKinds);
export type TaskKind = z.infer<typeof taskKind>;
export const taskRow = z.strictObject({
  turnId: resourceId, root: resourceId, number: z.number().int().positive(), kind: taskKind,
  plan: z.array(stepRecord).optional(),
  checks: z.array(checkReceipt).optional(),
  reviews: z.array(z.strictObject({ deliveryId:resourceId, at:z.number().int(), allowed:z.boolean() })).optional(),
  source: z.enum(['rule', 'reply', 'leader', 'owner', 'followup']),
});
export const taskBook = z.strictObject({
  revision: z.number().int().nonnegative(), rows: z.array(taskRow),
});
export type TaskRow = z.infer<typeof taskRow>;
export type TaskBook = z.infer<typeof taskBook>;
export const taskChange = z.strictObject({
  revision: z.number().int().nonnegative(), turnId: resourceId,
  action: z.enum(['merge', 'move', 'split', 'chat', 'pending']), target: resourceId.optional(),
});
export type TaskChange = z.infer<typeof taskChange>;
const count = z.number().int().nonnegative();
export const taskMetric = z.strictObject({
  id: resourceId, calls: count, failures: count, models: z.array(z.string()), input: count, output: count,
  measured: count, unknown: count, decisions: count, answers: count, tools: z.array(z.strictObject({
    name: z.string(), count, failures: count,
  })),
});
export type TaskMetric = z.infer<typeof taskMetric>;
export const taskDetail = z.strictObject({
  root: resourceId, revision: count, metrics: z.array(taskMetric),
  // Transient owner-only projection of published messages. Never stored in the task book.
  published: z.array(z.strictObject({id: z.string(), turnId: resourceId, text: z.string(), at: count})),
  verification: z.strictObject({ architecture: z.enum(['pass','fail']), ui: z.enum(['pass','fail']), functionality: z.enum(['pass','fail']) }).optional(),
});
export type TaskDetail = z.infer<typeof taskDetail>;
