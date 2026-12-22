// Isolated profile fixture. The profile must disable its default mounts of the two
// official packages and their tools so the probe can own and release each registration.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

export const name = 'external-dispatch-provider-probe';
export const inject = ['subagents', 'subprocess'];
export function apply(ctx) {
  const home = process.env.DSH_HOME;
  assert.ok(home?.includes('/.dsh-dev/dispatch-2a/'));
  ctx.effect(() => {
    let closed = false;
    void (async () => {
      const info = { enumerates: typeof ctx.subagents.list === 'function', providers: [] };
      for (const id of ['codex', 'claude-code']) {
        const profile = createRequire(join(home, 'profiles/web/package.json'));
        const officialEntry = profile.resolve(`@deepseek-ai/dsh-subagent-${id}`);
        const extension = await import(pathToFileURL(officialEntry).href);
        assert.equal(ctx.subagents.getProvider(id), undefined);
        const instance = ctx.plugin(extension, { providerName: id });
        let original;
        try {
          await instance.await();
          original = ctx.subagents.getProvider(id);
          assert.equal(typeof original?.start, 'function');
        } finally { await instance.dispose(); }
        assert.equal(ctx.subagents.getProvider(id), undefined);
        const replacement = { name: id, capabilities: original.capabilities, inheritsParentContext: original.inheritsParentContext,
          async start() { throw new Error('Probe must never start a product'); } };
        const release = ctx.subagents.registerProvider(replacement);
        try {
          assert.equal(ctx.subagents.getProvider(id), replacement);
          assert.notEqual(replacement, original);
        } finally { release(); }
        info.providers.push({ id, registered: true, removed: true, sameNameReplaced: true, standaloneRuns: 0 });
      }
      await writeFile(join(home, 'probe.json'), JSON.stringify(info));
    })().catch(async error => {
      if (!closed) await writeFile(join(home, 'probe-error.txt'), String(error));
    });
    return () => { closed = true; };
  });
}
