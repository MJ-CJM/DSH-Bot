import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session';
import type { Context } from '@deepseek-ai/cordis';
import type { GroupDelivery } from '../../shared/groups.js';
import type { TaskMetric } from '../../shared/task-records.js';
import { observedModelUsage } from '../proactive/model-budget.js';

export function measureTask(id:string, events:readonly SessionEvent[]): TaskMetric {
  const models=new Set<string>(), calls=new Map<string,string>(), failures=new Set<string>();
  const decisions=new Set<string>(), asked=new Set<string>(), answers=new Set<string>();
  let input=0, output=0, measured=0, unknown=0;
  for (const event of events) {
    if (event.type==='assistant/message' || event.type==='assistant/attempt') {
      if (event.type==='assistant/message') {
        const s=event.data.message.source;
        if (s.model) models.add([s.provider,s.model].join('/'));
      }
      const chunk=event.data.stream?.findLast(r=>r.type==='chunk' && r.chunk.type==='usage');
      const usage=observedModelUsage(event.type==='assistant/message' ? event.data.usage :
        chunk?.type==='chunk' && chunk.chunk.type==='usage' ? chunk.chunk.usage : undefined);
      if (!usage) { unknown++; continue; }
      measured++; input+=usage.inputTokens; output+=usage.outputTokens;
    } else if (event.type==='tool/call') {
      calls.set(event.data.callId,event.data.name);
    } else if (event.type==='tool/result') {
      const key=event.data.message.toolCallId;
      if (!calls.has(key)) continue;
      if (event.data.message.isError || event.data.error) failures.add(key);
      else if (calls.get(key)==='ask_user_question') answers.add(key);
    } else if (event.type==='approval/asked') asked.add(event.data.id);
    else if (event.type==='approval/decided' && asked.has(event.data.id)) decisions.add(event.data.id);
  }
  const tools=new Map<string,TaskMetric['tools'][number]>();
  for (const [key,name] of calls) {
    const row=tools.get(name) ?? {name,count:0,failures:0};
    row.count++; if (failures.has(key)) row.failures++;
    tools.set(name,row);
  }
  return {id,calls:calls.size,failures:failures.size,models:[...models],input,output,measured,unknown,
    decisions:decisions.size,answers:answers.size,tools:[...tools.values()]};
}

/** Read native receipts only in the owner's detail request. Never serialize raw events. */
export async function taskMetrics(ctx:Context,parent:string,deliveries:GroupDelivery[],signal?:AbortSignal) {
  const seen=new Set<string>(), metrics:TaskMetric[]=[];
  for (const d of deliveries) {
    signal?.throwIfAborted();
    const id=d.childSessionId;
    if (d.reasonCode==='message-published' || /^group-message:[a-f0-9]{64}$/u.test(d.id)) continue;
    if (!id || id===parent || d.privateActivity || d.joinedDeliveryId || seen.has(id)) continue;
    try {
      const reader=await ctx.get('sessionPersistence')?.open(SessionId(id),'read');
      if (!reader) continue;
      try {
        if (reader.header.parentSession!==parent || reader.header.agentPreset!==d.presetId) continue;
        const {events}=await reader.read(Number(reader.inheritedEventCount));
        if (!events.length) continue;
        seen.add(id);
        metrics.push(measureTask(d.id,events));
      } finally { await reader.close(); }
    } catch { /* Missing, cleaned or unavailable sessions must never look like zero cost. */ }
  }
  return metrics;
}
