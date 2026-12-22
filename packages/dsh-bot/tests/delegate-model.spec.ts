import { randomUUID } from 'node:crypto';
import { Context } from '@deepseek-ai/cordis';
import type { Agent, AgentOptions } from '@deepseek-ai/dsh-agent';
import { createUserMessage, ReasoningEffortId, ToolCallId } from '@deepseek-ai/dsh-llm';
import { bindScopeParent, createScope } from '@deepseek-ai/dsh-scope';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import {
  resolveChildAgentOptions,
  snapshotSubagentDescriptor,
  type SubagentActivationSpec,
} from '@deepseek-ai/dsh-subagent';
import SystemPrompt from '@deepseek-ai/dsh-system-prompt';
import ToolRuntime from '@deepseek-ai/dsh-tools';
import ApprovalService from '@deepseek-ai/dsh-user-approval';
import { describe, expect, it, vi } from 'vitest';
import { botAgentOptions } from '../src/host/common/model-routes.js';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { registerDelegateTool } from '../src/host/delegate/tool.js';
import { DshBotError } from '../src/host/errors.js';
import { OperationError } from '../src/host/common/operations.js';
import { engineKey, peerRoute } from '../src/host/external-dispatch/peer.js';
import type { DshBotRegistry } from '../src/host/registry.js';
import { ScopedCollaboration, type CollaborationScope } from '../src/host/supergroup/collaboration.js';
import { botCreateSchema, botSchema, type BotRecord } from '../src/shared/schema.js';

type CompatibleSpec = SubagentActivationSpec & SubagentActivationSpec['request'];

function makeBot(id: string, name: string, model?: BotRecord['model'], createdAt = 1): BotRecord {
  return botSchema.parse({
    ...botCreateSchema.parse({
      id,
      name,
      ...(model ? { model } : {}),
      memory: { enabled: false, injectLimit: 20 },
    }),
    createdAt,
    updatedAt: createdAt,
    schemaVersion: 1,
  });
}

