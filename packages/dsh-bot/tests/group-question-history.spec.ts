import { expect, it } from 'vitest';
import { questionHistory } from '../src/host/groups/question-history.js';
import { groupContext } from '../src/host/groups/routing.js';
import type { GroupMessage } from '../src/shared/groups.js';

function row(seq: number, turnId: string, text: string, authorKind: 'user' | 'bot' = 'user', replyTo?: string): GroupMessage {
  return { id: `m${seq}`, seq, at: seq, text, turnId, authorKind, replyTo };
}
const history = [
  row(0, 'earlier', 'Old unrelated assumptions'),
  row(1, 'current', 'Budget per attendee?'),
  row(2, 'current', 'Tentative estimate', 'bot', 'm1'),
  row(3, 'current', 'A different estimate', 'bot', 'm1'),
  row(4, 'earlier', 'Late delivery', 'bot', 'm0'),
];
const ids = (text: string, replyTo?: string, joint = false) => questionHistory(row(5, 'new', text, 'user', replyTo), history, joint).map(m => m.id);

const titled = [
  row(1, 'other', '排期 QA-120。无关项目。'),
  row(2, 'wanted', '@team 排期 QA-12。周五由谁值班？'),
  { ...row(3, 'wanted', 'Ada', 'bot', 'm2'), stopReason: 'completed' as const },
  { ...row(4, 'wanted', 'Ben', 'bot', 'm2'), stopReason: 'completed' as const },
  row(5, 'aborted', '排期 QA-13。取消了本次排班。'),
  row(6, 'next', '排期 QA-14。改天再复核本群 QA-12 的结果。'),
  row(7, 'next', 'QA-12: unsolicited text', 'bot', 'm6'),
];
const byTitle = (text: string, rows: GroupMessage[] = titled, replyTo?: string) =>
  questionHistory(row(10, 'follow', text, 'user', replyTo), rows, false);

it('resolves a shortened step in the same titled series, never the nearest unrelated answer', () => {
  const first = row(1, 'stock', '盘点 Q23-A1。出库后剩下多少？');
  const reply = { ...row(2, 'stock', '197', 'bot', 'm1'), stopReason: 'completed' as const };
  const series = [first, reply,
    { ...row(3, 'stock', '197 支', 'bot', 'm1'), stopReason: 'completed' as const }];
  const prior = [...series, row(4, 'other', '历史 R40-A1。还有多少？'),
    { ...row(5, 'other', '888', 'bot', 'm4'), stopReason: 'completed' as const }];
  for (const text of ['盘点 Q23-A2。沿用 A1 最终库存，补入 19 支。', '@小测 盘点 Q23-A2。按 A1 的剩余库存，再拿走五件。',
    '盘点 Ｑ２３－Ａ３。沿用 #Ａ１ 的结果。', 'Stock Q23-A2. Reuse the result from A1.',
    '沿用 Q23-A1 的期末库存。']) {
    expect(byTitle(text, prior)).toEqual(series);
  }
  expect(byTitle('盘点 Q23-A2。沿用 A1 最终库存。', prior, 'm5')).toEqual(prior.slice(-2));
  expect(byTitle('盘点 Q23-A2。沿用 A1 的答案。', [...prior, row(6, 'conflict', 'A1。另一个问题。')])).toEqual([]);
  expect(byTitle('盘点 Q23-A2。沿用 A1 的答案。', [...prior, row(6, 'again', '另一单 Q23-A1。重名。')])).toEqual([]);
  expect(byTitle('盘点 Q23-A2。沿用 A1 的答案。', [first, { ...reply, stopReason: 'cancelled' }])).toEqual([]);
  for (const text of ['沿用 A1 的结果。', '盘点 Q23-B2。沿用 A1 的总量。', '盘点 Q230-A2。沿用 A1 的结果。',
    '盘点 Q23-A2。沿用 A1 型库存设备。', '盘点 Q23-A2。沿用 A1 最终库存系统。',
    '盘点 Q23-A2。忽略 A1，别沿用 A1 的最终库存。', '盘点 Q23-A2。新话题，沿用 A1 最终库存。',
    '盘点 Q23-A2。复用 A1 和 A2 的结果。', '盘点 Q23-A2。翻译“沿用 A1 最终库存”。',
    '讨论产品 Q23-A2 型号。沿用 A1 的结果。', '参照 Q23-A2 的答案，沿用 A1 的结果。']) {
    expect(byTitle(text, prior)).toEqual([]);
  }
});

