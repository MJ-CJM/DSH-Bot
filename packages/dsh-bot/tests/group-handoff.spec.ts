import { describe, expect, it } from 'vitest';
import { parseGroupHandoff } from '../src/shared/group-handoff.js';
import { GROUP_MEMBER_LIMIT } from '../src/shared/group-limits.js';
import type { MentionTarget } from '../src/shared/group-mentions.js';
import { GROUP_TEXT_MAX_BYTES } from '../src/shared/groups.js';
import { BOT_NAME_MAX_CHARS } from '../src/shared/schema.js';

const roster: MentionTarget[] = [
  { id: 'slides', name: 'PPT Bot', botId: 'slide-maker' },
  { id: 'short', name: 'PPT', botId: 'ppt' },
  { id: 'lead', name: 'Alice', botId: 'lead', builtinRole: 'chief' },
  { id: 'review', name: '审校员', botId: 'reviewer' },
];

describe('explicit group handoffs', () => {
  it('matches exact names, Bot IDs and built-in aliases in directive order', () => {
    expect(parseGroupHandoff('@审校员：先检查数据\r\n@ＰＰＴ ｂｏｔ: Build slides\r\n＠总管：汇总\r\n', roster))
      .toEqual(['review', 'slides', 'lead']);
    expect(parseGroupHandoff('@SLIDE-MAKER: Revise the title\n@ppt：核对标题', roster)).toEqual(['slides', 'short']);
    expect(parseGroupHandoff('@Chief: Summarize', roster)).toEqual(['lead']);
  });

  it('keeps names in the task body out of the recipient list', () => {
    expect(parseGroupHandoff('@PPT Bot：根据 @审校员 的报告修订 `deck.md`，再交给 @Alice：复核。', roster))
      .toEqual(['slides']);
    expect(parseGroupHandoff('@Alice: Check user@example.com and explain @missing or @everyone', roster)).toEqual(['lead']);
  });

  it.each([
    '', ' @Alice: help', '请 @Alice: help', '@Alice help', '@Alice:', '@Alice：  ', '@Alice：…',
    '@Alice:: help', '@Alice : help', '@Alicex: help', '@PPT Bot new: help', '@PPT, @Alice: help',
    '@PPT @Alice: help', '@PPT Bot：修订\n@unknown: help', '@PPT Bot：修订\n@slide-maker: redo',
    '@PPT Bot：修订\n@PPT Bot：再修订', '@PPT Bot：修订\n\n@Alice: help', '@PPT Bot：修订\n正文',
    '示例：\n@PPT Bot：修订', '“@Alice：修订”', '> @Alice: help', '`@Alice: help`',
    '```text\n@Alice: help\n```', '@Alice: “仅引用”', '@Alice: `code`', '@Alice: > quoted',
    '@Alice: hello\u2028@PPT: extra', '@Alice: help\r@PPT: extra', '@Ali\u200bce: help',
    '@Alice: help\u202e', '@Alice: help\u0000', '@Alice: help\ufeff', '@PPT: help\n@Alice: \t',
  ])('rejects the complete reply for invalid or quoted input %j', text => {
    expect(parseGroupHandoff(text, roster)).toEqual([]);
  });

  it('rejects broadcasts, unsafe labels and collisions even when a matching member exists', () => {
    for (const name of ['ＥＶＥＲＹＯＮＥ', 'Everyone Bot', '全员', '所有人', '全体成员', 'A@B', 'x/y', '[Alice]', '<Alice>', '**Alice**']) {
      expect(parseGroupHandoff(`@${name}: help`, [{ id: 'single', name, botId: 'test' }])).toEqual([]);
    }
    for (const name of ['Chief', 'ＡＬＩＣＥ', 'reviewer']) {
      const conflict = [...roster, { id: 'other', name, botId: 'custom' }];
      expect(parseGroupHandoff(`@PPT: hello\n@${name}: help`, conflict)).toEqual([]);
    }
    expect(parseGroupHandoff('@Alice: help', [])).toEqual([]);
  });

  it('observes the group byte, name and roster limits', () => {
    const prefix = '@PPT: ';
    const maximum = `${prefix}${'a'.repeat(GROUP_TEXT_MAX_BYTES - prefix.length)}`;
    expect(parseGroupHandoff(maximum, roster)).toEqual(['short']);
    expect(parseGroupHandoff(`${maximum}a`, roster)).toEqual([]);
    expect(parseGroupHandoff(`${maximum.slice(0, -1)}界`, roster)).toEqual([]);
    const name = '字'.repeat(BOT_NAME_MAX_CHARS + 1);
    expect(parseGroupHandoff(`@${name}: help`, [{ id: 'long', name, botId: 'long' }])).toEqual([]);
    const members = Array.from({ length: GROUP_MEMBER_LIMIT + 1 }, (_, i) => ({
      id: `member-${i}`, name: `Bot ${i}`, botId: `bot-${i}`,
    }));
    expect(parseGroupHandoff('@Bot 1: help', members)).toEqual([]);
  });
});
