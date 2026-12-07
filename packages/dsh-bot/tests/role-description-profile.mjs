// Isolated web Host fixture for the Bot panel's role description (角色说明). Scripted in-process model, no network.
// REA has a one-line intro, no role and one greeting turn. A role proposed in chat whose save was not approved is
// recorded through the registry entry point bot_manage uses; the browser saves it from the panel, the next turn's
// request must carry it in the system prompt, and a later proposal is dismissed through the real Remote.
import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';

export const name = 'role-description-fixture';
export const inject = ['loader', 'llm', 'agents', 'dshBots', 'sessionController', 'sessions'];

export const INTRO = '帮你整理周报';
export const PROPOSED = '你是 REA，研究助理。回答前先核对来源，并注明出处。';
export const ADDED = '每周五整理一次本周进展。';
export const DISMISSED = 'A proposal the user dismisses.';

/** Answers every turn with one short line and keeps each request for inspection. */
class ScriptedAdapter extends LlmAdapter {
  requests = [];
  async listModels(provider) { return [{ provider, id: 'fixture', name: 'Synthetic role fixture' }]; }
  async resolveModel(provider, id) { return { provider, id, name: 'Synthetic role fixture' }; }
  async *stream(options) {
    this.requests.push(JSON.stringify({ system: options.system, systemPrompt: options.systemPrompt, messages: options.messages }));
    yield { type: 'block-start', index: 0, blockType: 'text' };
    yield { type: 'text-delta', index: 0, text: '你好。' };
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '你好。' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}

export function apply(ctx, config) {
  ctx.effect(() => {
    const lifetime = new AbortController(), checks = [], adapter = new ScriptedAdapter();
    const off = ctx.llm.registerAdapter(['dp-loopback'], adapter);
    const save = (file, value) => writeFile(join(config.outputDir, `${file}.json`), JSON.stringify(value, null, 2));
    const asked = file => readFile(join(config.outputDir, `${file}.json`), 'utf8').then(() => true, () => false);
    const wait = async (check, label, ms = 240000) => {
      const until = Date.now() + ms;
      for (;;) {
        lifetime.signal.throwIfAborted();
        const value = await check(); if (value) return value;
        if (Date.now() > until) throw new Error(`Timed out: ${label}`);
        await delay(25, undefined, { signal: lifetime.signal });
      }
    };
    const ok = (label, value) => { assert.ok(value, label); checks.push(label); };
    const unsaved = async () => (await ctx.dshBots.status()).find(row => row.id === 'rea')?.unsavedRole;
    let phase = 'startup';
    void (async () => {
      await ctx.loader.await(); await ctx.dshBots.waitUntilReady();
      const bot = await ctx.dshBots.create({ id: 'rea', name: 'REA', description: INTRO, model: { provider: 'dp-loopback', model: 'fixture' } });
      const { sessionId } = await ctx.dshBots.openConversation('rea');
      const resolved = await ctx.sessionController.resolveAgent(sessionId);
      if ('error' in resolved) throw resolved.error;
      const agent = resolved.agent;
      const prompt = async value => { agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: value }] })); await agent.whenIdle(); };
      await prompt('你好');
      assert.equal(await ctx.sessions.flush(agent.session), true);
      const key = { id: bot.id, createdAt: bot.createdAt };
      ctx.dshBots.noteUnsavedRole(key, PROPOSED);
      ok('a chat proposal that was not approved is reported with the Bot status', (await unsaved())?.prefix === PROPOSED);
      await save('ready', { sessionId, createdAt: bot.createdAt });
      console.log('B4_WEB_READY');

      phase = 'save';
      const saved = await wait(async () => { const row = await ctx.dshBots.get('rea'); return row.persona.prefix && row; }, 'role saved from the panel');
      ok('the panel saved the reviewed text as persona.prefix', saved.persona.prefix === `${PROPOSED}\n${ADDED}`);
      ok('the panel left the one-line intro unchanged', saved.description === INTRO);
      // The panel saved an edited text, so the Host keeps the draft; the panel then dismisses the one it opened.
      ok('saving the role cleared the notice it was opened from',
        await wait(async () => (await unsaved()) === undefined, 'notice cleared after the panel save', 30000));
      const before = adapter.requests.length;
      await prompt('这周有什么要做的？');
      const request = adapter.requests.slice(before).join('\n');
      ok('the next turn sends the saved role in its model request', request.includes(PROPOSED) && request.includes(ADDED));
      await save('saved', { updatedAt: saved.updatedAt });

      phase = 'dismiss';
      await wait(() => asked('propose'), 'browser asks for a proposal to dismiss');
      ctx.dshBots.noteUnsavedRole(key, DISMISSED);
      const at = (await unsaved())?.at;
      await save('proposed', { at });
      await wait(async () => (await unsaved()) === undefined, 'Dismiss reaches the Host');
      ok('Dismiss cleared the notice through dshBot/dismissUnsavedRole and kept the saved role',
        (await ctx.dshBots.get('rea')).persona.prefix === saved.persona.prefix);
      await save('dismissed', {});

      phase = 'screenshots';
      await wait(() => asked('propose-shots'), 'browser asks for the screenshot proposal');
      ctx.dshBots.noteUnsavedRole(key, PROPOSED);
      await save('proposed-shots', {});
      await wait(() => asked('done'), 'browser finishes');
      await save('result', { status: 'PASS', checks, modelRequests: adapter.requests.length });
    })().catch(async error => {
      if (lifetime.signal.aborted) return;
      if (phase === 'startup') console.log('B4_WEB_FAILED');
      await save('result', { status: 'FAIL', phase, error: String(error?.stack ?? error), checks }).catch(() => {});
    });
    return () => { lifetime.abort(); off(); };
  });
}
