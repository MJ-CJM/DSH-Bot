import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexThread } from '../lib/host/external-dispatch/codex-thread.js';
import { DispatchProviders } from '../lib/host/external-dispatch/providers.js';
import { createUserMessage } from '@deepseek-ai/dsh-llm';

export async function verifyMainChat(invoke, agent, sessionId, directory) {
  const submitted = [];
  const original = CodexThread.prototype.send;
  CodexThread.prototype.send = function(text, ...args) {
    submitted.push(text);
    return original.call(this, text, ...args);
  };
  try { return await exercise(invoke, agent, sessionId, directory, submitted); }
  finally { CodexThread.prototype.send = original; }
}
async function exercise(invoke, agent, sessionId, directory, submitted) {
  const page = await invoke({op:'openChat',sessionId,directory});
  assert.ok(page.chatAvailable && page.chat?.id);
  const chatId = page.chat.id;
  const draft = async text => (await invoke({op:'prepare',chatId,sessionId,directory,executor:'codex',access:'read-only',includeInstructions:false,text})).preview;
  const confirm = preview => invoke({op:'confirm',id:preview.id,digest:preview.digest});
  async function read(id) {
    for (let i=0; i<600; i++) {
      const row=(await invoke({op:'list'})).rows.find(row=>row.id===id);
      if (row && !['accepted','running','stopping'].includes(row.state)) return row;
      await delay(200);
    }
    throw Error('Missing terminal receipt');
  }
  const marker='C'+randomUUID().slice(0,8);
  for(const kind of ['user','dsh-bot-message','schedule']){
    agent.followup(createUserMessage({source:{kind}, content:[{type:'text',text:'Background-only '+kind}]}));
    await agent.whenIdle();
  }
  assert.equal((await invoke({op:'list'})).rows.length,0); assert.equal(submitted.length,0);
  const first=await draft('Reply with exactly '+marker);
  const stale=await draft('This preview must expire when the thread advances.');
  await assert.rejects(()=>confirm({...first,digest:'0'.repeat(64)}));
  await Promise.all([confirm(first),confirm(first)]);
  const one=await read(first.id);
  assert.deepEqual(submitted,[first.text]);
  assert.equal(one.state,'completed');assert.equal(one.output.trim(),marker);
  await assert.rejects(()=>confirm(stale));
  const second=await draft('Reply with just the exact marker from the previous turn.');
  await confirm(second); const two=await read(second.id);
  assert.equal(two.state,'completed');assert.equal(two.output.trim(),marker);
  assert.equal(one.childId,two.childId);assert.notEqual(one.turnId,two.turnId);
  // B is a counted fixture so this test exercises a second product without using Claude credentials.
  const lookup=DispatchProviders.prototype.lookup;
  let calls=0;
  const excerpt='quoted-'+randomUUID().slice(0,8);
  const resultText='PRIVATE-PREFIX '+excerpt+' PRIVATE-SUFFIX';
  const replaced=new Map();
  DispatchProviders.prototype.lookup=function(id) {
    const connection=lookup.call(this,id);
    if(id==='claude-code' && connection.status==='verified' && !replaced.has(connection.provider)) {
      replaced.set(connection.provider,connection.provider.start);
      connection.provider.start=async()=>{calls++;return {id:randomUUID(),result:Promise.resolve({stopReason:'completed',output:[{type:'text',text:resultText}]}),async dispose(){}};};
    }
    return connection;
  };
  try {
    const job=(await invoke({op:'prepare',executor:'claude-code',sessionId,directory,text:'Produce the fixture result.',includeInstructions:false})).preview;
    await confirm(job);const b=await read(job.id);
    assert.equal(b.output,resultText);assert.equal(calls,1);assert.equal(b.chatId,undefined); assert.deepEqual(submitted,[first.text,second.text]);
    assert.equal((await invoke({op:'list'})).rows.filter(r=>r.chatId && r.turnId).length,2);
    const quote={op:'prepare',executor:'codex',chatId,sessionId,directory,access:'read-only',includeInstructions:false,
      text:'Repeat just the quoted word from the first line.',receipt:{id:b.id,excerpt}};
    await assert.rejects(()=>invoke({...quote,receipt:{id:b.id,excerpt:'absent'}}));
    const preview=(await invoke(quote)).preview;
    assert.equal(preview.text,excerpt+'\n\n'+quote.text);
    await confirm(preview);
    const three=await read(preview.id);assert.equal(three.childId,chatId);assert.equal(three.output.trim(),excerpt);assert.equal(submitted[2], preview.text);
  } finally {
    DispatchProviders.prototype.lookup=lookup;
    for(const [provider,start] of replaced)provider.start=start;
  }
  const slow=await draft('Write a detailed 1000 word explanation of basic integer arithmetic.');
  await confirm(slow);
  for(let i=0;i<80;i++){
    const row=(await invoke({op:'list'})).rows.find(row=>row.id===slow.id);
    if(row.state==='running')break;await delay(25);
  }
  await invoke({op:'cancel',id:slow.id});
  const stopped=await read(slow.id); assert.equal(stopped.state,'stopped');
  const pending=await draft('Must never reach a replacement thread.');
  await invoke({op:'closeChat',sessionId,chatId});
  await assert.rejects(()=>confirm(pending));
  const fresh=await invoke({op:'openChat',sessionId,directory});
  assert.notEqual(fresh.chat.id,chatId);
  await invoke({op:'closeChat',sessionId,chatId:fresh.chat.id});
  const history=(await invoke({op:'list'})).rows;
  assert.equal(history.filter(row=>row.turnId).length,4);
  assert.equal(submitted.length,4);
  return {backgroundSends:0, duplicateTurns:0, sameThread:one.childId===two.childId,
    rememberedMarker:true, independentDispatches:calls, selectedExcerptOnly:true, stop:stopped.state, staleConfirmRejected:true, historyAfterClose:true, newThread:true};
}

