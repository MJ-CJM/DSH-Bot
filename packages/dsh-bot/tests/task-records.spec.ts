import { describe, expect, it } from 'vitest';
import type { SessionEvent } from '@deepseek-ai/dsh-session';
import { amend, deriveBook, recordsEnabled } from '../lib/host/groups/task-records.js';
import { measureTask } from '../lib/host/groups/task-metrics.js';
import { GroupsRemote } from '../lib/host/groups/remote.js';
import type { GroupState } from '../lib/host/groups/state.js';
import type { GroupRecord, GroupTurn, GroupMessage } from '../lib/shared/groups.js';
import type { TaskBook } from '../lib/shared/task-records.js';

const initial={revision:0,rows:[]};
function fixture(texts:string[]) {
  const turns:GroupTurn[]=texts.map((_,index)=>({
    id:`turn-${index}`,group:{groupId:'group',groupCreatedAt:1},mode:'natural',state:'running',
    operationId:`op-${index}`,requestDigest:'digest',inputMessageId:`text-${index}`,inputSeq:index,
    revision:1,createdAt:index,updatedAt:index,schemaVersion:1,membershipRevision:1,contextThroughSeq:0,orderedMemberIds:[],
  }));
  const messages:GroupMessage[]=turns.map((t,i)=>({id:t.inputMessageId,turnId:t.id,at:i,seq:i,text:texts[i]??'',authorKind:'user'}));
  return {turns,messages,read:(book:TaskBook=initial)=>deriveBook(book,turns,messages)};
}
describe('A2H task ledger',()=>{
  it('keeps progress, repair, retesting and a requirement on one stable root',()=>{
    const f=fixture(['帮我迁移 DiceRoller','要求 UI 保持一致','进度如何','按钮位置不对','再跑一次测试','谢谢']);
    const saved=f.read();
    expect(saved.rows.map(x=>x.kind)).toEqual(['new','supplement','progress','repair','verify','chat']);
    expect(saved.rows.slice(0,5).every(x=>x.root==='turn-0')).toBe(true);
    expect(JSON.stringify(saved)).not.toContain('DiceRoller');
    f.turns.reverse();
    expect(f.read(saved)).toEqual(saved);
  });
  it('keeps concurrent projects isolated, honors explicit links and never guesses across projects',()=>{
    const f=fixture(['迁移 AlphaApp','再帮我迁移 BetaApp','现在进度怎么样了','继续 AlphaApp','查一下任务 #2','再看一下']);
    const last=f.turns.at(-1);
    if (!last) throw new Error();
    last.replyTo='answer';
    f.messages.push({id:'answer',seq:8,at:12,turnId:'turn-0',text:'report',authorKind:'bot'});
    const book=f.read();
    expect(book.rows.map(r=>r.root)).toEqual(['turn-0','turn-1','turn-2','turn-0','turn-1','turn-0']);
    expect(book.rows[2]?.kind).toBe('pending');
    expect(book.rows.at(-1)?.source).toBe('reply');
  });
  it('does not classify messages from bots as owner tasks',()=>{
    const f=fixture(['创建项目','新的任务']);
    for(const m of f.messages)m.authorKind='bot';
    expect(f.read().rows).toEqual([]);
  });
  it('drops a removed source instead of retaining private messages',()=>{
    const f=fixture(['迁移 One','补充要求']);const saved=f.read();f.messages.shift();
    expect(f.read(saved).rows.some(r=>r.turnId==='turn-0'||r.root==='turn-0')).toBe(false);
  });
  it('preserves owner choices on restart without touching messages and rejects stale changes',()=>{
    const f=fixture(['迁移 One','要求完全一致','迁移 Two']);
    const edit={action:'split' as const,revision:0,turnId:'turn-1'};
    const a=amend(f.read(),edit);
    expect(a.rows[1]?.root).toBe('turn-1');
    expect(()=>amend(a,edit)).toThrow();
    const b=amend(a,{action:'merge',revision:1,turnId:'turn-1',target:'turn-2'});
    expect(f.read(b)).toEqual(b);
    expect(()=>amend(b,{action:'merge',revision:2,turnId:'turn-2',target:'another-group'})).toThrow();
    expect(()=>amend(b,{action:'merge',revision:2,turnId:'turn-2',target:'turn-2'})).toThrow();
    expect(f.messages[1]?.text).toBe('要求完全一致');
  });
  it('keeps tool details private and deduplicates human approvals and tool results',()=>{
    const events=[
      {type:'tool/call',data:{callId:'x',name:'bot_memory_search',arguments:'PRIVATE_QUERY'}},
      {type:'tool/result',data:{message:{toolCallId:'x',isError:true,content:'PRIVATE_RESULT'}}},
      {type:'tool/result',data:{message:{toolCallId:'x',isError:true}}},
      {type:'tool/call',data:{callId:'a',name:'ask_user_question'}},
      {type:'tool/result',data:{message:{toolCallId:'a',content:'PRIVATE_ANSWER'}}},
      {type:'approval/asked',data:{id:'approval'}},
      {type:'approval/decided',data:{id:'approval'}},
      {type:'approval/decided',data:{id:'approval'}},
      {type:'assistant/message',data:{message:{source:{provider:'local',model:'fixture'}},usage:{inputTokens:20,cacheReadTokens:5,outputTokens:4,totalTokens:29}}},
      {type:'assistant/attempt',data:{}},
    ] as unknown as SessionEvent[];
    const r=measureTask('run',events);
    expect(r).toMatchObject({calls:2,failures:1,decisions:1,answers:1,input:25,output:4,unknown:1,measured:1});
    expect(JSON.stringify(r)).not.toContain('PRIVATE');
  });
  it('supports ordinary leader groups independently of private skills',()=>{
    const state={taskRecords:{},registry:{config:{selfSkillBotIds:['leader']}}} as unknown as GroupState;
    const g={leader:{botId:'leader'}} as GroupRecord;
    expect(recordsEnabled(state,g)).toBe(true);
    expect(recordsEnabled(state,{...g,leader:undefined})).toBe(false);
    expect(recordsEnabled(state,{...g,leader:{botId:'other',botCreatedAt:1}})).toBe(true);
  });
  it('denies non-owner task reads and edits before any records are loaded',async()=>{
    const peer=Object.assign(Object.create(GroupsRemote.prototype),{ctx:{invocation:{peer:{principal:{kind:'bot'}}}}}) as GroupsRemote;
    const key={groupId:'group',groupCreatedAt:1};
    await expect(peer.taskDetails(key,'x')).rejects.toThrow('Owner access required');
    await expect(peer.adjustTask(key,{action:'split',turnId:'x',revision:1})).rejects.toThrow('Owner access required');
  });
});
