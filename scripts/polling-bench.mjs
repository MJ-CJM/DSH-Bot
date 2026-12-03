// Review 2026-12-02 E4: time the Client polling reads (status, listActivity) with 30 and 60 Bots
// in an isolated DSH Host. Usage: DSH_HOME="$PWD/.dsh-dev" node scripts/polling-bench.mjs [archive.tgz]
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join, resolve } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { scratch } from './proactive/worker.mjs';

const [archive] = process.argv.slice(2);
const dir = await scratch('polling-bench');
const host = await webHost(dir, 'polling-bench', archive ? resolve(archive) : undefined,
  resolve('packages/dsh-bot/tests/polling-bench-profile.mjs'), [], { hostTimeoutMs: 600000 });
try {
  let results;
  for (const deadline = Date.now() + 600000; !results && Date.now() < deadline; await delay(500)) {
    results = await readFile(join(dir, 'polling-bench.json'), 'utf8').then(JSON.parse, () => undefined);
    const failure = await readFile(join(dir, 'polling-bench-error.json'), 'utf8').catch(() => undefined);
    if (failure) throw new Error(`Benchmark failed: ${failure}`);
  }
  assert.ok(results, 'Benchmark timed out');
  assert.equal(host.requests(), 0);
  console.log(JSON.stringify({ dir, results }, null, 2));
} finally {
  await host.stop();
}
