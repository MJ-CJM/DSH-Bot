import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import en from '../../locale/en.json' with { type: 'json' };
import zh from '../../locale/zh.json' with { type: 'json' };
import { isNativeAmbientSource } from './common/native-ambient-source.js';
import type { BotBinding } from './data-flow/agent-binding.js';

type RefusalKey = 'chat.notMainRefusal' | 'chat.mainUnavailableRefusal' | 'chat.mainRetryRefusal';
/** Host errors carry no reader locale, so a refusal states both languages. */
const refusal = (key: RefusalKey, name: string) => {
  const fill = (text: string) => text.replace(/\{name\}/g, () => name);
  return `${fill(zh.ui[key])}\n${fill(en.ui[key])}`;
};
export const notMainRefusal = (name: string) => refusal('chat.notMainRefusal', name);
export const mainUnavailableRefusal = (name: string) => refusal('chat.mainUnavailableRefusal', name);
export const mainRetryRefusal = (name: string) => refusal('chat.mainRetryRefusal', name);

/** Where typed input in this conversation belongs. */
export type MainEntry =
  /** This is the main conversation, or it can become it (the existing main-session migration adopts it). */
  | 'entry'
  /** Another conversation is the main one. */
  | 'other'
  /** No main yet, and this conversation cannot become it (for example it predates the Bot). */
  | 'none'
  /** The saved main no longer opens; it is kept for explicit recovery from the Bot profile. */
  | 'unavailable'
  /** The main conversation could not be checked or created just now; the person can try again. */
  | 'retry';

/** One entry per Bot (#92). A person talks to a Bot only in its main conversation; the native mode
 * picker can still put another conversation in the Bot's mode. Only typed input (source `user`) is
 * refused there. Teammate messages, schedules and proactive runs use their own sources. */
export function protectMainEntry(ctx: Context, agent: Agent, binding: BotBinding): () => void {
  let refused: { turn: number; step: number; text: string } | undefined;
  const classify = async (): Promise<MainEntry> => {
    const mains = ctx.dshBots.mainSessions;
    if (!mains) return 'entry';
    const bound = mains.boundSessionId(binding.botId, binding.botCreatedAt);
    if (bound === agent.session.id) return 'entry';
    let found: { sessionId: string } | undefined;
    try {
      found = await mains.find(binding.botId);
    } catch {
      ctx.logger.warn(`[dsh-bot] main conversation unavailable bot=${binding.botId}`);
      // find() can bind a first main and then fail to save its title, so read this generation's binding again
      // (review on #92). A main bound to another conversation must not admit input here; only with no main at
      // all is there no other entry to send the person to.
      const now = mains.boundSessionId(binding.botId, binding.botCreatedAt);
      if (now === agent.session.id) return 'entry';
      return now ? 'retry' : 'entry';
    }
    if (found) return found.sessionId === agent.session.id ? 'entry' : 'other';
    return bound ? 'unavailable' : 'none';
  };
  // A Bot with no main and no conversation that can become it gets its main now, so the refusal can
  // point to it and the first message is not left in a conversation that never becomes the main one.
  // When that fails, the refusal asks to try again instead of pointing to a main that does not exist.
  const openMain = async () => {
    try { await ctx.dshBots.openConversationExact({ botId: binding.botId, botCreatedAt: binding.botCreatedAt }); return true; }
    catch { ctx.logger.warn(`[dsh-bot] main conversation could not be created bot=${binding.botId}`); return false; }
  };
  const offStep = agent.ctx.on('agent/pre-step', async (payload, next) => {
    if (payload.agent !== agent) return next();
    ctx.dshBots.mainSessions?.restoreWritableDirectory?.(agent, binding);
    refused = undefined;
    const typed = new Set(payload.messages.filter(message => message.source.kind === 'user').map(message => message.id));
    if (!typed.size) return next();
    let entry = await classify();
    if (entry === 'entry') return next();
    if (entry === 'none' && !await openMain()) entry = 'retry';
    const name = ctx.dshBots.botSnapshot(binding.botId, binding.botCreatedAt)?.name ?? binding.botId;
    // Native context (an approval policy notice, time or runtime context) can come with the typed input. It is
    // not work of its own: with nothing else, the step is refused as a whole (review on #92).
    if (payload.messages.every(message => typed.has(message.id) || isNativeAmbientSource(message.source.kind))) {
      // The request waterfall has no messages; the step's input decides here and the request refuses,
      // so the refusal reaches the person before any model call (verified for the group root mode).
      refused = { turn: payload.turn, step: payload.step, text: entry === 'unavailable' ? mainUnavailableRefusal(name)
        : entry === 'retry' ? mainRetryRefusal(name) : notMainRefusal(name) };
      return next();
    }
    // The loop can claim typed input together with queued teammate, schedule or proactive messages.
    // Drop only the typed input; the rest still run in this step (#92 review).
    ctx.logger.warn(`[dsh-bot] typed input outside the main conversation was not admitted bot=${binding.botId}`);
    const decision = await next();
    return decision.kind === 'reject' ? decision : { ...decision, messages: decision.messages.filter(message => !typed.has(message.id)) };
  }, { prepend: true });
  const offRequest = agent.ctx.on('agent/request', async (payload, next) => {
    if (payload.agent === agent && refused?.turn === payload.turn && refused.step === payload.step) throw new Error(refused.text);
    return next();
  }, { prepend: true });
  return () => { offStep(); offRequest(); ctx.dshBots.mainSessions?.releaseWritableDirectory?.(agent.session); };
}