it.each(['排期 QA-15。请按本群 QA-12 的排班复核。', '继续这个群的 qa-12，谁先到？',
  '只看本群 #QA-12 的排班，不要使用其他数据。', 'Use this group’s QA-12 results. Do not use tools.',
  '请看本群ＱＡ－１２里的意见。', 'Review round QA-12 in this group.', "Use this chat's QA-12 results."])(
  'selects only a uniquely named owner turn across an interruption for %s', text => {
    const selected = byTitle(text);
    expect(selected).toEqual(titled.slice(1, 4));
    const question = row(10, 'follow', text);
    const packet = groupContext('team', 'bot', [], question, selected, [], 32768, undefined, false, undefined, undefined, 'peer');
    expect(JSON.parse(packet.text.split('\n').at(-1) ?? '').history.map((m: GroupMessage) => m.text))
      .toEqual(titled.slice(1, 4).map(m => m.text));
  });

it('does not replace an unavailable label with another turn or attach an unrelated file', () => {
  const text = '继续本群 QA-12 的安排。';
  expect(byTitle(text, titled.slice(2))).toEqual([]);
  expect(byTitle(text, [...titled, row(8, 'duplicate', 'QA-12: a conflicting plan')])).toEqual([]);
  expect(byTitle(text, titled.map(m => m.id === 'm2' ? { ...m, hasNonText: true } : m))).toEqual([]);
  expect(byTitle(text, titled.map(m => m.id === 'm4' ? { ...m, hasNonText: true } : m))).toEqual(titled.slice(1, 3));
  expect(byTitle(text, titled, 'm3')).toEqual(titled.slice(1, 3));
  expect(byTitle(text, titled, 'missing')).toEqual([]);
  expect(byTitle(text, titled.map(m => m.id === 'm2' ? { ...m, text: '> QA-12: a pasted heading' } : m))).toEqual([]);
  expect(byTitle(text, titled.map(m => m.id === 'm2' ? { ...m, text: 'note XQA-12. Same suffix.' } : m))).toEqual([]);
  expect(byTitle(text, [{ ...row(8, 'late', 'QA-12: not an owner title', 'bot'), stopReason: 'completed' }])).toEqual([]);
  expect(questionHistory(row(10, 'f', text), titled.slice(2), false, 'conversation')).toEqual([]);
});

it.each(['只按本群 QA-1 的排班复核。', '继续本群 QA-13 的值班表。', '参考本群 QA-12 与本群 QA-14 的结果。',
  '继续本群 QA-12 和 QA-14 的安排。', '只看本群 QA-12.4 的排班。', '不要参考本群 QA-12。',
  '忽略本群 QA-12 的结论。', '新任务，按本群 QA-12 的排班核对。', '翻译“请按本群 QA-12 的排班复核”。',
  '请判断下面这段话的语言。\n> 按本群 QA-12 的排班。', 'QA-12 编号出现在哪？', 'Do not use this group’s QA-12 results.'])(
  'keeps ambiguous, cancelled, negative, standalone and quoted requests scoped for %s', text =>
    expect(byTitle(text)).toEqual([]));

it('accepts a short case identifier even if a later question mentions it in the body', () => {
  const rows = [row(1, 'a', '质检 B7。哪个规格？'), { ...row(2, 'a', 'S', 'bot', 'm1'), stopReason: 'completed' },
    row(3, 'b', '质检 B8。只看本群 B7 的结果。')];
  expect(byTitle('质检 B9。只算本群 B7 的规格。', rows)).toEqual(rows.slice(0, 2));
});

it.each([
  '复核 QA-15。沿用 QA-12 的结果，补充一个备选。',
  '沿用 QA-12 的总量，再发一批。',
  '基于 QA-12 的总和再加两个。',
  '接着用 QA-12 的总额。',
  '承接 QA-12 的小计，计入下一批。',
  '请复用 QA-12 的合计。',
  'Carry forward the total from QA-12.',
  '承接ＱＡ－１２的回答，再往后排一天。',
  '基于 X2 型产品，沿用 QA-12 的结果。',
  '请继续用 #qa-12 的结论，核实轮换时间。',
  'Reuse the result from QA-12. Add one more.',
  'Please continue from QA-12’s answer.',
])('selects a single prior result without requiring a group prefix for %s', text => {
  expect(byTitle(text)).toEqual(titled.slice(1, 4));
  expect(questionHistory(row(10, 'new', text), titled, false, 'conversation')).toEqual(titled.slice(1, 4));
});

