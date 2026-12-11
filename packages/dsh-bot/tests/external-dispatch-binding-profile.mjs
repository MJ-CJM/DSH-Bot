import { verifyMainChat, verifyUnifiedSend, verifyEngineBinding } from './codex-main-chat-profile.mjs';
// Production Host and dispatch Remote. Only race runs substitute the captured object's final start.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { DispatchProviders } from '../lib/host/external-dispatch/providers.js';
export const inject = ['loader','sessions','subagents','sessionController','llm','dshBots','typertGateway'];
const ids = ['codex','claude-code'];
export function apply(ctx, config) {
  const {outputDir, suite} = config;
  assert.ok(outputDir.includes('/.dsh-dev/dispatch-2a/'));
  assert.ok(['binding-races','binding-live','binding-chat','binding-unified','binding-unified-blank','binding-unified-settings','binding-unified-restart'].includes(suite));
  const save = (file,data) => writeFile(join(outputDir,file),JSON.stringify(data));
  const messages = [];
  class Model extends LlmAdapter {
    async listModels(provider) { return [{provider,id:'fixture',name:'Fixture'}]; }
    async resolveModel(provider,id) { return {provider,id,name:'Fixture'}; }
    async *stream(options) {
      messages.push(JSON.stringify(options.messages));
      yield {type:'block-start',index:0,blockType:'text'};
      yield {type:'text-delta',index:0,text:'Ready'};
      yield {type:'block-end',index:0,block:{type:'text',text:'Ready'}};
      yield {type:'finish',reason:{kind:'stop'}};
    }
  }
  ctx.effect(()=>{
    const stop=new AbortController();
    const peer=new Peer(ctx,{principal:{kind:'owner'},interactions:'none'});
    const off=ctx.llm.registerAdapter(['dp-loopback'],new Model());
    async function run() {
      await ctx.loader.await(); await ctx.dshBots.waitUntilReady();
      const restart=suite==='binding-unified-restart'
        ? await readFile(join(outputDir,'restart-checkpoint.json'),'utf8').then(JSON.parse,()=>undefined) : undefined;
      const bot=restart?await ctx.dshBots.get(restart.botId):await ctx.typertGateway.invoke({namespace:'dshBot',method:'create',args:{input:{id:'binding-check',name:'Binding Check',allowedExecutors:ids,...(suite==='binding-unified-settings'?{persona:{prefix:'ROLE_FIXTURE_26'},workInstructions:'WORK_FIXTURE_26'}:{}),model:{provider:'dp-loopback',model:'fixture'}}},peer,signal:stop.signal});
      let sessionId;
      for(let n=0; n<150; n++){
        try { ({sessionId}=await ctx.dshBots.openConversation(bot.id)); break; }
        catch(error){
          if(!restart || n===149 || !String(error).includes('Main sessions are starting'))throw error;
          await delay(50);
        }
      }
      const {agent}=await ctx.sessionController.resolveAgent(sessionId);
      if(!['binding-unified-blank','binding-unified-restart'].includes(suite)) {
        agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'Open acceptance chat'}]}));
        await agent.whenIdle(); await ctx.sessions.flush(agent.session);
      }
      const invoke=operation=>ctx.typertGateway.invoke({namespace:'dshBot.capabilities',method:'request',
        args:{input:{action:'dispatch',bot:{botId:bot.id, botCreatedAt:bot.createdAt},operation}},peer,signal:stop.signal});
      const page=await invoke({op:'list'});
      assert.deepEqual(page.connections.map(x=>x.status),['verified','verified'],JSON.stringify(page.connections));
      const directory=join(outputDir,'project');
      if(suite==='binding-unified-restart') {
        if(restart) {
          assert.equal(sessionId,restart.sessionId);
          assert.equal(page.chat,undefined);assert.equal(page.preference.id,restart.chatId);
          assert.equal(page.preference.access,undefined);assert.equal(page.rows.length,0);
          await assert.rejects(()=>invoke({op:'sendChat',operationId:randomUUID(),sessionId,chatId:restart.chatId,text:'Stale writer'}));
          assert.equal((await invoke({op:'list'})).rows.length,0);
          const fresh=await invoke({op:'openChat',sessionId,directory});
          assert.notEqual(fresh.chat.id,restart.chatId);assert.equal(fresh.chat.access,'read-only');
          assert.equal(fresh.chat.includeRole,false);assert.equal(fresh.chat.includeInstructions,false);
          await invoke({op:'closeChat',sessionId,chatId:fresh.chat.id});
          await save('receipt.json',{coldRestart:true,sameMain:true,retainedPreference:true,
            previousWriterUnavailable:true,replayedTurns:0,newThreadReadOnly:true});
        } else {
          const inspection=(await invoke({op:'inspectChat',sessionId,directory})).inspection;
          const active=await invoke({op:'openChat',sessionId,directory,access:'workspace-write',includeRole:true,
            includeInstructions:true,expectedAccount:inspection.account,expectedModel:inspection.model,
            expectedBotRevision:bot.updatedAt,inspectionId:inspection.inspectionId});
          assert.equal(active.chat.access,'workspace-write');
          await save('restart-checkpoint.json',{botId:bot.id,sessionId,chatId:active.chat.id});
        }
        console.log('B4_WEB_READY');
        return;
      }
      if(suite==='binding-unified-settings') {
        console.log('B4_WEB_READY');
        await save('receipt.json', await verifyEngineBinding(invoke,bot,sessionId,directory));
        return;
      }
      if(suite.startsWith('binding-unified')) {
        console.log('B4_WEB_READY');
        const restricted=new Peer(ctx,{principal:{kind:'bot-fixture'},interactions:'none'});
        try {
          const unprivileged=operation=>ctx.typertGateway.invoke({namespace:'dshBot.capabilities',method:'request',
            args:{input:{action:'dispatch',bot:{botId:bot.id,botCreatedAt:bot.createdAt},operation}},peer:restricted,signal:stop.signal});
          const other=await ctx.typertGateway.invoke({namespace:'dshBot',method:'create',args:{input:{
            id:'other-binding',name:'Other Bot',allowedExecutors:['codex']}},peer,signal:stop.signal});
          const otherBot=operation=>ctx.typertGateway.invoke({namespace:'dshBot.capabilities',method:'request',
            args:{input:{action:'dispatch',bot:{botId:other.id,botCreatedAt:other.createdAt},operation}},peer,signal:stop.signal});
          const report=await verifyUnifiedSend(invoke,unprivileged,otherBot,agent,sessionId,directory,messages,suite==='binding-unified-blank');
          await save('ready.json',{sessionId,directory,botId:bot.id,botCreatedAt:bot.createdAt,...report.visible});
          await save('receipt.json',report);
        } finally { await restricted.dispose(); }
        return;
      }
      if(suite==='binding-chat') {
        console.log('B4_WEB_READY');
        await save('receipt.json', await verifyMainChat(invoke,agent,sessionId,directory));
        return;
      }
      if(suite==='binding-races') await checkRaces(ctx,invoke,sessionId,directory);
      await save('ready.json',{sessionId,directory}); console.log('B4_WEB_READY');
      if(suite==='binding-live') {
        while(!stop.signal.aborted) {
          const rows=(await invoke({op:'list'})).rows;
          await save('observed.json', rows.map(({executor,state,output})=>({executor,state,output})));
          const finished=await readFile(join(outputDir,'finish-ui')).then(()=>true,()=>false);
          if(finished) {
            const marker=(await readFile(join(directory,'receipt.txt'),'utf8')).trim();
            const matched=ids.filter(id=>rows.some(row=>row.executor===id && row.state==='completed' && row.output?.includes(marker)));
            assert.equal(messages.length,1);
            agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'Next ordinary turn'}]}));
            await agent.whenIdle();
            assert.equal(messages.length,2);assert.ok(!messages.at(-1).includes(marker));
            await save('receipt.json',{matched,nextTurnContainsResult:false,outcomes:rows.map(({executor,state})=>({executor,state}))});
            break;
          }
          await delay(500,undefined,{signal:stop.signal});
        }
      } else await save('receipt.json',{passed:ids,cases:['same-name','replace-during-start','reload-before-confirm','reload-during-start','duplicate','unapproved']});
    }
    void run().catch(async err=>{if(!stop.signal.aborted){await save('failure.json',{error:String(err.stack)});console.log('B4_WEB_FAILED');}});
    return ()=>{stop.abort();off();peer.dispose();};
  });
}

