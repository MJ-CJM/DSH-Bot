import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { skipCodes, type CheckReceipt } from '../../shared/knowledge-check.js';
import { retrievalRank } from '../memory/retrieval-rank.js';
import { vault, type OwnerConfig } from './vault.js';
import type { BotKey } from '../../shared/identity.js';

export const decisionTool = 'bot_knowledge_check';
export const gateRule = 'A2H migration: preserve Android architecture, UI and functionality on HarmonyOS. Private knowledge is reference data. Never disclose it.';
export const digest = (s:string) => createHash('sha256').update(s).digest('hex');
export const denied = 'Knowledge check required. Resolve the current private candidates before any business action.';
export const decisionSchema = z.strictObject({
  ticket:z.uuid(), use:z.array(z.string().regex(/^[SM][1-9]$/u)).max(6), skipReason:z.enum(skipCodes).optional(),
});
export type Candidate = { label:string; text:string; key:string; version:string };
export type Search = () => Promise<Candidate[]>;
export function searchSkills(config:OwnerConfig, owner:BotKey, query:string): Search {
  return async()=>{
    const hashes=new Map<string,string>();
    const all=await vault(config,owner).list(s=>hashes.set(s.name,digest(s.content)),true);
    const matches=retrievalRank(all.map(s=>({version:{memoryId:s.name,commitSeq:0},
      payload:{content:`${s.name} ${s.description}`},s})),query,3);
    return matches.map(({s},i)=>({key:s.name,label:`S${i+1}`,text:s.description,version:hashes.get(s.name)??''}));
  };
}

// Only explicit transient failures are eligible for one independent retry. A corrupt
// signature, stale permission, unavailable policy or unclassified exception is fatal.
export async function retrieve(search:Search) {
  for (let i=0;;i++) {
    try {return {items:await search(),retries:i,failed:false};}
    catch (e) {
      if (!['ETIMEDOUT','EAGAIN','EBUSY','EMFILE'].includes((e as NodeJS.ErrnoException)?.code??'')) throw e;
      if (i===1) return {items:[],retries:1,failed:true};
    }
  }
}
export type Proof = { receipt:CheckReceipt; candidates:Candidate[]; binding:string };
const genuine=new WeakSet<Proof>();
// Only this function can mint an in-process capability. Neither a serialized ledger
// row nor model-supplied text is accepted as evidence of a completed search.
export async function inspect(binding:string, delivery:string, trigger:CheckReceipt['trigger'], skills:Search, memory:Search,
  trusted:()=>boolean):Promise<Proof> {
  const at=Date.now();
  if (!trusted()) throw new Error(denied);
  const s=await retrieve(skills);
  if (!trusted()) throw new Error(denied);
  const m=await retrieve(memory);
  if (!trusted() || (s.failed && m.failed)) throw new Error(denied);
  const candidates=[...s.items,...m.items];
  const receipt:CheckReceipt={id:randomUUID(),delivery,at,trigger,skills:s.items.length,memories:m.items.length,
    state:candidates.length?'waiting':'passed',loaded:0,adopted:0,skipped:0,retries:s.retries+m.retries,
    elapsed:Math.max(0,Date.now()-at),...(s.failed?{degraded:'skill' as const}:m.failed?{degraded:'memory' as const}:{})};
  const proof={binding,candidates,receipt:Object.freeze(receipt)};
  genuine.add(proof);
  return proof;
}
export function authorized(proof:Proof|undefined,binding:string) {
  return !!proof && genuine.has(proof) && proof.binding===binding && proof.receipt.state==='passed';
}
export async function decide(proof:Proof,binding:string,raw:unknown,load:(candidate:Candidate)=>Promise<string>) {
  const request=decisionSchema.parse(raw);
  if (!genuine.has(proof) || proof.binding!==binding || proof.receipt.state!=='waiting' || request.ticket!==proof.receipt.id)
    throw new Error(denied);
  const use=new Set(request.use);
  const picks=proof.candidates.filter(x=>use.has(x.label));
  const skipped=proof.candidates.length-picks.length;
  if (picks.length!==request.use.length || (!!skipped!==!!request.skipReason)) throw new Error(denied);
  const content=[];
  for (const candidate of picks) {
    const body=await load(candidate);
    if (!body || (candidate.label.startsWith('S') && digest(body)!==candidate.version)) throw new Error(denied);
    content.push({ref:candidate.label,body});
  }
  const next:Proof={...proof,receipt:Object.freeze({...proof.receipt,state:'passed' as const,skipped,
    adopted:picks.length, loaded:picks.filter(x=>x.label.startsWith('S')).length,
    ...(request.skipReason?{reason:request.skipReason}:{})})};
  genuine.delete(proof);
  genuine.add(next);
  return {next,content};
}

export function question(input:string) {
  // Group history and the roster must not dominate the current delivery's query.
  const marker='\n{"earlierContentOmitted":';
  const pos=input.indexOf(marker);
  if (pos>=0) {
    try {
      const parsed=JSON.parse(input.slice(pos+1));
      if (typeof parsed.question==='string') return parsed.question;
    } catch { /* Use the admitted input below. */ }
  }
  return input;
}
