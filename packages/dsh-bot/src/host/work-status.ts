import type { Context } from '@deepseek-ai/cordis';
import { SessionId } from '@deepseek-ai/dsh-session';
import { sameBot,type BotKey } from '../shared/identity.js';
import { engineName } from '../shared/external-dispatch.js';
import { workQuery, type WorkItem, type WorkQuery, type WorkSummary } from '../shared/work-status.js';
import { workProgress } from '../shared/proactive/work-progress.js';
import type { DshBotRegistry } from './registry.js';
import { botPreference } from './external-dispatch/peer.js';
import { dispatchServices } from './external-dispatch/tool.js';
import { OperationError, need } from './common/operations.js';
import { modelLabel } from '../shared/work-status.js';

/** No provider probes, session restoration, message bodies or directory/account fields. */
export function workRuntime(ctx:Context, registry:DshBotRegistry, bot:BotKey, details=false) {
  const record=need(registry.botSnapshot(bot.botId,bot.botCreatedAt));
  const main=registry.mainSessions?.boundSessionId(bot.botId,bot.botCreatedAt);
  const session=main?ctx.get('sessions')?.get(SessionId(main)):undefined;
  const choice=botPreference(registry,bot);
  const agent=main?ctx.get('agents')?.get(SessionId(main)):undefined;
  if(agent && !registry.mainSessions?.isBoundLiveMain(bot.botId,bot.botCreatedAt,agent))throw new OperationError('conflict');
  const out:WorkSummary={bot,name:record.name,main,at:Date.now(),items:[],engine:choice?engineName(choice):'DSH',partial:false};
  const children=new Set<string>();
  if(!choice){
    const pending=session && ctx.get('sessionProjections')?.stateOf(session,'modelSelection')?.pending;
    const last=session?.requestHeader()?.config;
    out.selected=modelLabel((pending??record.model??ctx.get('agentDefaultModel')?.currentSelection())?.model);
    out.last=modelLabel(last?.model);
  }
  if(registry.config.externalDispatch?.enabled){
    const dispatch=dispatchServices.get(registry.config);
    if(!dispatch)out.partial=true;
    else {
      const snap=dispatch.workSnapshot(bot,main,choice?.id,details);
      if(choice){
        out.selected=modelLabel(snap.selected);
        out.last=modelLabel(snap.last);
        out.lastAt=snap.lastAt;
      }
      out.items.push(...snap.items);
      for(const id of snap.children)children.add(id);
    }
  }else if(choice)out.partial=true;
  return {out,children,agent,session};
}

function safeRead(out:WorkSummary,fn:()=>void){
  try{ fn(); }catch{out.partial=true;}
}
async function workFor(ctx:Context, registry:DshBotRegistry, bot:BotKey,details:boolean){
  const {out,agent,session,children}=workRuntime(ctx,registry,bot,details);
  if(!details)return out;
  safeRead(out,()=>{
    const groups=ctx.get('dshBotGroups');
    if(groups)out.items.push(...groups.workSnapshot(bot,children));
    else out.partial=true;
    if(registry.supergroup)out.items.push(...registry.supergroup.workSnapshot(bot,children));
  });
  if(!out.main){out.partial=true;return out;}
  const main=SessionId(out.main);
  if(!session || !agent)out.partial=true;
  if(session && agent){
    safeRead(out,()=>{
      const projection=ctx.get('sessionProjections')?.stateOf(session,'dshBotRoutineOutcomes');
      const latest=projection?.records.at(-1);
      const scheduled=latest?.state==='processing' && projection?.open===latest.turn;
      const pending=agent.inbox.nextTurn.length || agent.inbox.nextStep.length;
      if(agent.status==='running'||pending)out.items.push({kind:scheduled?'schedule':'chat',engine:'DSH',
        session:main,state:agent.status==='running'?'running':'queued',at:scheduled?latest.at:undefined,
        model:session.requestHeader()?.config.model});
      if(latest && !scheduled)out.items.push({kind:'schedule',engine:'DSH',session:main,at:latest.at,
        state:latest.state==='responded'?'replied':latest.state==='stopped'?'stopped':latest.state==='failed'?'failed':'unknown'});
    });
  }
  safeRead(out,()=>{
    const jobs=ctx.get('jobs');
    if(!jobs){out.partial=true;return;}
    for(const job of jobs.list(main)){
      if(job.owner!==main || job.finishedAt!==undefined || (job.status!=='running' && job.status!=='stopping'))continue;
      out.items.push({kind:'background',session:main,state:job.status,at:job.startedAt});
    }
  });
  safeRead(out,()=>{
    if(!registry.memoryKernel || !session)return;
    for(const [id,r] of registry.memoryKernel.domain.table('workspace_children').entries()){
      if(!sameBot(r.owner,bot)||r.parentId!==main||r.parentCreatedAt!==session.header.createdAt||children.has(id))continue;
      const child=ctx.get('agents')?.get(SessionId(id));
      if(child?.status==='running' && child.session.header.parentSession===main && child.session.header.createdAt===r.childCreatedAt){
        children.add(id);
        out.items.push({kind:'background',session:id,state:'running',at:r.childCreatedAt,model:child.session.requestHeader()?.config.model});
      }
    }
  });
  if(session && agent && typeof ctx.get('subagents')?.listChildren==='function'){
    try {
      const catalog=await ctx.subagents.listChildren(main,AbortSignal.timeout(1500));
      for(const row of catalog){
        if(children.has(row.id)||!['one-shot','continuable'].includes(row.mode))continue;
        const child=ctx.get('agents')?.get(row.id);
        if(child?.status!=='running'||child.session.header.parentSession!==main||
          child.session.header.createdAt!==row.createdAt)continue;
        children.add(row.id);
        out.items.push({kind:'background',session:row.id,state:'running',at:row.createdAt,model:child.session.requestHeader()?.config.model});
      }
    } catch {out.partial=true;}
  }
  return out;
}

