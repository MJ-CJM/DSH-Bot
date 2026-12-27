import { z } from 'zod';
import { botIdSchema } from './ids.js';
import { botKeySchema, resourceId } from './identity.js';
import { GROUP_MEMBER_LIMIT } from './group-limits.js';
import { GROUP_PLAYBOOK_MAX_BYTES, GROUP_STARTER_MAX_CHARS, groupModeSchema, groupRecordSchema } from './groups.js';
import { AVATAR_COLOR_TOKENS, AVATAR_VARIANTS, BOT_NAME_MAX_CHARS, PERSONA_PREFIX_MAX_BYTES, botSchema, utf8Bytes } from './schema.js';
import { hasCredential } from './secrets.js';

export const TOWN_DISTRICTS = [
  'team',
  'base',
  'compute',
  'office',
  'creator',
  'life',
  'ecom',
  'design',
  'finance',
  'coding',
] as const;

export const townDistrictSchema = z.enum(TOWN_DISTRICTS);
export type TownDistrict = z.output<typeof townDistrictSchema>;

export const townReadinessSchema = z.enum(['ready', 'schedule', 'integration']);
export type TownReadiness = z.output<typeof townReadinessSchema>;

const safeText = (maxChars = 65536) =>
  z.string().max(maxChars).refine((value) => !hasCredential(value), 'Credential-like content is not permitted');
const nonEmptySafe = (maxChars = 4096) =>
  z.string().trim().min(1).max(maxChars).refine((value) => !hasCredential(value), 'Credential-like content is not permitted');
const localizedPairSchema = z.strictObject({ zh: nonEmptySafe(4096), en: nonEmptySafe(4096) });
const localizedOptionalSchema = z.strictObject({ zh: safeText(4096).optional(), en: safeText(4096).optional() });

export const townParamSchema = z.strictObject({
  key: z.string().trim().min(1).max(120),
  /** What the field means (never an example value). */
  label: nonEmptySafe(160),
  labelEn: nonEmptySafe(160).optional(),
  /** Placeholder hint shown in the empty input; never written into the persona. */
  example: safeText(512).optional(),
  /** Operational default that is prefilled and visible (for example a reminder time). */
  defaultValue: safeText(512).optional(),
});
export type TownParam = z.output<typeof townParamSchema>;

export const townSourceSchema = z.strictObject({
  origin: z.enum(['grok-bot-town', 'dsh-bot', 'custom']),
  cardId: z.string().trim().min(1).max(64).optional(),
  url: z.url().max(512).optional(),
  author: nonEmptySafe(120).optional(),
  authorUrl: z.url().max(512).optional(),
});
export type TownSource = z.output<typeof townSourceSchema>;

export const townCardIdSchema = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9:_-]+$/);

export const townBotCardSchema = z.strictObject({
  id: townCardIdSchema,
  district: townDistrictSchema.exclude(['team']),
  readiness: townReadinessSchema,
  featured: z.boolean().optional(),
  starter: z.boolean().optional(),
  name: localizedPairSchema,
  oneLiner: localizedPairSchema,
  avatarColor: z.enum(AVATAR_COLOR_TOKENS),
  avatarVariant: z.enum(AVATAR_VARIANTS),
  suggestedBotId: botIdSchema,
  builtinRole: z.enum(['chief', 'sidekick', 'tally']).optional(),
  template: z.enum(['standard', 'minimal']),
  persona: z.strictObject({
    zh: nonEmptySafe(PERSONA_PREFIX_MAX_BYTES).refine((v) => utf8Bytes(v) <= PERSONA_PREFIX_MAX_BYTES, 'Persona exceeds 16 KiB'),
    en: nonEmptySafe(PERSONA_PREFIX_MAX_BYTES).refine((v) => utf8Bytes(v) <= PERSONA_PREFIX_MAX_BYTES, 'Persona exceeds 16 KiB').optional(),
  }),
  promptLanguage: z.enum(['bilingual', 'zh']),
  prep: localizedOptionalSchema.optional(),
  scheduleHint: nonEmptySafe(200).optional(),
  verify: z.strictObject({
    zh: nonEmptySafe(GROUP_STARTER_MAX_CHARS),
    en: nonEmptySafe(GROUP_STARTER_MAX_CHARS).optional(),
  }),
  notes: localizedOptionalSchema.optional(),
  params: z.array(townParamSchema).max(16).default([]),
  related: z.array(townCardIdSchema).max(16).default([]),
  source: townSourceSchema,
});
export type TownBotCard = z.output<typeof townBotCardSchema>;

