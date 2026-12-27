import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import type { GroupDelivery, GroupTurn } from '../../shared/groups.js';
import { latestSteps, topological, type StepRecord, type StepSpec } from '../../shared/task-plan.js';
import { digest, need, OperationError } from '../common/operations.js';
import { isolated } from '../owned-skills/vault.js';
import { assertPath } from '../owned-skills/paths.js';
import type { GroupState } from './state.js';
import type { GroupTurnRunner } from './turn-runner.js';
import { currentBook, storeBook } from './task-records.js';
import { remaining, supervised, unsafe } from './supervision.js';
import { publishedSpeech } from '../../shared/discussion-progress.js';
import { discussionSteps } from './discussion.js';

const live = (s:StepRecord)=>s.state==='queued'||s.state==='running'||s.state==='review' && !!s.verification;
export const stepHash=(s:StepSpec)=>digest([s.to,s.text.trim(),s.criteria.trim(),[...s.after].sort(),s.file,s.independent,...(s.reviewer?[s.reviewer]:[])]);
const validPath=(name:string)=> !isAbsolute(name) && !/[\\\0]/u.test(name) &&
  name.split('/').every(p=>p && !p.startsWith('.') && p!=='..' && p!=='node_modules');
/** References are relative to the authorized group workspace. Never return bytes to a Bot. */
export async function artifactVersion(cwd:string,name:string) {
  if (!cwd || !isAbsolute(cwd) || !validPath(name)) throw new Error('Invalid workspace artifact');
  const base=await realpath(cwd),path=resolve(base,name);
  assertPath(path);
  if (relative(base,path).split(sep).includes('..') || await realpath(path)!==path) throw new Error('Invalid artifact');
  const st=await lstat(path);
  if (!st.isFile() || st.nlink!==1 || !st.size || st.size>128*1024*1024) throw new Error('Invalid artifact');
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const opened=await fd.stat();
    if (opened.ino!==st.ino || opened.dev!==st.dev || opened.size!==st.size || !opened.isFile()) throw new Error('Changed artifact');
    const hash=createHash('sha256');
    for await (const chunk of fd.createReadStream({autoClose:false,end:st.size-1})) hash.update(chunk);
    const after=await fd.stat();
    if (after.ctimeMs!==st.ctimeMs || after.size!==st.size || after.nlink!==1 || await realpath(path)!==path)
      throw new Error('Changed artifact');
    return hash.digest('hex');
  } finally {await fd.close();}
}
export function validateSteps(history:StepRecord[], specs:StepSpec[], members:Set<string>) {
  const previous=latestSteps(history);
  const graph=new Map<string,{key:string;after:string[]}>(previous);
  const keys=new Set<string>(), unique=new Set<string>();
  for (const s of specs) {
    if (keys.has(s.key)||!members.has(s.to)||s.file&&!validPath(s.file)) throw new Error('Invalid plan entry');
    if (s.independent ? !s.reviewer || !members.has(s.reviewer) || s.reviewer===s.to : !!s.reviewer)
      throw new Error('Independent review requires another eligible member');
    keys.add(s.key);
    const old=previous.get(s.key);
    if (old?.attempt!==s.replaces || old && (live(old)||old.state==='unknown'||old.state==='cancelled'||old.attempt>=3))
      throw new Error('Revision conflict or retry limit');
    if (old && (old.independent&&!s.independent || old.file&&old.file!==s.file || old.after.some(a=>!s.after.includes(a)))) throw new Error('Cannot remove an acceptance gate');
    const hash=stepHash(s);
    if (unique.has(hash)||history.some(v=>v.hash===hash && !(v.key===s.key && old?.state==='stale' && v.attempt===old.attempt)))
      throw new Error('Duplicate assignment');
    unique.add(hash);
    graph.set(s.key,s);
  }
  for (const s of specs) {
    if (s.after.some(key => !keys.has(key) && previous.get(key)?.state === 'blocked'))
      throw new Error('Cannot queue work after a blocked step. Revise the failed step and its prerequisite together.');
  }
  if (graph.size>64) throw new Error('Plan limit reached');
  const affected=new Set(keys);
  const paths=new Set<string>();
  for (const step of topological(graph)) {
    const old=previous.get(step.key);
    if (step.after.some(id=>affected.has(id))) {
      if (old&&live(old)) throw new Error('Dependent work in flight');
      affected.add(step.key);
    }
    const file=specs.find(x=>x.key===step.key)?.file??old?.file;
    if (file) {
      const path=file.normalize('NFC').toLowerCase();
      if (paths.has(path)) throw new Error('Two steps claim the same output');
      paths.add(path);
    }
  }
}
export function planContext(state:GroupState,t:GroupTurn) {
  const group=state.record(t.group), book=currentBook(state,group);
  const row=book.rows.find(r=>r.turnId===t.id);
  // Quoted follow-ups may share the task index root, but cannot add to or
  // revise the frozen order of an ongoing discussion.
  const rows=row?book.rows.filter(x=>t.discussion ? x.turnId===t.id :
    x.root===row.root && !state.table('turns').get(x.turnId)?.discussion):[];
  const history=rows.flatMap(r=>r.plan??[]).map(x=>({...x}));
  return {group,book,row,rows,history,latest:latestSteps(history)};
}
type Plan=ReturnType<typeof planContext>;

