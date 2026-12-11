// Older 2b receipts have no native timeline anchors. This fixture only seeds synthetic legacy data.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { access, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { LoopbackAdapter } from './deepening/loopback-adapter.mjs';
export const name = 'main-chat-history-fixture';
export const inject = ['loader','dshBots','llm','sessionController','sessions'];
export function apply(ctx,{ outputDir, endpoint }) {
  assert.equal(process.env.DSH_HOME, join(outputDir, 'home'));
  assert.ok(outputDir.includes('/.dsh-dev/'));
  ctx.effect(() => {
    const stop = new AbortController();
    const adapter = new LoopbackAdapter(endpoint);
    const remove = ctx.llm.registerAdapter(['dp-loopback'],adapter);
    async function run() {
      await ctx.loader.await();
      const registry = ctx.dshBots;
      await registry.waitUntilReady();
      const bot = await registry.create({ id:'history-review', name:'History Review', template:'minimal', model:{provider:'dp-loopback',model:'fixture'} });
      const {sessionId} = await registry.openConversation(bot.id);
      const {agent} = await ctx.sessionController.resolveAgent(sessionId);
      agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'Open legacy chat'}]}));
      await agent.whenIdle();
      await ctx.sessions.flush(agent.session);
      const initialCalls = adapter.count;
      const memory = await registry.memoryFor(bot.id).save({content:'Historical test memory'});
      const domain = registry.memoryKernel.domain.table('external_dispatches');
      const active = {botId:bot.id,botCreatedAt:bot.createdAt};
      const row = {id:randomUUID(),chatId:randomUUID(),bot:active,sessionId,createdAt:Date.now(),
        executor:'codex',memoryEpoch:registry.memoryKernel.epoch,digest:'0'.repeat(64),generation:randomUUID(),
        directory:outputDir,state:'completed',sentText:'Approved role + legacy question',output:'Historical answer'};
      await domain.put(row.id,row);
      for (const wrong of [{bot:{...active,botCreatedAt:active.botCreatedAt-1}},{sessionId:randomUUID()},
        {chatId:undefined},{operationId:randomUUID()}]) {
        const id = randomUUID();
        await domain.put(id,{...row,...wrong,id,sentText:'SCOPE MISMATCH',output:'SCOPE MISMATCH'});
      }
      await writeFile(join(outputDir,'ready.json'),JSON.stringify({sessionId,id:row.id}));
      console.log('B4_WEB_READY');
      while(!stop.signal.aborted && !await access(join(outputDir,'forget-now')).then(()=>true,()=>false)) await delay(100);
      if(stop.signal.aborted) return;
      const preview = await registry.memoryForget.preview(bot.id,{memoryId:memory.id,mode:'version'});
      await registry.memoryForget.choose({previewRevision:preview.previewRevision,choice:'clean'});
      assert.ok(registry.memoryKernel.epoch>row.memoryEpoch);
      assert.equal(domain.get(row.id).output,undefined);
      assert.equal(domain.get(row.id).sentText,undefined);
      assert.equal(adapter.count,initialCalls);
      assert.ok(!JSON.stringify(agent.session.deriveMessages()).includes(row.sentText));
      await writeFile(join(outputDir,'forgotten.json'),JSON.stringify({cleared:true,readOrForgetModelCalls:adapter.count-initialCalls}));
    }
    void run().catch(async e=>{ if (!stop.signal.aborted) {
      await writeFile(join(outputDir,'failure.json'),JSON.stringify({error:e.stack}));console.log('B4_WEB_FAILED');
    }});
    return ()=> {stop.abort();remove();};
  });
}
