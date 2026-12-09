import { describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope';
import { SessionId } from '@deepseek-ai/dsh-session';
import { notMainRefusal, protectMainEntry } from '../src/host/main-entry.js';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };

const binding = Object.freeze({ botId: 'chief', botCreatedAt: 1 });
const typed = () => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello?' }] });
const from = (kind: string) => createUserMessage({ source: { kind } as UserMessage['source'], content: [{ type: 'text', text: 'work' }] });

// One entry per Bot (#92): typed input reaches a Bot only in its main conversation.
describe('Bot main conversation as the only entry', () => {
  async function fixture(mains: { boundSessionId(botId: string, createdAt: number): string | undefined; find(botId: string): Promise<{ sessionId: string } | undefined> } | undefined) {
    const ctx = new Context();
    ctx.provide('dshBots', { mainSessions: mains, botSnapshot: () => ({ name: '总管 Bot' }) } as unknown as Context['dshBots']);
    let owner!: Context;
    await ctx.plugin({ inject: ['dshBots'], apply(injected: Context) { owner = injected; } }).await();
    const agent = (id: string) => {
      const payload = { id, ctx, session: { id: SessionId(id), header: {} } };
      const subject = payload as unknown as Agent;
      payload.ctx = createScope(owner, subject).ctx;
      return subject;
    };
    const send = async (subject: Agent, messages: UserMessage[], turn = 1) => {
      const signal = new AbortController().signal;
      await ctx.waterfall(scopeTarget(subject, subject), 'agent/pre-step', { agent: subject, messages, turn, step: 1, signal },
        async () => ({ kind: 'enter' as const, messages }));
      return ctx.waterfall(scopeTarget(subject, subject), 'agent/request', { agent: subject, turn, step: 1, signal },
        async () => ({ provider: 'seed', model: 'seed' }));
    };
    return { ctx, agent, send };
  }

  it('lets the main conversation through and refuses typed input elsewhere with a bilingual pointer', async () => {
    const find = vi.fn(async () => ({ sessionId: 'main' }));
    const f = await fixture({ boundSessionId: () => 'main', find });
    try {
      const main = f.agent('main'), side = f.agent('side');
      protectMainEntry(f.ctx, main, binding); const release = protectMainEntry(f.ctx, side, binding);
      await expect(f.send(main, [typed()])).resolves.toEqual({ provider: 'seed', model: 'seed' });
      await expect(f.send(side, [typed()])).rejects.toThrow(notMainRefusal('总管 Bot'));
      expect(notMainRefusal('总管 Bot')).toContain(zh.ui['chat.notMainRefusal'].replace(/\{name\}/g, '总管 Bot'));
      expect(notMainRefusal('总管 Bot')).toContain(en.ui['chat.notMainRefusal'].replace(/\{name\}/g, '总管 Bot'));
      // Teammate messages and proactive runs carry their own sources and are not the person's entry.
      await expect(f.send(side, [from('dsh-bot-message')], 2)).resolves.toBeTruthy();
      await expect(f.send(side, [from('dsh-bot-proactive-ci')], 3)).resolves.toBeTruthy();
      // A later step without typed input in the same conversation is not refused either.
      await expect(f.send(side, [], 4)).resolves.toBeTruthy();
      expect(find).not.toHaveBeenCalled();
      release();
      await expect(f.send(side, [typed()], 5)).resolves.toBeTruthy();
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('adopts the current conversation when the Bot has no main conversation yet', async () => {
    let bound: string | undefined;
    const find = vi.fn(async () => { bound = 'first'; return { sessionId: 'first' }; });
    const f = await fixture({ boundSessionId: () => bound, find });
    try {
      const first = f.agent('first'), second = f.agent('second');
      protectMainEntry(f.ctx, first, binding); protectMainEntry(f.ctx, second, binding);
      await expect(f.send(first, [typed()])).resolves.toBeTruthy();
      expect(find).toHaveBeenCalledExactlyOnceWith('chief');
      await expect(f.send(second, [typed()])).rejects.toThrow(notMainRefusal('总管 Bot'));
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('does not lock a person out when no main conversation can be established', async () => {
    const none = await fixture({ boundSessionId: () => undefined, find: async () => undefined });
    const failing = await fixture({ boundSessionId: () => undefined, find: async () => { throw new Error('offline'); } });
    const missing = await fixture(undefined);
    try {
      for (const f of [none, failing, missing]) {
        const side = f.agent('side'); protectMainEntry(f.ctx, side, binding);
        await expect(f.send(side, [typed()])).resolves.toBeTruthy();
      }
    } finally { for (const f of [none, failing, missing]) await f.ctx.fiber.dispose(); }
  });
});
