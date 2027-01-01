// Disposable DSH profile only. Replace runtime discovery, never turn handling,
// the group router or IM. The selected CLI is a real offline subprocess.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function startJourney(ctx, dir, events, Peer, signal) {
  assert.equal(process.env.DSH_IM_FAKE_ONLY, '1');
  assert.equal(join(dir, 'home'), process.env.DSH_HOME);
  assert.match(dir, /\/\.dsh-dev\/work-review-journey-[A-Za-z0-9]+$/);
  const cli = join(dir, 'node_modules/@openai/codex/bin/codex.js');
  assert.match(await readFile(cli, 'utf8'), /deterministic Codex app-server double/);
  const owner = new Peer(ctx, { principal: { kind: 'owner' }, interactions: 'none' });
  const guest = new Peer(ctx, { principal: { kind: 'guest' }, interactions: 'none' });
  const read = peer => ctx.typertGateway.invoke({
    namespace: 'dshBot.channels', method: 'roster', args: {}, peer, signal,
  });
  const prior = process.env.FS_JOURNEY === 'resume';
  for (let i = 0; ; i++) {
    try {
      const summary = await read(owner);
      assert.equal(summary.length, prior ? 1 : 0);
      if (prior) {
        assert.deepEqual(Object.keys(summary[0]).sort(), ['bot', 'count', 'name', 'platform']);
        assert.equal(summary[0].count, 1);
        assert.equal(summary[0].platform, 'feishu');
      }
      break;
    } catch (error) {
      if (i >= 120 || !String(error).includes('no active Remote method')) throw error;
      await delay(80);
    }
  }
  await assert.rejects(() => read(guest));
  await events({ roster: true, guestDenied: true, prior });
  const { CodexRuntimeResolver } = await import('../node_modules/dsh-botgroup/lib/host/external-dispatch/runtime.js');
  const runtime = {
    source: 'local', version: '0.153.4', location: 'Offline Codex', entry: join(dir, 'fixture.cjs'),
    generation: 'journey-fixture-one', mode: 'never',
  };
  const prototype = CodexRuntimeResolver.prototype;
  const restore = { discover: prototype.discover, view: prototype.view, get: prototype.get };
  prototype.discover = async () => {};
  prototype.view = () => ({
    runtimes: [{ source: runtime.source, version: runtime.version, location: runtime.location }], products: [],
  });
  prototype.get = source => !source || source === runtime.source ? runtime : undefined;
  return {
    close() { Object.assign(prototype, restore); },
    async *stream(opts) {
      const transcript = JSON.stringify(opts.messages);
      assert.doesNotMatch(transcript, /来自飞书的接话|来自客户端的接话|请整理回归清单|退出后不可访问|未点名|河流私信|河流接话|河流话题|鸢尾话题|点名另一位|DSH-[A-F0-9]{12}/);
      const key = [...transcript.matchAll(/JA-[A-Z]+/g)].at(-1)?.[0];
      if (process.env.FS_ONBOARDING && transcript.includes('FOLLOWUP')) {
        assert.match(transcript, /repeat/);
        assert.match(transcript, /TURN_RECEIPT CODEXONLY/);
        assert.doesNotMatch(transcript, /remember CODEXONLY/);
        await events({ returnedSelection: true });
      }
      await events({ native: true, session: opts.sessionId, key, provider: opts.provider, model: opts.model });
      assert.ok(key, 'Unexpected automatic native request');
      assert.equal(opts.provider, 'dp-b6b');
      assert.equal(opts.model, 'fixture');
      if (key !== 'JA-LOCAL') assert.doesNotMatch(transcript, /DSHONLY|CODEXONLY/);
      if (key === 'JA-HOLD') {
        try {
          await delay(30000, undefined, { signal: opts.signal });
        } catch (error) {
          if (!opts.signal?.aborted) throw error;
          await events({ interrupted: opts.sessionId, key });
          throw error;
        }
      } else await delay(350);
      const text = `PASSED ${key}`;
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    },
  };
}
