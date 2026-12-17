import { z } from 'zod';
import { botKeySchema } from './identity.js';
import { roleAliases, type BuiltinRole } from './builtin-team.js';

import { hasCredential } from './secrets.js';
export function modelLabel(value?:string) {
  if (!value || value.length>128 || /[\r\n@\\]|:\/\/|^\/|\.\.\/|^ACP · default$/iu.test(value) || hasCredential(value))return;
  return value;
}

export const workTopic = z.enum(['runtime','progress','tasks','team-overview']);
export type WorkTopic = z.infer<typeof workTopic>;
export const workQuery = z.strictObject({ topic:workTopic, bot:botKeySchema.optional() });
export type WorkQuery = z.infer<typeof workQuery>;
const workItem = z.strictObject({
  kind:z.enum(['chat','group','dispatch','peer','background','schedule','team','ticket']),
  state:z.enum(['running','queued','stopping','unknown','input','approval','review','failed','stopped','replied']),
  at:z.number().optional(), engine:z.string().optional(), model:z.string().optional(), session:z.string().optional(),
  phase:z.enum(['thinking','command','editing']).optional(), title:z.string().optional(),
});
export type WorkItem=z.infer<typeof workItem>;
export const workSummary = z.strictObject({
  bot:botKeySchema, name:z.string(), at:z.number(), engine:z.string(), selected:z.string().optional(),
  last:z.string().optional(), lastAt:z.number().optional(), partial:z.boolean(), items:z.array(workItem),
  main:z.string().optional(),
});
export type WorkSummary=z.infer<typeof workSummary>;
type Entry={id:string;createdAt:number;name:string;builtinRole?:BuiltinRole};
export const workIntent=(raw:string)=>{
  const text=raw.normalize('NFKC').trim().replace(/[?!。!！.]+$/u,'').trim();
  if(!text||text.length>160||/[\r\n,，;；。?!「」"'“”]/u.test(text))return;
  const clean=text.replace(/^(?:请|麻烦)?(?:你)?(?:帮我)?(?:问问|问一下|问下|问|看看|看一下|看下|查看|查一下|查下|查询|告诉我|向)?\s*[@]?\s*/u,'');
  if(/^(?:(?:现在|目前|当前)?(?:有哪些|哪些|所有|全部)(?:的)?\s*(?:bots?|机器人|队友)(?:都)?(?:在忙|在工作|的?工作状态|的?进度|在干什么)|团队(?:的)?(?:工作)?(?:概览|状态|进度|情况)|team (?:overview|status)|who is busy)$/iu.test(clean))return {topic:'team-overview' as const};
  const cn=/^(.+?)(?:的)?(?:查询|询问|了解)?(?:当前|目前|现在|正在|最近)?(?:在)?(?:的)?\s*(?:(?:用|使用|运行|接入|配置)(?:的)?(?:是)?)?(什么模型|哪个模型|哪种模型|模型(?:是什么|是哪个)?|执行引擎(?:是什么)?|什么引擎|哪个引擎|引擎|(?:工作|任务)?(?:进展|进度|状态|情况)(?:如何|怎样|怎么样|怎么样了|到哪了)?|忙(?:吗|什么|不忙|什么呢)|空闲吗|有空吗|做什么|干什么|有哪些任务|任务列表|(?:有哪些|的|有什么)?后台任务|任务)$/u.exec(clean);
  const en=/^(?:what (?:model|engine) (?:is|does) (.+?) (?:use|using)|(?:status|progress|tasks|model|engine) (?:of|for) (.+?)|what is (.+?) (?:working on|doing))$/iu.exec(clean);
  const name=(cn?.[1]??en?.[1]??en?.[2]??en?.[3])?.trim();
  if(!name)return;
  const key=cn?.[2]??clean;
  const topic:WorkTopic=/模型|引擎|model|engine/iu.test(key)?'runtime':/任务列表|后台任务|有哪些任务|tasks/iu.test(key)?'tasks':'progress';
  return {topic,name};
};
export function resolveWork(text:string,bots:readonly Entry[]):WorkQuery|undefined {
  const intent=workIntent(text);
  if(!intent)return;
  if(intent.topic==='team-overview')return {topic:intent.topic};
  const matches=bots.filter(b=>[b.id,b.name,...roleAliases(b.builtinRole)].some(alias=>
    alias.normalize('NFKC').toLowerCase()===intent.name?.toLowerCase()));
  const bot=matches[0];
  if(!bot||matches.length!==1)return;
  return {topic:intent.topic,bot:{botId:bot.id,botCreatedAt:bot.createdAt}};
}
