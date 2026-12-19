import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit';
import {
  createUserMessage,
  LlmAdapter,
  LlmError,
  QUOTA_EXCEEDED_CODE,
  resolveRetryPolicy,
  type RetryPolicyConfig,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm';
import { bindScopeParent, createScope, scopeChainOf, scopeOf } from '@deepseek-ai/dsh-scope';
import { SessionId } from '@deepseek-ai/dsh-session';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import { describe, expect, it, vi } from 'vitest';
import * as botContext from '../src/host/bot-context.js';
import { bindings } from '../src/host/data-flow/agent-binding.js';
import { Onboarding, onboardingDomain } from '../src/host/onboarding/coordinator.js';
import { protectOnboarding } from '../src/host/onboarding/guard.js';
import { Config } from '../src/host/registry-config.js';
import {
  classifyModelFailure,
  isQuotaOrBalanceExhaustedFailure,
  normalizeModelFailure,
  onboardingFailureReason,
} from '../src/shared/model-failure.js';
import { botCreateSchema, botSchema } from '../src/shared/schema.js';

const isolatedHome = fileURLToPath(new URL('../../../.dsh-dev/', import.meta.url));

describe('model failure classification and normalization', () => {
  it('reclassifies exact GLM HTTP 429 / code 1113 balance-or-package exhaustion from RATE_LIMIT to QUOTA', () => {
    const cases = [
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'HTTP 429, code 1113: 余额不足或无可用资源包，请充值',
        providerRetryAfterMs: 5000,
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: '429 {"error":{"code":"1113","message":"余额不足或无可用资源包，请充值"}}',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'Insufficient balance or no resource package. Please recharge.',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'code 1113',
      },
      {
        code: '1113',
        status: 429,
        message: 'Provider rejected request',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'You exceeded your current quota, please check your plan and billing details.',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: '额度不足',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'Your credit balance is too low to access the API.',
      },
      {
        code: 'QUOTA',
        status: 402,
        message: 'Payment required',
      },
    ];

    for (const input of cases) {
      expect(isQuotaOrBalanceExhaustedFailure(input), input.message).toBe(true);
      const normalized = normalizeModelFailure(input);
      expect(normalized.code, input.message).toBe(QUOTA_EXCEEDED_CODE);
      expect(normalized.status, input.message).toBe(input.status);
      expect(normalized.message, input.message).toBe(input.message);
      expect(normalized.providerRetryAfterMs, input.message).toBeUndefined();
      expect(classifyModelFailure(input), input.message).toEqual({
        kind: 'quota',
        code: QUOTA_EXCEEDED_CODE,
        autoRetryable: false,
        onboardingReason: 'quota-exhausted',
      });
    }
  });

  it('preserves transient HTTP 429 RATE_LIMIT responses as retryable without false positives', () => {
    const cases = [
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'HTTP 429 Too Many Requests',
        providerRetryAfterMs: 1500,
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'Rate limit reached for requests per minute (RPM): Limit 10, Used 10',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: '请求过于频繁，请稍后重试',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: '429 code 1302: 当前API请求并发数过高，请降低并发',
      },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'Quota exceeded for requests per minute; retry after 10s',
      },
      { code: 'RATE_LIMIT', status: 429, message: '{"code":11130,"message":"Too many requests"}' },
      { code: 'RATE_LIMIT', status: 429, message: 'error_code=1113x, retry later' },
      {
        code: 'RATE_LIMIT',
        status: 429,
        message: 'Too Many Requests (request_id: req-1113, retry after 1113ms)',
      },
    ];

    for (const input of cases) {
      expect(isQuotaOrBalanceExhaustedFailure(input), input.message).toBe(false);
      expect(normalizeModelFailure(input), input.message).toBe(input);
      expect(classifyModelFailure(input), input.message).toEqual({
        kind: 'rate-limit',
        code: 'RATE_LIMIT',
        autoRetryable: true,
        onboardingReason: 'rate-limited',
      });
    }
  });

  it('classifies auth, server, timeout, context-window, and generic errors accurately', () => {
    expect(classifyModelFailure({ code: 'AUTH', status: 401, message: 'Invalid API key' })).toEqual({
      kind: 'auth',
      code: 'AUTH',
      autoRetryable: false,
      onboardingReason: 'auth-failed',
    });
    expect(classifyModelFailure({ code: 'SERVER', status: 500, message: 'Internal error' })).toEqual({
      kind: 'server',
      code: 'SERVER',
      autoRetryable: true,
      onboardingReason: 'model-request-failed',
    });
    expect(classifyModelFailure({ code: 'TIMEOUT', message: 'Request timed out' })).toEqual({
      kind: 'timeout',
      code: 'TIMEOUT',
      autoRetryable: true,
      onboardingReason: 'model-request-failed',
    });
    expect(classifyModelFailure({ code: 'CONTEXT_WINDOW_EXCEEDED', status: 400, message: 'Too long' })).toEqual({
      kind: 'context-window',
      code: 'CONTEXT_WINDOW_EXCEEDED',
      autoRetryable: false,
      onboardingReason: 'model-request-failed',
    });
    for (const offloadFailure of [
      { code: 'IMAGE_OFFLOAD_REQUIRED', status: 400, message: 'Too many images' },
      { code: 'IMAGE_OFFLOAD_REQUIRED', status: 422, message: 'Image limit exceeded; 余额不足' },
    ]) {
      expect(isQuotaOrBalanceExhaustedFailure(offloadFailure)).toBe(false);
      expect(classifyModelFailure(offloadFailure)).toEqual({
        kind: 'other',
        code: 'IMAGE_OFFLOAD_REQUIRED',
        autoRetryable: false,
        onboardingReason: 'model-request-failed',
      });
    }
    expect(onboardingFailureReason({ code: 'ACCOUNT_QUOTA', message: 'exhausted' })).toBe('quota-exhausted');
  });

  it('never lets misleading balance/quota text override 401/403 AUTH, 400/404/422 INVALID_REQUEST, CONTEXT_WINDOW_EXCEEDED, or 5xx/TIMEOUT/TRANSPORT', () => {
    const authNegatives = [
      { code: 'AUTH', status: 401, message: 'Invalid API key; 余额不足或无可用资源包，请充值' },
      { code: 'AUTH', status: 403, message: 'Forbidden: insufficient_quota, check your plan and billing' },
      { code: 'INVALID_CREDENTIAL', status: 401, message: 'code 1113: account balance insufficient' },
      { code: 'UNKNOWN', status: 401, message: 'Unauthorized: 账户余额不足，请充值' },
      { code: 'UNKNOWN', status: 403, message: 'Forbidden: 资源包已过期，请续费' },
      { code: 'AUTH', status: 429, message: 'Authentication required; insufficient balance' },
    ];
    for (const input of authNegatives) {
      expect(isQuotaOrBalanceExhaustedFailure(input), input.message).toBe(false);
      expect(normalizeModelFailure(input), input.message).toBe(input);
      expect(classifyModelFailure(input), input.message).toEqual({
        kind: 'auth',
        code: input.code,
        autoRetryable: false,
        onboardingReason: 'auth-failed',
      });
    }

    const invalidRequestNegatives = [
      { code: 'INVALID_REQUEST', status: 400, message: 'Invalid JSON near "余额不足或无可用资源包，请充值"' },
      { code: 'INVALID_REQUEST', status: 400, message: 'Invalid parameter: field "insufficient_quota" (code 1113)' },
      { code: 'UNKNOWN', status: 400, message: 'Bad Request: prompt contains "请充值"' },
      { code: 'UNKNOWN', status: 404, message: 'Not Found: endpoint /resource-package-exhausted missing; 无可用资源包' },
      { code: 'UNKNOWN', status: 422, message: 'Unprocessable entity: balance insufficient in schema example' },
    ];
    for (const input of invalidRequestNegatives) {
      expect(isQuotaOrBalanceExhaustedFailure(input), input.message).toBe(false);
      expect(normalizeModelFailure(input), input.message).toBe(input);
      expect(classifyModelFailure(input), input.message).toEqual({
        kind: 'invalid-request',
        code: input.code,
        autoRetryable: false,
        onboardingReason: 'model-request-failed',
      });
    }

    const contextNegative = {
      code: 'CONTEXT_WINDOW_EXCEEDED',
      status: 400,
      message: 'Input citing "余额不足或无可用资源包，请充值" exceeds max context length',
    };
    expect(isQuotaOrBalanceExhaustedFailure(contextNegative)).toBe(false);
    expect(normalizeModelFailure(contextNegative)).toBe(contextNegative);
    expect(classifyModelFailure(contextNegative)).toEqual({
      kind: 'context-window',
      code: 'CONTEXT_WINDOW_EXCEEDED',
      autoRetryable: false,
      onboardingReason: 'model-request-failed',
    });

    const serverNegative = {
      code: 'SERVER',
      status: 502,
      message: 'Bad gateway while proxying billing check (余额不足)',
    };
    expect(isQuotaOrBalanceExhaustedFailure(serverNegative)).toBe(false);
    expect(normalizeModelFailure(serverNegative)).toBe(serverNegative);
    expect(classifyModelFailure(serverNegative)).toEqual({
      kind: 'server',
      code: 'SERVER',
      autoRetryable: true,
      onboardingReason: 'model-request-failed',
    });

    const timeoutNegative = {
      code: 'TIMEOUT',
      message: 'Timed out before checking 余额不足',
    };
    expect(isQuotaOrBalanceExhaustedFailure(timeoutNegative)).toBe(false);
    expect(normalizeModelFailure(timeoutNegative)).toBe(timeoutNegative);
    expect(classifyModelFailure(timeoutNegative)).toEqual({
      kind: 'timeout',
      code: 'TIMEOUT',
      autoRetryable: true,
      onboardingReason: 'model-request-failed',
    });

    // Explicit canonical QUOTA / HTTP 402 still classify as quota even when status is 400/402.
    expect(classifyModelFailure({ code: 'QUOTA', status: 400, message: 'Your credit balance is too low' })).toEqual({
      kind: 'quota',
      code: 'QUOTA',
      autoRetryable: false,
      onboardingReason: 'quota-exhausted',
    });
    expect(classifyModelFailure({ code: 'HTTP_402', status: 402, message: 'Payment Required' })).toEqual({
      kind: 'quota',
      code: 'QUOTA',
      autoRetryable: false,
      onboardingReason: 'quota-exhausted',
    });
  });
});

