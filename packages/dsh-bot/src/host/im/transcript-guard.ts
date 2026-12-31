import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { chatMarker, transcriptId, transcriptPreset } from '../../shared/channel-chat.js';
import { isNativeAmbientMessage } from '../common/native-ambient-source.js';
import { OperationError } from '../common/operations.js';

export const name = 'dsh-bot-feishu-transcript';
export function apply(ctx: Context) {
  const display = (agent: Agent) =>
    agent.session.header.agentPreset === transcriptPreset && transcriptId.safeParse(agent.id).success;
  // A native timeline holds opaque references only. A reference is neither
  // conversation text nor a permit to run anything or send a reply.
  ctx.effect(
    () =>
      ctx.on(
        'agent/pre-step',
        async ({ agent, messages }, next) => {
          if (!display(agent)) return next();
          const result = await next();
          const inputs = messages.filter((m) => !isNativeAmbientMessage(m));
          const marker = inputs[0];
          if (
            result.kind === 'reject' ||
            inputs.length !== 1 ||
            !marker ||
            !chatMarker.safeParse(marker.source).success
          )
            return { kind: 'reject' as const };
          // Enter one empty setup turn so the Host will not reuse this as a blank.
          // Actual messages are appended outside turns, never timed as model work.
          return { kind: 'enter' as const, messages: [] };
        },
        { prepend: true }
      ),
    'dsh-bot: Feishu transcript markers'
  );
  ctx.effect(
    () =>
      ctx.on(
        'agent/request',
        async ({ agent }, next) => {
          if (display(agent) || ctx.get('agentPresets')?.composedPreset(agent.ctx) === transcriptPreset)
            throw new OperationError('unavailable');
          return next();
        },
        { prepend: true }
      ),
    'dsh-bot: no model in Feishu transcripts'
  );
}