/** Protect accepted dependencies and independent checks before they have a
 * delivery of their own. Enqueued work already counts against remaining(). */
export function reservedSteps(t: GroupTurn, latest: ReadonlyMap<string, StepRecord>, replacing: readonly StepSpec[] = []) {
  let count = 0;
  for (const step of latest.values()) {
    if (step.turnId !== t.id || replacing.some(s => s.key === step.key)) continue;
    const unqueued = step.state === 'ready' || step.state === 'waiting' ||
      (step.state === 'blocked' && step.reason === 'upstream-blocked');
    if (unqueued) count++;
    if (step.independent && !step.verification &&
        (unqueued || step.state === 'queued' || step.state === 'running' || step.state === 'review')) count++;
  }
  return count;
}
async function save(state:GroupState,plan:Plan) {
  const {group,book,history}=plan;
  const byTurn=new Map<string,StepRecord[]>();
  for (const x of history) {
    const list=byTurn.get(x.turnId)??[];list.push(x);byTurn.set(x.turnId,list);
  }
  if (currentBook(state,group).revision!==book.revision) throw new OperationError('conflict');
  await storeBook(state,group,{revision:book.revision+1,rows:book.rows.map(r=>byTurn.has(r.turnId)?{...r,plan:byTurn.get(r.turnId)}:r)});
}

export function addSteps(plan:Plan,t:GroupTurn,specs:StepSpec[],requests:string[],automatic:boolean) {
  const row=need(plan.row);
  for (const [i,s] of specs.entries()) {
    const attempt=(s.replaces??0)+1;
    const step:StepRecord={key:s.key,to:s.to,turnId:t.id,after:s.after,independent:s.independent,
      ...(s.file?{file:s.file}:{}),...(s.reviewer?{reviewer:s.reviewer}:{}),automatic,request:need(requests[i]),hash:stepHash(s),attempt,
      delivery:`work:${digest([t.group,t.discussion ? ['discussion',t.id] : row.root,s.key,attempt])}`,state:'waiting',inputs:[],createdAt:Date.now()};
    plan.history.push(step); plan.latest.set(step.key,step);
  }
}
export async function commitSteps(state:GroupState,plan:Plan) {await save(state,plan);}

/** Queue-owned. Only a published, unblocked opening releases the first
 * speaker. Bind each assignment to the original input rather than synthesizing
 * tool calls or attributing host-written messages to the chair. */
export async function prepareDiscussion(state: GroupState, t: GroupTurn) {
  if (!t.discussion || !supervised(state,t) || state.stopped || state.cancelledTurns.has(t.id) ||
      t.stoppedMemberIds?.length || !['running','partial'].includes(t.state)) return;
  const opening = state.deliveries(t.id).find(d => d.ordinal === 0 && d.memberId === t.leaderMemberId && !d.automatic);
  if (!opening || !publishedSpeech(opening)) return;
  const p = planContext(state,t);
  if (p.group.archived || p.group.membershipRevision !== t.membershipRevision || p.history.length) return;
  if (!p.row || p.row.root !== t.id) throw new OperationError('conflict');
  const specs = discussionSteps(t.discussion);
  validateSteps(p.history,specs,new Set(t.discussion.memberIds));
  addSteps(p,t,specs,specs.map(() => t.inputMessageId),false);
  await commitSteps(state,p);
}