export const townGroupRoleSlotSchema = z.strictObject({
  id: z.string().regex(/^role-[0-9]+$/),
  role: localizedPairSchema,
  botCardId: townCardIdSchema.optional(),
  preferredBotId: botIdSchema,
  builtinRole: z.enum(['chief', 'sidekick', 'tally']).optional(),
  template: z.enum(['standard', 'minimal']),
  avatarColor: z.enum(AVATAR_COLOR_TOKENS),
  avatarVariant: z.enum(AVATAR_VARIANTS),
});
export type TownGroupRoleSlot = z.output<typeof townGroupRoleSlotSchema>;

export const townGroupCardSchema = z.strictObject({
  id: townCardIdSchema,
  district: z.literal('team'),
  readiness: townReadinessSchema,
  featured: z.boolean().optional(),
  name: localizedPairSchema,
  oneLiner: localizedPairSchema,
  mode: groupModeSchema,
  onDemand: z.boolean(),
  roles: z.array(townGroupRoleSlotSchema).min(2).max(GROUP_MEMBER_LIMIT),
  playbook: z.strictObject({
    zh: nonEmptySafe(GROUP_PLAYBOOK_MAX_BYTES).refine((v) => utf8Bytes(v) <= GROUP_PLAYBOOK_MAX_BYTES, 'Playbook exceeds 4 KiB'),
    en: nonEmptySafe(GROUP_PLAYBOOK_MAX_BYTES).refine((v) => utf8Bytes(v) <= GROUP_PLAYBOOK_MAX_BYTES, 'Playbook exceeds 4 KiB'),
  }),
  starterPrompt: z.strictObject({
    zh: nonEmptySafe(GROUP_STARTER_MAX_CHARS),
    en: nonEmptySafe(GROUP_STARTER_MAX_CHARS),
  }),
  prep: localizedOptionalSchema.optional(),
  notes: localizedOptionalSchema.optional(),
  params: z.array(townParamSchema).max(16).default([]),
  related: z.array(townCardIdSchema).max(16).default([]),
  source: townSourceSchema,
});
export type TownGroupCard = z.output<typeof townGroupCardSchema>;

export const townCustomCatalogSchema = z.strictObject({
  bots: z.array(townBotCardSchema),
  groups: z.array(townGroupCardSchema),
});
export type TownCustomCatalog = z.output<typeof townCustomCatalogSchema>;

export const townParamsMapSchema = z.record(z.string().max(120), safeText(1024)).refine(
  (record) => Object.keys(record).length <= 32,
  'Too many template parameters',
);

export const townInstallBotInputSchema = z.strictObject({
  cardId: townCardIdSchema,
  botId: botIdSchema,
  name: nonEmptySafe(BOT_NAME_MAX_CHARS).optional(),
  language: z.enum(['zh', 'en']),
  params: townParamsMapSchema.default({}),
  personaOverride: nonEmptySafe(PERSONA_PREFIX_MAX_BYTES).refine((v) => utf8Bytes(v) <= PERSONA_PREFIX_MAX_BYTES, 'Persona exceeds 16 KiB').optional(),
});
export type TownInstallBotInput = z.input<typeof townInstallBotInputSchema>;

export const townSlotOverrideSchema = z.strictObject({
  roleId: z.string().regex(/^role-[0-9]+$/),
  mode: z.enum(['reuse', 'create']),
  bot: botKeySchema.optional(),
  newBotId: botIdSchema.optional(),
});

export const townGroupPreviewInputSchema = z.strictObject({
  cardId: townCardIdSchema,
  language: z.enum(['zh', 'en']),
  slotOverrides: z.array(townSlotOverrideSchema).max(GROUP_MEMBER_LIMIT).default([]),
});
export type TownGroupPreviewInput = z.input<typeof townGroupPreviewInputSchema>;

