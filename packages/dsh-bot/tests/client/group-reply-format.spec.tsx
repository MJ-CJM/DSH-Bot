// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { it, expect } from 'vitest';
import en from '../../locale/en.json';
import { GroupMessageCard } from '../../src/client/components/GroupTimeline.js';
import { requestedReplyFormat, replyMismatch } from '../../src/shared/group-reply-format.js';

it.each(['翻译“只回复四个汉字”。', '只回答四个汉字以内。', '请检查以下例子\n> 只回答数字。', '只输出数字或名称。', '请总结。'])(
  'does not impose a constraint for %s', text => expect(requestedReplyFormat(text)).toBeUndefined());

it('accepts a trailing only on a numeric directive without lifting examples or alternatives', () => {
  for (const text of ['Reply with the number only.', 'Return digits only!', 'Answer with a number only.']) {
    expect(requestedReplyFormat(text)).toEqual({ kind: 'number' });
    expect(replyMismatch(text, '182')).toBeUndefined();
    expect(replyMismatch(text, '182 pencils')).toEqual({ kind: 'number' });
  }
  for (const text of ['Translate "Reply with the number only."', 'Reply with the number only if known.',
    'Answer with a number or a date.', 'Return only the number and explain.'])
    expect(requestedReplyFormat(text)).toBeUndefined();
});

it('checks explicit names, counts and numbers without extracting or rewriting an answer', () => {
  expect(replyMismatch('只回答缺少的字段名。', '缺少的字段名：状态')).toEqual({ kind: 'name' });
  expect(replyMismatch('只回答缺少的字段名。', '缺：库存')).toEqual({ kind: 'name' });
  expect(replyMismatch('只回答缺少的字段名。', '缺货原因')).toBeUndefined();
  expect(replyMismatch('只回答缺少的字段名。', '商品状态')).toBeUndefined();
  expect(replyMismatch('只回答数字。', '１２３')).toBeUndefined();
  expect(replyMismatch('Reply only with the number.', '7 dollars')).toEqual({ kind: 'number' });
  expect(replyMismatch('只回复两个汉字。', '𠀀好')).toBeUndefined();
});

it('keeps the original visible and only flags an exact, completed response to the same question', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement('div'), root = createRoot(element);
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  const prompt = { id: 'q', seq: 1, at: 1, turnId: 'one', text: '只回复四个汉字，不要前缀或标点。', authorKind: 'user' as const };
  const raw = '产品名称。';
  const render = (text: string, turnId = 'one') => act(async () => root.render(<GroupMessageCard
    message={{ ...prompt, id: 'a', seq: 2, turnId, text, replyTo: prompt.id, authorKind: 'bot' }} quoted={prompt} hideQuote
    labels={{ code: { copyLabel: 'copy', copiedLabel: 'copied' }, footnotes: 'footnotes' }} onReply={() => {}}
    onOpenSession={async () => {}} onOpenAttachment={async () => {}} t={t} />));
  try {
    await render(raw);
    expect(element.textContent).toContain(raw);
    expect(element.querySelector('[data-reply-mismatch="han"]')).not.toBeNull();
    await render(raw, 'other');
    expect(element.querySelector('[data-reply-mismatch]')).toBeNull();
    await render('产品名称');
    expect(element.querySelector('[data-reply-mismatch]')).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it('distinguishes the current supervised directory from model-provided paths without rewriting the reply', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement('div'), root = createRoot(element);
  const t = ((key: keyof typeof en.ui) => en.ui[key]) as PropsLocale<'dsh-bot'>['t'];
  const cwd = '/work/本次交付';
  const render = (text: string, supervisedCwd?: string, authorKind: 'bot' | 'user' = 'bot') => act(async () => root.render(
    <GroupMessageCard supervisedCwd={supervisedCwd} message={{ id:'reply', seq:2, at:1, turnId:'demo', text, authorKind }}
      labels={{ code:{ copyLabel:'copy', copiedLabel:'copied' }, footnotes:'footnotes' }} onReply={() => {}}
      onOpenSession={async () => {}} onOpenAttachment={async () => {}} t={t} />));
  const location = () => element.querySelector('[data-group-path-note]');
  try {
    const raw = '交付位置 `~/work/app.cjs`';
    for (const text of [raw, '[command](file:///work/pkg/types.d.ts)', '目录：/work/other/app.cjs', 'C:\\Users\\a\\app.cjs']) {
      await render(text, cwd);
      expect(location()?.textContent).toContain(cwd);
      expect(location()?.querySelector('a')).toBeNull();
    }
    await render(raw, cwd);
    expect(element.textContent).toContain('~/work/app.cjs');
    await render(raw);
    expect(location()).toBeNull();
    await render(raw, cwd, 'user');
    expect(location()).toBeNull();
    for (const text of ['7/7, node --test ./app.test.cjs', 'https://example.org/a/b', 'run npm test']) {
      await render(text, cwd);
      expect(location()).toBeNull();
    }
  } finally { await act(async () => root.unmount()); }
});