interface IsolatedRuntimeOptions {
  retryPolicy?: RetryPolicyConfig;
  streamImpl: (attempt: number) => AsyncIterable<StreamChunk>;
}

async function withIsolatedOnboardingLoop(
  options: IsolatedRuntimeOptions,
  run: (env: {
    agent: Agent;
    onboarding: Onboarding;
    operationId: string;
    botId: string;
    adapterCalls: () => number;
    retryCalls: () => number;
    setStreamImpl: (next: (attempt: number) => AsyncIterable<StreamChunk>) => void;
    waitSettled: (predicate?: (state: string) => boolean) => Promise<Awaited<ReturnType<Onboarding['status']>>>;
  }) => Promise<void>,
) {
  await mkdir(isolatedHome, { recursive: true });
  const root = await mkdtemp(join(isolatedHome, 'model-failure-'));
  const ctx = new Context();
  let service: Onboarding | undefined;
  let agentHandle: { dispose(): Promise<void> } | undefined;
  let releaseOnboardingGuard: (() => void) | undefined;
  let releaseAdapter: (() => void) | undefined;
  let releaseRetry: (() => void) | undefined;
  let adapterCalls = 0;
  let retryCalls = 0;
  let currentStream = options.streamImpl;

  try {
    await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } });
    await ctx.plugin(Storage).await();
    await ctx.plugin(storageJson, { root: resolve(root) }).await();
    await ctx.plugin(storageDomain, { backend: 'json' }).await();
    await mountAgentLoopTestHarness(ctx);

    // Simulate DSH's native dsh-llm-retry plugin registered at root before agent creation.
    const perStepRetries = new Map<string, number>();
    releaseRetry = ctx.on('agent/request-error', async (payload) => {
      const policy = payload.retryPolicy;
      if (!policy) return undefined;
      const stepKey = `${payload.turn}:${payload.step}`;
      const count = perStepRetries.get(stepKey) ?? 0;
      if (policy.mode === 'normal') {
        if (!policy.retryableCodes.includes(payload.failure.code) || count >= policy.maxRetries) {
          return undefined;
        }
      }
      perStepRetries.set(stepKey, count + 1);
      retryCalls++;
      return { kind: 'retry' as const };
    });

    const resolvedPolicy = resolveRetryPolicy(options.retryPolicy, 'test.glm-myself.retryPolicy');
    class SyntheticGlmAdapter extends LlmAdapter {
      override providerRetryPolicy() {
        return resolvedPolicy;
      }
      override async listModels(provider: string) {
        return [{ provider, id: 'glm-5.3-flash', name: 'GLM 5.3 Flash (Synthetic)' }];
      }
      override async resolveModel(provider: string, model: string) {
        return { provider, id: model, name: 'GLM 5.3 Flash (Synthetic)' };
      }
      override async *stream(): AsyncIterable<StreamChunk> {
        const attempt = ++adapterCalls;
        yield* currentStream(attempt);
      }
    }
    releaseAdapter = ctx.llm.registerAdapter(['glm-myself'], new SyntheticGlmAdapter());

    const botId = 'real-test-codex';
    const operationId = randomUUID();
    const bot = botSchema.parse({
      ...botCreateSchema.parse({
        id: botId,
        name: '真实测试-Codex Bot',
        model: { provider: 'glm-myself', model: 'glm-5.3-flash' },
      }),
      createdAt: 100,
      updatedAt: 100,
      schemaVersion: 1,
      onboarding: { operationId, language: 'zh', policyVersion: 1, inputDigest: 'a'.repeat(64) },
    });

    const handle = await ctx.agents.create({
      sessionId: SessionId(`main-${randomUUID()}`),
      meta: { cwd: resolve(root) },
      agentOptions: { provider: 'glm-myself', model: 'glm-5.3-flash' },
    });
    agentHandle = handle;
    const { agent } = handle;
    bindings.set(agent, { botId, botCreatedAt: bot.createdAt });

    ctx.provide('sessionController', {
      resolveAgent: vi.fn(async () => ({ agent })),
    } as unknown as Context['sessionController']);
    vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(true);

    const registry = {
      config: Config({}),
      get: async () => structuredClone(bot),
      invalidate: vi.fn(),
      personaSnapshot: () => bot.persona,
      onboardingSnapshot: () => bot,
      mainSessions: { boundSessionId: () => agent.id },
      onboarding: undefined as Onboarding | undefined,
    };

    const onboarding = new Onboarding(ctx, registry as unknown as ConstructorParameters<typeof Onboarding>[1]);
    service = onboarding;
    await onboarding.start();
    registry.onboarding = onboarding;
    releaseOnboardingGuard = protectOnboarding(agent, { botId, botCreatedAt: bot.createdAt }, registry as unknown as Parameters<typeof protectOnboarding>[2]);

    const waitSettled = async (predicate: (state: string) => boolean = (state) => !['pending', 'dispatching', 'submitted'].includes(state)) => {
      await vi.waitFor(async () => {
        const status = await onboarding.status(botId);
        expect(predicate(status.state)).toBe(true);
      }, { timeout: 5000 });
      return onboarding.status(botId);
    };

    await run({
      agent,
      onboarding,
      operationId,
      botId,
      adapterCalls: () => adapterCalls,
      retryCalls: () => retryCalls,
      setStreamImpl: (next) => {
        currentStream = next;
      },
      waitSettled,
    });
  } finally {
    releaseOnboardingGuard?.();
    await service?.close();
    await agentHandle?.dispose();
    releaseAdapter?.();
    releaseRetry?.();
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

async function* textReply(text: string): AsyncIterable<StreamChunk> {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

function failingStream(error: Error): AsyncIterable<StreamChunk> {
  return {
    [Symbol.asyncIterator]() {
      return {
        async next() {
          throw error;
        },
      };
    },
  };
}

describe('isolated AgentLoop + Onboarding model failure recovery', () => {
  it('stops meaningless 5x retries on GLM 429/1113 balance exhaustion, records QUOTA, and supports safe manual retry', async () => {
    await withIsolatedOnboardingLoop(
      {
        retryPolicy: { mode: 'normal', maxRetries: 5 },
        streamImpl: () =>
          failingStream(
            new LlmError('HTTP 429, code 1113: 余额不足或无可用资源包，请充值', 'RATE_LIMIT', {
              status: 429,
              providerRetryAfterMs: 2000,
            }),
          ),
      },
      async (env) => {
        const request = { botId: env.botId, operationId: env.operationId, sessionId: env.agent.id };
        await env.onboarding.dispatch(request);
        await env.agent.whenIdle();
        const failed = await env.waitSettled();

        expect(env.adapterCalls()).toBe(1);
        expect(env.retryCalls()).toBe(0);
        expect(failed).toMatchObject({
          botId: env.botId,
          operationId: env.operationId,
          sessionId: env.agent.id,
          state: 'failed',
          reason: 'quota-exhausted',
          retryable: true,
        });

        const failedTurnEnd = env.agent.session.snapshotEvents().findLast((e) => e.type === 'turn/end');
        expect(failedTurnEnd?.type).toBe('turn/end');
        if (failedTurnEnd?.type === 'turn/end') {
          expect(failedTurnEnd.data.reason).toEqual({
            kind: 'error',
            error: {
              code: 'QUOTA',
              status: 429,
              message: 'HTTP 429, code 1113: 余额不足或无可用资源包，请充值',
            },
          });
        }

        const firstOnboardingMessage = env.agent.session
          .snapshotEvents()
          .find((e) => e.type === 'user/message' && e.data.source.kind === 'dsh-bot-onboarding');
        expect(firstOnboardingMessage?.type).toBe('user/message');

        // Re-entering automatic startOnboarding (retry=false) must NOT auto-retry a failed quota receipt.
        const repeatedStart = await env.onboarding.dispatch(request);
        expect(repeatedStart).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });
        expect(env.adapterCalls()).toBe(1);
        expect(env.retryCalls()).toBe(0);

        // Provider recovers (e.g. user topped up or switched model) -> explicit manual retry succeeds once.
        env.setStreamImpl(() => textReply('你好，我是你的助手。第一件事需要我帮你做什么？'));
        await env.onboarding.dispatch(request, true);
        await env.agent.whenIdle();
        const completed = await env.waitSettled((state) => state === 'completed');

        expect(env.adapterCalls()).toBe(2);
        expect(env.retryCalls()).toBe(0);
        expect(completed).toMatchObject({
          state: 'completed',
          retryable: false,
        });
        expect(completed.reason).toBeUndefined();

        // Both the earlier failed onboarding message and the succeeded message remain recognized as settled.
        if (firstOnboardingMessage?.type === 'user/message') {
          expect(
            env.onboarding.inputState(env.agent, { botId: env.botId, botCreatedAt: 100 }, firstOnboardingMessage.data),
          ).toBe('settled');
        }

        // Repeating manual retry after completion is a no-op with zero extra model calls.
        const repeat = await env.onboarding.dispatch(request, true);
        expect(repeat.state).toBe('completed');
        expect(repeat.retryable).toBe(false);
        expect(env.adapterCalls()).toBe(2);
      },
    );
  });

  it('also blocks retries on GLM 429/1113 even when provider retryPolicy mode is always', async () => {
    await withIsolatedOnboardingLoop(
      {
        retryPolicy: { mode: 'always' },
        streamImpl: () =>
          failingStream(
            new LlmError('429 {"error":{"code":"1113","message":"余额不足或无可用资源包，请充值"}}', 'RATE_LIMIT', {
              status: 429,
            }),
          ),
      },
      async (env) => {
        await env.onboarding.dispatch({ botId: env.botId, operationId: env.operationId, sessionId: env.agent.id });
        await env.agent.whenIdle();
        const failed = await env.waitSettled();
        expect(env.adapterCalls()).toBe(1);
        expect(env.retryCalls()).toBe(0);
        expect(failed).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });
      },
    );
  });

  it('preserves transient HTTP 429 RATE_LIMIT retries and completes when the transient throttle clears', async () => {
    await withIsolatedOnboardingLoop(
      {
        retryPolicy: { mode: 'normal', maxRetries: 3 },
        streamImpl: (attempt) => {
          if (attempt <= 2) {
            return failingStream(
              new LlmError('HTTP 429 Too Many Requests (RPM limit reached)', 'RATE_LIMIT', {
                status: 429,
                providerRetryAfterMs: 10,
              }),
            );
          }
          return textReply('你好！刚刚限流已恢复，请问先帮你做什么？');
        },
      },
      async (env) => {
        await env.onboarding.dispatch({ botId: env.botId, operationId: env.operationId, sessionId: env.agent.id });
        await env.agent.whenIdle();
        const status = await env.waitSettled();
        expect(env.adapterCalls()).toBe(3);
        expect(env.retryCalls()).toBe(2);
        expect(status).toMatchObject({ state: 'completed', retryable: false });
      },
    );
  });

  it('retains bounded retries for persistent transient 429, marks rate-limited, and allows manual retry', async () => {
    await withIsolatedOnboardingLoop(
      {
        retryPolicy: { mode: 'normal', maxRetries: 2 },
        streamImpl: () => failingStream(new LlmError('请求过于频繁，请稍后重试', 'RATE_LIMIT', { status: 429 })),
      },
      async (env) => {
        const request = { botId: env.botId, operationId: env.operationId, sessionId: env.agent.id };
        await env.onboarding.dispatch(request);
        await env.agent.whenIdle();
        const failed = await env.waitSettled();

        expect(env.adapterCalls()).toBe(3);
        expect(env.retryCalls()).toBe(2);
        expect(failed).toMatchObject({ state: 'failed', reason: 'rate-limited', retryable: true });

        const turnEnd = env.agent.session.snapshotEvents().findLast((e) => e.type === 'turn/end');
        if (turnEnd?.type === 'turn/end' && turnEnd.data.reason.kind === 'error') {
          expect(turnEnd.data.reason.error.code).toBe('RATE_LIMIT');
          expect(turnEnd.data.reason.error.status).toBe(429);
        } else {
          throw new Error('Expected error turn/end');
        }

        // Re-calling automatic startOnboarding (retry=false) after bounded 429 exhaustion never triggers another loop.
        const repeatedStart = await env.onboarding.dispatch(request);
        expect(repeatedStart).toMatchObject({ state: 'failed', reason: 'rate-limited', retryable: true });
        expect(env.adapterCalls()).toBe(3);
        expect(env.retryCalls()).toBe(2);

        // Manual recovery after transient throttle clears.
        env.setStreamImpl(() => textReply('限流已恢复，请告诉我你的第一件事。'));
        await env.onboarding.dispatch(request, true);
        await env.agent.whenIdle();
        const recovered = await env.waitSettled((state) => state === 'completed');
        expect(recovered).toMatchObject({ state: 'completed', retryable: false });
        expect(env.adapterCalls()).toBe(4);
        expect(env.retryCalls()).toBe(2);

        // Repeating manual retry after completion is a no-op.
        const afterDone = await env.onboarding.dispatch(request, true);
        expect(afterDone).toMatchObject({ state: 'completed', retryable: false });
        expect(env.adapterCalls()).toBe(4);
      },
    );
  });

  it('handles auth failures with 0 automatic retries (normal and always policies), no auto-loop on startOnboarding, and manual recovery after fixing credentials', async () => {
    for (const retryPolicy of [{ mode: 'normal', maxRetries: 5 } as const, { mode: 'always' } as const]) {
      await withIsolatedOnboardingLoop(
        {
          retryPolicy,
          streamImpl: () => failingStream(new LlmError('Invalid API key', 'AUTH', { status: 401 })),
        },
        async (env) => {
          const request = { botId: env.botId, operationId: env.operationId, sessionId: env.agent.id };
          await env.onboarding.dispatch(request);
          await env.agent.whenIdle();
          const failed = await env.waitSettled();

          expect(env.adapterCalls()).toBe(1);
          expect(env.retryCalls()).toBe(0);
          expect(failed).toMatchObject({ state: 'failed', reason: 'auth-failed', retryable: true });

          const failedTurnEnd = env.agent.session.snapshotEvents().findLast((e) => e.type === 'turn/end');
          expect(failedTurnEnd?.type).toBe('turn/end');
          if (failedTurnEnd?.type === 'turn/end') {
            expect(failedTurnEnd.data.reason).toEqual({
              kind: 'error',
              error: { code: 'AUTH', status: 401, message: 'Invalid API key' },
            });
          }

          // Re-calling automatic startOnboarding (retry=false) never triggers automatic retries.
          const repeatedStart = await env.onboarding.dispatch(request);
          expect(repeatedStart).toMatchObject({ state: 'failed', reason: 'auth-failed', retryable: true });
          expect(env.adapterCalls()).toBe(1);
          expect(env.retryCalls()).toBe(0);

          // After fixing credentials or switching models, explicit manual retry succeeds once.
          env.setStreamImpl(() => textReply('凭据已生效，请问第一件事需要我帮你做什么？'));
          await env.onboarding.dispatch(request, true);
          await env.agent.whenIdle();
          const recovered = await env.waitSettled((state) => state === 'completed');
          expect(recovered).toMatchObject({ state: 'completed', retryable: false });
          expect(env.adapterCalls()).toBe(2);
          expect(env.retryCalls()).toBe(0);

          // Further manual retry after completion is a no-op.
          const afterDone = await env.onboarding.dispatch(request, true);
          expect(afterDone).toMatchObject({ state: 'completed', retryable: false });
          expect(env.adapterCalls()).toBe(2);
        },
      );
    }
  });

  it('handles SERVER 500 with policy retries, user preemption after failure, and normal-turn 429/1113 short-circuit', async () => {

    await withIsolatedOnboardingLoop(
      {
        retryPolicy: { mode: 'normal', maxRetries: 2 },
        streamImpl: () => failingStream(new LlmError('Internal server error', 'SERVER', { status: 500 })),
      },
      async (env) => {
        await env.onboarding.dispatch({ botId: env.botId, operationId: env.operationId, sessionId: env.agent.id });
        await env.agent.whenIdle();
        const failed = await env.waitSettled();
        expect(env.adapterCalls()).toBe(3);
        expect(env.retryCalls()).toBe(2);
        expect(failed).toMatchObject({ state: 'failed', reason: 'model-request-failed', retryable: true });

        // Once the user sends their own message, onboarding transitions to skipped and rejects stale manual retry,
        // and the normal user turn also short-circuits GLM 429/1113 balance exhaustion with 0 retries.
        env.setStreamImpl(() =>
          failingStream(new LlmError('HTTP 429 code 1113: 余额不足或无可用资源包，请充值', 'RATE_LIMIT', { status: 429 })),
        );
        env.agent.followup(createUserMessage({ content: [{ type: 'text', text: '直接开始干活' }], source: { kind: 'user' } }));
        await env.agent.whenIdle();
        const skipped = await env.waitSettled((state) => state === 'skipped');
        expect(skipped).toMatchObject({ state: 'skipped', reason: 'user-first', retryable: false });
        expect(env.adapterCalls()).toBe(4);
        expect(env.retryCalls()).toBe(2);

        const latestTurnEnd = env.agent.session.snapshotEvents().findLast((e) => e.type === 'turn/end');
        if (latestTurnEnd?.type === 'turn/end' && latestTurnEnd.data.reason.kind === 'error') {
          expect(latestTurnEnd.data.reason.error.code).toBe('QUOTA');
          expect(latestTurnEnd.data.reason.error.status).toBe(429);
        } else {
          throw new Error('Expected QUOTA turn/end on normal user turn');
        }

        // Manual onboarding retry after user message is a no-op.
        const ignored = await env.onboarding.dispatch(
          { botId: env.botId, operationId: env.operationId, sessionId: env.agent.id },
          true,
        );
        expect(ignored.state).toBe('skipped');
        expect(env.adapterCalls()).toBe(4);
      },
    );
  });

  it('never leaks receipt schema issues when priorInputs are persisted across manual retries', async () => {
    await withIsolatedOnboardingLoop(
      {
        retryPolicy: { mode: 'normal', maxRetries: 1 },
        streamImpl: () =>
          failingStream(new LlmError('HTTP 429, code 1113: 余额不足或无可用资源包，请充值', 'RATE_LIMIT', { status: 429 })),
      },
      async (env) => {
        const request = { botId: env.botId, operationId: env.operationId, sessionId: env.agent.id };
        await env.onboarding.dispatch(request);
        await env.agent.whenIdle();
        await env.waitSettled();
        expect(onboardingDomain.name).toBe('dsh_bot_onboarding');

        // Retry once more while still failing -> stays retryable and does not auto-retry.
        await env.onboarding.dispatch(request, true);
        await env.agent.whenIdle();
        const stillFailed = await env.waitSettled();
        expect(env.adapterCalls()).toBe(2);
        expect(env.retryCalls()).toBe(0);
        expect(stillFailed).toMatchObject({ state: 'failed', reason: 'quota-exhausted', retryable: true });

        // Concurrent double manual retry only dispatches one fresh model attempt.
        env.setStreamImpl(() => textReply('并发手动重试仅发送一次。'));
        const [firstManual, secondManual] = await Promise.all([
          env.onboarding.dispatch(request, true),
          env.onboarding.dispatch(request, true),
        ]);
        expect(['submitted', 'completed']).toContain(firstManual.state);
        expect(['submitted', 'completed']).toContain(secondManual.state);
        await env.agent.whenIdle();
        const done = await env.waitSettled((state) => state === 'completed');
        expect(done).toMatchObject({ state: 'completed', retryable: false });
        expect(env.adapterCalls()).toBe(3);
      },
    );
  });

  it('scopes llm/stream reclassification strictly to the guarded Bot agent session', async () => {
    await withIsolatedOnboardingLoop(
      {
        retryPolicy: { mode: 'normal', maxRetries: 2 },
        streamImpl: () =>
          failingStream(
            new LlmError('HTTP 429, code 1113: 余额不足或无可用资源包，请充值', 'RATE_LIMIT', {
              status: 429,
              providerRetryAfterMs: 2500,
            }),
          ),
      },
      async (env) => {
        const readFinish = async (sessionId?: SessionId) => {
          const chunks: StreamChunk[] = [];
          for await (const chunk of env.agent.ctx.llm.stream({
            provider: 'glm-myself',
            model: 'glm-5.3-flash',
            messages: [createUserMessage({ content: [{ type: 'text', text: 'ping' }], source: { kind: 'user' } })],
            ...(sessionId ? { sessionId } : {}),
          })) {
            chunks.push(chunk);
          }
          const finish = chunks.findLast((c) => c.type === 'finish');
          expect(finish?.type).toBe('finish');
          if (finish?.type === 'finish' && finish.reason.kind === 'error') {
            return finish.reason.failure;
          }
          throw new Error('Expected error finish chunk');
        };

        // Guarded Bot agent session IS reclassified to QUOTA and drops providerRetryAfterMs.
        const guardedFailure = await readFinish(env.agent.id);
        expect(guardedFailure.code).toBe(QUOTA_EXCEEDED_CODE);
        expect(guardedFailure.providerRetryAfterMs).toBeUndefined();

        // Foreign and sessionless streams are NEVER rewritten by this agent's guard.
        for (const foreignSessionId of [SessionId('unrelated-session'), undefined]) {
          const foreignFailure = await readFinish(foreignSessionId);
          expect(foreignFailure.code).toBe('RATE_LIMIT');
          expect(foreignFailure.providerRetryAfterMs).toBe(2500);
        }
      },
    );
  });

  it('intercepts agent/request-error and llm/stream through the real bot-context preset lifecycle without leaking to non-Bot agents', async () => {
    await mkdir(isolatedHome, { recursive: true });
    const root = await mkdtemp(join(isolatedHome, 'model-failure-botctx-'));
    const ctx = new Context();
    let onboarding: Onboarding | undefined;
    let botHandle: { agent: Agent; dispose(): Promise<void> } | undefined;
    let plainHandle: { agent: Agent; dispose(): Promise<void> } | undefined;
    let releaseAdapter: (() => void) | undefined;
    let releaseRetry: (() => void) | undefined;
    let adapterCalls = 0;
    let retryCalls = 0;
    let currentStream: (attempt: number) => AsyncIterable<StreamChunk> = () =>
      failingStream(
        new LlmError('HTTP 429, code 1113: 余额不足或无可用资源包，请充值', 'RATE_LIMIT', {
          status: 429,
          providerRetryAfterMs: 1500,
        }),
      );

    try {
      await mountAgentLoopTestDependencies(ctx, { tools: { mode: 'native' } });
      await ctx.plugin(Storage).await();
      await ctx.plugin(storageJson, { root: resolve(root) }).await();
      await ctx.plugin(storageDomain, { backend: 'json' }).await();
      await mountAgentLoopTestHarness(ctx);

      // Register simulated root dsh-llm-retry BEFORE botContext and agent creation.
      const perStepRetries = new Map<string, number>();
      releaseRetry = ctx.on('agent/request-error', async (payload) => {
        const policy = payload.retryPolicy;
        if (!policy) return undefined;
        const stepKey = `${payload.turn}:${payload.step}`;
        const count = perStepRetries.get(stepKey) ?? 0;
        if (policy.mode === 'normal') {
          if (!policy.retryableCodes.includes(payload.failure.code) || count >= policy.maxRetries) {
            return undefined;
          }
        }
        perStepRetries.set(stepKey, count + 1);
        retryCalls++;
        return { kind: 'retry' as const };
      });

      const resolvedPolicy = resolveRetryPolicy({ mode: 'normal', maxRetries: 5 }, 'test.botctx.glm');
      class SyntheticPresetGlmAdapter extends LlmAdapter {
        override providerRetryPolicy() {
          return resolvedPolicy;
        }
        override async listModels(provider: string) {
          return [{ provider, id: 'glm-5.3-flash', name: 'GLM 5.3 Flash (Synthetic)' }];
        }
        override async resolveModel(provider: string, model: string) {
          return { provider, id: model, name: 'GLM 5.3 Flash (Synthetic)' };
        }
        override async *stream(): AsyncIterable<StreamChunk> {
          const attempt = ++adapterCalls;
          yield* currentStream(attempt);
        }
      }
      releaseAdapter = ctx.llm.registerAdapter(['glm-myself'], new SyntheticPresetGlmAdapter());

      const botId = 'real-preset-codex';
      const operationId = randomUUID();
      const bot = botSchema.parse({
        ...botCreateSchema.parse({
          id: botId,
          name: '真实预设-Codex Bot',
          model: { provider: 'glm-myself', model: 'glm-5.3-flash' },
          memory: { enabled: false, injectLimit: 20 },
        }),
        createdAt: 200,
        updatedAt: 200,
        schemaVersion: 1,
        onboarding: { operationId, language: 'zh', policyVersion: 1, inputDigest: 'b'.repeat(64) },
      });

      let boundMainId = '';
      const registry = {
        config: Config({}),
        presetBot: (id: string) => {
          if (id !== botId) throw new Error(`Unknown Bot: ${id}`);
          return structuredClone(bot);
        },
        get: async () => structuredClone(bot),
        list: async () => [structuredClone(bot)],
        ensureHome: async () => ({ path: join(root, 'bot-home') }),
        invalidate: vi.fn(),
        botSnapshot: (id: string, createdAt: number) => (id === botId && createdAt === bot.createdAt ? bot : undefined),
        personaSnapshot: (id: string, createdAt: number) =>
          id === botId && createdAt === bot.createdAt ? bot.persona : undefined,
        onboardingSnapshot: (id: string, createdAt: number) =>
          id === botId && createdAt === bot.createdAt ? bot : undefined,
        subscribePersonaChanges: () => () => {},
        mainSessions: {
          boundSessionId: () => boundMainId,
          isBoundLiveMain: (_id: string, _createdAt: number, agent: Agent) => agent.id === boundMainId,
        },
        onboarding: undefined as Onboarding | undefined,
      };

      ctx.provide('dshBots', registry as unknown as Context['dshBots']);
      const presetKey = {};
      ctx.provide('agentPresets', {
        composedPreset: (context: Context) =>
          scopeChainOf(scopeOf(context)).includes(presetKey) ? `bot-${botId}` : undefined,
      } as unknown as Context['agentPresets']);

      onboarding = new Onboarding(ctx, registry as unknown as ConstructorParameters<typeof Onboarding>[1]);
      await onboarding.start();
      registry.onboarding = onboarding;

      let owner: Context | undefined;
      await ctx
        .plugin({
          inject: ['agents', 'tools', 'llm', 'systemPrompt', 'dshBots', 'agentPresets'],
          apply(injected: Context) {
            owner = injected;
          },
        })
        .await();
      if (!owner) throw new Error('Expected injected preset owner context');

      const presetScope = createScope(owner, presetKey);
      await presetScope.ctx.plugin(botContext, { botId }).await();

      const botSessionId = SessionId(`preset-bot-${randomUUID()}`);
      boundMainId = botSessionId;
      botHandle = await owner.agents.create({
        sessionId: botSessionId,
        meta: { cwd: resolve(root) },
        agentOptions: { provider: 'glm-myself', model: 'glm-5.3-flash' },
        setup(agentCtx) {
          const agentScope = scopeOf(agentCtx);
          if (!agentScope) throw new Error('Production Agent has no scope');
          bindScopeParent(agentScope, presetKey);
        },
      });
      const botAgent = botHandle.agent;

      // Verify bot-context actually prepared the real Bot Agent via agent/created.
      expect(botContext.getBotBinding(botAgent)).toEqual({ botId, botCreatedAt: bot.createdAt });

      ctx.provide('sessionController', {
        resolveAgent: vi.fn(async () => ({ agent: botAgent })),
      } as unknown as Context['sessionController']);
      vi.spyOn(ctx.sessions, 'flush').mockResolvedValue(true);

      // 1) Real Bot Agent onboarding hits GLM 429/1113: 0 automatic retries, QUOTA recorded, retryable: true.
      const request = { botId, operationId, sessionId: botAgent.id };
      await onboarding.dispatch(request);
      await botAgent.whenIdle();
      await vi.waitFor(async () => {
        expect((await onboarding?.status(botId))?.state).toBe('failed');
      }, { timeout: 5000 });
      expect(await onboarding.status(botId)).toMatchObject({
        state: 'failed',
        reason: 'quota-exhausted',
        retryable: true,
      });
      expect(adapterCalls).toBe(1);
      expect(retryCalls).toBe(0);
      const firstEnd = botAgent.session.snapshotEvents().findLast((e) => e.type === 'turn/end');
      if (firstEnd?.type === 'turn/end' && firstEnd.data.reason.kind === 'error') {
        expect(firstEnd.data.reason.error.code).toBe(QUOTA_EXCEEDED_CODE);
        expect(firstEnd.data.reason.error.status).toBe(429);
      } else {
        throw new Error('Expected QUOTA turn/end on real bot-context agent');
      }

      // 2) Manual retry hitting 401 AUTH with misleading balance text stays AUTH (not QUOTA) and does 0 auto-retries.
      currentStream = () =>
        failingStream(new LlmError('Invalid API key; 余额不足或无可用资源包，请充值', 'AUTH', { status: 401 }));
      await onboarding.dispatch(request, true);
      await botAgent.whenIdle();
      await vi.waitFor(async () => {
        expect((await onboarding?.status(botId))?.reason).toBe('auth-failed');
      }, { timeout: 5000 });
      expect(adapterCalls).toBe(2);
      expect(retryCalls).toBe(0);
      const authEnd = botAgent.session.snapshotEvents().findLast((e) => e.type === 'turn/end');
      if (authEnd?.type === 'turn/end' && authEnd.data.reason.kind === 'error') {
        expect(authEnd.data.reason.error.code).toBe('AUTH');
        expect(authEnd.data.reason.error.status).toBe(401);
      } else {
        throw new Error('Expected AUTH turn/end on real bot-context agent');
      }

      // 3) Manual retry hitting plain transient 429 passes agent/request-error through next() to root retry handler.
      let transientAttempts = 0;
      currentStream = () => {
        transientAttempts++;
        if (transientAttempts === 1) {
          return failingStream(new LlmError('Too Many Requests', 'RATE_LIMIT', { status: 429 }));
        }
        return textReply('真实预设链路瞬时限流重试成功。');
      };
      await onboarding.dispatch(request, true);
      await botAgent.whenIdle();
      await vi.waitFor(async () => {
        expect((await onboarding?.status(botId))?.state).toBe('completed');
      }, { timeout: 5000 });
      expect(adapterCalls).toBe(4);
      expect(retryCalls).toBe(1);

      // 4) Sibling non-Bot plain Agent (not bound to presetKey) is NOT intercepted by bot-context's model-failure guard.
      let plainAttempts = 0;
      currentStream = () => {
        plainAttempts++;
        if (plainAttempts === 1) {
          return failingStream(
            new LlmError('HTTP 429, code 1113: 余额不足或无可用资源包，请充值', 'RATE_LIMIT', { status: 429 }),
          );
        }
        return textReply('普通会话未被 Bot 守卫拦截。');
      };
      plainHandle = await owner.agents.create({
        sessionId: SessionId(`plain-${randomUUID()}`),
        meta: { cwd: resolve(root) },
        agentOptions: { provider: 'glm-myself', model: 'glm-5.3-flash' },
      });
      expect(botContext.getBotBinding(plainHandle.agent)).toBeUndefined();
      plainHandle.agent.followup(
        createUserMessage({ content: [{ type: 'text', text: '普通会话请求' }], source: { kind: 'user' } }),
      );
      await plainHandle.agent.whenIdle();
      expect(plainAttempts).toBe(2);
      expect(retryCalls).toBe(2);
    } finally {
      await onboarding?.close();
      await plainHandle?.dispose();
      await botHandle?.dispose();
      releaseAdapter?.();
      releaseRetry?.();
      await ctx.fiber.dispose();
      await rm(root, { recursive: true, force: true });
    }
  });
});
