import { existsSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import { PeerEngines, peerRoute, type PeerRun } from '../src/host/external-dispatch/peer.js';
import { digest, need } from '../src/host/common/operations.js';

function fixture(engine: 'codex'|'opencode'|'claude-code'|'acp'='codex') {
  const bot={botId:'receiver',botCreatedAt:22};
  const choice={bot,engine,source:'local',runtimeFingerprint:'v1',id:'main',accountBinding:digest(['user','model']),
    directory:'/private/dm',roleDisabled:false,instructionsDisabled:false};
  const record={updatedAt:3,name:'Researcher',tools:{deny:[] as string[]},persona:{prefix:'role text'},workInstructions:'work text'};
  const preferences = new Map([[`main-${digest([bot.botId,bot.botCreatedAt])}`,choice]]);
  const label={sourceVersions:[] as string[],grants:[],restrictions:[]};
  const flow={kernel:{epoch:1,policyRevision:2,blocked:false,domain:{table:()=>preferences}},
    draft:vi.fn(()=>({})),checker:{grants:{issue:()=>({})}},admit:async()=>1,
    dispatch:async(_:number,send:()=>unknown,_s:AbortSignal,check:()=>Promise<void>)=>{await check();return send();},label:()=>label};
  const bots={config:{externalDispatch:{enabled:true,chatTimeoutMs:10000,maxTaskChars:8192}},memoryOutlets:flow,botSnapshot:()=>record};
  const request=vi.fn(async()=> 'allowed-once');
  const ctx={get:(name:string)=>name==='approval'?{overrideOf:()=> 'ask',request}:{}};
  const runtime={source:'local',generation:'v1',engine,model:'model'};
  const providers={mount:async()=>{},codexChat:()=>runtime,
    runtime:{discover:async()=>{},products:{get:()=>runtime,supports:()=>true}}};
  const waitForClose=vi.fn(async()=>true);
  const send=vi.fn(async(_text:string,_s:AbortSignal,verify:()=>void,_progress:unknown,usage:(u:unknown)=>void)=>{
    verify();usage({uncachedInputTokens:10,cacheReadTokens:2,cacheWriteTokens:0,outputTokens:4,totalTokens:16});
    return {state:'completed',output:'reply'};
  });
  const thread={id:'isolated',email:'user',model:'model',send,validate:async()=>{},waitForClose};
  const open=vi.fn(async(_runtime:unknown,_subprocess:unknown,_dir:string,_model:unknown,_timeout:number,_mode:string)=>thread);
  const runner = new PeerEngines(ctx as never,bots as never,providers as never,open as never);
  const input:PeerRun={bot,agent:{ctx} as never,route:need(peerRoute(bots as never,bot)),revision:3,childId:'receiver-child',
    signal:new AbortController().signal,check:async()=>{},start:vi.fn(),prompt:'directed human request'};
  return {choice,input,bots,runner,runtime,record,flow,label,request,open,thread,send,waitForClose};
}

test.each(['codex','opencode','claude-code'] as const)('%s handles an isolated request once, preserving attribution and reporting usage',async engine=>{
  const f=fixture(engine);
  const result=await f.runner.run(f.input);
  expect(result).toMatchObject({text:'reply',engine:f.input.route.name,usage:{totalTokens:16}});
  expect(f.send).toHaveBeenCalledOnce();
  expect(f.input.start).toHaveBeenCalledOnce();
  const text=need(f.send.mock.calls[0])[0];
  expect(text).toContain('role text');
  expect(text).toContain('work text');
  expect(text).not.toContain(f.choice.directory);
  expect(need(f.open.mock.calls[0])[5]).toBe('read-only');
  expect(existsSync(need(f.open.mock.calls[0])[2])).toBe(false);
  expect(f.waitForClose).toHaveBeenCalledOnce();
  await f.runner.close();
});

test('a disabled role and work instructions never enter the agent prompt',async()=>{
  const f=fixture();
  f.choice.roleDisabled=f.choice.instructionsDisabled=true;
  f.input.route=need(peerRoute(f.bots as never,f.input.bot));
  await f.runner.run(f.input);
  expect(need(f.send.mock.calls[0])[0]).not.toMatch(/work text|role text/u);
});

test.each(['account','model','generation','permission','memory','cleanup','approval','revision','selection','product','switch-during-review'])(
  'no dispatch after a change of %s',async issue=>{
    const f=fixture(issue==='product'?'acp':'codex');
    if(issue==='account')f.thread.email='other';
    if(issue==='model')f.thread.model='changed';
    if(issue==='generation')f.runtime.generation='new';
    if(issue==='permission')f.record.tools.deny.push('subagent_codex');
    if(issue==='memory')f.label.sourceVersions.push('private');
    if(issue==='cleanup')f.flow.kernel.blocked=true;
    if(issue==='approval')f.request.mockResolvedValue('denied');
    if(issue==='revision')f.record.updatedAt++;
    if(issue==='selection')f.choice.id='other';
    if(issue==='switch-during-review')f.request.mockImplementation(async()=>{f.choice.id='other';return 'allowed-once';});
    await expect(f.runner.run(f.input)).rejects.toThrow();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.waitForClose.mock.calls.length).toBe(f.open.mock.calls.length);
  });

test('engine invalidation cancels an in-flight request and awaits process exit',async()=>{
  const f=fixture('opencode');
  f.send.mockImplementation((_text,signal)=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('stopped')))));
  const result=expect(f.runner.run(f.input)).rejects.toThrow('stopped');
  await vi.waitFor(()=>expect(f.send).toHaveBeenCalledOnce());
  await f.runner.invalidate(f.input.bot);
  await result;
  expect(f.waitForClose).toHaveBeenCalledOnce();
});
