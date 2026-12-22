import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import { entryListSchema } from '@deepseek-ai/cordis-plugin-include';
import { entryListProblem, type PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry';
import { load } from 'js-yaml';
import type { BotRecord } from '../shared/schema.js';
import { DshBotError } from './errors.js';

export interface ComposerConfig {
  dataDir: string;
  selfSkillBotIds?: readonly string[];
  presetIdPrefix: string;
  presetOrder: number;
}
type Row = PresetDefinition['plugins'][number];
const botContextModule = 'dsh-botgroup/bot-context';

export function botSkillsDirectory(botId: string, config: Pick<ComposerConfig, 'dataDir'>): string {
  return join(config.dataDir, 'bots', botId, 'skills');
}

/** Host-owned files are independent of the storageDomain backend. Never remove
 * a directory on rollback/delete: it may contain user-authored skills. */
export async function ensureBotSkillsDirectory(botId: string, config: Pick<ComposerConfig, 'dataDir'>): Promise<void> {
  const path = botSkillsDirectory(botId, config);
  try {
    await mkdir(path, { recursive: true });
  } catch (cause) {
    throw new DshBotError('bot/preset-failed', `Cannot prepare skills directory '${path}'`, { cause });
  }
}

function flattenRows(rows: readonly Row[]): Row[] {
  return rows.flatMap((row) => [row, ...(row.group === true ? flattenRows(row.config as Row[]) : [])]);
}

function objectConfig(row: Row): Record<string, unknown> {
  if (row.config === undefined) return {};
  if (row.config === null || typeof row.config !== 'object' || Array.isArray(row.config)) {
    throw new Error(`Row '${row.id ?? row.name}' requires an object config`);
  }
  return row.config as Record<string, unknown>;
}

/** rc.2 readDocument uses the public Loader entry-list dialect. Expressions
 * remain { __jsExpr } nodes until the Host Loader evaluates them. */
export async function composeBotPreset(
  bot: BotRecord,
  ctx: Pick<Context, 'agentPresets'> & Partial<Pick<Context, 'dshBots'>>,
  config: ComposerConfig | undefined = ctx.dshBots?.config,
): Promise<PresetDefinition> {
  try {
    if (!config) throw new Error('Bot composer requires the Host registry config');
    const document = await ctx.agentPresets.readDocument(bot.template);
    if (document.agentPreset !== bot.template) throw new Error('Template identity does not match the requested preset');
    const value: unknown = load(document.content, { schema: entryListSchema });
    const problem = entryListProblem(value);
    if (problem) throw new Error(problem);
    const rows = structuredClone(value) as Row[];
    const personas = rows.filter((row) => row.id === 'persona');
    if (personas.length !== 1) throw new Error('Template must contain exactly one persona row');
    const allRows = flattenRows(rows);
    // standard already ships this native plugin; minimal does not. Preserve
    // Host-provided rows/configuration and never duplicate nested providers.
    if (!allRows.some((row) => row.name === '@deepseek-ai/dsh-tool-schedule')) {
      if (allRows.some((row) => row.id === 'tool-schedule')) throw new Error('Template tool-schedule id collision');
      rows.push({ id: 'tool-schedule', name: '@deepseek-ai/dsh-tool-schedule' });
    }
    if (allRows.some((row) => row.id === 'bot-context' || row.name === botContextModule || row.name === 'dsh-bot/bot-context')) {
      throw new Error('Template already contains bot-context');
    }
    const skills = allRows.filter((row) => row.name === '@deepseek-ai/dsh-skill-filesystem');
    if (
      skills.length > 1 ||
      (skills[0] && !rows.includes(skills[0])) ||
      (bot.template === 'standard' && skills.length !== 1)
    ) {
      throw new Error('Template must contain exactly one skill-filesystem row (minimal may omit it)');
    }
    const persona = personas[0];
    if (!persona) throw new Error('Missing persona');
    rows[rows.indexOf(persona)] = { ...persona, name: '@deepseek-ai/dsh-persona', config: { ...bot.persona } };
    const skillsRow = skills[0] ?? { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem' };
    const configuredSkills: Row = {
      ...skillsRow,
      config: {
        ...objectConfig(skillsRow),
        customSkillDirs: [botSkillsDirectory(bot.id, config), ...bot.skills.extraDirs],
      },
    };
    if (skills.length) rows[rows.indexOf(skillsRow)] = configuredSkills;
    else {
      if (rows.some((row) => row.id === skillsRow.id)) throw new Error('Template skill-filesystem id collision');
      rows.push(configuredSkills);
    }
    if (config.selfSkillBotIds?.includes(bot.id)) {
      // A separate Cordis layer prevents host runtime and bundled providers
      // from participating in either model or explicit user lookup.
      const inner: Row[] = [
        { id: 'bot-skill-boundary', name: 'dsh-botgroup/owned-skill-scope', config: { botId: bot.id } },
        { id: 'bot-skill-shell', name: '@deepseek-ai/dsh-bash-sandbox' },
      ];
      const moved = new Set(['tool-skill','tool-bash','tool-fs','tool-fs-search','tool-present','agent-instructions']);
      for (const row of rows.slice()) {
        if (row === configuredSkills) rows.splice(rows.indexOf(row),1);
        else if (moved.has(row.name.replace('@deepseek-ai/dsh-', ''))) {
          rows.splice(rows.indexOf(row), 1);
          inner.push(row);
        }
      }
      if (flattenRows(rows).some(r => /dsh-(?:tool-skill|skill-|tool-bash|tool-fs)/.test(r.name)))
        throw new Error('Unexpected inherited skill or workspace provider');
      rows.push({id:'bot-owned-skills',name:'cordis:group',group:true,
        isolate:{skills:true,subprocess:true,shell:true,fs:true},config:inner});
    }
    // The generation captures tools/model from registry.presetBot() at activation;
    // its only public row parameter is the bound identity.
    rows.push({ id: 'bot-context', name: botContextModule, config: { botId: bot.id } });
    return {
      id: `${config.presetIdPrefix}${bot.id}`,
      name: bot.name,
      description: bot.description,
      order: bot.order ?? config.presetOrder,
      plugins: rows,
    };
  } catch (cause) {
    throw new DshBotError(
      'bot/preset-failed',
      `Cannot compose Bot '${bot.id}' from '${bot.template}': ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}