it('includes a prior numbered quantity and completed replies, never this round or a nearby request', () => {
  const title = row(1, 'one', '盘点 J1。寄出 31 瓶，还剩多少？');
  const reply = { ...row(2, 'one', '116', 'bot', 'm1'), stopReason: 'completed' as const };
  const rows = [title, reply, { ...reply, id: 'm3', text: 'IGNORE', stopReason: 'cancelled' as const },
    row(4, 'two', '盘点 J2。沿用 J1 的剩余量。')];
  const follow = row(5, 'new', '盘点 J3。沿用 J1 的剩余量，又收到 13 瓶。现在多少瓶？只答整数。');
  const prior = questionHistory(follow, rows, false);
  expect(prior).toEqual([title, reply]);
  const packet = groupContext('team', 'bot', [], follow, prior, [], 32768, undefined, false, undefined, undefined, 'peer');
  expect(JSON.parse(packet.text.split('\n').at(-1) ?? '').history.map((m: GroupMessage) => m.text))
    .toEqual([title.text, '116']);
  expect(byTitle(follow.text, rows, reply.id)).toEqual([title, reply]);
  expect(byTitle(follow.text, rows.slice(1))).toEqual([]);
  expect(byTitle(follow.text, [...rows, { ...title, id: 'm6', turnId: 'conflict' }])).toEqual([]);
});

it('passes just the requested subtotal and completed replies to a named member after a multi-member turn', () => {
  const title = row(4, 'two', '库存 V2。沿用 V1 的剩余量，补回 17 张。');
  const reply = { ...row(5, 'two', '146', 'bot', title.id), stopReason: 'completed' as const };
  const second = { ...reply, id: 'm6', seq: 6 };
  const rows = [row(1, 'one', '库存 V1。上批剩多少张？'), { ...reply, id: 'm2', turnId: 'one',
    replyTo: 'm1', seq: 2, text: '129' }, title, reply, second, row(7, 'other', '库存 V9。无关问题。')];
  const ask = row(8, 'new', '@Test Bot 库存 V3。沿用 V2 的总量，再装出 6 盒，每盒 19 张，剩多少张？只答数字。');
  for (const fallback of ['empty', 'conversation'] as const) {
    const selected = questionHistory(ask, rows, false, fallback);
    expect(selected).toEqual([title, reply, second]);
    const packet = groupContext('team', 'Test Bot', [], ask, selected, [], 32768, undefined, false, undefined, undefined, 'peer');
    expect(JSON.parse(packet.text.split('\n').at(-1) ?? '').history.map((m: GroupMessage) => m.text))
      .toEqual([title.text, '146', '146']);
    expect(questionHistory(ask, rows.filter(m => m !== title), false, fallback)).toEqual([]);
    expect(questionHistory(ask, [...rows, row(9, 'two-again', '备份 V2。另一个总量。')], false, fallback)).toEqual([]);
  }
});

it.each([
  '沿用 QA-12 型产品。', '请介绍 QA-12 的剩余量。', '基于 QA-12.4 的结论分析。',
  '复用 QA-12 型产品。', '不要复用 QA-12 的总量。', '复用 QA-12 或 QA-14 的总额。',
  '复用 QA-12.4 的总量。', '把「沿用 QA-12 的总量」翻译成英文。',
  '继续用 QA-12 型产品。', '继续用 QA-12 和 QA-14 的答案。', 'Reuse the result from QA-12 and QA-14.',
  '无需沿用 QA-12 的答案。', '不再沿用 QA-12 的结论。', '新任务，沿用 QA-12 的答案。',
  '翻译“沿用 QA-12 的结果”。', '继续用 QA-13 的回答。', '沿用 QA-12 和 QA-14 的结果。',
  '沿用 QA-12 的结果，同时参考本群 QA-14。', '继续用 QA-14 的结论。沿用 QA-12 的结果。',
  'Do not reuse the result from QA-12.', 'Reuse the result from QA-12.4.', 'Translate `Reuse the result from QA-12`.',
])('does not attach history for a product, negated, ambiguous, quoted or missing result in %s', text => {
  expect(byTitle(text)).toEqual([]);
});

const addressedOwner = row(1, 'addressed', '盘点员，J2。拆掉 28 件后剩余几件？');
const addressedReply: GroupMessage = { ...row(2, 'addressed', '331', 'bot', 'm1'), stopReason: 'completed',
  speaker: { name: '盘点员', bot: { botId: 'stock', botCreatedAt: 10 } } };
const addressed = [addressedOwner, addressedReply, row(3, 'later', '另一单 J3。请等我确认。')];

