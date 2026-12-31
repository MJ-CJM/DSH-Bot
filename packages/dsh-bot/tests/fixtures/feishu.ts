import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Context } from '@deepseek-ai/cordis';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { LlmAdapter, type StreamChunk, type GenerateOptions } from '@deepseek-ai/dsh-llm';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import { expect, vi } from 'vitest';
import { Config, type DshBotRegistry } from '../../lib/host/registry.js';
import { openBotStores } from '../../lib/host/store.js';
import { EgressChecker } from '../../lib/host/data-flow/egress.js';
import { ManagedOutlets } from '../../lib/host/data-flow/outlets.js';
import { OnceGrants } from '../../lib/host/data-flow/grants.js';
import { ChannelPlatforms, type MessageAdapter } from '../../lib/host/im/platforms.js';
import { feishuAdapter } from '../../lib/host/im/feishu.js';
import { MessageChannels } from '../../lib/host/im/channels.js';
import { channelDomain, type Event, type ImService } from '../../lib/host/im/contract.js';
import type { Computers } from '../../lib/host/bot-computer/service.js';
import type { Generate } from '../../lib/host/im/agent.js';
import { channelView, defaultPolicy, type ChannelInput, type Policy } from '../../lib/shared/channels.js';
import { required } from './required.js';

