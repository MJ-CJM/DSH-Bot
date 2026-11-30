import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
import { builtinRoles, type BuiltinSeed } from '../../shared/builtin-team.js';

const ids = { chief: 'assistant', sidekick: 'sidekick', tally: 'tally' };

export function builtinTeam(language: 'zh' | 'en' = 'zh'): BuiltinSeed[] {
  return builtinRoles.map((builtinRole, order) => {
    const ui = (language === 'zh' ? zh : en).ui;
    return { id: ids[builtinRole], builtinRole, order, name: ui[`builtin.${builtinRole}.name`], description: ui[`builtin.${builtinRole}.description`], persona: { prefix: ui[`builtin.${builtinRole}.persona`] } };
  });
}
