import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Context } from '@deepseek-ai/cordis';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import { describe, expect, it, vi } from 'vitest';
import { createUserMessage } from '@deepseek-ai/dsh-llm';
import { Onboarding, onboardingDomain, onboardingEvidence, onboardingPrompt } from '../src/host/onboarding/coordinator.js';
import { botCreateSchema, botPatchSchema, botSchema } from '../src/shared/schema.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { Config } from '../src/host/registry-config.js';

async function fixture(test: (f: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const f = await setup(); try { await test(f); } finally { await f.service.close(); await f.ctx.fiber.dispose(); await rm(f.root, { recursive: true, force: true }); }
}
async function setup() {
  await mkdir('../../.dsh-dev/onboarding-unit', { recursive: true });
  const root = await mkdtemp('../../.dsh-dev/onboarding-unit/case-'), ctx = new Context();
  await ctx.plugin(Storage).await(); await ctx.plugin(storageJson, { root: resolve(root) }).await(); await ctx.plugin(storageDomain, { backend: 'json' }).await();
  const operationId = randomUUID();
  let bot = botSchema.parse({ ...botCreateSchema.parse({ id: 'alpha', name: '鸿蒙迁移助手' }), createdAt: 10, updatedAt: 10, schemaVersion: 1,
    onboarding: { operationId, language: 'zh', policyVersion: 1, inputDigest: 'a'.repeat(64) } });
  const events: Array<{type:string;data:unknown;seq?:number}> = [];
  const agent = { id: 'main', status: 'idle', session: { header: {}, snapshotEvents: () => events },
    inbox: { nextTurn: [], nextStep: [], remove: vi.fn() }, followup: vi.fn(), whenIdle: () => new Promise<void>(() => {}), cancel: vi.fn() };
  const resolveAgent = vi.fn(async () => ({ agent })); ctx.provide('sessionController', { resolveAgent } as unknown as Context['sessionController']);
  const registry = { config: Config({}), get: async () => structuredClone(bot),
    invalidate: vi.fn(), personaSnapshot: () => bot.persona, onboardingSnapshot: () => bot, mainSessions: { boundSessionId: () => 'main' } };
  const service = new Onboarding(ctx, registry as unknown as ConstructorParameters<typeof Onboarding>[1]); await service.start();
  const table = (ctx.storageDomain.get(onboardingDomain.name) as storageDomain.Domain<typeof onboardingDomain> | undefined)?.table('receipts'); if (!table) throw new Error('No receipt table');
  return { root, ctx, operationId, agent, registry, service, table, events, resolveAgent, get bot() { return bot; }, change: (fields: Partial<typeof bot>) => { bot = { ...bot, ...fields }; } };
}
describe('onboarding durable eligibility and conservative recovery', () => {
  it('keeps metadata Host-only and treats name as quoted data', () => {
    expect(botCreateSchema.safeParse({ id: 'alpha', name: 'A', onboarding: {} }).success).toBe(false);
    expect(botPatchSchema.safeParse({ onboarding: {} }).success).toBe(false);
  });
  it('status is read-only and ordinary/old Bots have no qualification', async () => fixture(async f => {
    expect((await f.service.status('alpha')).state).toBe('pending'); expect(f.resolveAgent).not.toHaveBeenCalled();
    f.change({ onboarding: undefined }); expect((await f.service.status('alpha')).state).toBe('unavailable');
    await expect(f.service.dispatch({botId:'alpha',operationId:randomUUID(),sessionId:'main'})).rejects.toThrow();
    expect(f.resolveAgent).not.toHaveBeenCalled();
  }));
  it('pure attachments and human text preempt before any model dispatch', async () => fixture(async f => {
    f.events.push({ type: 'user/message', data: createUserMessage({ content: [{type:'text',text:''}],source:{kind:'user'} }) });
    expect((await f.service.dispatch({ botId:'alpha',operationId:f.operationId,sessionId:'main' })).state).toBe('skipped');
    expect(f.agent.followup).not.toHaveBeenCalled();
  }));
  it('persists unconfirmed dispatch as uncertain on reopen without resolving/waking native Agent', async () => fixture(async f => {
    const draft = createUserMessage({ content:[{type:'text',text:'welcome'}],source:{kind:'dsh-bot-onboarding',botId:'alpha',botCreatedAt:10,operationId:f.operationId,sessionId:'main',inputId:'x',context:{form:'notice',summary:'Introduction'}} });
    await f.table.put(JSON.stringify(['alpha',10]),{botId:'alpha',botCreatedAt:10,operationId:f.operationId,sessionId:'main',state:'dispatching',updatedAt:1,input:{...draft,source:{...draft.source,inputId:draft.id}}});
    await f.service.close(); const reopened = new Onboarding(f.ctx, f.registry as unknown as ConstructorParameters<typeof Onboarding>[1]); await reopened.start();
    try { expect((await reopened.status('alpha')).state).toBe('uncertain');
      expect((await reopened.dispatch({botId:'alpha',operationId:f.operationId,sessionId:'main'},true)).retryable).toBe(false);
      expect(f.resolveAgent).not.toHaveBeenCalled(); expect(f.agent.followup).not.toHaveBeenCalled();
    } finally { await reopened.close(); }
  }));
  it('exact source rejects wrong input/session/generation and terminal or recovered receipts', async () => fixture(async f => {
    const draft = createUserMessage({ content:[{type:'text',text:'welcome'}],source:{kind:'dsh-bot-onboarding',botId:'alpha',botCreatedAt:10,operationId:f.operationId,sessionId:'main',inputId:'x',context:{form:'notice',summary:'Introduction'}} });
    const message = {...draft,source:{...draft.source,inputId:draft.id}};
    const row = {botId:'alpha',botCreatedAt:10,operationId:f.operationId,sessionId:'main',state:'submitted' as const,updatedAt:1,input:message};
    await f.table.put(JSON.stringify(['alpha',10]),row); bindings.set(f.agent as unknown as Agent,{botId:'alpha',botCreatedAt:10});
    const owns = (input: Parameters<Onboarding['owns']>[2] = message) => f.service.owns(f.agent as unknown as Agent,{botId:'alpha',botCreatedAt:10},input);
    const state = (input: Parameters<Onboarding['owns']>[2] = message) => f.service.inputState(f.agent as unknown as Agent,{botId:'alpha',botCreatedAt:10},input);
    expect(state()).toBe('active');
    expect(owns()).toBe(true); expect(owns({...message,source:{...message.source,inputId:'forged'}})).toBe(false);
    expect(owns({...message,source:{...message.source,sessionId:'other'}})).toBe(false);
    expect(owns({...message,source:{...message.source,botCreatedAt:11}})).toBe(false);
    await f.table.put(JSON.stringify(['alpha',10]),{...row,state:'uncertain'}); expect(owns()).toBe(false);
    expect(state()).toBe('settled');
    expect(state({...message,content:[{type:'text',text:'different introduction'}]})).toBeUndefined();
    expect(onboardingPrompt(f.bot,'zh')).toContain(JSON.stringify({ name:f.bot.name,responsibility:'' }));
  }));
  it('attributes a rejected opening only to the turn that claimed its exact input', () => {
    const msg = createUserMessage({ content: [{ type: 'text', text: 'welcome' }], source: { kind: 'user' } });
    const events = [{ type: 'turn/end', data: { turn: 2, reason: { kind: 'blocked' } } }] as unknown as Parameters<typeof onboardingEvidence>[0];
    expect(onboardingEvidence(events, msg, 2)).toMatchObject({ state: 'failed', ended: true, turn: 2 });
    expect(onboardingEvidence(events, msg, 1)).toMatchObject({ state: 'uncertain', ended: false });
    expect(onboardingEvidence(events, msg)).toMatchObject({ state: 'uncertain', ended: false });
  });
  it('recognizes a reasoning-only opening truncated before any visible text', () => {
    const msg = createUserMessage({ content: [{ type: 'text', text: 'welcome' }], source: { kind: 'user' } });
    const events = [
      { type: 'turn/start', data: { turn: 1 } }, { type: 'user/message', data: msg },
      { type: 'assistant/message', data: { message: { id: 'partial', content: [{ type: 'reasoning', text: '…' }] } } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'max-tokens' } } },
    ] as unknown as Parameters<typeof onboardingEvidence>[0];
    expect(onboardingEvidence(events, msg)).toMatchObject({ state: 'failed', reason: 'welcome-output-limit', assistantId: undefined });
  });
  it('classifies onboarding turn/end error reasons accurately without treating all 429s identically', () => {
    const msg = createUserMessage({ content: [{ type: 'text', text: 'welcome' }], source: { kind: 'user' } });
    const makeEvents = (error: { code: string; status?: number; message: string }) => [
      { type: 'turn/start', data: { turn: 1 } }, { type: 'user/message', data: msg },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'error', error } } },
    ] as unknown as Parameters<typeof onboardingEvidence>[0];
    expect(onboardingEvidence(makeEvents({ code: 'RATE_LIMIT', status: 429, message: 'HTTP 429 code 1113: 余额不足或无可用资源包，请充值' }), msg))
      .toMatchObject({ state: 'failed', reason: 'quota-exhausted', ended: true });
    expect(onboardingEvidence(makeEvents({ code: 'RATE_LIMIT', status: 429, message: 'Too Many Requests' }), msg))
      .toMatchObject({ state: 'failed', reason: 'rate-limited', ended: true });
    expect(onboardingEvidence(makeEvents({ code: 'AUTH', status: 401, message: 'Invalid key' }), msg))
      .toMatchObject({ state: 'failed', reason: 'auth-failed', ended: true });
    expect(onboardingEvidence(makeEvents({ code: 'SERVER', status: 500, message: 'Upstream failure' }), msg))
      .toMatchObject({ state: 'failed', reason: 'model-request-failed', ended: true });
  });
  it('marks confirmed model-error failures without assistant text as manually retryable, never output-limit or partial text', async () => fixture(async f => {
    const draft = createUserMessage({ content: [{ type: 'text', text: 'welcome' }], source: {
      kind: 'dsh-bot-onboarding', botId: 'alpha', botCreatedAt: 10, operationId: f.operationId,
      sessionId: 'main', inputId: 'x', context: { form: 'notice', summary: 'Introduction' },
    } });
    const input = { ...draft, source: { ...draft.source, inputId: draft.id } };
    const id = JSON.stringify(['alpha', 10]);
    for (const reason of ['quota-exhausted', 'rate-limited', 'auth-failed', 'model-request-failed'] as const) {
      await f.table.put(id, { botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main', state: 'failed', reason, updatedAt: 1, input });
      expect(await f.service.status('alpha')).toMatchObject({ state: 'failed', reason, retryable: true });
    }
    await f.table.put(id, { botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main', state: 'failed', reason: 'quota-exhausted', assistantId: 'partial-visible', updatedAt: 1, input });
    expect((await f.service.status('alpha')).retryable).toBe(false);
    await f.table.put(id, { botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main', state: 'failed', reason: 'welcome-output-limit', updatedAt: 1, input });
    expect((await f.service.status('alpha')).retryable).toBe(false);
    await f.table.put(id, { botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main', state: 'failed', reason: 'aborted', updatedAt: 1, input });
    expect((await f.service.status('alpha')).retryable).toBe(false);
  }));
  it('keeps a failed onboarding receipt manually retryable when manual retry races a still-unwinding non-idle agent without human input', async () => fixture(async f => {
    const draft = createUserMessage({ content: [{ type: 'text', text: 'welcome' }], source: {
      kind: 'dsh-bot-onboarding', botId: 'alpha', botCreatedAt: 10, operationId: f.operationId,
      sessionId: 'main', inputId: 'x', context: { form: 'notice', summary: 'Introduction' },
    } });
    const input = { ...draft, source: { ...draft.source, inputId: draft.id } };
    await f.table.put(JSON.stringify(['alpha', 10]), {
      botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main',
      state: 'failed', reason: 'quota-exhausted', updatedAt: 1, input,
    });
    f.agent.status = 'running';
    const result = await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' }, true);
    expect(result).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });
    expect(f.agent.followup).not.toHaveBeenCalled();
  }));
  it('preserves retryable failed state when agent becomes non-idle or service stops after put(dispatching), while still honoring real user preemption', async () => fixture(async f => {
    const draft = createUserMessage({ content: [{ type: 'text', text: 'welcome' }], source: {
      kind: 'dsh-bot-onboarding', botId: 'alpha', botCreatedAt: 10, operationId: f.operationId,
      sessionId: 'main', inputId: 'x', context: { form: 'notice', summary: 'Introduction' },
    } });
    const input = { ...draft, source: { ...draft.source, inputId: draft.id } };
    const id = JSON.stringify(['alpha', 10]);

    // Case 1: agent flips non-idle during await put('dispatching') with no human/assistant activity.
    await f.table.put(id, {
      botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main',
      state: 'failed', reason: 'quota-exhausted', updatedAt: 1, input,
    });
    const rawUpdate = f.table.update.bind(f.table);
    let flipped = false;
    const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
      const saved = await rawUpdate(key, updater);
      if (!flipped && saved.state === 'dispatching') {
        flipped = true;
        f.agent.status = 'running';
      }
      return saved;
    });
    try {
      const result = await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' }, true);
      expect(result).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });
      expect(await f.service.status('alpha')).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });
      expect(f.table.get(id)).toMatchObject({ state: 'failed', reason: 'quota-exhausted', input });
      expect(f.agent.followup).not.toHaveBeenCalled();
    } finally {
      updateSpy.mockRestore();
      f.agent.status = 'idle';
    }

    // Case 2: real human message arrives during await put('dispatching') -> must still become skipped/user-first.
    let preempted = false;
    const preemptSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
      const saved = await rawUpdate(key, updater);
      if (!preempted && saved.state === 'dispatching') {
        preempted = true;
        f.events.push({ type: 'user/message', data: createUserMessage({ content: [{ type: 'text', text: '我先发消息' }], source: { kind: 'user' } }) });
      }
      return saved;
    });
    try {
      const skipped = await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' }, true);
      expect(skipped).toMatchObject({ state: 'skipped', reason: 'user-first', retryable: false });
      expect(f.agent.followup).not.toHaveBeenCalled();
    } finally {
      preemptSpy.mockRestore();
      f.events.length = 0;
    }

    // Case 3: service.close() starts during await put('dispatching') -> must restore retryable failed receipt instead of skipped/user-first.
    await f.table.put(id, {
      botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main',
      state: 'failed', reason: 'quota-exhausted', updatedAt: 2, input,
    });
    let closingPromise: Promise<void> | undefined;
    const stopSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
      const saved = await rawUpdate(key, updater);
      if (!closingPromise && saved.state === 'dispatching') {
        closingPromise = f.service.close();
      }
      return saved;
    });
    try {
      const duringClose = await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' }, true);
      await closingPromise;
      expect(duringClose).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });
      expect(f.agent.followup).not.toHaveBeenCalled();
      const reopened = new Onboarding(f.ctx, f.registry as unknown as ConstructorParameters<typeof Onboarding>[1]);
      await reopened.start();
      try {
        expect(await reopened.status('alpha')).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });
      } finally {
        await reopened.close();
      }
    } finally {
      stopSpy.mockRestore();
    }
  }));
  it('updates welcome controls on a switched model during manual retry and restores the ordinary budget afterward', async () => fixture(async f => {
    const first = await startWelcome(f);
    const firstRoute = { provider: 'glm-myself', model: 'glm-5.3-flash', maxTokens: 8192 };
    const firstCapped = await f.service.requestConfig(f.agent as unknown as Agent, firstRoute, true);
    expect(firstCapped.maxTokens).toBe(1024);
    first.header(firstCapped, 'initial');
    first.add('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'QUOTA', status: 429, message: 'code 1113 余额不足或无可用资源包，请充值' } } });

    const secondDraft = createUserMessage({ content: [{ type: 'text', text: 'welcome-retry' }], source: {
      kind: 'dsh-bot-onboarding', botId: 'alpha', botCreatedAt: 10, operationId: f.operationId,
      sessionId: 'main', inputId: 'y', context: { form: 'notice', summary: 'Introduction' },
    } });
    const secondInput = { ...secondDraft, source: { ...secondDraft.source, inputId: secondDraft.id } };
    const existing = f.table.get(first.id);
    if (!existing?.input) throw new Error('Expected persisted onboarding receipt');
    await f.table.put(first.id, { ...existing, state: 'submitted', reason: undefined, priorInputs: [existing.input], input: secondInput });
    first.add('model/selection', selectedRoute);
    first.add('turn/start', { turn: 2 });
    first.add('user/message', secondInput);

    const switchedCapped = await f.service.requestConfig(f.agent as unknown as Agent, { ...selectedRoute, maxTokens: 4096 }, true);
    expect(switchedCapped).toEqual({ ...selectedRoute, maxTokens: 1024 });
    first.header(switchedCapped, 'change');
    first.add('turn/end', { turn: 2, reason: { kind: 'completed' } });
    first.add('turn/start', { turn: 3 });

    expect(await first.resolveConfig(switchedCapped)).toEqual({ ...selectedRoute, maxTokens: 4096 });
  }));
  it.each([
    { prior: undefined, configured: undefined, expected: 1024 },
    { prior: 8192, configured: undefined, expected: 1024 },
    { prior: 128, configured: undefined, expected: 128 },
    { prior: 8192, configured: 256, expected: 256 },
  ])('bounds the greeting and restores the previous limit after truncation ($prior, $configured)', async ({ prior, configured, expected }) => fixture(async f => {
    const { add, header, resolveConfig } = await startWelcome(f);
    f.registry.config = Config({ onboardingMaxOutputTokens: configured });
    const route = { ...selectedRoute, temperature: 0.4, ...(prior ? { maxTokens: prior } : {}) };
    const welcome = await f.service.requestConfig(f.agent as unknown as Agent, route, true);
    expect(welcome).toEqual({ ...route, maxTokens: expected });
    header(welcome, 'initial');
    add('turn/end', { turn: 1, reason: { kind: 'max-tokens' } });
    add('turn/start', { turn: 2 });
    expect(await resolveConfig(welcome)).toEqual(route);
  }));
  it('retries restoration after an aborted request and keeps an independent budget on the same model', async () => fixture(async f => {
    const { resolveConfig, header, add, id, controls } = await completeWelcome(f, 8192);
    expect((await resolveConfig(welcomeRoute)).maxTokens).toBe(8192);
    expect(f.table.get(id)?.controls?.restored).not.toBe(true);
    // No native header was admitted for the aborted request, even if the other store flushed first.
    await f.table.update(id, current => ({ ...current, controls: { ...controls, restored: true } }));
    expect((await resolveConfig(welcomeRoute)).maxTokens).toBe(8192);
    add('turn/start', { turn: 2 });
    header({ ...welcomeRoute, maxTokens: 8192 });
    expect((await resolveConfig(welcomeRoute)).maxTokens).toBe(256);
  }));

  it('drops the welcome limit after model selection without changing the chosen route or other call options', async () => fixture(async f => {
    const { resolveConfig, add } = await completeWelcome(f);
    add('model/selection', selectedRoute);
    add('turn/start', { turn: 2 });
    const resolved = { ...selectedRoute, temperature: 0.45 };
    expect(await resolveConfig(resolved)).toEqual(resolved);
    expect(await resolveConfig({ ...resolved, maxTokens: 4096 })).toEqual({ ...resolved, maxTokens: 4096 });
    expect(await resolveConfig({ ...resolved, maxTokens: 256 })).toEqual(resolved);
    // Cancellation before admission must leave the same restoration available to the retry.
    expect(await resolveConfig({ ...resolved, maxTokens: 256 })).toEqual(resolved);
  }));

  it('preserves a subsequent explicit limit matching an admitted adapter default', async () => fixture(async f => {
    const { resolveConfig, add } = await completeWelcome(f);
    const capped = { ...selectedRoute, maxTokens: 256 };
    add('model/selection', selectedRoute);
    add('turn/start', { turn: 2 });
    // Native preparation can materialize the same numeric value after the plugin has removed its cap.
    add('request/header', { header: { config: capped, adapterDefaults: { maxTokens: true } }, reason: 'change' });
    expect(await resolveConfig(capped)).toEqual(capped);
  }));

  it('preserves a same-model 256 from an admitted ordinary header without an intervening selection', async () => fixture(async f => {
    const { resolveConfig, add, header } = await completeWelcome(f, 8192);
    add('turn/start', { turn: 2 });
    header(welcomeRoute);
    expect(await resolveConfig(welcomeRoute)).toEqual(welcomeRoute);
  }));

  it('keeps an explicit budget from before the welcome when the user changes models', async () => fixture(async f => {
    const { resolveConfig, add } = await completeWelcome(f, 8192);
    add('model/selection', selectedRoute);
    add('turn/start', { turn: 2 });
    expect(await resolveConfig({ ...selectedRoute, maxTokens: 256 })).toEqual({ ...selectedRoute, maxTokens: 8192 });
  }));

  it('preserves an independently seeded resume header with the same limit', async () => fixture(async f => {
    const { resolveConfig, add, header } = await completeWelcome(f);
    const capped = { ...selectedRoute, maxTokens: 256 };
    add('model/selection', selectedRoute);
    add('turn/start', { turn: 2 });
    header(capped, 'resume');
    expect(await resolveConfig(capped)).toEqual(capped);
  }));

  it('recovers an existing conversation with capped headers on the selected model and an old restored receipt', async () => fixture(async f => {
    const { resolveConfig, add, header, id, controls } = await completeWelcome(f);
    await f.table.update(id, current => ({ ...current, controls: { ...controls, restored: true } }));
    add('model/selection', selectedRoute);
    add('turn/start', { turn: 2 });
    const capped = { ...selectedRoute, maxTokens: 256 };
    header(capped);
    add('turn/end', { turn: 2, reason: { kind: 'max-tokens' } });
    add('turn/start', { turn: 3 });
    expect(await resolveConfig(capped)).toEqual(selectedRoute);
    header(selectedRoute);
    // Once native history proves the inherited cap ended, a new 256 is an independent choice.
    header(capped);
    expect(await resolveConfig(capped)).toEqual(capped);
  }));
});

