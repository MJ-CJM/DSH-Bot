import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { BotKey } from '../../shared/identity.js';
import { getBotBinding } from '../data-flow/agent-binding.js';

/** Read-only evidence from a bounded native Session snapshot. This is never
 * registered as an Agent and cannot acquire tools, enqueue work or send. */
export class MainHistory {
  private constructor(readonly ctx: Context, readonly session: Agent['session'], readonly owner: BotKey) {}
  get id() { return this.session.id; }

  static bound(ctx: Context, session: Agent['session'], owner: BotKey): MainHistory | undefined {
    const registry = ctx.get('dshBots'), { id, header } = session;
    const { botId, botCreatedAt } = owner;
    const current = ctx.get('sessions')?.get(id);
    if (!registry || ctx.get('agents')?.get(id) || (current && current !== session) ||
        ctx.get('workspaceRegistry')?.archivedSessionIds.includes(id) !== false ||
        !registry.botSnapshot(botId, botCreatedAt) ||
        registry.mainSessions?.boundMainSnapshot(botId, botCreatedAt)?.sessionId !== id ||
        header.id !== id || !(header.createdAt >= botCreatedAt) ||
        header.agentPreset !== registry.config.presetIdPrefix + botId ||
        header.parentSession || header.origin === 'subagent' || header.isSeeded !== false ||
        (header.delegationDepth ?? 0) !== 0 || session.inheritedEventCount !== 0) return;
    const events = session.snapshotEvents();
    if (events.some(e => e.type === 'agent-preset/selected' && e.data.agentPreset !== header.agentPreset) ||
        events.findLast(e => e.type === 'turn/start' || e.type === 'turn/end')?.type !== 'turn/end') return;
    return new MainHistory(ctx, session, owner);
  }
}

export type HistorySubject = Agent | MainHistory;
export function historyBinding(subject: HistorySubject) {
  return subject instanceof MainHistory ? subject.owner : getBotBinding(subject);
}
