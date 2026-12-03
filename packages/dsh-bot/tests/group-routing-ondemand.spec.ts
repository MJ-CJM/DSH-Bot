import { describe, expect, it } from 'vitest';
import { selectOnDemand } from '../src/host/groups/routing.js';
import { roleKeywords } from '../src/shared/builtin-team.js';
import type { GroupMember, GroupRecord } from '../src/shared/groups.js';
import zh from '../locale/zh.json' with { type: 'json' };

// Regression for review B3 (2026-12-02): common Chinese phrasings used to miss every member and
// fan out to the whole group, multiplying model calls.
const member = (id: string, botId: string, order: number) =>
  ({ id, bot: { botId, botCreatedAt: 1 }, enabled: true, order }) as unknown as GroupMember;
const members = [member('m1', 'bot-1', 0), member('m2', 'assistant', 1), member('m3', 'tally', 2)];
const group = { mode: 'natural', onDemand: true, memberRoles: [] } as unknown as GroupRecord;
const descriptions = new Map([
  ['m1', '写作教练 '],
  ['m2', `${zh.ui['builtin.chief.name']} ${zh.ui['builtin.chief.description']} ${roleKeywords('chief').join(' ')}`],
  ['m3', `${zh.ui['builtin.tally.name']} ${zh.ui['builtin.tally.description']} ${roleKeywords('tally').join(' ')}`],
]);
const route = (text: string) => selectOnDemand(group, members, text, [], undefined, false, 6, descriptions).routing;

describe('on-demand group routing', () => {
  it.each([
    ['帮我写一个周会开场白', 'fallback', ['m1']],
    ['帮我润色一下这段文案', 'fallback', ['m1']],
    ['查一下刚才的用量', 'local-role', ['m3']],
    ['请写作教练润色这段话', 'local-role', ['m1']],
    ['这单用了多少 token', 'local-role', ['m3']],
    ['帮我安排一下这周的分工', 'local-role', ['m2']],
  ])('%s → %s %j with a single model call', (text, strategy, selected) => {
    const routing = route(text);
    expect(routing).toMatchObject({ strategy, plannedCalls: 1, deciderCalls: 0 });
    expect(routing.selectedMemberIds).toEqual(selected);
  });

  it('still asks everyone for an explicit round', () => {
    const result = selectOnDemand(group, members, 'anything', [], undefined, true, 6, descriptions);
    expect(result.routing).toMatchObject({ strategy: 'explicit', reason: 'round', plannedCalls: 3 });
  });
});
