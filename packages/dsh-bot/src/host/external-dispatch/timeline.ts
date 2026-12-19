import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-commands';
import { mainChatCommand } from '../../shared/main-chat-command.js';
import { OperationError } from '../common/operations.js';

interface Projection {
  agent: Agent;
  operationId: string;
  commandId?: string;
}
const projections = new WeakMap<AbortSignal, Projection>();

export function registerMainChatTimelineCommand(ctx: Context) {
  ctx.inject(['commands'], scope => {
    scope.effect(() => scope.commands.register({
      name: mainChatCommand,
      description: 'Display an authorized Bot conversation turn / 显示已授权的 Bot 对话轮次',
      recordInput: false,
      handler({ agent, signal, rawInput, commandId }) {
        const projection = projections.get(signal);
        if (!projection || projection.agent !== agent || rawInput !== ' ' + projection.operationId) {
          return { kind: 'error', text: 'Open the Bot main chat / 请打开 Bot 主聊' };
        }
        projection.commandId = commandId;
        return { kind: 'success', text: mainChatCommand + ':' + commandId };
      },
    }), 'dsh-bot: native main chat timeline command');
  });
}

/** Only the owner send path requests a reference. A manual slash-command never dispatches. */
export async function projectMainChatTurn(ctx: Context, agent: Agent, operationId: string): Promise<string> {
  const commands = ctx.get('commands');
  if (!commands) throw new OperationError('unavailable');
  const signal = new AbortController().signal;
  const projection: Projection = { agent, operationId };
  projections.set(signal, projection);
  try {
    const result = await commands.execute(agent, '/' + mainChatCommand + ' ' + operationId, [], signal);
    if (!result || result.result.kind !== 'success' || result.commandId !== projection.commandId) {
      throw new OperationError('conflict');
    }
    if (!await ctx.sessions.flush(agent.session)) throw new OperationError('unavailable');
    return result.commandId;
  } finally {
    projections.delete(signal);
  }
}
