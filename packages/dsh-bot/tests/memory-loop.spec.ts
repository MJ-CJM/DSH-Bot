import { personaRegistryDouble } from './fixtures/persona-registry.js';
import { ManagedOutlets } from '../lib/host/data-flow/outlets.js';
import { EgressChecker } from '../lib/host/data-flow/egress.js';
import { OnceGrants } from '../lib/host/data-flow/grants.js';
import { required } from './fixtures/required.js';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm';
import * as deepSeekApiKey from '@deepseek-ai/dsh-llm-deepseek-api-key';
import { type MockLlmServer, startMockLlmServer } from '@deepseek-ai/dsh-llm-mock-server';
import { bindScopeParent, createScope, scopeOf } from '@deepseek-ai/dsh-scope';
import { SessionId } from '@deepseek-ai/dsh-session';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import { PERSONA_PREFIX_SECTION, renderPrompt } from '@deepseek-ai/dsh-system-prompt';
import { describe, expect, it, vi } from 'vitest';
import * as botContext from '../lib/host/bot-context.js';
import { exposeComputerStatus } from '../lib/host/bot-computer/awareness.js';
import type { Receipt } from '../lib/shared/computer.js';
import { BotMemoryService } from '../lib/host/memory/service.js';
import { Config as RegistryConfig } from '../lib/host/registry.js';
import { MemoryAdmission } from '../lib/host/memory/admission.js';
import { openBotStores } from '../lib/host/store.js';

const isolatedHome = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));
const memoryToolNames = ['bot_memory_forget', 'bot_memory_list', 'bot_memory_save', 'bot_memory_search'];
const conversationToolNames = ['bot_delegate', 'bot_follow_up', 'bot_manage'];
const botToolNames = [...conversationToolNames, ...memoryToolNames, 'bot_group_recall'].sort();
const botIds = ['alpha', 'beta', 'disabled', 'readonly'];

/** Real JSON storage, production AgentLoop/Tools/SystemPrompt and public scope APIs. */
async function withRuntime(run: (value: Awaited<ReturnType<typeof runtime>>) => Promise<void>) {
  await mkdir(isolatedHome, { recursive: true });
  const root = await mkdtemp(join(isolatedHome, 't06-memory-loop-'));
  const ctx = new Context();
  try { await run(await runtime(ctx, root)); }
  finally {
    try { await ctx.fiber.dispose(); }
    finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  }
}

async function runtime(ctx: Context, root: string) {
  await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } });
  await ctx.plugin(Storage).await();
  await ctx.plugin(storageJson, { root }).await();
  await ctx.plugin(storageDomain, { backend: 'json' }).await();
  const stores = await openBotStores(ctx, { memoryV2: { dataDir: join(root, 'data') } });
  const memoryAdmission = new MemoryAdmission(ctx);
  memoryAdmission.start(required(stores.memoryKernel));
  ctx.effect(() => () => memoryAdmission.close());
  for (const id of botIds) {
    await stores.bots.create({ id, name: id, memory: { enabled: id !== 'disabled', injectLimit: 20 },
      tools: { deny: id === 'readonly' ? ['bot_memory_save'] : [] } });
  }
  // The registry-facing fixture is deliberately small. Memory operations use
  // the production service and Store, with no in-memory persistence substitute.
  const memoryFor = vi.fn((botId: string) => new BotMemoryService(stores.memories, botId));
  const kernel = required(stores.memoryKernel);
  const memoryOutlets = new ManagedOutlets(new EgressChecker(kernel, new OnceGrants(kernel),
    key => stores.bots.list().some(b => b.id === key.botId && b.createdAt === key.botCreatedAt)));
  await memoryOutlets.recover();
  ctx.effect(() => async () => { await memoryOutlets.close(); memoryOutlets.checker.close(); });
  const personaRegistry = personaRegistryDouble(() => stores.bots.list());
  ctx.provide('dshBots', {
    ...personaRegistry,
    config: RegistryConfig({}),
    presetBot: (botId: string) => stores.bots.get(botId),
    memoryFor, memoryAdmission, memoryOutlets, memoryKernel: stores.memoryKernel,
  } as unknown as Context['dshBots']);
  let owner!: Context;
  await ctx.plugin({
    inject: ['agents', 'tools', 'systemPrompt', 'dshBots'],
    apply(injected: Context) { owner = injected; },
  }).await();
  const harness = await mountAgentLoopTestHarness(ctx);
  const presets = new Map<string, { key: object; ctx: Context; plugin: ReturnType<Context['plugin']> }>();
  for (const id of botIds) {
    const key = {};
    const scope = createScope(owner, key);
    const plugin = scope.ctx.plugin(botContext, { botId: id });
    await plugin.await();
    presets.set(id, { key, ctx: scope.ctx, plugin });
  }
  let sequence = 0;
  const create = async (botId: string) => {
    const preset = presets.get(botId);
    if (!preset) throw new Error(`Unknown fixture Bot: ${botId}`);
    // The narrow harness.create API has no setup callback. Use the public
    // AgentRegistry factory supplied by that harness to bind the preset before
    // publication, exactly at the documented creation setup boundary.
    return owner.agents.create({
      sessionId: SessionId(`t06-${botId}-${++sequence}`),
      agentOptions: { provider: 'deepseek-official', model: 'memory-mock', maxTokens: 128 },
      setup(agentCtx) {
        const key = scopeOf(agentCtx);
        if (!key) throw new Error('Production Agent has no scope');
        bindScopeParent(key, preset.key);
      },
    });
  };
  const assemble = (agent: Agent) => ctx.systemPrompt.assemble({ agent, scope: agent });
  const memoryText = async (agent: Agent) => (await assemble(agent)).contexts.find(c => c.name === 'dsh-bot:memory')?.text;
  const execute = (agent: Agent, name: string, args: unknown) => ctx.tools.execute({
    callId: ToolCallId(`memory-call-${++sequence}`), name, arguments: args, agent,
    signal: new AbortController().signal,
  });
  return { ctx, stores, harness, memoryFor, presets, create, assemble, memoryText, execute, personaRegistry };
}