async function delegateFixture(options: {
  bots: BotRecord[];
  catalogs?: Map<string, string[]>;
  agentOptionsCap?: boolean;
}) {
  const ctx = new Context();
  await ctx.plugin(SystemPrompt, {}).await();
  await ctx.plugin(ToolRuntime, { mode: 'native' }).await();
  await ctx.plugin(ApprovalService, { policy: 'ask' }).await();

  const records = new Map(options.bots.map((bot) => [bot.id, bot]));
  const catalogs = options.catalogs ?? new Map<string, string[]>([
    ['deepseek', ['deepseek-v4.1-flash']],
    ['claude', ['claude-opus-5-5']],
  ]);
  const listModels = vi.fn(async (provider: string) =>
    (catalogs.get(provider) ?? []).map((id) => ({ id, provider, name: id })),
  );
  ctx.provide('llm', {
    listProviders: () => [...catalogs.keys()].map((id) => ({ id, name: id })),
    listModels,
  } as unknown as Context['llm']);

  const registry = {
    config: { supergroup: { enabled: false, maxMembers: 4 }, groupMaxDepth: 1, messagingEnabled: true },
    get: vi.fn(async (id: string) => {
      const bot = records.get(id);
      if (!bot) throw new Error(`missing bot ${id}`);
      return structuredClone(bot);
    }),
    status: vi.fn(async () =>
      [...records.values()].map((bot) => ({
        id: bot.id,
        presetId: `bot-${bot.id}`,
        preset: { state: 'ok' as const },
      })),
    ),
    botSnapshot: (id: string, createdAt?: number) => {
      const bot = records.get(id);
      return bot && (createdAt === undefined || bot.createdAt === createdAt) ? structuredClone(bot) : undefined;
    },
  } as unknown as DshBotRegistry;
  ctx.provide('dshBots', registry);
  ctx.provide('dshBotAutomationStores', { runs: { getBySession: () => undefined } } as unknown as Context['dshBotAutomationStores']);

  const provider = {
    inheritsParentContext: false,
    continuable: true,
    capabilities: {
      agentPreset: true,
      depthLimit: true,
      agentOptions: options.agentOptionsCap ?? true,
    },
  };
  const activations: CompatibleSpec[] = [];
  const startActivation = vi.fn(async (spec: CompatibleSpec) => {
    activations.push(spec);
    return {
      childId: SessionId(`child-${activations.length}`),
      result: Promise.resolve({ stopReason: 'completed' as const, output: [{ type: 'text' as const, text: 'OK' }] }),
      dispose: async () => {},
    };
  });
  ctx.provide('subagents', {
    getProvider: (name: string) => (name === 'spawn' ? provider : undefined),
    startActivation,
  } as unknown as Context['subagents']);

  ctx.on('approval/request', async () => 'allowed-once');

  let ownerCtx!: Context;
  await ctx.plugin({
    inject: ['tools', 'systemPrompt', 'dshBots', 'llm', 'dshBotAutomationStores', 'subagents'],
    apply(injected: Context) {
      ownerCtx = injected;
    },
  }).await();

  const createOwner = (botId: string, parentOptions: AgentOptions = {
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    reasoningEffort: ReasoningEffortId('high'),
  }) => {
    const bot = records.get(botId);
    if (!bot) throw new Error(`missing owner ${botId}`);
    const presetKey = {};
    const id = SessionId(`session-${randomUUID()}`);
    const session = Session.create(id, undefined, { version: 4, id, createdAt: Date.now(), isSeeded: false });
    session.append('turn/start', { turn: 0 });
    session.append('step/start', { turn: 0, step: 0 });
    session.append(
      'user/message',
      createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '请委派复核' }] }),
      { surfaceOp: 'append' },
    );
    const payload = { id, session, options: parentOptions, ctx: ownerCtx };
    const agent = payload as unknown as Agent;
    bindScopeParent(agent, presetKey);
    const scope = createScope(ownerCtx, agent);
    payload.ctx = scope.ctx;
    bindings.set(agent, { botId: bot.id, botCreatedAt: bot.createdAt });
    const releaseTool = registerDelegateTool(agent);
    return {
      agent,
      dispose: async () => {
        releaseTool();
        bindings.delete(agent);
        await scope.dispose();
      },
    };
  };

  const execute = (agent: Agent, args: { targetBotId: string; task: string; title?: string }, signal?: AbortSignal) =>
    ctx.tools.execute({
      agent,
      name: 'bot_delegate',
      arguments: args,
      callId: ToolCallId(randomUUID()),
      signal: signal ?? new AbortController().signal,
    });

  return {
    ctx,
    registry,
    records,
    catalogs,
    listModels,
    provider,
    activations,
    startActivation,
    createOwner,
    execute,
    close: () => ctx.fiber.dispose(),
  };
}

