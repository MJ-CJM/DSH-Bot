import { z } from 'zod';
import { engineUsage } from '../../shared/engine-usage.js';

const count = z.int().nonnegative();
const counters = z.object({
  inputTokens: count, cachedInputTokens: count, cacheWriteInputTokens: count.default(0),
  outputTokens: count, reasoningOutputTokens: count, totalTokens: count,
}).refine(v => v.totalTokens === v.inputTokens + v.outputTokens &&
  v.inputTokens >= v.cachedInputTokens + v.cacheWriteInputTokens && v.outputTokens >= v.reasoningOutputTokens);
const sample = z.object({ total: counters, last: counters, modelContextWindow: count.positive().nullish() });
type Total = z.infer<typeof counters>;
const zero: Total = { inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0,
  outputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0 };

/** New ephemeral threads start from zero. A missing turn breaks the baseline.
 * Only the next complete pair of cumulative samples can restore attribution. */
export class UsageMeter {
  private baseline: Total | undefined = zero;
  private latest = new Map<string, z.infer<typeof sample>>();
  observe(id: unknown, raw: unknown) {
    if (typeof id !== 'string' || (!this.latest.has(id) && this.latest.size >= 8)) return;
    const parsed = sample.safeParse(raw);
    if (!parsed.success) return;
    const previous = this.latest.get(id);
    if (previous && previous.total.totalTokens >= parsed.data.total.totalTokens) return;
    this.latest.set(id, parsed.data);
  }
  finish(id?: string) {
    const current = id ? this.latest.get(id) : undefined;
    this.latest.clear();
    const base = this.baseline;
    this.baseline = current?.total;
    if (!base || !current) return;
    const { total, last, modelContextWindow } = current;
    const cacheReadTokens = total.cachedInputTokens - base.cachedInputTokens;
    const cacheWriteTokens = total.cacheWriteInputTokens - base.cacheWriteInputTokens;
    const result = engineUsage.safeParse({
      uncachedInputTokens: total.inputTokens - base.inputTokens - cacheReadTokens - cacheWriteTokens,
      cacheReadTokens, cacheWriteTokens, outputTokens: total.outputTokens - base.outputTokens,
      reasoningTokens: total.reasoningOutputTokens - base.reasoningOutputTokens,
      totalTokens: total.totalTokens - base.totalTokens, contextUsed: last.totalTokens,
      contextWindow: modelContextWindow ?? undefined,
    });
    if (result.success && result.data.totalTokens > 0) return result.data;
    if (!result.success) this.baseline = undefined;
  }
}
