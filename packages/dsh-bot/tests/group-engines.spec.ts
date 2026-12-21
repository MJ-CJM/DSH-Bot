import { describe, expect, it } from 'vitest';
import { explicitCodexTask, followsBot } from '../src/shared/group-engine.js';

describe('ordinary group execution engines', () => {
  it('selects the Bot by default, preserving group and individual DSH override precedence', () => {
    const modelSelection = {provider:'native', model:'model'};
    expect(followsBot({}, 'r')).toBe(true);
    expect(followsBot({modelSelection},'r')).toBe(false);
    const overrides = {memberModelSelections:[{memberId:'r',modelSelection}]};
    expect(followsBot(overrides,'r')).toBe(false);
    expect(followsBot(overrides,'a')).toBe(true);
  });
  it.each(['@研究员 让 Codex 修复分页', '＠研究员，请用Codex：修复分页','@researcher ask Codex to 修复分页'])('extracts only a directed request %s', text=>{
    expect(explicitCodexTask(text)).toBe('修复分页');
  });
  it.each(['让 Codex 修复分页','@研究员 不要让 Codex 修改','@研究员 不要 让 Codex 修改','@研究员 你了解 Codex 吗','@研究员 @助手 让 Codex 修改','@研究员 用 CodexCLI 看看'])('does not delegate %s',text=>{
    expect(explicitCodexTask(text)).toBeUndefined();
  });
});

import { vi } from 'vitest';
import { GroupEngines } from '../src/host/groups/engines.js';
import { OperationError, digest } from '../src/host/common/operations.js';

function runtime(hold?: (signal: AbortSignal) => Promise<void>,product?:string, live?: 'qwen' | 'goose') {
  const bot = {botId:'r',botCreatedAt:1};
  const deny: string[] = [];
  const wait = vi.fn(async () => true);
  const opening = vi.fn(async () => {});
  const selection = { fingerprint:'one', account:digest([live?'one':'user','model']) };
  const codex = { generation:'one', source:'local', entry:{}, previousHostFingerprint:undefined as string | undefined };
  const flow = {
    kernel:{epoch:1,policyRevision:1,domain:{table:()=>({get:()=>({bot,id:'main',engine:product,source:'local',runtimeFingerprint:selection.fingerprint, connectionId:live?'acp:one':undefined, accountBinding:selection.account})})}},
    draft:()=>({}), checker:{grants:{issue:()=>({})}}, admit:async()=>1,
    dispatch:async(_:number,send:()=>unknown)=>send(), label:()=>({}),inherit:async()=>{},
  };
  const bots = {config:{externalDispatch:{enabled:true,groupIdleMs:2000}}, memoryOutlets:flow,
    botSnapshot:()=>({updatedAt:1,tools:{deny}})};
  const ctx = {logger:{warn:vi.fn()},get:(name:string)=> name==='sandboxPolicy' ? {resolve:()=>({mode:'workspace-write',workspaceRoot:process.cwd()})} : {get:()=>process.cwd()}};
  const providers = { runtime:{products:{get:(id:string)=>id===product?{engine:id,generation:'one',source:'local',entry:{},model:'model',
    acp:live?{record:{id:'acp:one',state:'auth'},program:{verifiedProduct:live},live:{product:live,models:['model'],valid:()=>true}}:undefined}:undefined,supports:(_:string,use:string)=>use==='group'}},mount:async()=>{}, codexChat:()=>codex };
  const closed:string[]=[];
  const opened:string[]=[];
  let inspecting=false;
  const open=async()=>{
    if(inspecting)return {email:'user',model:'model',validate:async()=>{}, waitForClose:async()=>true};
    await opening();
    const id=`thread-${opened.length}`;
    opened.push(id);
    return {id, email:'user',model:'model',validate:async()=>{},
      send:async(_text:string, signal:AbortSignal)=>{ await hold?.(signal); return {state:'completed',output:'hello'}; }, waitForClose:async()=>{closed.push(id);return wait();}};
  };
  const engine = new GroupEngines(ctx as never,bots as never,providers as never,()=>false,open as never);
  const member = {id:'r',enabled:true,bot};
  function options(id:string) {
    const g = {id,createdAt:1,state:'ready',membershipRevision:1,archived:false};
    const state = {roots:new Map([[id,{agent:{session:{},ctx}}]]),members:()=>[member],record:()=>g,startup:new AbortController()};
    return { state, g, route: engine.options(state as never,g as never)[0] };
  }
  function group(id:string) {
    const { state, g, route } = options(id);
    if (!route?.scope) throw Error('missing test route');
    const run = async (write=false,published=true) => {
      inspecting=true;
      const {proof}=await engine.inspect(state as never,g as never,route.scope);
      inspecting=false;
      return engine.run(state as never,g as never,bot,
      {memberId:'r',engine:route.engine,scope:proof,once:false,write,instructions:false},'projection','hi',state.startup.signal,async()=>published);};
    return {g,run};
  }
  return {engine,group,options,opened,closed,bot,deny,wait,opening,selection,codex};
}

