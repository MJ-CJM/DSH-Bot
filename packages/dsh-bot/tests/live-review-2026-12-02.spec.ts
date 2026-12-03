import { describe, expect, it } from 'vitest';
import { usageQuestion } from '../src/shared/usage-query.js';
import { roleKeywords } from '../src/shared/builtin-team.js';
import { groupContext, selectOnDemand } from '../src/host/groups/routing.js';
import { readableExport } from '../src/host/data-flow/outlets.js';
import { usageMarkdown, usageNumber } from '../src/host/messaging/team-usage.js';
import type { GroupMember, GroupMessage, GroupRecord } from '../src/shared/groups.js';
import zh from '../locale/zh.json' with { type: 'json' };

// Regressions found by the live, real-model run on 2026-12-02 (see docs/acceptance/live-test-2026-12-02.md).
describe('live review 2026-12-02', () => {
  it.each([
    ['这轮用了多少 token？', true],
    ['本轮用了多少 token', true],
    ['上一轮用了多少 token？', true],
    ['这次用了多少 token？', true],
    ['上次的用量是多少', true],
    ['这轮讨论的结论是什么', false],
    ['帮我把“这轮用了多少 token”翻译成英文', false],
    ['这轮还剩多少余额', false],
  ])('usage question %s → %s', (text, expected) => {
    expect(usageQuestion(text)).toBe(expected);
  });

  it('routes by the instruction, not by quoted material to process', () => {
    const member = (id: string, botId: string, order: number) =>
      ({ id, bot: { botId, botCreatedAt: 1 }, enabled: true, order }) as unknown as GroupMember;
    const members = [member('chief', 'assistant', 0), member('sidekick', 'sidekick', 1), member('tally', 'tally', 2)];
    const group = { mode: 'natural', onDemand: true, memberRoles: [] } as unknown as GroupRecord;
    const descriptions = new Map((['chief', 'sidekick', 'tally'] as const).map(role =>
      [role, `${zh.ui[`builtin.${role}.name`]} ${zh.ui[`builtin.${role}.description`]} ${roleKeywords(role).join(' ')}`]));
    const route = (text: string) => selectOnDemand(group, members, text, [], undefined, false, 6, descriptions).routing.selectedMemberIds;
    expect(route('帮我把“下周一公司放假一天，请提前安排工作”翻译成英文')).toEqual(['sidekick']);
    expect(route('把「本周用量汇总」这几个字润色一下')).toEqual(['sidekick']);
    // Without quotes the whole message is still scored as before.
    expect(route('帮我安排一下这周的分工')).toEqual(['chief']);
    // A message that is only quoted text still routes on its content.
    expect(route('“这单用了多少 token”')).toEqual(['tally']);
  });

  it('tells group members their final answer is posted automatically and to hide receipts', () => {
    const question = { id: 'q', seq: 1, text: 'hello', authorKind: 'user' } as unknown as GroupMessage;
    const { text } = groupContext('G', 'A', ['A'], question, [], [], 64 * 1024);
    expect(text).toContain('Your final text is posted automatically as your reply');
    expect(text).toContain('A handoff recipient answers here directly');
    expect(text).toContain('Never show memberId, messageId or receipts');
  });

  it('shows text-only export payloads as plain text and keeps anything else exact', () => {
    expect(readableExport(JSON.stringify([{ type: 'text', text: '第一段' }, { type: 'text', text: 'second' }]))).toBe('第一段\n\nsecond');
    const mixed = JSON.stringify([{ type: 'text', text: 'a' }, { type: 'image', data: 'x' }]);
    expect(readableExport(mixed)).toBe(mixed);
    expect(readableExport('plain body')).toBe('plain body');
    expect(readableExport('[]')).toBe('[]');
  });

  it('renders usage reports one line per row in Markdown', () => {
    expect(usageMarkdown('a\nb\nc')).toBe('a  \nb  \nc');
    expect(usageNumber(39988)).toBe('39,988');
    expect(usageNumber(60)).toBe('60');
  });
});