async function send(agent: Agent, text: string) {
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }));
  await agent.whenIdle();
  const end = agent.session.snapshotEvents().at(-1);
  expect(end, end?.type === 'turn/end' ? JSON.stringify(end.data.reason) : undefined).toMatchObject({
    type: 'turn/end', data: { reason: { kind: 'completed' } },
  });
}

function wireSystem(body: unknown): unknown {
  if (!body || typeof body !== 'object' || !('system' in body)) throw new Error('Mock request has no system prompt');
  return body.system;
}

describe('Bot memory through the production Agent loop and local Messages mock', () => {
  it(
    'offers the computer on its first online turn and hides it while paused, offline or unlinked',
    async () =>
      withRuntime(async ({ ctx, stores, create }) => {
        const mock = await startMockLlmServer({
          host: '127.0.0.1',
          port: 0,
          randomSeed: 6,
          sequence: ['success', 'tool_call_success', 'success', 'success', 'success', 'success', 'success'],
          apiKey: 't06-local-mock-key',
          successText: 'T06_COMPUTER_LOOP_OK',
          toolName: 'bot_computer',
          toolArguments: '{}',
        });
        ctx.effect(() => () => mock.close());
        vi.stubEnv('DSH_BOT_T06_MOCK_KEY', 't06-local-mock-key');
        await ctx
          .plugin(deepSeekApiKey, {
            baseURL: `${mock.baseURL}/v1`,
            apiKeyEnv: 'DSH_BOT_T06_MOCK_KEY',
            thinking: 'disabled',
            streamIdleTimeoutMs: 2_000,
            retryPolicy: { mode: 'normal', maxRetries: 0 },
          })
          .await();
        const { agent } = await create('alpha');
        const record = required(stores.bots.get('alpha'));
        Object.assign(ctx.dshBots, {
          mainSessions: {
            isBoundLiveMain: (_id: string, _at: number, a: Agent) => a === agent,
            boundSessionId: () => agent.session.id,
            boundSessionIds: () => [agent.session.id],
          },
          botSnapshot: (id: string, at: number) =>
            id === record.id && at === record.createdAt ? record : undefined,
        });
        let state: 'absent' | 'online' | 'paused' | 'offline' | 'unlinked' = 'absent';
        const deliver = vi.fn(
          async (id: string, prompt: string) =>
            ({
              id,
              prompt,
              source: 'owner',
              state: 'completed',
              result: '42',
              attempts: [{ code: 0, passed: true, artifacts: [] }],
            }) as unknown as Receipt
        );
        const host = ctx.dshBots as unknown as Parameters<typeof exposeComputerStatus>[0];
        const remove = exposeComputerStatus(
          host,
          async () => {
            const observed = state;
            return { state, current: () => state === observed, deliver: state === 'online' ? deliver : undefined };
          },
          () => state === 'online'
        );
        try {
          const visible = () => ctx.tools.schemas(agent).some((tool) => tool.name === 'bot_computer');
          const offered = (index: number) =>
            (mock.requests[index]?.body as { tools?: { name: string }[] } | undefined)?.tools?.map((t) => t.name) ?? [];
          await send(agent, '你的电脑有吗？');
          expect(visible()).toBe(false);
          expect(offered(0)).not.toContain('bot_computer');
          state = 'online';
          await send(agent, '请用你的电脑计算 17 加 25');
          expect(visible()).toBe(true);
          expect(deliver).toHaveBeenCalledOnce();
          expect(deliver.mock.calls[0]?.[1]).toBe('请用你的电脑计算 17 加 25');
          expect(offered(1)).toContain('bot_computer');
          const result = agent.session.snapshotEvents().find((e) => e.type === 'tool/result');
          expect(JSON.stringify(result)).toContain('verified\\":true');
          for (const next of ['paused', 'online', 'offline', 'unlinked'] as const) {
            state = next;
            const index = mock.requests.length;
            await send(agent, '现在有电脑吗？');
            expect(mock.requests).toHaveLength(index + 1);
            expect(visible()).toBe(state === 'online');
            expect(offered(index).includes('bot_computer')).toBe(state === 'online');
          }
          expect(deliver).toHaveBeenCalledOnce();
        } finally {
          remove();
        }
      }),
    15_000
  );

  it('executes bot_memory_save from an HTTP model response and refreshes required memory context on the next request', async () => withRuntime(async ({
    ctx, stores, create, memoryText,
  }) => {
    const fact = 'T06_WIRE_MEMORY: The user explicitly prefers answers in Simplified Chinese.';
    let mock!: MockLlmServer;
    await ctx.effect(async () => {
      mock = await startMockLlmServer({
        host: '127.0.0.1', port: 0, randomSeed: 6,
        sequence: ['tool_call_success', 'tool_call_success', 'success', 'success', 'success'],
        apiKey: 't06-local-mock-key', successText: 'T06_MEMORY_LOOP_OK',
        toolName: 'bot_memory_save',
        toolArguments: JSON.stringify({ content: fact, kind: 'preference', tags: ['language'], pinned: true }),
      });
      return () => mock.close();
    });
    vi.stubEnv('DSH_BOT_T06_MOCK_KEY', 't06-local-mock-key');
    await ctx.plugin(deepSeekApiKey, {
      baseURL: `${mock.baseURL}/v1`, apiKeyEnv: 'DSH_BOT_T06_MOCK_KEY',
      thinking: 'disabled', streamIdleTimeoutMs: 2_000,
      retryPolicy: { mode: 'normal', maxRetries: 0 },
    }).await();

    const first = await create('alpha');
    const originalSnapshot = await memoryText(first.agent);
    await send(first.agent, 'Please remember my explicit preference for Simplified Chinese.');

    expect(mock.requests.map((request) => [request.path, request.behavior, request.outcome])).toEqual([
      ['/v1/messages', 'tool_call_success', 'completed'], ['/v1/messages', 'tool_call_success', 'completed'],
      ['/v1/messages', 'success', 'completed'],
    ]);
    const saved = stores.memories.listByBot('alpha', { limit: 20 });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ content: fact, kind: 'preference', tags: ['language'], pinned: true,
      source: { sessionId: first.agent.session.id, by: 'model', at: expect.any(Number) } });
    const result = first.agent.session.snapshotEvents().find((event) => event.type === 'tool/result');
    expect(result).toBeDefined();
    if (result?.type !== 'tool/result') throw new Error('Production loop did not record a tool result');
    expect(result.data.message.isError).toBeFalsy();
    expect(JSON.stringify(result.data.message.content)).toContain(saved[0]?.id);
    const toolResults = first.agent.session.snapshotEvents().filter((event) => event.type === 'tool/result');
    expect(toolResults).toHaveLength(2);
    expect(JSON.stringify(toolResults[0])).toContain('deduplicated\\":false');
    expect(JSON.stringify(toolResults[1])).toContain('deduplicated\\":true');
    expect(originalSnapshot).toBe('');
    expect(await memoryText(first.agent)).toContain(fact);
    expect(wireSystem(mock.requests[1]?.body)).toEqual(wireSystem(mock.requests[0]?.body));

    const next = await create('alpha');
    expect(await memoryText(next.agent)).toContain(fact);
    await send(next.agent, 'A new session should already know my preference.');
    expect(JSON.stringify(mock.requests[3]?.body)).toContain(fact);
    await send(first.agent, 'Continue the original session with its existing prompt snapshot.');
    expect(JSON.stringify(mock.requests[4]?.body)).toContain(fact);
    expect(mock.requests).toHaveLength(5);
    expect(mock.requests.every((request) => request.outcome === 'completed')).toBe(true);
    expect(stores.memories.listByBot('beta', { limit: 20 })).toEqual([]);
  }), 15_000);

  it('isolates Agent tools and snapshots, skips disabled Bots, and releases owned registrations', async () => withRuntime(async ({
    ctx, stores, harness, memoryFor, presets, create, memoryText, execute, personaRegistry,
  }) => {
    const alphaMemory = await stores.memories.add({ botId: 'alpha', content: 'Alpha private long-term fact.' });
    await stores.memories.add({ botId: 'beta', content: 'Beta private long-term fact.' });
    const first = await create('alpha');
    const second = await create('alpha');
    const beta = await create('beta');
    const disabled = await create('disabled');
    const readonly = await create('readonly');
    const plain = await harness.create(SessionId('t06-plain'));
    for (const agent of [first.agent, second.agent, beta.agent]) {
      expect(ctx.tools.schemas(agent).map((tool) => tool.name).sort()).toEqual(botToolNames);
      for (const tool of ctx.tools.schemas(agent).filter(tool => tool.name.startsWith('memory_'))) expect(JSON.stringify(
        tool.parameters)).not.toContain('botId');
    }
    expect(ctx.tools.schemas()).toEqual([]);
    expect(ctx.tools.schemas(disabled.agent).map((tool) => tool.name).sort()).toEqual(conversationToolNames);
    expect(ctx.tools.schemas(plain)).toEqual([]);
    for (const agent of [disabled.agent, plain]) expect(await memoryText(agent)).toBeUndefined();
    expect(memoryFor.mock.calls.map(([id]) => id)).not.toContain('disabled');
    expect(ctx.tools.schemas(readonly.agent).map((tool) => tool.name).sort())
      .toEqual(botToolNames.filter((name) => name !== 'bot_memory_save'));
    expect((await execute(readonly.agent, 'bot_memory_save', { content: 'Must not be stored.' })).isError).toBe(true);
    expect(stores.memories.listByBot('readonly', { limit: 20 })).toEqual([]);
    expect(await memoryText(first.agent)).toContain('Alpha private');
    expect(await memoryText(first.agent)).not.toContain('Beta private');
    expect(await memoryText(beta.agent)).toContain('Beta private');
    expect(await memoryText(beta.agent)).not.toContain('Alpha private');
    const listing = await execute(beta.agent, 'bot_memory_list', {});
    expect(listing.isError).toBe(false);
    expect(JSON.stringify(listing.value)).toContain('Beta private');
    expect(JSON.stringify(listing.value)).not.toContain('Alpha private');
    const forget = await execute(beta.agent, 'bot_memory_forget', { id: alphaMemory.id });
    expect(forget.isError).toBe(true);
    expect(stores.memories.listByBot('alpha', { limit: 20 })).toHaveLength(1);

    expect(personaRegistry.personaListenerCount()).toBe(10);
    await first.dispose();
    expect(personaRegistry.personaListenerCount()).toBe(8);
    expect(botContext.getBotBinding(first.agent)).toBeUndefined();
    expect(ctx.tools.schemas(first.agent)).toEqual([]);
    expect(await memoryText(first.agent)).toBeUndefined();
    expect(ctx.tools.schemas(second.agent).map((tool) => tool.name).sort()).toEqual(botToolNames);
    await presets.get('alpha')?.plugin.dispose();
    expect(personaRegistry.personaListenerCount()).toBe(6);
    expect(botContext.getBotBinding(second.agent)).toBeUndefined();
    expect(ctx.tools.schemas(second.agent)).toEqual([]);
    expect(await memoryText(second.agent)).toBeUndefined();
    expect(ctx.tools.schemas(beta.agent).map((tool) => tool.name).sort()).toEqual(botToolNames);
    expect(await memoryText(beta.agent)).toContain('Beta private');
  }));

  it('removes and restores live group recall with the existing memory switch and deny list', async () => withRuntime(async ({
    ctx, stores, create, assemble, personaRegistry,
  }) => {
    const first = await create('alpha'), beta = await create('beta'), disabled = await create('disabled');
    const hasRecall = (agent: Agent) => ctx.tools.schemas(agent).some(tool => tool.name === 'bot_group_recall');
    expect(hasRecall(first.agent)).toBe(true);
    expect(hasRecall(disabled.agent)).toBe(false);
    await stores.bots.update('alpha', { memory: { enabled: false, injectLimit: 20 } });
    personaRegistry.notifyPersonaChanges();
    expect(hasRecall(first.agent)).toBe(false);
    expect(hasRecall(beta.agent)).toBe(true);
    expect((await assemble(first.agent)).contexts.some(context => context.name === 'dsh-bot:group-recall')).toBe(false);
    await stores.bots.update('alpha', { memory: { enabled: true, injectLimit: 20 } });
    await stores.bots.update('disabled', { memory: { enabled: true, injectLimit: 20 } });
    personaRegistry.notifyPersonaChanges();
    expect(hasRecall(first.agent)).toBe(true);
    expect(hasRecall(disabled.agent)).toBe(true);
    for (const name of ['bot_group_recall', 'bot_memory_search']) {
      await stores.bots.update('alpha', { tools: { deny: [name] } });
      personaRegistry.notifyPersonaChanges();
      expect(hasRecall(first.agent)).toBe(false);
      await stores.bots.update('alpha', { tools: { deny: [] } });
      personaRegistry.notifyPersonaChanges();
      expect(hasRecall(first.agent)).toBe(true);
    }
    await first.dispose();
    personaRegistry.notifyPersonaChanges();
    expect(ctx.tools.schemas(first.agent)).toEqual([]);
  }));

  it('preserves literal runtime memory alongside an unchanged complete persona section', async () => withRuntime(async ({
    ctx, stores, presets, create, assemble, execute,
  }) => {
    const literal = 'The saved template is {{not_a_registered_variable}}.';
    for (const botId of ['alpha', 'beta']) {
      await stores.memories.add({ botId, content: literal });
      const preset = presets.get(botId);
      if (!preset) throw new Error('Missing fixture preset');
      // The committed Bot record is authoritative for live persona scopes.
      // Keep first-party section semantics under test through bot-context's real registration.
      await stores.bots.update(botId, { persona: { prefix: `${botId} persona`, complete: botId === 'beta' } });
      preset.ctx.effect(() => preset.ctx.systemPrompt.section({
        name: 'fixture:tool-guidance', order: ctx.systemPrompt.getSectionOrder('TOOL_BASH'),
        text: 'Fixture tool guidance.',
      }));
    }
    const normal = await create('alpha');
    const assembly = await assemble(normal.agent);
    expect(assembly.contexts.find(c => c.name === 'dsh-bot:memory')?.text).toContain(literal);
    expect(assembly.contexts.find((section) => section.name === 'dsh-bot:memory'))
      .toMatchObject({ interpolate: false });

    const complete = await create('beta');
    const completeAssembly = await assemble(complete.agent);
    // Upstream complete:true intentionally suppresses every other section.
    // Required runtime context remains available separately from the complete system section.
    expect(completeAssembly.sections).toEqual([{ name: PERSONA_PREFIX_SECTION, text: 'beta persona' }]);
    expect(renderPrompt(completeAssembly)).toBe('beta persona');
    expect(completeAssembly.contexts.find(c => c.name === 'dsh-bot:memory')?.text).toContain(literal);
    expect(ctx.tools.schemas(complete.agent).map((tool) => tool.name).sort()).toEqual(botToolNames);
    const listing = await execute(complete.agent, 'bot_memory_list', {});
    expect(listing.isError).toBe(false);
    expect(JSON.stringify(listing.value)).toContain(literal);
  }));
});
