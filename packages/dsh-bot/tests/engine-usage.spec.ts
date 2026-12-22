import { describe, expect, it } from 'vitest';
import { acpContext, acpUsage, claudeUsage, completionUsage } from '../src/host/external-dispatch/agent-usage.js';
import { engineName, type DispatchRow } from '../src/shared/external-dispatch.js';
import { summarizeEngines } from '../src/shared/usage-summary.js';
import { formatUsagePercent, cachePercent, groupStatisticsWorkers, statisticsByEngine, codexStatistics } from '../src/client/group-statistics.js';
import type { GroupDelivery } from '../src/shared/groups.js';
import { engineUsage } from '../src/shared/engine-usage.js';

const usage = acpUsage({ inputTokens: 15, outputTokens: 5, cachedReadTokens: 11, cachedWriteTokens: 7, totalTokens: 38 });
const row = (values: Partial<DispatchRow>) => ({ executor: 'opencode', generation: 'local:2', chatId: 'B',
  state: 'completed', createdAt: 1, usage, userText: 'private', directory: '/private', ...values }) as DispatchRow;

describe('execution usage', () => {
  it('preserves reported zeros and unknown cache without non-JSON fields in native messages', () => {
    const raw = { uncachedInputTokens: 6, cacheReadTokens: -0, cacheWriteTokens: 0, outputTokens: 2,
      reasoningTokens: undefined, contextUsed: 0, contextWindow: undefined, cacheUnreported: undefined, totalTokens: 8 };
    expect(engineUsage.parse(raw)).toStrictEqual({ uncachedInputTokens: 6, cacheReadTokens: 0, cacheWriteTokens: 0,
      outputTokens: 2, contextUsed: 0, totalTokens: 8 });
    expect(Object.hasOwn(raw, 'contextWindow')).toBe(true);
    expect(acpUsage({ inputTokens: 6, outputTokens: 2, totalTokens: 8 })).toStrictEqual({
      uncachedInputTokens: 6, cacheReadTokens: 0, cacheWriteTokens: 0, cacheUnreported: true, outputTokens: 2, totalTokens: 8 });
    expect(engineUsage.safeParse({ ...raw, unknownField: undefined }).success).toBe(false);
    expect(engineUsage.safeParse({ ...raw, totalTokens: 7 }).success).toBe(false);
  });
  it('keeps small non-zero context readings visible', () => {
    expect([0, 0.00012, 0.0694, 0.0759, 6.31, 105].map(n => formatUsagePercent(n, 'zh-CN')))
      .toEqual(['0', '<0.01', '0.07', '0.08', '6.3', '100']);
  });
  it('separates context snapshots and additions, including both cache conventions', () => {
    expect(usage).toMatchObject({ uncachedInputTokens: 15, cacheReadTokens: 11, cacheWriteTokens: 7, totalTokens: 38 });
    expect(acpUsage({ inputTokens: 33, outputTokens: 5, cachedReadTokens: 11, cachedWriteTokens: 7, totalTokens: 38 })).toEqual(usage);
    expect(acpUsage({ inputTokens: 15, outputTokens: 3, thoughtTokens: 2, totalTokens: 20 }))
      .toMatchObject({ outputTokens: 5, reasoningTokens: 2, cacheUnreported: true });
    expect(acpContext({ used: 150, size: 1000, cost: 99 })).toEqual({ contextUsed: 150, contextWindow: 1000 });
    expect(acpUsage({ used: 150, size: 1000 })).toBeUndefined();
  });
  it('reads only numeric provider fields and never duplicates reasoning or cache hits', () => {
    expect(claudeUsage({ input_tokens: 15, output_tokens: 5, cache_read_input_tokens: 11, cache_creation_input_tokens: 7, cost: 100 })).toEqual(usage);
    expect(completionUsage({ prompt_tokens: 33, prompt_tokens_details: { cached_tokens: 18 }, completion_tokens: 5,
      completion_tokens_details: { reasoning_tokens: 3 }, total_tokens: 38 })).toMatchObject({ totalTokens: 38, uncachedInputTokens: 15, reasoningTokens: 3 });
    expect(completionUsage({ prompt_tokens: 1, completion_tokens: 3, total_tokens: 9 })).toBeUndefined();
    expect(claudeUsage({ input_tokens: -1, output_tokens: 1 })).toBeUndefined();
    expect(acpUsage({ inputTokens: 15, outputTokens: 5, totalTokens: 21 })).toBeUndefined();
    expect(acpUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })).toBeUndefined();
  });
  it('summarizes all visible history separately from the active segment, without chat content', () => {
    const rows = [row({ usage: usage && { ...usage, contextUsed: 27 } }),
      ...Array.from({ length: 50 }, () => row({ chatId: 'A' })), row({ chatId: 'A', state: 'stopped', usage: undefined }),
      row({ executor: 'codex', chatId: 'C', generation: 'bundled:1' }),
      row({ executor: 'codex', chatId: undefined, grantId: 'G', usage: undefined }),
      row({ state: 'running' }), row({ chatId: undefined }), row({ group: {} as DispatchRow['group'] })];
    const summary = summarizeEngines(rows, engineName, 'B');
    expect(summary.engineTotals[0]).toMatchObject({ turns: 52, reported: 51, tokens: 1938, stopped: 1 });
    expect(summary.engineTotals[0]?.recent).toHaveLength(5);
    expect(summary.engineTotals[1]).toMatchObject({ turns: 2, reported: 1, tokens: 38, sources: [{ source: 'bundled' }, { source: 'task' }] });
    expect(summary.activeUsage).toMatchObject({ turns: 1, tokens: 38, contextUsed: 27 });
    expect(JSON.stringify(summary)).not.toContain('private');
    expect(summarizeEngines(rows, engineName).activeUsage).toBeUndefined();
  });
  it('keeps ACP connections and unreported cache separate', () => {
    const rows = ['a','b'].map(connectionId => row({ executor: 'acp', connectionId, engineName: 'Same' }));
    const unknown = completionUsage({ prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 });
    rows.push(row({ executor: 'acp', connectionId: 'b', usage: unknown }));
    expect(summarizeEngines(rows, engineName).engineTotals.map(e => [e.id, e.tokens, e.cacheRead]))
      .toEqual([['a', 38, 11], ['b', 53, undefined]]);
    expect(unknown && cachePercent(unknown)).toBeUndefined();
  });
  it('groups one record per actual member execution, without joining external thread ids', () => {
    const a = { id: 'one', codex: {}, codexThread: 'same', codexUsage: usage } as GroupDelivery;
    const b = { id: 'two', codex: { engine: 'opencode' }, codexThread: 'same', codexUsage: usage } as GroupDelivery;
    const c = { id: 'three', childSessionId: 'child' } as GroupDelivery;
    const rows = groupStatisticsWorkers({ turns: [], deliveries: [a, b, c, c, { ...b, id: 'four', codexUsage: undefined }] });
    const values = rows.map(({ delivery }) => delivery.codex ? codexStatistics(delivery) : { state: 'ready' as const, usage });
    expect(statisticsByEngine(rows, values).map(e => [e.name, e.count, e.reported]))
      .toEqual([['Codex',1,1], ['OpenCode',2,1], ['DSH',1,1]]);
  });
});
