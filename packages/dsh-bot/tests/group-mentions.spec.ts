import { required } from './fixtures/required.js';
import { describe, expect, it } from 'vitest';
import { resolveGroupMentions } from '../src/client/group-mentions.js';
const targets = [
  { id: 'member:cn', name: '研究员', botId: 'researcher' },
  { id: 'member:space', name: 'Research Assistant', botId: 'assistant' },
  { id: 'member:duplicate1', name: '重名 Bot', botId: 'one' },
  { id: 'member:duplicate2', name: '重名 Bot', botId: 'two' },
];
describe('typed group mentions resolve against the current membership', () => {
  it.each([
    ['@研究员 请分析', ['member:cn']],
    ['@research assistant please help', ['member:space']],
    ['@RESEARCHER, @研究员', ['member:cn']],
    ['@Research Assistant。谢谢', ['member:space']],
    ['Email user@example.com', []],
  ])('resolves %s to stable membership IDs', (text, memberIds) => {
    expect(resolveGroupMentions(text, targets)).toEqual({
      memberIds,
      issues: [],
    });
  });
  it('keeps forwarded mentions out of the audience, including picked identities and removed members', () => {
    const text = '@研究员 这是我给 assistant 发的内容：@assistant 你来主导，等他给你派发';
    const start = text.indexOf('@assistant');
    const bindings = [{ start: 0, end: 4, text: '@研究员', memberId: 'member:cn' },
      { start, end: start + 10, text: '@assistant', memberId: 'member:space' }];
    const direct = { memberIds: ['member:cn'], issues: [] };
    expect(resolveGroupMentions(text, targets)).toEqual(direct);
    expect(resolveGroupMentions(text, targets, [], bindings)).toEqual(direct);
    expect(resolveGroupMentions(text, targets.slice(0, 1), [], bindings)).toEqual(direct);
    expect(resolveGroupMentions('@研究员 原文：＠everyone 等待', targets)).toEqual(direct);
    expect(resolveGroupMentions('@研究员 Forwarded message: @old wait\n@assistant act', targets).memberIds)
      .toEqual(['member:cn', 'member:space']);
    expect(resolveGroupMentions('@研究员 分工：@assistant 写代码', targets).memberIds)
      .toEqual(['member:cn', 'member:space']);
    expect(resolveGroupMentions('@研究员 请通知：@missing', targets).issues).toHaveLength(1);
  });

  it('reports missing and duplicate names without silently selecting a recipient', () => {
    expect(resolveGroupMentions('@missing hello', targets)).toMatchObject({
      memberIds: [],
      issues: [{ reason: 'unknown' }],
    });
    expect(resolveGroupMentions('@重名 Bot hello', targets)).toMatchObject({
      memberIds: [],
      issues: [{ reason: 'ambiguous' }],
    });
    expect(resolveGroupMentions('@重名 Bot hello', targets, ['member:duplicate2'])).toEqual({
      memberIds: ['member:duplicate2'],
      issues: [],
    });
  });
  it('does not disambiguate a duplicate name by selecting both candidates', () => {
    expect(
      resolveGroupMentions('@重名 Bot', targets, ['member:duplicate1', 'member:duplicate2']).issues,
    ).toEqual([{ mention: '重名 bot', reason: 'ambiguous' }]);
    expect(resolveGroupMentions('@missing @研究员', targets, ['member:space']).issues).toHaveLength(1);
    expect(resolveGroupMentions('@ＲＥＳＥＡＲＣＨ Assistant', targets).memberIds).toEqual(['member:space']);
  });
  it('allows separate picks of namesakes only when there is a mention for each selected identity', () => {
    const ids = ['member:duplicate1', 'member:duplicate2'];
    expect(resolveGroupMentions('@重名 Bot @重名 Bot 请回答', targets, ids)).toEqual({ memberIds: ids, issues: [] });
    for (const text of ['@重名 Bot 请回答\n> @重名 Bot', '@重名 Bot 请回答，参见 `@重名 Bot`']) {
      expect(resolveGroupMentions(text, targets, ids)).toEqual({ memberIds: [], issues: [{ mention: '重名 bot', reason: 'ambiguous' }] });
    }
  });
  it('prefers a complete longer name and rejects stale targets', () => {
    const overlapping = [...targets, { id: 'short', name: 'Research', botId: 'short' }];
    expect(resolveGroupMentions('@Research Assistant hello', overlapping).memberIds).toEqual([
      'member:space',
    ]);
    expect(
      resolveGroupMentions(
        '@研究员 hi',
        targets.filter((t) => t.id !== 'member:cn'),
      ).issues,
    ).toHaveLength(1);
  });
});

it('matches both languages after a rename and rejects alias collisions and stale names', () => {
  const roster = [
    { id: 'one', name: 'Captain', builtinRole: 'chief' as const, botId: 'assistant' },
    { id: 'two', name: 'Editor', builtinRole: 'sidekick' as const, botId: 'editor' },
    { id: 'three', name: '账房', builtinRole: 'tally' as const, botId: 'books' },
  ];
  for (const [index, aliases] of [['总管 Bot', '总管', 'ＣＨＩＥＦ'], ['杂活哥', 'Sidekick'], ['额度管家', 'Tally']].entries()) {
    for (const alias of aliases) expect(resolveGroupMentions(`＠${alias} hello`, roster)).toEqual({ memberIds: [required(roster[index]).id], issues: [] });
  }
  const conflict = [...roster, { id: 'four', name: 'Chief', botId: 'custom' }];
  expect(resolveGroupMentions('@Chief hello', conflict).issues[0]?.reason).toEqual('ambiguous');
  expect(resolveGroupMentions('@Tally2 hello', roster).memberIds).toEqual([]);
  expect(resolveGroupMentions('tally the votes', roster).memberIds).toEqual([]);
  expect(resolveGroupMentions('@总管 hello', roster.slice(1)).issues[0]?.reason).toEqual('unknown');
});
