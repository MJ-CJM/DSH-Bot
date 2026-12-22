import { describe, expect, it } from 'vitest';
import { discussionOrder, discussionSteps } from '../src/host/groups/discussion.js';
import { discussionComplete, completedSpeeches, requestedRounds } from '../src/shared/discussion-progress.js';
import type { GroupDelivery, GroupMember, GroupTurn } from '../src/shared/groups.js';

describe('owner-requested exchanges', () => {
  it.each([
    ['@总管 Bot 重新开始三轮讨论，你来主持',3],
    ['重新开始三轮讨论，不要中途停下',3],
    ['请主持三轮辩论，主题是「AI 是否有助于人类历史发展？」',3],
    ['请主持三轮辩论，主题是 AI 是否有用？',3],
    ['开始三轮讨论。辩题：是否应取消考试？',3],
    ['让他们辩论三轮，主题是 AI',3],
    ['@chief: 组织两轮红蓝对抗讨论',2],
    ['讨论１２轮',12],['开展十一轮讨论',11],
    ['Please host a 3-round debate on AI',3],['Run 2 rounds of discussion',2],
    ['Host a 3-round debate on whether AI helps?',3],
  ] as const)('parses %s', (prompt,n) => expect(requestedRounds(prompt)).toBe(n));

  it.each(['三轮讨论？','三轮讨论，结果是什么？','@gamma 三轮讨论结束了吗？','请不要开始三轮讨论','三轮讨论的结论是什么？',
    '三轮讨论不用再开了','请发三轮讨论纪要','“开始三轮讨论”是什么意思','> 请开始三轮讨论',
    '过去的讨论\n开始三轮讨论','`开始三轮讨论`','去年 3 轮比赛','Stop the 2-round discussion',
    '三轮讨论，谁赢了？','三轮讨论，进行到哪一步了？','三轮讨论，是否已经结束？','三轮讨论，主题是什么？',
    '开始三轮讨论。先别执行','开始三轮讨论\n暂不开始','开始三轮讨论，先不要实际执行',
    '请主持三轮辩论，主题是 AI 是否有用？先别执行。','Run 2 rounds of discussion on AI. Do not start.',
    '开始三轮辩论，先别执行','开始三轮讨论，暂不开始','继续','三轮辩论怎么主持'])(
    'does not schedule an exchange from %s', text => expect(requestedRounds(text)).toBeUndefined());

  it('orders all enabled speakers for each round, with a single prerequisite per reply', () => {
    const members = ['a','chair','gone','b','c'].map((id,order)=>({id,order,enabled:id!=='gone'} as GroupMember));
    const d = discussionOrder('讨论两轮','chair',members.reverse(),7);
    expect(d).toEqual({rounds:2,memberIds:['a','b','c']});
    if (!d) throw new Error('Missing discussion');
    const steps = discussionSteps(d);
    expect(steps.map(s=>s.to)).toEqual(['a','b','c','a','b','c']);
    for (const [i,step] of steps.entries()) expect(step.after).toEqual(i ? [steps[i-1]?.key] : []);
    expect(()=>discussionOrder('讨论两轮','chair',members,6)).toThrow('budget-exhausted');
  });

  it('requires a published chair opening, consecutive unique receipts and a final decision', () => {
    const t={id:'turn',discussion:{rounds:2,memberIds:['a','b']},leaderMemberId:'chair'} as GroupTurn;
    const rows=['chair','a','b','a','b','chair'].map((memberId,ordinal)=>({
      id:`${memberId==='chair'?'chair:':'work:'}${ordinal}`, ordinal, memberId, turnId:'turn', automatic:ordinal>0,
      state:'completed', stopReason:'completed',outputMessageId:`r${ordinal}`,outputSeq:ordinal,
    } as GroupDelivery));
    expect(discussionComplete(t,rows)).toBe(true);
    for (const where of [0,2,5]) for (const reasonCode of ['member-reported-blocker','export-rejected','export-approval-required']) {
      const held = rows.map((r,i)=>i===where ? {...r,reasonCode} : r);
      expect(discussionComplete(t,held)).toBe(false);
    }
    expect(completedSpeeches(t,rows.map(r=>r.ordinal===3?{...r,outputMessageId:'r1'}:r))).toBe(2);
    expect(discussionComplete(t,rows.slice(0,-1))).toBe(false);
  });
});