const welcomeRoute = { provider: 'fixture-a', model: 'first', maxTokens: 256 };
const selectedRoute = { provider: 'fixture-b', model: 'second' };

async function startWelcome(f: Awaited<ReturnType<typeof setup>>) {
  const draft = createUserMessage({ content: [{ type: 'text', text: 'welcome' }], source: {
    kind: 'dsh-bot-onboarding', botId: 'alpha', botCreatedAt: 10, operationId: f.operationId,
    sessionId: 'main', inputId: 'x', context: { form: 'notice', summary: 'Introduction' },
  } });
  const message = { ...draft, source: { ...draft.source, inputId: draft.id } };
  const id = JSON.stringify(['alpha', 10]);
  await f.table.put(id, { botId: 'alpha', botCreatedAt: 10, operationId: f.operationId, sessionId: 'main',
    state: 'submitted', updatedAt: 1, input: message });
  const add = (type: string, data: unknown) => f.events.push({ type, data, seq: f.events.length });
  const header = (config: Parameters<Onboarding['requestConfig']>[1], reason = 'change') =>
    add('request/header', { header: { config }, reason });
  add('turn/start', { turn: 1 });
  add('user/message', message);
  const resolveConfig = (config: Parameters<Onboarding['requestConfig']>[1]) =>
    f.service.requestConfig(f.agent as unknown as Agent, config, false);
  return { resolveConfig, header, add, id };
}

async function completeWelcome(f: Awaited<ReturnType<typeof setup>>, priorMaxTokens?: number) {
  const started = await startWelcome(f);
  const controls = { priorMaxTokens, cap: 256, provider: welcomeRoute.provider, model: welcomeRoute.model };
  await f.table.update(started.id, row => ({ ...row, state: 'completed', controls }));
  started.header(welcomeRoute, 'initial');
  started.add('turn/end', { turn: 1, reason: { kind: 'completed' } });
  return { ...started, controls };
}
