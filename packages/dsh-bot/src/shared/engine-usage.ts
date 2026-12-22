import { z } from 'zod';

// DSH session events require lossless JSON, including for nested usage counters.
const count = z.int().nonnegative().overwrite(n => Object.is(n, -0) ? 0 : n);
export const engineUsage = z.strictObject({
  uncachedInputTokens: count, cacheReadTokens: count, cacheWriteTokens: count,
  outputTokens: count, reasoningTokens: count.optional(), totalTokens: count,
  cacheUnreported: z.literal(true).optional(),
  contextUsed: count.optional(), contextWindow: count.positive().optional(),
}).refine(v => v.totalTokens === v.uncachedInputTokens + v.cacheReadTokens + v.cacheWriteTokens + v.outputTokens &&
  (v.reasoningTokens ?? 0) <= v.outputTokens).overwrite(usage => {
  // Zod preserves explicitly present undefined keys. Omit them from the parsed
  // copy before projection, keeping actual zero readings and unreported flags.
  for (const key of ['reasoningTokens', 'cacheUnreported', 'contextUsed', 'contextWindow'] as const) {
    if (usage[key] === undefined) delete usage[key];
  }
  return usage;
});
export type EngineUsage = z.infer<typeof engineUsage>;
export const rateWindow = z.object({
  usedPercent: z.number().finite().min(0).max(100), windowDurationMins: count.positive().nullish(),
  resetsAt: count.max(8640000000000).nullish(),
});
export const limits = z.object({ primary: rateWindow.nullish(), secondary: rateWindow.nullish() });
