import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import type { BotRecord } from '../shared/schema.js';
import type { BuiltinRole } from '../shared/builtin-team.js';

export function builtinCard(role: BuiltinRole, locale: string) {
  const ui = locale.startsWith('zh') ? zh.ui : en.ui;
  return { name: ui[`builtin.${role}.name`], description: ui[`builtin.${role}.description`], persona: ui[`builtin.${role}.persona`] };
}

export function builtinDescription(bot: BotRecord, locale: string) {
  const role = bot.builtinRole;
  if (role && [en.ui, zh.ui].some(ui => ui[`builtin.${role}.description`] === bot.description)) {
    return builtinCard(role, locale).description;
  }
  return bot.description;
}

/** Unmodified built-in responsibilities follow the UI language; edited text is shown as written. */
export function builtinPersona(bot: Pick<BotRecord, 'builtinRole' | 'persona'>, locale: string) {
  const role = bot.builtinRole;
  if (role && [en.ui, zh.ui].some(ui => ui[`builtin.${role}.persona`] === bot.persona.prefix)) {
    return builtinCard(role, locale).persona;
  }
  return bot.persona.prefix;
}
