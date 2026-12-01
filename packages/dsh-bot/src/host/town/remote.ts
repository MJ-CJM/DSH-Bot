import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry';
import { TOWN_REMOTE, type TownMethods } from '../../shared/town-contract.js';
import { OperationError } from '../common/operations.js';
import type { TownService } from './service.js';

export const TOWN_HOST = {
  package: 'dsh-bot/town',
  face: 'host',
  schemas: [],
  get invocations() {
    return TOWN_REMOTE.descriptors;
  },
  model: { services: [], events: [], objects: [] },
} satisfies TypertContribution;

export class TownRemote extends TypertRemoteService {
  constructor(
    ctx: Context,
    private town: TownService,
  ) {
    super(ctx, 'dshBotTownRemote', { namespace: 'dshBot.town' });
  }

  private assertOwner(): void {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') {
      throw new OperationError('approval-denied');
    }
  }

  @Remote
  async customCatalog() {
    this.assertOwner();
    return this.town.customCatalog();
  }

  @Remote
  async installBot(input: Parameters<TownMethods['installBot']>[0]) {
    this.assertOwner();
    return this.town.installBot(input);
  }

  @Remote
  async previewGroup(input: Parameters<TownMethods['previewGroup']>[0]) {
    this.assertOwner();
    return this.town.previewGroup(input);
  }

  @Remote
  async assembleGroup(input: Parameters<TownMethods['assembleGroup']>[0]) {
    this.assertOwner();
    return this.town.assembleGroup(input);
  }

  @Remote
  async captureBot(input: Parameters<TownMethods['captureBot']>[0]) {
    this.assertOwner();
    return this.town.captureBot(input);
  }

  @Remote
  async captureGroup(input: Parameters<TownMethods['captureGroup']>[0]) {
    this.assertOwner();
    return this.town.captureGroup(input);
  }

  @Remote
  async saveCustomBot(card: Parameters<TownMethods['saveCustomBot']>[0]) {
    this.assertOwner();
    return this.town.saveCustomBot(card);
  }

  @Remote
  async saveCustomGroup(card: Parameters<TownMethods['saveCustomGroup']>[0]) {
    this.assertOwner();
    return this.town.saveCustomGroup(card);
  }

  @Remote
  async removeCustom(id: Parameters<TownMethods['removeCustom']>[0]) {
    this.assertOwner();
    return this.town.removeCustom(id);
  }

  @Remote
  async importBundle(bundle: Parameters<TownMethods['importBundle']>[0]) {
    this.assertOwner();
    return this.town.importBundle(bundle);
  }

  @Remote
  async exportBundle(input: Parameters<TownMethods['exportBundle']>[0]) {
    this.assertOwner();
    return this.town.exportBundle(input);
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    dshBotTownRemote: TownRemote;
  }
}
