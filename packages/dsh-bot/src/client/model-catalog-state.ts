import type { Context } from '@deepseek-ai/cordis';
import type { z } from 'zod';
import { capabilityResult, type CapabilitiesMethods } from '../shared/capabilities-contract.js';
import type { BotRecord } from '../shared/schema.js';
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { createPollingCatalog, type BotCatalogOptions } from './state.js';
type Result = z.output<typeof capabilityResult>;
export type ModelCatalogData = Extract<Result, { kind: 'models' }>;
async function requestCapability(ctx: Context, input: Parameters<CapabilitiesMethods['request']>[0]) {
  const remote = ctx.get('remote.dshBot.capabilities') as CapabilitiesMethods | undefined;
  if (!remote) throw new Error('Capabilities unavailable');
  const result = await remote.request(input);
  if (!result.ok) throw result.error;
  return capabilityResult.parse(result.value);
}
export async function readBotFileLocations(ctx: Context, bot: import('../shared/identity.js').BotKey) {
  const result = await requestCapability(ctx, { action: 'fileLocations', bot });
  if (result.kind !== 'fileLocations') throw new Error('Unexpected Bot file locations');
  return result;
}
export async function requestBotFiles(ctx: Context, bot: import('../shared/identity.js').BotKey, operation: import('../shared/bot-files.js').FileOperation) {
  const result = await requestCapability(ctx, { action: 'files', bot, operation });
  if (result.kind !== 'files') throw new Error('Unexpected Bot files');
  return result;
}
export async function readDispatchSummary(ctx: Context, input: import('../shared/dispatch-summary.js').DispatchSummaryRequest) {
  const result = await requestCapability(ctx, input);
  if (result.kind !== 'dispatchSummary') throw new Error('Unexpected work summary');
  return result;
}
export async function dispatchOwner(ctx: Context, sessionId: string, anchor: { commandId?: string; messageId?: string }) {
  const result = await requestCapability(ctx, { action: 'dispatchOwner', sessionId, ...anchor });
  if (result.kind !== 'dispatchOwner') throw new Error('Missing historical Bot');
  return result.bot;
}
export async function requestEngines(ctx:Context,operation:import('../shared/acp.js').AcpOperation) {
  const result=await requestCapability(ctx,{action:'engines',operation});
  if(result.kind!=='engines')throw Error('Unexpected engine directory');
  return result;
}
export async function requestDispatch(ctx: Context, bot: import('../shared/identity.js').BotKey, operation: import('../shared/external-dispatch.js').DispatchOperation) {
  const result = await requestCapability(ctx, { action: 'dispatch', bot, operation });
  if (result.kind !== 'dispatch') throw new Error('Unexpected dispatch receipt');
  return result;
}
export async function readBotWorkspace(ctx: Context, bot: import('../shared/identity.js').BotKey) {
  const result = await requestCapability(ctx, { action: 'workspace', bot });
  if (result.kind !== 'workspace') throw new Error('Unexpected Bot workspace');
  return result;
}
export function createModelCatalog(ctx: Context, options: BotCatalogOptions = {}) {
  const request = (input: Parameters<CapabilitiesMethods['request']>[0]) => requestCapability(ctx, input);
  const catalog = createPollingCatalog(ctx, { providers: [] as ModelCatalogData['providers'] }, async () => {
    const result = await request({ action: 'models' }); if (result.kind !== 'models') throw new Error('Unexpected model catalog'); return { providers: result.providers };
  }, options);
  return { catalog,
    async modelInfo(provider: string, model: string) { const result = await request({ action: 'modelInfo', provider, model });
      if (result.kind !== 'modelInfo') throw new Error('Unexpected model info'); return result.model; },
    async inspect(bot: Pick<BotRecord, 'id' | 'createdAt'>) { const result = await request({ action: 'inspect', bot: { botId: bot.id, botCreatedAt: bot.createdAt } });
      if (result.kind !== 'inspect') throw new Error('Unexpected capabilities'); return result; },
    async freshConversation(bot: Pick<BotRecord, 'id' | 'createdAt'>, expectedSessionId: string | null) {
      const result = await request({ action: 'freshConversation', bot: { botId: bot.id, botCreatedAt: bot.createdAt }, expectedSessionId });
      if (result.kind !== 'conversation') throw new Error('Unexpected conversation receipt');
      return result.sessionId;
    },
    openConversation(sessionId: string) { ctx.uiWorkspace.openSession(sessionId as SessionId); },
    async ownedSkills(bot: Pick<BotRecord, 'id' | 'createdAt'>) {
      const result = await request({ action: 'ownedSkills', bot: { botId: bot.id, botCreatedAt: bot.createdAt } });
      if (result.kind !== 'ownedSkills') throw new Error('Unexpected skill catalog');
      return result;
    },
    async previewSkill(bot: Pick<BotRecord, 'id' | 'createdAt'>, name: string) {
      const result = await request({ action: 'previewSkill', bot: { botId: bot.id, botCreatedAt: bot.createdAt }, name });
      if (result.kind !== 'previewSkill' || result.name !== name) throw new Error('Unexpected skill preview');
      return result.content;
    },
    async readSkill(bot: Pick<BotRecord, 'id' | 'createdAt'>, name: string) { const result = await request({ action: 'skillRead', bot: { botId: bot.id, botCreatedAt: bot.createdAt }, name });
      if (result.kind !== 'skill') throw new Error('Unexpected skill'); return result; },
    async writeSkill(bot: Pick<BotRecord, 'id' | 'createdAt'>, name: string, content: string, expectedHash: string | null) {
      const result = await request({ action: 'skillWrite', bot: { botId: bot.id, botCreatedAt: bot.createdAt }, name, content, expectedHash });
      if (result.kind !== 'skill') throw new Error('Unexpected skill'); return result; },
    async removeSkill(bot: Pick<BotRecord, 'id' | 'createdAt'>, name: string, expectedHash: string) {
      await request({ action: 'skillRemove', bot: { botId: bot.id, botCreatedAt: bot.createdAt }, name, expectedHash }); },
  };
}
export type ModelActions = ReturnType<typeof createModelCatalog>;
