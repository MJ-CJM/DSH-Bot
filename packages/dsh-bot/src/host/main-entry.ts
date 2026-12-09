import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import en from '../../locale/en.json' with { type: 'json' };
import zh from '../../locale/zh.json' with { type: 'json' };
import type { BotBinding } from './data-flow/agent-binding.js';

/** Host errors carry no reader locale, so the refusal states both languages. */
export function notMainRefusal(name: string): string {
  const fill = (text: string) => text.replace(/\{name\}/g, () => name);
  return `${fill(zh.ui['chat.notMainRefusal'])}\n${fill(en.ui['chat.notMainRefusal'])}`;
}

/** One entry per Bot (#92). A person talks to a Bot only in its main conversation; the native mode
 * picker can still put another conversation in the Bot's mode. Only typed input (source `user`) is
 * refused there. Teammate messages, schedules and proactive runs use their own sources. A Bot
 * without a main conversation adopts the current one through the existing main-session migration. */
export function protectMainEntry(ctx: Context, agent: Agent, binding: BotBinding): () => void {
  let refused: { turn: number; step: number } | undefined;
  const isEntry = async () => {
    const mains = ctx.dshBots.mainSessions;
    if (!mains) return true;
    const bound = mains.boundSessionId(binding.botId, binding.botCreatedAt);
    if (bound) return bound === agent.session.id;
    try {
      const found = await mains.find(binding.botId);
      return !found || found.sessionId === agent.session.id;
    } catch {
      // No main can be established now, so there is no other entry to send the person to.
      ctx.logger.warn(`[dsh-bot] main conversation unavailable bot=${binding.botId}`);
      return true;
    }
  };
  // The request waterfall has no messages; the step's input decides here and the request refuses,
  // so the refusal reaches the person before any model call (verified for the group root mode).
  const offStep = agent.ctx.on('agent/pre-step', async (payload, next) => {
    if (payload.agent !== agent) return next();
    refused = payload.messages.some(message => message.source.kind === 'user') && !(await isEntry())
      ? { turn: payload.turn, step: payload.step } : undefined;
    return next();
  }, { prepend: true });
  const offRequest = agent.ctx.on('agent/request', async (payload, next) => {
    if (payload.agent === agent && refused?.turn === payload.turn && refused.step === payload.step) {
      const name = ctx.dshBots.botSnapshot(binding.botId, binding.botCreatedAt)?.name ?? binding.botId;
      throw new Error(notMainRefusal(name));
    }
    return next();
  }, { prepend: true });
  return () => { offStep(); offRequest(); };
}