function collaborationFixture(options: {
  bots: BotRecord[];
  catalogs?: Map<string, string[]>;
  agentOptionsCap?: boolean;
}) {
  const controller = new AbortController();
  const records = new Map(options.bots.map((bot) => [bot.id, bot]));
  const sender = options.bots[0];
  const recipient = options.bots[1];
  if (!sender || !recipient) throw new Error('Expected sender and recipient bots');
  const owner = {
    session: { id: SessionId('main-codex'), header: {} },
    options: { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: ReasoningEffortId('high') },
  } as unknown as Agent;
  bindings.set(owner, { botId: sender.id, botCreatedAt: sender.createdAt });

  const scope: CollaborationScope = {
    workId: 'work-1',
    operationId: 'op-1',
    origin: owner,
    messageId: 'human-1',
    text: '请复核本次实现',
    owner: { botId: sender.id, botCreatedAt: sender.createdAt },
    readers: [
      { botId: sender.id, botCreatedAt: sender.createdAt },
      { botId: recipient.id, botCreatedAt: recipient.createdAt },
    ],
    expiresAt: Date.now() + 300_000,
    signal: controller.signal,
    check: vi.fn(async () => {
      controller.signal.throwIfAborted();
    }),
  };

  const registry = {
    config: { supergroup: { enabled: true, maxMembers: 4 }, groupMaxDepth: 1, messagingEnabled: true },
    get: vi.fn(async (id: string) => {
      const bot = records.get(id);
      if (!bot) throw new Error(`missing ${id}`);
      return structuredClone(bot);
    }),
    status: vi.fn(async () =>
      [...records.values()].map((bot) => ({ id: bot.id, preset: { state: 'ok' as const }, presetId: `bot-${bot.id}` })),
    ),
  } as unknown as DshBotRegistry;

  const catalogs = options.catalogs ?? new Map<string, string[]>([
    ['deepseek', ['deepseek-v4.1-flash']],
    ['claude', ['claude-opus-5-5']],
  ]);
  const llm = {
    listProviders: () => [...catalogs.keys()].map((id) => ({ id, name: id })),
    listModels: vi.fn(async (provider: string) =>
      (catalogs.get(provider) ?? []).map((id) => ({ id, provider, name: id })),
    ),
  };

  const provider = {
    inheritsParentContext: false,
    continuable: true,
    capabilities: { agentPreset: true, depthLimit: true, agentOptions: options.agentOptionsCap ?? true },
  };
  const activations: CompatibleSpec[] = [];
  const startActivation = vi.fn(async (spec: CompatibleSpec) => {
    activations.push(spec);
    const protocol = JSON.parse((spec.request.prompt[0] as { text: string }).text);
    return {
      childId: spec.childId ?? SessionId(`collab-child-${activations.length}`),
      result: Promise.resolve({
        stopReason: 'completed' as const,
        output: [{ type: 'text' as const, text: protocol.kind === 'dsh-bot-message-draft' ? '请复核细节' : '复核通过' }],
      }),
      dispose: async () => {},
    };
  });
  const projectScoped = vi.fn(async (input: { kind: string; operationId: string; workId: string }) => ({
    messageId: `${input.operationId}:${input.kind}`,
    threadId: input.workId,
    fromSessionId: 'main-codex',
    toSessionId: 'main-review',
  }));
  const finishScoped = vi.fn(async () => {});
  const messaging = {
    exclusiveTarget: async (_target: unknown, run: () => Promise<unknown>) => run(),
    projectScoped,
    finishScoped,
  };
  const ctx = {
    subagents: { getProvider: () => provider, startActivation },
    logger: { warn: vi.fn() },
    get: (name: string) => (name === 'dshBotMessaging' ? messaging : name === 'llm' ? llm : undefined),
  } as unknown as Context;
  const hooks = {
    authorize: vi.fn(async () => scope),
    reserve: vi.fn(async () => {}),
    finish: vi.fn(async () => {}),
  };
  const service = new ScopedCollaboration(ctx, registry, hooks);
  return { service, hooks, owner, controller, activations, startActivation, finishScoped, catalogs, provider };
}

describe('botAgentOptions helper', () => {
  it('returns undefined when Bot model is absent and sets explicit undefined effort when effort is omitted', () => {
    expect(botAgentOptions({ model: undefined })).toBeUndefined();
    const withoutEffort = botAgentOptions({ model: { provider: 'claude', model: 'claude-opus-5-5' } });
    expect(withoutEffort).toEqual({ provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: undefined });
    expect(withoutEffort && Object.hasOwn(withoutEffort, 'reasoningEffort')).toBe(true);
    expect(botAgentOptions({ model: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'low' } }))
      .toEqual({ provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: ReasoningEffortId('low') });
  });
});