export function boundInputs(step:StepRecord, latest:Map<string,StepRecord>) {
  const refs:StepRecord['inputs']=[];
  for (const key of step.after) {
    const parent=latest.get(key);
    if (parent?.state!=='submitted' || !parent.version) return;
    refs.push({key,version:parent.version});
  }
  return refs;
}
// An accepted dispatch and a submitted output are two different receipts.
export async function projectStep(s:StepRecord, d:GroupDelivery|undefined, latest:Map<string,StepRecord>,
  turn:GroupTurn, cwd:string, stopped:boolean, checked:boolean) {
  const mark=(state:StepRecord['state'],reason?:string)=>{s.state=state;if(reason)s.reason=reason;else delete s.reason;};
  if (s.state==='stale'||s.state==='unknown') return;
  if (d && (d.id!==s.delivery || d.turnId!==s.turnId || d.memberId!==s.to || d.triggerMessageId!==s.request ||
    d.requestDigest!==digest([s.hash,s.attempt,s.inputs]))) return mark('unknown','receipt-mismatch');
  if (d?.state==='unknown' || (turn.state==='recovery_needed' && d?.state!=='completed'))
    return mark('unknown','recovery-needed');
  if (d?.state==='cancelled' || ((stopped||turn.state==='cancelled'||turn.stoppedMemberIds?.includes(s.to)) && d?.state!=='completed'))
    return mark('cancelled','stopped');
  const refs=boundInputs(s,latest);
  if (d && (!refs || digest(refs)!==digest(s.inputs))) return mark('stale','input-changed');
  if (!d) {
    if (s.state==='queued'||s.state==='running') return mark('unknown','missing-receipt');
    if (s.state==='cancelled'||s.reason==='budget-exhausted') return;
    if (!refs) {
      const fault=s.after.some(k=>['blocked','unknown','stale','cancelled'].includes(latest.get(k)?.state??''));
      return mark(fault?'blocked':'waiting',fault?'upstream-blocked':'dependency');
    }
    return mark('ready');
  }
  if (d.state==='pending'||d.state==='starting') return mark('queued');
  const accepted=d.codex ? !!d.codexThread : !!d.childMessageId;
  if (accepted && d.childSessionId && !s.accepted) s.accepted=d.acceptedAt??d.startedAt??d.updatedAt;
  if (d.state==='running') return mark('running');
  if (d.state!=='completed'||d.reasonCode||!d.outputMessageId||d.outputSeq===undefined||!accepted||!d.childSessionId||!checked)
    return mark('blocked',d.reasonCode??'missing-proof');
  if (s.output && s.output!==d.outputMessageId) return mark('unknown','receipt-mismatch');
  s.output=d.outputMessageId;
  let file:string|undefined;
  if (s.file) {
    try {file=await artifactVersion(cwd,s.file);}
    catch {return mark(s.version?'stale':'blocked','artifact-unavailable');}
  }
  const version=digest([s.delivery,s.output,d.outputSeq,s.inputs,file]);
  if (s.version && s.version!==version) return mark('stale','artifact-changed');
  s.version=version;
  mark(s.independent?'review':'submitted',s.independent?'verification-required':undefined);
}

