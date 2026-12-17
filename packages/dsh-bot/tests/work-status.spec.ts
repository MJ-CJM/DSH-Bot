import { expect, test, vi } from 'vitest';
import { modelLabel, resolveWork, workSummary } from '../src/shared/work-status.js';
import { reportCounts, workStatus } from '../src/host/work-status.js';

const bots=[{name:'研究员',id:'researcher',createdAt:5}];
const bot={botId:'researcher',botCreatedAt:5};
test.each([
  ['帮我问下研究员用的是什么模型？','runtime'],['研究员现在在忙什么？','progress'],
  ['研究员现在有哪些后台任务？','tasks'],['查一下研究员的工作进度','progress'],
  ['what model is researcher using?','runtime'],
])('local lookup %s', (text,topic)=>expect(resolveWork(text,bots)).toEqual({topic,bot}));
test('ambiguous targets, active reports and unrelated instructions are not local queries',()=>{
  expect(resolveWork('研究员在忙吗？',[...bots,{name:'研究员',createdAt:3,id:'other'}])).toBeUndefined();
  expect(resolveWork('请让研究员主动汇报工作进度',bots)).toBeUndefined();
  expect(resolveWork('请问研究员的工作进度，然后删除文件',bots)).toBeUndefined();
  expect(resolveWork('团队工作概览',bots)).toEqual({topic:'team-overview'});
  expect(modelLabel('acct@example.org')).toBeUndefined();
  expect(modelLabel('/home/private')).toBeUndefined();
});
function fixture(){
  const main='research-main';
  const session={header:{createdAt:1},requestHeader:()=>({config:{model:'last'}})};
  const child={status:'running',session:{...session,header:{parentSession:main,createdAt:3}}};
  const agents={get:(id:string)=>id===main?{status:'running',inbox:{nextTurn:[],nextStep:[]}}:child};
  const services={
    agents,sessions:{get:()=>session},sessionProjections:{stateOf:(_:unknown,key:string)=>key==='modelSelection'?{pending:{model:'selected'}}:undefined},
    jobs:{list:vi.fn(()=>[{owner:main,status:'running',label:'PRIVATE'},{owner:'other',status:'running'},
      {owner:main,status:'running',finishedAt:1}])},
    subagents:{listChildren:async()=>['group-child','private-child'].map(id=>({id,createdAt:3,mode:'one-shot'}))},
    dshBotGroups:{workSnapshot:(_:unknown,children:Set<string>)=>{children.add('group-child');return [{kind:'group',state:'running',title:'PRIVATE'}];}},
  };
  const ctx={get:(key:keyof typeof services)=>services[key],subagents:services.subagents};
  const registry={config:{externalDispatch:{enabled:false}},botSnapshot:(_:string,at:number)=>at===5?bots[0]:undefined,
    mainSessions:{boundSessionId:()=>main,isBoundLiveMain:()=>true}};
  return {services,registry, read:(topic:'runtime'|'progress',key=bot)=>workStatus(ctx as never,registry as never,{topic,bot:key})};
}
test('model lookup never calls job services, distinguishes selected and used, rejects recreated Bot',async()=>{
  const f=fixture();
  expect(await f.read('runtime')).toMatchObject([{selected:'selected',last:'last',items:[]}]);
  expect(f.services.jobs.list).not.toHaveBeenCalled();
  await expect(f.read('runtime',{...bot,botCreatedAt:4})).rejects.toThrow();
});
test('isolates background jobs and removes duplicate child, only counts can go in reports',async()=>{
  const f=fixture();
  const row=workSummary.parse((await f.read('progress'))[0]);
  expect(row.items.map(i=>i.kind)).toEqual(['group','chat','background','background']);
  expect(reportCounts(row)).toEqual({partial:false,counts:{group:{running:1},chat:{running:1},background:{running:2}}});
  expect(JSON.stringify(reportCounts(row))).not.toContain('PRIVATE');
  f.services.jobs.list.mockImplementation(()=>{throw Error('unavailable');});
  expect(await f.read('progress')).toMatchObject([{partial:true}]);
});
