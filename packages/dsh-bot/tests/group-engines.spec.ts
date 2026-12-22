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
  const createEngine = () => new GroupEngines(ctx as never,bots as never,providers as never,()=>false,open as never);
  const engine = createEngine();
  const access = new Map<string, unknown>();
  const events: { type: string; seq: number }[] = [];
  const member = {id:'r',enabled:true,bot};
  function options(id:string) {
    const g = {id,createdAt:1,state:'ready',membershipRevision:1,archived:false};
    const state = { roots: new Map([[id, { agent: { session: { snapshotEvents: () => events }, ctx } }]]),
      table: () => ({ get: (k: string) => access.get(k), put: (k: string, v: unknown) => access.set(k, v) }),
      changed: vi.fn(), members: () => [member], record: () => g, startup: new AbortController() };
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
  async function inspect() {
    const { state, g, route } = options('a');
    if (!route?.scope) throw Error('unavailable');
    inspecting = true;
    try {
      const { proof } = await engine.inspect(state as never, g as never, route.scope);
      return { state: state as unknown as Parameters<GroupEngines['options']>[0],
        g: g as unknown as Parameters<GroupEngines['options']>[1], scope: route.scope, proof };
    } finally { inspecting = false; }
  }
  async function remember(write = true) {
    const { state, g, proof } = await inspect();
    const first = { memberId: 'r', scope: proof, once: false, write, instructions: true };
    const permission = await engine.remember(state, g, first);
    return { state, g, permission, first };
  }
  return {engine,group,options,opened,closed,bot,deny,wait,opening,selection,codex,createEngine,remember,events,inspect};
}

it.each([true, false])('changes a saved grant to page access without submitting a message (write=%s)', async write => {
  const { engine, createEngine, inspect, bot, opened } = runtime();
  const restarted = createEngine();
  try {
    const { state, g, scope, proof } = await inspect();
    const input = { scope, proof, write: true, instructions: true, remember: true };
    const saved = await engine.setAccess(state, g, input);
    expect(saved.scope).not.toBe(scope);
    expect(engine.options(state, g)[0]?.access).toEqual({ write: true, instructions: true, proof: saved.proof });
    expect(restarted.options(state, g)[0]?.access?.write).toBe(true);
    await expect(engine.setAccess(state, g, input)).rejects.toThrow('dispatch-scope');
    await expect(engine.setAccess(state, g, { ...input, ...saved })).rejects.toThrow('approval-denied');
    const fresh = await inspect();
    const page = await engine.setAccess(state, g, {
      scope: fresh.scope, proof: fresh.proof, write, instructions: false, remember: false,
    });
    expect(page.scope).not.toBe(saved.scope);
    expect(opened).toHaveLength(0);
    expect(engine.options(state, g)[0]?.access).toBeUndefined();
    expect(restarted.options(state, g)[0]?.access).toBeUndefined();
    await expect(engine.setAccess(state, g, { ...input, ...page })).rejects.toThrow('approval-denied');
    const send = (runtime: GroupEngines, scope: string, edit: boolean, instructions = false) =>
      runtime.run(state, g, bot, { memberId: 'r', scope, once: false, write: edit, instructions },
        'child', 'test', state.startup.signal, async () => true);
    await expect(send(engine, saved.proof, true, true)).rejects.toThrow('approval-denied');
    await expect(send(restarted, page.proof, false)).rejects.toThrow('approval-denied');
    await expect(send(engine, page.proof, false, true)).rejects.toThrow('approval-denied');
    if (write) await send(engine, page.proof, true);
    await expect(send(engine, page.proof, true)).rejects.toThrow('approval-denied');
    await send(engine, page.proof, false);
    expect(opened).toHaveLength(write ? 2 : 1);
  } finally { await engine.close(); await restarted.close(); }
});

