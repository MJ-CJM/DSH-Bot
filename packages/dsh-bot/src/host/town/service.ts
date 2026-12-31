import { readPresetStatus } from '../registry/snapshot.js';
import { z } from 'zod';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
import type { Context } from '@deepseek-ai/cordis';
import type { Domain } from '@deepseek-ai/dsh-storage-domain';
import { GROUP_MEMBER_LIMIT } from '../../shared/group-limits.js';
import { generatedGroupName, GROUP_PLAYBOOK_MAX_BYTES, GROUP_STARTER_MAX_CHARS } from '../../shared/groups.js';
import type { BotKey } from '../../shared/integrations.js';
import { BOT_ID_PATTERN } from '../../shared/ids.js';
import {
  AVATAR_COLOR_TOKENS,
  AVATAR_VARIANTS,
  BOT_NAME_MAX_CHARS,
  PERSONA_PREFIX_MAX_BYTES,
  type BotRecord,
  utf8Bytes,
} from '../../shared/schema.js';
import { hasCredential } from '../../shared/secrets.js';
import { findBuiltInTownBot, findBuiltInTownGroup } from '../../shared/town-catalog.js';
import { townLeaderRole } from '../../shared/town-leader.js';
import type { TownMethods } from '../../shared/town-contract.js';
import {
  fillTownTemplate,
  townAssembleGroupInputSchema,
  townAssembleGroupResultSchema,
  townBotCardSchema,
  townBundleSchema,
  townCaptureBotInputSchema,
  townCaptureGroupInputSchema,
  townCardIdSchema,
  townGroupCardSchema,
  townGroupPreviewInputSchema,
  townGroupPreviewSchema,
  townInstallBotInputSchema,
  type TownBotCard,
  type TownBundle,
  type TownCustomCatalog,
  type TownGroupCard,
  type TownGroupPreview,
  type TownGroupPreviewSlot,
} from '../../shared/town.js';
import { OperationError, Serial, parse } from '../common/operations.js';
import type { Groups } from '../groups/service.js';
import type { DshBotRegistry } from '../registry.js';
import type { townDomain } from './model.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshBotTown?: TownService;
  }
  interface Events {
    'dsh-bot/town-changed': () => void;
  }
}

function sameBotKey(a: BotKey, b: BotKey): boolean {
  return a.botId === b.botId && a.botCreatedAt === b.botCreatedAt;
}

function pickLocalizedStarter(card: Pick<TownBotCard, 'verify' | 'promptLanguage' | 'params'>, language: 'zh' | 'en', params: Record<string, string>): string {
  const raw = language === 'en' && card.verify.en ? card.verify.en : card.verify.zh;
  const resolved = fillTownTemplate(raw, card.params, params, language).trim();
  if (hasCredential(resolved)) throw new OperationError('invalid');
  return resolved.slice(0, GROUP_STARTER_MAX_CHARS);
}

function pickLocalizedPersona(card: TownBotCard, language: 'zh' | 'en', params: Record<string, string>, override?: string): string {
  const raw = override ?? (card.promptLanguage === 'bilingual' && language === 'en' && card.persona.en ? card.persona.en : card.persona.zh);
  const resolved = fillTownTemplate(raw, card.params, params, language).trim();
  if (!resolved || utf8Bytes(resolved) > PERSONA_PREFIX_MAX_BYTES || hasCredential(resolved)) {
    throw new OperationError('invalid');
  }
  return resolved;
}

function nextAvailableBotId(preferred: string, takenIds: Set<string>): string {
  if (!takenIds.has(preferred) && BOT_ID_PATTERN.test(preferred)) return preferred;
  const stem = preferred.slice(0, 26).replace(/-+$/u, '') || 'bot';
  for (let index = 2; index < 1000; index++) {
    const candidate = `${stem}-${index}`;
    if (!takenIds.has(candidate) && BOT_ID_PATTERN.test(candidate)) return candidate;
  }
  throw new OperationError('conflict');
}

function sanitizeCardSlug(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/gu, '-').slice(0, 48) || 'item';
}

type LocaleKey = keyof typeof zh.ui & keyof typeof en.ui;

