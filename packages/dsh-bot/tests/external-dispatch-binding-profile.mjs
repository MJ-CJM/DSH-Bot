import { verifyLiveNote, verifyMaterials, verifyMainChat, verifyUnifiedSend, verifyEngineBinding } from './codex-main-chat-profile.mjs';
// Production Host and dispatch Remote. Only race runs substitute the captured object's final start.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile, readFile, symlink, unlink, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm';
import { Peer } from '@deepseek-ai/dsh-client-connection';
import { DispatchProviders } from '../lib/host/external-dispatch/providers.js';
export const inject = ['loader','sessions','subagents','sessionController','llm','dshBots','typertGateway'];
export function apply(ctx, config) {
  const {outputDir, suite} = config;
  const version = ctx.get('pluginPackages')?.resolution?.entries.find(
    entry => entry.scope === 'installation' && entry.name === '@deepseek-ai/dsh-subagent',
  )?.version;
  assert.ok(['0.2.1-rc.2','0.2.2-rc.5','0.3.0-rc.1','0.3.0-rc.2'].includes(version) ||
    (suite === 'binding-direct-ui' && ['0.4.0-rc.1', '0.4.0-rc.2'].includes(version)));
  const ids = suite.startsWith('binding-direct-') ? [] : version.startsWith('0.3.0-rc.') ? ['codex'] : ['codex','claude-code'];
  assert.ok(outputDir.includes('/.dsh-dev/dispatch-2a/'));
  assert.ok(['binding-direct-opencode','binding-direct-ui','binding-direct-group','binding-bundled-probe','binding-direct-probe','binding-direct-chat','binding-direct-note','binding-races','binding-materials','binding-live-note','binding-live','binding-chat','binding-unified','binding-unified-blank','binding-unified-settings','binding-unified-restart'].includes(suite));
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
      const bot=restart?await ctx.dshBots.get(restart.botId):await ctx.typertGateway.invoke({namespace:'dshBot',method:'create',args:{input:{id:'binding-check',name:suite==='binding-direct-ui'?'研究员':'Binding Check',allowedExecutors:ids,...(['binding-unified-settings','binding-materials','binding-direct-ui'].includes(suite)?{persona:{prefix:'ROLE_FIXTURE_26'},workInstructions:'WORK_FIXTURE_26'}:{}),model:{provider:'dp-loopback',model:'fixture'}}},peer,signal:stop.signal});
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
      const remote=operation=>ctx.typertGateway.invoke({namespace:'dshBot.capabilities',method:'request',
        args:{input:{action:'dispatch',bot:{botId:bot.id, botCreatedAt:bot.createdAt},operation}},peer,signal:stop.signal});
      const direct=suite.startsWith('binding-direct-');
      const invoke=async operation=>{
        if(!direct || !['inspectChat','openChat'].includes(operation.op))return remote(operation);
        if(operation.op==='openChat' && !operation.inspectionId) {
          const {inspection}=await remote({op:'inspectChat',source:'local',directory:operation.directory,sessionId});
          assert.equal(inspection.runtime.source,'local');
          operation={...operation,inspectionId:inspection.inspectionId,expectedAccount:inspection.account,
            expectedModel:inspection.model,expectedBotRevision:bot.updatedAt};
        }
        return remote({...operation,source:'local'});
      };
      if(direct) assert.ok(!ctx.get('pluginPackages').resolution.localPackageNames.includes('@deepseek-ai/dsh-subagent-codex'));
      if(suite.endsWith('-probe')){
        console.log('B4_WEB_READY');
        const { verifyProgram }=await import('../lib/host/external-dispatch/local-program.js');
        const { openCodexThread }=await import('../lib/host/external-dispatch/codex-thread.js');
        const runtime=ctx.get('subprocess');
        const providers=new DispatchProviders(()=>ctx.subagents);
        if(!direct) await providers.mount(ctx,ctx.dshBots.config.externalDispatch);
        const program=direct?await verifyProgram(await runtime.resolveExecutable('codex')):providers.lookup('codex').entry;
        assert.ok(program);
        if(direct){
          const hint=join(outputDir,'probe-codex');
          const wrapper=join(outputDir,'unverified-codex');
          await writeFile(wrapper,'#!/bin/sh\nexit 1\n');
          await chmod(wrapper,0o700);
          await symlink(program.file,hint);
          const {CodexRuntimeResolver}=await import('../lib/host/external-dispatch/runtime.js');
          const resolver=new CodexRuntimeResolver();
          const settings={codexRuntime:{path:hint}};
          await Promise.all([resolver.discover(ctx,settings),resolver.discover(ctx,settings)]);
          assert.ok(resolver.get('local'));
          assert.equal(resolver.get('bundled'),undefined);
          assert.ok(!JSON.stringify(resolver.view()).includes(outputDir));
          await unlink(hint);await symlink(wrapper,hint);
          assert.equal(resolver.get('local'),undefined);
          assert.equal(resolver.view().engineIssue,'changed');
          await resolver.discover(ctx,settings,true);
          assert.equal(resolver.get(),undefined);
          assert.equal(resolver.view().engineIssue,'unsupported');
          await assert.rejects(()=>verifyProgram('./codex'));
        }
        const session=await openCodexThread(program,runtime,join(outputDir,'project'),ctx.dshBots.config.externalDispatch.codexModel,90000);
        try {
          const marker=`Q${randomUUID().slice(0,8)}`;
          for(const prompt of [`Reply only ${marker}`,'Repeat just the previous marker.']){
            await session.validate();
            const reply=await session.send(prompt,stop.signal,()=>{});
            assert.equal(reply.state,'completed');
            assert.equal(reply.output.trim(),marker);
          }
          const cancel=new AbortController();
          const reply=await session.send('Write a long guide to integers',cancel.signal,()=>{},undefined,undefined,()=>cancel.abort());
          assert.equal(reply.state,'stopped');
        } finally {assert.ok(await session.waitForClose());await providers.close();}
        await save('receipt.json',{extension:!direct,version:program.version??"0.153.4",turns:2,stopped:true,closed:true});
        return;
      }
      const page=await invoke({op:'list'});
      assert.deepEqual(page.connections.filter(x=>x.status==='verified').map(x=>x.executor).sort(),[...ids].sort(),JSON.stringify(page.connections));
      const directory=join(outputDir,'project');
      if(direct&&suite!=='binding-direct-opencode') {
        assert.ok(page.chatAvailable,JSON.stringify(page.runtimes));
        assert.deepEqual(page.runtimes.map(r=>r.source),['local']);
        await assert.rejects(()=>invoke({op:'prepare',executor:'codex',directory,sessionId,text:'must not dispatch',includeInstructions:false}));
      }
      if(suite==='binding-direct-ui') {
        console.log('B4_WEB_READY');
        await save('receipt.json',{ready:true,sessionId,extension:false});
        return;
      }
      if(suite==='binding-direct-group'||suite==='binding-direct-opencode') {
        const oc=suite==='binding-direct-opencode';
        console.log('B4_WEB_READY');
        const groups=ctx.get('dshBotGroups');
        const native=await ctx.typertGateway.invoke({namespace:'dshBot',method:'create',args:{input:{
          id:'native',name:'Helper',allowedExecutors:['codex'],model:{provider:'dp-loopback',model:'fixture'}}},peer,signal:stop.signal});
        const connectOpenCode=async()=>{
          const list=await remote({op:'refreshConnections',target:'engine',probe:'opencode'});
          const row=list.products.find(p=>p.engine==='opencode');
          const option=row.options?.find(o=>o.auth==='cli'&&o.preferred)?.option;
          assert.ok(option,`No verified OpenCode default: ${row.status}`);
          const base={sessionId,directory,engine:'opencode',option,source:'local',access:'read-only'};
          const {inspection}=await remote({op:'inspectChat',...base,withContext:true});
          return remote({op:'openChat',...base,choice:{history:[],memories:[]},inspectionId:inspection.inspectionId,
            expectedAccount:inspection.account,expectedModel:inspection.model,expectedBotRevision:bot.updatedAt});
        };
        const {chat}=oc?await connectOpenCode():await invoke({op:'openChat',sessionId,directory});
        const threads=new Set([chat.id]);
        const {CodexThread}=await import('../lib/host/external-dispatch/codex-thread.js');
        const originalSend=CodexThread.prototype.send;
        const sent=[];
        if(!oc)CodexThread.prototype.send=function(...args){sent.push(this.id);return originalSend.apply(this,args);};
        try {
        const value=`G${randomUUID().slice(0,8)}`;
        for(const index of [1,2]){
          const group=await groups.create({operationId:randomUUID(),name:`Runtime ${index}`,mode:'mention',historyConfirmed:true,
            members:[bot,native].map(b=>({botId:b.id,botCreatedAt:b.createdAt}))});
          const key={groupId:group.id,groupCreatedAt:group.createdAt};
          const remoteGroup=(method,args)=>ctx.typertGateway.invoke({namespace:'dshBot.groups',method,args:{group:key,...args},peer,signal:stop.signal});
          const view=await groups.view(key);
          const send=async(once,mixed,text,expected)=>{
            const route=view.engines.find(r=>r.inherited!==once);
            assert.ok(route?.scope,`Missing route ${JSON.stringify(view.engines)}`);
            const check=await remoteGroup('inspectEngine',{scope:route.scope});
            assert.equal(check.source,'local');
            assert.equal(check.account,chat.account);
            const input={operationId:randomUUID(),text,round:false,memberIds:mixed?view.members.map(m=>m.id):[route.memberId],
              expectedMembershipRevision:group.membershipRevision,fileReceiptIds:[],
              engines:[{engine:route.engine,memberId:route.memberId,scope:check.proof,write:false,instructions:false}]};
            await assert.rejects(()=>remoteGroup('send',{input:{...input,operationId:randomUUID(),engines:[]}}));
            const turn=await remoteGroup('send',{input});
            for(let n=0;n<480;n++){
              const current=await groups.view(key);
              const rows=current.deliveries.filter(d=>d.turnId===turn.id);
              if(rows.some(d=>d.state==='failed'))throw Error(`delivery failed ${JSON.stringify(rows.map(d=>[d.state,d.failure?.code]))}`);
              if(rows.length===(mixed?2:1)&&rows.every(d=>d.state==='completed')){
                const delivery=rows.find(d=>d.codex);
                assert.equal(delivery.codex.once,once);
                if(oc){
                  assert.equal(delivery.codex.engine,'opencode');
                  const output=current.messages.find(m=>m.id===delivery.outputMessageId)?.text;
                  assert.ok(output?.includes(expected),'unexpected mixed group answer');
                  return;
                }
                assert.equal(sent.length,1);
                const thread=sent.pop();
                assert.ok(thread&&!threads.has(thread));
                threads.add(thread);
                const output=current.messages.find(m=>m.id===delivery.outputMessageId)?.text;
                assert.ok(output?.includes(expected),`incorrect reply ${String(output).slice(0,80)}`);
                return;
              }
              await delay(250);
            }
            throw Error('group timeout');
          };
          if(index===1){
            await send(false,true,`Remember marker ${value}. Reply only with that marker.`,value);
            if(!oc)await send(true,false,'@Helper 让 Codex 只回复 ONCE_OK','ONCE_OK');
          } else await send(false,false,'Do you see a previous random marker beginning with G? If none, reply only NONE.','NONE');
        }
        } finally {CodexThread.prototype.send=originalSend;}
        const closed=await invoke({op:'closeChat',sessionId,chatId:chat.id});
        assert.ok(!closed.preference);
        await save('receipt.json',oc?{realOpenCode:true,model:chat.model,native:'loopback',groups:2,mixed:true,unauthorizedRejected:true}: {realCodex:true,native:'loopback',groups:2,distinctThreads:threads.size,once:true,mixed:true,unauthorizedRejected:true});
        return;
      }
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
      if(suite==='binding-live-note'||suite==='binding-direct-note') {
        console.log('B4_WEB_READY');
        await save('receipt.json', await verifyLiveNote(invoke, bot, sessionId, directory, ctx.dshBots.memoryFor(bot.id)));
        return;
      }
      if(suite==='binding-materials') {
        const report = await verifyMaterials(invoke, bot, sessionId, directory, ctx.dshBots.memoryFor(bot.id), messages, agent, ctx.dshBots.memoryOutlets);
        await save('receipt.json', report);
        console.log('B4_WEB_READY');
        return;
      }
      if(suite==='binding-unified-settings') {
        console.log('B4_WEB_READY');
        await save('receipt.json', await verifyEngineBinding(invoke,bot,sessionId,directory));
        return;
      }
      if(suite.startsWith('binding-unified')||suite==='binding-direct-chat') {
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
        await save('receipt.json', await verifyMainChat(invoke,agent,sessionId,directory,ids.includes('claude-code') ? 'claude-code' : 'codex'));
        return;
      }
      if(suite==='binding-races') await checkRaces(ctx,invoke,sessionId,directory,ids);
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

async function checkRaces(ctx,invoke,sessionId,directory,ids) {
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
      const fibers=[...ctx.registry.values()].filter(x=>x.name===`dsh-bot-bound-${executor}`).flatMap(x=>[...x.fibers]);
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
