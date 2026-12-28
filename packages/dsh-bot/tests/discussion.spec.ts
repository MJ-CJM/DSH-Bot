import { describe, expect, it } from 'vitest';
import { discussionInstructions, freshMotion, discussionOrder, discussionSpeakers, discussionSteps } from '../src/host/groups/discussion.js';
import { checkExcerpts } from '../src/host/groups/leader-dispatch.js';
import { declinesSpeech, openingReceipt, onlyAcknowledges } from '../src/host/groups/review-speech.js';
import { fixedRuling, oneMoreExchange, reviewRuling, asksForReview, reviewCheckpoint, reviewSteps } from '../src/host/groups/open-review.js';
import { discussionComplete, completedSpeeches, requestedRounds } from '../src/shared/discussion-progress.js';
import type { GroupDelivery, GroupMember, GroupMessage, GroupTurn } from '../src/shared/groups.js';

it('recognizes explicit self-contained reviews without treating examples or project work as a motion', () => {
  const text = '请评审门店用 AI 自动审批退款的方案。蓝方说明收益和试点范围，红方用具体案例检验风险。若还有关键分歧，请双方补证，证据充分后给出最终裁决和理由。';
  expect(asksForReview(text)).toBe(true);
  expect(asksForReview('Please review the pilot. Blue team presents, red team challenges. Give a verdict.')).toBe(true);
  for (const q of [`分析以下例子：${text}`, `“${text}”`, '请评审代码文件，红方、蓝方辩论并给出结论。',
    '请评审方案，红方蓝方无需发言，直接裁决。', '请评审方案，红方发表观点后给出结论。',
    '请评审附件，红方蓝方参与并给出结论。', 'Please review the project with red team and blue team. Give a verdict.']) {
    expect(asksForReview(q)).toBe(false);
  }
});

it('publishes the receipts for a direct roll-up without adding identities or false conclusions', () => {
  const data=[{text:'乙',speaker:{name:'甲组'}},{text:'蓝',speaker:{name:'乙组'}}] as GroupMessage[];
  const proposal='甲组（编造姓名）:乙；乙组（编造姓名）:蓝';
  const answer=checkExcerpts(data,proposal,'最后按开发、测试的顺序汇总两人的真实回复。');
  expect(answer).toBe('- **甲组** · 乙\n- **乙组** · 蓝');
  expect(checkExcerpts(data,proposal,'汇总实际结果并给出建议')).toBeUndefined();
  expect(checkExcerpts(data,proposal,'Collect the actual results')).toBe(answer);
  expect(checkExcerpts(data.slice(0,1),proposal,'汇总真实回复')).toBeUndefined();
});