describe('direct bot_delegate model propagation', () => {
  it('passes target Bot model in both request.agentOptions and top-level agentOptions, clearing parent reasoningEffort', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' }, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-5-5' }, 2),
      ],
    });
    const owner = f.createOwner('real-codex');
    try {
      const outcome = await f.execute(owner.agent, { targetBotId: 'real-review', task: '复核这段实现', title: '复核' });
      expect(outcome.isError).toBe(false);
      expect(f.activations).toHaveLength(1);
      const spec = f.activations[0];
      if (!spec) throw new Error('Expected activation');
      expect(spec.request.agentPreset).toBe('bot-real-review');
      expect(spec.request.agentOptions).toEqual({
        provider: 'claude',
        model: 'claude-opus-5-5',
        reasoningEffort: undefined,
      });
      expect(spec.request.agentOptions && Object.hasOwn(spec.request.agentOptions, 'reasoningEffort')).toBe(true);
      expect(spec.agentOptions).toEqual(spec.request.agentOptions);
    } finally {
      await owner.dispose();
      await f.close();
    }
  });

  it('preserves explicit target reasoningEffort and clears parent effort even on the same provider/model route', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' }, 1),
        makeBot('same-route-no-effort', '同路由无强度', { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, 2),
        makeBot('explicit-effort', '显式强度', { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'low' }, 3),
      ],
    });
    const owner = f.createOwner('real-codex');
    try {
      expect((await f.execute(owner.agent, { targetBotId: 'same-route-no-effort', task: 'Task A' })).isError).toBe(false);
      expect((await f.execute(owner.agent, { targetBotId: 'explicit-effort', task: 'Task B' })).isError).toBe(false);
      const firstOpts = f.activations[0]?.request.agentOptions;
      expect(firstOpts).toEqual({
        provider: 'deepseek',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: undefined,
      });
      expect(firstOpts && Object.hasOwn(firstOpts, 'reasoningEffort')).toBe(true);
      expect(f.activations[1]?.request.agentOptions).toEqual({
        provider: 'claude',
        model: 'claude-opus-5-5',
        reasoningEffort: ReasoningEffortId('low'),
      });
    } finally {
      await owner.dispose();
      await f.close();
    }
  });

  it('omits agentOptions when target Bot has no configured model (inherits parent route even without agentOptions capability)', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, 1),
        makeBot('real-plain', '真实测试-默认', undefined, 2),
      ],
      agentOptionsCap: false,
    });
    const owner = f.createOwner('real-codex');
    try {
      const outcome = await f.execute(owner.agent, { targetBotId: 'real-plain', task: '沿用父模型' });
      expect(outcome.isError).toBe(false);
      expect(f.activations).toHaveLength(1);
      const spec = f.activations[0];
      if (!spec) throw new Error('Expected activation');
      expect(Object.hasOwn(spec.request, 'agentOptions')).toBe(false);
      expect(Object.hasOwn(spec, 'agentOptions')).toBe(false);
    } finally {
      await owner.dispose();
      await f.close();
    }
  });

  it('handles self-delegation consistently with target Bot configuration', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('configured-self', '自委派有模型', { provider: 'claude', model: 'claude-opus-5-5' }, 1),
        makeBot('plain-self', '自委派无模型', undefined, 2),
      ],
    });
    const configured = f.createOwner('configured-self');
    const plain = f.createOwner('plain-self');
    try {
      expect((await f.execute(configured.agent, { targetBotId: 'configured-self', task: '自查' })).isError).toBe(false);
      expect(f.activations[0]?.request.agentOptions).toEqual({
        provider: 'claude',
        model: 'claude-opus-5-5',
        reasoningEffort: undefined,
      });
      expect((await f.execute(plain.agent, { targetBotId: 'plain-self', task: '自查默认' })).isError).toBe(false);
      const plainSpec = f.activations[1];
      if (!plainSpec) throw new Error('Expected self-delegation activation');
      expect(Object.hasOwn(plainSpec.request, 'agentOptions')).toBe(false);
    } finally {
      await configured.dispose();
      await plain.dispose();
      await f.close();
    }
  });

  it('rejects unavailable target Bot model before calling startActivation instead of falling back to parent model', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, 1),
        makeBot('broken-review', '失效模型复核', { provider: 'claude', model: 'missing-model' }, 2),
      ],
    });
    const owner = f.createOwner('real-codex');
    try {
      const outcome = await f.execute(owner.agent, { targetBotId: 'broken-review', task: '复核' });
      expect(outcome.isError).toBe(true);
      expect(f.startActivation).not.toHaveBeenCalled();
      expect(JSON.stringify(outcome)).toContain('bot/preset-failed');
      expect(JSON.stringify(outcome)).toContain('claude/missing-model');
    } finally {
      await owner.dispose();
      await f.close();
    }
  });

  it('refuses configured target Bot model when native spawn lacks agentOptions capability with explicit diagnostic message', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', undefined, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-5-5' }, 2),
      ],
      agentOptionsCap: false,
    });
    const owner = f.createOwner('real-codex');
    try {
      const outcome = await f.execute(owner.agent, { targetBotId: 'real-review', task: '复核' });
      expect(outcome.isError).toBe(true);
      expect(f.startActivation).not.toHaveBeenCalled();
      expect(JSON.stringify(outcome)).toContain('automation/unavailable');
      expect(JSON.stringify(outcome)).toContain('Native spawn does not support Bot model selection');
    } finally {
      await owner.dispose();
      await f.close();
    }
  });

  it('refuses a changed recipient between approval and catalog resolution', async () => {
    const recipient = makeBot('review', 'Review', { provider: 'claude', model: 'claude-opus-5-5' }, 2);
    const f = await delegateFixture({ bots: [makeBot('sender', 'Sender'), recipient] });
    const owner = f.createOwner('sender');
    try {
      f.listModels.mockImplementationOnce(async provider => {
        f.records.set(recipient.id, { ...recipient, updatedAt: 3 });
        return [{ provider, id: 'claude-opus-5-5', name: 'Review' }];
      });
      const result = await f.execute(owner.agent, { targetBotId: recipient.id, task: 'Review' });
      expect(result.isError).toBe(true);
      expect(f.startActivation).not.toHaveBeenCalled();
    } finally {
      await owner.dispose();
      await f.close();
    }
  });

  it('redacts unexpected internal errors while propagating async exec.signal abort during assertBotRoute', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-5-5' }, 2),
      ],
    });
    const owner = f.createOwner('real-codex');
    try {
      // 1. Unexpected internal error from startActivation is redacted (never leaks secret message).
      f.startActivation.mockRejectedValueOnce(new Error('secret-internal-token-xyz'));
      const failed = await f.execute(owner.agent, { targetBotId: 'real-review', task: 'Review' });
      expect(failed.isError).toBe(true);
      if (failed.isError) {
        expect(failed.error.message).toBe('Delegate request could not be accepted');
        expect(failed.error.message).not.toContain('secret-internal-token-xyz');
      }

      // 2. Async abort while assertBotRoute is waiting on listModels preserves abort instead of generalizing to code '20'.
      let releaseList!: () => void;
      const listStarted = new Promise<void>((resolve) => {
        f.listModels.mockImplementationOnce(async () => {
          resolve();
          await new Promise<void>((r) => { releaseList = r; });
          return [{ id: 'claude-opus-5-5', provider: 'claude', name: 'claude-opus-5-5' }];
        });
      });
      const ac = new AbortController();
      const pending = f.execute(owner.agent, { targetBotId: 'real-review', task: 'Abort me' }, ac.signal);
      await listStarted;
      ac.abort(new DOMException('User cancelled', 'AbortError'));
      const aborted = await pending;
      releaseList();
      expect(aborted.isError).toBe(true);
      if (aborted.isError) {
        expect(aborted.error.message).not.toBe('Delegate request could not be accepted');
        expect(JSON.stringify(aborted)).not.toContain('"code":"20"');
      }
    } finally {
      await owner.dispose();
      await f.close();
    }
  });

  it('preserves bot/preset-failed diagnostics on peer ScopedCollaboration route while still redacting unknown peer errors', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-5-5' }, 2),
      ],
    });
    const peerTarget = { botId: 'real-review', botCreatedAt: 2 };
    const peerChoice = { bot: peerTarget, engine: 'codex' as const, source: 'local' as const };
    (f.registry as unknown as { memoryOutlets: unknown }).memoryOutlets = {
      kernel: {
        epoch: 1,
        policyRevision: 1,
        domain: {
          table: () => ({
            get: (k: string) => (k === engineKey(peerTarget) ? peerChoice : undefined),
          }),
        },
      },
    };
    const stamp = peerRoute(f.registry, peerTarget)?.stamp;
    expect(stamp).toBeTruthy();
    const peerExecute = vi.fn();
    f.ctx.provide('dshBotCollaboration', {
      enabled: () => true,
      preparePeer: vi.fn(async () => ({ route: { stamp } })),
      execute: peerExecute,
    } as unknown as Context['dshBotCollaboration']);
    const owner = f.createOwner('real-codex');
    try {
      // 1. DshBotError('bot/preset-failed') propagates its diagnostic message intact (not masked as automation/peer-engine).
      peerExecute.mockRejectedValueOnce(new DshBotError('bot/preset-failed', "Bot 'real-review' model 'claude/claude-opus-5-5' is unavailable"));
      const modelFail = await f.execute(owner.agent, { targetBotId: 'real-review', task: 'Review peer' });
      expect(modelFail.isError).toBe(true);
      if (modelFail.isError) {
        expect(JSON.stringify(modelFail)).toContain('bot/preset-failed');
        expect(modelFail.error.message).toContain('claude/claude-opus-5-5');
      }

      // 2. OperationError('unavailable') (e.g. ScopedCollaboration lacking agentOptions capability) preserves dsh-bot/unavailable (not masked as automation/peer-engine).
      peerExecute.mockRejectedValueOnce(new OperationError('unavailable'));
      const unavailableFail = await f.execute(owner.agent, { targetBotId: 'real-review', task: 'Review peer unavailable' });
      expect(unavailableFail.isError).toBe(true);
      if (unavailableFail.isError) {
        expect(JSON.stringify(unavailableFail)).toContain('dsh-bot/unavailable');
        expect(JSON.stringify(unavailableFail)).not.toContain('automation/peer-engine');
      }

      // 3. Arbitrary unexpected peer error is still masked to automation/peer-engine without leaking internals.
      peerExecute.mockRejectedValueOnce(new Error('secret-peer-stderr-details'));
      const unknownFail = await f.execute(owner.agent, { targetBotId: 'real-review', task: 'Review peer 2' });
      expect(unknownFail.isError).toBe(true);
      if (unknownFail.isError) {
        expect(JSON.stringify(unknownFail)).toContain('automation/peer-engine');
        expect(unknownFail.error.message).not.toContain('secret-peer-stderr-details');
      }
    } finally {
      await owner.dispose();
      await f.close();
    }
  });
});

