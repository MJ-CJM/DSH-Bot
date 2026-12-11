import type { Agent } from '@deepseek-ai/dsh-agent';
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { codexChatTask } from '../../shared/codex-chat-task.js';
import type { BotKey } from '../../shared/identity.js';
import type { DshBotRegistry } from '../registry.js';
import { isCommittedLiveMain } from '../registry/snapshot.js';
import { isNativeAmbientSource } from '../common/native-ambient-source.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };

/** The human turn displays an editable draft. Only the owner Remote can authorize execution. */
export function registerDispatchChat(agent: Agent, registry: DshBotRegistry, key: BotKey) {
  return agent.ctx.on('llm/stream', async function* (options, next) {
    if (options.sessionId === agent.id && !options.purpose && isAgentLoopRequest(options)) {
      const events = agent.session.snapshotEvents();
      const turn = events.findLastIndex(e => e.type === 'turn/start');
      const current = events.slice(turn + 1);
      const inputs = current.filter(e => e.type === 'user/message' && !isNativeAmbientSource(e.data.source.kind));
      const input = inputs[0];
      if (turn >= 0 && inputs.length === 1 && input?.type === 'user/message' && codexChatTask(input.data) &&
          !current.some(e => e.type === 'assistant/message' || e.type === 'tool/result') &&
          await isCommittedLiveMain(registry, key, agent)) {
        const strings = /\p{Script=Han}/u.test(input.data.content[0]?.type === 'text' ? input.data.content[0].text : '') ? zh.ui : en.ui;
        const enabled = registry.config.externalDispatch.enabled && registry.botSnapshot(key.botId, key.botCreatedAt)?.allowedExecutors?.includes('codex');
        const text = strings[enabled ? 'dispatch.chatReview' : 'dispatch.chatDisabled'];
        yield { type: 'block-start', index: 0, blockType: 'text' };
        yield { type: 'text-delta', index: 0, text };
        yield { type: 'block-end', index: 0, block: { type: 'text', text } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
    }
    yield* next();
  });
}
