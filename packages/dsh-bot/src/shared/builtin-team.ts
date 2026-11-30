import type { BotCreateInput } from './schema.js';

export const builtinRoles = ['chief', 'sidekick', 'tally'] as const;
export type BuiltinRole = typeof builtinRoles[number];
export type BuiltinSeed = BotCreateInput & { builtinRole?: BuiltinRole };
const names = {
  chief: ['总管 Bot', 'Chief', '总管'],
  sidekick: ['杂活哥', 'Sidekick'],
  tally: ['额度管家', 'Tally'],
} as const;

export function roleAliases(role?: BuiltinRole): readonly string[] {
  return role ? names[role] : [];
}

export function builtinName(bot: { name: string; builtinRole?: BuiltinRole }, language: string) {
  if (!bot.builtinRole) return bot.name;
  const [zh, en] = names[bot.builtinRole];
  return bot.name === zh || bot.name === en ? language.startsWith('zh') ? zh : en : bot.name;
}

export function alternateBuiltinName(role: BuiltinRole, language: string) {
  return names[role][language.startsWith('zh') ? 1 : 0];
}