/** Host-generated defaults follow the caller's UI language instead of mixing languages. */
function localized(language: 'zh' | 'en', key: LocaleKey, values: Record<string, string | number> = {}): string {
  const template: string = (language === 'en' ? en : zh).ui[key];
  return template.replace(/\{(\w+)\}/gu, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

function isBuiltInCardId(id: string): boolean {
  return Boolean(findBuiltInTownBot(id) || findBuiltInTownGroup(id));
}

/** Host service backing Bot & Group Town offline catalog, one-click installs, team assembly, and My Town bundles. */
export class TownService implements TownMethods {
  private queue = new Serial();
  private closing?: Promise<void>;

  constructor(
    private ctx: Context,
    private registry: DshBotRegistry,
    private groups: Groups,
    private domain: Domain<typeof townDomain>,
  ) {}

  private notifyChanged(): void {
    this.registry.invalidate();
    this.ctx.emit('dsh-bot/town-changed');
  }

  private getCustomBot(id: string): TownBotCard | undefined {
    return this.domain.table('custom_bots').get(id);
  }

  private getCustomGroup(id: string): TownGroupCard | undefined {
    return this.domain.table('custom_groups').get(id);
  }

  private resolveBotCard(id: string): TownBotCard | undefined {
    return this.getCustomBot(id) ?? findBuiltInTownBot(id);
  }

  private resolveGroupCard(id: string): TownGroupCard | undefined {
    return this.getCustomGroup(id) ?? findBuiltInTownGroup(id);
  }

  private assertCustomIdAvailable(id: string): void {
    if (isBuiltInCardId(id)) {
      throw new OperationError('conflict');
    }
  }

  async customCatalog(): Promise<TownCustomCatalog> {
    const bots = [...this.domain.table('custom_bots').entries()]
      .map(([, card]) => card)
      .sort((a, b) => a.id.localeCompare(b.id));
    const groups = [...this.domain.table('custom_groups').entries()]
      .map(([, card]) => card)
      .sort((a, b) => a.id.localeCompare(b.id));
    return { bots, groups };
  }

  async installBot(rawInput: unknown): Promise<BotRecord> {
    const input = parse(townInstallBotInputSchema, rawInput);
    const card = this.resolveBotCard(input.cardId);
    if (!card) throw new OperationError('not-found');
    return this.queue.run(async () => this.createBotFromCard(card, input));
  }

  private async createBotFromCard(
    card: TownBotCard,
    input: {
      botId: string;
      name?: string;
      language: 'zh' | 'en';
      params: Record<string, string>;
      personaOverride?: string;
    },
    existingBots?: BotRecord[],
  ): Promise<BotRecord> {
    const bots = existingBots ?? (await this.registry.list());
    if (bots.some((bot) => bot.id === input.botId)) throw new OperationError('conflict');
    const prefix = pickLocalizedPersona(card, input.language, input.params, input.personaOverride);
    const starterPrompt = pickLocalizedStarter(card, input.language, input.params);
    const builtinRole =
      card.builtinRole && !bots.some((bot) => bot.builtinRole === card.builtinRole) ? card.builtinRole : undefined;
    const name = (input.name ?? card.name[input.language]).slice(0, BOT_NAME_MAX_CHARS).trim() || input.botId;
    return this.registry.installTownBot(
      {
        id: input.botId,
        name,
        description: card.oneLiner[input.language].slice(0, 280),
        template: card.template,
        avatarColor: card.avatarColor,
        avatarVariant: card.avatarVariant,
        persona: { prefix },
        skills: { extraDirs: [] },
        mcpServers: [],
        channels: [],
        tools: { deny: [] },
        townCardId: card.id,
        starterPrompt,
      },
      builtinRole,
    );
  }

  async previewGroup(rawInput: unknown): Promise<TownGroupPreview> {
    const input = parse(townGroupPreviewInputSchema, rawInput);
    const card = this.resolveGroupCard(input.cardId);
    if (!card) throw new OperationError('not-found');
    if (card.roles.length > GROUP_MEMBER_LIMIT) throw new OperationError('member-limit');

    const bots = await this.registry.list();
    const statuses = await readPresetStatus(this.registry);
    const activeBots = bots.filter((bot) =>
      statuses.some((status) => status.id === bot.id && status.preset.state === 'ok'),
    );
    const takenIds = new Set(bots.map((bot) => bot.id));
    const usedKeys: BotKey[] = [];
    const overrideByRole = new Map(input.slotOverrides.map((row) => [row.roleId, row]));

    const candidates = activeBots.map((bot) => ({
      bot: { botId: bot.id, botCreatedAt: bot.createdAt },
      name: bot.name,
      template: bot.template,
      ...(bot.avatar ? { avatar: bot.avatar } : {}),
      ...(bot.avatarColor ? { avatarColor: bot.avatarColor } : {}),
      ...(bot.avatarVariant ? { avatarVariant: bot.avatarVariant } : {}),
    }));

    const slots: TownGroupPreviewSlot[] = card.roles.map((role) => {
      const override = overrideByRole.get(role.id);
      const subCard = role.botCardId ? this.resolveBotCard(role.botCardId) : undefined;
      const newBotName = (subCard ? subCard.name[input.language] : role.role[input.language]).slice(0, BOT_NAME_MAX_CHARS);

      const isUnused = (bot: BotRecord) => !usedKeys.some((used) => sameBotKey(used, { botId: bot.id, botCreatedAt: bot.createdAt }));
      let matched: BotRecord | undefined;
      let matchKind: TownGroupPreviewSlot['match'] = 'create';

      const overrideBot = override?.mode === 'reuse' ? override.bot : undefined;
      if (overrideBot) {
        const picked = activeBots.find(
          (bot) => isUnused(bot) && bot.id === overrideBot.botId && bot.createdAt === overrideBot.botCreatedAt,
        );
        if (!picked) throw new OperationError('conflict');
        matched = picked;
        matchKind = 'manual';
      } else if (override?.mode !== 'create') {
        if (role.botCardId) {
          matched = activeBots.find((bot) => bot.townCardId === role.botCardId && isUnused(bot));
          if (matched) matchKind = 'town-card';
        }
        if (!matched && role.builtinRole) {
          matched = activeBots.find((bot) => bot.builtinRole === role.builtinRole && isUnused(bot));
          if (matched) matchKind = 'builtin';
        }
        // A Bot that merely shares the suggested ID is offered as a candidate, never auto-selected:
        // an unrelated user Bot named `writer` must not silently take a team role.
      }

      if (matched) {
        const key = { botId: matched.id, botCreatedAt: matched.createdAt };
        usedKeys.push(key);
        return {
          roleId: role.id,
          role: role.role[input.language],
          ...(role.botCardId ? { botCardId: role.botCardId } : {}),
          template: role.template,
          avatarColor: role.avatarColor,
          avatarVariant: role.avatarVariant,
          mode: 'reuse',
          match: matchKind,
          bot: key,
          newBotName,
          candidates,
        };
      }

      const preferred = override?.newBotId ?? role.preferredBotId;
      const newBotId = nextAvailableBotId(preferred, takenIds);
      takenIds.add(newBotId);
      return {
        roleId: role.id,
        role: role.role[input.language],
        ...(role.botCardId ? { botCardId: role.botCardId } : {}),
        template: role.template,
        avatarColor: role.avatarColor,
        avatarVariant: role.avatarVariant,
        mode: 'create',
        match: 'create',
        newBotId,
        newBotName,
        candidates,
      };
    });

    return townGroupPreviewSchema.parse({
      cardId: card.id,
      name: card.name[input.language],
      mode: card.mode,
      onDemand: card.onDemand,
      slots,
    });
  }

  async assembleGroup(rawInput: unknown) {
    const input = parse(townAssembleGroupInputSchema, rawInput);
    const card = this.resolveGroupCard(input.cardId);
    if (!card) throw new OperationError('not-found');
    if (card.roles.length > GROUP_MEMBER_LIMIT || input.slots.length !== card.roles.length) {
      throw new OperationError('member-limit');
    }

    return this.queue.run(async () => {
      // Replay: the same operation already produced this card's group (for example, the first
      // response was lost). Return it instead of failing on the Bots it created.
      const replay = (await this.groups.list()).find(
        (row) => row.group.operationId === input.operationId && row.group.townCardId === card.id && !row.group.archived,
      );
      if (replay) return townAssembleGroupResultSchema.parse({ group: replay.group, createdBots: [] });
      const bots = await this.registry.list();
      const statuses = await readPresetStatus(this.registry);
      const activeIds = new Set(statuses.filter((status) => status.preset.state === 'ok').map((status) => status.id));
      const existingIds = new Set(bots.map((bot) => bot.id));
      const slotByRole = new Map(input.slots.map((slot) => [slot.roleId, slot]));
      if (slotByRole.size !== card.roles.length) throw new OperationError('invalid');

      const seenReuse = new Set<string>();
      const seenCreate = new Set<string>();
      for (const role of card.roles) {
        const slot = slotByRole.get(role.id);
        if (!slot) throw new OperationError('invalid');
        if (slot.mode === 'reuse') {
          const found = bots.find((bot) => bot.id === slot.bot.botId && bot.createdAt === slot.bot.botCreatedAt);
          if (!found || !activeIds.has(found.id)) throw new OperationError('conflict');
          const keyStr = `${found.id}:${found.createdAt}`;
          if (seenReuse.has(keyStr)) throw new OperationError('conflict');
          seenReuse.add(keyStr);
        } else {
          if (existingIds.has(slot.newBotId) || seenCreate.has(slot.newBotId)) throw new OperationError('conflict');
          seenCreate.add(slot.newBotId);
        }
      }

      const playbook = fillTownTemplate(
        input.playbookOverride ?? card.playbook[input.language],
        card.params,
        input.params,
        input.language,
      ).trim();
      const starterPrompt = fillTownTemplate(card.starterPrompt[input.language], card.params, input.params, input.language)
        .trim()
        .slice(0, GROUP_STARTER_MAX_CHARS);
      if (!playbook || utf8Bytes(playbook) > GROUP_PLAYBOOK_MAX_BYTES || hasCredential(playbook) || hasCredential(starterPrompt)) {
        throw new OperationError('invalid');
      }

      const createdBots: BotRecord[] = [];
      const memberKeys: BotKey[] = [];
      const memberRoles: Array<{ bot: BotKey; role: string }> = [];

      try {
        for (const role of card.roles) {
          const slot = slotByRole.get(role.id);
          if (!slot) throw new OperationError('invalid');
          if (slot.mode === 'reuse') {
            memberKeys.push(slot.bot);
            memberRoles.push({ bot: slot.bot, role: role.role[input.language] });
          } else {
            const subCard = role.botCardId ? this.resolveBotCard(role.botCardId) : undefined;
            const currentBots = [...bots, ...createdBots];
            const botRecord = subCard
              ? await this.createBotFromCard(
                  subCard,
                  {
                    botId: slot.newBotId,
                    ...(slot.newBotName ? { name: slot.newBotName } : {}),
                    language: input.language,
                    params: input.params,
                  },
                  currentBots,
                )
              : await this.registry.installTownBot({
                  id: slot.newBotId,
                  name: (slot.newBotName ?? role.role[input.language]).slice(0, BOT_NAME_MAX_CHARS),
                  description: `${card.name[input.language]} · ${role.role[input.language]}`,
                  template: role.template,
                  avatarColor: role.avatarColor,
                  avatarVariant: role.avatarVariant,
                  persona: {
                    prefix:
                      input.language === 'zh'
                        ? `你是「${role.role.zh}」，负责在团队群组中承担该岗位职责（${card.oneLiner.zh}）。请直接在对话消息中给出结论、核验依据与可执行建议；除非用户明确要求读写本地工作区文件，否则不要主动扫描或写入本地文件。`
                        : `You are ${role.role.en} (${card.oneLiner.en}). Deliver clear findings, evidence checks, and actionable output directly in chat; do not scan or write local workspace files unless explicitly asked by the user.`,
                  },
                  skills: { extraDirs: [] },
                  mcpServers: [],
                  channels: [],
                  tools: { deny: [] },
                  starterPrompt,
                });
            createdBots.push(botRecord);
            const key = { botId: botRecord.id, botCreatedAt: botRecord.createdAt };
            memberKeys.push(key);
            memberRoles.push({ bot: key, role: role.role[input.language] });
          }
        }

        // memberKeys follows the template, even when the caller reorders slots
        // or picks a different existing Bot for the coordinator.
        const leaderRole = townLeaderRole(card);
        const leader = memberKeys[card.roles.findIndex(role => role.id === leaderRole)];
        const group = await this.groups.create({
          operationId: input.operationId,
          name: input.groupName ?? generatedGroupName(card.name[input.language]),
          members: memberKeys,
          memberRoles,
          mode: card.mode,
          onDemand: card.onDemand,
          ...(leader ? { leader, supervision: true } : {}),
          historyConfirmed: true,
          autoAllowExport: input.autoAllowExport ?? true,
          ...(input.cwd ? { cwd: input.cwd } : {}),
          townCardId: card.id,
          playbook,
          starterPrompt,
        });

        return townAssembleGroupResultSchema.parse({ group, createdBots });
      } catch (error) {
        for (const bot of createdBots.reverse()) {
          await this.registry
            .remove(bot.id, {
              deleteMemories: true,
              deleteHome: true,
              expectedCreatedAt: bot.createdAt,
              expectedUpdatedAt: bot.updatedAt,
            })
            .catch(() => {});
        }
        throw error;
      }
    });
  }

  async captureBot(rawInput: unknown): Promise<TownBotCard> {
    const input = parse(townCaptureBotInputSchema, rawInput);
    return this.queue.run(async () => {
      const bot = await this.registry.get(input.bot.botId);
      if (bot.createdAt !== input.bot.botCreatedAt) throw new OperationError('conflict');
      const prefix = (bot.persona.prefix || bot.description || bot.name).trim();
      if (!prefix || hasCredential(prefix) || utf8Bytes(prefix) > PERSONA_PREFIX_MAX_BYTES) {
        throw new OperationError('invalid');
      }
      const id = input.id ?? `custom-bot-${sanitizeCardSlug(bot.id)}`;
      this.assertCustomIdAvailable(id);
      const oneLiner = (input.oneLiner ?? bot.description.trim()) || bot.name;
      const starter =
        (input.starterPrompt ?? bot.starterPrompt?.trim()) ||
        localized(input.language, 'town.capture.botStarter', { name: bot.name });
      const avatarColor = bot.avatarColor && AVATAR_COLOR_TOKENS.includes(bot.avatarColor) ? bot.avatarColor : 'indigo';
      const avatarVariant =
        bot.avatarVariant && bot.avatarVariant !== 'auto' && AVATAR_VARIANTS.includes(bot.avatarVariant)
          ? bot.avatarVariant
          : 'classic';

      const card = townBotCardSchema.parse({
        id,
        district: input.district,
        readiness: 'ready',
        name: { zh: bot.name, en: bot.name },
        oneLiner: { zh: oneLiner, en: oneLiner },
        avatarColor,
        avatarVariant,
        suggestedBotId: bot.id,
        ...(bot.builtinRole ? { builtinRole: bot.builtinRole } : {}),
        template: bot.template,
        persona: { zh: prefix, en: prefix },
        promptLanguage: 'bilingual',
        verify: { zh: starter.slice(0, GROUP_STARTER_MAX_CHARS), en: starter.slice(0, GROUP_STARTER_MAX_CHARS) },
        params: [],
        related: [],
        source: { origin: 'custom' },
      });
      await this.domain.table('custom_bots').put(card.id, card);
      this.notifyChanged();
      return card;
    });
  }

  async captureGroup(rawInput: unknown): Promise<TownGroupCard> {
    const input = parse(townCaptureGroupInputSchema, rawInput);
    return this.queue.run(async () => {
      const view = await this.groups.view(input.group);
      const activeMembers = view.members.filter((member) => member.removedAt === undefined);
      if (activeMembers.length < 2 || activeMembers.length > GROUP_MEMBER_LIMIT) {
        throw new OperationError('member-limit');
      }
      const bots = await this.registry.list();
      const id = input.id ?? `custom-group-${sanitizeCardSlug(view.group.id)}`;
      this.assertCustomIdAvailable(id);
      const roleMap = view.group.memberRoles ?? [];

      const roles = activeMembers.map((member, index) => {
        const bot = bots.find((item) => item.id === member.bot.botId && item.createdAt === member.bot.botCreatedAt);
        const assignedRole =
          roleMap.find((row) => sameBotKey(row.bot, member.bot))?.role ?? bot?.name ?? member.bot.botId;
        const avatarColor = bot?.avatarColor && AVATAR_COLOR_TOKENS.includes(bot.avatarColor) ? bot.avatarColor : 'indigo';
        const avatarVariant =
          bot?.avatarVariant && bot.avatarVariant !== 'auto' && AVATAR_VARIANTS.includes(bot.avatarVariant)
            ? bot.avatarVariant
            : 'classic';
        return {
          id: `role-${index + 1}`,
          role: { zh: assignedRole, en: assignedRole },
          ...(bot?.townCardId ? { botCardId: bot.townCardId } : {}),
          preferredBotId: bot?.id ?? member.bot.botId,
          ...(bot?.builtinRole ? { builtinRole: bot.builtinRole } : {}),
          template: bot?.template ?? ('standard' as const),
          avatarColor,
          avatarVariant,
        };
      });

      const name = view.group.name;
      const playbook =
        view.group.playbook?.trim() || localized(input.language, 'town.capture.groupPlaybook', { name });
      if (hasCredential(playbook) || utf8Bytes(playbook) > GROUP_PLAYBOOK_MAX_BYTES) throw new OperationError('invalid');

      const starter =
        (input.starterPrompt ?? view.group.starterPrompt?.trim()) ||
        localized(input.language, 'town.capture.groupStarter', { name });
      const mode = localized(input.language, `groups.${view.group.mode}` as LocaleKey);
      const oneLiner = (
        input.oneLiner ?? localized(input.language, 'town.capture.groupOneLiner', { count: activeMembers.length, mode })
      ).slice(0, 280);

      const card = townGroupCardSchema.parse({
        id,
        district: 'team',
        readiness: 'ready',
        name: { zh: name, en: name },
        oneLiner: { zh: oneLiner, en: oneLiner },
        mode: view.group.mode,
        onDemand: view.group.onDemand ?? false,
        roles,
        playbook: { zh: playbook, en: playbook },
        starterPrompt: { zh: starter.slice(0, GROUP_STARTER_MAX_CHARS), en: starter.slice(0, GROUP_STARTER_MAX_CHARS) },
        params: [],
        related: [],
        source: { origin: 'custom' },
      });
      await this.domain.table('custom_groups').put(card.id, card);
      this.notifyChanged();
      return card;
    });
  }

  async saveCustomBot(rawCard: unknown): Promise<TownBotCard> {
    const card = parse(townBotCardSchema, rawCard);
    this.assertCustomIdAvailable(card.id);
    return this.queue.run(async () => {
      await this.domain.table('custom_bots').put(card.id, card);
      this.notifyChanged();
      return card;
    });
  }

  async saveCustomGroup(rawCard: unknown): Promise<TownGroupCard> {
    const card = parse(townGroupCardSchema, rawCard);
    this.assertCustomIdAvailable(card.id);
    return this.queue.run(async () => {
      await this.domain.table('custom_groups').put(card.id, card);
      this.notifyChanged();
      return card;
    });
  }

  async removeCustom(rawId: unknown): Promise<boolean> {
    const id = parse(townCardIdSchema, rawId);
    return this.queue.run(async () => {
      const hadBot = Boolean(this.domain.table('custom_bots').get(id));
      const hadGroup = Boolean(this.domain.table('custom_groups').get(id));
      if (hadBot) await this.domain.table('custom_bots').delete(id);
      if (hadGroup) await this.domain.table('custom_groups').delete(id);
      if (hadBot || hadGroup) {
        this.notifyChanged();
        return true;
      }
      return false;
    });
  }

  /**
   * Built-in cards ship with every install, so a bundle that mentions them (older exports did)
   * skips those entries instead of failing the whole import. The bundle is validated as a whole
   * before the first write; the Client previews which custom cards are new or overwritten.
   */
  async importBundle(rawBundle: unknown): Promise<TownCustomCatalog> {
    const bundle = parse(townBundleSchema, rawBundle);
    const bots = bundle.bots.filter((card) => !isBuiltInCardId(card.id));
    const groups = bundle.groups.filter((card) => !isBuiltInCardId(card.id));
    return this.queue.run(async () => {
      for (const bot of bots) await this.domain.table('custom_bots').put(bot.id, bot);
      for (const group of groups) await this.domain.table('custom_groups').put(group.id, group);
      if (bots.length || groups.length) this.notifyChanged();
      return this.customCatalog();
    });
  }

  /** Exports My Town custom cards only; built-in cards are already present on every install. */
  async exportBundle(rawInput: unknown): Promise<TownBundle> {
    const { ids } = parse(z.strictObject({ ids: z.array(townCardIdSchema).max(300).optional() }), rawInput);
    const custom = await this.customCatalog();
    const wanted = ids?.length ? new Set(ids) : undefined;
    const bots = custom.bots.filter((card) => !wanted || wanted.has(card.id));
    const groups = custom.groups.filter((card) => !wanted || wanted.has(card.id));
    if (bots.length === 0 && groups.length === 0) throw new OperationError('not-found');
    return townBundleSchema.parse({ format: 'dsh-bot-town', version: 1, bots, groups });
  }

  close(): Promise<void> {
    this.closing ??= (async () => {
      await this.queue.close();
      await this.domain.close();
    })();
    return this.closing;
  }
}
