import { describe, expect, it, vi } from 'vitest';
import { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm';
import { createScope, scopeTarget } from '@deepseek-ai/dsh-scope';
import { SessionId } from '@deepseek-ai/dsh-session';
import { mainRetryRefusal, mainUnavailableRefusal, notMainRefusal, protectMainEntry } from '../src/host/main-entry.js';
import en from '../locale/en.json' with { type: 'json' };
import zh from '../locale/zh.json' with { type: 'json' };

const binding = Object.freeze({ botId: 'chief', botCreatedAt: 1 });
const typed = () => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello?' }] });
const from = (kind: string) => createUserMessage({ source: { kind } as UserMessage['source'], content: [{ type: 'text', text: 'work' }] });

// One entry per Bot (#92): typed input reaches a Bot only in its main conversation.
describe('Bot main conversation as the only entry', () => {
  async function fixture(mains: { boundSessionId(botId: string, createdAt: number): string | undefined; find(botId: string): Promise<{ sessionId: string } | undefined> } | undefined,
    create: () => Promise<{ sessionId: string }> = async () => ({ sessionId: 'created' })) {
    const ctx = new Context();
    const openConversationExact = vi.fn(create);
    ctx.provide('dshBots', { mainSessions: mains, botSnapshot: () => ({ name: '总管 Bot' }), openConversationExact } as unknown as Context['dshBots']);
    let owner!: Context;
    await ctx.plugin({ inject: ['dshBots'], apply(injected: Context) { owner = injected; } }).await();
    const agent = (id: string) => {
      const payload = { id, ctx, session: { id: SessionId(id), header: {} } };
      const subject = payload as unknown as Agent;
      payload.ctx = createScope(owner, subject).ctx;
      return subject;
    };
    let entered: UserMessage[] | undefined;
    const send = async (subject: Agent, messages: UserMessage[], turn = 1) => {
      const signal = new AbortController().signal;
      const decision = await ctx.waterfall(scopeTarget(subject, subject), 'agent/pre-step', { agent: subject, messages, turn, step: 1, signal },
        async () => ({ kind: 'enter' as const, messages }));
      entered = decision.kind === 'enter' ? decision.messages : undefined;
      return ctx.waterfall(scopeTarget(subject, subject), 'agent/request', { agent: subject, turn, step: 1, signal },
        async () => ({ provider: 'seed', model: 'seed' }));
    };
    return { ctx, agent, send, openConversationExact, entered: () => entered };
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
      // Only the typed step outside the main conversation asked where the main conversation is.
      expect(find).toHaveBeenCalledTimes(1);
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

  it('does not lock a person out when the main conversation cannot be read', async () => {
    const failing = await fixture({ boundSessionId: () => undefined, find: async () => { throw new Error('offline'); } });
    const missing = await fixture(undefined);
    try {
      for (const f of [failing, missing]) {
        const side = f.agent('side'); protectMainEntry(f.ctx, side, binding);
        await expect(f.send(side, [typed()])).resolves.toBeTruthy();
      }
    } finally { for (const f of [failing, missing]) await f.ctx.fiber.dispose(); }
  });

  it('opens the main first when this conversation cannot become it, and keeps the message out (#92 review)', async () => {
    // A blank conversation older than the Bot is not a candidate, so find() returns none. Accepting its
    // first message would leave it there while the Bots page creates another main conversation.
    const f = await fixture({ boundSessionId: () => undefined, find: async () => undefined });
    try {
      const older = f.agent('older'); protectMainEntry(f.ctx, older, binding);
      await expect(f.send(older, [typed()])).rejects.toThrow(notMainRefusal('总管 Bot'));
      expect(f.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: 'chief', botCreatedAt: 1 });
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('points to recovery, not to a main conversation that no longer opens (#92 review)', async () => {
    const f = await fixture({ boundSessionId: () => 'deleted', find: async () => undefined });
    try {
      const side = f.agent('side'); protectMainEntry(f.ctx, side, binding);
      await expect(f.send(side, [typed()])).rejects.toThrow(mainUnavailableRefusal('总管 Bot'));
      expect(mainUnavailableRefusal('总管 Bot')).toContain(zh.ui['chat.mainUnavailableRefusal'].replace(/\{name\}/g, '总管 Bot'));
      expect(mainUnavailableRefusal('总管 Bot')).toContain(en.ui['chat.mainUnavailableRefusal'].replace(/\{name\}/g, '总管 Bot'));
      expect(f.openConversationExact).not.toHaveBeenCalled();
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('drops only the typed input from a step that also claimed queued work (#92 review)', async () => {
    const f = await fixture({ boundSessionId: () => 'main', find: async () => ({ sessionId: 'main' }) });
    try {
      const side = f.agent('side'); protectMainEntry(f.ctx, side, binding);
      const input = typed(), teammate = from('dsh-bot-message'), proactive = from('dsh-bot-proactive-ci');
      await expect(f.send(side, [input, teammate, proactive])).resolves.toEqual({ provider: 'seed', model: 'seed' });
      expect(f.entered()).toEqual([teammate, proactive]);
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('refuses typed input that came only with native context, such as an approval policy notice (#92 review)', async () => {
    const f = await fixture({ boundSessionId: () => 'main', find: async () => ({ sessionId: 'main' }) });
    try {
      const side = f.agent('side'); protectMainEntry(f.ctx, side, binding);
      await expect(f.send(side, [from('user-approval'), typed(), from('time-context')])).rejects.toThrow(notMainRefusal('总管 Bot'));
      // Real work in the same step still runs without the typed input; the context goes with it.
      const approval = from('user-approval'), teammate = from('dsh-bot-message');
      await expect(f.send(side, [approval, typed(), teammate], 2)).resolves.toBeTruthy();
      expect(f.entered()).toEqual([approval, teammate]);
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('asks to retry, not to proceed, when a main bound elsewhere cannot be read just now (#92 review)', async () => {
    const f = await fixture({ boundSessionId: () => 'main', find: async () => { throw new Error('storage busy'); } });
    try {
      const side = f.agent('side'); protectMainEntry(f.ctx, side, binding);
      await expect(f.send(side, [typed()])).rejects.toThrow(mainRetryRefusal('总管 Bot'));
      expect(mainRetryRefusal('总管 Bot')).toContain(zh.ui['chat.mainRetryRefusal'].replace(/\{name\}/g, '总管 Bot'));
      expect(mainRetryRefusal('总管 Bot')).toContain(en.ui['chat.mainRetryRefusal'].replace(/\{name\}/g, '总管 Bot'));
      expect(f.entered()).toBeDefined();
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('reads the binding again when find() bound a first main and then failed (#92 review)', async () => {
    // First binding: nothing was bound before the call, find() binds B, then saving its title fails.
    let bound: string | undefined;
    const f = await fixture({ boundSessionId: () => bound, find: async () => { bound = 'b'; throw new Error('title save failed'); } });
    try {
      const a = f.agent('a'); protectMainEntry(f.ctx, a, binding);
      await expect(f.send(a, [typed()])).rejects.toThrow(mainRetryRefusal('总管 Bot'));
      // When the failed call bound this very conversation, it is the main one.
      bound = undefined;
      const b = f.agent('b'); protectMainEntry(f.ctx, b, binding);
      await expect(f.send(b, [typed()], 2)).resolves.toBeTruthy();
    } finally { await f.ctx.fiber.dispose(); }
  });

  it('asks to retry when the main could not be created, instead of pointing to it (#92 review)', async () => {
    const f = await fixture({ boundSessionId: () => undefined, find: async () => undefined }, async () => { throw new Error('create failed'); });
    try {
      const older = f.agent('older'); protectMainEntry(f.ctx, older, binding);
      await expect(f.send(older, [typed()])).rejects.toThrow(mainRetryRefusal('总管 Bot'));
      expect(f.openConversationExact).toHaveBeenCalledOnce();
    } finally { await f.ctx.fiber.dispose(); }
  });
});