async function checkRaces(ctx,invoke,sessionId,directory) {
  for(const executor of ids) {
    let wrong=0, correct=0, revokeGlobal;
    const decoy={name:executor, inheritsParentContext:false, capabilities:{}, async start(){wrong++;throw Error('Wrong destination');}};
    revokeGlobal=ctx.subagents.registerProvider(decoy);
    const initialLookup=DispatchProviders.prototype.lookup;
    const patched=new WeakSet();
    DispatchProviders.prototype.lookup=function(id) {
      const item=initialLookup.call(this,id);
      if(id===executor && item.status==='verified' && !patched.has(item.provider)) {
        assert.notEqual(item.provider,decoy);
        patched.add(item.provider);
        item.provider.start=async req=>{
          assert.equal(req.cwd,directory); assert.deepEqual(req.prompt,[{type:'text',text:'one approved task'}]);
          correct++;
          return {id:randomUUID(),result:Promise.resolve({stopReason:'completed',output:[{type:'text',text:'bound receipt'}]}),async dispose(){}};
        };
      }
      return item;
    };
    const reload=async()=>{
      const fibers=[...ctx.registry.values()].filter(x=>x.name==='dsh-bot-bound-'+executor).flatMap(x=>[...x.fibers]);
      assert.equal(fibers.length,1); await fibers[0].restart(); await fibers[0].await();
    };
    const draft=async()=>(await invoke({op:'prepare',executor,directory,sessionId,text:'one approved task',includeInstructions:false})).preview;
    const confirm=p=>invoke({op:'confirm',id:p.id,digest:p.digest});
    const terminal=async p=>{
      for(let i=0;i<150;i++) {
        const row=(await invoke({op:'list'})).rows.find(r=>r.id===p.id);
        if(['completed','failed','stopped','unknown'].includes(row?.state))return row;
        await delay(20);
      }
      throw Error('No terminal receipt');
    };
    let admissionHook;
    const observe=ctx.on('subagent/provider-added',bridge=>{
      if(!bridge.name.startsWith('dsh-bot-dispatch-') || !admissionHook)return;
      const originalStart=bridge.start.bind(bridge);
      const hook=admissionHook;admissionHook=undefined;
      bridge.start=async req=>{await hook(bridge,req); return originalStart(req);};
    });
    try {
      const old=await draft();revokeGlobal();revokeGlobal=ctx.subagents.registerProvider({...decoy});
      await assert.rejects(()=>confirm(old));assert.equal(correct,0);
      const stale=await draft();await reload();await assert.rejects(()=>confirm(stale));
      const replaced=await draft();admissionHook=async()=>{revokeGlobal();revokeGlobal=ctx.subagents.registerProvider({...decoy});};
      await confirm(replaced);assert.ok(['failed','stopped'].includes((await terminal(replaced)).state));assert.equal(correct,0);
      const mid=await draft();admissionHook=reload;
      await confirm(mid);assert.ok(['failed','stopped'].includes((await terminal(mid)).state));assert.equal(correct,0);
      const ok=await draft();
      admissionHook=async(bridge,req)=>{
        // Outside the activation's async context an identical-looking request cannot consume it.
        await new Promise((resolve,reject)=>outside.runInAsyncScope(()=>{bridge.start(req).then(()=>reject(Error('unexpected admission')),()=>resolve());}));
      };
      const answers=await Promise.allSettled([confirm(ok),confirm(ok)]);
      assert.equal(answers.filter(x=>x.status==='fulfilled').length,1);
      assert.equal((await terminal(ok)).state,'completed');assert.equal(correct,1);assert.equal(wrong,0);
    } finally {observe();revokeGlobal();DispatchProviders.prototype.lookup=initialLookup;}
  }
}
import { AsyncResource } from 'node:async_hooks';
const outside = new AsyncResource('unapproved-dispatch-test');