describe('ScopedCollaboration (Supergroup / peer) model propagation', () => {
  it('passes sender/recipient Bot models on draft and reply phases and omits when unconfigured', async () => {
    const f = collaborationFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', undefined, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-5-5' }, 2),
      ],
    });
    try {
      const args = { targetBotId: 'real-review', task: '请复核' };
      const prepared = await f.service.prepare(f.owner, 'real-review', 'call-1', args, f.controller.signal);
      const result = await f.service.execute(prepared, args, f.controller.signal);
      expect(result.status).toBe('completed');
      expect(f.activations).toHaveLength(2);
      // Draft runs under sender (no configured bot.model -> inherits parent DM session model).
      const draftSpec = f.activations[0];
      if (!draftSpec) throw new Error('Expected draft activation');
      expect(draftSpec.request.agentPreset).toBe('bot-real-codex');
      expect(Object.hasOwn(draftSpec.request, 'agentOptions')).toBe(false);
      // Reply runs under recipient (claude/claude-opus-5-5 -> explicit agentOptions on both layouts).
      expect(f.activations[1]?.request.agentPreset).toBe('bot-real-review');
      expect(f.activations[1]?.request.agentOptions).toEqual({
        provider: 'claude',
        model: 'claude-opus-5-5',
        reasoningEffort: undefined,
      });
      expect(f.activations[1]?.agentOptions).toEqual(f.activations[1]?.request.agentOptions);
    } finally {
      await f.service.close();
    }
  });

  it('marks recipient failure as failed/blocked before startActivation when recipient model route is unavailable', async () => {
    const f = collaborationFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', undefined, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-missing' }, 2),
      ],
    });
    try {
      const args = { targetBotId: 'real-review', task: '请复核' };
      const prepared = await f.service.prepare(f.owner, 'real-review', 'call-2', args, f.controller.signal);
      await expect(f.service.execute(prepared, args, f.controller.signal)).rejects.toMatchObject({
        code: 'bot/preset-failed',
      });
      // Draft ran (1 activation), recipient validation failed before startActivation.
      expect(f.startActivation).toHaveBeenCalledTimes(1);
      expect(f.finishScoped).toHaveBeenCalledWith(
        'op-1:request',
        expect.objectContaining({ status: 'failed', errorCode: 'bot/preset-failed' }),
      );
      expect(f.hooks.finish).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ status: 'blocked', errorCode: 'bot/preset-failed' }),
      );
    } finally {
      await f.service.close();
    }
  });

  it('refuses configured recipient model in ScopedCollaboration when provider lacks agentOptions capability', async () => {
    const f = collaborationFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', undefined, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-5-5' }, 2),
      ],
      agentOptionsCap: false,
    });
    try {
      const args = { targetBotId: 'real-review', task: '请复核' };
      const prepared = await f.service.prepare(f.owner, 'real-review', 'call-3', args, f.controller.signal);
      await expect(f.service.execute(prepared, args, f.controller.signal)).rejects.toMatchObject({
        code: 'dsh-bot/unavailable',
      });
      expect(f.startActivation).toHaveBeenCalledTimes(1);
    } finally {
      await f.service.close();
    }
  });
});