/** For the authenticated owner's local UI only. Never reuse as model/tool context. */
export async function workStatus(ctx:Context,registry:DshBotRegistry,input:WorkQuery){
  const query=workQuery.parse(input);
  const kernel=registry.memoryKernel;
  const epoch=kernel?.epoch,policy=kernel?.policyRevision;
  const guard=()=>{
    if(kernel!==registry.memoryKernel||kernel?.blocked||epoch!==kernel?.epoch||policy!==kernel?.policyRevision)throw new OperationError('conflict');
    kernel?.assertOwnership();kernel?.assertReadable();
  };
  guard();
  const targets=query.topic==='team-overview'?registry.directorySnapshot().map(row=>{
    const item=need(registry.botSnapshot(row.id));
    return {botId:item.id,botCreatedAt:item.createdAt};
  }):[need(query.bot)];
  let works:Awaited<ReturnType<NonNullable<ReturnType<typeof proactive>>['workList']>>=[];
  function proactive(){return ctx.get('dshBotProactive');}
  let partial=false;
  if(query.topic!=='runtime'){
    try{works=await proactive()?.workList(query.bot)??[];}catch{partial=true;}
  }
  guard();
  const rows=await Promise.all(targets.map(async bot=>{
    const out=await workFor(ctx,registry,bot,query.topic!=='runtime');
    out.partial ||= partial;
    const seen=new Set<string>();
    for(const work of works){
      if(!sameBot(work.target.bot,bot)||seen.has(work.ticketId)||work.groupReview)continue;
      seen.add(work.ticketId);
      const p=workProgress(work);
      if(p.reason==='settled'||p.reason==='expired')continue;
      out.items.push({kind:'ticket',state:p.reason==='review'?'review':p.reason==='unknown'?'unknown':
        work.state==='sent'?'running':'queued',session:out.main});
    }
    for(const i of out.items) i.model=modelLabel(i.model);
    return out;
  }));
  guard();
  for(const row of rows) {
    need(registry.botSnapshot(row.bot.botId,row.bot.botCreatedAt));
    if(row.main!==registry.mainSessions?.boundSessionId(row.bot.botId,row.bot.botCreatedAt)) throw new OperationError('conflict');
  }
  return rows;
}

// Only an explicit report may carry counts to the recipient's isolated answer.
export function reportCounts(row:WorkSummary){
  const counts:Partial<Record<WorkItem['kind'],Partial<Record<WorkItem['state'],number>>>>={};
  for(const {kind,state} of row.items){
    if(kind==='peer'||['replied','failed','stopped'].includes(state))continue;
    counts[kind]??={};
    const values=counts[kind];
    values[state]=(values[state]??0)+1;
  }
  return {partial:row.partial,counts};
}