export const townGroupPreviewSlotSchema = z.strictObject({
  roleId: z.string(),
  role: z.string(),
  botCardId: townCardIdSchema.optional(),
  template: z.enum(['standard', 'minimal']),
  avatarColor: z.enum(AVATAR_COLOR_TOKENS),
  avatarVariant: z.enum(AVATAR_VARIANTS),
  mode: z.enum(['reuse', 'create']),
  match: z.enum(['town-card', 'builtin', 'preferred', 'manual', 'create']),
  bot: botKeySchema.optional(),
  newBotId: botIdSchema.optional(),
  newBotName: z.string(),
  candidates: z.array(z.strictObject({
    bot: botKeySchema,
    name: z.string(),
    template: z.enum(['standard', 'minimal']),
    avatar: z.string().optional(),
    avatarColor: z.enum(AVATAR_COLOR_TOKENS).optional(),
    avatarVariant: z.enum([...AVATAR_VARIANTS, 'auto']).optional(),
  })),
});
export type TownGroupPreviewSlot = z.output<typeof townGroupPreviewSlotSchema>;

export const townGroupPreviewSchema = z.strictObject({
  cardId: townCardIdSchema,
  name: z.string(),
  mode: groupModeSchema,
  onDemand: z.boolean(),
  slots: z.array(townGroupPreviewSlotSchema),
});
export type TownGroupPreview = z.output<typeof townGroupPreviewSchema>;

export const townAssembleSlotSchema = z.discriminatedUnion('mode', [
  z.strictObject({ roleId: z.string().regex(/^role-[0-9]+$/), mode: z.literal('reuse'), bot: botKeySchema }),
  z.strictObject({
    roleId: z.string().regex(/^role-[0-9]+$/),
    mode: z.literal('create'),
    newBotId: botIdSchema,
    newBotName: nonEmptySafe(BOT_NAME_MAX_CHARS).optional(),
  }),
]);

export const townAssembleGroupInputSchema = z.strictObject({
  operationId: resourceId,
  cardId: townCardIdSchema,
  groupName: nonEmptySafe(BOT_NAME_MAX_CHARS * 2).refine(value => [...value].length <= BOT_NAME_MAX_CHARS).optional(),
  language: z.enum(['zh', 'en']),
  params: townParamsMapSchema.default({}),
  playbookOverride: nonEmptySafe(GROUP_PLAYBOOK_MAX_BYTES).refine((v) => utf8Bytes(v) <= GROUP_PLAYBOOK_MAX_BYTES, 'Playbook exceeds 4 KiB').optional(),
  cwd: z.string().min(1).optional(),
  autoAllowExport: z.boolean().optional(),
  slots: z.array(townAssembleSlotSchema).min(2).max(GROUP_MEMBER_LIMIT),
});
export type TownAssembleGroupInput = z.input<typeof townAssembleGroupInputSchema>;

export const townAssembleGroupResultSchema = z.strictObject({
  group: groupRecordSchema,
  createdBots: z.array(botSchema),
});
export type TownAssembleGroupResult = z.output<typeof townAssembleGroupResultSchema>;

export const townCaptureBotInputSchema = z.strictObject({
  bot: botKeySchema,
  /** UI language for Host-generated defaults (starter prompt). */
  language: z.enum(['zh', 'en']).default('zh'),
  district: townDistrictSchema.exclude(['team']).default('office'),
  oneLiner: nonEmptySafe(280).optional(),
  starterPrompt: nonEmptySafe(GROUP_STARTER_MAX_CHARS).optional(),
  id: townCardIdSchema.optional(),
});
export type TownCaptureBotInput = z.input<typeof townCaptureBotInputSchema>;

export const townCaptureGroupInputSchema = z.strictObject({
  group: z.strictObject({ groupId: resourceId, groupCreatedAt: z.number().nonnegative() }),
  /** UI language for Host-generated defaults (summary, playbook, starter prompt). */
  language: z.enum(['zh', 'en']).default('zh'),
  oneLiner: nonEmptySafe(280).optional(),
  starterPrompt: nonEmptySafe(GROUP_STARTER_MAX_CHARS).optional(),
  id: townCardIdSchema.optional(),
});
export type TownCaptureGroupInput = z.input<typeof townCaptureGroupInputSchema>;

export const townBundleSchema = z.strictObject({
  format: z.literal('dsh-bot-town'),
  version: z.literal(1),
  bots: z.array(townBotCardSchema).max(200).default([]),
  groups: z.array(townGroupCardSchema).max(100).default([]),
}).refine((bundle) => bundle.bots.length + bundle.groups.length > 0, 'Town bundle must contain at least one card');
export type TownBundle = z.output<typeof townBundleSchema>;