describe('real @deepseek-ai/dsh-subagent option & descriptor resolution parity', () => {
  it('resolves child options and durable subagent/descriptor to target model, clearing parent effort, while unconfigured targets inherit parent', async () => {
    const f = await delegateFixture({
      bots: [
        makeBot('real-codex', '真实测试-Codex', { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' }, 1),
        makeBot('real-review', '真实测试-复核', { provider: 'claude', model: 'claude-opus-5-5' }, 2),
        makeBot('same-route', '同路由无强度', { provider: 'deepseek', model: 'deepseek-v4.1-flash' }, 3),
        makeBot('real-plain', '真实测试-默认', undefined, 4),
      ],
    });
    const owner = f.createOwner('real-codex', {
      provider: 'deepseek',
      model: 'deepseek-v4.1-flash',
      reasoningEffort: ReasoningEffortId('high'),
    });
    try {
      await f.execute(owner.agent, { targetBotId: 'real-review', task: 'Review' });
      await f.execute(owner.agent, { targetBotId: 'same-route', task: 'Same route' });
      await f.execute(owner.agent, { targetBotId: 'real-plain', task: 'Inherit parent' });

      const resolveFor = (spec: CompatibleSpec) => {
        const opts = resolveChildAgentOptions(owner.agent, spec.request.agentOptions, 1);
        const descriptor = snapshotSubagentDescriptor({
          mode: 'continuable',
          provider: spec.provider,
          label: spec.label,
          ...(opts.provider !== undefined ? { agentProvider: opts.provider } : {}),
          ...(opts.model !== undefined ? { agentModel: opts.model } : {}),
          ...(opts.reasoningEffort !== undefined ? { agentReasoningEffort: opts.reasoningEffort } : {}),
        });
        return { opts, descriptor };
      };

      const [reviewSpec, sameRouteSpec, plainSpec] = f.activations;
      if (!reviewSpec || !sameRouteSpec || !plainSpec) throw new Error('Expected three activations');

      const review = resolveFor(reviewSpec);
      expect(review.opts).toEqual({ provider: 'claude', model: 'claude-opus-5-5', subagentDepth: 1 });
      expect(review.descriptor).toMatchObject({ agentProvider: 'claude', agentModel: 'claude-opus-5-5' });
      expect(review.descriptor.agentReasoningEffort).toBeUndefined();

      const sameRoute = resolveFor(sameRouteSpec);
      expect(sameRoute.opts).toEqual({
        provider: 'deepseek',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: undefined,
        subagentDepth: 1,
      });
      expect(sameRoute.descriptor).toMatchObject({ agentProvider: 'deepseek', agentModel: 'deepseek-v4.1-flash' });
      expect(sameRoute.descriptor.agentReasoningEffort).toBeUndefined();

      const plain = resolveFor(plainSpec);
      expect(plain.opts).toEqual({
        provider: 'deepseek',
        model: 'deepseek-v4.1-flash',
        reasoningEffort: ReasoningEffortId('high'),
        subagentDepth: 1,
      });
      expect(plain.descriptor).toMatchObject({
        agentProvider: 'deepseek',
        agentModel: 'deepseek-v4.1-flash',
        agentReasoningEffort: 'high',
      });
    } finally {
      await owner.dispose();
      await f.close();
    }
  });
});
