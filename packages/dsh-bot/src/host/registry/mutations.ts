import { migrateMemoryDeny } from '../../shared/memory-tool-names.js';
import { type BotCreateInput, type BotRecord, botCreateSchema, botSchema } from '../../shared/schema.js';
import { DshBotError, parseInput } from '../errors.js';
import { resolveUserCwd } from '../home.js';
import { RegistryPresets } from './presets.js';
import type { BotChanged } from './types.js';

export abstract class RegistryMutations extends RegistryPresets {
  protected abstract changed(id: string, action: BotChanged['action']): void;
  protected async syncBotFiles(bot: BotRecord) {
    try { await this.files.initialize(bot); }
    catch { this.ctx.logger.warn('[dsh-bot] Bot files will retry on next access', { botId: bot.id }); }
  }
  protected async createRecord(input: BotCreateInput, action: 'create' | 'duplicate', onboarding?: BotRecord['onboarding'], builtinRole?: BotRecord['builtinRole']): Promise<BotRecord> {
    const fields = parseInput(botCreateSchema, input);
    fields.tools = { ...fields.tools, deny: migrateMemoryDeny(fields.tools.deny) };
    if (fields.defaultCwd !== undefined) fields.defaultCwd = await resolveUserCwd(fields.defaultCwd, this.cwdOptions());
    if (this.stores.bots.list().some((bot) => bot.id === fields.id)) {
      throw new DshBotError('bot/conflict', `Bot '${fields.id}' already exists`);
    }
    const now = Math.max(Date.now(), this.creationTime + 1);
    this.creationTime = now;
    const candidate = parseInput(botSchema, { ...fields, createdAt: now, updatedAt: now, schemaVersion: 1, ...(builtinRole ? { builtinRole } : {}), ...(onboarding ? { onboarding } : {}) });
    // The generation snapshot and stored identity must share their creation
    // time even when preset activation crosses a millisecond boundary.
    const record = await this.transition(fields.id, candidate, () =>
      this.stores.bots.create(fields, candidate.createdAt, onboarding, builtinRole),
    );
    await this.syncBotFiles(record);
    this.changed(record.id, action);
    return record;
  }

}
