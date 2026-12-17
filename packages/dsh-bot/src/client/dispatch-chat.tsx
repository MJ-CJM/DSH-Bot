import { useTurnOwner } from './main-chat-owner.js';
import type { Context } from '@deepseek-ai/cordis';
import type { ConversationNodeDefinition } from '@deepseek-ai/dsh-client-ui-conversation/client';
import type { ChatNode } from '@deepseek-ai/dsh-client-ui-chat/client';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { isAppendSurfaceEvent } from '@deepseek-ai/dsh-session/surface';
import { directedTask } from '../shared/codex-chat-task.js';
import { ExternalDispatchPanel, type DispatchActions } from './components/ExternalDispatch.js';
import type { BotCatalog } from './state.js';

interface Draft { executor: import('../shared/external-dispatch.js').Executor; messageId: string; task: string }
declare module '@deepseek-ai/dsh-client-ui-chat/client' {
  interface ChatNodeDataMap { 'bot-codex-dispatch': Draft }
}
const definition: ConversationNodeDefinition<Draft> = {
  kind: 'bot-codex-dispatch', target: 'chat',
  match: e => e.type === 'user/message' && isAppendSurfaceEvent(e) && directedTask(e.data)
    ? { id: String(e.data.id), role: 'start' } : null,
  start: (_, { event }) => {
    if (event.type !== 'user/message') throw new Error('Expected a human message');
    const task = directedTask(event.data);
    if (!task) throw new Error('Missing Codex task');
    return { messageId: String(event.data.id), task:task.text,executor:task.executor };
  },
  update: context => context.state,
  buildViewNode: c => !c.state ? null : {
    key: c.key, id: c.id, kind: 'bot-codex-dispatch', target: 'chat', data: c.state,
    anchorSeq: Number(c.start?.event.seq ?? 0), location: c.start?.location ?? { kind: 'unresolved' },
    visibility: 'visible', groupTree: 'input',
  } satisfies ChatNode<'bot-codex-dispatch'>,
};
export function registerDispatchChatCard(ctx: Context, bots: BotCatalog, actions: DispatchActions) {
  ctx.inject(['uiConversation'], scope => {
    scope.effect(() => scope.slots.inject('conversation.chat.node', () => scope.effect(function* () {
      yield scope.slots.register({ name: 'conversation.chat.node', key: 'bot-codex-dispatch', locale: 'dsh-bot' },
        function Card({ sessionId, node, t }: PropsRuntime<'conversation.chat.node', 'bot-codex-dispatch'> & PropsLocale<'dsh-bot'>) {
          const { bot, historical } = useTurnOwner(bots, actions, sessionId, undefined, node.data.messageId);
          if (!bot) return null;
          return <ExternalDispatchPanel key={JSON.stringify([bot.id,bot.createdAt,sessionId,node.data.messageId])}
            bot={bot} historical={historical} sessionId={sessionId} initialTask={node.data.task} directed={node.data.executor} messageId={node.data.messageId} actions={actions} t={t} />;
        });
      yield scope.uiConversation.events.register(definition);
    }, 'dsh-bot: dispatch message card')), 'dsh-bot: dispatch chat slot');
  });
}
