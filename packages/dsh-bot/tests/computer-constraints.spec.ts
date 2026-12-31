import { expect, it } from 'vitest';
import { computerAssignment } from '../lib/host/bot-computer/assignment.js';
import { explicitAction, previewAction } from '../lib/host/im/policy.js';

const assignment = '请用你的电脑执行一个新的 Python 测试，计算 38 加 26 加 17 再减 7，断言结果等于 74 后只打印数字。';

it.each([
  `${assignment}无需安装工具、读写文件或联网。`,
  '请用你的电脑验证 CSV，不要安装新的依赖。',
  '请在你的电脑上运行测试。不安装工具，不读写文件，不访问网络。',
  '在 Bot 的电脑上跑测试；请勿安装任何软件。',
  '请用自己的电脑计算 4 + 5，无需安装任何第三方依赖。',
  'Please run a test on your computer without installing new packages.',
  'Use your computer to calculate 8 * 7. Do not install tools.',
])('accepts an explicit job with a separate no-install condition %s', (text) => {
  expect(computerAssignment(text)).toBe(true);
  expect(explicitAction(text, { action: 'computer' })).toBe(true);
  expect(explicitAction(text, { action: 'task' })).toBe(false);
  expect(previewAction(text)).toBe('computer');
});

it.each([
  '请用你的电脑，不用安装软件。',
  '请不要使用你的电脑运行测试。无需安装工具。',
  '不要运行测试，改用你的电脑也不行。无需安装工具。',
  '请在你的电脑上不运行测试。无需安装工具。',
  '请用你的电脑跑测试。不要执行。',
  '如果用你的电脑运行测试，无需安装工具。',
  '你自己的电脑可以运行 Python 吗？无需安装工具。',
  '请解释“用你的电脑执行测试”。无需安装工具。',
  '请解释在你的电脑上运行测试。不要安装新工具。',
  '请问你的电脑能否运行 Python，不用安装第三方依赖。',
  '用你的电脑计算 x。不要安装工具，改到我的电脑上运行。',
  '示例：请用你的电脑运行测试。不要安装工具。',
  '在我的电脑上跑测试。无需安装工具。',
  '请用你的电脑安装 pytest。无需安装工具。',
  '请用你的电脑计算，但不要安装软件或运行任何命令。',
  '请用你的电脑运行测试。不要安装工具。不要执行。',
  'Do not run on your computer without installing packages.',
  'Run a test on your computer. Do not install tools or run it.',
  'Can your computer run tests without installing software?',
  'Explain running a test on your computer without installing new packages.',
  'Please install pytest on your computer without installing packages.',
])('does not turn a limit or contradictory instruction into a grant %s', (text) => {
  expect(computerAssignment(text)).toBe(false);
  expect(explicitAction(text, { action: 'computer' })).toBe(false);
});