it.each(['settings', 'send'] as const)('revokes page-only access from %s while a writer is active', async origin => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const { engine, inspect, bot, opened } = runtime(async signal => {
    started();
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  try {
    const { state, g, scope, proof } = await inspect();
    const page = origin === 'settings' ? await engine.setAccess(state, g, {
      scope, proof, write: true, instructions: false, remember: false,
    }) : { scope, proof };
    const send = (write: boolean) => engine.run(state, g, bot,
      { memberId: 'r', scope: page.proof, write, once: false, instructions: false },
      'child', 'test', state.startup.signal, async () => true);
    const done = Promise.allSettled([send(true), send(false)]);
    await ready;
    await engine.revoke(state, g, page.scope);
    expect(engine.options(state, g)[0]?.scope).not.toBe(page.scope);
    expect((await done).map(r => r.status)).toEqual(['rejected', 'rejected']);
    await expect(send(false)).rejects.toThrow('approval-denied');
    await expect(engine.revoke(state, g, page.scope)).rejects.toThrow('dispatch-scope');
    expect(opened).toHaveLength(1);
  } finally { await engine.close(); }
});

it('rejects changed accounts, blocked writes, wrong groups and non-Codex routes before saving', async () => {
  const { engine, inspect, selection, deny, options } = runtime();
  const other = runtime(undefined, 'antigravity');
  try {
    const { state, g, scope, proof } = await inspect();
    const input = { scope, proof, write: true, instructions: true, remember: true };
    const foreign = options('b');
    await expect(engine.setAccess(foreign.state as never, foreign.g as never, input)).rejects.toThrow('dispatch-scope');
    await expect(engine.setAccess(state, g, { ...input, proof: '0'.repeat(64) })).rejects.toThrow('approval-denied');
    const account = selection.account;
    selection.account = 'another';
    await expect(engine.setAccess(state, g, input)).rejects.toThrow('dispatch-scope');
    selection.account = account;
    deny.push('write');
    const limited = await inspect();
    await expect(engine.setAccess(state, g, { ...input, scope: limited.scope, proof: limited.proof })).rejects.toThrow('approval-denied');
    const external = await other.inspect();
    await expect(other.engine.setAccess(external.state, external.g, {
      ...input, scope: external.scope, proof: external.proof, write: false,
    })).rejects.toThrow('approval-denied');
    expect(engine.options(state, g)[0]?.access).toBeUndefined();
  } finally { await engine.close(); await other.engine.close(); }
});

it.each([false, true])('restores an exact saved Codex grant after restart (write=%s) and rotates proofs on revoke', async write => {
  const { engine, createEngine, remember, bot, opened } = runtime();
  const restarted = createEngine();
  try {
    const { state, g, permission, first } = await remember(write);
    const send = (p: typeof permission) => restarted.run(state, g, bot, p, 'child', 'test', state.startup.signal, async () => true);
    const route = restarted.options(state, g)[0];
    if (!route?.access) throw Error('grant missing');
    expect(route.access).toMatchObject({ write, instructions: true });
    expect(route.access.proof).not.toBe(permission.scope);
    const fresh = { ...permission, scope: route.access.proof };
    for (const invalid of [permission, first, { ...fresh, instructions: false }, ...(!write ? [{ ...fresh, write: true }] : [])]) {
      await expect(send(invalid)).rejects.toThrow('approval-denied');
    }
    expect(opened).toHaveLength(0);
    await send(fresh);
    expect(opened).toHaveLength(1);
    await expect(restarted.remember(state, g, fresh)).rejects.toThrow('approval-denied');
    await restarted.revoke(state, g, route.scope);
    expect(restarted.options(state, g)[0]?.access).toBeUndefined();
    await expect(send(fresh)).rejects.toThrow('approval-denied');
    await expect(engine.run(state, g, bot, first, 'child', 'test', state.startup.signal, async () => true)).rejects.toThrow('approval-denied');
    await expect(restarted.revoke(state, g, route.scope)).rejects.toThrow('dispatch-scope');
    expect(opened).toHaveLength(1);
  } finally { await engine.close(); await restarted.close(); }
});

it('invalidates remembered access on membership, account, directory and policy changes', async () => {
  const { engine, options, remember, selection, deny, events } = runtime();
  try {
    const { state, g } = await remember();
    const current = () => engine.options(state, g)[0]?.access;
    expect(current()?.write).toBe(true);
    expect(options('b').route?.access).toBeUndefined();
    expect(engine.options(state, { ...g, membershipRevision: 2 })[0]?.access).toBeUndefined();
    const account = selection.account;
    selection.account = 'other';
    expect(current()).toBeUndefined();
    selection.account = account;
    deny.push('edit');
    expect(current()).toBeUndefined();
    deny.pop();
    events.push({ type: 'working-directory/change', seq: 8 });
    expect(current()).toBeUndefined();
    events.pop();
    expect(current()?.write).toBe(true);
    events.push({ type: 'sandbox/mode', seq: 9 });
    expect(current()).toBeUndefined();
    events.pop();
    events.push({ type: 'approval/policy', seq: 10 });
    expect(current()).toBeUndefined();
  } finally { await engine.close(); }
});

it('interrupts an active saved writer and blocks its queued successor on revoke', async () => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const { engine, remember, bot, opened } = runtime(async signal => {
    started();
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  });
  try {
    const { state, g, permission } = await remember();
    const publish = vi.fn(async () => true);
    const send = () => engine.run(state, g, bot, permission, 'child', 'test', state.startup.signal, publish);
    const done = Promise.allSettled([send(), send()]);
    await ready;
    await engine.revoke(state, g, engine.options(state, g)[0]?.scope ?? '');
    expect((await done).map(r => r.status)).toEqual(['rejected', 'rejected']);
    expect(opened).toHaveLength(1);
    expect(publish).not.toHaveBeenCalled();
  } finally { await engine.close(); }
});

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

