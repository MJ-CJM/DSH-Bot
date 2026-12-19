import { z } from 'zod';
import { resourceId } from './identity.js';

const key=z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/u);
const version=z.number().int().positive();
export const stepSpec=z.strictObject({
  key, to:resourceId, text:z.string().trim().min(1).max(4000),
  after:z.array(key).max(32).default([]),
  criteria:z.string().trim().min(1).max(512),
  file:z.string().trim().min(1).max(512).optional(),
  reviewer:resourceId.optional(), independent:z.boolean().default(false), replaces:version.optional(),
});
export const planInput=z.array(stepSpec).min(1).max(32);
export type StepSpec=z.output<typeof stepSpec>;
export const planStates=['waiting','ready','queued','running','submitted','review','blocked','stale','cancelled','unknown'] as const;
export const stepRecord=stepSpec.omit({text:true,criteria:true,replaces:true}).extend({
  turnId:resourceId, attempt:version, delivery:resourceId, request:z.string().min(1),
  hash:z.string().length(64), automatic:z.boolean(), state:z.enum(planStates),
  inputs:z.array(z.strictObject({key,version:z.string().length(64)})),
  verification:z.strictObject({
    delivery:resourceId, version:z.string().length(64),
    verdict:z.enum(['pass','fail']).optional(), output:z.string().optional(),
  }).optional(),
  version:z.string().length(64).optional(), reason:z.string().max(160).optional(),
  accepted:z.number().optional(), output:z.string().optional(), createdAt:z.number(),
});
export type StepRecord=z.infer<typeof stepRecord>;
export function latestSteps(rows:readonly StepRecord[]) {
  const result=new Map<string,StepRecord>();
  for (const r of rows) if ((result.get(r.key)?.attempt??0)<r.attempt) result.set(r.key,r);
  return result;
}
export function topological<T extends Pick<StepRecord,'key'|'after'>>(rows:Map<string,T>) {
  const active=new Set<string>(),done=new Set<string>(),order:T[]=[];
  const visit=(id:string)=>{
    const row=rows.get(id);
    if (!row) throw new Error('Unknown prerequisite');
    if (done.has(id)) return;
    if (active.has(id)) throw new Error('Dependency cycle');
    if (new Set(row.after).size!==row.after.length) throw new Error('Duplicate prerequisite');
    active.add(id);
    for (const ref of row.after) visit(ref);
    active.delete(id);done.add(id);order.push(row);
  };
  for (const id of rows.keys()) visit(id);
  return order;
}
