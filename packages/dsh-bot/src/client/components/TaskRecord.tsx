import { PlanProgress, planLabel } from './PlanProgress.js';
import { turnReviewsById } from './GroupExportReview.js';
import { deliveryPresentation } from '../group-turn-status.js';
import { useEffect, useMemo, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupView, GroupTurn, GroupDelivery } from '../../shared/groups.js';
import type { TaskRow, TaskChange, TaskDetail } from '../../shared/task-records.js';
import { unwrapGroup, type GroupActions } from '../groups-state.js';
import styles from '../styles/task-history.module.css';

type Props = PropsLocale<'dsh-bot'> & {
  view:GroupView; actions:GroupActions; root:string; name?:(member:string)=>string|undefined;
  earlier?: { loading: boolean; failed?: boolean; load(): void };
  title:(turn:string)=>string; back:()=>void; close:()=>void; jump:(id:string)=>void;
};
type T = Props['t'];
const elapsed=(start:number,end:number) => {
  const seconds=Math.max(0,Math.round((end-start)/1000));
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(x=>String(x).padStart(2,'0')).join(':');
};
const receipt=(d:GroupDelivery)=>/^group-message:[a-f0-9]{64}$/u.test(d.id) || d.reasonCode==='message-published';
const running=(t:GroupTurn)=>t.state==='accepted'||t.state==='running';
export function taskState(group:GroupView['group'],turns:GroupTurn[],deliveries:GroupView['deliveries'],t:T) {
  if (turns.some(running)) return t('groups.running');
  if (turns.some(x=>x.state==='recovery_needed')) return t('groups.recovery_needed');
  const last=turns.at(-1);
  if (!last) return t('groups.unknown');
  const reviews=[...turnReviewsById(group,turns,deliveries).values()];
  if (reviews.includes('groups.export.pending')) return t('groups.export.pending');
  if (reviews.includes('groups.export.expiredStatus')) return t('groups.export.expiredStatus');
  const status=reviews.at(-1);
  if (status) return t(status);
  if (last.state==='idle'||last.state==='completed') {
    if (deliveries.some(d=>d.state==='failed' && d.turnId===last.id)) return t('groups.partial');
    return t('groups.tasks.settled');
  }
  return t(`groups.${last.state}`);
}
export function TaskRecord({view,actions,root,t,name,back,close,jump,title,earlier}:Props) {
  const {group,taskIndex:book}=view;
  const key=useMemo(()=>({groupId:group.id,groupCreatedAt:group.createdAt}),[group.id,group.createdAt]);
  const rows=book?.rows.filter(r=>r.root===root) ?? [];
  const rowMap=new Map(rows.map(r=>[r.turnId,r]));
  const history=rows.flatMap(r=>r.plan??[]);
  const turns=view.turns.filter(r=>rowMap.has(r.id));
  const deliveries=view.deliveries.filter(d=>rowMap.has(d.turnId));
  const workers=deliveries.filter(d=>!receipt(d)&&!d.joinedDeliveryId);
  const [result,setResult]=useState<{request:string;data:TaskDetail}>();
  const [failed,setFailed]=useState(false),[refresh,setRefresh]=useState(0);
  const [editing,setEditing]=useState(''),[choice,setChoice]=useState(''),[busy,setBusy]=useState(false);
  const stamp=JSON.stringify([turns.map(r=>[r.id,r.revision]), deliveries.map(d=>[d.id,d.revision,d.reasonCode])]);
  const request=JSON.stringify([stamp,refresh,root,book?.revision]);
  const [now,setNow]=useState(Date.now);
  const active=turns.some(running);
  useEffect(()=>{
    if (!active) return;
    const timer=setInterval(()=>setNow(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[active]);
  useEffect(()=>{
    let alive=true;
    setFailed(false); setResult(undefined);
    const timer=setTimeout(()=>{
      void actions.remote().taskDetails(key,root).then(unwrapGroup).then(data=>{
        if (alive && data.root===root && data.revision===book?.revision) setResult({request,data});
        else if (alive) setFailed(true);
      }).catch(()=>{ if (alive) setFailed(true); });
    },80);
    return ()=>{alive=false;clearTimeout(timer);};
  },[actions,key,root,book?.revision,request]);
  const first=turns.find(r=>r.id===root), row=rowMap.get(root);
  if (!first || !row || !book) return <button type="button" onClick={back}>{t('groups.tasks.back')}</button>;
  const detail=result?.request===request ? result.data : undefined;
  const published=new Map(detail?.published.map(p=>[p.id,p]));
  const stats=new Map(detail?.metrics.map(m=>[m.id,m]));
  const sum=(field:'input'|'output'|'calls'|'failures'|'measured'|'unknown'|'answers'|'decisions')=>
    detail?.metrics.reduce((n,x)=>n+x[field],0) ?? 0;
  const missing=t('groups.tasks.missing');
  const incomplete=workers.some(d=>d.startedAt!==undefined && !stats.has(d.id))||sum('unknown')>0;
  const prompts=rows.filter(r=>['supplement','repair','verify'].includes(r.kind)&&r.source!=='followup').length+
    turns.reduce((n,x)=>n+(x.followups?.length??0),0);
  const firstAt=turns.reduce((at,r)=>Math.min(at,r.createdAt),first.createdAt);
  const last=workers.reduce((at,r)=>Math.max(at,r.endedAt??0),turns.reduce((at,r)=>Math.max(at,r.updatedAt),active?now:0));
  const checks=rows.flatMap(r=>r.checks??[]);
  const reviews=rows.flatMap(r=>r.reviews??[]);
  const closing=[...turns].reverse().find(x=>rowMap.get(x.id)?.kind!=='progress');
  const summary=closing && workers.findLast(d=>d.turnId===closing.id && d.memberId===closing.leaderMemberId && d.outputMessageId);
  const answer=summary?.outputMessageId && published.get(summary.outputMessageId)?.text;
  const points=workers.filter(d=>d.state==='completed').length;
  const continueTask=async()=>{
    setBusy(true);
    try {
      const message=await actions.quotedMessage(key,first.inputMessageId);
      if (message?.turnId!==root || message.authorKind!=='user') throw new Error();
      actions.reply(group.rootSessionId,message); close();
    } catch {setFailed(true);} finally {setBusy(false);}
  };
  const change=async(r:TaskRow)=>{
    if (!choice || busy) return;
    const edit:TaskChange={revision:book.revision,turnId:r.turnId,
      action:choice==='split'||choice==='chat'||choice==='pending'?choice:r.turnId===root?'merge':'move',
      ...(choice.startsWith('target:')?{target:choice.slice(7)}:{})};
    setBusy(true);
    try {
      unwrapGroup(await actions.remote().adjustTask(key,edit));
      await actions.refreshRoster(key); back();
    } catch {setFailed(true);} finally {setBusy(false);}
  };
  const titleFor=(turn:GroupTurn)=>published.get(turn.inputMessageId)?.text||title(turn.id);
  return <>
    <header><button type="button" className={styles.recordBack} onClick={back}>‹ {t('groups.tasks.back')}</button>
      <strong>#{String(row.number).padStart(4,'0')}</strong>
      <button type="button" onClick={close} aria-label={t('groups.close')}>×</button></header>
    <div className={styles.recordBody} data-task-record={root}>
      <div className={styles.recordTop}><strong>{titleFor(first)}</strong>
        <small>{(!active && planLabel(history,t))||taskState(group,turns,deliveries,t)} · {elapsed(firstAt,last)} · {t('groups.tasks.finished',{n:points,total:workers.length})}</small>
        <small>{new Date(first.createdAt).toLocaleString(t('activity.locale'))} · {turns.length} {t('groups.tasks.rounds')}</small>
      </div>
      {failed ? <button type="button" onClick={()=>{void actions.refreshRoster(key).catch(()=>setFailed(true));setRefresh(n=>n+1);}}>{t('groups.tasks.refresh')}</button>
        : !detail && <small role="status">{t('groups.loading')}</small>}
      <PlanProgress history={history} name={name} published={published} t={t}/>
      <div className={styles.recordStats}>
        <div><small>{t('groups.tasks.tokens')}</small><b>{sum('measured')?(sum('input')+sum('output')).toLocaleString():missing}</b></div>
        <div><small>{t('groups.tasks.calls')}</small><b>{stats.size?sum('calls'):missing}</b></div>
        <div><small>{t('groups.tasks.rework')}</small><b>{rows.filter(r=>r.kind==='repair').length}</b></div>
      </div>
      {incomplete && detail && <small>{t('groups.tasks.incomplete')}</small>}
      <h4>{t('groups.checks.title')}</h4>
      <small data-task-knowledge-summary="">{checks.length ? t('groups.checks.summary',{
        total:checks.length,passed:checks.filter(x=>x.state==='passed').length,adopted:checks.reduce((n,r)=>n+r.adopted,0),
        skipped:checks.reduce((n,r)=>n+r.skipped,0),degraded:checks.filter(x=>x.degraded).length}) : missing}</small>
      <h4>{t('groups.tasks.intervention')}</h4>
      <small>{t('groups.tasks.counts',{prompts, decisions:stats.size||reviews.length?sum('decisions')+reviews.length:missing,answers:stats.size?sum('answers'):missing,
        stops:turns.reduce((n,x)=>n+Number(x.state==='cancelled')+(x.stoppedMemberIds?.length??0),0)})}</small>
      {answer && <details className={styles.taskAnswer}><summary>{t('groups.tasks.lastAnswer')}</summary><div>{answer}</div></details>}
      <h4>{t('groups.tasks.validation')}</h4>
      <small>{t('groups.tasks.dimensions')} · {detail?.verification ? [detail.verification.architecture,detail.verification.ui,detail.verification.functionality].map(x=>t(x==='pass'?'groups.tasks.pass':'groups.tasks.fail')).join(' / ') : missing}</small>
      <h4>{t('groups.tasks.timeline')}</h4>
      {turns.map(turn=>{
        const entry=rowMap.get(turn.id);
        if (!entry) return null;
        const events=deliveries.filter(d=>d.turnId===turn.id);
        const canDetach=turn.id!==root||rows.length===1;
        return <section key={turn.id} className={styles.recordStep}>
          <div className={styles.recordLine}>
            <b>{t(`groups.tasks.${entry.kind}`)}</b>
            <small>{elapsed(turn.createdAt,running(turn)?now:turn.updatedAt)}</small>
            {entry.source!=='followup' && <button type="button" onClick={()=>jump(turn.id)}>{t('groups.tasks.locate')}</button>}
            {entry.source!=='followup' && <button type="button" onClick={()=>{setEditing(editing===turn.id?'':turn.id);setChoice('');}}>{t('groups.tasks.adjust')}</button>}
          </div>
          {turn.id!==root && <div>{titleFor(turn)}</div>}
          {editing===turn.id && <div className={styles.recordEdit}>
            <small>{turn.id===root?t('groups.tasks.mergeHelp'):t('groups.tasks.moveHelp')}</small>
            <select aria-label={t('groups.tasks.adjust')} value={choice} onChange={e=>setChoice(e.currentTarget.value)}>
              <option value="">{t('groups.tasks.choose')}</option>
              {canDetach && entry.kind!=='new' && <option value="split">{t('groups.tasks.split')}</option>}
              {canDetach && entry.kind!=='chat' && <option value="chat">{t('groups.tasks.chat')}</option>}
              {canDetach && entry.kind!=='pending' && <option value="pending">{t('groups.tasks.pending')}</option>}
              {book.rows.filter(x=>x.turnId===x.root&&x.root!==root&&x.kind==='new').map(x=>
                <option key={x.root} value={`target:${x.root}`}>#{x.number} {title(x.root).slice(0,45)}</option>)}
            </select>
            {earlier && <button type="button" disabled={earlier.loading || busy} onClick={earlier.load}>
              {t(earlier.loading ? 'groups.loading' : earlier.failed ? 'groups.tasks.retry' : 'groups.tasks.earlier')}
            </button>}
            <button type="button" disabled={!choice||busy} onClick={()=>void change(entry)}>{t('groups.tasks.apply')}</button>
          </div>}
          {turn.followups?.map(f=><div key={f.messageId}>{t('groups.tasks.supplement')} · {published.get(f.messageId)?.text ?? missing}</div>)}
          {events.filter(d=>!receipt(d)).map(d=>{
            const m=stats.get(d.id),review=reviews.find(r=>r.deliveryId===d.id);
            const phase = d.memberId !== turn.leaderMemberId ? 'execute' : !d.automatic ? 'lead'
              : d.id.startsWith('group-delay:') ? 'delay' : d.id.startsWith('group-watch:') ? 'watch' : d.id.startsWith('group-review:') && !d.outputMessageId ? 'review' : 'summary';
            const text=d.outputMessageId && published.get(d.outputMessageId)?.text;
            const assignment=phase==='execute' && d.triggerMessageId && published.get(d.triggerMessageId)?.text;
            return <details key={d.id}>
              <summary><span>{name?.(d.memberId)??d.bot.botId} · {t(`groups.tasks.${phase}`)}</span>
                <small>{t(deliveryPresentation(view,d).label)} · {d.startedAt && (d.endedAt||d.state==='running') ? elapsed(d.startedAt,d.endedAt??now):missing}</small></summary>
              {assignment && assignment!==titleFor(turn) && <div>{t('groups.tasks.assignment')} · {assignment}</div>}
              {text && <div>{text}</div>}
              {review && <small>{t(review.allowed?'groups.tasks.allowed':'groups.tasks.rejected')} · {new Date(review.at).toLocaleString(t('activity.locale'))}</small>}
              {entry.checks?.filter(r=>r.delivery===d.id).map(r=><div key={r.id} data-task-knowledge-check={r.state}>
                <b>{t('groups.checks.title')} · {t(`groups.checks.${r.state}`)}</b>
                <small>{t(`groups.checks.${r.trigger}`)} · {r.elapsed} ms · {t('groups.checks.retries',{n:r.retries})}</small>
                {r.state!=='blocked' && <small>{t('groups.checks.stats',{skills:r.degraded==='skill'?missing:r.skills,
                  memories:r.degraded==='memory'?missing:r.memories,loaded:r.loaded,adopted:r.adopted,skipped:r.skipped})}</small>}
                {r.reason && <small>{t(`groups.checks.${r.reason}`)}</small>}
                {r.degraded && <small>{t('groups.checks.degraded')}</small>}
              </div>)}
              {d.reasonCode && <small>{d.reasonCode}</small>}
              <small>{m?.models.join(', ')||missing} · {m?.measured ? `↑ ${m.input.toLocaleString()} ↓ ${m.output.toLocaleString()} tokens`:missing}</small>
              <small>{t('groups.tasks.calls')} · {m ? m.tools.map(x=>`${x.name} × ${x.count}`).join(', ')||'0' : missing}</small>
              {m && <small>{t('groups.tasks.audit',{errors:m.failures,decisions:m.decisions,answers:m.answers})}</small>}
              <small>{d.id}</small>
            </details>;
          })}
        </section>;
      })}
      <small>{root}</small>
    </div>
    <footer><button type="button" onClick={()=>jump(root)}>{t('groups.tasks.start')}</button>
      {row.kind==='new' && <button type="button" disabled={busy} onClick={()=>void continueTask()}>{t('groups.tasks.continue')}</button>}</footer>
  </>;
}
