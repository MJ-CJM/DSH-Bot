import assert from 'node:assert/strict';
import { once } from 'node:events';
import { registerHooks } from 'node:module';
import { Context } from '@deepseek-ai/cordis';
import * as Gateway from '@deepseek-ai/dsh-api-gateway/client';
import { installConnection } from '@deepseek-ai/dsh-client-connection/client';
import TypertRegistry from '@deepseek-ai/dsh-typert-registry';

// This test client runs in its own Node process. Load the checkout's TypeScript
// instead of requiring (or accidentally measuring) a previous packaged build.
const src = new URL('../../src/', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(src) && specifier.startsWith('.') && specifier.endsWith('.js'))
      return next(`${specifier.slice(0, -3)}.ts`, context);
    return next(specifier, context);
  },
});
const { GROUPS_REMOTE } = await import('../../src/shared/groups-contract.ts');
const { readGroupPage, readConversation } = await import('../../src/client/group-history.ts');
const ctx = new Context();
const { key, total, samples } = JSON.parse(process.argv[2]);
try {
  new TypertRegistry(ctx);
  // Exercise the DSH Gateway and both codecs. Replace HTTP with a private
  // JSON IPC channel. Each test operation waits for its preceding response.
  let bytes = 0, requests = 0;
  installConnection(ctx, { interactions: 'none', transport: { async fetch(_input, init) {
    const request = JSON.parse(String(init.body));
    const response = once(process, 'message');
    process.send(request);
    const [reply] = await response;
    assert.equal(request.rpcId, reply.rpcId);
    const body = Response.json(reply);
    bytes += Buffer.byteLength(JSON.stringify(reply.result.value));
    requests++;
    return body;
  } } });
  await ctx.plugin(Gateway).await();
  await ctx.effect(() => ctx.remote.$mount(GROUPS_REMOTE));
  const groups = ctx.get('remote.dshBot.groups');
  const signal = new AbortController().signal;
  const results = [];
  for (const [scenario, read, rows, last] of [
    ['latest', () => readGroupPage(groups, key, { scope: 'messages', limit: 1 }), 1, total - 1],
    ['earlier', () => readGroupPage(groups, key, { scope: 'messages', beforeSeq: 4, limit: 2 }), 2, 1],
    ['conversation', () => readConversation(groups, key, signal), 100, total - 1],
  ]) {
    const elapsed = [];
    for (let i = 0; i <= samples; i++) {
      bytes = requests = 0;
      const start = performance.now();
      const view = await read();
      const ms = performance.now() - start;
      if (i > 0) elapsed.push(ms);
      assert.equal(view.messages.length, rows);
      assert.equal(view.messages.at(-1).text, `Answer ${last}`);
      assert.equal(view.latest.seq, 2 * total - 1);
      assert.equal(view.deliveries.length, Math.ceil(rows / 2));
      assert.equal(requests, scenario === 'conversation' ? 2 : 1);
    }
    results.push({ scenario, requests, bytes, medianMs: elapsed.sort((a, b) => a - b)[Math.floor(samples / 2)] });
  }
  process.send({ type: 'measured', results });
} finally {
  await ctx.fiber.dispose();
  process.disconnect();
}