export const fingerprint = (s: string) => createHash('sha256').update(s).digest('hex');
type Consumer = Parameters<ImService['consumeInbound']>[1];
export class Channel implements ImService {
  constructor(readonly platform = 'feishu') {}
  readonly contractVersion = 1;
  readonly inboundVersion = 1;
  readonly consumers = new Map<string, Consumer>();
  readonly apps = new Map(['first', 'second'].map((k) => [k, fingerprint(k)]));
  readonly sent: { bot: string; route: Event['reply']; text: string }[] = [];
  readonly offline = new Set<string>();
  readonly held = new Set<string>();
  readonly lost = new Set<string>();
  readonly listBots = vi.fn(async () => Array.from(this.apps.keys(), (botId) => ({ channel: this.platform, botId })));
  readonly describeBot = vi.fn(async (botId: string) => ({
    version: 1,
    channel: this.platform,
    botId,
    account: { name: `App ${botId}`, fingerprint: this.apps.get(botId) },
    connected: !this.offline.has(botId),
    capabilities: ['exclusive-text-consumer', 'reply-text-checked'],
  }));
  async consumeInbound(bot: string, options: Consumer) {
    if (this.consumers.has(bot) || this.held.has(bot)) throw Object.assign(new Error(), { code: 'consumer-conflict' });
    if (options.expectedFingerprint !== this.apps.get(bot) || this.offline.has(bot)) throw new Error('offline');
    this.consumers.set(bot, options);
    return () => {
      if (this.consumers.get(bot) === options) this.consumers.delete(bot);
    };
  }
  async replyChecked(
    bot: string,
    route: Event['reply'],
    text: string,
    options: { signal: AbortSignal; expectedFingerprint: string }
  ) {
    options.signal.throwIfAborted();
    if (options.expectedFingerprint !== this.apps.get(bot) || !this.consumers.has(bot))
      throw new Error('bad destination');
    this.sent.push({ bot, route, text });
    if (this.lost.has(route.messageId)) throw new Error('lost response after POST');
    return { sent: true, messageId: randomUUID() };
  }
  packet(
    text: string,
    { app = 'first', actor = 'u1', group, thread, message = randomUUID() as string }: Endpoint = {}
  ): Event {
    const conversationId = group ?? `dm-${actor}`;
    return {
      botId: app,
      channel: this.platform,
      version: 1,
      eventId: randomUUID(),
      messageId: message,
      actor: { kind: 'user', id: actor, name: 'same-display' },
      conversation: { kind: group ? 'group' : 'dm', id: conversationId },
      at: new Date().toISOString(),
      text: group ? `@_user_1 ${text}` : text,
      fingerprint: required(this.apps.get(app)),
      mentions: group ? [{ id: 'ou_app', key: '@_user_1' }] : [],
      mentionedAccount: Boolean(group),
      reply: { actorId: actor, conversationId, messageId: message, ...(thread ? { threadId: thread } : {}) },
    };
  }
  async emit(e: Event) {
    const callback = this.consumers.get(e.botId);
    if (!callback) throw new Error(`no consumer on ${e.botId}`);
    expect(await callback.onEvent(e, { signal: new AbortController().signal })).toEqual({ accepted: true });
    return e;
  }
}
interface Endpoint {
  app?: string;
  actor?: string;
  group?: string;
  thread?: string;
  message?: string;
}
type Options = {
  adapters?: readonly MessageAdapter[];
  native?: boolean;
  generate?: Generate;
  pc?: Computers | ((ctx: Context, registry: DshBotRegistry) => Promise<Computers>);
  noService?: boolean;
};
async function setup(ctx: Context, root: string, opts: Options) {
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } });
  await ctx.plugin(Storage).await();
  await ctx.plugin(storageJson, { root }).await();
  await ctx.plugin(storageDomain, { backend: 'json' }).await();
  const dataDir = join(root, 'data');
  const stores = await openBotStores(ctx, { memoryV2: { dataDir } });
  const workspace = await mkdtemp(fileURLToPath(new URL('../../../../.feishu-project-', import.meta.url)));
  ctx.effect(() => () => rm(workspace, { recursive: true, force: true }));
  for (const id of ['alpha', 'beta']) {
    await stores.bots.create({
      id,
      name: `Bot ${id}`,
      defaultCwd: workspace,
      model: { provider: 'conversation-fixture', model: id },
    });
  }
  const kernel = required(stores.memoryKernel);
  const memoryOutlets = new ManagedOutlets(
    new EgressChecker(kernel, new OnceGrants(kernel), (key) =>
      stores.bots.list().some((b) => b.id === key.botId && b.createdAt === key.botCreatedAt)
    )
  );
  await memoryOutlets.recover();
  ctx.effect(() => async () => {
    await memoryOutlets.close();
    memoryOutlets.checker.close();
  });
  const injected = Config({});
  const config = { ...injected, dataDir, messageChannels: { ...required(injected.messageChannels), pollMs: 100 } };
  const bots = stores.bots.list();
  const registry = {
    config,
    memoryOutlets,
    get: async (id: string) => required(bots.find((bot) => bot.id === id)),
    dispatchAccessSnapshot: () => new Map(bots.map(({ id, createdAt }) => [id, { createdAt }])),
    botSnapshot: (id: string, at: number) => bots.find((b) => b.id === id && b.createdAt === at),
  } as unknown as DshBotRegistry;
  ctx.provide('dshBots', registry);
  const im = new Channel();
  const remove = opts.noService ? undefined : ctx.provide('dshIm', im);
  const seen: GenerateOptions[] = [];
  const responses: string[] = [];
  class FixtureAdapter extends LlmAdapter {
    override async listModels(provider: string) {
      return ['alpha', 'beta'].map((id) => ({ id, provider, name: id }));
    }
    override async resolveModel(provider: string, model: string) {
      return { id: model, provider, name: model };
    }
    override async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
      seen.push(options);
      const text = responses.shift() ?? '{"action":"chat","answer":"收到"}';
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }
  await mountAgentLoopTestHarness(ctx);
  ctx.effect(() => ctx.llm.registerAdapter(['conversation-fixture'], new FixtureAdapter()));
  const prompts: Parameters<Generate>[0][] = [];
  const generate: Generate = async (input) => {
    prompts.push(input);
    if (opts.generate) return opts.generate(input);
    return responses.shift() ?? '{"action":"chat","answer":"收到"}';
  };
  let store = await ctx.storageDomain.open(channelDomain);
  const platforms = new ChannelPlatforms(opts.adapters ?? [feishuAdapter]);
  const pc = typeof opts.pc === 'function' ? await opts.pc(ctx, registry) : opts.pc;
  const build = () => new MessageChannels(ctx, registry, store, platforms, pc, opts.native ? undefined : generate);
  let channel = build();
  await channel.start();
  const botKey = (id = 'alpha') => ({ botId: id, botCreatedAt: required(bots.find((b) => b.id === id)).createdAt });
  async function view(id = 'alpha', channelId?: string) {
    return channelView.parse(
      await channel.request({ bot: botKey(id), channelId, action: { kind: 'status' }, revision: 0 })
    );
  }
  async function act(action: ChannelInput['action'], id = 'alpha', revision?: number, selected?: string) {
    const current = await view(id, selected);
    return channelView.parse(
      await channel.request({
        bot: botKey(id),
        channelId: selected ?? current.channelId,
        defaultVersion: current.defaultVersion,
        revision: revision ?? current.revision,
        action,
      })
    );
  }
  const bind = (id = 'alpha', app = 'first') =>
    act(
      { kind: 'bind', platform: 'feishu', account: app, fingerprint: required(im.apps.get(app)), internalOnly: true },
      id
    );
  async function authorize(endpoint: Endpoint = {}, pol: Policy = defaultPolicy(true), id = 'alpha') {
    const address = endpoint.app ?? 'first';
    const channelId = (await view(id)).channels?.find((c) => c.account === `App ${address}`)?.id;
    const pair = await act({ kind: 'pair' }, id, undefined, channelId);
    expect(pair.code).toMatch(/^DSH-[0-9A-F]{12}$/);
    await im.emit(im.packet(required(pair.code), endpoint));
    const person = (await view(id, channelId)).candidate;
    expect(person?.actor).toBe(endpoint.actor ?? 'u1');
    return act({ kind: 'save', subjectId: required(person).id, policy: pol }, id, undefined, channelId);
  }
  async function restart() {
    await channel.close();
    store = await ctx.storageDomain.open(channelDomain);
    channel = build();
    await channel.start();
    await delay(10);
  }
  const wait = async (count: number) =>
    vi.waitFor(() => expect(im.sent).toHaveLength(count), { timeout: 4000, interval: 15 });
  return {
    ctx,
    bots,
    registry,
    platforms,
    config,
    workspace,
    view,
    act,
    bind,
    authorize,
    im,
    remove,
    seen,
    responses,
    prompts,
    wait,
    get channel() {
      return channel;
    },
    get store() {
      return store;
    },
    botKey,
    restart,
    message: (text: string, endpoint?: Endpoint) => im.emit(im.packet(text, endpoint)),
  };
}
export async function runFixture(run: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>, opts: Options = {}) {
  const base = fileURLToPath(new URL('../../../../.dsh-dev/', import.meta.url));
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'feishu-'));
  const ctx = new Context();
  try {
    const fixture = await setup(ctx, root, opts);
    try {
      await run(fixture);
    } finally {
      await fixture.channel.close();
    }
  } finally {
    try {
      // Managed storage can close concurrently with effects on the parent.
      // The real runtime explicitly drains its optional services first.
      await ctx.fiber.dispose();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}
