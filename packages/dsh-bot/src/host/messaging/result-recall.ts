import type { Agent } from '@deepseek-ai/dsh-agent';
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
import type { MessageRecord } from '../../shared/messaging.js';
import { isNativeAmbientSource } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
import type { DshBotRegistry } from '../registry.js';
import type { Messaging } from './service.js';

import { usageQuestion } from '../../shared/usage-query.js';
import { teamUsage, usageMarkdown } from './team-usage.js';
import { isCommittedLiveMain } from '../registry/snapshot.js';
import { getBotBinding } from '../bot-context.js';
import { matchAddressedBot } from '../../shared/addressed-bot.js';

function visibleEvents(agent: Agent) {
  const visible = new Set(agent.session.surface?.nodes ?? []);
  return agent.session.snapshotEvents().filter(event => visible.has(event.seq));
}

function previousRequests(agent: Agent, messaging: Messaging, currentMessageId: string, peerId?: string) {
  const inputs = visibleEvents(agent).filter(event => event.type === 'user/message' &&
    !isNativeAmbientSource(event.data.source.kind) && !isWorkingDirectoryNotice(agent, event.data) &&
    !messaging.isDisplayMessage(agent, event.data));
  const current = inputs.at(-1), previous = inputs.at(-2);
  if (current?.type !== 'user/message' || current.data.source.kind !== 'user' || current.data.id !== currentMessageId ||
    previous?.type !== 'user/message' || previous.data.source.kind !== 'user') return [];
  return messaging.store.rows().filter(({ envelope }: MessageRecord) => envelope.fromSessionId === agent.id &&
    envelope.mode === 'ask' && envelope.origin.sessionId === agent.id && envelope.origin.userMessageId === previous.data.id &&
    (!peerId || peerId === envelope.to.botId));
}

/** Resolve a pronoun only when the immediately preceding human turn started one ask. */
export function precedingPeerAsk(agent: Agent, messaging: Messaging, currentMessageId: string, peerId?: string) {
  const matches = previousRequests(agent, messaging, currentMessageId, peerId);
  if (matches.length === 1) return matches[0]?.envelope;
}

// These standalone questions explicitly request an existing result. Other phrasing is
// interpreted by the normal Bot, which can use the same read-only result tool.
const recall = [
  /^(?:他|她|它|对方)(?:刚才|上次)?(?:查到|查出|返回|给出|回复)(?:的结果是什么|了?什么了?)[?？。.!！]?$/u,
  /^(?:刚才|上次)的?(?:调研|查询|协作)?结果是什么[?？。.!！]?$/u,
  /^(?:what (?:was|is) (?:their|his|her|the) (?:result|answer)|what did (?:they|he|she) (?:find(?: out)?|say|reply))[?!.]?$/iu,
];
export function registerResultRecall(agent: Agent, registry: DshBotRegistry) {
  return agent.ctx.on('llm/stream', async function* (options, next) {
    if (options.sessionId === agent.id && !options.purpose && isAgentLoopRequest(options)) {
      const messaging = agent.ctx.get('dshBotMessaging');
      const events = visibleEvents(agent);
      const last = events.findLast(e => e.type === 'user/message' && !isNativeAmbientSource(e.data.source.kind));
      const binding = getBotBinding(agent);
      const bot = binding && registry.botSnapshot(binding.botId, binding.botCreatedAt);
      if (messaging && binding && bot && (bot.builtinRole === 'tally' || bot.builtinRole === 'chief') &&
        last?.type === 'user/message' && last.data.source.kind === 'user' && last.data.content.length === 1 &&
        last.data.content[0]?.type === 'text' && !events.some(e => e.seq > last.seq && (e.type === 'assistant/message' || e.type === 'tool/result'))) {
        const raw = last.data.content[0].text.trim();
        const addressed = matchAddressedBot(raw, [bot]);
        const question = addressed?.kind === 'match' ? addressed.question : raw;
        const accountQuery = bot.builtinRole === 'tally' && /余额|免费.*(?:余次|还剩)|还剩.*免费|account balance|free requests.*left|remaining (?:credits|quota)/iu.test(question);
        if ((accountQuery || usageQuestion(question)) && messaging.provenance(agent).userMessageId === last.data.id && await isCommittedLiveMain(registry, binding, agent)) {
          const language = /\p{Script=Han}/u.test(question) ? 'zh' : 'en';
          const id = question.match(/scoped:[a-f0-9]+/iu)?.[0];
          const text = accountQuery ? (language === 'zh' ? zh : en).ui['teamUsage.account'] : usageMarkdown(await teamUsage(agent.ctx, registry, language, id, bot.builtinRole === 'chief' ? agent.id : undefined));
          if (!registry.botSnapshot(binding.botId, binding.botCreatedAt) || !(await isCommittedLiveMain(registry, binding, agent))) throw Error('Stale task query');
          options.signal?.throwIfAborted();
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text };
          yield { type: 'block-end', index: 0, block: { type: 'text', text } };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
      }
      // While the store is blocked, use only the conversation the native model is allowed to see.
      if (!registry.memoryKernel?.blocked && messaging && last?.type === 'user/message' && last.data.source.kind === 'user' &&
        last.data.content.length === 1 && last.data.content[0]?.type === 'text' && isResultQuestion(last.data.content[0].text) &&
        !events.some(e => e.seq > last.seq && (e.type === 'assistant/message' || e.type === 'tool/result'))) {
        const matches = previousRequests(agent, messaging, last.data.id);
        const ask = matches[0]?.envelope;
        if (ask) {
          const result = matches.length === 1 ? await messaging.peerResult(agent, ask.to.botId, ask.id) : { status: 'ambiguous' as const };
          options.signal?.throwIfAborted();
          if (registry.memoryKernel?.blocked) { yield* next(); return; }
          registry.memoryAdmission?.assertAllowed();
          const strings = /\p{Script=Han}/u.test(last.data.content[0].text) ? zh.tools : en.tools;
          const text = result.status === 'completed' ? `${ask.toDisplay.name}\n\n${result.content}` : strings[`bot_message.recall.${result.status}`];
          yield { type: 'block-start', index: 0, blockType: 'text' };
          yield { type: 'text-delta', index: 0, text };
          yield { type: 'block-end', index: 0, block: { type: 'text', text } };
          yield { type: 'finish', reason: { kind: 'stop' } };
          return;
        }
      }
    }
    yield* next();
  });
}

function isResultQuestion(text: string) {
  return recall.some(pattern => pattern.test(text.trim()));
}
