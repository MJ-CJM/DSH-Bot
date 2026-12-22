import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexThread } from '../lib/host/external-dispatch/codex-thread.js';
import { DispatchProviders } from '../lib/host/external-dispatch/providers.js';
import { createUserMessage } from '@deepseek-ai/dsh-llm';

export async function verifyMainChat(invoke, agent, sessionId, directory, fixtureExecutor) {
  const submitted = [];
  const original = CodexThread.prototype.send;
  CodexThread.prototype.send = function(text, ...args) {
    submitted.push(text);
    return original.call(this, text, ...args);
  };
  try { return await exercise(invoke, agent, sessionId, directory, submitted, fixtureExecutor); }
  finally { CodexThread.prototype.send = original; }
}
async function exercise(invoke, agent, sessionId, directory, submitted, fixtureExecutor) {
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
  const marker=`C${randomUUID().slice(0,8)}`;
  for(const kind of ['user','dsh-bot-message','schedule']){
    agent.followup(createUserMessage({source:{kind}, content:[{type:'text',text:`Background-only ${kind}`}]}));
    await agent.whenIdle();
  }
  assert.equal((await invoke({op:'list'})).rows.length,0); assert.equal(submitted.length,0);
  const first=await draft(`Reply with exactly ${marker}`);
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
  // Stub only the independent dispatch. The main chat keeps its real Codex thread.
  const lookup=DispatchProviders.prototype.lookup;
  let calls=0;
  const excerpt=`quoted-${randomUUID().slice(0,8)}`;
  const resultText=`PRIVATE-PREFIX ${excerpt} PRIVATE-SUFFIX`;
  const replaced=new Map();
  DispatchProviders.prototype.lookup=function(id) {
    const connection=lookup.call(this,id);
    if(id===fixtureExecutor && connection.status==='verified' && !replaced.has(connection.provider)) {
      replaced.set(connection.provider,connection.provider.start);
      connection.provider.start=async()=>{calls++;return {id:randomUUID(),result:Promise.resolve({stopReason:'completed',output:[{type:'text',text:resultText}]}),async dispose(){}};};
    }
    return connection;
  };
  try {
    const job=(await invoke({op:'prepare',executor:fixtureExecutor,sessionId,directory,...(fixtureExecutor==='codex'?{access:'read-only'}:{}),text:'Produce the fixture result.',includeInstructions:false})).preview;
    await confirm(job);const b=await read(job.id);
    assert.equal(b.output,resultText);assert.equal(calls,1);assert.equal(b.chatId,undefined); assert.deepEqual(submitted,[first.text,second.text]);
    assert.equal((await invoke({op:'list'})).rows.filter(r=>r.chatId && r.turnId).length,2);
    const quote={op:'prepare',executor:'codex',chatId,sessionId,directory,access:'read-only',includeInstructions:false,
      text:'Repeat just the quoted word from the first line.',receipt:{id:b.id,excerpt}};
    await assert.rejects(()=>invoke({...quote,receipt:{id:b.id,excerpt:'absent'}}));
    const preview=(await invoke(quote)).preview;
    assert.equal(preview.text,`${excerpt}\n\n${quote.text}`);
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
    const before=`DSH-before-${randomUUID().slice(0,8)}`;
    const after=`DSH-after-${randomUUID().slice(0,8)}`;
    if(blank) assert.equal(agent.session.snapshotEvents().some(event=>event.type==='user/message'),false);
    else await notify('user',before);
    const page=await invoke({op:'openChat',sessionId,directory});
    assert.ok(page.chat?.id);
    if (!blank) for (const kind of ['user','schedule','dsh-bot-message']) await notify(kind,`background ${kind}`);
    assert.equal(turnInputs.length,0);
    const nativeRequests=messages.length;
    const marker=`EXTERNAL-${randomUUID().slice(0,8)}`;
    const text=`Reply only with ${marker}`;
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
    for(const kind of ['user','schedule','dsh-bot-message']) assert.ok(!turnInputs[0].includes(`background ${kind}`));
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
    const token=`BIND-${randomUUID().slice(0,8)}`;
    const first=await submit(chosen.chat.id,`Remember this reference ${token}. Reply only with the reference.`);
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

// Real isolated DSH profile + Remote + timeline + memory store. No login or provider turn.
// Only the synthetic Codex account/transport below is substituted, never the dispatch controller.
export async function verifyMaterials(invoke, bot, sessionId, directory, memory, messages, agent, flow) {
  const proto = CodexThread.prototype;
  const {open,validate,send}=proto;
  const requests=[];
  const threads=[];
  proto.open=async function() {
    this.id=randomUUID();
    this.email='offline@example.invalid';
    this.model='synthetic';
    this.instructionSources=[];
    threads.push(this);
  };
  proto.validate=async function(){assert.ok(!this.closed);};
  proto.send=async (text,signal,before,_progress,_usage,received) => {
    signal.throwIfAborted(); before(); requests.push(text); received();
    return {turnId:randomUUID(),state:'completed',output:`SYNTHETIC_CODEX_REPLY_${requests.length}`};
  };
  try {
    await memory.save({content:'报告格式 REPORT_A17'});
    await memory.save({content:'测试命名 NAMING_B22'});
    await memory.save({content:'测试命名 UNSELECTED_R99'});
    const base={sessionId,directory,access:'read-only'};
    const inspect=(await invoke({op:'inspectChat',...base,withContext:true})).inspection;
    const memories=inspect.context.memories.filter(m=>!m.text.includes('UNSELECTED')).map(m=>m.key);
    assert.equal(memories.length,2);
    assert.ok(inspect.context.history.some(h=>h.question==='Open acceptance chat'));
    const active=await invoke({op:'openChat',...base,inspectionId:inspect.inspectionId,
      expectedAccount:inspect.account,expectedModel:inspect.model,expectedBotRevision:bot.updatedAt,
      includeRole:true,includeInstructions:true,choice:{dynamic:true,memories,history:inspect.context.history.map(h=>h.key)}});
    const chatId=active.chat.id;
    assert.equal(requests.length,0);
    for(const [index,text] of ['报告格式','测试命名'].entries()){
      const op={sessionId,chatId,text,operationId:randomUUID()};
      const draft = await invoke({op:'planChat',previewOnly:true,...op});
      assert.deepEqual(draft.rows,[]);
      assert.equal(draft.plan.mode,'confirm');
      const skip = await invoke({op:'planChat',previewOnly:true,...op,omit:draft.plan.keys});
      assert.equal(skip.plan.added,0);
      assert.doesNotMatch(skip.plan.text,/REPORT_A17|NAMING_B22/);
      const {plan}=await invoke({op:'planChat',...op});
      assert.equal(plan.stamp,draft.plan.stamp);
      assert.notEqual(plan.id,draft.plan.id);
      const follow = await invoke({op:'planChat',previewOnly:true,...op,text:'hello?'});
      assert.equal(follow.plan.added,0);
      if (index === 1) assert.equal(follow.plan.mode,'continue');
      assert.equal(plan.added,1);
      assert.equal(requests.length,index);
      const run={...op,op:'sendChat',planId:plan.id};
      await invoke(run);
      await invoke(run);
      let row;
      for(let n=0;n<100;n++){
        row=(await invoke({op:'list'})).rows.find(r=>r.operationId===op.operationId);
        if(row?.state==='completed')break;
        await delay(30);
      }
      assert.equal(row.state,'completed');
      assert.ok(row.timelineCommandId);
      assert.equal(row.materials.cumulative,index+1);
      assert.equal(requests[index],plan.text);
      assert.doesNotMatch(plan.text,/UNSELECTED_R99/);
      if(index===1) {
        const save=await invoke({op:'rememberChat',id:row.id,sessionId,epoch:row.memoryEpoch,content:'REVIEWED_SUGGESTION_73'});
        assert.equal(save.savedMemory,true);
        const notes=await memory.list();
        assert.equal(notes.find(n=>n.content==='REVIEWED_SUGGESTION_73')?.source.by,'model');
        await flow.inherit(sessionId,{readers:[],originTrust:'candidate',restrictions:['no-egress'],sourceVersions:[],grants:[]});
        const blocked={op:'rememberChat',id:row.id,sessionId,epoch:row.memoryEpoch,content:'DENIED_NOTE'};
        assert.equal((await invoke(blocked)).memoryRestricted,true);
        assert.equal((await memory.list()).length,notes.length);
        const manual={...blocked,independent:true,content:'INDEPENDENT_NOTE_54'};
        assert.equal((await invoke(manual)).savedMemory,true);
        assert.equal((await invoke(manual)).savedMemory,true);
        const after=await memory.list();
        assert.equal(after.length,notes.length+1);
        assert.equal(after.find(n=>n.content===manual.content)?.source.by,'user');
        assert.deepEqual(flow.label(sessionId).readers,[]);
      }
    }
    assert.equal(requests.length,2);
    for (const part of ['ROLE_FIXTURE_26','WORK_FIXTURE_26','Open acceptance chat','REPORT_A17']) assert.ok(requests[0].includes(part), part);
    assert.doesNotMatch(requests[0],/NAMING_B22/);
    assert.match(requests[1],/NAMING_B22/);
    assert.doesNotMatch(requests[1],/REPORT_A17|ROLE_FIXTURE_26/);
    const [last]=(await invoke({op:'list'})).rows;
    const back=await invoke({op:'closeChat',sessionId,chatId,bringBack:[last.id]});
    assert.ok(!back.preference && !back.chat);
    assert.equal(messages.length,1);
    assert.ok(threads.every(t=>t.closed));
    const quote=back.rows[0].output;
    agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:`> ${quote}\n\nContinue`}]}));
    await agent.whenIdle();
    assert.equal(messages.length,2);
    assert.ok(messages[1].includes('SYNTHETIC_CODEX_REPLY_2'));
    assert.ok(!messages[1].includes('SYNTHETIC_CODEX_REPLY_1'));
    return {synthetic:true,turns:2,duplicates:0,typingPreview:true,omit:true,continued:true,role:true,instructions:true,history:true,incremental:true,
      privateExcluded:true,reviewedNote:true,restricted:true,independent:true,returnedQuote:true,closed:threads.length};
  } finally { Object.assign(proto,{open,validate,send}); }
}