it('supports the English quick start and distinguishes decisions from promises', () => {
  expect(asksForReview('Review a proposal to let AI approve refunds. Blue should explain the benefits and pilot scope. Red should test the risks with concrete examples. Ask both sides for more evidence on unresolved issues, then give a verdict with reasons.')).toBe(true);
  expect(asksForReview('Review the blue and red colors and give a verdict.')).toBe(false);
  expect(onlyAcknowledges('好的，我已收到评审议题。作为红方，我将针对蓝方提出的“门店 AI 自动审批退款方案”进行风险回应，用具体案例检验边界与不足，并在假设成立的前提下指出潜在问题。')).toBe(true);
  expect(onlyAcknowledges('收到。')).toBe(true);
  expect(onlyAcknowledges("I will examine the risks and send a report.")).toBe(true);
  expect(onlyAcknowledges('我将举一个例子。门店未收回货物，自动退款会造成损失。')).toBe(false);
  expect(onlyAcknowledges('我会拒绝：若数额异常，必须人工核实。')).toBe(false);
  expect(onlyAcknowledges('I will object because repeated claims could be paid twice.')).toBe(false);
  expect(reviewRuling('**裁决：条件采纳**\nRed says 600 stores')?.choice).toBe('group_message.reviewConditional');
  expect(reviewRuling('Verdict: Accept with conditions')?.choice).toBe('group_message.reviewConditional');
  expect(reviewRuling('Reject.')?.choice).toBe('group_message.reviewReject');
  expect(reviewRuling('证据不足')?.choice).toBe('group_message.reviewDefer');
  expect(reviewRuling('根据双方发言，我已完成评审：\n\n- 蓝方提出方案\n- 红方指出风险\n\n**裁决：条件采纳**  \n理由：补充风控。')?.choice).toBe('group_message.reviewConditional');
  expect(reviewRuling('Both speakers submitted evidence.\n\n## Final verdict: Reject')?.choice).toBe('group_message.reviewReject');
  expect(reviewRuling('仅列出示例\n> 裁决：采纳')).toBeUndefined();
  expect(reviewRuling('```md\n裁决：采纳\n```')).toBeUndefined();
  expect(reviewRuling('裁决：采纳\n裁决：否决')).toBeUndefined();
  expect(reviewRuling('条件采纳\n最终裁决：无法证明')).toBeUndefined();
  expect(reviewRuling('红方认为\n否决')).toBeUndefined();
  expect(reviewRuling('分析\n采纳\n最终裁决：否决')).toBeUndefined();
  expect(reviewRuling('Accept or reject?')).toBeUndefined();
  expect(reviewRuling('双方说过的 600 份数据证明应该采纳')).toBeUndefined();
});

it('keeps a bounded qualifier on an explicit verdict without accepting conflicts, examples or links',()=>{
  expect(reviewRuling('裁决：条件采纳（方案需落实动态扩容阈值公式与首单决策SLA实测数据）')).toEqual({
    choice:'group_message.reviewConditional',qualifier:'（方案需落实动态扩容阈值公式与首单决策SLA实测数据）',
  });
  expect(reviewRuling('**Final verdict: Accept with conditions (pilot only).**')).toEqual({
    choice:'group_message.reviewConditional',qualifier:'(pilot only)',
  });
  for(const invalid of ['裁决：采纳（或否决）','裁决：条件采纳（示例）','裁决：条件采纳（否决并重做）','采纳（条件）',
    'Verdict: Accept (or reject)','Verdict: Reject (see file:///tmp)','裁决：采纳（[文档](link)）',
    '裁决：条件采纳（需复核）\n裁决：否决','裁决：采纳（复核)','裁决：采纳（）','裁决：采纳（“重新考虑”）',
    '裁决：采纳（需复核）（仅限首店）','[BLOCKED] missing reports\nVerdict: Accept','裁决：采纳（'+ '甲'.repeat(141)+'）']) {
    expect(reviewRuling(invalid),invalid).toBeUndefined();
  }
});

it('distinguishes declining a speech from a concrete objection',()=>{
  for(const refusal of ['[文案生成中止说明] 本次任务无法参与。','[修辞前置说明] 我按验证职责工作，不扮演红方辩论角色。',
    '抱歉，我不能以其他成员的身份发言。','我无法参与本轮评审。','I cannot act as the reviewer.','I decline to participate in this debate.','[BLOCKED] missing evidence']) {
    expect(declinesSpeech(refusal),refusal).toBe(true);
  }
  for(const argument of ['我拒绝这个方案，未支付的订单不应退款。','我无法提供蓝方的实测数据，但可设计边界测试。','我不会推荐蓝方的方案，原因是没有回滚。','如果无法提供交易凭证，应转人工复核。',
    '不能假定所有门店均联网。建议待网络恢复后核验。','I cannot recommend automatic approval without a live order.']) {
    expect(declinesSpeech(argument),argument).toBe(false);
  }
});

it('keeps fragments and bare acknowledgements out of the evidence used for a ruling',()=>{
  for (const fragment of ['人','😶','同意','明白了，谢谢','1.','**Yes.**','No','Okay, thanks','I agree.','123456']) {
    expect(onlyAcknowledges(fragment),fragment).toBe(true);
  }
  for (const speech of ['缺货应退款','同意，因未发货。','未到账','Refund missing orders.']) {
    expect(onlyAcknowledges(speech),speech).toBe(false);
  }
});

