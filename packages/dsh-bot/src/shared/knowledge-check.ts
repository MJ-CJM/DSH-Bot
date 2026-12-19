import { z } from 'zod';
import { resourceId } from './identity.js';

export const skipCodes = ['scope','incompatible','obsolete','redundant','insufficient'] as const;
const number = z.number().int().nonnegative();
export const checkReceipt = z.strictObject({
  id: z.uuid(), delivery: resourceId, at: number,
  trigger: z.enum(['input','change','failure','search']),
  state: z.enum(['waiting','passed','blocked']),
  skills: number, memories: number, loaded: number, adopted: number, skipped: number,
  reason: z.enum(skipCodes).optional(), retries: number, elapsed: number,
  degraded: z.enum(['skill','memory']).optional(),
});
export type CheckReceipt = z.infer<typeof checkReceipt>;