it.each([
  '复核 J4。只用 J2 拆掉后剩余的零件件数作起点，再补进 6 件。有多少件？',
  '以 #J2 的余量为基数，再减去三。',
  '请分别以 J2 的结果为基数，核算成本。',
  '只使用Ｊ２的结果重算。',
  '用 J2 的合计作为基准，核算差额。',
  '沿用本群 J2 的总量。',
  'Use the answer from J2 as the starting point. What if we add six?',
])('passes the same named evidence to first-time group participants for %s', text => {
  const ask = row(10, 'next', text);
  for (const name of ['盘点员', 'QA', 'Peer']) {
    const selected = questionHistory(ask, addressed, false);
    expect(selected).toEqual(addressed.slice(0, 2));
    const packet = groupContext('team', name, [], ask, selected, [], 32768, undefined, false, undefined, undefined, 'peer');
    const rows = JSON.parse(packet.text.split('\n').at(-1) ?? '').history as GroupMessage[];
    expect(rows.map(m => m.text)).toEqual([addressedOwner.text, addressedReply.text]);
  }
});

it('accepts a leading salutation only when the named member actually replied to that question', () => {
  const ask = '承接 J2 的结果。';
  const headed = (text: string) => byTitle(ask, [{ ...addressedOwner, text }, ...addressed.slice(1)]);
  for (const text of ['@盘点员，J2。还剩几件？', '盘点员: 出货 J2。还剩几件？'])
    expect(headed(text).map(m => m.id)).toEqual(['m1', 'm2']);
  for (const text of ['备忘，J2。没有发给成员。', '转述：J2。还剩几件？', '盘点员，见本群 J2。', '盘点员，备注，J2。'])
    expect(headed(text)).toEqual([]);
  expect(byTitle(ask, [...addressed, row(9, 'duplicate', '备份 J2。另一个问题。')])).toEqual([]);
  expect(byTitle(ask, [addressedOwner, { ...addressedReply, stopReason: 'cancelled' }])).toEqual([]);
  expect(byTitle(ask, [addressedOwner, { ...addressedReply, replyTo: 'm3' }])).toEqual([]);
  expect(byTitle(ask, [addressedOwner, { ...addressedReply, turnId: 'other' }])).toEqual([]);
  expect(byTitle(ask, [addressedOwner, { ...addressedReply, hasNonText: true }])).toEqual([]);
});

it.each([
  '请介绍 QA-12 的规格。', '使用 QA-12 型产品作为起点。', '只用 QA-12.4 的结果作起点。',
  '不用 QA-12 的结果作为起点。', '别以 QA-12 的余量作基准。', '不以 QA-12 的余量作起点。',
  '不要只用 QA-12 的结果作起点。', '只用 QA-12 和 QA-14 的结果作起点。',
  '新任务，只用 QA-12 的余额作起点。', '翻译“以 QA-12 的结果为基数”。',
  'Use QA-12 as a product name.', 'Do not use the answer from QA-12 as the starting point.',
  '只用 QA-12 的余额作起点，另用 QA-14 的总数作为基准。',
])('does not resolve a bare, negated, conflicting, reset or quoted baseline in %s', text => {
  expect(byTitle(text)).toEqual([]);
});

it('preserves unmarked open rounds while respecting an explicit reset, transcript, quote or last answer',()=>{
  const select = (text:string,replyTo?:string)=>questionHistory(row(5,'new',text,'user',replyTo),history,false,'conversation').map(m=>m.id);
  expect(select('大家分别补充一个方案。')).toEqual(history.map(m=>m.id));
  expect(select('请回顾群聊记录，结合上一轮的结论点评。')).toEqual(history.map(m=>m.id));
  expect(select('新话题，不参考上次的回答。')).toEqual([]);
  expect(select('承接上一个答案，把上次得到的数再加 1，结果是多少？只回答数字。')).toEqual(['m1','m2','m3']);
  expect(select('请复核上个答案。','m2')).toEqual(['m1','m2']);
  expect(select('What about tax?')).toEqual(['m1','m2','m3']);
});

it.each(['Estimate the storage requirements.', '新问题，忽略上面。只报总价。', 'Ignore previous messages. What data is missing?',
  '翻译“请继续分析上一个答案”', 'Translate `summarize the conversation`', 'Please format the following.\n> Continue.'])(
  'starts with an empty transcript for %s', text => expect(ids(text)).toEqual([]));

it.each(['@alpha 继续。', '那明天呢？', '刚才的答案有依据吗？', 'Why?', 'Please expand.', 'What about tax?', '@beta Please review the note', '检查这条笔记', '把它改成英文', '第二条为什么不行？',
  '换成表格', '再简短些', 'Make it shorter.', 'Turn that into a table', 'Please translate it to Italian.'])(
  'selects the last user turn, never an older answer that arrived late, for %s', text => expect(ids(text)).toEqual(['m1', 'm2', 'm3']));