/** Count actual app-server turn/start calls separately from the DSH model adapter's inputs. */
export async function verifyUnifiedSend(invoke, unprivileged, otherBot, agent, sessionId, directory, messages, blank) {
  const turnInputs = [];
  const original = CodexThread.prototype.open;
  CodexThread.prototype.open = async function(...args) {
    const request = this.wire.request.bind(this.wire);
    this.wire.request = (method, params, ...rest) => {
      if (method === 'turn/start') turnInputs.push(params.input.map(block=>block.text).join(''));
      return request(method, params, ...rest);
    };
    return original.apply(this,args);
  };
  try {
    const notify=async(kind,text)=>{
      agent.followup(createUserMessage({source:{kind},content:[{type:'text',text}]}));
      await agent.whenIdle();
    };
    const before='DSH-before-'+randomUUID().slice(0,8);
    const after='DSH-after-'+randomUUID().slice(0,8);
    if(blank) assert.equal(agent.session.snapshotEvents().some(event=>event.type==='user/message'),false);
    else await notify('user',before);
    const page=await invoke({op:'openChat',sessionId,directory});
    assert.ok(page.chat?.id);
    if (!blank) for (const kind of ['user','schedule','dsh-bot-message']) await notify(kind,'background '+kind);
    assert.equal(turnInputs.length,0);
    const nativeRequests=messages.length;
    const marker='EXTERNAL-'+randomUUID().slice(0,8);
    const text='Reply only with '+marker;
    const submit={op:'sendChat',sessionId,chatId:page.chat.id,operationId:randomUUID(),text};
    await assert.rejects(()=>unprivileged(submit));
    await assert.rejects(()=>otherBot(submit));
    assert.equal((await invoke({op:'list'})).chat?.id,page.chat.id);
    await assert.rejects(()=>invoke({...submit,sessionId:randomUUID()}));
    const [a,b]=await Promise.all([invoke(submit),invoke(submit)]);
    const rowOf=page=>page.rows.find(row=>row.operationId===submit.operationId);
    assert.equal(rowOf(a).id,rowOf(b).id);
    await assert.rejects(()=>invoke({...submit,text:'changed text'}));
    await assert.rejects(()=>invoke({...submit,receipt:{id:randomUUID(),excerpt:'changed selection'}}));
    let row;
    for(let n=0;n<600;n++) {
      row=rowOf(await invoke({op:'list'}));
      if(!['accepted','running','stopping'].includes(row.state))break;
      await delay(200);
    }
    assert.equal(row.state,'completed');
    assert.equal(row.output.trim(),marker);
    assert.ok(row.turnId && row.timelineCommandId);
    assert.equal(row.userText,text);
    assert.ok(Number.isInteger(row.timelineSeq) && row.timelineOrder>=1);
    assert.equal(messages.length,nativeRequests);
    await invoke(submit);
    assert.equal(turnInputs.length,1);
    assert.ok(turnInputs[0].includes(text));
    for(const kind of ['user','schedule','dsh-bot-message']) assert.ok(!turnInputs[0].includes('background '+kind));
    await invoke({op:'closeChat',sessionId,chatId:page.chat.id});
    await notify('user',after);
    assert.equal(messages.length,nativeRequests+1);
    assert.ok(!messages.at(-1).includes(marker));
    const records=agent.session.snapshotEvents();
    assert.ok(!JSON.stringify(records).includes(marker));
    assert.ok(records.some(event=>JSON.stringify(event.data).includes(row.timelineCommandId)));
    assert.equal(turnInputs.length,1);
    assert.equal((await invoke({op:'list'})).rows.filter(r=>r.operationId===submit.operationId).length,1);
    return {sessionId,emptyMain:blank,externalTurnStarts:turnInputs.length,actionRows:1,nativeRequestsForExternalTurn:0,backgroundSends:0,
      sameOperationReplay:true,mutatedDuplicateRejected:true,nonOwnerRejected:true,wrongSessionRejected:true,otherBotCouldNotInvalidateThread:true,
      nativeModelInputExcludesExternalResult:true,nativeLogExcludesExternalBody:true,commandId:row.timelineCommandId,
      operationId:row.operationId,turnId:row.turnId,visible:{before,after,prompt:text,answer:marker}};
  } finally { CodexThread.prototype.open=original; }
}

