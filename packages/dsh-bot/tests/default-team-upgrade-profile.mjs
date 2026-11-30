import '../../../scripts/deepening/network-guard.mjs';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm';

export const inject = ['loader', 'dshBots', 'dshBotGroups', 'sessionController', 'sessions', 'sessionPersistence', 'typertGateway', 'llm'];
export function apply(ctx, config) {
  return ctx.effect(() => {
    let off;
    const save = (name, value) => writeFile(join(config.outputDir, name), JSON.stringify(value, null, 2));
    const run = (async () => {
      await ctx.loader.await(); await ctx.dshBots.waitUntilReady();
      const roster = await ctx.dshBots.list();
      const baseline = await readFile(join(config.outputDir, 'legacy.json'), 'utf8').then(JSON.parse).catch(e => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (!baseline) {
        assert.deepEqual(roster.map(bot => bot.id).sort(), ['assistant','researcher']);
        await ctx.dshBots.update('assistant', {name: 'My assistant', persona: {prefix: 'Keep this persona.'}});
        await ctx.dshBots.create({id:'sidekick', name:'My own Sidekick'});
        await ctx.dshBots.memoryFor('assistant').save({content:'Remember my blue notebook.',kind:'fact',pinned:true});
        class Marker extends LlmAdapter {
          async listModels(provider) { return [{provider,id:'fixture',name:'fixture'}]; }
          async *stream() {
            const text='The notebook is blue.';
            yield {type:'block-start',index:0,blockType:'text'};
            yield {type:'text-delta',index:0,text};
            yield {type:'block-end',index:0,block:{type:'text',text}};
            yield {type:'finish',reason:{kind:'stop'}};
          }
        }
        off=ctx.llm.registerAdapter(['dp-loopback'],new Marker());
        const {sessionId}=await ctx.dshBots.openConversation('assistant');
        const {agent}=await ctx.sessionController.resolveAgent(sessionId);
        agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'What color is the notebook?'}]}));
        await agent.whenIdle(); assert.ok(await ctx.sessions.flush(agent.session));
        const events=agent.session.snapshotEvents().filter(e=>['user/message','assistant/message'].includes(e.type));
        assert.ok(events.some(e=>e.data.message?.content?.[0]?.text==='The notebook is blue.'));
        await save('legacy.json',{roster:await ctx.dshBots.list(),memory:await ctx.dshBots.memoryFor('assistant').list(),sessionId,events});
      } else {
        assert.deepEqual(roster,baseline.roster);
        assert.deepEqual(await ctx.dshBots.memoryFor('assistant').list(),baseline.memory);
        assert.equal((await ctx.dshBots.openConversation('assistant')).sessionId,baseline.sessionId);
        const reader=await ctx.sessionPersistence.open(baseline.sessionId,'read');
        try {
          const {events}=await reader.read();
          assert.deepEqual(events.filter(e=>['user/message','assistant/message'].includes(e.type)),baseline.events);
        } finally {await reader.close();}
        const peer=new Peer(ctx,{principal:{kind:'owner'},interactions:'none'});
        const install=input=>ctx.typertGateway.invoke({namespace:'dshBot',method:'installBuiltin',args:{input},peer,signal:new AbortController().signal});
        await assert.rejects(install({role:'sidekick',id:'sidekick',language:'en'}));
        const old=roster.find(bot=>bot.id==='assistant');
        const chief=await install({role:'chief',id:old.id,language:'en',existing:{createdAt:old.createdAt,updatedAt:old.updatedAt,usePersona:false}});
        assert.deepEqual(chief.persona,old.persona); assert.equal(chief.createdAt,old.createdAt);
        const tally=await install({role:'tally',id:'bookkeeper',language:'en'});
        assert.equal(tally.name,'Tally'); assert.equal(tally.builtinRole,'tally');
        const clone=await ctx.dshBots.duplicate('bookkeeper','clone');
        assert.equal(clone.builtinRole,undefined);
        await save('upgrade.json',{status:'PASS',preserved:roster.map(b=>b.id),memoryRecords:baseline.memory.length,sessionId:baseline.sessionId,
          preservedMessages:baseline.events.length,ownerOptIn:true,collisionPreserved:true,cloneHasNoRole:true});
      }
      console.log('B4_WEB_READY');
    })().catch(async e=>{await save('upgrade-error.json',{error:e.stack});console.error('B4_WEB_FAILED',e.message);});
    return async()=>{await run;off?.();};
  },'default team upgrade acceptance');
}
