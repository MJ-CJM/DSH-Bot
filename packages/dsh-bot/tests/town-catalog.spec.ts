import { required } from './fixtures/required.js';
import { describe, expect, it } from 'vitest';
import { botCreateSchema, botSchema, utf8Bytes } from '../src/shared/schema.js';
import { hasCredential } from '../src/shared/secrets.js';
import { townLeaderRole } from '../src/shared/town-leader.js';
import {
  BUILT_IN_TOWN_BOTS,
  BUILT_IN_TOWN_GROUPS,
  TOWN_DISTRICT_LIST,
  findBuiltInTownBot,
  findBuiltInTownGroup,
} from '../src/shared/town-catalog.js';
import {
  extractTownParams,
  fillTownTemplate,
  substituteTownParams,
  townBotCardSchema,
  townBundleSchema,
  townGroupCardSchema,
} from '../src/shared/town.js';

describe('Bot & Group Town offline catalog', () => {
  it('selects only the designated coordinator slots of trusted built-in teams', () => {
    const expected = new Map([
      ['T02', 'role-1'], ['T05', 'role-1'], ['T06', 'role-1'], ['T09', 'role-3'], ['T10', 'role-2'],
    ]);
    for (const card of BUILT_IN_TOWN_GROUPS) {
      expect(townLeaderRole(card)).toBe(expected.get(card.id));
      expect(townLeaderRole(structuredClone(card))).toBeUndefined();
    }
  });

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

    expect(required(findBuiltInTownGroup('T06')).roles.every((r) => r.botCardId !== 'M08')).toBe(true);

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

  it('describes every template field by meaning, never pre-fills examples as personal facts, and is bilingual', () => {
    const cards = [...BUILT_IN_TOWN_BOTS, ...BUILT_IN_TOWN_GROUPS];
    let total = 0;
    for (const card of cards) {
      const texts = [
        'persona' in card ? card.persona.zh : card.playbook.zh,
        'persona' in card ? card.persona.en ?? '' : card.playbook.en,
        'verify' in card ? `${card.verify.zh}\n${card.verify.en ?? ''}` : `${card.starterPrompt.zh}\n${card.starterPrompt.en}`,
      ].join('\n');
      const used = new Set(extractTownParams(texts));
      for (const param of card.params) {
        total++;
        expect(used.has(param.key), `${card.id}:${param.key} is referenced`).toBe(true);
        expect(param.label, `${card.id}:${param.key} label`).not.toMatch(/^(比如|例如)/u);
        expect(param.labelEn, `${card.id}:${param.key} labelEn`).toBeTruthy();
        if (param.defaultValue && param.example) {
          // Operational defaults (times, folders, thresholds) may equal the example; preference examples may not.
          expect(param.label, `${card.id}:${param.key} default`).not.toMatch(/偏好|忌口|过敏|^预算$|城市|薪资|水平|身体|口味|风格/u);
        }
      }
    }
    expect(total).toBe(123);
    // Runtime templates the Bot fills itself stay literal and are not form fields.
    expect(required(findBuiltInTownBot('U003')).params).toEqual([]);
    expect(required(findBuiltInTownBot('U003')).persona.zh).toContain('{{你的BotId}}');
  });

  it('fills templates without leaking raw placeholders or example facts when fields are left empty', () => {
    const l02 = required(findBuiltInTownBot('L02'));
    const zh = fillTownTemplate(l02.persona.zh, l02.params, {}, 'zh');
    expect(zh).not.toMatch(/\{\{|海鲜过敏|偏辣/u);
    expect(zh).toContain('【我发冰箱照片时】');
    const filled = fillTownTemplate(l02.persona.zh, l02.params, { '比如 不吃香菜、海鲜过敏': '花生过敏' }, 'zh');
    expect(filled).toContain('- 忌口 / 过敏：花生过敏');
    expect(filled).not.toContain('- 口味：');

    // Segment-level omission keeps filled segments on the same line.
    const params = [{ key: 'a' }, { key: 'b' }];
    expect(fillTownTemplate('【我】城市：{{a}}｜通勤：{{b}}', params, { a: '上海' }, 'zh')).toBe('【我】城市：上海');
    // Table rows with no filled cell disappear; partially filled rows mark gaps.
    expect(fillTownTemplate('| 名称 | 链接 |\n| {{a}} | {{b}} |', params, {}, 'en')).toBe('| 名称 | 链接 |');
    expect(fillTownTemplate('| {{a}} | {{b}} |', params, { a: 'X' }, 'en')).toBe('| X | (not provided) |');
    // Sentence placeholders read as "not provided"; undeclared runtime placeholders stay literal.
    expect(fillTownTemplate('Open {{a}} daily, run {{cmd}}', params, {}, 'en')).toBe('Open (not provided) daily, run {{cmd}}');
    // Operational defaults still apply.
    const l16 = required(findBuiltInTownBot('L16'));
    expect(fillTownTemplate(l16.persona.zh, l16.params, {}, 'zh')).toContain('训练日 18:30 提醒');
    expect(() => fillTownTemplate('{{a}}', params, { a: 'sk-1234567890abcdefghijklmnop' }, 'en')).toThrow(/Credential/u);
  });
});