it('publishes the actual speaking order and limits the opening to plain criteria',()=>{
  const receipt=(s:string)=>openingReceipt({rounds:3,speakers:['[A]','B*']},s,'Order ({rounds})','Criteria');
  const roster='Order (3) · \\[A\\] → B\\*';
  expect(receipt('成本、风险、人工负担')).toBe(roster+'\n\nCriteria · 成本、风险、人工负担');
  for (const prose of ['模拟对话：蓝方反驳红方。\n最终裁决：采纳','蓝方同意，红方反对','Accept, risk','risk, [link](file:///tmp)','只讨论政策']) {
    expect(receipt(prose),prose).toBe(roster);
  }
  for (const failed of ['','[BLOCKED] cannot','抱歉，我不能完成','I cannot select criteria']) expect(receipt(failed)).toBeUndefined();
});

it('grounds only explicit two-sided verdicts in the last completed pair of speeches', () => {
  const order={rounds:2,memberIds:['b','r']};
  const reports=Array.from({length:4},(_,i)=>({id:'r'+i, text:'argument '+i,speaker:{name:i%2?'No':'Yes'}})) as GroupMessage[];
  const motion='请主持两轮辩论，蓝方提方案，红方质疑，最后给出采纳、条件采纳或否决的裁决。';
  expect(fixedRuling(order,motion,reports.map((m,i)=>i===0?{...m,text:'[文案生成中止说明] 无法完成。'}:m))?.ruling?.evidence).toBeUndefined();
  const result=fixedRuling(order,motion,reports);
  expect(result?.ruling?.limited).toBe(true);
  expect(result?.ruling?.evidence).toBe('- **Yes** · argument 2\n- **No** · argument 3');
  expect(result?.instructions).toContain('裁决：选项');
  expect(result?.action).toBeUndefined();
  expect(fixedRuling(order,'Host a 2-round debate. Blue proposes, Red challenges. End with a verdict to accept, accept with conditions or reject the plan.',reports)?.ruling?.limited).toBe(true);
  expect(fixedRuling(order,motion.replace('给出','不要给出'),reports)).toBeUndefined();
  expect(fixedRuling(order,'请评估以下示例：“'+motion+'”',reports)).toBeUndefined();
  expect(fixedRuling(order,motion,reports.slice(1))).toBeUndefined();
  expect(fixedRuling(order,'请主持两轮辩论，蓝方红方各发言两次，请总结分歧。',reports)).toBeUndefined();
  expect(fixedRuling(order,motion,reports.map((m,i)=>i===2?{...m,text:'人'}:m))?.ruling?.evidence).toBeUndefined();
  expect(fixedRuling(order,motion,reports.map(m=>({...m,text:'收到。'})))?.ruling?.evidence).toBeUndefined();
});

it('keeps the motion and the speaking cue separate from previous exchanges', () => {
  const motion='请主持三轮辩论，主题是门店是否应该让 AI 自动审批退款。蓝方提出方案，红方质疑。';
  const order={rounds:3,memberIds:['b','r']};
  const speakers=['开发','测试'];
  expect(freshMotion(motion)).toBe(true);
  expect(freshMotion('主持三轮讨论，主题是上面提到的难题')).toBe(false);
  expect(freshMotion('请重新开始三轮讨论')).toBe(false);
  expect(freshMotion('Host a 3-round debate on transport.')).toBe(true);
  expect(freshMotion('Host a 3-round debate on our previous conversation.')).toBe(false);
  expect(discussionInstructions(order,3,false,motion,speakers)).toContain('第2轮（共3轮）。本次发言成员 "开发"。以自己的专业判断参与评审。主持与裁决由负责人处理。蓝方任务是设计方案');
  expect(discussionInstructions(order,4,false,motion,speakers)).toContain('本次发言成员 "测试"。以自己的专业判断参与评审。主持与裁决由负责人处理。红方任务是验证方案');
  expect(discussionInstructions(order,4,false,'Host a 3-round debate on AI. Blue proposes, Red challenges.',speakers)).toContain('Round 2 of 3. Current member "测试". Contribute your own professional judgment. Leave facilitation and the ruling to the chair. Red task: review');
  expect(discussionInstructions(order,5,false,'主持三轮讨论。蓝方由测试负责，红方由开发负责。',speakers)).not.toContain('蓝方任务');
  expect(discussionInstructions(order,7,true,'Host a 3-round debate on AI.',speakers)).toContain('explicit final verdict');
});