// Explicit opt-in only. Both turns go to real Codex, each on a new read-only thread.
export async function verifyLiveNote(invoke, bot, sessionId, directory, memory) {
  const base = { sessionId, directory, access: 'read-only' };
  const marker = `NOTE${randomUUID().replaceAll('-', '').slice(0, 9)}`;
  const note = `验收专用索引 ${marker}`;
  let previous;
  for (const readBack of [false, true]) {
    const { inspection } = await invoke({ op: 'inspectChat', ...base, withContext: true });
    const memories = inspection.context.memories.filter(m => m.text.includes(marker)).map(m => m.key);
    assert.equal(memories.length, readBack ? 1 : 0);
    const { chat } = await invoke({ op: 'openChat', ...base, inspectionId: inspection.inspectionId,
      expectedAccount: inspection.account, expectedModel: inspection.model, expectedBotRevision: bot.updatedAt,
      choice: { dynamic: true, memories, history: [] } });
    const chatId = chat.id;
    try {
      assert.notEqual(chatId, previous);
      const text = readBack ? '不使用工具。从验收专用索引记忆中提取校验值，只输出以 NOTE 开头的完整字符串。'
        : `不使用工具，逐字输出以下一行，不附加任何内容：\n${note}`;
      const op = { sessionId, chatId, text, operationId: randomUUID() };
      const { plan } = await invoke({ op: 'planChat', ...op });
      assert.equal(plan.added, Number(readBack));
      await invoke({ op: 'sendChat', ...op, planId: plan.id });
      let row;
      for (let i = 0; i < 300; i++) {
        row = (await invoke({ op: 'list' })).rows.find(r => r.operationId === op.operationId);
        if (row && ['completed','stopped','failed'].includes(row.state)) break;
        await delay(300);
      }
      assert.equal(row?.state, 'completed');
      assert.equal(row.output.trim(), readBack ? marker : note);
      if (!readBack) {
        const save = { op: 'rememberChat', sessionId, epoch: row.memoryEpoch, id: row.id, content: row.output.trim() };
        assert.equal((await invoke(save)).savedMemory, true);
        assert.equal((await invoke(save)).savedMemory, true);
        const notes = (await memory.list()).filter(m => m.content === note);
        assert.equal(notes.length, 1);
        assert.equal(notes[0].source.by, 'model');
      }
      previous = chatId;
    } finally { await invoke({ op: 'closeChat', sessionId, chatId }); }
  }
  return { realCodex: true, threads: 2, history: 0, reviewed: 1, duplicateWrites: 0, source: 'model', recall: true };
}
