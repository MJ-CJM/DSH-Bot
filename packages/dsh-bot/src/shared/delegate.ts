import { z } from 'zod';
import { botIdSchema } from './ids.js';

export const delegateToolInputSchema = z.strictObject({
  targetBotId: botIdSchema,
  task: z.string().trim().min(1).max(65536),
  title: z.string().trim().min(1).max(120).optional(),
});
