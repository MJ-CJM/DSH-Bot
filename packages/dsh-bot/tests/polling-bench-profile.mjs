// Host fixture for scripts/polling-bench.mjs: measures the Client polling reads with many Bots.
// Offline: a local echo adapter answers onboarding; no network, no real model.
import '../../../scripts/deepening/network-guard.mjs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';

export const name = 'polling-bench-fixture';
export const inject = ['loader', 'dshBots', 'llm'];

class Echo extends LlmAdapter {
  async listModels(provider) { return [{ provider, id: 'fixture', name: 'fixture' }]; }
  async resolveModel(provider, id) { return { provider, id, name: id }; }
  async *stream() {
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: 'ok' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
async function time(run, rounds = 7) {
  const samples = [];
  for (let i = 0; i < rounds; i++) {
    const started = performance.now();
    await run();
    samples.push(performance.now() - started);
  }
  return { medianMs: Math.round(median(samples) * 10) / 10, maxMs: Math.round(Math.max(...samples) * 10) / 10 };
}

export function apply(ctx, config) {
  ctx.effect(() => {
    const off = ctx.llm.registerAdapter(['dp-loopback'], new Echo());
    const run = (async () => {
      await ctx.loader.await();
      await ctx.dshBots.waitUntilReady();
      // Signal readiness first; the benchmark can outlast the launcher's startup window.
      console.log('B4_WEB_READY');
      const results = [];
      let created = (await ctx.dshBots.list()).length;
      for (const target of config.sizes ?? [30, 60]) {
        for (; created < target; created++) {
          const id = `bench-${String(created).padStart(3, '0')}`;
          await ctx.dshBots.create({ id, name: `Bench ${created}`, template: 'minimal' });
          await ctx.dshBots.openConversation(id);
        }
        results.push({ bots: target, status: await time(() => ctx.dshBots.status()), listActivity: await time(() => ctx.dshBots.listActivity()) });
      }
      await writeFile(join(config.outputDir, 'polling-bench.json'), JSON.stringify(results, null, 2));
    })().catch(async (error) => {
      await writeFile(join(config.outputDir, 'polling-bench-error.json'), JSON.stringify({ error: String(error), stack: error.stack }));
    });
    return async () => { await run; off(); };
  });
}
