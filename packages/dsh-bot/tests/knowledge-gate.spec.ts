import { expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { bindings } from '../lib/host/data-flow/agent-binding.js';
import { vault, vaultName } from '../lib/host/owned-skills/vault.js';
import { authorized, decide, digest, inspect, question, searchSkills } from '../lib/host/owned-skills/check.js';
const empty=async()=>[];
const hit=async()=>[{key:'x',label:'S1',version:digest('verified'),text:'relevant'}];
const check=(id='actor-generation/turn/delivery/query/epoch')=>inspect(id,'d','input',hit,empty,()=>true);
const busy=()=>Promise.reject(Object.assign(new Error('Temporary'),{code:'EBUSY'}));
it('does both searches for an empty store and never trusts a persisted receipt',async()=>{
  const a=vi.fn(empty),b=vi.fn(empty);
  const proof=await inspect('owner','delivery','input',a,b,()=>true);
  expect(a).toHaveBeenCalledOnce();expect(b).toHaveBeenCalledOnce();
  expect(authorized(proof,'owner')).toBe(true);
  expect(authorized(undefined,'owner')).toBe(false);
  expect(authorized(structuredClone(proof),'owner')).toBe(false);
  expect(authorized(proof,'other')).toBe(false);
});
it('requires a live decision with a successful load or explicit skip',async()=>{
  const p=await check();
  expect(authorized(p,p.binding)).toBe(false);
  const request={ticket:p.receipt.id,use:['S1']};
  await expect(decide(p,p.binding,{...request,use:[]},async()=>'')).rejects.toThrow();
  await expect(decide(p,p.binding,{...request,use:['M2']},async()=>'')).rejects.toThrow();
  await expect(decide(p,p.binding,request,async()=>'changed')).rejects.toThrow();
  await expect(decide(p,p.binding,{...request,loaded:true},async()=>'verified')).rejects.toThrow();
  const {next}=await decide(p,p.binding,request,async()=>'verified');
  expect(next.receipt.loaded).toBe(1);
  expect(authorized(next,next.binding)).toBe(true);
  await expect(decide(p,p.binding,request,async()=>'verified')).rejects.toThrow();
  for(const key of ['task','owner','epoch','input','delivery'])expect(authorized(next,key)).toBe(false);
});
it('holds the next batch even if the previous batch passed',async()=>{
  const a=await check('A'),b=await check('B');
  const use={ticket:a.receipt.id,use:[],skipReason:'scope'};
  const load=vi.fn(async()=>'');
  await expect(decide(b,'B',use,load)).rejects.toThrow();
  await expect(decide(a,'B',use,load)).rejects.toThrow();
  const {next}=await decide(a,'A',use,load);
  expect(next.receipt).toMatchObject({skipped:1,adopted:0,reason:'scope'});
  expect(load).not.toHaveBeenCalled();
});
it('retries only the affected service and fails closed on combined outage or authority loss',async()=>{
  const skills=vi.fn(empty),memory=vi.fn(busy);
  const p=await inspect('b','d','input',skills,memory,()=>true);
  expect(p.receipt.degraded).toBe('memory');
  expect(skills).toHaveBeenCalledOnce();expect(memory).toHaveBeenCalledTimes(2);
  await expect(inspect('b','d','input',busy,busy,()=>true)).rejects.toThrow();
  await expect(inspect('b','d','input',empty,empty,()=>false)).rejects.toThrow();
  let live=true;
  await expect(inspect('b','d','input',async()=>{live=false;return [];},empty,()=>live)).rejects.toThrow();
});
it('uses the current question, without old group dialogue or the participant directory',()=>{
  expect(question('Target: example\n{"earlierContentOmitted":false,"question":"current","history":["other"]}')).toBe('current');
});
it('retrieves a rare verified skill and blocks a forged signature instead of reporting zero hits',async()=>{
  const dataDir=await mkdtemp(join(tmpdir(),'gate04-'));
  const owner={botId:'tester',botCreatedAt:42};
  const config={dataDir,selfSkillBotIds:['tester']};
  const agent={session:{id:'isolated'}} as unknown as Agent;
  bindings.set(agent,owner);
  try {
    const store=vault(config,owner);
    const search=searchSkills(config,owner,'RareWidget');
    expect(await search()).toHaveLength(0);
    const id=await store.draft(agent,{name:'rare-widget',description:'RareWidget',content:'verified'},'test');
    expect(await search()).toHaveLength(0);
    await store.activate('rare-widget',id,'offline');
    expect((await search())[0]?.key).toBe('rare-widget');
    const path=join(dataDir,vaultName,'tester','42','rare-widget.active');
    const signed=JSON.parse(await readFile(path,'utf8'));
    await writeFile(path,JSON.stringify({...signed,mac:'invalid'}));
    await expect(search()).rejects.toThrow('Invalid Skill signature');
  } finally {bindings.delete(agent);await rm(dataDir,{recursive:true,force:true});}
});
