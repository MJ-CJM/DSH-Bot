import type { Agent } from '@deepseek-ai/dsh-agent';
import type { MessageId } from '@deepseek-ai/dsh-llm';
import type { BotKey } from '../../shared/identity.js';
import type { DshBotRegistry } from '../registry.js';
import { protectModelFailure } from './model-failure-guard.js';
/** Agent-owned protection survives retained presets; a stopped service rejects old sources. */
export function protectOnboarding(agent: Agent, bot: BotKey, registry: DshBotRegistry) {
  return agent.ctx.effect(() => {
    let active = false;
    let welcomeId: MessageId | undefined;
    let superseded = false;
    let disposed = false;
    let rewaking = false;
    const modelFailure = protectModelFailure(agent);
    const pre = agent.ctx.on('agent/pre-step', async (payload, next) => {
      const messages = payload.messages.filter(m => m.source.kind === 'dsh-bot-onboarding');
      if (messages.length) {
        const service = registry.onboarding, [message] = messages;
        const state = message && service?.inputState(agent, bot, message);
        if (messages.length !== 1 || !message || !service || !state) {
          active = false; return { kind: 'reject' };
        }
        if (payload.messages.some(m => m.source.kind === 'user')) {
          active = false; service.userWon(agent, bot);
          const decision = await next();
          return decision.kind === 'enter' ? { ...decision, messages: decision.messages.filter(m => m.id !== message.id) } : decision;
        }
        welcomeId = message.id;
        const pendingStep = agent.inbox.nextStep.findLast(m => m.source.kind === 'user');
        const pending = pendingStep ?? agent.inbox.nextTurn.findLast(m => m.source.kind === 'user');
        if (pending) {
          active = false; superseded = true; service.userWon(agent, bot);
          agent.cancel({ kind: 'hook', reason: 'onboarding-user-priority' }, { keepInbox: true });
          if (agent.inbox.remove(pending.id)) agent.send(pending, pendingStep ? 'next-step' : 'next-turn', true);
          return { kind: 'reject' };
        }
        if (state === 'settled') { active = false; return { kind: 'reject' }; }
        active = true;
      } else if (payload.messages.some(m => m.source.kind === 'user')) { active = false; registry.onboarding?.userWon(agent, bot); }
      return next();
    }, { prepend: true });
    const guard = agent.ctx.tools.guard(() => active ? 'New Bot introduction is text-only; wait for the user task before using tools' : undefined);
    const request = agent.ctx.on('agent/request', async (_payload, next) => {
      const resolved = await next();
      return registry.onboarding?.requestConfig(agent, resolved, active) ?? resolved;
    }, { prepend: true });
    const inserted = agent.ctx.on('agent/inbox/inserted', ({ message }) => {
      if (active && !rewaking && message.source.kind === 'user') {
        superseded = true;
        const target = agent.inbox.nextStep.some(m => m.id === message.id) ? 'next-step' : 'next-turn';
        registry.onboarding?.userWon(agent, bot);
        agent.cancel({ kind: 'hook', reason: 'onboarding-user-priority' }, { keepInbox: true });
        // send() classifies wake-before-abort before emitting this insertion.
        // Re-submit the very same pending item after the cancellation to latch
        // its wake at driver convergence, suppressing this reentrant observer.
        if (agent.inbox.remove(message.id)) {
          rewaking = true;
          try { agent.send(message, target, true); } finally { rewaking = false; }
        }
      }
    });
    const end = agent.ctx.on('session/event', (_session, event) => {
      if (event.type !== 'turn/end') return;
      // If aborted before admission, DSH may put the claimed welcome back
      // ahead of the user. Drop only that exact input before the next turn.
      const staleId = superseded && welcomeId;
      active = false; superseded = false; welcomeId = undefined;
      // Session events cannot append another inbox event while publishing.
      if (staleId) queueMicrotask(() => {
        if (!disposed && agent.inbox.nextTurn.some(m => m.id === staleId && m.source.kind === 'dsh-bot-onboarding'))
          agent.inbox.remove(staleId);
      });
    });
    return () => { disposed = true; modelFailure(); pre(); guard(); request(); inserted(); end(); };
  }, 'dsh-bot: text-only onboarding');
}