export async function verifyEngineBinding(invoke,bot,sessionId,directory) {
  const inputs=[];
  const open = CodexThread.prototype.open;
  CodexThread.prototype.open = async function(...args) {
    const request = this.wire.request.bind(this.wire);
    this.wire.request = (method, params, ...rest) => {
      if (method === 'turn/start') inputs.push(params.input[0].text);
      return request(method, params, ...rest);
    };
    return open.apply(this,args);
  };
  const probe=()=>invoke({op:'inspectChat',sessionId,directory});
  try {
    const probed=await probe();
    assert.ok(probed.inspection && !probed.chat && !probed.preference && probed.rows.length===0);
    const {inspectionId,account:expectedAccount,model:expectedModel}=probed.inspection;
    const select={op:'openChat',sessionId,directory,inspectionId,expectedAccount,expectedModel,
      expectedBotRevision:bot.updatedAt,access:'read-only',includeRole:true,includeInstructions:true};
    for(const forged of [{expectedAccount:'not-this-account'},{expectedModel:'not-this-model'},
        {inspectionId:'changed'},{expectedBotRevision:bot.updatedAt-1}]) await assert.rejects(()=>invoke({...select,...forged}));
    const chosen=await invoke(select);
    assert.ok(chosen.chat && chosen.chat.access==='read-only' && chosen.chat.includeRole && chosen.chat.includeInstructions);
    assert.equal(inputs.length,0);
    const submit=async(chatId,text)=>{
      const operationId=randomUUID();
      await invoke({op:'sendChat',operationId,sessionId,chatId,text});
      for(let i=0; i<1200; i++){
        const row=(await invoke({op:'list'})).rows.find(row=>row.operationId===operationId);
        if(row && !['accepted','running','stopping'].includes(row.state))return row;
        await delay(100);
      }
      throw Error('Missing response');
    };
    const token='BIND-'+randomUUID().slice(0,8);
    const first=await submit(chosen.chat.id,'Remember this reference '+token+'. Reply only with the reference.');
    assert.equal(first.state,'completed');assert.ok(first.output.includes(token));
    assert.ok(inputs[0].includes(bot.name) && inputs[0].includes(bot.persona.prefix) && inputs[0].includes(bot.workInstructions));
    assert.ok(!first.userText.includes(bot.workInstructions));
    const second=await submit(chosen.chat.id,'Reply only with the reference from my previous message.');
    assert.equal(second.state,'completed');assert.ok(second.output.includes(token));assert.equal(inputs[1],second.userText);
    const recheck=await probe();
    const replacement={...select,access:'workspace-write',replaceChatId:chosen.chat.id,inspectionId:recheck.inspection.inspectionId};
    await assert.rejects(()=>invoke({...replacement,replaceChatId:randomUUID()}));
    const writable=await invoke(replacement);
    assert.equal(writable.chat.access,'workspace-write');assert.notEqual(writable.chat.id,chosen.chat.id);
    assert.equal(writable.preference.access,undefined);
    await assert.rejects(()=>invoke({op:'sendChat',sessionId,chatId:chosen.chat.id,operationId:randomUUID(),text:'Wrong thread'}));
    assert.equal(inputs.length,2);
    await invoke({op:'closeChat',sessionId,chatId:writable.chat.id});
    const final=await invoke({op:'list'});
    assert.ok(!final.preference && !final.chat);
    return {identityChecked:true,inspectionHasNoTurns:true,badAccountRejected:true,badModelRejected:true,
      staleBotRevisionRejected:true,alteredInspectionRejected:true,missingStaleBindingRejected:true,
      realTurns:inputs.length,onlyFirstTurnIncludesSelectedBotMaterials:true,retainedContext:true,
      writeBindingReplacedReadOnlyThread:true,oldThreadRejected:true,storedWriteGrant:false};
  } finally { CodexThread.prototype.open=open; }
}
