import { z } from 'zod';
import type { DispatchRow } from './external-dispatch.js';
import type { EngineUsage } from './engine-usage.js';

const count = z.int().nonnegative();
const totals = z.object({
  turns: count, reported: count, tokens: count, failed: count, stopped: count, unknown: count,
  input: count, output: count, cacheRead: count.optional(), cacheWrite: count.optional(), reasoning: count.optional(),
});
const source = z.enum(['local','bundled','task','legacy']);
export const usageSummary = totals.extend({
  id: z.string(), name: z.string(), model: z.string().optional(),
  sources: z.array(z.object({ source, tokens: count, reported: count, turns: count })),
  recent: z.array(z.object({ id: z.string(), at: count, task: z.boolean(), tokens: count.optional(),
    state: z.enum(['completed','failed','stopped','unknown']) })).max(5),
});
export type UsageSummary = z.infer<typeof usageSummary>;
type Totals = z.infer<typeof totals>;

function empty(): Totals {
  return { turns: 0, reported: 0, tokens: 0, failed: 0, stopped: 0, unknown: 0, input: 0, output: 0 };
}

function add(sum: Totals, usage: EngineUsage) {
  const first = sum.reported === 0;
  sum.reported++;
  sum.tokens += usage.totalTokens;
  sum.output += usage.outputTokens;
  sum.input += usage.totalTokens - usage.outputTokens;
  // Suppress a breakdown when one of the measured turns lacks that field.
  sum.cacheRead = !usage.cacheUnreported && (first || sum.cacheRead !== undefined)
    ? (sum.cacheRead ?? 0) + usage.cacheReadTokens : undefined;
  sum.cacheWrite = !usage.cacheUnreported && (first || sum.cacheWrite !== undefined)
    ? (sum.cacheWrite ?? 0) + usage.cacheWriteTokens : undefined;
  sum.reasoning = usage.reasoningTokens !== undefined && (first || sum.reasoning !== undefined)
    ? (sum.reasoning ?? 0) + usage.reasoningTokens : undefined;
}

// Call only on visible, newest-first receipts for one Bot generation and one session, before pagination.
export function summarizeEngines(rows: DispatchRow[], name: (row: DispatchRow) => string, chatId?: string) {
  const summaries = new Map<string, UsageSummary>();
  const current = empty();
  let latest: EngineUsage | undefined;
  for (const row of rows) {
    const state = row.state;
    if (row.group || (!row.grantId && !row.chatId) ||
        (state !== 'completed' && state !== 'stopped' && state !== 'unknown' && state !== 'failed')) continue;
    const id = row.executor === 'acp' ? row.connectionId ?? 'acp' : row.executor;
    let summary = summaries.get(id);
    if (!summary) {
      summary = { ...empty(), id, name: name(row), sources: [], recent: [] };
      summaries.set(id, summary);
    }
    summary.model ??= row.engineModel;
    const kind = !row.chatId ? 'task' : row.generation.startsWith('bundled:') ? 'bundled'
      : row.executor !== 'codex' || row.generation.startsWith('local:') ? 'local' : 'legacy';
    let detail = summary.sources.find(s => s.source === kind);
    if (!detail) {
      detail = { source: kind, tokens: 0, turns: 0, reported: 0 };
      summary.sources.push(detail);
    }
    const usage = row.usage;
    summary.turns++;
    detail.turns++;
    if (state !== 'completed') summary[state]++;
    if (usage) {
      add(summary, usage);
      detail.reported++;
      detail.tokens += usage.totalTokens;
    }
    if (summary.recent.length < 5)
      summary.recent.push({ id: row.id, at: row.createdAt, task: !row.chatId, tokens: usage?.totalTokens, state });
    if (chatId && row.chatId === chatId) {
      if (!current.turns) latest = usage;
      current.turns++;
      if (state !== 'completed') current[state]++;
      if (usage) add(current, usage);
    }
  }
  return {
    engineTotals: [...summaries.values()],
    activeUsage: chatId ? { ...current, contextUsed: latest?.contextUsed, contextWindow: latest?.contextWindow } : undefined,
  };
}

export const activeUsage = totals.extend({ contextUsed: count.optional(), contextWindow: count.positive().optional() });
