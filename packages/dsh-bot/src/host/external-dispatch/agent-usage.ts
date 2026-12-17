import { z } from 'zod';
import { engineUsage, type EngineUsage } from '../../shared/engine-usage.js';

const count = z.int().nonnegative();
const optional = count.nullish();
const context = z.object({ used: count, size: count.positive() });
const acp = z.object({
  totalTokens: count, inputTokens: count, outputTokens: count, thoughtTokens: optional,
  cachedReadTokens: optional, cachedWriteTokens: optional,
});
const claude = z.object({
  input_tokens: count, output_tokens: count, cache_creation_input_tokens: optional, cache_read_input_tokens: optional,
});
const completion = z.object({
  prompt_tokens: count, completion_tokens: count, total_tokens: count,
  prompt_tokens_details: z.object({ cached_tokens: optional }).nullish(),
  completion_tokens_details: z.object({ reasoning_tokens: optional }).nullish(),
});

// Optional telemetry must never reject a reply or publish arbitrary protocol metadata.
function measured(value: EngineUsage) {
  const parsed = engineUsage.safeParse(value);
  return parsed.success && parsed.data.totalTokens > 0 ? parsed.data : undefined;
}
export function acpContext(raw: unknown) {
  const data = context.safeParse(raw).data;
  return data && { contextUsed: data.used, contextWindow: data.size };
}
export function acpUsage(raw: unknown) {
  const v = acp.safeParse(raw).data;
  if (!v) return;
  const read = v.cachedReadTokens ?? 0, write = v.cachedWriteTokens ?? 0;
  // OpenCode reports four disjoint buckets. Some adapters already include cache
  // in input or thoughts in output. Accept only a reconciled, unambiguous total.
  const gross = v.totalTokens - v.outputTokens;
  const candidates = [v.inputTokens + read + write, v.inputTokens].filter(
    (input, i, all) => all.indexOf(input) === i && input >= read + write &&
      (gross === input || gross === input + (v.thoughtTokens ?? 0)),
  );
  const input = candidates[0];
  if (input === undefined || candidates.length !== 1) return;
  return measured({
    uncachedInputTokens: input - read - write, cacheReadTokens: read, cacheWriteTokens: write,
    cacheUnreported: v.cachedReadTokens == null && v.cachedWriteTokens == null ? true : undefined,
    outputTokens: v.totalTokens - input, reasoningTokens: v.thoughtTokens ?? undefined, totalTokens: v.totalTokens,
  });
}
export function claudeUsage(raw: unknown) {
  const v = claude.safeParse(raw).data;
  if (!v) return;
  const read = v.cache_read_input_tokens ?? 0, write = v.cache_creation_input_tokens ?? 0;
  return measured({
    uncachedInputTokens: v.input_tokens, cacheReadTokens: read, cacheWriteTokens: write,
    cacheUnreported: v.cache_read_input_tokens == null && v.cache_creation_input_tokens == null ? true : undefined,
    outputTokens: v.output_tokens, totalTokens: v.input_tokens + read + write + v.output_tokens,
  });
}
export function completionUsage(raw: unknown) {
  const v = completion.safeParse(raw).data;
  if (!v) return;
  const read = v.prompt_tokens_details?.cached_tokens;
  return measured({
    uncachedInputTokens: v.prompt_tokens - (read ?? 0), cacheReadTokens: read ?? 0, cacheWriteTokens: 0,
    cacheUnreported: read == null ? true : undefined, outputTokens: v.completion_tokens,
    reasoningTokens: v.completion_tokens_details?.reasoning_tokens ?? undefined, totalTokens: v.total_tokens,
  });
}