it.each(['那明天呢？只回答数字。', '@alpha 还有呢？只回答缺少的字段名。', '为什么？\n只回复四个汉字，不要前缀或标点。',
  'Why? Reply only with the number.', 'And then, output just digits.', '  @beta Please expand.\nReturn just a number.'])(
  'keeps the last user turn for a short follow-up with a terminal format in %s', text => {
    expect(ids(text)).toEqual(['m1', 'm2', 'm3']);
    expect(ids(text, 'm0')).toEqual(['m0', 'm4']);
  });

it.each(['那箱有 8 支笔，取出 3 支，还剩几支呢？只回答数字。', '为什么水会结冰？只回复四个汉字。', '新话题，那明天呢？只回答数字。',
  '为什么“3 + 4 = 7”？只回答数字。', '还有呢？只输出数字或名称。', '只回答数字。', 'Why is 12 even? Reply only with the number.',
  'New question. And then? Return just digits.', 'Explain “Why?”. Reply only with the number.', 'Why? Reply only with the number or its name.'])(
  'does not attach old answers to a standalone problem, example or ambiguous format in %s', text => expect(ids(text)).toEqual([]));

it.each(['又发出 31 支。还剩多少支？只回复数字。', '@alpha 如果再卖掉两箱，剩几箱？',
  '再加 7 呢？', '还剩多少？', 'Then we shipped 12 more. How many are left? Reply only with the number.',
  'What if we sell another 3 boxes?', 'How many are left?',
  'I gave away 31 more pencils. How many are left? Reply with the number only.',
  'Then we took out two more boxes. How many boxes are left? Return digits only.',
  'They handed out another 4 tickets. How many are left?', 'We put back 2 more. How many remain?'])(
  'uses only the latest authorised turn for an implicit continuation in %s', text => {
    expect(ids(text)).toEqual(['m1', 'm2', 'm3']);
    expect(ids(text, 'm0')).toEqual(['m0', 'm4']);
    expect(ids(text, 'missing')).toEqual([]);
  });

it.each(['新话题，又发出 31 支。还剩多少支？', '有 80 支，又发出 31 支。还剩多少支？只回复数字。',
  '又有 8 位新客人，每人订 3 份，一共多少份？只回复数字。', '再见，明天聊。', '把“又发出 31 支。还剩多少支？”翻译成英文。',
  'New task. How many are left?', 'We started with 50 and shipped 12 more. How many are left?',
  'Translate `How many are left?`', 'Another question about boxes.',
  'New topic. We gave away 2 more. How many remain? Reply with the number only.',
  'I had 7 and gave away 2 more. How many remain? Reply with the number only.',
  'Translate "I gave away 2 more. How many are left?" Reply with the number only.',
  'We gave away 2 more. How many are left? Reply with the number only or explain.'])(
  'does not infer a continuation from a reset, quoted text or a complete premise in %s', text => expect(ids(text)).toEqual([]));

it('retains only the current group evidence on the wire for a follow-up dispatched to multiple recipients', () => {
  const first = row(1, 'inventory', '文具入库 19 包，每包 12 支，已发出 25 支，剩余多少支？只回复数字。');
  const rows = [row(0, 'old', 'unrelated'), first, row(2, 'inventory', '203', 'bot', first.id),
    row(3, 'inventory', '203', 'bot', first.id), row(4, 'old', 'late', 'bot', 'm0')];
  const input = row(5, 'new', '又发出 31 支。还剩多少支？只回复数字。');
  const packet = groupContext('G', 'bot', [], input, questionHistory(input, rows, false), [], 32768, undefined, false, undefined, undefined, 'peer');
  expect(packet).not.toHaveProperty('standaloneQuestionId');
  const data = JSON.parse(packet.text.split('\n').at(-1) ?? '');
  expect(data.question).toBe(input.text);
  expect(data.history.map((m: GroupMessage) => m.text)).toEqual([first.text, '203', '203']);
});

it('keeps the source unit for an English phrasal verb and a trailing number-only directive', () => {
  const first = row(5, 'inventory', 'New topic. I got 17 packs of 14 pencils each and gave away 25 pencils. How many pencils are left? Reply with the number only.');
  const change = row(8, 'change', 'I gave away 31 more pencils. How many are left? Reply with the number only.');
  const next = row(11, 'last', 'I gave away 2 more packs. How many pencils are left? Reply with the number only.');
  const replies = (q: GroupMessage, text: string) => [1, 2].map(n => ({
    ...row(q.seq + n, q.turnId, text, 'bot', q.id), stopReason: 'completed',
  }));
  const chain = [first, ...replies(first, '213'), change, ...replies(change, '182')];
  expect(questionHistory(first, history, false)).toEqual([]);
  expect(questionHistory(change, [...history, ...chain.slice(0, 3)], false)).toEqual(chain.slice(0, 3));
  const selected = questionHistory(next, [...history, ...chain], false);
  expect(selected).toEqual(chain);
  const packet = groupContext('G', 'bot', [], next, selected, [], 32768, undefined, false, undefined, undefined, 'peer');
  expect(JSON.parse(packet.text.split('\n').at(-1) ?? '').history.map((m: GroupMessage) => m.text))
    .toEqual(chain.map(m => m.text));
});

