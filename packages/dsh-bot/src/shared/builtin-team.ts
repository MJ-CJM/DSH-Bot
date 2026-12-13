import type { BotCreateInput } from './schema.js';

export const builtinRoles = ['chief', 'sidekick', 'tally'] as const;
export type BuiltinRole = typeof builtinRoles[number];
export type BuiltinSeed = BotCreateInput & { builtinRole?: BuiltinRole };
const names = {
  chief: ['总管 Bot', 'Chief', '总管'],
  sidekick: ['杂活哥', 'Sidekick'],
  tally: ['额度管家', 'Tally', '额度总管'],
} as const;

export function roleAliases(role?: BuiltinRole): readonly string[] {
  return role ? names[role] : [];
}

/** Local on-demand routing vocabulary for built-in roles (both languages). Never sent to a model. */
const keywords = {
  chief: ['安排', '分派', '派活', '统筹', '计划', '协调', '拆解', '分工', '跟进', 'plan', 'coordinate', 'delegate', 'assign', 'organize'],
  sidekick: ['翻译', '润色', '摘要', '总结', '初稿', '改写', '排版', '文案', '标题', '草稿', 'translate', 'summary', 'summarize', 'draft', 'polish', 'rewrite', 'format'],
  tally: ['用量', '费用', '花费', '花了', '消耗', '额度', '账单', '成本', 'token', 'tokens', 'usage', 'cost', 'quota', 'billing', 'spend'],
} as const;

export function roleKeywords(role?: BuiltinRole): readonly string[] {
  return role ? keywords[role] : [];
}

export function builtinName(bot: { name: string; builtinRole?: BuiltinRole }, language: string) {
  if (!bot.builtinRole) return bot.name;
  const [zh, en] = names[bot.builtinRole];
  return bot.name === zh || bot.name === en ? language.startsWith('zh') ? zh : en : bot.name;
}

export function alternateBuiltinName(role: BuiltinRole, language: string) {
  return names[role][language.startsWith('zh') ? 1 : 0];
}