it('rejects stale Antigravity permission scopes before opening a thread, even for a read-only route', async () => {
  const {engine, options, opened} = runtime(undefined, 'antigravity');
  try {
    const {state, g, route} = options('a');
    expect(route?.writable).toBe(false);
    const agent = state.roots.get('a')?.agent;
    if (!agent || !route?.scope) throw new Error('missing test route');
    vi.spyOn(agent.ctx, 'get').mockImplementation(name => name === 'sandboxPolicy'
      ? {resolve: () => ({mode: 'read-only', workspaceRoot: process.cwd()})} : {get: () => process.cwd()});
    const current = engine.options(state as never, g as never)[0];
    expect(current?.writable).toBe(false);
    expect(current?.scope).toBeTruthy();
    expect(current?.scope).not.toBe(route.scope);
    await expect(engine.inspect(state as never, g as never, route.scope)).rejects.toMatchObject({code:'dsh-bot/dispatch-scope'});
    expect(opened).toHaveLength(0);
  } finally {await engine.close();}
});

it('requires fresh read-only group consent for the same local Codex after a Host upgrade',async()=>{
  const {engine,group,options,opened,selection,codex}=runtime();
  try {
    const original = options('a').route?.scope;
    codex.generation='two';
    expect(options('a').route?.scope).toBe('');
    codex.previousHostFingerprint='one';
    const upgraded = options('a').route;
    expect(upgraded?.scope).toBeTruthy();
    expect(upgraded?.scope).not.toBe(original);
    expect(upgraded?.writable).toBe(false);
    await expect(group('a').run(true)).rejects.toThrow();
    selection.account=digest(['another user','model']);
    await expect(group('a').run()).rejects.toThrow();
    expect(opened).toHaveLength(0);
    selection.account=digest(['user','model']);
    await group('a').run();
    expect(opened).toHaveLength(1);
    selection.fingerprint='different binary';
    expect(options('a').route?.scope).toBe('');
    selection.fingerprint='two';
    expect(options('a').route?.writable).toBe(true);
  } finally {await engine.close();}
});

it('blocks a generic ACP group route even if a provider claims support',async()=>{
  const {engine,options,opened}=runtime(undefined,'acp');
  try {
    expect(options('a').route).toMatchObject({engine:'acp',inherited:true,scope:'',writable:false});
    expect(opened).toHaveLength(0);
  } finally {await engine.close();}
});

it.each(['qwen','goose'] as const)('isolates approved %s group threads by group, refuses write and revokes',async live=>{
  const {engine,group,options,opened,closed}=runtime(undefined,'acp',live);
  try {
    expect(options('a').route).toMatchObject({engine:'acp', inherited:true, writable:false});
    const a=group('a');
    await a.run(); await a.run(); await group('b').run();
    await expect(a.run(true)).rejects.toThrow();
    expect(opened).toHaveLength(2);
    await engine.invalidateConnection('acp:other');
    expect(closed).toHaveLength(0);
    await engine.invalidateConnection('acp:one');
    expect(closed).toHaveLength(2);
  } finally {await engine.close();}
});

describe('group Codex thread lifecycle',()=>{
  it('isolates groups, rotates on changes to access, and releases on archive and Bot switch',async()=>{
    const {engine,group,opened,closed,bot}=runtime();
    try {
      const a=group('a'), b=group('b');
      await a.run(); await a.run(); await b.run();
      expect(opened).toHaveLength(2);
      await a.run(true);
      expect(closed).toEqual(['thread-0','thread-2']);
      await a.run();
      expect(closed).toContain('thread-2');
      b.g.archived=true;
      await engine.invalidate();
      expect(closed).toContain('thread-1');
      await engine.invalidate(bot);
      expect(closed).toHaveLength(4);
      await expect(b.run()).rejects.toThrow();
      expect(opened).toHaveLength(4);
    } finally { await engine.close(); }
  });
  it('retires withheld answers immediately and idle threads on timeout',async()=>{
    vi.useFakeTimers();
    const {engine,group,closed}=runtime();
    try {
      const a=group('a');
      await a.run(false,false);
      expect(closed).toHaveLength(1);
      await a.run();
      await vi.advanceTimersByTimeAsync(2001);
      expect(closed).toHaveLength(2);
    } finally {await engine.close();vi.useRealTimers();}
  });
});

