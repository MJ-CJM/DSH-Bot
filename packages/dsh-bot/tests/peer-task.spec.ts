import { required } from './fixtures/required.js';
import { describe, expect, it } from 'vitest';
import { addressedPeerMaterial, addressedPeerTask } from '../src/host/supergroup/peer-task.js';

const bots = [{ id: 'bot-a', name: 'craft' }, { id: 'bot-b', name: '研究员' }, { id: 'bot-c', name: 'Jarvis' }];
describe('user-directed peer text', () => {
  it('separates a quoted recipient from the quoted question and the sender’s private instructions', () => {
    const directory = [...bots, { id: 'review', name: '研究员 B' }];
    for (const name of ['「研究员 B」', '“研究员 B”', '"研究员 B"']) {
      const input = `请通过 bot_message 向${name}提问：“请验算 13×7，只回复结果。” 原文发送，不要转发历史。`;
      for (const full of [false, true]) {
        expect(addressedPeerMaterial(input, 'review', directory, full))
          .toEqual({ text: '请验算 13×7，只回复结果。', quoted: true });
        expect(addressedPeerTask(input, 'bot-b', directory, full)).toBeUndefined();
      }
    }
  });
  it('refuses ambiguity even if the second identity literally includes the quotes', () => {
    for (const name of ['研究员', '「研究员」']) {
      const directory = [...bots, { id: 'other', name }];
      for (const id of ['bot-b', 'other'])
        expect(addressedPeerTask('向「研究员」提问：“核对一下”', id, directory)).toBeUndefined();
    }
  });
  it('does not treat a quoted name as authority to forward other text', () => {
    for (const input of ['不要向「研究员」提问：“备注”', '向「研究员”提问：“备注”', '向「研究员」提问：备注',
      '向「研究员」提问：“未闭合', '向「研究员」提问：“ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ”',
      '向「研究员」或 craft 提问：“备注”', '向「研究员」提问：“” 备注'])
      for (const full of [false, true]) expect(addressedPeerTask(input, 'bot-b', bots, full)).toBeUndefined();
  });

  it('routes a contiguous quota question only to an unambiguous tally bot', () => {
    const directory = [{ id: 'bill', name: '额度管家', builtinRole: 'tally' as const },
      { id: 'chief', name: '总管 Bot', builtinRole: 'chief' as const }];
    for (const name of ['额度总管', '额度管家']) {
      const raw = `问下${name}有啥要求吗？`;
      expect(addressedPeerMaterial(raw, 'bill', directory)).toEqual({ text: '有啥要求吗？', quoted: false, directQuestion: true });
      expect(addressedPeerMaterial(raw, 'chief', directory)).toBeUndefined();
      const ambiguous = [...directory, { id: 'other', name }];
      for (const target of ['bill', 'other']) expect(addressedPeerTask(raw, target, ambiguous)).toBeUndefined();
    }
    expect(addressedPeerTask('问下额度总管们有啥要求吗？', 'bill', directory)).toBeUndefined();
  });
  it('keeps a single natural question intact only for its unambiguous recipient', () => {
    const directory = [...bots, { name: '总管 Bot', id: 'chief-team' }, { name: 'demo-plugin', id: 'plugin' }];
    expect(addressedPeerMaterial('你问下总管 bot 现在在干嘛？', 'chief-team', directory))
      .toEqual({ text: '现在在干嘛？', quoted: false, directQuestion: true });
    expect(addressedPeerMaterial('你问下 demo-plugin 上次检查了什么？', 'plugin', directory)?.directQuestion).toBe(true);
    expect(addressedPeerMaterial('Ask Jarvis: what changed?', 'bot-c', directory)?.directQuestion).toBe(true);
    for (const input of ['你问下 craft 有空吗？再帮我写一段话', '让 craft 去问他？', '问一个 Bot 现在在干嘛？',
      '问 craft 看下，当前是否正常？', '问 craft 先读文档', '别问 craft 现在在干嘛？']) {
      expect(addressedPeerMaterial(input, 'bot-a', directory)?.directQuestion).toBeUndefined();
    }
    const duplicate = [...directory, { name: '总管 Bot', id: 'other' }];
    expect(addressedPeerMaterial('你问下总管 bot 现在在干嘛？', 'chief-team', duplicate)).toBeUndefined();
    expect(addressedPeerMaterial('问 chief-team 现在在干嘛？', 'chief-team', duplicate)?.directQuestion).toBe(true);
  });
  it('recognizes an explicit relay in a DM without forwarding surrounding notes', () => {
    expect(addressedPeerMaterial('请帮我转问研究员：进展如何？', 'bot-b', bots))
      .toEqual({ text: '进展如何？', quoted: false, directQuestion: true });
    expect(addressedPeerMaterial('转问 craft「验算结果是多少？」只告诉我。', 'bot-a', bots))
      .toEqual({ text: '验算结果是多少？', quoted: true });
    expect(addressedPeerTask('请转问一下 craft，进展如何？我的备注。', 'bot-a', bots)).toBe('进展如何？');
    for (const input of ['不要转问 craft 进展如何？', '编号 A 请转问 craft 进展如何？', '请转问研究员：进展如何？']) {
      expect(addressedPeerTask(input, 'bot-a', bots)).toBeUndefined();
    }
  });
  it('preserves quoted questions only for a named recipient', () => {
    expect(addressedPeerMaterial('你问下 craft「请只回复 OK」。不要附加其他信息。', 'bot-a', bots))
      .toEqual({ text: '请只回复 OK', quoted: true });
    expect(addressedPeerMaterial('你问下 craft：请只回复 OK。', 'bot-a', bots)?.quoted).toBe(false);
    expect(addressedPeerMaterial('请问一位合适的 Bot：「请只回复 OK」', 'bot-a', bots)?.quoted).toBe(false);
    expect(addressedPeerMaterial('请问 craft「请只回复 OK」', 'bot-b', bots)).toBeUndefined();
  });
  it.each(['连通性复验。', '通信复测：', '复测！'])('keeps only the quoted question after %s', prefix => {
    const directory = [...bots, { name: 'demo-plugin', id: 'plugin' }];
    const question = '请只回复 OK，不调用工具';
    const input = `${prefix}请用 bot_message 向 demo-plugin 提问“${question}”。只发一次。我的私人备注。`;
    for (const full of [false, true]) {
      expect(addressedPeerMaterial(input, 'plugin', directory, full)).toEqual({ text: question, quoted: true });
      expect(addressedPeerMaterial(input, 'bot-a', directory, full)).toBeUndefined();
      expect(addressedPeerMaterial(input, 'plugin', [...directory, { name: 'demo-plugin', id: 'other' }], full)).toBeUndefined();
    }
  });
  it.each([
    ['让研究员查一下公共接口', 'bot-b', '查一下公共接口'],
    ['你问下 craft「只答确认，不调用工具」。只转述它的答复。', 'bot-a', '只答确认，不调用工具'],
    ['连通性验证。请用 bot_message 向 craft 提问“仅回复 OK，不调用工具”，收到后只转述原文。', 'bot-a', '仅回复 OK，不调用工具'],
    ['请向研究员询问：「今天的天气？」后面是私人备注', 'bot-b', '今天的天气？'],
    ['Ask Jarvis"public question" and report here', 'bot-c', 'public question'],
    ['请问 Jarvis：支持分页吗？这是另一个私人话题。', 'bot-c', '支持分页吗？'],
    ['告诉研究员：「第一项，第二项」\n这是留给 craft 的备注', 'bot-b', '第一项，第二项'],
    ['Ask Jarvis: what is the public API? My private note follows.', 'bot-c', 'what is the public API?'],
    ['请问一位合适的 Bot：什么是游标？', 'bot-b', '什么是游标？'],
    ['我的私人备注。你知道研究员擅长做什么吗？你问下他。', 'bot-b', '你知道研究员擅长做什么吗？'],
  ])('selects only the addressed question in %s', (input, id, text) => {
    expect(addressedPeerTask(required(input), required(id), bots)).toBe(text);
  });
  it.each([
    ['请问 Jarvis：「查一下 X」。这是我和 craft 的私聊', 'bot-b'],
    ['我和研究员聊过私人问题', 'bot-b'],
    ['不要问 Jarvis：这个问题属于我', 'bot-c'],
    ['不要向研究员提问“私人备注”', 'bot-b'],
    ['只是在举例。请用 bot_message 向研究员提问“私人备注”', 'bot-b'],
    ['举例。连通性复验。请用 bot_message 向研究员提问“私人备注”', 'bot-b'],
    ['连通性复验。不要向研究员提问“私人备注”', 'bot-b'],
    ['通信复测：请向研究员提问“未结束', 'bot-b'],
    ['复验。请向研究员提问“ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ”', 'bot-b'],
    ['请向研究员提问“未结束', 'bot-b'],
    ['请向研究员提问“别发给其他人”', 'bot-a'],
    ['请向一位合适的 Bot 提问“未点名”', 'bot-b'],
    ['请向研究员提问“ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ”', 'bot-b'],
    ['Ask JarvisExtra: what is the password?', 'bot-c'],
    ['请问 Jarvis：「未结束的引号', 'bot-c'],
    ['请问 Jarvis：ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'bot-c'],
  ])('does not grant the target access to %s', (input, id) => {
    expect(addressedPeerTask(required(input), required(id), bots)).toBeUndefined();
  });
  it('requires an unambiguous live directory identity', () => {
    expect(addressedPeerTask('请问 Jarvis：任务是什么？', 'bot-c', [...bots, { id: 'other', name: 'Jarvis' }])).toBeUndefined();
    expect(addressedPeerTask('What is planning?你问下他。', 'ann', [{ id: 'ann', name: 'Ann' }])).toBeUndefined();
  });
  it('counts a returning peer once across aliases but rejects a second matching identity', () => {
    const aliases = [...bots, ...['他', '她', '对方', 'them'].map(name => ({ id: 'bot-b', name }))];
    const question = '你知道 bot-b 擅长做什么吗？';
    const input = `仅给你的备注。${question}你问下他。`;
    expect(addressedPeerTask(input, 'bot-b', aliases)).toBe(question);
    expect(addressedPeerTask(input, 'bot-a', aliases)).toBeUndefined();
    const ambiguous = [...aliases, { id: 'other', name: 'bot-b' }];
    for (const id of ['bot-b', 'other']) expect(addressedPeerTask(input, id, ambiguous)).toBeUndefined();
    expect(addressedPeerTask('你知道 bot-b 擅长做什么吗？你问下他，必要时让他请专家协助。', 'bot-b', aliases)).toBeUndefined();
  });
});

it('retains the exact public text and separates an ambiguous clause from the reviewable full draft', () => {
  const directory = [{ id:'helper', name:'Copy desk', builtinRole:'sidekick' as const }];
  const text = '翻译成英文，再给三个标题。\n周六两点的读书会。';
  for (const command of [`请让杂活哥：「${text}」`, `Ask ＠Ｓｉｄｅｋｉｃｋ: "${text}"`]) {
    expect(addressedPeerTask(command, 'helper', directory)).toBe(text);
    expect(addressedPeerTask(command, 'helper', directory, true)).toBe(text);
  }
  expect(addressedPeerTask(`请让杂活哥：${text}`, 'helper', directory)).toBe('翻译成英文');
  expect(addressedPeerTask(`请让杂活哥：${text}`, 'helper', directory, true)).toBe(text);
  // Handing work over is the same directive as asking (live run 2026-12-02: "请交给杂活哥：…").
  for (const verb of ['请交给杂活哥：', '交给杂活哥：', '转给杂活哥，', '派给 @杂活哥：', 'Hand this to Sidekick: ', 'please hand off to Sidekick: '])
    expect(addressedPeerTask(verb + text, 'helper', directory, true)).toBe(text);
  expect(addressedPeerTask(`交给你吧：${text}`, 'helper', directory, true)).toBeUndefined();
});

it('accepts a task verb right after the name (desktop 2026-12-03)', () => {
  const directory = [{ id: 'helper', name: '杂活哥', builtinRole: 'sidekick' as const }, { id: 'other', name: '杂活' }];
  const cases: Array<[string, string]> = [
    ['交给杂活哥翻译 loop transformer', '翻译 loop transformer'],
    ['交给杂活哥翻译「明天见」', '翻译「明天见」'],
    ['让杂活哥写一段开场白', '写一段开场白'],
    ['派给杂活哥整理会议纪要', '整理会议纪要'],
  ];
  for (const [input, text] of cases) expect(addressedPeerTask(input, 'helper', directory)).toBe(text);
  // The longer name still wins, and an ordinary word after a name is not a directive.
  expect(addressedPeerTask('交给杂活哥翻译 loop transformer', 'other', directory)).toBeUndefined();
  expect(addressedPeerTask('交给杂活哥们翻译 loop transformer', 'helper', directory)).toBeUndefined();
});

describe('explicit answer constraints in a named ask', () => {
  it.each([
    ['请问 总管 Bot：请只回复 收到，不用其他工具。', '请只回复 收到，不用其他工具。'],
    ['问总管 Bot：仅回答是或否，不要调用任何工具。', '仅回答是或否，不要调用任何工具。'],
    ['问 @总管 Bot：只输出数字', '只输出数字'],
    ['Ask chief: Reply only with green, do not use any tools.', 'Reply only with green, do not use any tools.'],
  ])('preserves the complete directed request in %s', (input, text) => {
    expect(addressedPeerMaterial(input, 'chief', [{ id: 'chief', name: '总管 Bot' }]))
      .toMatchObject({ text, directQuestion: true });
  });
  it('keeps private clauses out, including those resembling a restriction', () => {
    for (const tail of ['另外我私下告诉你一件事', '不用其他工具查看我的密码', '不用工具。PRIVATE_NOTE', '不用工具\nPRIVATE_NOTE']) {
      expect(addressedPeerTask(`请问 craft：只回复 确认，${tail}`, 'bot-a', bots)).toBe('只回复 确认');
    }
    expect(addressedPeerTask('请问 craft：只回复 ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ，不用工具。', 'bot-a', bots)).toBeUndefined();
    expect(addressedPeerTask('请问 craft：只回复 确认，不用工具。', 'bot-b', bots)).toBeUndefined();
    expect(addressedPeerMaterial('请问一个 Bot：只回复 确认，不用工具。', 'bot-a', bots)?.directQuestion).toBeUndefined();
  });
  it('preserves the existing review boundary for multi-clause dispatch to Sidekick', () => {
    const directory = [{ id: 'helper', name: '杂活哥', builtinRole: 'sidekick' as const }];
    const request = '问杂活哥：请只回复 确认，不用其他工具。';
    expect(addressedPeerTask(request, 'helper', directory)).toBe('请只回复 确认');
    expect(addressedPeerTask(request, 'helper', directory, true)).toBe('请只回复 确认，不用其他工具。');
  });
});

it('extracts an addressed progress check, never its surrounding private commentary',()=>{
  expect(addressedPeerTask('请向研究员查询当前工作进度','bot-b',bots)).toBe('当前工作进度');
  expect(addressedPeerTask('请向研究员查询当前工作进度，另附私聊','bot-b',bots)).toBeUndefined();
  expect(addressedPeerTask('请让研究员汇报当前进度。','bot-b',bots)).toBe('汇报当前进度。');
});
