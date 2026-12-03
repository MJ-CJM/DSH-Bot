import { describe, expect, it } from 'vitest';
import { addressedPeerTask } from '../src/host/supergroup/peer-task.js';

const bots = [{ id: 'bot-a', name: 'craft' }, { id: 'bot-b', name: '研究员' }, { id: 'bot-c', name: 'Jarvis' }];
describe('user-directed peer text', () => {
  it.each([
    ['让研究员查一下公共接口', 'bot-b', '查一下公共接口'],
    ['请问 Jarvis：支持分页吗？这是另一个私人话题。', 'bot-c', '支持分页吗？'],
    ['告诉研究员：「第一项，第二项」\n这是留给 craft 的备注', 'bot-b', '第一项，第二项'],
    ['Ask Jarvis: what is the public API? My private note follows.', 'bot-c', 'what is the public API?'],
    ['请问一位合适的 Bot：什么是游标？', 'bot-b', '什么是游标？'],
    ['我的私人备注。你知道研究员擅长做什么吗？你问下他。', 'bot-b', '你知道研究员擅长做什么吗？'],
  ])('selects only the addressed question in %s', (input, id, text) => {
    expect(addressedPeerTask(input!, id!, bots)).toBe(text);
  });
  it.each([
    ['请问 Jarvis：「查一下 X」。这是我和 craft 的私聊', 'bot-b'],
    ['我和研究员聊过私人问题', 'bot-b'],
    ['不要问 Jarvis：这个问题属于我', 'bot-c'],
    ['Ask JarvisExtra: what is the password?', 'bot-c'],
    ['请问 Jarvis：「未结束的引号', 'bot-c'],
    ['请问 Jarvis：ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'bot-c'],
  ])('does not grant the target access to %s', (input, id) => {
    expect(addressedPeerTask(input!, id!, bots)).toBeUndefined();
  });
  it('requires an unambiguous live directory identity', () => {
    expect(addressedPeerTask('请问 Jarvis：任务是什么？', 'bot-c', [...bots, { id: 'other', name: 'Jarvis' }])).toBeUndefined();
    expect(addressedPeerTask('What is planning?你问下他。', 'ann', [{ id: 'ann', name: 'Ann' }])).toBeUndefined();
  });
});

it('retains the exact public text and separates an ambiguous clause from the reviewable full draft', () => {
  const directory = [{ id:'helper', name:'Copy desk', builtinRole:'sidekick' as const }];
  const text = '翻译成英文，再给三个标题。\n周六两点的读书会。';
  for (const command of ['请让杂活哥：「' + text + '」', 'Ask ＠Ｓｉｄｅｋｉｃｋ: "' + text + '"']) {
    expect(addressedPeerTask(command, 'helper', directory)).toBe(text);
    expect(addressedPeerTask(command, 'helper', directory, true)).toBe(text);
  }
  expect(addressedPeerTask('请让杂活哥：' + text, 'helper', directory)).toBe('翻译成英文');
  expect(addressedPeerTask('请让杂活哥：' + text, 'helper', directory, true)).toBe(text);
  // Handing work over is the same directive as asking (live run 2026-12-02: "请交给杂活哥：…").
  for (const verb of ['请交给杂活哥：', '交给杂活哥：', '转给杂活哥，', '派给 @杂活哥：', 'Hand this to Sidekick: ', 'please hand off to Sidekick: '])
    expect(addressedPeerTask(verb + text, 'helper', directory, true)).toBe(text);
  expect(addressedPeerTask('交给你吧：' + text, 'helper', directory, true)).toBeUndefined();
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
