// Isolated Web Host with real native questions and approvals. No tool is executed.
import '../../../scripts/deepening/network-guard.mjs';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const name = 'bot-work-review-native';
export const inject = ['loader', 'llm', 'dshBots', 'sessionController', 'approval', 'userQuestions'];

class SyntheticReply extends LlmAdapter {
  count = 0;
  async listModels(provider) { return [{ provider, id: 'fixture', name: 'Synthetic reply' }]; }
  async resolveModel(provider, id) { return { provider, id, name: 'Synthetic reply' }; }
  async *stream() {
    this.count++;
    const text = 'Local check complete';
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text };
    yield { type: 'block-end', index: 0, block: { type: 'text', text } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx, { outputDir, suite }) {
  assert.equal(suite, 'work-native');
  assert.equal(process.env.DSH_HOME, join(outputDir, 'home'));
  const save = (file, value) => writeFile(join(outputDir, file), JSON.stringify(value, null, 2));
  ctx.effect(() => {
    const stop = new AbortController();
    const adapter = new SyntheticReply();
    const releases = [];
    async function run() {
      await ctx.loader.await();
      await ctx.dshBots.waitUntilReady();
      assert.deepEqual(ctx.llm.listProviders(), []);
      releases.push(ctx.llm.registerAdapter(['dp-loopback'], adapter));
      const bot = await ctx.dshBots.create({ id: 'native-review', name: 'Researcher', template: 'minimal',
        model: { provider: 'dp-loopback', model: 'fixture' }, memory: { enabled: false, injectLimit: 20 } });
      const { sessionId } = await ctx.dshBots.openConversation(bot.id);
      const { agent } = await ctx.sessionController.resolveAgent(sessionId);
      const identity = { botId: bot.id, botName: bot.name, sessionId };
      const events = () => agent.session.snapshotEvents()
        .filter(e => e.type === 'approval/asked' || e.type === 'approval/decided')
        .map(e => ({ type: e.type, ...e.data }));
      // Keep all three interactions on one actual root turn. The test supplies
      // the prompts only. The shipped native UI must answer every one of them.
      let started = false, answer;
      releases.push(agent.ctx.effect(() => agent.ctx.on('agent/request', async (request, next) => {
        if (!started) {
          started = true;
          const signal = AbortSignal.any([stop.signal, request.signal]);
          for (const i of [1, 2]) {
            const outcome = await agent.ctx.get('approval').request({ agent, signal,
              toolName: `native_review_${i}`, reason: `Synthetic review ${i} (local only)` });
            assert.equal(outcome, 'rejected');
          }
          answer = await agent.ctx.get('userQuestions').ask({ agent, signal, questions: [
            { id: 'format', question: 'Choose a sample format', options: [{ label: 'Sample Alpha' }, { label: 'Sample Beta' }] },
          ] });
        }
        return next();
      })));
      await ctx.sessionController.prompt({ sessionId, requestId: randomUUID(), mode: 'queue',
        content: [{ type: 'text', text: 'Check the two synthetic approvals, then ask for a sample format.' }] }, stop.signal);
      for (let i = 0; !events().length; i++) {
        assert.ok(i < 400, 'No native approval was raised');
        await delay(50, undefined, { signal: stop.signal });
      }
      const initial = events();
      assert.equal(initial.length, 1);
      assert.equal(initial[0].type, 'approval/asked');
      assert.equal(adapter.count, 0);
      await save('ready.json', { ...identity, approvalId: initial[0].id });
      console.log('B4_WEB_READY');

      await agent.whenIdle();
      const audit = events();
      assert.deepEqual(audit.map(e => e.type), ['approval/asked', 'approval/decided', 'approval/asked', 'approval/decided']);
      assert.equal(audit[0].id, initial[0].id);
      assert.notEqual(audit[0].id, audit[2].id);
      for (const i of [0, 2]) {
        assert.equal(audit[i].id, audit[i + 1].id);
        assert.equal(audit[i + 1].outcome, 'rejected');
      }
      assert.deepEqual(answer.answers.map(a => [a.id, a.selected]), [['format', ['Sample Alpha']]]);
      assert.equal(adapter.count, 1);
      assert.equal(agent.session.snapshotEvents().filter(e => e.type === 'tool/call').length, 0);
      await save('receipt.json', { ...identity, audit, answer, syntheticModelRequests: adapter.count, realModelRequests: 0 });
    }
    const task = run().catch(async error => {
      if (stop.signal.aborted) return;
      console.error('B4_WEB_FAILED', error);
      await save('failure.json', { error: String(error.stack ?? error) });
    });
    return async () => {
      stop.abort();
      for (const off of releases.reverse()) await off();
      await task;
    };
  });
}
