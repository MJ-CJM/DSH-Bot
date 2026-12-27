import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it } from 'vitest';
import { artifactVersion, projectStep, reviewId, reviewDigest, projectVerification, boundInputs, scopedProgress, stepHash, validateSteps } from '../lib/host/groups/task-plan.js';
import { digest } from '../lib/host/common/operations.js';
import { latestSteps, stepSpec, type StepRecord } from '../lib/shared/task-plan.js';
import type { GroupDelivery,GroupTurn } from '../lib/shared/groups.js';

const input=(key:string,after:string[]=[])=>stepSpec.parse({key,to:key,text:`report ${key}`,after,criteria:'evidence'});
const node=(key:string,after:string[]=[]):StepRecord=>({
  key,after,to:key,turnId:'turn',attempt:1,delivery:`work:${key}`,request:`msg-${key}`,
  state:'ready',automatic:false,independent:false,hash:stepHash(input(key,after)),inputs:[],createdAt:1,
});
const t={id:'turn',state:'running'} as GroupTurn;
const receipt=(s:StepRecord)=>({id:s.delivery,memberId:s.to,turnId:'turn',triggerMessageId:s.request,
  requestDigest:digest([s.hash,s.attempt,s.inputs]),childMessageId:'accepted',childSessionId:'child',
  outputSeq:3,outputMessageId:'published',state:'completed'} as GroupDelivery);
const roster=new Set(['layout','logic','build','test']);
it('rejects missing owners, self-dependencies, cycles, undeclared inputs and duplicate steps',()=>{
  for (const list of [[input('layout',['layout'])],[input('layout',['logic']),input('logic',['layout'])],
    [input('build',['layout'])],[input('layout'),input('layout')],[input('unknown')]]) {
    expect(()=>validateSteps([],list,roster)).toThrow();
  }
  expect(()=>validateSteps([],[input('build',['layout','logic']),input('layout'),input('logic')],roster)).not.toThrow();
});
it('rejects colliding outputs, path escapes and fake verifier flags',()=>{
  expect(()=>validateSteps([],[{...input('layout'),file:'../file'}],roster)).toThrow();
  expect(()=>validateSteps([],[{...input('layout'),file:'file'},{...input('logic'),file:'FILE'}],roster)).toThrow();
  expect(()=>stepSpec.parse({...input('layout'),passed:true})).toThrow();
});
it('joins only exact receipts and requires 04 even for a successful delivery',async()=>{
  const s=node('layout'),m=latestSteps([s]);
  await projectStep(s,receipt(s),m,t,'',false,false);
  expect(s.state).toBe('blocked');
  await projectStep(s,receipt(s),m,t,'',false,true);
  expect(s.state).toBe('submitted');
  const version=s.version;
  await projectStep(s,receipt(s),m,t,'',false,true);
  expect(s.version).toBe(version);
  await projectStep(s,{...receipt(s),memberId:'logic'},m,t,'',false,true);
  expect(s.state).toBe('unknown');
  expect(boundInputs(node('test',['layout']),m)).toBeUndefined();
});
it('does not confuse a blocker, withheld answer or missing receipt with success',async()=>{
  for (const patch of [{reasonCode:'member-reported-blocker'},{reasonCode:'export-approval-required'},
    {childMessageId:undefined},{outputMessageId:undefined},{state:'failed' as const}]) {
    const s=node('logic');
    await projectStep(s,{...receipt(s),...patch},latestSteps([s]),t,'',false,true);
    expect(s.state).toBe('blocked');
  }
});
it('requires independent acceptance when specified and refuses removing the gate',async()=>{
  const s={...node('build'),independent:true},m=latestSteps([s]);
  await projectStep(s,receipt(s),m,t,'',false,true);
  expect(s.state).toBe('review');
  expect(boundInputs(node('test',['build']),m)).toBeUndefined();
  expect(()=>validateSteps([s],[{...input('build'),replaces:1,text:'changed'}],roster)).toThrow();
});
it('limits repairs, requires the current attempt and prevents changing a live dependency',()=>{
  const s=node('layout'),next={...input('layout'),replaces:1,text:'new evidence'};
  expect(()=>validateSteps([s],[next],roster)).not.toThrow();
  expect(()=>validateSteps([s],[{...next,replaces:2}],roster)).toThrow();
  expect(()=>validateSteps([{...s,attempt:3}],[{...next,replaces:3}],roster)).toThrow();
  expect(()=>validateSteps([s,{...node('build',['layout']),state:'running'}],[next],roster)).toThrow();
  expect(()=>validateSteps([{...s,state:'unknown'}],[next],roster)).toThrow();
});
it('detects changed files and invalidates downstream versions without changing siblings',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'c01-'));
  try {
    await writeFile(join(dir,'input'),'v1');
    await symlink(join(dir,'input'),join(dir,'alias'));
    await expect(artifactVersion(dir,'alias')).rejects.toThrow();
    const a={...node('layout'),file:'input'},b=node('logic'),c=node('build',['layout']);
    const m=latestSteps([a,b,c]);
    await projectStep(a,receipt(a),m,t,dir,false,true);
    await projectStep(b,receipt(b),m,t,dir,false,true);
    c.inputs=boundInputs(c,m)??[];
    expect(c.inputs).toHaveLength(1);
    await projectStep(c,receipt(c),m,t,dir,false,true);
    expect(c.state).toBe('submitted');
    await writeFile(join(dir,'input'),'v2');
    await projectStep(a,receipt(a),m,t,dir,false,true);
    await projectStep(c,receipt(c),m,t,dir,false,true);
    expect([a.state,b.state,c.state]).toEqual(['stale','submitted','stale']);
  } finally {await rm(dir,{recursive:true,force:true});}
});
it('limits a member to own work and immediate dependencies',()=>{
  const p={latest:latestSteps([{...node('layout'),file:'layout.txt'},node('logic'),node('build',['layout']),node('test',['build'])])} as Parameters<typeof scopedProgress>[0];
  expect(scopedProgress(p,'build',false).map(x=>x.key)).toEqual(['layout','build']);
  expect(scopedProgress(p,'test',false).map(x=>x.key)).toEqual(['build','test']);
  expect(scopedProgress(p,'none',false)).toEqual([]);
  expect(scopedProgress(p,'lead',true)).toHaveLength(4);
  expect(scopedProgress(p,'lead',true)[0]?.file).toBe('layout.txt');
  expect(scopedProgress(p,'build',false)[0]).not.toHaveProperty('file');
});

