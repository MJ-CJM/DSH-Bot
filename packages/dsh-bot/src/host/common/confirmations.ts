import type { Agent } from '@deepseek-ai/dsh-agent';

/**
 * The session's effective native approval policy is `never` (desktop "Full access"). DSH then
 * rejects every confirmation before showing it, so a step that needs one can only fail.
 * Read only: the plugin never approves anything or changes the policy.
 */
export function confirmationsOff(agent: Agent): boolean {
  const approval = agent.ctx.get('approval');
  if (!approval) return false;
  return (approval.overrideOf(agent.session) ?? approval.config.policy) === 'never';
}
