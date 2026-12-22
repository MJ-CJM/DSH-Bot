import { outletInventory, eraseOutletCopies } from '../data-flow/managed-copies.js';
import type { Context } from '@deepseek-ai/cordis';
import { isDeepStrictEqual } from 'node:util';
import { SessionId } from '@deepseek-ai/dsh-session';
import { Session } from '../common/session-store.js';
import { contaminatedHeads } from './history-proof.js';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { sameBot } from '../../shared/identity.js';
import type { ForgetSelection, ForgetChoice, ForgetJob, CleanupReason } from '../../shared/memory-forget.js';
import type { DshBotRegistry } from '../registry.js';
import { ForgetPreviews } from './forget-preview.js';
import { isManagedProjection } from './forget-projections.js';
import { ForgetRunner } from './forget-runner.js';
import { cleanHistory } from './history.js';
import { detectRootInstructions, sharedBotsRoot } from './root-instructions.js';
import { verifyLegacySaveSource } from './legacy-forget-proof.js';

/** Host-owned conservative closure. No user/model-supplied session IDs or verified flags. */
export class MemoryForgetting {
  readonly previews: ForgetPreviews;
  readonly runner: ForgetRunner;
  readonly root = sharedBotsRoot();
  constructor(private readonly ctx: Context, private readonly registry: DshBotRegistry) {
    const kernel = registry.memoryKernel;
    if (!kernel) throw new Error('Memory kernel unavailable');
    this.previews = new ForgetPreviews(kernel, () => this.inventory());
    this.runner = new ForgetRunner(kernel, this.previews, {
      drain: () => registry.memoryAdmission.drain(),
      captureHeads: async preview => {
        const heads = [];
        for (const id of preview.sessionIds) {
          const sid = SessionId(id), query = ctx.get('sessionQuery');
          const live = ctx.get('agents')?.get(sid) ?? (!query ? await this.resolveForMaintenance(id) : undefined);
          if (live) {
            registry.memoryAdmission.protect(live);
            const seq = live.session.surface.nodes[0];
            heads.push({ header: live.session.header, head: seq === undefined ? undefined : live.session.eventAt(seq) });
          } else {
            // A stopped or live delegated session has history even when the
            // interactive controller refuses to open a separate command channel.
            const view = await query?.readSurface(sid);
            if (view?.session.id !== sid) throw new Error('History unavailable');
            heads.push({ header: view.session, head: view.events[0] });
          }
        }
        return contaminatedHeads(kernel, preview, heads, registry.config.presetIdPrefix);
      },
      history: (id, job) => this.withMaintenanceAgent(id, agent => cleanHistory(agent, {
          flush: s => ctx.sessions.flush(s),
          readSurface: s => {
            const query = ctx.get('sessionQuery');
            if (!query) throw new Error('Surface reader unavailable');
            return query.readSurface(s.id);
          },
          rawReadPolicyVerified: true,
          // Old unfinished jobs did not capture provenance and remain conservatively blocked.
          headBlocked: job.blockedHeads?.includes(id) ?? true,
        })),
      copies: async targets => {
        await registry.cleanBotFileReferences(targets);
        const graph = ctx.get('dshBotReferenceMemory');
        if (!graph) throw new Error('Reference memory unavailable; cleanup pending');
        await graph.forgetCleanup();
        await eraseOutletCopies(ctx, kernel);
      },
      verifyInventory: job => this.verify(job),
      inspectLegacy: async job => ({
        sourceVerified: await verifyLegacySaveSource(kernel, job, registry.config.presetIdPrefix, async id => {
          try {
            const store = ctx.get('sessionPersistence');
            if (!store) return;
            const reader = await store.open(id as Agent['session']['id'], 'read');
            try { return { header: reader.header, events: (await reader.read()).events }; }
            finally { await reader.close(); }
          } catch { return undefined; }
        }),
        pendingInbox: registry.memoryAdmission.sessions().some(agent => job.sessionIds.includes(agent.session.id) &&
          (agent.inbox.nextStep.length > 0 || agent.inbox.nextTurn.length > 0)),
      }),
    });
  }
  private async resolveForMaintenance(id: string): Promise<Agent | undefined> {
    const sid = SessionId(id), live = this.ctx.get('agents')?.get(sid);
    if (live) return live;
    const result = await this.ctx.sessionController.resolveAgent(sid);
    return 'agent' in result && result.agent.session.id === sid ? result.agent : undefined;
  }
  /** The session controller opens interactive roots. A recorded workspace child
   * can instead be restored for the duration of one guarded maintenance pass. */
  private async withMaintenanceAgent(id: string, maintain: (agent: Agent) => Promise<CleanupReason[]>): Promise<CleanupReason[]> {
    const sid = SessionId(id), live = this.ctx.get('agents')?.get(sid);
    if (live) return maintain(live);
    const kernel = this.registry.memoryKernel, row = kernel?.domain.table('workspace_children').get(id);
    if (!row || !kernel) {
      const agent = await this.resolveForMaintenance(id);
      return agent ? maintain(agent) : ['unavailable'];
    }
    const handle = await this.ctx.agents.resume({
      resumeSessionId: sid, agentOptions: this.ctx.get('agentDefaultModel')?.currentSelection() ?? undefined,
      setup: (_scope, agent) => {
        kernel.assertOwnership();
        const header = agent.session.header;
        if (!kernel.blocked || header.id !== sid || header.parentSession !== row.parentId || header.createdAt !== row.childCreatedAt ||
            header.origin !== 'subagent' || header.isSeeded !== false || header.delegationDepth !== 1)
          throw new Error('Archived workspace child identity changed');
      },
    });
    try { return await maintain(handle.agent); } finally { await handle.dispose(); }
  }
  async preview(botId: string, selection: ForgetSelection) {
    const bot = await this.registry.get(botId);
    const v = this.registry.memoryKernel?.snapshot.versions.get(selection.memoryId);
    if (v?.scope !== 'private' || !sameBot(v.ownerBotKey, { botId, botCreatedAt: bot.createdAt }))
      throw new Error('Memory not found');
    return this.previews.create(selection);
  }
  choose(choice: ForgetChoice) { return this.runner.choose(choice); }
  previewShared(selection: ForgetSelection) {
    const v = this.registry.memoryKernel?.snapshot.versions.get(selection.memoryId);
    if (v?.scope !== 'shared') throw new Error('Shared memory not found');
    return this.previews.create(selection);
  }
  roots() { return detectRootInstructions(this.root); }
  private async inventory() {
    const kernel = this.registry.memoryKernel;
    if (!kernel) throw new Error('Memory kernel unavailable');
    const agents = this.registry.memoryAdmission.sessions();
    const mainIds = this.registry.mainSessions?.boundSessionIds() ?? [];
    const query = this.ctx.get('sessionQuery');
    const corpus = query ? await query.listSessions() : [];
    const known = new Set([...mainIds, ...agents.map(a => a.session.id)]);
    for (const row of corpus) if (row.header.agentPreset?.startsWith(this.registry.config.presetIdPrefix)) known.add(row.header.id);
    let added = true;
    while (added) {
      added = false;
      for (const row of corpus) if (row.header.parentSession && known.has(row.header.parentSession) && !known.has(row.header.id)) {
        known.add(row.header.id); added = true;
      }
    }
    const reads = [...kernel.domain.table('receipts').entries()].filter(([, r]) => r.state === 'read');
    // A read receipt can belong to a durable data-flow projection rather than a
    // native Session. Keep all receipts in the preview stamp and copy checks,
    // but never ask SessionQuery to open a proven projection as history.
    const native = new Set<string>(corpus.map(row => row.header.id));
    for (const row of corpus) if (row.header.parentSession) native.add(row.header.parentSession);
    for (const [, child] of kernel.domain.table('workspace_children').entries()) native.add(child.parentId);
    // Group inputs must also match a retained turn, delivery or deletion.
    // A correctly shaped label alone cannot exempt a stale group digest.
    const candidates = new Map<string, readonly string[]>();
    if (query) for (const [, receipt] of reads) {
      const id = receipt.sessionId;
      if (!/^group-context-[a-f0-9]{64}$/.test(id) || native.has(id) || known.has(id)) continue;
      const flow = kernel.domain.table('flow_sessions').get(id);
      if (flow) candidates.set(id, flow.label.groupCopies ?? []);
    }
    const virtual = candidates.size ? this.ctx.get('dshBotGroups')?.groupContextIds(candidates) : undefined;
    const nativeVersions = new Set<string>();
    for (const [, receipt] of reads) if (known.has(receipt.sessionId) || native.has(receipt.sessionId))
      for (const version of receipt.versionIds) nativeVersions.add(version);
    for (const [, receipt] of reads) {
      const id = receipt.sessionId;
      if (known.has(id)) continue;
      if (query && !native.has(id) && !this.ctx.get('agents')?.get(SessionId(id)) &&
          (!id.startsWith('group-context-') || virtual?.has(id)) &&
          isManagedProjection(kernel, id, receipt.versionIds, nativeVersions)) continue;
      known.add(id);
    }
    // Retain lineage and receipts above. Only skip a proven removed main
    // that is still absent from both the native inventory and live agents.
    const removed = this.registry.mainSessions?.removals;
    if (query && removed) for (const id of mainIds) {
      if (!corpus.some(row => row.header.id === id) && !agents.some(a => a.session.id === id) &&
          !this.ctx.get('agents')?.get(SessionId(id)) && !this.ctx.get('sessions')?.get(SessionId(id)) && removed.isRemoved(id))
        known.delete(id);
    }
    const sessionIds = [...known].sort();
    const roots = await this.roots(), graph = this.ctx.get('dshBotReferenceMemory');
    const copies = graph ? await graph.forgetInventory() : undefined;
    const outlets = outletInventory(this.ctx);
    return {
      sessionIds, bots: this.registry.directorySnapshot().length, historyNodes: agents.reduce((n, a) => n + a.session.surface.nodes.length, 0),
      summaries: agents.reduce((n, a) => n + a.session.snapshotEvents().filter(e => e.sourceEventSeqs?.length).length, 0),
      copies: (copies?.count ?? 0) + outlets.count, pendingMessages: agents.reduce((n, a) => n + a.inbox.nextStep.length + a.inbox.nextTurn.length, 0),
      conservative: true, rootInstructions: roots.files.some(f => f.state !== 'absent'),
      stamp: { inventoryAvailable: !!query, roots, copies: copies?.stamp, outlets: outlets.stamp, reads, sessions: agents.map(a => ({ id: a.session.id,
        seqs: a.session.snapshotEvents().map(e => e.seq), inbox: [...a.inbox.nextStep, ...a.inbox.nextTurn] })) },
    };
  }
  private async verify(job: ForgetJob): Promise<CleanupReason[]> {
    if (!this.ctx.get('sessionQuery')) return ['inventory'];
    const current = await this.inventory(), reasons: CleanupReason[] = [];
    if (current.rootInstructions) reasons.push('root-instructions');
    if (current.pendingMessages || job.pendingInbox) reasons.push('inbox');
    if (current.sessionIds.some(id => !job.sessionIds.includes(id))) reasons.push('history');
    if (current.copies) reasons.push('copies');
    if (job.blockedHeads === undefined || job.pendingInbox === undefined) reasons.push('inventory');
    if (reasons.length || job.sessionIds.some(id => !job.historyVerified.includes(id))) return reasons;
    for (const id of job.sessionIds) {
      const result = await this.withMaintenanceAgent(id, agent => this.verifySession(agent));
      if (result.length) return result;
    }
    const after = await this.inventory();
    if (after.pendingMessages || after.rootInstructions || after.copies ||
      after.sessionIds.some(id => !job.sessionIds.includes(id))) return ['inventory'];
    return reasons;
  }
  private async verifySession(agent: Agent): Promise<CleanupReason[]> {
    // Flush and restore from a new native persistence read handle, not the live-preferred query cache.
    if (!await this.ctx.sessions.flush(agent.session)) return ['flush'];
    const persistence = this.ctx.get('sessionPersistence');
    if (!persistence) return ['unavailable'];
    const raw = await persistence.open(agent.session.id, 'read');
    try {
      const header = agent.session.header;
      if (raw.id !== agent.session.id || raw.header.id !== header.id || raw.header.createdAt !== header.createdAt ||
          raw.header.parentSession !== header.parentSession || raw.header.agentPreset !== header.agentPreset) return ['history'];
      const data = await raw.read();
      const cold = await Session.create(this.ctx, agent.session.id, data.events, raw.header, raw.inheritedEventCount);
      if (!isDeepStrictEqual(cold.deriveMessages(), agent.session.deriveMessages()) ||
        !isDeepStrictEqual(cold.toolHistory(), agent.session.toolHistory())) return ['history'];
    } finally { await raw.close(); }
    const request = await this.registry.memoryAdmission.verifyRequest(agent);
    if (!isDeepStrictEqual(request.messages, agent.session.deriveMessages()) ||
      agent.inbox.nextStep.length || agent.inbox.nextTurn.length) return ['inbox'];
    return await this.ctx.sessions.flush(agent.session) ? [] : ['flush'];
  }
}
