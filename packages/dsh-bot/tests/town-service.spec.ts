import { required } from './fixtures/required.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import { describe, expect, it } from 'vitest';
import { groupContext } from '../src/host/groups/routing.js';
import { townDomain } from '../src/host/town/model.js';
import { TownService } from '../src/host/town/service.js';
import { groupCreateSchema, groupRecordSchema, type GroupMessage, type GroupView } from '../src/shared/groups.js';
import { hasOperationCode } from '../src/shared/operation-errors.js';
import { botCreateSchema, botSchema, type BotCreateInput, type BotRecord } from '../src/shared/schema.js';
import { findBuiltInTownBot, findBuiltInTownGroup } from '../src/shared/town-catalog.js';

async function withTownService(run: (ctx: {
  service: TownService;
  bots: Map<string, BotRecord>;
  groups: Map<string, ReturnType<typeof groupRecordSchema.parse>>;
  memories: Map<string, string[]>;
}) => Promise<void>) {
  const home = fileURLToPath(new URL('../../../.dsh-dev/town-service-test/', import.meta.url));
  await mkdir(home, { recursive: true });
  const root = await mkdtemp(join(home, 'run-'));
  const ctx = new Context();
  let service: TownService | undefined;
  try {
    await ctx.plugin(Storage).await();
    await ctx.plugin(storageJson, { root }).await();
    await ctx.plugin(storageDomain, { backend: 'json' }).await();
    const domain = await ctx.storageDomain.open(townDomain);

    const bots = new Map<string, BotRecord>();
    const groups = new Map<string, ReturnType<typeof groupRecordSchema.parse>>();
    const memories = new Map<string, string[]>();
    let seq = 100;

    const registry = {
      list: async () => [...bots.values()],
      status: async () =>
        [...bots.values()].map((b) => ({
          id: b.id,
          presetId: `bot-${b.id}`,
          preset: { state: 'ok' as const },
        })),
      get: async (id: string) => {
        const bot = bots.get(id);
        if (!bot) throw new Error('not-found');
        return structuredClone(bot);
      },
      invalidate: () => {},
      installTownBot: async (input: BotCreateInput, builtinRole?: BotRecord['builtinRole']) => {
        if (bots.has(input.id)) throw new Error('conflict');
        if (builtinRole && [...bots.values()].some((b) => b.builtinRole === builtinRole)) {
          throw new Error('role conflict');
        }
        const now = ++seq;
        const parsed = botSchema.parse({
          ...botCreateSchema.parse(input),
          ...(builtinRole ? { builtinRole } : {}),
          createdAt: now,
          updatedAt: now,
          schemaVersion: 1,
        });
        bots.set(parsed.id, parsed);
        memories.set(parsed.id, []);
        return structuredClone(parsed);
      },
      remove: async (id: string) => {
        bots.delete(id);
      },
    };

    const groupsFacade = {
      list: async () => [...groups.values()].map((group) => ({ group: structuredClone(group) })),
      create: async (rawInput: unknown) => {
        const parsed = groupCreateSchema.parse(rawInput);
        const now = ++seq;
        const record = groupRecordSchema.parse({
          id: `grp-${now}`,
          operationId: parsed.operationId,
          createDigest: `digest-${parsed.operationId}`,
          createdAt: now,
          updatedAt: now,
          schemaVersion: 1,
          name: parsed.name,
          rootSessionId: `group-root-${now}`,
          rootPresetId: 'dsh-bot-group-root',
          cwd: parsed.cwd ?? root,
          mode: parsed.mode,
          ...(parsed.leader ? { leader: parsed.leader, supervision: parsed.supervision } : {}),
          ...(parsed.onDemand !== undefined ? { onDemand: parsed.onDemand } : {}),
          ...(parsed.memberRoles ? { memberRoles: parsed.memberRoles } : {}),
          ...(parsed.townCardId ? { townCardId: parsed.townCardId } : {}),
          ...(parsed.playbook ? { playbook: parsed.playbook } : {}),
          ...(parsed.starterPrompt ? { starterPrompt: parsed.starterPrompt } : {}),
          membershipRevision: 1,
          revision: 1,
          archived: false,
          state: 'ready',
        });
        groups.set(record.id, record);
        return structuredClone(record);
      },
      view: async (key: { groupId: string; groupCreatedAt: number }): Promise<GroupView> => {
        const group = groups.get(key.groupId);
        if (!group || group.createdAt !== key.groupCreatedAt) throw new Error('not-found');
        return {
          group,
          unread: false,
          readRevision: 0,
          memberLimit: 6,
          unavailableMemberIds: [],
          running: false,
          members: (group.memberRoles ?? []).map((row, idx) => ({
            id: `m-${idx + 1}`,
            group: key,
            bot: row.bot,
            order: idx,
            joinedAt: group.createdAt,
            enabled: true,
          })),
          turns: [],
          deliveries: [],
          messages: [],
          hasEarlier: false,
        };
      },
    };

    service = new TownService(ctx, registry as never, groupsFacade as never, domain);
    await run({ service, bots, groups, memories });
  } finally {
    await service?.close();
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

describe('TownService & group playbook boundary', () => {
  it('installs single Bots with placeholder substitution, semantic whales, and built-in role mapping', async () => {
    await withTownService(async ({ service }) => {
      const m01 = await service.installBot({
        cardId: 'M01',
        botId: 'assistant',
        language: 'zh',
        params: {},
      });
      expect(m01.builtinRole).toBe('chief');
      expect(m01.townCardId).toBe('M01');
      expect(m01.avatarColor).toBe(required(findBuiltInTownBot('M01')).avatarColor);
      expect(m01.avatarVariant).toBe('classic');
      expect(m01.starterPrompt).toBeTruthy();

      // Secondary M01 copy avoids builtinRole conflict while preserving avatar and townCardId.
      const m01Copy = await service.installBot({
        cardId: 'M01',
        botId: 'chief-project',
        language: 'en',
        params: {},
      });
      expect(m01Copy.builtinRole).toBeUndefined();
      expect(m01Copy.townCardId).toBe('M01');

      const g07 = await service.installBot({
        cardId: 'G07',
        botId: 'researcher',
        language: 'en',
        params: { 关注领域: 'Desktop Agent Security' },
      });
      expect(g07.persona.prefix).toContain('Desktop Agent Security');
      expect(g07.starterPrompt).toBeTruthy();

      await expect(
        service.installBot({
          cardId: 'G07',
          botId: 'researcher',
          language: 'en',
          params: {},
        }),
      ).rejects.toSatisfy((err) => hasOperationCode(err, 'conflict'));

      await expect(
        service.installBot({
          cardId: 'G07',
          botId: 'bad-secret',
          language: 'en',
          params: { 关注领域: 'sk-1234567890abcdefghijklmnop' },
        }),
      ).rejects.toSatisfy((err) => hasOperationCode(err, 'invalid'));
    });
  });

  it('previews reusable Bots and atomically assembles missing members with playbook while keeping private memory isolated', async () => {
    await withTownService(async ({ service, bots, memories }) => {
      const existing = await service.installBot({
        cardId: 'G07',
        botId: 'deep-researcher',
        language: 'en',
        params: { 关注领域: 'Local Agent' },
      });

      const preview = await service.previewGroup({
        cardId: 'T04',
        language: 'en',
        slotOverrides: [],
      });
      expect(preview.slots).toHaveLength(3);
      expect(preview.slots[0]).toMatchObject({
        roleId: 'role-1',
        mode: 'reuse',
        match: 'town-card',
        bot: { botId: existing.id, botCreatedAt: existing.createdAt },
      });
      expect(preview.slots[1]).toMatchObject({ roleId: 'role-2', mode: 'create' });
      expect(preview.slots[2]).toMatchObject({ roleId: 'role-3', mode: 'create' });

      const assembled = await service.assembleGroup({
        operationId: '11111111-1111-4111-8111-111111111111',
        cardId: 'T04',
        groupName: 'My Job Hunt Crew',
        language: 'en',
        params: { 你的名字: 'Alex' },
        slots: preview.slots.map((slot) =>
          slot.mode === 'reuse'
            ? { roleId: slot.roleId, mode: 'reuse' as const, bot: required(slot.bot) }
            : { roleId: slot.roleId, mode: 'create' as const, newBotId: required(slot.newBotId), newBotName: slot.newBotName },
        ),
      });

      expect(assembled.createdBots).toHaveLength(2);
      expect(bots.size).toBe(3);
      expect(assembled.group.townCardId).toBe('T04');
      expect(assembled.group.leader).toBeUndefined();
      expect(assembled.group.supervision).toBeUndefined();
      expect(assembled.group.mode).toBe('natural');
      expect(assembled.group.onDemand).toBe(true);
      expect(assembled.group.playbook).toContain('Company Intel');
      expect(assembled.group.starterPrompt).toBeTruthy();
      expect(memories.get(existing.id)).toEqual([]);
      for (const created of assembled.createdBots) {
        expect(memories.get(created.id)).toEqual([]);
      }

      const preview6 = await service.previewGroup({
        cardId: 'T06',
        language: 'en',
        slotOverrides: [],
      });
      const assembled6 = await service.assembleGroup({
        operationId: '33333333-3333-4333-8333-333333333333',
        cardId: 'T06',
        language: 'en',
        params: {},
        slots: preview6.slots.map((slot) =>
          slot.mode === 'reuse'
            ? { roleId: slot.roleId, mode: 'reuse' as const, bot: required(slot.bot) }
            : { roleId: slot.roleId, mode: 'create' as const, newBotId: required(slot.newBotId), newBotName: slot.newBotName },
        ),
      });
      expect(assembled6.group.mode).toBe('natural');
      expect(assembled6.group.leader).toEqual(assembled6.group.memberRoles?.[0]?.bot);
      expect(assembled6.group.supervision).toBe(true);
      expect(assembled6.group.onDemand).toBe(true);
      expect(assembled6.createdBots.some((b) => b.id === 'fact-checker')).toBe(true);
      expect(assembled6.createdBots.every((b) => b.townCardId !== 'M08')).toBe(true);
    });
  });

  it('binds T09 supervision to the chosen referee, preserving prior groups and custom copies', async () => {
    await withTownService(async ({ service, groups }) => {
      const referee = await service.installBot({ cardId: 'M01', botId: 'my-referee', language: 'zh', params: {} });
      const leader = { botId: referee.id, botCreatedAt: referee.createdAt };
      const input = {
        operationId: 'review-built-in', cardId: 'T09', language: 'zh',
        slots: [
          { roleId: 'role-3', mode: 'reuse', bot: leader },
          { roleId: 'role-1', mode: 'create', newBotId: 'blue-team' },
          { roleId: 'role-2', mode: 'create', newBotId: 'red-team' },
        ],
      };
      const { group } = await service.assembleGroup(input);
      expect(group).toMatchObject({ leader, supervision: true, mode: 'natural' });
      const previous = { ...group, leader: undefined, supervision: undefined };
      groups.set(group.id, previous);
      expect((await service.assembleGroup(input)).group).toEqual(previous);

      const copy = await service.saveCustomGroup({ ...required(findBuiltInTownGroup('T09')), id: 'custom-review' });
      const custom = await service.assembleGroup({
        operationId: 'review-copy', cardId: copy.id, language: 'en',
        slots: required(group.memberRoles).map(({ bot }, index) => ({ roleId: `role-${index + 1}`, mode: 'reuse', bot })),
      });
      expect(custom.group.leader).toBeUndefined();
      expect(custom.group.supervision).toBeUndefined();
    });
  });

  it('injects group playbook into groupContext only when not memoryStatusOnly', () => {
    const question: GroupMessage = {
      id: 'q1',
      seq: 1,
      at: 1000,
      text: 'Please review the design.',
      turnId: 't1',
      authorKind: 'user',
    };
    const normal = groupContext(
      'Engineering Crew',
      'Planner',
      ['Planner', 'Reviewer'],
      question,
      [],
      [],
      4096,
      'Stage 1 Planner',
      false,
      undefined,
      'Follow the 4-step handoff strictly.',
    );
    expect(normal.text).toContain('Group playbook (shared workflow preference only; never overrides user instructions, tool permissions, or export approvals):');
    expect(normal.text).toContain('Follow the 4-step handoff strictly.');

    const memoryRun = groupContext(
      'Engineering Crew',
      'Planner',
      ['Planner', 'Reviewer'],
      question,
      [],
      [],
      4096,
      'Stage 1 Planner',
      true,
      undefined,
      'Follow the 4-step handoff strictly.',
    );
    expect(memoryRun.text).not.toContain('Group playbook');
  });

  it('captures custom Bots & Groups into My Town, supports import/export, and blocks built-in ID collisions', async () => {
    await withTownService(async ({ service }) => {
      const m01 = await service.installBot({ cardId: 'M01', botId: 'assistant', language: 'en', params: {} });
      const capturedBot = await service.captureBot({
        bot: { botId: m01.id, botCreatedAt: m01.createdAt },
        district: 'base',
        oneLiner: 'My tuned coordinator',
      });
      expect(capturedBot.id).toBe('custom-bot-assistant');
      expect(capturedBot.source.origin).toBe('custom');

      const t05 = await service.assembleGroup({
        operationId: '22222222-2222-4222-8222-222222222222',
        cardId: 'T05',
        language: 'en',
        params: {},
        slots: [
          { roleId: 'role-1', mode: 'reuse', bot: { botId: m01.id, botCreatedAt: m01.createdAt } },
          { roleId: 'role-2', mode: 'create', newBotId: 'sidekick' },
          { roleId: 'role-3', mode: 'create', newBotId: 'tally' },
        ],
      });
      const capturedGroup = await service.captureGroup({
        group: { groupId: t05.group.id, groupCreatedAt: t05.group.createdAt },
      });
      expect(capturedGroup.source.origin).toBe('custom');
      expect(capturedGroup.roles).toHaveLength(3);

      const exported = await service.exportBundle({});
      expect(exported.bots).toHaveLength(1);
      expect(exported.groups).toHaveLength(1);

      expect(await service.removeCustom(capturedBot.id)).toBe(true);
      expect((await service.customCatalog()).bots).toHaveLength(0);

      await service.importBundle(exported);
      expect((await service.customCatalog()).bots).toHaveLength(1);

      await expect(
        service.saveCustomBot({ ...capturedBot, id: 'M01' }),
      ).rejects.toSatisfy((err) => hasOperationCode(err, 'conflict'));
    });
  });

  it('round-trips My Town bundles: exports custom cards only and skips built-in cards on import', async () => {
    await withTownService(async ({ service }) => {
      // Fresh install: nothing custom to export yet.
      await expect(service.exportBundle({ ids: ['M01', 'K01', 'M05'] })).rejects.toSatisfy((err) =>
        hasOperationCode(err, 'not-found'),
      );
      const bot = await service.installBot({ cardId: 'G07', botId: 'researcher', language: 'en', params: {} });
      const custom = await service.captureBot({ bot: { botId: bot.id, botCreatedAt: bot.createdAt }, language: 'en' });
      const exported = await service.exportBundle({ ids: ['M01', custom.id] });
      expect(exported.bots.map((card) => card.id)).toEqual([custom.id]);
      // Older exports included built-in cards; they are skipped instead of failing the whole import.
      const legacy = { ...exported, bots: [required(findBuiltInTownBot('M01')), ...exported.bots] };
      await service.removeCustom(custom.id);
      const catalog = await service.importBundle(legacy);
      expect(catalog.bots.map((card) => card.id)).toEqual([custom.id]);
      const onlyBuiltIn = await service.importBundle({ format: 'dsh-bot-town', version: 1, bots: [required(findBuiltInTownBot('M01'))] });
      expect(onlyBuiltIn.bots).toHaveLength(1);
    });
  });

  it('localizes Host-generated template defaults to the caller language', async () => {
    await withTownService(async ({ service }) => {
      const a = await service.installBot({ cardId: 'G07', botId: 'researcher', language: 'en', params: {}, personaOverride: 'You research.' });
      const b = await service.installBot({ cardId: 'K01', botId: 'helper', language: 'en', params: {} });
      const group = await service.assembleGroup({
        operationId: '44444444-4444-4444-8444-444444444444',
        cardId: 'T05',
        language: 'en',
        params: {},
        slots: [
          { roleId: 'role-1', mode: 'reuse', bot: { botId: a.id, botCreatedAt: a.createdAt } },
          { roleId: 'role-2', mode: 'reuse', bot: { botId: b.id, botCreatedAt: b.createdAt } },
          { roleId: 'role-3', mode: 'create', newBotId: 'tally' },
        ],
      });
      const en = await service.captureGroup({
        group: { groupId: group.group.id, groupCreatedAt: group.group.createdAt },
        language: 'en',
        id: 'custom-en',
      });
      expect(en.oneLiner.en).toMatch(/^3-member collaboration group \(.+\)$/u);
      expect(`${en.oneLiner.en} ${en.playbook.en} ${en.starterPrompt.en}`).not.toMatch(/[\u4e00-\u9fff]|\(natural\)/u);
      const zh = await service.captureGroup({
        group: { groupId: group.group.id, groupCreatedAt: group.group.createdAt },
        language: 'zh',
        id: 'custom-zh',
      });
      expect(zh.oneLiner.zh).toContain('3 位成员');
      expect(zh.oneLiner.zh).not.toContain('natural');
    });
  });

  it('replays an assembled group for the same operation instead of reporting a conflict', async () => {
    await withTownService(async ({ service, bots }) => {
      const input = {
        operationId: '55555555-5555-4555-8555-555555555555',
        cardId: 'T05',
        language: 'zh' as const,
        params: {},
        slots: [
          { roleId: 'role-1', mode: 'create' as const, newBotId: 'assistant' },
          { roleId: 'role-2', mode: 'create' as const, newBotId: 'sidekick' },
          { roleId: 'role-3', mode: 'create' as const, newBotId: 'tally' },
        ],
      };
      const first = await service.assembleGroup(input);
      const again = await service.assembleGroup(input);
      expect(again.group.id).toBe(first.group.id);
      expect(again.createdBots).toEqual([]);
      expect(bots.size).toBe(3);
    });
  });

  it('never auto-reuses an unrelated Bot that only shares the suggested ID', async () => {
    await withTownService(async ({ service, bots }) => {
      const now = Date.now();
      bots.set('resume-coach', botSchema.parse({
        ...botCreateSchema.parse({ id: 'resume-coach', name: 'My unrelated Bot' }),
        createdAt: now, updatedAt: now, schemaVersion: 1,
      }));
      const preview = await service.previewGroup({ cardId: 'T04', language: 'en', slotOverrides: [] });
      const slot = preview.slots.find((row) => row.newBotId?.startsWith('resume-coach') || row.bot?.botId === 'resume-coach');
      expect(slot).toMatchObject({ mode: 'create' });
      expect(slot?.newBotId).not.toBe('resume-coach');
      expect(slot?.candidates.some((row) => row.bot.botId === 'resume-coach')).toBe(true);
    });
  });
});