export function reviewId(step:StepRecord) {
  return `verify:${digest([step.delivery,step.version,step.reviewer])}`;
}
export function reviewDigest(step:StepRecord) {
  return digest([step.hash,step.attempt,step.version,step.output,step.reviewer]);
}
export function projectVerification(step:StepRecord, worker: GroupDelivery, review:GroupDelivery|undefined,
  turn:GroupTurn, checked:boolean) {
  const proof=step.verification;
  if (step.state!=='review' || !proof) return;
  const block=(reason:string)=>{step.state='blocked';step.reason=reason;};
  if (!review || proof.version!==step.version || proof.delivery!==reviewId(step) ||
    review.id!==proof.delivery || review.turnId!==turn.id || step.turnId!==turn.id ||
    review.triggerMessageId!==step.request || review.requestDigest!==reviewDigest(step) ||
    review.memberId!==step.reviewer || review.memberId===step.to || review.memberId===turn.leaderMemberId ||
    review.bot.botId===worker.bot.botId || review.codex || review.state==='unknown' ||
    (proof.output && proof.output!==review.outputMessageId)) {
    step.state='unknown';step.reason='verification-mismatch';return;
  }
  if (['pending','starting','running'].includes(review.state)) return;
  if (review.state!=='completed' || review.reasonCode || !checked || !review.childMessageId || !review.childSessionId ||
    worker.childSessionId===review.childSessionId || !review.outputMessageId || review.outputSeq===undefined ||
    review.outputMessageId===worker.outputMessageId || !review.reviewVerdict) return block('verification-incomplete');
  step.verification={...proof,output:review.outputMessageId,verdict:review.reviewVerdict};
  if (review.reviewVerdict==='fail') return block('verification-rejected');
  step.state='submitted';delete step.reason;
}

export async function refreshPlan(state:GroupState,t:GroupTurn) {
  const plan=planContext(state,t);
  if (!plan.history.length) return plan;
  const before=digest(plan.history);
  for (const s of topological(plan.latest)) {
    const turn=need(state.table('turns').get(s.turnId));
    if (turn.membershipRevision!==plan.group.membershipRevision) continue;
    const d=state.table('deliveries').get(s.delivery);
    const checks=plan.rows.find(r=>r.turnId===s.turnId)?.checks;
    const checked=(delivery?:GroupDelivery)=>{
      if (!delivery) return false;
      const receipt=checks?.filter(c=>c.delivery===delivery.id).at(-1);
      return receipt ? receipt.state==='passed' : !isolated(state.registry.config,delivery.bot.botId);
    };
    await projectStep(s,d,plan.latest,turn,plan.group.cwd,state.cancelledTurns.has(s.turnId),checked(d));
    if (d && s.verification) {
      const review=state.table('deliveries').get(s.verification.delivery);
      projectVerification(s,d,review,turn,checked(review));
    }
  }
  if (digest(plan.history)!==before) {
    await save(state,plan);
    return planContext(state,t);
  }
  return plan;
}

/** Runs under GroupState.queue. The identity and input versions are durable
 * before enqueue. A crash in between never grants a second execution. */
export async function advancePlan(state:GroupState,t:GroupTurn,runner:GroupTurnRunner) {
  if (!state.taskRecords || !supervised(state,t)) return false;
  if (t.discussion) {
    if (t.stoppedMemberIds?.length) return false;
    await prepareDiscussion(state,t);
  }
  const p=await refreshPlan(state,t);
  if (!p.history.length || state.stopped || state.cancelledTurns.has(t.id) || t.state!=='running' ||
    p.group.archived || p.group.membershipRevision!==t.membershipRevision) return false;
  const rows=state.deliveries(t.id);
  if (rows.some(unsafe)) return false;
  const slots=remaining(t,rows)-1;
  const ready=[...p.latest.values()].filter(s=>s.turnId===t.id && (
    s.state==='ready' && !state.table('deliveries').get(s.delivery) ||
    s.state==='review' && !!s.reviewer && !s.verification && !t.stoppedMemberIds?.includes(s.reviewer)));
  const selected=ready.slice(0,Math.max(0,slots));
  if (ready.length>selected.length) {
    for (const s of ready.slice(selected.length)) { s.state='blocked';s.reason='budget-exhausted'; }
    if (!selected.length) await save(state,p);
  }
  if (!selected.length) return false;
  for (const s of selected) {
    if (s.state==='review') s.verification={delivery:reviewId(s),version:need(s.version)};
    else { s.inputs=need(boundInputs(s,p.latest)); s.state='queued'; }
  }
  await save(state,p);
  for(const s of selected) {
    if (s.verification) await runner.enqueue(t,need(s.reviewer),s.request,s.verification.delivery,undefined,reviewDigest(s));
    else await runner.enqueue(t,s.to,s.request,s.delivery,undefined,digest([s.hash,s.attempt,s.inputs]));
  }
  state.wakeTurns.get(t.id)?.();
  return true;
}

