import { Context } from '@deepseek-ai/cordis';
import { expect, it, onTestFinished, vi } from 'vitest';
import { sessionStatusStore } from '../../src/client/session-status.js';

function context() {
  const ctx = new Context();
  onTestFinished(async () => { await ctx.fiber.dispose(); });
  return ctx;
}
const store = () => ({
  getSnapshot: () => new Map([['main', { running: true, pendingInteraction: true }]]),
  subscribe: vi.fn(() => () => {}),
});

it('reads the 0.2 observable and leaves a missing status source unavailable', () => {
  const ctx = context();
  expect(sessionStatusStore(ctx)).toBeUndefined();
  const legacy = store();
  ctx.provide('uiSession', { sessionStatus: legacy } as never);
  expect(sessionStatusStore(ctx)?.getSnapshot()).toEqual(legacy.getSnapshot());
});

it('reads the separate 0.3 service without dereferencing an uninjected child', () => {
  const ctx = context();
  const access = vi.fn(() => { throw new Error('unscoped status access'); });
  ctx.provide('uiSession', Object.defineProperty({}, 'sessionStatus', { get: access }) as never);
  const split = store();
  ctx.provide('uiSession.sessionStatus', split as never);
  expect(sessionStatusStore(ctx)?.getSnapshot().get('main')?.pendingInteraction).toBe(true);
  expect(access).not.toHaveBeenCalled();
});
