import type { Context } from '@deepseek-ai/cordis';
import type { PropsLocale,PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface';
import { useEffect,useState,useSyncExternalStore } from 'react';
import { resolveWork,workIntent,type WorkQuery,type WorkSummary } from '../shared/work-status.js';
import type { BotCatalog } from './state.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/work-status.module.css?inline';
import styles from './styles/work-status.module.css';

export interface WorkActions {
  read(q:WorkQuery):Promise<WorkSummary[]>;
  open(id:string):Promise<void>;
  draft(session:string,body:string):boolean;
  watch(listener:()=>Promise<void>):()=>void;
}
type Locale=PropsLocale<'dsh-bot'>;
export function useWorkStatus(actions?:WorkActions,query?:WorkQuery,live=false){
  const [version,bump]=useState(0);
  const key=query && JSON.stringify({query,version});
  const [response,set]=useState<{key:string;rows?:WorkSummary[]}>();
  useEffect(()=>{
    if(!actions||!key)return;
    let valid=true,reading=false;
    const load=async()=>{
      if(reading)return;
      reading=true;
      try{
        const rows=await actions.read(JSON.parse(key).query);
        if(valid)set({key,rows});
      }catch{if(valid)set({key});}finally{reading=false;}
    };
    void load();
    const off=live?actions.watch(load):undefined;
    return ()=>{valid=false;off?.();};
  },[key,actions,live]);
  return {rows:response?.key===key?response?.rows:undefined,failed:!!response&&response.key===key&&!response.rows,
    refresh:()=>bump(n=>n+1)};
}
export function workLabel(row:WorkSummary,t:Locale['t']){
  const active=row.items.filter(i=>['running','stopping'].includes(i.state));
  const queued=row.items.filter(i=>i.state==='queued').length;
  const waiting=row.items.filter(i=>['input','approval','review'].includes(i.state));
  if(queued)return t('workStatus.queuedCount',{running:active.length,queued,waiting:waiting.length});
  if(active.length||waiting.length)return t('workStatus.count',{running:active.length,waiting:waiting.length});
  return t(row.partial||row.items.some(i=>i.state==='unknown')?'workStatus.partial':'workStatus.idle');
}
export function WorkCard({actions,query,session,t,live,close}:Locale&{
  actions:WorkActions;query:WorkQuery;session?:string;live?:boolean;close?():void;
}){
  useStyleSheet('bot-work-status',css);
  const {rows,failed,refresh}=useWorkStatus(actions,query,live);
  const [error,setError]=useState(false);
  const [draft,setDraft]=useState(false);
  const team=query.topic==='team-overview';
  return <section className={styles.card} data-bot-work-status="">
    <header><strong>{t(team?'workStatus.team':'workStatus.heading')}</strong>
      {rows?.[0] && <small>{t('workStatus.updated',{time:new Date(rows[0].at).toLocaleTimeString()})}</small>}
      <button type="button" onClick={()=>{refresh();setError(false);}}>{t('workStatus.refresh')}</button>
      {close&&<button type="button" onClick={close}>{t('workStatus.close')}</button>}
    </header>
    {(!rows||error||draft)&&<span role="status">{t(draft?'workStatus.manual':failed||error?'workStatus.unavailable':'bots.loading')}</span>}
    {rows?.map(r=><article key={JSON.stringify(r.bot)}>
      <div><b>{r.name}</b> · {r.engine}{r.selected?` · ${r.selected}`:''}</div>
      {!team && <small>{t('workStatus.selected')} {r.selected??t('workStatus.unreported')} · {t('workStatus.last')} {r.last??t('workStatus.unreported')}
        {r.lastAt?` · ${new Date(r.lastAt).toLocaleString()}`:''}</small>}
      {query.topic!=='runtime' && <div>{workLabel(r,t)}</div>}
      {r.items.map((i,n)=><div className={styles.item} key={JSON.stringify([i.kind,i.session,i.at,n])}>
        <span>{t(`workStatus.kind.${i.kind}`)}{i.title?` · ${i.title}`:''}
          <small>{[i.engine,i.model,i.phase&&t(`workStatus.phase.${i.phase}`),i.at&&new Date(i.at).toLocaleTimeString()].filter(Boolean).join(' · ')}</small>
        </span>
        <span>{t(`workStatus.state.${i.state}`)}</span>
        {i.session&&<button type="button" title={t('workStatus.open')} onClick={()=>void actions.open(i.session ?? "").catch(()=>setError(true))}>↗</button>}
      </div>)}
      {r.partial&&r.items.length>0&&<small>{t('workStatus.partial')}</small>}
      {r.main&&r.main!==session&&!live&&<button type="button" onClick={()=>void actions.open(r.main ?? "").catch(()=>setError(true))}>{t('workStatus.open')}</button>}
      {session&&r.main!==session&&<button type="button" onClick={()=>setDraft(!actions.draft(session,t('workStatus.draft',{name:r.name})))}>{t('workStatus.report')}</button>}
    </article>)}
  </section>;
}

declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap {'bot-work-status':string}
}
function question(event:Parameters<ConversationNodeDefinition<string>['match']>[0]){
  if(event.type!=='user/message'||!isAppendSurfaceEvent(event)||event.data.source.kind!=='user'||event.data.content.length!==1)return;
  const b=event.data.content[0];
  if(b?.type==='text' && workIntent(b.text))return b.text;
}
const definition:ConversationNodeDefinition<string>={
  kind:'bot-work-status',target:'chat',
  match:e=>e.type==='user/message'&&question(e)?{id:String(e.data.id),role:'start'}:null,
  start:(_,{event})=>question(event)??'',update:c=>c.state,
  buildViewNode:c=>!c.state?null:{key:c.key,id:c.id,kind:'bot-work-status',target:'chat',data:c.state,
    anchorSeq:Number(c.start?.event.seq??0),location:c.start?.location??{kind:'unresolved'},visibility:'visible',groupTree:'input'} satisfies ChatNode<'bot-work-status'>,
};
export function registerWorkCards(ctx:Context,catalog:BotCatalog,actions:WorkActions){
  ctx.inject(['uiConversation'],scope=>{
    scope.effect(()=>scope.slots.inject('conversation.chat.node',()=>scope.effect(function*(){
      yield scope.slots.register({name:'conversation.chat.node',key:'bot-work-status',locale:'dsh-bot'},
        function Card({sessionId,node,t}:PropsRuntime<'conversation.chat.node','bot-work-status'>&Locale){
          const {entries}=useSyncExternalStore(catalog.observe,catalog.getSnapshot);
          const owner=entries.find(e=>sessionId&&e.status?.mainSessionId===sessionId);
          const query=owner&&resolveWork(node.data,entries.map(e=>e.bot));
          if(!query||!owner)return null;
          return <WorkCard actions={actions} query={query} session={sessionId} t={t}/>;
        });
      yield scope.uiConversation.events.register(definition);
    },'dsh-bot: work status card')),'dsh-bot: work status slot');
  });
}