it('interrupts an active group thread on revocation and discards late completions',async()=>{
  let started!: (signal: AbortSignal) => void;
  let finish!: () => void;
  const ready = new Promise<AbortSignal>(resolve => { started = resolve; });
  const done = new Promise<void>(resolve => { finish = resolve; });
  const {engine,bot,closed,group}=runtime(signal=>{started(signal);return done;});
  try {
    const run=group('working').run();
    const signal=await ready;
    await engine.invalidate(bot);
    expect(signal.aborted).toBe(true);
    finish();
    await expect(run).rejects.toThrow();
    expect(closed).toHaveLength(1);
  } finally {finish();await engine.close();}
});

it('keeps an unavailable inherited route visible and rejects it before delivery',async()=>{
  const {engine,bot,opened}=runtime();
  const g={id:'g',createdAt:1,state:'ready',membershipRevision:1};
  const context={get:()=>({get:()=>'/missing-dsh-bot-scope'})};
  const state={roots:new Map([['g',{agent:{session:{},ctx:context}}]]),members:()=>[{id:'r',enabled:true,bot}]};
  try{
      const route=engine.options(state as never,g as never)[0];
      expect(route).toMatchObject({inherited:true,scope:''});
      expect(engine.approved('','forged')).toBe(false);
      expect(opened).toHaveLength(0);
  }finally{await engine.close();}
});

it.each(['claude-code','opencode'])('inherits %s in separate group threads without task permissions',async product=>{
  const {engine,group,opened,closed}=runtime(undefined,product);
  try {
    const a=group('first'),b=group('second');
    await a.run();await b.run();await a.run();
    expect(opened).toHaveLength(2);
    await expect(a.run(true)).rejects.toThrow();
  } finally {await engine.close();}
  expect(closed).toHaveLength(2);
});

describe('group workspace write protection', () => {
  it.each(['write', 'edit'])('enforces the %s denial in Codex both before and after inspection', async tool => {
    const { engine, options, group, deny, opened, opening } = runtime();
    try {
      expect(options('a').route?.writable).toBe(true);
      opening.mockImplementationOnce(async () => { deny.push(tool); });
      await expect(group('a').run(true)).rejects.toThrow();
      expect(options('a').route?.writable).toBe(false);
      await expect(group('a').run(true)).rejects.toThrow('approval-denied');
      expect(opened).toHaveLength(1);
      await group('a').run();
      expect(opened).toHaveLength(2);
    } finally { await engine.close(); }
  });

  it('keeps the workspace reserved across groups until the writer exits', async () => {
    const { engine, group, wait, opened } = runtime();
    let finish!: (ok: boolean) => void;
    wait.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = group('a').run(true);
    try {
      await vi.waitFor(() => expect(wait).toHaveBeenCalledOnce());
      expect(engine.writing(process.cwd())).toBe(true);
      await expect(group('b').run(true)).rejects.toThrow('conflict');
      expect(opened).toHaveLength(1);
      finish(true);
      await first;
      expect(engine.writing(process.cwd())).toBe(false);
      await group('b').run(true);
      expect(opened).toHaveLength(2);
    } finally { finish?.(true); await first; await engine.close(); }
  });

  it('rechecks failed exits and only unlocks on positive confirmation', async () => {
    const { engine, group, wait, opened } = runtime();
    wait.mockResolvedValueOnce(false).mockRejectedValueOnce(Error('timeout'));
    try {
      await group('a').run(true);
      await expect(group('b').run(true)).rejects.toThrow('recovery-needed');
      expect(opened).toHaveLength(1);
      expect(engine.writing(process.cwd())).toBe(true);
      await Promise.all([engine.recoverWrite(process.cwd()), engine.recoverWrite(process.cwd())]);
      expect(wait).toHaveBeenCalledTimes(3);
      await group('b').run(true);
      expect(opened).toHaveLength(2);
      expect(engine.writing(process.cwd())).toBe(false);
    } finally { await engine.close(); }
  });

  it('distinguishes an ordinary startup error from a child with no confirmed exit', async () => {
    const { engine, group, opening, opened } = runtime();
    opening.mockRejectedValueOnce(Error('preflight')).mockRejectedValueOnce(new OperationError('recovery-needed'));
    try {
      await expect(group('a').run(true)).rejects.toThrow('preflight');
      expect(engine.writing(process.cwd())).toBe(false);
      await expect(group('a').run(true)).rejects.toThrow('recovery-needed');
      expect(engine.writing(process.cwd())).toBe(true);
      await expect(group('b').run(true)).rejects.toThrow('recovery-needed');
      expect(opened).toHaveLength(0);
    } finally { await engine.close(); }
  });
});