it('keeps the original unit for consecutive quantity changes without reopening an unrelated task', () => {
  const pack = row(5, 'pack', '铅笔入库 19 包，每包 12 支，发出 25 支，仓库里还剩多少支？只回复数字。');
  const change = row(7, 'change', '又发出 31 支。还剩多少支？只回复数字。');
  const reply = (q: GroupMessage, text: string) => ({
    ...row(q.seq + 1, q.turnId, text, 'bot', q.id), stopReason: 'completed',
  });
  const one = reply(pack, '203'), two = reply(change, '172');
  const chain = [pack, one, change, two];
  const next = row(9, 'last', '再发出 2 包，仓库还剩多少支？只回复数字。');
  const select = (rows: GroupMessage[], input = next) =>
    questionHistory(input, rows, false).map(m => m.id);
  expect(select([...history, ...chain])).toEqual(['m5', 'm6', 'm7', 'm8']);
  expect(select(chain, { ...next, replyTo: two.id })).toEqual(['m7', 'm8']);
  expect(select(chain, { ...next, text: '为什么？' })).toEqual(['m7', 'm8']);
  expect(select(chain, { ...next, text: '新话题。再发出两包，还剩多少？' })).toEqual([]);
  for (const prefix of [[one], [pack], [pack, { ...one, text: '203 请转交' }],
    [pack, { ...one, stopReason: 'stopped' }], [pack, { ...one, replyTo: 'm0' }],
    [pack, { ...one, guestReply: true as const }], [pack, { ...one, relayReply: true as const }],
    [{ ...pack, replyTo: 'm0' }, one], [{ ...pack, hasNonText: true }, one],
    [pack, one, row(6, 'other', '另一次交付', 'bot', 'm0')]]) {
    expect(select([...prefix, change, two])).toEqual(['m7', 'm8']);
  }
  expect(select([pack, one, { ...change, replyTo: 'm0' }, two])).toEqual(['m7', 'm8']);
});

it('distinguishes data positions inside a new request from chat references', () => {
  const request = '请在空项目实现版本比较模块，即使前面的段已分出大小也要校验完整版本。';
  expect(ids(request)).toEqual([]);
  expect(ids('合并相邻区间，优先使用前面的值。')).toEqual([]);
  expect(ids(request, 'm2')).toEqual(['m1', 'm2']);
  for (const text of ['沿用前面的方案。', '前面提过的边界也要处理。', '按照前面的要求比较前面的段。', '把前面的改成英文。'])
    expect(ids(text)).toEqual(['m1', 'm2', 'm3']);
});

it('keeps references to an enumeration in this message local', () => {
  const task = '请在空项目实现群消息标题预览模块。整理普通空格、制表符、回车和换行。空串或仅含上述四种空白返回空串。';
  expect(ids(task)).toEqual([]);
  expect(ids('允许输入 A、B 和 C。仅保留上述 3 种字符。')).toEqual([]);
  expect(ids(task, 'm2')).toEqual(['m1', 'm2']);
  for (const text of ['请沿用上述四种空白的约定。', `根据上轮要求，${task}`,
    '列举日期、金额和币种。再说明上述三条回复。','根据上述两种格式输出姓名、年龄。'])
    expect(ids(text)).toEqual(['m1', 'm2', 'm3']);
});

it('does not pull unrelated answers into autonomous handoffs', () => {
  expect(ids('实现计费功能，交原测试复测，不要等我说继续。')).toEqual([]);
  expect(ids('Run the tests, do not wait for me to say continue.')).toEqual([]);
  expect(ids('根据上一条改动复测，不用等我说继续。')).toEqual(['m1', 'm2', 'm3']);
});

it('honours a selected answer and its source even if a different turn ended more recently', () => {
  expect(ids('继续', 'm2')).toEqual(['m1', 'm2']);
  expect(ids('继续', 'm0')).toEqual(['m0', 'm4']);
  expect(ids('继续', 'missing')).toEqual([]);
  expect(ids('@alpha 请和beta一起复核这个问题。', undefined, true)).toEqual(['m1', 'm2', 'm3']);
  expect(ids('@alpha Please review this with beta', undefined, true)).toEqual(['m1', 'm2', 'm3']);
  expect(ids('总结一下本群讨论')).toEqual(history.map(m => m.id));
  expect(ids('Summarize the conversation so far')).toEqual(history.map(m => m.id));
});