it.each([true, false])('requires separate group settings to renew a local Codex selection after a Host upgrade (remember=%s)', async remember => {
  const { engine, createEngine, inspect, options, bot, codex, remember: save, selection, deny } = runtime();
  const restarted = createEngine();
  try {
    const old = await save();
    codex.generation = 'two';
    codex.previousHostFingerprint = 'one';
    const { state, g, scope, proof } = await inspect();
    const route = () => engine.options(state, g)[0];
    expect(route()).toMatchObject({ writable: false, hostReview: { writable: true } });
    expect(route()?.rememberable).toBeUndefined();
    expect(route()?.access).toBeUndefined();
    const send = (token: string) => engine.run(state, g, bot, { ...old.permission, scope: token },
      'child', 'test', state.startup.signal, async () => true);
    await expect(send(old.permission.scope)).rejects.toThrow('approval-denied');
    await expect(send(proof)).rejects.toThrow('approval-denied');
    await expect(engine.remember(state, g, { ...old.permission, scope: proof })).rejects.toThrow('approval-denied');
    const input = { scope, proof, write: false, instructions: true, remember };
    await expect(engine.setAccess(state, g, { ...input, proof: old.permission.scope })).rejects.toThrow('approval-denied');
    const read = await engine.setAccess(state, g, input);
    expect(read.scope).not.toBe(scope);
    expect(route()?.hostReview).toBeUndefined();
    expect(route()).toMatchObject({ writable: true, rememberable: true });
    await expect(send(read.proof)).rejects.toThrow('approval-denied');
    await expect(send(proof)).rejects.toThrow('approval-denied');
    const fresh = await inspect();
    const write = await engine.setAccess(state, g, { ...input, scope: fresh.scope, proof: fresh.proof, write: true });
    expect(write.scope).not.toBe(read.scope);
    expect(selection.fingerprint).toBe('one');
    expect(options('b').route).toMatchObject({ writable: false, hostReview: { writable: true } });
    const restored = restarted.options(state, g)[0];
    expect(restored?.writable).toBe(remember);
    expect(restored?.access?.write).toBe(remember ? true : undefined);
    await send(write.proof);
    if (!remember) await expect(send(write.proof)).rejects.toThrow('approval-denied');
    await engine.revoke(state, g, write.scope);
    expect(route()).toMatchObject({ writable: false, hostReview: { writable: true } });
    expect(restarted.options(state, g)[0]?.writable).toBe(false);
    await expect(send(write.proof)).rejects.toThrow('approval-denied');
    deny.push('write');
    const limited = await inspect();
    expect(route()?.hostReview?.writable).toBe(false);
    await expect(engine.setAccess(state, g, { ...input, scope: limited.scope, proof: limited.proof, write: true }))
      .rejects.toThrow('approval-denied');
  } finally { await engine.close(); await restarted.close(); }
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