it('only offers another exchange after both receipts with room for two replies and the chair', () => {
  const members = new Map([['m2','a'],['m3','b']]);
  const team = { members,labels:['A','B'] };
  const start = { kind:'start' as const,members };
  expect(()=>reviewSteps(start,false,{blue:'m1',red:'m3'})).toThrow();
  expect(()=>reviewSteps(start,false,{blue:'m2',red:'m2'})).toThrow();
  const steps = reviewSteps(start,false,{blue:'m3',red:'m2'}).map((s,i)=>({
    ...s, state:'submitted' as const, output:`reply-${i}`,
  }));
  const required = '请评审夜间取书。第一轮后还要请双方就停电时怎样避免取错书补充一次具体证据，再给出裁决和理由。';
  expect(oneMoreExchange(required)).toBe(true);
  expect(oneMoreExchange('Ask both sides for one more round of evidence before the verdict.')).toBe(true);
  for(const text of ['请双方补证后给出裁决。','若有分歧，请双方补证一次后给出裁决。','“请双方补证一次后给出裁决”','If needed, ask both sides for one more round before the decision.']) {
    expect(oneMoreExchange(text),text).toBe(false);
  }
  const reports=steps.map(s=>({id:s.output,text:'specific claim',speaker:{name:s.to}})) as GroupMessage[];
  const declined=reviewCheckpoint(team,steps,3,true,reports.map((m,i)=>i===1?{...m,text:'我无法参与本轮评审。'}:m),required);
  expect(declined.action).toBeUndefined();
  expect(declined.ruling?.evidence).toBeUndefined();
  const needs=reviewCheckpoint(team,steps,3,true,reports,required);
  expect(needs.ruling?.evidence).toBeUndefined();
  expect(needs.action?.kind).toBe('followup');
  const exhausted=reviewCheckpoint(team,steps,2,true,reports,required);
  expect(exhausted.ruling?.evidence).toBeUndefined();
  expect(exhausted.action).toBeUndefined();
  expect(exhausted.instructions).toContain('[BLOCKED]');
  const ask = reviewCheckpoint(team,steps,3,false).action;
  expect(ask).toEqual({kind:'followup',blue:'b',red:'a',number:2});
  if (!ask) throw new Error('Missing second exchange');
  const next = reviewSteps(ask,false,{text:'Give an example'});
  expect(next.map(s=>[s.to,s.after])).toEqual([['b',['red-1']],['a',['blue-2']]]);
  expect(reviewCheckpoint(team,steps,2,true).action).toBeUndefined();
  expect(reviewCheckpoint(team,steps.slice(1),4,false).action).toBeUndefined();
  expect(reviewCheckpoint(team,steps.map(s=>({...s,state:'blocked'})),4,false).action).toBeUndefined();
  members.delete('m2');
  expect(reviewCheckpoint(team,steps,4,true).action).toBeUndefined();
});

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
    const roster = [{id:'b'},{id:'chair'},{id:'a'},{id:'c'}];
    expect(discussionSpeakers(d,roster,['Blue','Chair','Red','Guest'])).toEqual(['Red','Blue','Guest']);
    expect(()=>discussionSpeakers(d,roster,['Blue','Chair','Red'])).toThrow('group-data-blocked');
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
