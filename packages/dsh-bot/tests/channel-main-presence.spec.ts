import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { expect, it, vi } from 'vitest';
import { currentSetup, ensureMainVisible } from '../lib/host/main-presence.js';

const input = () =>
  createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'a native prompt' }] });

async function fixture(run: (f: ReturnType<typeof runtime>) => Promise<void>) {
  const f = runtime();
  try {
    await run(f);
  } finally {
    await f.ctx.fiber.dispose();
  }
}

function runtime() {
  const ctx = new Context();
  const events: { type: string }[] = [];
  const inbox: { nextTurn: UserMessage[]; nextStep: UserMessage[] } = { nextTurn: [], nextStep: [] };
  const signal = new AbortController().signal;
  let marker: UserMessage | undefined;
  const followup = vi.fn((m: UserMessage) => {
    marker = m;
  });
  const whenIdle = vi.fn(async () => {
    if (marker) events.push({ type: 'turn/start' });
  });
  const agent = {
    ctx,
    session: { snapshotEvents: () => events },
    status: 'idle',
    inbox,
    followup,
    whenIdle,
  } as unknown as Agent;
  const step = (extras: UserMessage[] = [], reject = false) => {
    if (!marker) throw Error('missing marker');
    const messages = [marker, ...extras];
    return ctx.waterfall('agent/pre-step', { agent, turn: 1, step: 1, signal, messages }, async () =>
      reject ? { kind: 'reject' as const } : { kind: 'enter' as const, messages }
    );
  };
  const request = (subject = agent, turn = 1) =>
    ctx.waterfall('agent/request', { agent: subject, turn, step: 1, signal }, async () => ({
      provider: 'fixture',
      model: 'test',
    }));
  return { ctx, events, agent, step, request, whenIdle, followup, inbox };
}

it('performs one empty turn, blocks inference only for that turn, and releases both hooks', () =>
  fixture(async (f) => {
    f.whenIdle
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        const notice = f.followup.mock.calls[0]?.[0];
        if (!notice) throw Error('missing setup');
        expect(currentSetup(f.agent, structuredClone(notice))).toBe(true);
        expect(currentSetup({ ...f.agent } as Agent, notice)).toBe(false);
        expect(currentSetup(f.agent, { ...notice, content: input().content })).toBe(false);
        expect(currentSetup(f.agent, { ...notice, id: input().id })).toBe(false);
        expect(await f.step()).toEqual({ kind: 'enter', messages: [] });
        await expect(f.request()).rejects.toThrow();
        expect(await f.request({ ...f.agent } as Agent)).toHaveProperty('model', 'test');
        expect(await f.request(f.agent, 2)).toHaveProperty('model', 'test');
        f.events.push({ type: 'turn/start' });
      });
    const check = vi.fn();
    expect(await ensureMainVisible(f.agent, check, 'channel')).toBe(true);
    expect(f.followup.mock.calls.some(([m]) => currentSetup(f.agent, m))).toBe(false);
    expect(await ensureMainVisible(f.agent, check, 'channel')).toBe(false);
    expect(f.followup).toHaveBeenCalledTimes(1);
    expect(await f.request()).toHaveProperty('model', 'test');
    expect(await f.step()).toMatchObject({ messages: [{ source: { kind: 'dsh-bot-channel-setup' } }] });
  }));

it('preserves simultaneous native input and the decision of other pre-step guards', () =>
  fixture(async (f) => {
    f.whenIdle
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        const user = input();
        expect(await f.step([user])).toEqual({ kind: 'enter', messages: [user] });
        expect(await f.step([], true)).toEqual({ kind: 'reject' });
        expect(await f.request()).toHaveProperty('model', 'test');
        f.events.push({ type: 'turn/start' });
      });
    expect(await ensureMainVisible(f.agent, () => {}, 'create')).toBe(true);
  }));

it('does not wake an agent with pending work or after the binding is revoked', () =>
  fixture(async (f) => {
    for (const target of [f.inbox.nextTurn, f.inbox.nextStep]) {
      const native = input();
      target.push(native);
      await expect(ensureMainVisible(f.agent, () => {}, 'create')).rejects.toThrow();
      expect(target.pop()).toBe(native);
    }
    const check = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw Error('revoked');
      });
    await expect(ensureMainVisible(f.agent, check, 'channel')).rejects.toThrow('revoked');
    expect(f.followup).not.toHaveBeenCalled();
    expect(await f.request()).toHaveProperty('model', 'test');
  }));

it('distinguishes sidebar initialization from a channel and runs it once even when opens overlap', () =>
  fixture(async (f) => {
    const check = vi.fn();
    f.whenIdle
      .mockImplementationOnce(async () => {})
      .mockImplementationOnce(async () => {
        const notice = f.followup.mock.calls[0]?.[0];
        if (!notice) throw Error('missing setup');
        expect(notice.source).toMatchObject({ kind: 'dsh-bot-main-setup', summary: 'Bot' });
        expect(currentSetup(f.agent, notice)).toBe(true);
        f.whenIdle.mockImplementationOnce(async () => {});
        await expect(ensureMainVisible(f.agent, check, 'channel')).rejects.toThrow();
        expect(await f.step()).toEqual({ kind: 'enter', messages: [] });
        await expect(f.request()).rejects.toThrow();
        f.events.push({ type: 'turn/start' });
      });
    expect(await ensureMainVisible(f.agent, check, 'create')).toBe(true);
    expect(await ensureMainVisible(f.agent, check, 'create')).toBe(false);
    expect(f.followup).toHaveBeenCalledTimes(1);
    expect(await f.request()).toHaveProperty('model', 'test');
  }));