it('never accepts an unbound, self-authored, stale, or unapproved review',async()=>{
  for (const reviewer of [undefined,'build','other']) {
    expect(()=>validateSteps([],[{...input('build'),independent:true,reviewer}],roster)).toThrow();
  }
  const s:StepRecord={...node('build'),independent:true,reviewer:'test'};
  const worker={...receipt(s),bot:{botId:'build',botCreatedAt:1}};
  await projectStep(s,worker,latestSteps([s]),t,'',false,true);
  if (!s.version) throw new Error('Missing version');
  s.verification={version:s.version,delivery:reviewId(s)};
  const review:GroupDelivery={...worker,bot:{botId:'test',botCreatedAt:2},id:reviewId(s),memberId:'test',
    requestDigest:reviewDigest(s),childSessionId:'reviewer',outputMessageId:'review',reviewVerdict:'pass'};
  for(const patch of [{memberId:'build'},{bot:worker.bot},{requestDigest:'old'},{childSessionId:'child'},{state:'failed' as const},
      {outputMessageId:'published'},{reviewVerdict:undefined},{outputSeq:undefined}]) {
    const candidate={...s};
    projectVerification(candidate,worker,{...review,...patch},t,true);
    expect(candidate.state).not.toBe('submitted');
  }
  const stale={...s,version:'0'.repeat(64)};
  projectVerification(stale,worker,review,t,true);
  expect(stale.state).toBe('unknown');
  const denied={...s};
  projectVerification(denied,worker,review,t,false);
  expect(denied.state).toBe('blocked');
  projectVerification(s,worker,review,t,true);
  expect(s.state).toBe('submitted');
});

it('rejects an unreachable repair and permits a replacement with its retest',()=>{
  const old = {...node('build'),state:'submitted' as const};
  const failed = {...node('test',['build']),state:'blocked' as const,reason:'member-reported-blocker'};
  const history = [old,failed];
  expect(()=>validateSteps(history,[input('logic',['test'])],roster)).toThrow('blocked step');
  expect(()=>validateSteps(history,[{...input('build'),replaces:1,text:'Fix edge case'},
    {...input('test',['build']),replaces:1,text:'Rerun unchanged suite'}],roster)).not.toThrow();
});
