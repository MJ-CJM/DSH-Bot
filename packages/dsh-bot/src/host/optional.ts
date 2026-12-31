import type { Context } from '@deepseek-ai/cordis';
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import type { TypertContribution } from '@deepseek-ai/dsh-typert-registry';
import { OPTIONAL_REMOTE } from '../shared/channel-contract.js';
import type { ComputerInput } from '../shared/computer.js';
import type { SyncInput, TranscriptRequest } from '../shared/channel-chat.js';
import type { ChannelInput } from '../shared/channels.js';
import { computerDomain, Computers } from './bot-computer/service.js';
import { exposeComputerStatus } from './bot-computer/awareness.js';
import { registerChannelTurns } from './im/main-turn.js';
import { feishuAdapter } from './im/feishu.js';
import { ChannelPlatforms } from './im/platforms.js';
import { MessageChannels } from './im/channels.js';
import { channelDomain } from './im/contract.js';
import type { DshBotRegistry } from './registry.js';
import { OperationError } from './common/operations.js';

const contribution = {
  package: 'dsh-bot/optional-v1',
  face: 'host',
  schemas: [],
  get invocations() {
    return OPTIONAL_REMOTE.descriptors;
  },
  model: { services: [], events: [], objects: [] },
} satisfies TypertContribution;
export class ComputerRemote extends TypertRemoteService {
  constructor(
    ctx: Context,
    private service?: Computers
  ) {
    super(ctx, 'dshBotComputerRemote', { namespace: 'dshBot.computer' });
  }
  @Remote async request(input: ComputerInput) {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new OperationError('approval-denied');
    if (!this.service) throw new OperationError('unavailable');
    return this.service.request(input);
  }
}
export class ChannelsRemote extends TypertRemoteService {
  constructor(
    ctx: Context,
    private service?: MessageChannels
  ) {
    super(ctx, 'dshBotChannelsRemote', { namespace: 'dshBot.channels' });
  }
  @Remote async roster() {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new OperationError('approval-denied');
    return this.service?.roster() ?? [];
  }
  @Remote async sync(input: SyncInput) {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new OperationError('approval-denied');
    if (!this.service) throw new OperationError('unavailable');
    return this.service.sync(input);
  }
  @Remote async transcript(input: TranscriptRequest) {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new OperationError('approval-denied');
    if (!this.service) throw new OperationError('unavailable');
    return this.service.transcript(input);
  }
  @Remote async request(input: ChannelInput) {
    if (this.ctx.invocation?.peer.principal.kind !== 'owner') throw new OperationError('approval-denied');
    if (!this.service) throw new OperationError('unavailable');
    return this.service.request(input);
  }
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    dshBotComputerRemote: ComputerRemote;
    dshBotChannelsRemote: ChannelsRemote;
  }
}

export async function registerOptional(ctx: Context, registry: DshBotRegistry) {
  registerChannelTurns(ctx);
  const platforms = new ChannelPlatforms([feishuAdapter]);
  let computers: Computers | undefined, channels: MessageChannels | undefined;
  let end: Promise<void> | undefined;
  let removeStatus: (() => void) | undefined;
  const close = () =>
    (end ??= (async () => {
      removeStatus?.();
      try {
        await channels?.close();
      } finally {
        await computers?.close();
      }
    })());
  await ctx.effect(async () => {
    try {
      computers = new Computers(registry, await ctx.storageDomain.open(computerDomain), ctx);
      await computers.restoreChatOffers();
    } catch {
      ctx.logger.warn('[dsh-bot] Computer storage unavailable');
    }
    removeStatus = exposeComputerStatus(
      registry, async (bot) => computers?.observeOwner(bot), (bot) => computers?.canOfferChat(bot) ?? false
    );
    try {
      const channel = new MessageChannels(
        ctx,
        registry,
        await ctx.storageDomain.open(channelDomain),
        platforms,
        computers
      );
      try {
        await channel.start();
        channels = channel;
      } catch (error) {
        await channel.close();
        throw error;
      }
    } catch {
      ctx.logger.warn('[dsh-bot] MessageChannels storage unavailable');
    }
    return close;
  }, 'dsh-bot: optional services');
  ctx.effect(
    () =>
      ctx.on('dsh-bot/changed', async ({ id }) => {
        await Promise.allSettled([channels?.changed(id), computers?.changed(id)]);
      }),
    'dsh-bot: optional service identity'
  );
  new ComputerRemote(ctx, computers);
  new ChannelsRemote(ctx, channels);
  await ctx.effect(() => ctx.typert.register(contribution), 'dsh-bot: computer and MessageChannels Remote');
  return { close };
}
