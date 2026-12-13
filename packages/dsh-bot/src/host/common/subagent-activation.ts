import type { SubagentActivationSpec } from '@deepseek-ai/dsh-subagent';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ContentBlock } from '@deepseek-ai/dsh-llm';
import { OperationError } from './operations.js';

/** 0.3 owns local preparation in the runtime. The provider declares this
 * capability explicitly. Older hosts exposed the preparation function. */
export function supportsContinuableSpawn(provider: { readonly continuable?: unknown; readonly prepareContinuable?: unknown }): boolean {
  return 'continuable' in provider ? provider.continuable === true : typeof provider.prepareContinuable === 'function';
}

export const nativeRelayPrefix = (senderName: string) => `Agent ${senderName} sent a message: `;

/** Match the native envelope without changing the prompt sent to DSH.
 * DSH 0.2.1 used session IDs, 0.2.2 exposed namesOf, and 0.3 also
 * attributes the initial activation to its parent in this format. */
export function nativeRelayContent(sender: Agent, content: readonly ContentBlock[]): ContentBlock[] {
  const runtime = sender.ctx.get('subagents') as (typeof sender.ctx.subagents & {
    namesOf?: (agent: Agent) => { readonly self: string };
  }) | undefined;
  if (!runtime || (runtime.namesOf !== undefined && typeof runtime.namesOf !== 'function'))
    throw new OperationError('unavailable');
  const senderName = runtime.namesOf === undefined ? sender.session.id : runtime.namesOf(sender).self;
  if (typeof senderName !== 'string' || !senderName) throw new OperationError('unavailable');
  return [{ type: 'text', text: nativeRelayPrefix(senderName) }, ...content];
}

/**
 * 0.2.1 reads the request envelope; 0.2.2 reads the same public task fields
 * directly from the spec. Supply both layouts in one native call, preserving
 * the exact parent, preset, prompt, cancellation and delivery authority.
 */
export function compatibleActivationSpec(spec: SubagentActivationSpec): SubagentActivationSpec & SubagentActivationSpec['request'] {
  return { ...spec.request, ...spec };
}
