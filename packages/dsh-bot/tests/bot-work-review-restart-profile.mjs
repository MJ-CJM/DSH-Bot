// Observe the plugin across ConfigEditor reloads, without injecting the service being replaced.
import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { access, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LoopbackAdapter } from './deepening/loopback-adapter.mjs';

export const name = 'bot-work-review-restart';
export const inject = ['loader', 'llm'];
export function apply(ctx, { outputDir, endpoint, suite }) {
  assert.equal(process.env.DSH_HOME, join(outputDir, 'home'));
  assert.ok(outputDir.includes('/.dsh-dev/work-restart-'));
  assert.ok(['reload', 'rollback', 'restore'].includes(suite));
  const path = file => join(outputDir, file);
  const save = (file, data) => writeFile(path(file), JSON.stringify(data));
  ctx.effect(() => {
    const stop = new AbortController();
    const adapter = new LoopbackAdapter(endpoint);
    const remove = ctx.llm.registerAdapter(['dp-loopback', 'dp-group'], adapter);
    const wait = async callback => {
      for (let i = 0; i < 900; i++) {
        const value = await callback();
        if (value) return value;
        await delay(100, undefined, { signal: stop.signal });
      }
      throw Error(`Timed out during ${suite}`);
    };
    const exists = key => access(path(key)).then(() => true, () => false);
    async function run() {
      await ctx.loader.await();
      const { sessionId, groupId } = JSON.parse(await readFile(path('ready.json'), 'utf8'));
      let baseline;
      async function verify(previous) {
        const registry = await wait(() => {
          const active = ctx.get('dshBots');
          return active && active !== previous && active.mainSessions && ctx.get('dshBotGroups') && active;
        });
        await registry.waitUntilReady();
        const groups = ctx.get('dshBotGroups');
        const { group } = (await groups.list()).find(row => row.group.id === groupId);
        const view = await groups.view({ groupId, groupCreatedAt: group.createdAt });
        const held = view.deliveries.filter(row => row.reasonCode === 'export-approval-required');
        assert.equal(held.length, 2);
        assert.ok(!view.messages.some(message => message.text.includes('PRIVATE_REVIEW_REPLY')));
        const rows = [...registry.memoryKernel.domain.table('external_dispatches').entries()].map(([, row]) => row);
        assert.equal(rows.length, 7);
        assert.ok(rows.every(row => row.sessionId === sessionId));
        assert.equal(rows.filter(row => row.output === 'DISPATCH_RECEIPT').length, 2);
        assert.equal(rows.filter(row => row.output === 'TURN_RECEIPT TULIP').length, 2);
        assert.equal(rows.filter(row => row.state === 'stopped').length, 1);
        const current = { receipts: rows.map(row => row.id).sort(), approvals: held.map(row => row.id).sort(), modelCalls: adapter.count };
        assert.equal(adapter.count, 0);
        if (baseline) assert.deepEqual(current, baseline);
        baseline = current;
        return registry;
      }
      const initial = await verify();
      console.log('B4_WEB_READY');
      if (suite === 'reload') {
        await wait(() => exists('reload'));
        const editor = ctx.get('configEditor');
        const entry = editor.entries().find(row => row.options.id === 'dsh-bot');
        assert.ok(entry);
        await editor.edit(entry, raw => ({ ...raw, proactiveEnabled: false, proactiveMaintenanceIntervalMs: 250 }));
        await verify(initial);
        await save('reloaded.json', { registryReplaced: true });
      }
      await wait(() => exists('finish'));
      await verify();
      await save('verified.json', baseline);
    }
    void run().catch(async error => {
      if (!stop.signal.aborted) { await save('failure.json', { error: error.stack }); console.log('B4_WEB_FAILED'); }
    });
    return () => { stop.abort(); remove(); };
  });
}
