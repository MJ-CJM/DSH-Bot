import { guardExport } from '../owned-skills/privacy.js';
import { cleanGroupEnvelope, type GroupPermit } from '../groups/cleanup-admission.js';
import { cleanExchangeEnvelope } from '../memory/exchange-lease.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { flowBindingSchema, dataLabelSchema, type DataLabel, type FlowBinding } from '../../shared/data-flow.js';
import type { BotKey } from '../../shared/identity.js';
import type { MemoryKernel, Commit } from '../memory/op-log.js';
import type { OnceGrants, OnceGrant } from './grants.js';
import { canReadLabel, mergeLabels } from './labels.js';
import { MemoryLineage } from './lineage.js';
import { consolidationReadable } from '../memory/consolidation-source.js';

export interface EgressEnvelope { binding: FlowBinding; content: string; label: DataLabel }
export interface DispatchTicket { readonly id: string; state: 'admitted' | 'dispatching' | 'delivered' | 'unknown' | 'cancelled' }
/** A known pre-dispatch refusal; never infer this from a transport exception. */
export class ExportAuthorizationRequired extends Error {
  constructor() { super('Egress requires exact-content user authorization'); }
}
/** Shared policy checker. ManagedOutlets persists actual outlet envelopes and checkpoints. */
export class EgressChecker {
  private stopped = false;
  private readonly tickets = new Map<DispatchTicket, { envelope: EgressEnvelope; grant?: OnceGrant; opId: string }>();
  constructor(readonly kernel: MemoryKernel, readonly grants: OnceGrants,
    private readonly currentBot: (key: BotKey) => boolean) {}
  /** Published copies retain destination and revocation provenance, not the source's private readers. */
  checkGroupCopies(ids: readonly string[], target: FlowBinding['target'], exactExternalGrant = false): void {
    const visited = new Set<string>(), pending = [...ids];
    while (pending.length) {
      const id = pending.pop(); if (!id || visited.has(id)) continue; visited.add(id);
      const row = this.kernel.domain.table('flows').get(id), e = row?.envelope;
      if (!e || row?.state !== 'delivered' || !['group-input', 'group-result'].includes(e.outlet) ||
        e.binding.userScope !== this.kernel.scope.scope.id || e.binding.epoch !== this.kernel.epoch ||
        e.binding.policyRevision !== this.kernel.policyRevision || e.binding.target.kind !== 'group' ||
        (row.grantUse && !this.kernel.snapshot.grantUses.has(row.grantUse))) throw new Error('Group copy unavailable');
      const audience = e.binding.target;
      const permitted = (bot: BotKey) => audience.members.some(m => isDeepStrictEqual(m, bot));
      if (target.kind !== 'external' && (target.kind === 'group' ? target.groupId !== audience.groupId || target.groupCreatedAt !== audience.groupCreatedAt || !target.members.every(permitted)
        : target.kind !== 'bot' || !permitted(target.bot))) throw new Error('Group copy audience changed');
      // Epoch cleanup redacts the envelope. Ordinary source updates cannot revoke an already disclosed immutable copy.
      if (e.label.restrictions.some(r => ['secret', 'revoked', 'pending-cleanup'].includes(r))) throw new Error('Restricted group copy');
      pending.push(...e.label.groupCopies ?? []);
    }
    // A valid immutable group copy can leave its audience only with approval of
    // this exact payload and endpoint. Validate every copy before requesting it.
    if (ids.length && target.kind === 'external' && !exactExternalGrant) throw new ExportAuthorizationRequired();
  }
  check(envelope: EgressEnvelope, grant?: OnceGrant, admitted?: string, signal?: AbortSignal, audience: readonly BotKey[] = [], permit?: GroupPermit): void {
    if (this.stopped) throw new Error('Egress checker stopped');
    signal?.throwIfAborted(); this.kernel.assertReadable(); this.kernel.assertOwnership();
    const b = flowBindingSchema.parse(envelope.binding), l = dataLabelSchema.parse(envelope.label);
    guardExport(this.kernel, b.bot, b.target, envelope.content);
    if ((permit && !cleanGroupEnvelope(this.kernel, envelope, permit, !!grant)) ||
        (!permit && this.kernel.blocked && (grant || !cleanExchangeEnvelope(this.kernel, envelope))) || b.userScope !== this.kernel.scope.scope.id || b.epoch !== this.kernel.epoch ||
      b.policyRevision !== this.kernel.policyRevision || !this.currentBot(b.bot) ||
      this.kernel.snapshot.retired.has(JSON.stringify(b.bot))) throw new Error('Stale egress identity, epoch or policy');
    if (b.target.kind === 'bot' && (!this.currentBot(b.target.bot) ||
      this.kernel.snapshot.retired.has(JSON.stringify(b.target.bot)))) throw new Error('Stale egress target');
    if (b.target.kind === 'group' && b.target.members.some(key => !this.currentBot(key) ||
      this.kernel.snapshot.retired.has(JSON.stringify(key)))) throw new Error('Stale group audience');
    if (!isDeepStrictEqual([...new Set(l.sourceVersions)].sort(), [...new Set(b.sourceVersions)].sort()))
      throw new Error('Unknown egress lineage');
    const sessionId = b.invocation.split('/')[0];
    if (!sessionId || new MemoryLineage(this.kernel).seen(sessionId).some(id => !b.sourceVersions.includes(id)))
      throw new Error('Egress omitted previously observed session lineage');
    const sessionLabel = sessionId ? this.kernel.domain.table('flow_sessions').get(sessionId)?.label : undefined;
    if (!b.sourceVersions.length && !sessionLabel) throw new Error('Unknown egress lineage');
    const lineageStore = new MemoryLineage(this.kernel);
    const committed = lineageStore.versions(b.sourceVersions);
    const heads = this.kernel.snapshot.versions, { forgotten, retired } = this.kernel.snapshot;
    const activeHeads = b.sourceVersions.flatMap(id => {
      const v = committed.get(id);
      return v && heads.get(v.memoryId)?.versionId === id ? [v] : [];
    });
    const reachableAncestors = new Set<string>();
    const ancestorQueue = activeHeads.flatMap(v => v.labels.sourceVersions);
    while (ancestorQueue.length) {
      const ancestorId = ancestorQueue.pop();
      if (!ancestorId || reachableAncestors.has(ancestorId)) continue;
      const ancestor = committed.get(ancestorId);
      if (!ancestor) continue;
      reachableAncestors.add(ancestorId);
      ancestorQueue.push(...ancestor.labels.sourceVersions);
    }
    for (const id of b.sourceVersions) {
      const v = committed.get(id);
      if (!v || forgotten.has(v.memoryId) || !this.kernel.domain.table('payloads').get(v.contentRef))
        throw new Error('Egress source version changed or disappeared');
      const currentHead = heads.get(v.memoryId);
      if (!currentHead || !this.kernel.domain.table('payloads').get(currentHead.contentRef))
        throw new Error('Egress source version changed or disappeared');
      if (currentHead.versionId !== id && !reachableAncestors.has(id))
        throw new Error('Egress source version changed or disappeared');
      if (v.shard !== 'user' && retired.has(JSON.stringify(v.shard)))
        throw new Error('Stale egress identity, epoch or policy');
    }
    const refs = b.sourceVersions.flatMap(id => committed.get(id)?.sourceRefs ?? []);
    if (!isDeepStrictEqual(refs, b.sourceRefs)) throw new Error('Egress source references changed');
    const lineage = b.sourceVersions.length ? lineageStore.label(activeHeads.map(v => v.versionId)) : sessionLabel;
    if (!lineage) throw new Error('Unknown egress lineage');
    const ancestorRestrictions = b.sourceVersions.flatMap((id): DataLabel['restrictions'] => {
      const v = committed.get(id);
      if (!v) return [];
      return !consolidationReadable(this.kernel, v) ? [...v.labels.restrictions, 'revoked'] : v.labels.restrictions;
    });
    const effective = mergeLabels(
      l,
      {
        ...lineage,
        sourceVersions: [...new Set([...lineage.sourceVersions, ...b.sourceVersions])],
        restrictions: [...new Set([...lineage.restrictions, ...ancestorRestrictions])],
      },
      ...(sessionLabel ? [sessionLabel] : []),
    );
    // Validate the supplied exact grant before it can authorize a group-copy export.
    if (grant) this.grants.check(grant, b, envelope.content, admitted);
    this.checkGroupCopies(effective.groupCopies ?? [], b.target, Boolean(grant));
    if (lineage.sourceVersions.some(id => !b.sourceVersions.includes(id)) ||
      effective.sourceVersions.some(id => !b.sourceVersions.includes(id)) ||
      effective.restrictions.some(r => ['revoked', 'pending-cleanup', 'secret'].includes(r))) throw new Error('Restricted egress source');
    const readable = b.target.kind === 'bot' && canReadLabel(effective, b.target.bot);
    const group = b.target.kind === 'group' && b.target.members.every(key => canReadLabel(effective, key));
    const inDomain = b.target.kind === 'shared' && effective.readers === 'shared';
    if (!readable && !group && !inDomain && !grant) throw new ExportAuthorizationRequired();
    // Audience preflight is an additional constraint. Never substitute a reader for the actual recipient.
    for (const reader of audience) {
      if (!this.currentBot(reader) || retired.has(JSON.stringify(reader)) || !canReadLabel(effective, reader))
        throw new ExportAuthorizationRequired();
      this.checkGroupCopies(effective.groupCopies ?? [], { kind: 'bot', bot: reader });
    }
    // no-egress forbids external export unless this exact payload/destination was explicitly approved.
    if (b.target.kind === 'external' && !grant) throw new Error('Shared is not public');
  }
  async admit(envelope: EgressEnvelope, build: () => Commit, grant?: OnceGrant, signal?: AbortSignal): Promise<DispatchTicket> {
    const snapshot = structuredClone(envelope);
    const op = await this.kernel.transact(() => {
      this.check(snapshot, grant, undefined, signal);
      const input = build();
      if (input.grantUse || input.quotaCharge || input.autoPolicy) throw new Error('Egress command contains foreign authorization');
      if (input.versions?.some(v => v.labels.readers === 'shared')) throw new Error('Use exact memory confirmation for promotion');
      return { ...input, ...(grant ? { grantUse: grant.id } : {}) };
    });
    if (grant) this.grants.admitted(grant, op.opId);
    const ticket: DispatchTicket = { id: randomUUID(), state: 'admitted' };
    this.tickets.set(ticket, { envelope: snapshot, grant, opId: op.opId }); return ticket;
  }
  async dispatch<T>(ticket: DispatchTicket, send: (envelope: EgressEnvelope) => Promise<T>, signal?: AbortSignal): Promise<T> {
    const row = this.tickets.get(ticket);
    if (!row || ticket.state !== 'admitted') throw new Error('Dispatch ticket already used or unknown');
    try {
      const pending = await this.kernel.serial(() => {
        if (ticket.state !== 'admitted') throw new Error('Dispatch already started');
        this.check(row.envelope, row.grant, row.grant ? row.opId : undefined, signal);
        ticket.state = 'dispatching';
        // Invoke immediately after the second check, before yielding the queue. Do not await the transport under the queue.
        return { sent: send(structuredClone(row.envelope)) };
      });
      const result = await pending.sent; ticket.state = 'delivered'; return result;
    } catch (error) { ticket.state = (ticket.state as DispatchTicket['state']) === 'dispatching' ? 'unknown' : 'cancelled'; throw error; }
  }
  close(): void { this.stopped = true; for (const ticket of this.tickets.keys()) if (ticket.state === 'admitted') ticket.state = 'cancelled';
    this.tickets.clear(); this.grants.close(); }
}
