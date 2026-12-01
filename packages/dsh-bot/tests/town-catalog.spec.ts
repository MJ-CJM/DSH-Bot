import { describe, expect, it } from 'vitest';
import { botCreateSchema, botSchema, utf8Bytes } from '../src/shared/schema.js';
import { hasCredential } from '../src/shared/secrets.js';
import {
  BUILT_IN_TOWN_BOTS,
  BUILT_IN_TOWN_GROUPS,
  TOWN_DISTRICT_LIST,
  findBuiltInTownBot,
  findBuiltInTownGroup,
} from '../src/shared/town-catalog.js';
import {
  extractTownParams,
  substituteTownParams,
  townBotCardSchema,
  townBundleSchema,
  townGroupCardSchema,
} from '../src/shared/town.js';

describe('Bot & Group Town offline catalog', () => {
  it('contains all 126 validated built-in cards across 10 districts without malformed artifacts', () => {
    expect(BUILT_IN_TOWN_BOTS).toHaveLength(116);
    expect(BUILT_IN_TOWN_GROUPS).toHaveLength(10);

    const districtCounts: Record<string, number> = Object.fromEntries(TOWN_DISTRICT_LIST.map((d) => [d, 0]));
    const botIds = new Set<string>();
    const suggestedIds = new Set<string>();

    for (const raw of BUILT_IN_TOWN_BOTS) {
      const card = townBotCardSchema.parse(raw);
      expect(botIds.has(card.id)).toBe(false);
      botIds.add(card.id);
      expect(suggestedIds.has(card.suggestedBotId)).toBe(false);
      suggestedIds.add(card.suggestedBotId);

      districtCounts[card.district] = (districtCounts[card.district] ?? 0) + 1;
      const serialized = JSON.stringify(card);
      expect(serialized).not.toMatch(/\{\{\s*\}\}|\$(?:19|1a)\b/u);
      expect(hasCredential(serialized)).toBe(false);
      expect(card.verify.zh.startsWith('/')).toBe(false);
      expect(card.verify.en?.startsWith('/') ?? false).toBe(false);
      expect(utf8Bytes(card.persona.zh)).toBeLessThanOrEqual(16 * 1024);
      if (card.persona.en) expect(utf8Bytes(card.persona.en)).toBeLessThanOrEqual(16 * 1024);
      expect(findBuiltInTownBot(card.id)).toBeDefined();
    }

    const groupIds = new Set<string>();
    for (const raw of BUILT_IN_TOWN_GROUPS) {
      const card = townGroupCardSchema.parse(raw);
      expect(groupIds.has(card.id)).toBe(false);
      expect(botIds.has(card.id)).toBe(false);
      groupIds.add(card.id);
      districtCounts[card.district] = (districtCounts[card.district] ?? 0) + 1;

      const slotCards = new Set<string>();
      for (const slot of card.roles) {
        if (slot.botCardId) {
          expect(findBuiltInTownBot(slot.botCardId)).toBeDefined();
          expect(slotCards.has(slot.botCardId)).toBe(false);
          slotCards.add(slot.botCardId);
        }
      }

      expect(card.mode).toBe('natural');
      expect(card.onDemand).toBe(true);
      expect(card.playbook.zh).not.toMatch(/记成你的长期设定|回「到」|只有被 @ 的 Bot 说话/u);

      const serialized = JSON.stringify(card);
      expect(serialized).not.toMatch(/\{\{\s*\}\}|\$(?:19|1a)\b/u);
      expect(hasCredential(serialized)).toBe(false);
      expect(findBuiltInTownGroup(card.id)).toBeDefined();
    }

    expect(findBuiltInTownGroup('T06')!.roles.every((r) => r.botCardId !== 'M08')).toBe(true);

    expect(districtCounts).toEqual({
      team: 10,
      base: 10,
      compute: 9,
      office: 17,
      creator: 26,
      life: 27,
      ecom: 7,
      design: 7,
      finance: 5,
      coding: 8,
    });
  });

  it('aligns core built-in roles (chief, sidekick, tally) and exports valid portable bundle JSON', () => {
    const chief = findBuiltInTownBot('M01');
    const sidekick = findBuiltInTownBot('K01');
    const tally = findBuiltInTownBot('M05');
    expect(chief).toMatchObject({ builtinRole: 'chief', suggestedBotId: 'assistant' });
    expect(sidekick).toMatchObject({ builtinRole: 'sidekick', suggestedBotId: 'sidekick' });
    expect(tally).toMatchObject({ builtinRole: 'tally', suggestedBotId: 'tally' });

    const bundle = townBundleSchema.parse({
      format: 'dsh-bot-town',
      version: 1,
      bots: BUILT_IN_TOWN_BOTS.slice(0, 5),
      groups: BUILT_IN_TOWN_GROUPS.slice(0, 3),
    });
    expect(bundle.bots).toHaveLength(5);
    expect(bundle.groups).toHaveLength(3);
  });

  it('preserves backward schema compatibility for Bot records and extracts/substitutes template parameters safely', () => {
    const legacy = botSchema.parse({
      ...botCreateSchema.parse({ id: 'legacy-bot', name: 'Legacy' }),
      createdAt: 1,
      updatedAt: 1,
      schemaVersion: 1,
    });
    expect(legacy.townCardId).toBeUndefined();
    expect(legacy.starterPrompt).toBeUndefined();

    const keys = extractTownParams('Hello {{项目名}}, target {{目标用户}}, repeat {{项目名}}.');
    expect(keys).toEqual(['项目名', '目标用户']);
    expect(
      substituteTownParams('Hello {{项目名}}, target {{目标用户}}.', { 项目名: 'WhaleTown' }, { 目标用户: '创作者' }),
    ).toBe('Hello WhaleTown, target 创作者.');
    expect(() =>
      substituteTownParams('Key={{token}}', { token: 'sk-1234567890abcdefghijklmnop' }),
    ).toThrow(/Credential/u);
  });
});