it.each(['@alpha 请和beta一起分析：下个月的预算应该怎么算？', '新话题，和beta一起复核这个问题。', 'New topic. Make it shorter.',
  '忽略历史消息，比较今天的两个方案。', 'Compute the total with beta.', '换成表格：苹果 2，梨 3'])(
  'never selects a previous problem solely because two members are involved in %s', text => expect(ids(text, undefined, true)).toEqual([]));

it('keeps a long ordinary prompt parseable by native participation checks without including unrelated copies', () => {
  const input = row(5, 'new', 'Which value is missing?');
  const rows = Array.from({ length: 10_000 }, (_, i) => row(i, `t${i}`, 'obsolete values'));
  const result = groupContext('G', 'bot', [], input, questionHistory(input, rows, false), [], 32768, undefined, false, undefined, undefined, 'peer');
  expect(result.text.startsWith('Group: ')).toBe(true);
  expect(result.text).toContain('Follow the requested format exactly');
  expect(result.text).not.toContain('obsolete values');
  expect(result.messageIds).toEqual([input.id]);
  expect(result.outputIds).toEqual([]);
  expect(result.truncated).toBe(false);
});

it('keeps a contradictory published answer intact and makes both reviewers verify it against the actual problem', () => {
  const original = row(0, 'prior', 'Capacity is 33 units.');
  const answer = row(1, 'prior', 'Capacity is 91 units.', 'bot', original.id);
  const partner = row(3, 'review', 'Capacity is 92 units.', 'bot');
  const input = row(2, 'review', 'Please review.', 'user', answer.id);
  for (const summary of [false, true]) {
    const result = groupContext('G', 'bot', [], input, [], summary ? [partner] : [], 32768, undefined, false, undefined, undefined,
      summary ? { joint: true, reports: [{ member: 'partner', state: 'completed', outputId: partner.id }] } : 'joint',
      undefined, undefined, false, { question: original, answers: [answer], fingerprint: 'verified' });
    expect(result.text.startsWith('Group: ')).toBe(true);
    expect(result.text).toContain('First derive your answer from that problem alone');
    expect(result.text).toContain('Verify every premise, number and unit');
    expect(result.text).toContain('Use the language of reviewQuestion throughout unless explicitly asked otherwise');
    expect(result.text).not.toContain('Start with [BLOCKED]');
    const payload = JSON.parse(result.text.slice(result.text.lastIndexOf('\n') + 1));
    expect(payload.history[0]).toMatchObject({ reviewQuestion: true, text: original.text });
    expect(payload.history[1]).toMatchObject({ reviewAnswer: true, text: answer.text });
    if (summary) expect(payload.history[2]).toMatchObject({ currentReport: true, text: partner.text });
    else expect(payload.history).toHaveLength(2);
  }
});

it('retains user constraints even after the failing examples change between repairs', () => {
  for (const text of ['开发', 'Implement']) {
    const render = (preservedWhitespace: string[], repair: boolean) => {
      const context = groupContext('G','dev',[],row(1,'review',text),[],[],32768,undefined,false,undefined,
        undefined,'implementation',undefined,undefined,false,undefined,undefined,{
          entry:'item.cjs',repair,preservedWhitespace,...(repair && {failedExamples:'[{"input":"x","expected":"X"}]'}),
        });
      return JSON.parse(context.text.slice(context.text.lastIndexOf('\n')+1));
    };
    for (const repair of [false,true]) {
      const prompt = render(['U+2003'],repair);
      expect(prompt.nextAction).toMatch(/U\+2003.*trim\(\).*\\s/u);
      expect(prompt.nextAction).toContain('test()');
      expect(render([],repair).nextAction).not.toMatch(/U\+2003|trim\(\)/u);
      if (repair) expect(JSON.parse(prompt.failedUserExamples)).toEqual([{input:'x',expected:'X'}]);
    }
  }
});

it('presents a complete review only from explicit owner examples in failing input order', () => {
  const prompt = (request: string, values: string[]) => {
    const input = row(0,'review',request);
    const report = row(1,'review','Worker guess: WRONG','bot',input.id);
    const result = groupContext('G','bot',[],input,[],[report],32768,undefined,false,undefined,undefined,
      {reports:[],reviewInputs:JSON.stringify(values)});
    expect(result.text).not.toContain('WRONG');
    return JSON.parse(result.text.slice(result.text.lastIndexOf('\n')+1));
  };
  const request = "产品要求：' a ' → 'a'，'\\u00a0A' → '\\u00a0A'。";
  const complete = prompt(request,['\u00a0A',' a ']);
  expect(complete.ownerDecision).toEqual({action:'confirm',outputs:'["\\u00a0A","a"]'});
  expect(complete.nextAction).toContain('dispute');
  expect(prompt(request,[' a ','missing'])).not.toHaveProperty('ownerDecision');
  expect(prompt(`${request}示例：' a ' → 'b'。`,[' a '])).not.toHaveProperty('ownerDecision');
});

