import type { Context } from '@deepseek-ai/cordis';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { SessionId } from '@deepseek-ai/dsh-session';
import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain';
import { z } from 'zod';
import type { BotKey } from '../../shared/identity.js';
import type { BotRecord } from '../../shared/schema.js';
import { DshBotError } from '../errors.js';
import { retiredShard } from '../memory/shards.js';
import type { DshBotRegistry } from '../registry.js';
import { inspectSessionFile, moveSessionFile, wasSessionMoved } from './native-session-files.js';

const removal = z.strictObject({
  botId: z.string(), botCreatedAt: z.number(), sessionId: z.string(), sessionCreatedAt: z.number(),
  preset: z.string(), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['prepared', 'committed', 'removed']), wasArchived: z.boolean(), wasPinned: z.boolean(),
});
type Ticket = z.infer<typeof removal>;
export const sessionRemovalDomain = defineDomain({
  name: 'dsh_bot_session_removal', version: 1, tables: { tickets: domainTable(removal) },
});

function requireSafe(value: unknown): asserts value {
  if (!value) throw new Error('Unconfirmed native main session');
}

/** Called under the main-session queue, then the registry queue. The owner
 * supplies only a Bot generation. Never accept a client-provided path or ID. */
export class NativeSessionRemoval {
  private domain?: Domain<typeof sessionRemovalDomain>;
  private readonly home = resolveDshHome();
  constructor(
    private readonly ctx: Context,
    private readonly bots: DshBotRegistry,
    private readonly binding: (bot: BotKey) => string | undefined,
    private readonly eligible: (sessionId: string, bot: BotRecord) => Promise<boolean>,
  ) {}

