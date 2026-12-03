import type { Context } from '@deepseek-ai/cordis';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type { BotRecord } from '../shared/schema.js';
import type {
  TownAssembleGroupInput,
  TownAssembleGroupResult,
  TownBotCard,
  TownBundle,
  TownCaptureBotInput,
  TownCaptureGroupInput,
  TownCustomCatalog,
  TownGroupCard,
  TownGroupPreview,
  TownGroupPreviewInput,
  TownInstallBotInput,
} from '../shared/town.js';
import { createPollingCatalog, type BotCatalogOptions, type PollingCatalog } from './state.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    'remote.dshBot.town'?: import('../shared/town-contract.js').TownRemoteMethods;
  }
}

export function unwrapTown<T>(result: RemoteResult<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

export interface TownActions {
  catalog: PollingCatalog<TownCustomCatalog>;
  installBot(input: TownInstallBotInput): Promise<BotRecord>;
  previewGroup(input: TownGroupPreviewInput): Promise<TownGroupPreview>;
  assembleGroup(input: TownAssembleGroupInput): Promise<TownAssembleGroupResult>;
  captureBot(input: TownCaptureBotInput): Promise<TownBotCard>;
  captureGroup(input: TownCaptureGroupInput): Promise<TownGroupCard>;
  saveCustomBot(card: TownBotCard): Promise<TownBotCard>;
  saveCustomGroup(card: TownGroupCard): Promise<TownGroupCard>;
  removeCustom(id: string): Promise<boolean>;
  importBundle(bundle: TownBundle): Promise<TownCustomCatalog>;
  exportBundle(ids?: string[]): Promise<TownBundle>;
}

export function createTownActions(
  ctx: Context,
  options: BotCatalogOptions = {},
  onMutate?: () => Promise<void>,
  /** UI language used for Host-generated defaults when saving templates. */
  language: () => 'zh' | 'en' = () => 'zh',
): TownActions {
  const remote = () => {
    const service = ctx.get('remote.dshBot.town');
    if (!service) throw Object.assign(new Error('Town service unavailable'), { code: 'bot/unavailable' });
    return service;
  };

  const catalog = createPollingCatalog<TownCustomCatalog>(
    ctx,
    { bots: [], groups: [] },
    async () => {
      const result = unwrapTown(await remote().customCatalog());
      return result;
    },
    options,
  );

  const afterBotMutation = async () => {
    await Promise.all([catalog.refresh(), onMutate?.()]);
  };

  return {
    catalog,
    async installBot(input) {
      const bot = unwrapTown(await remote().installBot(input));
      await afterBotMutation();
      return bot;
    },
    async previewGroup(input) {
      return unwrapTown(await remote().previewGroup(input));
    },
    async assembleGroup(input) {
      const result = unwrapTown(await remote().assembleGroup(input));
      await afterBotMutation();
      return result;
    },
    async captureBot(input) {
      const card = unwrapTown(await remote().captureBot({ language: language(), ...input }));
      await catalog.refresh();
      return card;
    },
    async captureGroup(input) {
      const card = unwrapTown(await remote().captureGroup({ language: language(), ...input }));
      await catalog.refresh();
      return card;
    },
    async saveCustomBot(card) {
      const saved = unwrapTown(await remote().saveCustomBot(card));
      await catalog.refresh();
      return saved;
    },
    async saveCustomGroup(card) {
      const saved = unwrapTown(await remote().saveCustomGroup(card));
      await catalog.refresh();
      return saved;
    },
    async removeCustom(id) {
      const removed = unwrapTown(await remote().removeCustom(id));
      await catalog.refresh();
      return removed;
    },
    async importBundle(bundle) {
      const updated = unwrapTown(await remote().importBundle(bundle));
      await catalog.refresh();
      return updated;
    },
    async exportBundle(ids) {
      return unwrapTown(await remote().exportBundle(ids ? { ids } : {}));
    },
  };
}
