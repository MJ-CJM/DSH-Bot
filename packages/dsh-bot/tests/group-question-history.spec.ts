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
    expect(result.text).not.toContain('Start with [BLOCKED]');
    const payload = JSON.parse(result.text.slice(result.text.lastIndexOf('\n') + 1));
    expect(payload.history[0]).toMatchObject({ reviewQuestion: true, text: original.text });
    expect(payload.history[1]).toMatchObject({ reviewAnswer: true, text: answer.text });
    if (summary) expect(payload.history[2]).toMatchObject({ currentReport: true, text: partner.text });
    else expect(payload.history).toHaveLength(2);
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