  private get tickets() {
    requireSafe(this.domain);
    return this.domain.table('tickets');
  }
  async start() {
    this.domain = await this.ctx.storageDomain.open(sessionRemovalDomain);
    for (const [id, ticket] of [...this.tickets.entries()]) {
      if (ticket.status === 'removed') continue;
      try {
        requireSafe(id === ticket.sessionId && this.binding(ticket) === id);
        if (ticket.status === 'prepared' && this.bots.botSnapshot(ticket.botId, ticket.botCreatedAt))
          await this.rollback(ticket);
        else await this.finish(ticket);
      } catch {
        this.ctx.logger.warn('[dsh-bot] native session removal could not be verified; retained for review');
      }
    }
  }
  async close() { await this.domain?.close(); }
  async retryReleased(id: string) {
    const ticket = this.tickets.get(id);
    if (ticket?.status === 'committed' && ticket.sessionId === id) await this.finish(ticket);
  }
  isRemoved(id: string) {
    const t = this.domain?.table('tickets').get(id);
    return t?.status === 'removed' && t.sessionId === id && this.binding(t) === id;
  }
  private idle(id: SessionId) {
    const agent = this.ctx.agents.get(id);
    return !agent || (agent.status === 'idle' && !agent.inbox.nextStep.length && !agent.inbox.nextTurn.length);
  }
  private async snapshot(owner: BotKey, id: SessionId, preset: string) {
    const snapshot = await this.ctx.sessionPersistence.stat(id);
    const h = snapshot?.header;
    requireSafe(!id.startsWith('group-root-') && snapshot && h && h.id === id && h.agentPreset === preset && h.createdAt >= owner.botCreatedAt &&
      !h.parentSession && !h.isSeeded && h.origin !== 'subagent' && !h.delegationDepth);
    return snapshot;
  }
  private async prepare(bot: BotRecord) {
    const owner = { botId: bot.id, botCreatedAt: bot.createdAt };
    const sid = this.binding(owner);
    if (sid === undefined) return;
    const id = SessionId(sid);
    const preset = this.bots.config.presetIdPrefix + bot.id;
    requireSafe(this.bots.memoryKernel && !this.tickets.get(id) && this.idle(id) && await this.eligible(id, bot));
    const live = this.ctx.sessions.get(id);
    if (live) requireSafe(await this.ctx.sessions.flush(live));
    const snapshot = await this.snapshot(owner, id, preset);
    const fingerprint = await inspectSessionFile(this.home, id, snapshot);
    const ws = this.ctx.workspaceRegistry;
    const ticket: Ticket = {
      ...owner, sessionId: id, sessionCreatedAt: snapshot.header.createdAt, preset, fingerprint, status: 'prepared',
      wasArchived: ws.archivedSessionIds.includes(id), wasPinned: ws.pinnedSessionIds.includes(id),
    };
    await this.tickets.put(id, ticket);
    try {
      // Native archival performs busy checks and detaches the sidebar while
      // Desktop may still hold the log open. It is not proof of removal.
      if (!ticket.wasArchived) await ws.archiveSession(id);
      const current = await this.snapshot(owner, id, preset);
      requireSafe(current.header.createdAt === ticket.sessionCreatedAt &&
        await inspectSessionFile(this.home, id, current) === fingerprint && await this.eligible(id, bot) &&
        ws.archivedSessionIds.includes(id) && this.idle(id) && this.binding(owner) === id);
      return ticket;
    } catch (error) {
      await this.rollback(ticket);
      throw error;
    }
  }
  private async rollback(ticket: Ticket) {
    const id = SessionId(ticket.sessionId), ws = this.ctx.workspaceRegistry;
    if (!ticket.wasArchived && ws.archivedSessionIds.includes(id)) await ws.unarchiveSession(id);
    if (ticket.wasPinned && !ws.pinnedSessionIds.includes(id)) await ws.pinSession(id);
    await this.tickets.delete(id);
  }
  private async finish(ticket: Ticket) {
    const id = SessionId(ticket.sessionId);
    const live = () => this.ctx.sessions.get(id) || this.ctx.agents.get(id);
    const authorized = () => this.binding(ticket) === id && !this.bots.botSnapshot(ticket.botId, ticket.botCreatedAt)
      && this.bots.memoryKernel && retiredShard(this.bots.memoryKernel, ticket);
    requireSafe(authorized());
    const committed = { ...ticket, status: 'committed' as const };
    if (ticket.status !== 'committed') await this.tickets.put(id, committed);
    if (live()) return;
    const persistence = this.ctx.sessionPersistence;
    const before = await persistence.stat(id);
    if (before) {
      const ws = this.ctx.workspaceRegistry;
      requireSafe(ws.archivedSessionIds.includes(id) && !ws.pinnedSessionIds.includes(id) &&
        await inspectSessionFile(this.home, id, before) === ticket.fingerprint);
      const lock = await persistence.open(id, 'write');
      try {
        const current = await this.snapshot(ticket, id, ticket.preset);
        requireSafe(current.header.createdAt === ticket.sessionCreatedAt && authorized() && !live() &&
          ws.archivedSessionIds.includes(id) && !ws.pinnedSessionIds.includes(id));
        await moveSessionFile(this.home, id, current, ticket.fingerprint);
      } finally { await lock.close(); }
    } else requireSafe(await wasSessionMoved(this.home, id, ticket.fingerprint));
    requireSafe(!await persistence.stat(id) && !live() && authorized());
    // Clear the temporary archive flag only after the log is outside DSH.
    // A crash between these writes resumes via the recovery fingerprint.
    const ws = this.ctx.workspaceRegistry;
    for (const workspace of ws.list()) {
      if (workspace.sessionIds.includes(id)) await workspace.detachSession(id);
    }
    if (ws.archivedSessionIds.includes(id)) await ws.unarchiveSession(id);
    await this.tickets.put(id, { ...ticket, status: 'removed' });
    // An earlier list pull can still be in flight. Let the native controller
    // apply the removal to that pull too, without disposing a live session.
    if (!live()) {
      try { this.ctx.emit('api-session/removed', id); }
      catch { this.ctx.logger.warn('[dsh-bot] could not notify the native session list'); }
    }
  }
  /** Return true only for post-commit failures. The registry must still
   * publish its change and finish any separately approved home cleanup. */
  async run(bot: BotRecord, commit: () => Promise<void>): Promise<boolean> {
    let ticket: Ticket | undefined;
    try { ticket = await this.prepare(bot); }
    catch (cause) {
      throw new DshBotError('bot/session-removal-blocked', 'Cannot verify an idle native Bot session', { cause });
    }
    try { await commit(); }
    catch (error) {
      if (ticket) await this.rollback(ticket);
      throw error;
    }
    if (ticket) {
      try { await this.finish(ticket); }
      catch { return true; }
    }
    return false;
  }
}
