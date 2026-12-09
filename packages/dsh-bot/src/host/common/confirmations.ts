import type { Agent } from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-sandbox-policy';

/**
 * The session's effective native approval policy is `never`. DSH then rejects every
 * confirmation before showing it, so a step that needs one can only fail.
 * Read only: the plugin never approves anything or changes the policy.
 */
export function confirmationsOff(agent: Agent): boolean {
  const approval = agent.ctx.get('approval');
  if (!approval) return false;
  return (approval.overrideOf(agent.session) ?? approval.config.policy) === 'never';
}

/**
 * Desktop 「完全权限」: approval `never` together with sandbox `danger-full-access`. The person
 * chose it through the native risk confirmation, so the Bot decides its own collaboration
 * with other Bots and the plugin asks nothing extra. `never` alone (for example with a
 * read-only sandbox) is not Full access and keeps failing closed, as does any failure to read either.
 */
export function fullAccess(agent: Agent): boolean {
  try {
    return confirmationsOff(agent) &&
      agent.ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode === 'danger-full-access';
  } catch { return false; }
}
