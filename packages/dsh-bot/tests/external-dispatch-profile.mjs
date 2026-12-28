// Isolated web profile only. Bind the test verifier to exactly one in-memory provider.
import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { defineTool } from '@deepseek-ai/dsh-tools';
import { pathToFileURL } from 'node:url';

// Use this isolated profile's plugin copy. The checkout is a different module
// when webHost installs the release archive.
assert.ok(process.env.DSH_HOME?.includes('/.dsh-dev/dispatch-2a/'));
const { DispatchProviders } = await import(pathToFileURL(join(process.env.DSH_HOME,
  'profiles/b4-browser/node_modules/dsh-botgroup/lib/host/external-dispatch/providers.js')).href);

export const name = 'external-dispatch-profile';
export const inject = ['loader', 'subagents', 'sessions', 'tools', 'typertGateway', 'llm', 'dshBots', 'sessionController'];
const marker = 'EXTERNAL_RECEIPT_29275';
export function apply(ctx, config) {
  assert.ok(config.outputDir.includes('/.dsh-dev/dispatch-2a/'));
  assert.equal(process.env.DSH_HOME, join(config.outputDir, 'home'));
  assert.equal(config.suite, 'external-dispatch-fixture');
  const calls = [], requests = [], visibleTools = [];
  class Model extends LlmAdapter {
    async listModels(provider) { return [{ provider, id: 'fixture', name: 'Fixture' }]; }
    async resolveModel(provider, id) { return { provider, id, name: 'Fixture' }; }
    async *stream(options) {
      visibleTools.push((options.tools ?? []).map(tool => tool.name));
      requests.push(JSON.stringify(options.messages)); yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text: 'ok' }; yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  const provider = {
    name: 'codex', inheritsParentContext: false,
    capabilities: { agentOptions: false, agentPreset: false, depthLimit: false, outputSchema: false },
    async start({ prompt, cwd }) {
      calls.push({ prompt, cwd });
      return { id: randomUUID(), result: Promise.resolve({ stopReason: 'completed', output: [{ type: 'text', text: marker }] }), async dispose() {} };
    },
  };
  ctx.effect(() => {
    const stop = new AbortController();
    const owner = new Peer(ctx, {principal:{kind:'owner'},interactions:'none'});
    const toolOff = [];
    const registerRaw = name => toolOff.push(ctx.tools.register(defineTool({ name, description:'Fixture tool', parameters:{},
      output:{schema:{type:'string'},render:(_args,text)=>[{type:'text',text}]}, async execute(){throw Error('Unexpected raw tool execution');} })));
    registerRaw('subagent_codex');
    const off = ctx.llm.registerAdapter(['dp-loopback'], new Model());
    const remove = ctx.subagents.registerProvider(provider);
    const catalog = new DispatchProviders(() => ctx.subagents);
    const original = DispatchProviders.prototype.lookup;
    assert.equal(catalog.lookup('codex').status, 'unverified');
    // Override the verifier in the isolated Host process. The production default above rejected the same object.
    const verifiedFixture = new DispatchProviders(() => ctx.subagents,
      (id, object) => id === 'codex' && object === provider ? 'fixture-1' : undefined);
    DispatchProviders.prototype.lookup = id => original.call(verifiedFixture, id);
    const save = (file, data) => writeFile(join(config.outputDir, file), JSON.stringify(data));
    void (async () => {
      await ctx.loader.await(); await ctx.dshBots.waitUntilReady();
      const bot = await ctx.dshBots.create({ id: 'dispatch-check', name: 'Dispatch Check', model: { provider: 'dp-loopback', model: 'fixture' } });
      const { sessionId } = await ctx.dshBots.openConversation(bot.id);
      const result = await ctx.sessionController.resolveAgent(sessionId);
      assert.ok(!('error' in result)); assert.equal(requests.length, 0);
      result.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Open fixture chat' }] }));
      await result.agent.whenIdle(); assert.equal(requests.length, 1); await ctx.sessions.flush(result.agent.session);
      const baseline = requests.length;
      assert.ok(!visibleTools[0].includes('subagent_codex'));
      registerRaw('subagent_claude_code');
      await save('ready.json', { sessionId, bot: bot.id, createdAt: bot.createdAt }); console.log('B4_WEB_READY');
      for (;;) {
        if (await readFile(join(config.outputDir, 'check-next')).catch(() => false)) break;
        await delay(80, undefined, { signal: stop.signal });
      }
      assert.equal(calls.length, 1); assert.equal(requests.length, baseline);
      assert.deepEqual(calls[0].prompt, [{ type: 'text', text: 'Check the fixture' }]);
      assert.equal(calls[0].cwd, config.outputDir);
      result.agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Next normal turn' }] }));
      await result.agent.whenIdle();
      assert.equal(requests.length, baseline + 1); assert.ok(!requests.at(-1).includes(marker));
      assert.ok(!visibleTools.at(-1).some(name => ['subagent_codex','subagent_claude_code'].includes(name)));
      assert.deepEqual((await ctx.dshBots.get(bot.id)).tools.deny, []);
      const key = {botId:bot.id, botCreatedAt:bot.createdAt};
      const invoke = operation => ctx.typertGateway.invoke({ namespace:'dshBot.capabilities', method:'request',
        args:{input:{action:'dispatch',bot:key,operation}},peer:owner,signal:stop.signal });
      const listed = await invoke({op:'list'});
      const delivered = listed.rows.find(row=>row.state==='completed');
      assert.ok(delivered);
      await assert.rejects(() => invoke({op:'confirm',id:delivered.id,digest:delivered.digest}));
      const draft = await invoke({op:'prepare',sessionId,executor:'codex',directory:config.outputDir,text:'Review only',includeInstructions:false});
      await assert.rejects(() => invoke({op:'confirm',id:draft.preview.id,digest:'0'.repeat(64)}));
      const ttl = ctx.dshBots.config.memoryGrantTtlMs;
      if(ttl <= 10000) {
        await delay(ttl+30,undefined,{signal:stop.signal});
        await assert.rejects(() => invoke({op:'confirm',id:draft.preview.id,digest:draft.preview.digest}));
      }
      await invoke({op:'cancel',id:draft.preview.id});
      assert.equal(calls.length,1);
      await save('receipt.json', { calls: calls.length, nextTurnContainsResult: false, initialModelCalls: 0,
        rawToolsVisible:false, duplicateStarts:0, rejectedStarts:0, expiredStarts:ttl<=10000?0:null });
    })().catch(async e => {
      if (!stop.signal.aborted) { await save('failure.json', { error: String(e), stack: e.stack }); console.log('B4_WEB_FAILED'); }
    });
    return () => { stop.abort(); DispatchProviders.prototype.lookup = original; remove(); off(); owner.dispose(); for(const dispose of toolOff) dispose(); };
  });
}
