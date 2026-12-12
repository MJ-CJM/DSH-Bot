import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import { wakeSourceSchema } from '../../shared/messaging.js';
import { isNativeAmbientSource } from '../common/native-ambient-source.js';
import { isWorkingDirectoryNotice } from '../common/working-directory-notice.js';
export const isWake = (message: UserMessage) => wakeSourceSchema.safeParse(message.source).success;
/** Native next() adds ambient context. It is not business input that may wake a model. */
export function withoutWakeControls(claimed: UserMessage[], decision: PreStepDecision, agent?: Agent): PreStepDecision {
  if (decision.kind !== 'enter') return decision;
  const messages = decision.messages.filter((m) => !isWake(m));
  if (claimed.some(isWake)) {
    if (messages.some(m => m.source.kind === 'working-directory' && (!agent || !isWorkingDirectoryNotice(agent, m))))
      return { kind: 'reject' };
    if (!messages.some(m => !isNativeAmbientSource(m.source.kind) && m.source.kind !== 'working-directory'))
      return { kind: 'reject' };
  }
  return { ...decision, messages };
}
