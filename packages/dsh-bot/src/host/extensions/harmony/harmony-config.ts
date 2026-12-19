import { z } from 'zod';
import { BOT_ID_PATTERN } from '../../../shared/ids.js';

const identifier = z.string().regex(/^[\w][\w-]{0,63}$/u);
const label = z.string().trim().min(1).max(80);
const selector = z.strictObject({ key: label }).or(z.strictObject({ text: label }));
export const harmonyScenarioSchema = z.strictObject({
  name: label,
  tap: selector.optional(),
  back: z.literal(true).optional(),
  expect: selector,
}).refine(row => !row.tap || !row.back);
export const harmonyConfigSchema = z.strictObject({
  projectName: label,
  projectDir: z.string().min(1).max(1024),
  devEco: z.string().min(1).max(1024),
  product: identifier,
  module: identifier,
  bundle: z.string().regex(/^[a-zA-Z][\w]*(?:\.[a-zA-Z][\w]*){1,15}$/u),
  ability: identifier,
  operators: z.array(z.strictObject({ botId: z.string().regex(BOT_ID_PATTERN), botCreatedAt: z.number().int().nonnegative() }))
    .min(1).max(8).refine(rows => new Set(rows.map(row => row.botId)).size === rows.length),
  device: z.strictObject({
    port: z.number().int().min(10000).max(16555),
    scenarios: z.array(harmonyScenarioSchema).min(1).max(12)
      .refine(rows => !rows[0]?.tap && !rows[0]?.back && rows.slice(1).every(row => row.tap !== undefined || row.back)),
  }).optional(),
});
export type HarmonyConfig = z.infer<typeof harmonyConfigSchema>;
export type HarmonySelector = z.infer<typeof selector>;
