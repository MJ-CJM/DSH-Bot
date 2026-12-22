/**
 * Isolated os.tmpdir() regressions for Onboarding userWon vs settle atomic write ordering.
 * Imports directly from `../src/...` with zero `.dsh-dev/`, `../lib/`, or network access.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type StreamChunk } from '@deepseek-ai/dsh-llm';
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope';
import Storage from '@deepseek-ai/dsh-storage';
import * as storageDomain from '@deepseek-ai/dsh-storage-domain';
import * as storageJson from '@deepseek-ai/dsh-storage-json';
import { describe, expect, it, vi } from 'vitest';
import { Onboarding, onboardingDomain } from '../src/host/onboarding/coordinator.js';
import { protectModelFailure } from '../src/host/onboarding/model-failure-guard.js';
import { Config } from '../src/host/registry-config.js';
import { classifyModelFailure, isQuotaOrBalanceExhaustedFailure } from '../src/shared/model-failure.js';
import { botCreateSchema, botSchema } from '../src/shared/schema.js';

function deferred<T = void>() {
  let resolvePromise!: (value: T | PromiseLike<T>) => void;
  let rejectPromise!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolvePromise = res;
    rejectPromise = rej;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

async function withIsolatedOnboarding(
  run: (f: {
    ctx: Context;
    service: Onboarding;
    table: ReturnType<storageDomain.Domain<typeof onboardingDomain>['table']>;
    operationId: string;
    events: Array<{ type: string; data: unknown }>;
    emitEvent: (event: { type: string; data: unknown }) => void;
    agent: Agent;
    flushSpy: ReturnType<typeof vi.fn>;
    invalidateSpy: ReturnType<typeof vi.fn>;
    eventListeners: Set<(session: unknown, event: { type: string; data: unknown }) => void>;
    claimedListeners: Set<(payload: { message: unknown; turn: number }) => void>;
  }) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-bot-onb-race-'));
  const ctx = new Context();
  const idle = deferred<void>();
  let service: Onboarding | undefined;
  try {
    await ctx.plugin(Storage).await();
    await ctx.plugin(storageJson, { root: resolve(root) }).await();
    await ctx.plugin(storageDomain, { backend: 'json' }).await();

    const operationId = randomUUID();
    const bot = botSchema.parse({
      ...botCreateSchema.parse({ id: 'alpha', name: 'Alpha' }),
      createdAt: 10,
      updatedAt: 10,
      schemaVersion: 1,
      onboarding: { operationId, language: 'zh', policyVersion: 1, inputDigest: 'a'.repeat(64) },
    });

    const events: Array<{ type: string; data: unknown }> = [];
    const listeners = new Set<(session: unknown, event: { type: string; data: unknown }) => void>();
    const claimedListeners = new Set<(payload: { message: unknown; turn: number }) => void>();
    const emitEvent = (event: { type: string; data: unknown }) => {
      events.push(event);
      for (const listener of listeners) listener(agent.session, event);
    };

    const agent = {
      id: 'main',
      status: 'idle',
      ctx: {
        on(name: string, fn: (...args: unknown[]) => void) {
          if (name === 'session/event') {
            const listener = fn as (session: unknown, event: { type: string; data: unknown }) => void;
            listeners.add(listener);
            return () => listeners.delete(listener);
          }
          if (name === 'agent/inbox/claimed') {
            const listener = fn as (payload: { message: unknown; turn: number }) => void;
            claimedListeners.add(listener);
            return () => claimedListeners.delete(listener);
          }
          return () => {};
        },
      },
      session: { id: 'main', header: {}, snapshotEvents: () => events },
      inbox: { nextTurn: [], nextStep: [], remove: vi.fn() },
      followup: vi.fn(),
      whenIdle: () => idle.promise,
      cancel: vi.fn(),
    } as unknown as Agent;

    const flushSpy = vi.fn(async () => true);
    ctx.provide('sessions', { flush: flushSpy } as unknown as Context['sessions']);
    ctx.provide('sessionController', {
      resolveAgent: vi.fn(async () => ({ agent })),
    } as unknown as Context['sessionController']);

    const invalidateSpy = vi.fn();
    const registry = {
      config: Config({}),
      get: async () => structuredClone(bot),
      invalidate: invalidateSpy,
      personaSnapshot: () => bot.persona,
      onboardingSnapshot: () => bot,
      mainSessions: { boundSessionId: () => 'main' },
    };

    service = new Onboarding(ctx, registry as unknown as ConstructorParameters<typeof Onboarding>[1]);
    await service.start();
    const domain = ctx.storageDomain.get(onboardingDomain.name) as storageDomain.Domain<typeof onboardingDomain> | undefined;
    assert.ok(domain);
    const table = domain.table('receipts');

    await run({
      ctx, service, table, operationId, events, emitEvent, agent, flushSpy, invalidateSpy,
      eventListeners: listeners, claimedListeners,
    });
  } finally {
    idle.resolve();
    await service?.close();
    await ctx.fiber.dispose();
    await rm(root, { recursive: true, force: true });
  }
}

async function readPersistedReceipt(ctx: Context, id: string) {
  const domain = await ctx.storageDomain.open(onboardingDomain);
  try {
    return domain.table('receipts').get(id);
  } finally {
    await domain.close();
  }
}

describe('Onboarding userWon vs settle atomic write ordering', () => {
  it('never lets settle overwrite a queued userWon skipped receipt on normal completion', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      const secondFlush = deferred<boolean>();
      f.flushSpy.mockResolvedValueOnce(true).mockImplementationOnce(() => secondFlush.promise);

      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      const sent = f.table.get(id)?.input;
      assert.ok(sent);

      // Deterministically force BOTH updates to overlap:
      // 1) userWon enters update() first and pauses before committing;
      // 2) settle enters update() while persisted state is STILL 'submitted';
      // 3) userWon commits 'skipped' first, then settle's atomic updater observes 'skipped' and preserves it.
      const rawUpdate = f.table.update.bind(f.table);
      const settleEnteredUpdate = deferred<void>();
      const userWonCommitted = deferred<void>();
      let callCount = 0;
      let stateSeenWhenSettleEntered: string | undefined;
      const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
        const call = ++callCount;
        if (call === 1) {
          await settleEnteredUpdate.promise;
          const result = await rawUpdate(key, updater);
          userWonCommitted.resolve();
          return result;
        }
        stateSeenWhenSettleEntered = f.table.get(id)?.state;
        settleEnteredUpdate.resolve();
        await userWonCommitted.promise;
        return rawUpdate(key, updater);
      });

      try {
        f.emitEvent({ type: 'turn/start', data: { turn: 1 } });
        f.emitEvent({ type: 'user/message', data: sent });
        f.emitEvent({ type: 'assistant/message', data: { message: { id: 'a1', content: [{ type: 'text', text: 'hello' }] } } });
        f.emitEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });

        // User wins while settle is still blocked on flush; userWon's update pauses on settleEnteredUpdate.
        f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
        expect(f.table.get(id)?.state).toBe('submitted');

        // Release settle's flush so settle enters table.update while state is still 'submitted'.
        secondFlush.resolve(true);

        await vi.waitFor(() => {
          expect(updateSpy).toHaveBeenCalledTimes(2);
        }, { timeout: 3000 });
        expect(stateSeenWhenSettleEntered).toBe('submitted');
        await f.service.close();
        const persisted = await readPersistedReceipt(f.ctx, id);
        expect(persisted).toMatchObject({ state: 'skipped', reason: 'user-first' });
        expect(persisted?.turn).toBeUndefined();
        expect(persisted?.assistantId).toBeUndefined();
      } finally {
        settleEnteredUpdate.resolve();
        userWonCommitted.resolve();
        updateSpy.mockRestore();
      }
    }));

  it('never lets settle catch path overwrite skipped with uncertain/settlement-unconfirmed', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      const secondFlushEntered = deferred<void>();
      const secondFlush = deferred<boolean>();
      f.flushSpy.mockResolvedValueOnce(true).mockImplementationOnce(() => {
        secondFlushEntered.resolve();
        return secondFlush.promise;
      });

      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      const sent = f.table.get(id)?.input;
      assert.ok(sent);

      const rawUpdate = f.table.update.bind(f.table);
      const catchEnteredUpdate = deferred<void>();
      const userWonCommitted = deferred<void>();
      let callCount = 0;
      let stateSeenWhenCatchEntered: string | undefined;
      const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
        const call = ++callCount;
        if (call === 1) {
          await catchEnteredUpdate.promise;
          const result = await rawUpdate(key, updater);
          userWonCommitted.resolve();
          return result;
        }
        stateSeenWhenCatchEntered = f.table.get(id)?.state;
        catchEnteredUpdate.resolve();
        await userWonCommitted.promise;
        return rawUpdate(key, updater);
      });
      try {
        f.emitEvent({ type: 'turn/start', data: { turn: 1 } });
        f.emitEvent({ type: 'user/message', data: sent });
        f.emitEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } });

        // Wait until settle() is deterministically past the early-return guard and blocked inside flush().
        await secondFlushEntered.promise;
        expect(f.flushSpy).toHaveBeenCalledTimes(2);

        // User wins while settle is blocked on flush; then flush fails and settle enters catch {}.
        f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
        expect(f.table.get(id)?.state).toBe('submitted');
        secondFlush.resolve(false);

        await vi.waitFor(() => {
          expect(updateSpy).toHaveBeenCalledTimes(2);
        }, { timeout: 3000 });
        expect(stateSeenWhenCatchEntered).toBe('submitted');
        await f.service.close();
        expect(f.flushSpy).toHaveBeenCalledTimes(2);
        expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'skipped', reason: 'user-first' });
      } finally {
        secondFlushEntered.resolve();
        secondFlush.resolve(false);
        catchEnteredUpdate.resolve();
        userWonCommitted.resolve();
        updateSpy.mockRestore();
      }
    }));

  it('never lets a stale queued userWon overwrite an already completed receipt', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      const secondFlush = deferred<boolean>();
      f.flushSpy.mockResolvedValueOnce(true).mockImplementationOnce(() => secondFlush.promise);

      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      const sent = f.table.get(id)?.input;
      assert.ok(sent);

      // Delay userWon's update until AFTER settle commits 'completed' to storage.
      const rawUpdate = f.table.update.bind(f.table);
      const userWonDelay = deferred<void>();
      const userWonDone = deferred<void>();
      let delayedFirstUpdate = false;
      const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
        if (!delayedFirstUpdate) {
          delayedFirstUpdate = true;
          await userWonDelay.promise;
          try {
            return await rawUpdate(key, updater);
          } finally {
            userWonDone.resolve();
          }
        }
        return rawUpdate(key, updater);
      });

      try {
        // userWon sees stale state === 'submitted' before settle finishes, and queues its update behind userWonDelay.
        f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
        expect(f.table.get(id)?.state).toBe('submitted');

        // Meanwhile settle finishes and writes 'completed' first!
        f.emitEvent({ type: 'turn/start', data: { turn: 1 } });
        f.emitEvent({ type: 'user/message', data: sent });
        f.emitEvent({ type: 'assistant/message', data: { message: { id: 'a1', content: [{ type: 'text', text: 'Welcome!' }] } } });
        f.emitEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
        secondFlush.resolve(true);

        await vi.waitFor(() => {
          expect(f.table.get(id)?.state).toBe('completed');
        }, { timeout: 3000 });

        // Now let the stale queued userWon update execute: it must see current.state === 'completed' and leave it intact!
        userWonDelay.resolve();
        await userWonDone.promise;
        await f.service.close();
        expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'completed', assistantId: 'a1' });
      } finally {
        updateSpy.mockRestore();
      }
    }));

  it('still allows userWon to preempt a retryable failed receipt', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      const draft = createUserMessage({
        content: [{ type: 'text', text: 'welcome' }],
        source: {
          kind: 'dsh-bot-onboarding',
          botId: 'alpha',
          botCreatedAt: 10,
          operationId: f.operationId,
          sessionId: 'main',
          inputId: 'x',
          context: { form: 'notice', summary: 'Introduction' },
        },
      });
      const input = { ...draft, source: { ...draft.source, inputId: draft.id } };
      await f.table.put(id, {
        botId: 'alpha',
        botCreatedAt: 10,
        operationId: f.operationId,
        sessionId: 'main',
        state: 'failed',
        reason: 'quota-exhausted',
        updatedAt: 1,
        input,
      });

      f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
      await vi.waitFor(async () => {
        expect((await f.service.status('alpha')).state).toBe('skipped');
      }, { timeout: 3000 });
      expect(await f.service.status('alpha')).toMatchObject({ state: 'skipped', reason: 'user-first', retryable: false });
    }));

  it('drains in-flight userWon writes before close() shuts down the domain, and ignores late userWon calls after close()', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      const draft = createUserMessage({
        content: [{ type: 'text', text: 'welcome' }],
        source: {
          kind: 'dsh-bot-onboarding',
          botId: 'alpha',
          botCreatedAt: 10,
          operationId: f.operationId,
          sessionId: 'main',
          inputId: 'x',
          context: { form: 'notice', summary: 'Introduction' },
        },
      });
      const input = { ...draft, source: { ...draft.source, inputId: draft.id } };
      await f.table.put(id, {
        botId: 'alpha',
        botCreatedAt: 10,
        operationId: f.operationId,
        sessionId: 'main',
        state: 'failed',
        reason: 'quota-exhausted',
        updatedAt: 1,
        input,
      });

      const rawUpdate = f.table.update.bind(f.table);
      const gate = deferred<void>();
      let entered = false;
      const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
        if (!entered) {
          entered = true;
          await gate.promise;
        }
        return rawUpdate(key, updater);
      });

      try {
        f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
        let closed = false;
        const closing = f.service.close().then(() => {
          closed = true;
        });

        // close() must wait for the in-flight userWon update instead of closing the domain early.
        await new Promise((resolveTimer) => setTimeout(resolveTimer, 20));
        expect(closed).toBe(false);

        gate.resolve();
        await closing;
        expect(closed).toBe(true);

        // Durable write succeeded before domain shutdown, and late userWon after close() does not throw.
        expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'skipped', reason: 'user-first' });
        expect(() => f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 })).not.toThrow();
      } finally {
        updateSpy.mockRestore();
      }
    }));

  it('never emits an unhandledRejection when settle catch recovery write also fails', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      const secondFlush = deferred<boolean>();
      f.flushSpy.mockResolvedValueOnce(true).mockImplementationOnce(() => secondFlush.promise);

      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      const sent = f.table.get(id)?.input;
      assert.ok(sent);

      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => {
        rejections.push(reason);
      };
      process.on('unhandledRejection', onRejection);
      const recoveryAttempted = deferred<void>();
      const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async () => {
        recoveryAttempted.resolve();
        throw new Error('disk full');
      });
      try {
        f.emitEvent({ type: 'turn/start', data: { turn: 1 } });
        f.emitEvent({ type: 'user/message', data: sent });
        f.emitEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } });
        secondFlush.resolve(false);

        // Wait for settle's catch recovery write to actually execute & reject BEFORE close() runs
        // (so close()'s Promise.allSettled cannot mask an unhandledRejection from background settle()).
        await recoveryAttempted.promise;
        await new Promise((resolveTimer) => setTimeout(resolveTimer, 20));
        expect(updateSpy).toHaveBeenCalledTimes(1);
        expect(rejections).toEqual([]);

        await f.service.close();
        expect(rejections).toEqual([]);
      } finally {
        recoveryAttempted.resolve();
        updateSpy.mockRestore();
        process.off('unhandledRejection', onRejection);
      }
    }));

  it('does not block settle() or close() on a long-running user turn after userWon preempts before welcome persists, and never cancels the user turn', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      expect(f.flushSpy).toHaveBeenCalledTimes(1);

      // User preempts BEFORE the welcome is ever persisted as a user/message event;
      // agent.whenIdle() remains unresolved for the entire duration of the user's turn.
      f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
      await vi.waitFor(async () => {
        expect((await f.service.status('alpha')).state).toBe('skipped');
      }, { timeout: 3000 });

      const closeOutcome = await Promise.race([
        f.service.close().then(() => 'closed' as const),
        new Promise<'timed-out'>((resolveTimer) => setTimeout(() => resolveTimer('timed-out'), 300)),
      ]);
      expect(closeOutcome).toBe('closed');
      expect(f.agent.cancel).not.toHaveBeenCalled();
      expect(f.flushSpy).toHaveBeenCalledTimes(1);
      expect(f.eventListeners.size).toBe(0);
      expect(f.claimedListeners.size).toBe(0);
      expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'skipped', reason: 'user-first' });
    }));

  it('never overwrites an already-committed completed receipt with uncertain when registry.invalidate() throws after settlement', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      const sent = f.table.get(id)?.input;
      assert.ok(sent);

      const invalidatesBefore = f.invalidateSpy.mock.calls.length;
      const invalidateThrew = deferred<void>();
      f.invalidateSpy.mockImplementationOnce(() => {
        invalidateThrew.resolve();
        throw new Error('invalidate exploded');
      });

      f.emitEvent({ type: 'turn/start', data: { turn: 1 } });
      f.emitEvent({ type: 'user/message', data: sent });
      f.emitEvent({ type: 'assistant/message', data: { message: { id: 'a1', content: [{ type: 'text', text: 'Welcome!' }] } } });
      f.emitEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });

      // Wait for settle() to actually invoke (and throw from) registry.invalidate() BEFORE close() sets stopped=true.
      await invalidateThrew.promise;
      await vi.waitFor(() => {
        expect(f.eventListeners.size).toBe(0);
        expect(f.claimedListeners.size).toBe(0);
      }, { timeout: 3000 });
      expect(f.invalidateSpy).toHaveBeenCalledTimes(invalidatesBefore + 1);
      expect(f.table.get(id)).toMatchObject({ state: 'completed', assistantId: 'a1', turn: 1 });

      await f.service.close();
      expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'completed', assistantId: 'a1', turn: 1 });
    }));

  it('recovers and releases settle without hanging on whenIdle when userWon table.update transiently rejects', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });

      const rawUpdate = f.table.update.bind(f.table);
      const firstRejected = deferred<void>();
      let calls = 0;
      const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
        calls += 1;
        if (calls === 1) {
          firstRejected.resolve();
          throw new Error('transient disk error');
        }
        return rawUpdate(key, updater);
      });
      try {
        f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
        await firstRejected.promise;

        // Even BEFORE close(), settle must wake without waiting on whenIdle, retry skipped, and release listeners!
        await vi.waitFor(() => {
          expect(f.eventListeners.size).toBe(0);
          expect(f.claimedListeners.size).toBe(0);
        }, { timeout: 500 });
        expect(updateSpy).toHaveBeenCalledTimes(2);

        await f.service.close();
        expect(f.agent.cancel).not.toHaveBeenCalled();
        expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'skipped', reason: 'user-first' });
      } finally {
        firstRejected.resolve();
        updateSpy.mockRestore();
      }
    }));

  it('never overwrites submitted with uncertain when registry.invalidate() throws inside dispatch put("submitted")', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      // 1st invalidate is put('dispatching'); 2nd invalidate is put('submitted').
      f.invalidateSpy.mockImplementationOnce(() => {}).mockImplementationOnce(() => {
        throw new Error('ui invalidate boom');
      });

      const status = await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      expect(status).toMatchObject({ state: 'submitted' });
      expect(f.invalidateSpy).toHaveBeenCalledTimes(2);
      expect(f.table.get(id)?.state).toBe('submitted');

      // Complete normally afterwards to finish cleanly.
      const sent = f.table.get(id)?.input;
      assert.ok(sent);
      f.emitEvent({ type: 'turn/start', data: { turn: 1 } });
      f.emitEvent({ type: 'user/message', data: sent });
      f.emitEvent({ type: 'assistant/message', data: { message: { id: 'a2', content: [{ type: 'text', text: 'Hi!' }] } } });
      f.emitEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } });
      await f.service.close();
      expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'completed', assistantId: 'a2', turn: 1 });
    }));

  it('handles close() immediately during a gated userWon write and late userWon arriving after close() sets stopped=true', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });

      // Subcase A: close() called immediately while userWon's update is still gated (not waiting for skipped first).
      const rawUpdate = f.table.update.bind(f.table);
      const userWonGate = deferred<void>();
      const userWonEntered = deferred<void>();
      const updateSpy = vi.spyOn(f.table, 'update').mockImplementation(async (key, updater) => {
        userWonEntered.resolve();
        await userWonGate.promise;
        return rawUpdate(key, updater);
      });
      try {
        f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });
        await userWonEntered.promise;
        let closed = false;
        const closing = f.service.close().then(() => { closed = true; });
        await new Promise((resolveTimer) => setTimeout(resolveTimer, 20));
        expect(closed).toBe(false);
        expect(f.agent.cancel).not.toHaveBeenCalled();

        userWonGate.resolve();
        await closing;
        expect(closed).toBe(true);
        expect(f.eventListeners.size).toBe(0);
        expect(f.claimedListeners.size).toBe(0);
        expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'skipped', reason: 'user-first' });
      } finally {
        userWonEntered.resolve();
        userWonGate.resolve();
        updateSpy.mockRestore();
      }
    }));

  it('unblocks settle and persists skipped when userWon arrives in the window after close() sets stopped=true before op.task exits', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });

      // Start close() BEFORE userWon: stopped becomes true, op.task is still awaiting ended/whenIdle/relinquished.
      const closing = f.service.close();
      await Promise.resolve();

      // Now userWon arrives during shutdown while agent.whenIdle() stays pending!
      f.service.userWon(f.agent, { botId: 'alpha', botCreatedAt: 10 });

      const closeOutcome = await Promise.race([
        closing.then(() => 'closed' as const),
        new Promise<'timed-out'>((resolveTimer) => setTimeout(() => resolveTimer('timed-out'), 300)),
      ]);
      expect(closeOutcome).toBe('closed');
      expect(f.eventListeners.size).toBe(0);
      expect(f.claimedListeners.size).toBe(0);
      expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'skipped', reason: 'user-first' });
    }));

  it('isolates registry.invalidate() throwing during settle catch recovery write without unhandledRejection', async () =>
    withIsolatedOnboarding(async (f) => {
      const id = JSON.stringify(['alpha', 10]);
      f.flushSpy.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      await f.service.dispatch({ botId: 'alpha', operationId: f.operationId, sessionId: 'main' });
      const sent = f.table.get(id)?.input;
      assert.ok(sent);

      const rejections: unknown[] = [];
      const onRejection = (reason: unknown) => { rejections.push(reason); };
      process.on('unhandledRejection', onRejection);
      const invalidatesBefore = f.invalidateSpy.mock.calls.length;
      const recoveryInvalidate = deferred<void>();
      f.invalidateSpy.mockImplementationOnce(() => {
        recoveryInvalidate.resolve();
        throw new Error('recovery invalidate boom');
      });
      try {
        f.emitEvent({ type: 'turn/start', data: { turn: 1 } });
        f.emitEvent({ type: 'user/message', data: sent });
        f.emitEvent({ type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } });

        await recoveryInvalidate.promise;
        await vi.waitFor(() => {
          expect(f.eventListeners.size).toBe(0);
          expect(f.claimedListeners.size).toBe(0);
        }, { timeout: 3000 });
        await new Promise((resolveTimer) => setTimeout(resolveTimer, 20));
        expect(f.flushSpy).toHaveBeenCalledTimes(2);
        expect(f.invalidateSpy).toHaveBeenCalledTimes(invalidatesBefore + 1);
        expect(rejections).toEqual([]);
        expect(f.table.get(id)).toMatchObject({ state: 'uncertain', reason: 'settlement-unconfirmed' });

        await f.service.close();
        expect(await readPersistedReceipt(f.ctx, id)).toMatchObject({ state: 'uncertain', reason: 'settlement-unconfirmed' });
      } finally {
        recoveryInvalidate.resolve();
        process.off('unhandledRejection', onRejection);
      }
    }));
});

describe('protectModelFailure agent/request-error waterfall contract', () => {
  it('short-circuits quota and auth even under mode=always while preserving llm/stream offloadImages and delegating scoped recovery down the waterfall', async () => {
    // 1. IMAGE_OFFLOAD_REQUIRED (including padded code, HTTP 400/422, or misleading code 1113 / balance text) must never classify as invalid-request or quota.
    for (const offloadFailure of [
      { code: 'IMAGE_OFFLOAD_REQUIRED', status: 400, offloadImages: 2, message: 'Too many images in request' },
      { code: 'IMAGE_OFFLOAD_REQUIRED', status: 422, offloadImages: 1, message: 'Image limit exceeded; 余额不足' },
      { code: ' IMAGE_OFFLOAD_REQUIRED ', status: 400, offloadImages: 2, message: 'code 1113: 余额不足' },
      { code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 3, message: 'Offload oldest images before retrying' },
    ]) {
      expect(isQuotaOrBalanceExhaustedFailure(offloadFailure)).toBe(false);
      expect(classifyModelFailure(offloadFailure)).toEqual({
        kind: 'other',
        code: 'IMAGE_OFFLOAD_REQUIRED',
        autoRetryable: false,
        onboardingReason: 'model-request-failed',
      });
    }

    // 1b. Code trimming and extreme status/code combinations.
    expect(classifyModelFailure({ code: ' CONTEXT_WINDOW_EXCEEDED ', status: 400, message: '余额不足' })).toEqual({
      kind: 'context-window',
      code: 'CONTEXT_WINDOW_EXCEEDED',
      autoRetryable: false,
      onboardingReason: 'model-request-failed',
    });
    expect(classifyModelFailure({ code: ' AUTH ', status: 402, message: '余额不足' })).toEqual({
      kind: 'auth',
      code: 'AUTH',
      autoRetryable: false,
      onboardingReason: 'auth-failed',
    });
    expect(classifyModelFailure({ code: ' QUOTA ', status: 400, message: 'quota exhausted' })).toEqual({
      kind: 'quota',
      code: 'QUOTA',
      autoRetryable: false,
      onboardingReason: 'quota-exhausted',
    });
    // Definitive HTTP 400/422 client errors carrying code 1113 or misleading balance text stay invalid-request (not quota).
    for (const clientFailure of [
      { code: '1113', status: 400, message: '余额不足' },
      { code: '1113', status: 422, message: '无可用资源包' },
      { code: 'INVALID_REQUEST', status: 400, message: 'code 1113: 余额不足' },
    ]) {
      expect(isQuotaOrBalanceExhaustedFailure(clientFailure)).toBe(false);
      expect(classifyModelFailure(clientFailure).kind).toBe('invalid-request');
    }
    // HTTP 429 with code 1113 reclassifies cleanly to QUOTA.
    expect(classifyModelFailure({ code: '1113', status: 429, message: '余额不足' })).toEqual({
      kind: 'quota',
      code: 'QUOTA',
      autoRetryable: false,
      onboardingReason: 'quota-exhausted',
    });

    const ctx = new Context();
    try {
      // Root-level downstream recovery listeners (matching real Host plugin registration on root ctx).
      const imageOffloadCalls: string[] = [];
      const compactionCalls: string[] = [];
      let allowCompactionRecovery = true;
      const offImageOffload = ctx.on('agent/request-error', async (payload, next) => {
        if (payload.failure.code === 'IMAGE_OFFLOAD_REQUIRED' && payload.failure.offloadImages !== undefined) {
          imageOffloadCalls.push(`${payload.failure.code}:${payload.failure.status ?? 'none'}:${payload.failure.offloadImages}`);
          return { kind: 'retry' as const };
        }
        return next();
      });
      const offCompaction = ctx.on('agent/request-error', async (payload, next) => {
        if (payload.failure.code === 'CONTEXT_WINDOW_EXCEEDED' && allowCompactionRecovery) {
          compactionCalls.push(payload.failure.code);
          return { kind: 'retry' as const };
        }
        return next();
      });
      // Root retry listener mirroring native retry policy (normal checks retryableCodes; always retries any failure reaching it).
      const rootRetry = vi.fn(async (payload: { failure: { code: string }; retryPolicy?: { mode: string; retryableCodes?: string[] } }) => {
        const policy = payload.retryPolicy;
        if (!policy) return undefined;
        if (policy.mode === 'normal' && !(policy.retryableCodes ?? []).includes(payload.failure.code)) {
          return undefined;
        }
        return { kind: 'retry' as const };
      });
      const offRoot = ctx.on('agent/request-error', rootRetry as never);

      // Register protectModelFailure on a REAL @deepseek-ai/dsh-scope child agent scope (mirroring production agent.ctx)!
      const agent = { id: 'guard-agent' } as unknown as Agent;
      const agentScope = createScope(ctx, agent);
      (agent as { ctx: Context }).ctx = agentScope.ctx;
      const offGuard = protectModelFailure(agent);
      try {
        const alwaysPolicy = { mode: 'always' as const };
        const normalPolicy = { mode: 'normal' as const, retryableCodes: ['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE'] };
        const target = scopeTarget(agent, agent);
        const llmRuntime = {} as unknown as Context['llm'];

        const runStream = async (sessionId: string, sourceChunks: StreamChunk[]) => {
          const out: StreamChunk[] = [];
          const stream = ctx.waterfall(
            llmRuntime,
            'llm/stream',
            { sessionId } as never,
            async function* () {
              for (const chunk of sourceChunks) yield chunk;
            },
          );
          for await (const chunk of stream) out.push(chunk);
          return out;
        };

        // 2a. llm/stream preserves IMAGE_OFFLOAD_REQUIRED chunks & offloadImages untouched, reclassifies GLM 429+1113 to QUOTA
        // (dropping providerRetryAfterMs), and leaves other sessionId streams untouched.
        const offloadChunk: StreamChunk = {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: 'IMAGE_OFFLOAD_REQUIRED', status: 400, offloadImages: 2, message: 'code 1113: 余额不足' },
          },
        };
        const [preservedOffload] = await runStream('guard-agent', [offloadChunk]);
        expect(preservedOffload).toEqual(offloadChunk);

        const glmChunk: StreamChunk = {
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 5000, message: 'HTTP 429, code 1113: 余额不足或无可用资源包' },
          },
        };
        const [reclassifiedGlm] = await runStream('guard-agent', [glmChunk]);
        expect(reclassifiedGlm).toEqual({
          type: 'finish',
          reason: {
            kind: 'error',
            failure: { code: 'QUOTA', status: 429, message: 'HTTP 429, code 1113: 余额不足或无可用资源包' },
          },
        });

        const [otherSessionGlm] = await runStream('other-agent', [glmChunk]);
        expect(otherSessionGlm).toEqual(glmChunk);

        // 2b. Quota (including GLM HTTP 429 + code 1113) and Auth MUST still be short-circuited BEFORE any downstream listener, even under mode=always!
        for (const failure of [
          { code: 'QUOTA', status: 429, message: 'Insufficient balance' },
          { code: 'ACCOUNT_QUOTA', status: 402, message: 'Account quota exhausted' },
          { code: 'RATE_LIMIT', status: 429, message: 'HTTP 429, code 1113: 余额不足或无可用资源包，请充值' },
          { code: 'AUTH', status: 401, message: 'Invalid API key' },
          { code: 'INVALID_CREDENTIAL', status: 403, message: 'Forbidden' },
        ]) {
          const decision = await ctx.waterfall(
            target,
            'agent/request-error',
            { agent, turn: 1, step: 1, failure, retryPolicy: alwaysPolicy } as never,
            async () => undefined,
          );
          expect(decision, failure.code).toBeUndefined();
        }
        expect(rootRetry).not.toHaveBeenCalled();

        // 3. IMAGE_OFFLOAD_REQUIRED (with HTTP 400 and 422, carrying offloadImages from llm/stream) MUST reach downstream image-offload recovery
        // and return retry WITHOUT invoking rootRetry!
        for (const status of [400, 422]) {
          const decision = await ctx.waterfall(
            target,
            'agent/request-error',
            { agent, turn: 1, step: 1, failure: { code: 'IMAGE_OFFLOAD_REQUIRED', status, offloadImages: 2, message: 'Offload images' }, retryPolicy: normalPolicy } as never,
            async () => undefined,
          );
          expect(decision, `IMAGE_OFFLOAD_REQUIRED:${status}`).toEqual({ kind: 'retry' });
        }
        expect(imageOffloadCalls).toEqual(['IMAGE_OFFLOAD_REQUIRED:400:2', 'IMAGE_OFFLOAD_REQUIRED:422:2']);
        expect(rootRetry).not.toHaveBeenCalled();

        // 4. CONTEXT_WINDOW_EXCEEDED MUST reach downstream compaction recovery listeners and return retry WITHOUT invoking rootRetry!
        const ctxDecision = await ctx.waterfall(
          target,
          'agent/request-error',
          { agent, turn: 1, step: 1, failure: { code: 'CONTEXT_WINDOW_EXCEEDED', status: 400, message: 'Input exceeds context length' }, retryPolicy: normalPolicy } as never,
          async () => undefined,
        );
        expect(ctxDecision).toEqual({ kind: 'retry' });
        expect(compactionCalls).toEqual(['CONTEXT_WINDOW_EXCEEDED']);
        expect(rootRetry).not.toHaveBeenCalled();

        // 4b. When downstream recovery declines (next() falls through): IMAGE_OFFLOAD_REQUIRED without offloadImages and unrecovered CONTEXT_WINDOW_EXCEEDED
        // fall through to rootRetry, which returns undefined under normalPolicy (no blind retry).
        allowCompactionRecovery = false;
        const fallbackBefore = rootRetry.mock.calls.length;
        for (const declinedFailure of [
          { code: 'IMAGE_OFFLOAD_REQUIRED', status: 400, message: 'Missing offloadImages count' },
          { code: 'CONTEXT_WINDOW_EXCEEDED', status: 400, message: 'Compaction already exhausted' },
        ]) {
          const decision = await ctx.waterfall(
            target,
            'agent/request-error',
            { agent, turn: 1, step: 1, failure: declinedFailure, retryPolicy: normalPolicy } as never,
            async () => undefined,
          );
          expect(decision, `declined:${declinedFailure.code}`).toBeUndefined();
        }
        expect(rootRetry).toHaveBeenCalledTimes(fallbackBefore + 2);

        // 5. INVALID_REQUEST / HTTP 400 / 422 MUST NOT truncate downstream listeners, and under normal retry policy still terminate without retry!
        const invalidSeenBefore = rootRetry.mock.calls.length;
        for (const failure of [
          { code: 'INVALID_REQUEST', status: 400, message: 'Malformed tool schema' },
          { code: 'UNKNOWN', status: 422, message: 'Unprocessable entity' },
        ]) {
          const decision = await ctx.waterfall(
            target,
            'agent/request-error',
            { agent, turn: 1, step: 1, failure, retryPolicy: normalPolicy } as never,
            async () => undefined,
          );
          expect(decision, `${failure.code}:${failure.status}`).toBeUndefined();
        }
        expect(rootRetry).toHaveBeenCalledTimes(invalidSeenBefore + 2);

        // 6. Genuine transient errors pass through to retry policy and retry normally.
        const transientBefore = rootRetry.mock.calls.length;
        for (const failure of [
          { code: 'RATE_LIMIT', status: 429, message: 'Too Many Requests' },
          { code: 'SERVER', status: 500, message: 'Upstream failure' },
          { code: 'TIMEOUT', message: 'Request timed out' },
          { code: 'TRANSPORT', message: 'Socket reset' },
        ]) {
          const decision = await ctx.waterfall(
            target,
            'agent/request-error',
            { agent, turn: 1, step: 1, failure, retryPolicy: normalPolicy } as never,
            async () => undefined,
          );
          expect(decision, failure.code).toEqual({ kind: 'retry' });
        }
        expect(rootRetry).toHaveBeenCalledTimes(transientBefore + 4);
      } finally {
        offGuard();
        await agentScope.dispose();
        offRoot();
        offCompaction();
        offImageOffload();
      }
    } finally {
      await ctx.fiber.dispose();
    }
  });
});
