import { requiresScopedExchange } from '../memory/exchange-lease.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import en from '../../../locale/en.json' with { type: 'json' };
import type { DshBotRegistry } from '../registry.js';
import { fullAccess } from '../common/confirmations.js';

/** The per-request `dsh-bot:teammates` context: how to reach teammates, and who they are. */
export function teammatesGuidance(agent: Agent, registry: Pick<DshBotRegistry, 'directorySnapshot' | 'config'>
  & Partial<Pick<DshBotRegistry, 'botSnapshot' | 'memoryKernel'>>, botId: string): string {
  const rows = registry.directorySnapshot().filter((b) => b.id !== botId)
    .map((b) => ({ ...b, description: [...b.description].slice(0, 160).join('') }));
  const scoped = requiresScopedExchange(registry.memoryKernel);
  let text = `${en.tools[scoped ? 'bot_message.scopedGuidance' : 'bot_message.peerGuidance']}\n`;
  // DSH's never-policy sentence says approvals are rejected; under Full access the plugin asks
  // nothing for teammates, so the model must not give up on replying (desktop 2026-12-09).
  if (!scoped && fullAccess(agent)) text += `${en.tools['bot_message.fullAccessGuidance']}\n`;
  // One exception stays (review on #92): Chief handing Sidekick a request of several clauses still needs the person
  // to confirm the forwarded text, which cannot be shown here, whether Supergroup is on or off. Say so, with the
  // quoted form that needs no confirmation.
  if (!scoped && fullAccess(agent) && registry.botSnapshot?.(botId)?.builtinRole === 'chief'
    && rows.some(row => registry.botSnapshot?.(row.id)?.builtinRole === 'sidekick'))
    text += `${en.tools['bot_message.fullAccessDispatchGuidance']}\n`;
  if (!scoped && registry.config.supergroup.enabled) text += `${en.tools['bot_supergroup.collaborationGuidance']}\n`;
  let incomplete = false;
  for (const row of rows) {
    const line = `${JSON.stringify(row)}\n`;
    if (Buffer.byteLength(text + line) > registry.config.messageDirectoryBytes - 100) { incomplete = true; break; }
    text += line;
  }
  return text + (incomplete && !scoped ? 'Directory incomplete. Use bot_message action=list to page through all teammates.' : '');
}