/** Extract `{{placeholder}}` parameter keys in order of first appearance. */
export function extractTownParams(text: string): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const match of text.matchAll(/\{\{([^{}\r\n]+)\}\}/gu)) {
    const key = match[1]?.trim();
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  return keys;
}

/** Substitute `{{key}}` placeholders with safe non-credential user values or defaults. */
export function substituteTownParams(
  text: string,
  values: Record<string, string>,
  defaults: Record<string, string> = {},
): string {
  for (const value of Object.values(values)) {
    if (hasCredential(value)) throw new Error('Credential-like parameter value is not permitted');
  }
  return text.replace(/\{\{([^{}\r\n]+)\}\}/gu, (full, rawKey: string) => {
    const key = rawKey.trim();
    const chosen = values[key]?.trim() || defaults[key]?.trim();
    return chosen ? chosen : full;
  });
}

export const TOWN_MISSING_TEXT = { zh: '（未填写）', en: '(not provided)' } as const;

/** Preview helper: like fillTownTemplate, but shows the raw template while a value looks like a secret. */
export function previewTownTemplate(
  text: string,
  params: ReadonlyArray<{ key: string; defaultValue?: string }>,
  values: Record<string, string>,
  language: 'zh' | 'en',
): string {
  try {
    return fillTownTemplate(text, params, values, language);
  } catch {
    return text;
  }
}

const PLACEHOLDER = /\{\{([^{}\r\n]+)\}\}/gu;

/**
 * Fill a card template for a real Bot or group. Declared parameters the user left empty are
 * never left as raw `{{…}}`: a `label: {{x}}` line or segment is dropped, a table row with no
 * filled cell is dropped, and anything else reads as "not provided". Undeclared placeholders
 * (runtime templates the Bot fills itself, such as a shell command) stay literal.
 */
export function fillTownTemplate(
  text: string,
  params: ReadonlyArray<{ key: string; defaultValue?: string }>,
  values: Record<string, string>,
  language: 'zh' | 'en',
): string {
  for (const value of Object.values(values)) {
    if (hasCredential(value)) throw new Error('Credential-like parameter value is not permitted');
  }
  const declared = new Set(params.map((param) => param.key));
  const defaults = Object.fromEntries(params.flatMap((param) => (param.defaultValue ? [[param.key, param.defaultValue]] : [])));
  const resolved = (key: string) => values[key]?.trim() || defaults[key]?.trim() || '';
  const missing = (key: string) => declared.has(key) && !resolved(key);
  const fill = (segment: string) =>
    segment.replace(PLACEHOLDER, (full, rawKey: string) => {
      const key = rawKey.trim();
      if (!declared.has(key)) return full;
      return resolved(key) || TOWN_MISSING_TEXT[language];
    });
  const missingOnly = (segment: string) => {
    const keys = [...segment.matchAll(PLACEHOLDER)].map((match) => match[1]?.trim() ?? '');
    return keys.length > 0 && keys.every(missing);
  };
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const keys = [...line.matchAll(PLACEHOLDER)].map((match) => match[1]?.trim() ?? '');
    if (!keys.some(missing)) {
      out.push(fill(line));
      continue;
    }
    // Markdown table row: drop it when no declared cell was filled.
    if (/^\s*\|.*\|\s*$/u.test(line)) {
      if (keys.filter((key) => declared.has(key)).every(missing)) continue;
      out.push(fill(line));
      continue;
    }
    // `label：{{x}}` segments separated by ｜ (or the whole line) are dropped when x is missing.
    const segments = line.split('｜').filter((segment) => !(missingOnly(segment) && /[：:]\s*\{\{[^{}]+\}\}\s*$/u.test(segment)));
    const kept = segments.join('｜');
    const residual = kept
      .replace(PLACEHOLDER, '')
      .replace(/【[^】]*】/gu, '')
      .replace(/^\s*(?:[-*•]|\d+[.、)])\s*/u, '')
      .replace(/[^｜|：:\n]*[：:]/gu, '')
      .replace(/[\s|｜，,。.;；、()（）]/gu, '');
    if (!residual && keys.every((key) => !declared.has(key) || missing(key))) continue;
    out.push(fill(kept));
  }
  return out.join('\n');
}
