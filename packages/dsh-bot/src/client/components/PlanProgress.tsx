import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { latestSteps, type StepRecord } from '../../shared/task-plan.js';
import styles from '../styles/task-history.module.css';

type T=PropsLocale<'dsh-bot'>['t'];
export function planLabel(steps:StepRecord[],t:T) {
  const latest=[...latestSteps(steps).values()];
  const state=latest.map(x=>x.state);
  if (state.includes('unknown')) return t('groups.recovery_needed');
  if (state.includes('stale')) return t('plan.stale');
  if (state.includes('blocked')) return t('plan.blocked');
  if (state.includes('review')) return t('plan.review');
  if (state.includes('cancelled')) return t('groups.cancelled');
  if (state.length && state.every(x=>x==='submitted')) return t('plan.submitted');
}
export function PlanProgress({history,name,published,t}:{
  history:StepRecord[];name?:(id:string)=>string|undefined;
  published:Map<string,{text:string}>;t:T;
}) {
  const latest=[...latestSteps(history).values()];
  if (!latest.length) return null;
  const count=latest.filter(s=>s.state==='submitted').length;
  const stamp=(at:number)=>new Date(at).toLocaleTimeString(t('activity.locale'),{hour12:false});
  return <section className={styles.plan} data-task-plan="">
    <div className={styles.planHeading}><strong>{t('plan.title')}</strong>
      <span>{t('plan.count',{count,total:latest.length})}</span></div>
    <progress value={count} max={latest.length} aria-label={t('plan.title')} />
    {latest.map(s=>{
      const previous=history.filter(x=>x.key===s.key && x.attempt<s.attempt);
      const request=published.get(s.request)?.text;
      const title=request?.split('\n')[0]?.replace(/^\[[^\]]+\]\s*/u,'') || s.key;
      return <details key={s.delivery} data-plan-state={s.state} className={styles.planStep}>
        <summary>
          <span className={styles.planName}>{title}</span>
          <span className={styles.planBadge}>{t(`plan.${s.state}`)}</span>
          <small>{name?.(s.to)??s.to} · {s.key} · {t('plan.attempt',{n:s.attempt})}</small>
          {s.after.length>0 && <small>{t('plan.after')}　{s.after.join(' + ')}</small>}
        </summary>
        <div>
          {request && <div className={styles.planText}>{request}</div>}
          <small>{s.accepted?t('plan.accepted',{time:stamp(s.accepted)}):t('plan.noAck')}</small>
          {s.inputs.map(input=><small key={input.key}>{t('plan.input')}　{input.key} · <code title={input.version}>{input.version.slice(0,12)}</code></small>)}
          {s.version && <small>{t('plan.output')}　<code title={s.version}>{s.version.slice(0,12)}</code></small>}
          {s.reason && <small>{s.reason}</small>}
          {s.independent && <small>{t('plan.independent')}</small>}
          {s.reviewer && <small>{t('plan.reviewer')}　{name?.(s.reviewer)??s.reviewer}
            {s.verification?.verdict && s.verification.version===s.version && s.state!=='stale' && ` · ${t(s.verification.verdict==='pass'?'plan.pass':'plan.fail')}`}</small>}
          {s.verification?.output && <div className={styles.planText}>{published.get(s.verification.output)?.text}</div>}
          {s.output && published.get(s.output) && <div className={styles.planText}>{published.get(s.output)?.text}</div>}
          {previous.map(old=><small key={old.delivery}>{t('plan.attempt',{n:old.attempt})} · {name?.(old.to)??old.to} · {t(`plan.${old.state}`)} · {old.reason??old.version?.slice(0,12)}</small>)}
        </div>
      </details>;
    })}
    <small>{t('plan.note')}</small>
  </section>;
}