export async function checkStart(state:GroupState,t:GroupTurn,d:GroupDelivery) {
  const verifying=d.id.startsWith('verify:');
  if (!verifying && !d.id.startsWith('work:')) return;
  const p=await refreshPlan(state,t);
  if (verifying) { requireReview(p,t,d); return; }
  const s=[...p.latest.values()].find(x=>x.delivery===d.id);
  if (s?.state!=='queued' || s.turnId!==t.id || s.to!==d.memberId || s.request!==d.triggerMessageId ||
    !boundInputs(s,p.latest)) throw new OperationError('conflict');
}
export function scopedProgress(plan:Plan,memberId:string,leader:boolean) {
  const mine=[...plan.latest.values()].filter(x=>x.to===memberId||x.reviewer===memberId);
  const visible=new Set(mine.flatMap(s=>[s.key,...s.after]));
  return [...plan.latest.values()].filter(s=>leader||visible.has(s.key)).map(s=>({
    key:s.key,attempt:s.attempt,state:s.state,...(leader&&s.file?{file:s.file}:{}),after:leader||s.to===memberId?s.after:undefined,
    version:s.version,reason:s.reason,owner:s.to,received:!!s.accepted,requiresVerification:s.independent,reviewer:s.reviewer,verdict:s.verification?.verdict,
  }));
}

function requireReview(p:Plan,t:GroupTurn,d:GroupDelivery) {
  const step=[...p.latest.values()].find(x=>x.verification?.delivery===d.id);
  if (step?.state!=='review' || step.turnId!==t.id || step.reviewer!==d.memberId ||
      reviewDigest(step)!==d.requestDigest || reviewId(step)!==d.id || step.verification?.version!==step.version ||
      step.request!==d.triggerMessageId || !boundInputs(step,p.latest)) throw new OperationError('conflict');
  return step;
}
// No writes or queue acquisition inside the native dispatch boundary.
export async function checkLaunch(state:GroupState,t:GroupTurn,d:GroupDelivery) {
  const verifying=d.id.startsWith('verify:');
  if (!verifying && !d.id.startsWith('work:')) return;
  const p=planContext(state,t);
  const step=verifying ? requireReview(p,t,d) : [...p.latest.values()].find(x=>x.delivery===d.id);
  if (!step || !verifying && (step.state!=='queued' || d.memberId!==step.to) || p.group.membershipRevision!==t.membershipRevision)
    throw new OperationError('conflict');
  const seen=new Set<string>();
  const verify=async (node:StepRecord):Promise<void>=>{
    for(const ref of node.inputs) {
      const parent=need(p.latest.get(ref.key));
      if (ref.version!==parent.version || parent.state!=='submitted') throw new OperationError('conflict');
      if (seen.has(parent.key)) continue;
      seen.add(parent.key);
      if (parent.file) {
        const receipt=need(state.table('deliveries').get(parent.delivery));
        const file=await artifactVersion(p.group.cwd,parent.file);
        if (digest([parent.delivery,parent.output,receipt.outputSeq,parent.inputs,file])!==ref.version)
          throw new OperationError('conflict');
      }
      await verify(parent);
    }
  };
  if (verifying && step.file) {
    const receipt=need(state.table('deliveries').get(step.delivery));
    const file=await artifactVersion(p.group.cwd,step.file);
    if (digest([step.delivery,step.output,receipt.outputSeq,step.inputs,file])!==step.version) throw new OperationError('conflict');
  }
  await verify(step);
  if (state.stopped || state.cancelledTurns.has(t.id) || state.table('deliveries').get(d.id)?.state!=='starting' ||
      state.table('turns').get(t.id)?.stoppedMemberIds?.includes(d.memberId)) throw new OperationError('unavailable');
}