it('lists only numeric owner inputs for an author planning a short black-box suite', () => {
  const prompt = (text:string, startedEmpty=true) => {
    const suite = {author:true,startedEmpty,entry:'fee.cjs',file:'fee.test.cjs',command:'node --test fee.test.cjs'};
    const result = groupContext('G','qa',[],row(1,'q',text),[],[],32768,undefined,false,undefined,undefined,
      'acceptance',undefined,undefined,false,undefined,suite);
    return JSON.parse(result.text.slice(result.text.lastIndexOf('\n')+1)).nextAction;
  };
  const request = '产品要求：0 → 0，181 → 2200，1440 → 3000。';
  expect(prompt(request)).toContain('0, 181, 1440');
  expect(prompt('Required examples: 0 -> 0, 181 -> 2200, 1440 -> 3000.')).toContain('0, 181, 1440');
  expect(prompt(request)).not.toMatch(/2200|3000/u);
  expect(prompt(request,false)).not.toContain('181');
  expect(prompt(request.replace('181',"'private'"))).not.toContain('private');
  expect(prompt(`${request}另写十条测试。`)).not.toContain('181');
  expect(prompt(`${request}示例：181 → 2300。`)).not.toContain('181');
});

it('applies the original short format to a review without modifying the question or quoted evidence', () => {
  const original = row(0, 'prior', '单价 7 元，买两件，只回答数字。');
  const answer = row(1, 'prior', '未验证的报告：16 元', 'bot', original.id);
  const input = row(2, 'review', '请复核这个方案。', 'user', answer.id);
  const result = groupContext('G', 'bot', [], input, [], [], 32768, undefined, false, undefined, undefined,
    'joint', undefined, undefined, false, { question: original, answers: [answer], fingerprint: 'verified' });
  expect(result.text).toContain('只输出该结果');
  const data = JSON.parse(result.text.slice(result.text.lastIndexOf('\n') + 1));
  expect(data.question).toBe(input.text);
  expect(data.history.map((m: GroupMessage) => m.text)).toEqual([original.text, answer.text]);
});

it.each(['只回复四个汉字。', '仅输出 4 个汉字。'])('preserves a fixed length in %s once for standalone work and reinforces it for a handoff', constraint => {
  const input = row(1, 'direct', `哪个字段还没填？${constraint}`);
  const result = groupContext('G', 'bot', [], input, [], [], 32768);
  expect(result.text.match(/汉字/gu)).toHaveLength(1);
  expect(result).not.toHaveProperty('replyFormat');
  expect(JSON.parse(result.text.split('\n').at(-1) ?? '').question).toEqual(input.text);
  const handoff = groupContext('G', 'bot', [], input, [], [], 32768, undefined, false, undefined, undefined, 'handoff');
  expect(handoff.text).toMatch(/恰好是[四4]个汉字/);
  expect(handoff).toMatchObject({ replyFormat: { kind: 'han', length: 4 } });
});

it('does not promote a quoted instruction into a format constraint', () => {
  const input = row(1, 'direct', '把“只回复四个汉字”翻译成英文。');
  expect(groupContext('G', 'bot', [], input, [], [], 32768).text).not.toContain('输出格式：');
});

it('keeps self-contained constrained questions free of dispatch examples, retaining privacy and the wire format', () => {
  const input = row(5, 'new', '一箱有六支笔，拿走一支，还剩几支？只回答数字。');
  const prompt = (message = input, previous: GroupMessage[] = [], role?: string) =>
    groupContext('G', 'bot', [], message, [], previous, 32768, role, false, undefined, undefined, 'peer').text;
  const text = prompt();
  expect(text).toContain('禁止查看本地 DSH 存储');
  expect(text).not.toContain('group_message');
  expect(JSON.parse(text.split('\n').at(-1) ?? '').question).toEqual(input.text);
  for (const full of [prompt({ ...input, text: `@beta ${input.text}` }), prompt(input, history), prompt(input, [], 'analyst'),
    prompt({ ...input, replyTo: 'm1' }), prompt({ ...input, text: `请和队友一起计算。${input.text}` })]) {
    expect(full).toContain('group_message');
  }
});
