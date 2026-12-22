import { guardExport } from '../owned-skills/privacy.js';
import type { GroupPermit } from '../groups/cleanup-admission.js';
import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { DataLabel, EgressTarget } from '../../shared/data-flow.js';
import { flowEnvelopeSchema, flowRecordSchema, type FlowEnvelope, type FlowRecord, type Outlet } from '../../shared/managed-flow.js';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { envelopeSchema } from '../../shared/messaging.js';
import { ExportAuthorizationRequired, type EgressChecker } from './egress.js';
import { fullAccess } from '../common/confirmations.js';
import type { OnceGrant } from './grants.js';
import { MemoryLineage } from './lineage.js';
import { mergeLabels } from './labels.js';
export interface NotificationCopyRef {operationId:string;sessionId?:string;flowId?:string;}
export interface ProactiveGroupCopyRef {
  flowId?: string;
  sessionId?: string;
  outlet: 'group-input' | 'group-result';
}

/** Durable outlet state in the existing memory domain. No replay of uncertain native side effects. */
/** Text-only content blocks read as plain text in approval prompts; anything else stays the exact payload. */
export function readableExport(content: string): string {
  let parsed: unknown;
  try { parsed = JSON.parse(content); } catch { return content; }
  if (!Array.isArray(parsed) || !parsed.length) return content;
  const texts: string[] = [];
  for (const part of parsed) {
    if (typeof part !== 'object' || part === null || (part as { type?: unknown }).type !== 'text') return content;
    const text = (part as { text?: unknown }).text;
    if (typeof text !== 'string') return content;
    texts.push(text);
  }
  return texts.join('\n\n');
}

export class ManagedOutlets {
  private stopped = false;
  private readonly lifetime = new AbortController();
  private readonly groupPermits = new Map<string, GroupPermit>();
  private readonly permissions = new Map<string, OnceGrant>();
  private readonly pending = new Set<Promise<unknown>>();
  constructor(readonly checker: EgressChecker) {}
  get kernel() { return this.checker.kernel; }
  private signal(input?: AbortSignal) { return AbortSignal.any([this.lifetime.signal, ...(input ? [input] : [])]); }
  stop() { this.stopped = true; this.lifetime.abort(new Error('Outlet owner stopped')); }
  async recover() {
    await this.kernel.serial(async () => {
      for (const [id, row] of this.kernel.domain.table('flows').entries()) {
        if (row.state === 'dispatching') await this.put({ ...row, state: 'unknown' });
        // Native grants are process-local. Unattempted rows may contain a lost permission too.
        else if (row.state === 'admitted' && row.grantUse) await this.put({ ...row, state: 'cancelled' });
        if (!row.envelope) this.permissions.delete(id);
      }
    });
  }
  async inherit(sessionId: string, label: DataLabel): Promise<void> {
    await this.kernel.serial(async () => {
      this.kernel.assertReadable(); this.kernel.assertOwnership();
      const old = this.kernel.domain.table('flow_sessions').get(sessionId)?.label;
      const next = old ? mergeLabels(old, label) : label;
      const committed = next.readers === 'shared' ? new MemoryLineage(this.kernel).versions(next.sourceVersions) : undefined;
      const receiptVersions = committed
        ? next.sourceVersions.filter(versionId => committed.get(versionId)?.scope !== 'private')
        : next.sourceVersions;
      if (old && isDeepStrictEqual(old, next) && receiptVersions.every(versionId =>
        new MemoryLineage(this.kernel).seen(sessionId).includes(versionId))) return;
      await this.kernel.domain.table('flow_sessions').put(sessionId, { sessionId, label: next });
      const id = randomUUID();
      await this.kernel.domain.table('receipts').put(id, { id, sessionId, versionIds: receiptVersions,
        epoch: this.kernel.epoch, state: 'read' });
    });
  }
  label(sessionId: string): DataLabel {
    const lineage = new MemoryLineage(this.kernel), seen = lineage.seen(sessionId);
    const persisted = this.kernel.domain.table('flow_sessions').get(sessionId)?.label;
    const labels = [...(persisted ? [persisted] : []), ...(seen.length ? [lineage.label(seen)] : [])];
    if (!labels.length) throw new Error('Unknown session lineage');
    return mergeLabels(...labels);
  }
  draft(outlet: Outlet, bot: BotKey, sessionId: string, call: string, target: EgressTarget, content: string, extraVersions: string[] = []): FlowEnvelope {
    guardExport(this.kernel, bot, target, content);
    const label = extraVersions.length ? mergeLabels(this.label(sessionId), new MemoryLineage(this.kernel).label(extraVersions)) : this.label(sessionId), ids = [...new Set(label.sourceVersions)];
    const committed = new MemoryLineage(this.kernel).versions(ids);
    const sourceRefs = ids.flatMap(id => committed.get(id)?.sourceRefs ?? []);
    return flowEnvelopeSchema.parse({ outlet, content, label, binding: {
      userScope: this.kernel.scope.scope.id, bot, invocation: `${sessionId}/${call}`, payloadVersion: randomUUID(),
      sourceVersions: ids, sourceRefs, target,
      epoch: this.kernel.epoch, policyRevision: this.kernel.policyRevision,
    } });
  }
  /** Whether sharing this envelope needs the user's exact-content confirmation. Other refusals still throw. */
  confirmationNeeded(envelope: FlowEnvelope, signal: AbortSignal, requireConfirmation = false): boolean {
    signal = this.signal(signal); signal.throwIfAborted();
    try {
      this.checker.check(envelope, undefined, undefined, signal);
      return requireConfirmation;
    } catch (error) {
      if (!/authorization|Shared is not public/.test(String(error))) throw error;
      return true;
    }
  }
  /** Data export approval is distinct from generic native tool execution approval. */
  async request(agent: Agent, envelope: FlowEnvelope, signal: AbortSignal, requireConfirmation = false): Promise<OnceGrant | undefined> {
    signal = this.signal(signal); signal.throwIfAborted();
    if (!this.confirmationNeeded(envelope, signal, requireConfirmation)) return;
    const approval = agent.ctx.get('approval');
    if (!approval || agent.session.id !== envelope.binding.invocation.split('/')[0]) throw new Error('No export approval context');
    // Desktop 「完全权限」: the Bot decides what it shares with another Bot. The once grant still
    // binds this exact content and target; external targets keep their confirmation.
    if (envelope.binding.target.kind === 'bot' && fullAccess(agent)) {
      const grant = this.checker.grants.issue(envelope.binding, envelope.content);
      this.checker.check(envelope, grant, undefined, signal); return grant;
    }
    const describe = (dictionary: typeof en) => {
      const target = envelope.binding.target;
      if (envelope.outlet === 'message' && target.kind === 'bot') {
        const { envelope: message } = JSON.parse(envelope.content);
        const packet = envelopeSchema.parse(message);
        if (!packet.content || !sameBot(packet.from, envelope.binding.bot) || !sameBot(packet.to, target.bot))
          throw new Error('Message approval destination or body changed');
        const display = (name: string, id: string) => JSON.stringify(name === id ? id : `${name} (${id})`);
        const values = { from: display(packet.fromDisplay.name, packet.from.botId),
          to: display(packet.toDisplay.name, packet.to.botId), content: packet.content };
        return dictionary.tools['dataFlow.message.approval'].replace(/\{(from|to|content)\}/g,
          (_, key: keyof typeof values) => values[key]);
      }
      if (target.kind === 'bot') {
        // Show a Bot target and plain text blocks readably; the grant still binds the exact serialized payload.
        return dictionary.tools[envelope.outlet === 'delegate-input' ? 'dataFlow.delegate.approval' : 'dataFlow.export.approval']
          .replace('{target}', () => target.bot.botId).replace('{content}', () => readableExport(envelope.content));
      }
      return dictionary.tools['dataFlow.export.approval']
        .replace('{target}', () => JSON.stringify(target)).replace('{content}', () => envelope.content);
    };
    const displayReason = { en: describe(en), zh: describe(zh) };
    const outcome = await approval.request({ agent, toolName: `dsh_bot_export_${envelope.outlet}`,
      reason: displayReason.en, displayReason, signal });
    signal.throwIfAborted();
    if (outcome !== 'allowed-once') throw new Error('Data export not approved');
    const grant = this.checker.grants.issue(envelope.binding, envelope.content);
    this.checker.check(envelope, grant, undefined, signal); return grant;
  }
  async admit(envelope: FlowEnvelope, grant?: OnceGrant, signal?: AbortSignal, group?: GroupPermit): Promise<string> {
    signal = this.signal(signal); signal.throwIfAborted();
    const parsed = flowEnvelopeSchema.parse(envelope), id = randomUUID();
    // Grant consumption shares the single authoritative ops commit point; interrupted row write cannot reuse it.
    if (grant) {
      const op = await this.kernel.transact(() => {
        this.checker.check(parsed, grant, undefined, signal, undefined, group);
        return { opId: id, kind: 'cleanup', subjectIds: [], expectedRevision: this.kernel.seq,
          forgetEpoch: this.kernel.epoch, grantUse: grant.id };
      });
      this.checker.grants.admitted(grant, op.opId); this.permissions.set(id, grant);
    }
    await this.kernel.serial(async () => {
      this.check(parsed, grant, grant ? id : undefined, signal, group);
      await this.put({ id, state: 'admitted', envelope: parsed, ...(grant ? { grantUse: grant.id } : {}) });
      if (group) this.groupPermits.set(id, group);
    });
    return id;
  }
  /** Pending bodies are not admitted and cannot be dispatched, including after restart. */
  async holdForReview(envelope: FlowEnvelope, signal?: AbortSignal, group?: GroupPermit): Promise<string> {
    const id = randomUUID();
    await this.kernel.serial(async () => {
      this.reviewable(envelope, signal, group);
      await this.put({ id, state: 'awaiting-approval', envelope });
    });
    return id;
  }
  private reviewable(envelope: FlowEnvelope, signal?: AbortSignal, group?: GroupPermit) {
    try { this.check(envelope, undefined, undefined, this.signal(signal), group); }
    catch (error) { if (!(error instanceof ExportAuthorizationRequired)) throw error; }
  }
  review(id: string, signal?: AbortSignal, group?: GroupPermit) {
    const row = this.get(id);
    if (row.state !== 'awaiting-approval' || !row.envelope) throw new Error('Export review unavailable');
    this.reviewable(row.envelope, signal, group);
    return { envelope: row.envelope, digest: createHash('sha256').update(JSON.stringify(row.envelope)).digest('hex') };
  }
  /** Only the owner-facing group decision endpoint calls this, never a model tool. */
  async approveReview(id: string, digest: string, signal?: AbortSignal, group?: GroupPermit) {
    const envelope = await this.kernel.serial(async () => {
      const review = this.review(id, signal, group);
      if (review.digest !== digest) throw new Error('Export review changed');
      // Consume the review before issuing any grant. A crash cannot replay the decision.
      await this.put({ id, state: 'cancelled', envelopeDigest: digest, redactedAt: Date.now() });
      return review.envelope;
    });
    const grant = this.checker.grants.issue(envelope.binding, envelope.content);
    return this.admit(envelope, grant, signal, group);
  }
  async rejectReview(id: string) {
    await this.kernel.serial(async () => {
      const row = this.get(id);
      if (row.state === 'cancelled' && !row.envelope && row.redactedAt !== undefined && !row.envelopeDigest) return;
      if (row.state !== 'awaiting-approval') throw new Error('Export review unavailable');
      await this.put({ id, state: 'cancelled', redactedAt: Date.now() });
    });
  }
  async persist<T>(id: string, save: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.kernel.serial(async () => {
      const row = this.get(id);
      if (!row.envelope || row.state !== 'admitted') throw new Error('Outlet persistence denied');
      this.check(row.envelope, this.permissions.get(id), row.grantUse ? id : undefined, signal, this.groupPermits.get(id));
      return save();
    });
  }
  private check(envelope: FlowEnvelope, grant?: OnceGrant, id?: string, signal?: AbortSignal, group?: GroupPermit) {
    if (this.stopped) throw new Error('Outlet owner stopped');
    const session = envelope.binding.invocation.split('/')[0];
    if (!session) throw new Error('Missing outlet session');
    const current = this.label(session);
    if (!isDeepStrictEqual(mergeLabels(envelope.label, current), envelope.label)) throw new Error('Session lineage changed');
    this.checker.check(envelope, grant, id, signal, undefined, group);
  }
  get(id: string): FlowRecord {
    const row = this.kernel.domain.table('flows').get(id);
    if (!row) throw new Error('Missing outlet envelope'); return structuredClone(row);
  }
  /** Reopen only a delivered B→A result for the same A. Revalidate lineage and hard
   * denials; the consumed exact grant covers the original private delivery only. */
  deliveredBotResult(id: string, sender: BotKey, recipient: BotKey, permit?: GroupPermit): FlowEnvelope {
    const row = this.get(id), e = row.envelope;
    if (row.id !== id || row.state !== 'delivered' || !e || e.outlet !== 'group-result' || !sameBot(e.binding.bot, sender) ||
      e.binding.target.kind !== 'bot' || !sameBot(e.binding.target.bot, recipient) ||
      (row.grantUse && (!this.kernel.snapshot.grantUses.has(row.grantUse) || this.kernel.domain.table('ops').get(id)?.grantUse !== row.grantUse)))
      throw new Error('Unavailable Bot handoff');
    try { this.check(e, undefined, undefined, this.signal(), permit); }
    catch (error) { if (!(error instanceof ExportAuthorizationRequired) || !row.grantUse) throw error; }
    return e;
  }
  async validate(id: string, content?: string, signal?: AbortSignal): Promise<void> {
    await this.kernel.serial(() => {
      const row = this.get(id);
      if (!row.envelope || row.state !== 'admitted' || (content !== undefined && row.envelope.content !== content))
        throw new Error('Outlet held, attempted or payload changed');
      this.check(row.envelope, this.permissions.get(id), row.grantUse ? id : undefined, signal, this.groupPermits.get(id));
    });
  }
  dispatch<T>(id: string, send: (envelope: FlowEnvelope, signal: AbortSignal) => T | Promise<T>, signal?: AbortSignal,
    beforeAttempt?: () => Promise<void>): Promise<T> {
    const task = this.dispatchInternal(id, send, this.signal(signal), beforeAttempt);
    this.pending.add(task); void task.finally(() => this.pending.delete(task)).catch(() => {}); return task;
  }
  private async dispatchInternal<T>(id: string, send: (envelope: FlowEnvelope, signal: AbortSignal) => T | Promise<T>, signal?: AbortSignal,
    beforeAttempt?: () => Promise<void>): Promise<T> {
    let attempted = false, refused = false;
    try {
      const result = await this.kernel.serial(async () => {
        const row = this.get(id);
        if (!row.envelope || row.state !== 'admitted') throw new Error('Outlet already attempted or held');
        const envelope = row.envelope, grant = this.permissions.get(id);
        this.check(envelope, grant, row.grantUse ? id : undefined, signal, this.groupPermits.get(id));
        await this.put({ ...row, state: 'dispatching' });
        // This check runs under the ledger queue and must not reacquire it.
        if (beforeAttempt) {
          try { await beforeAttempt(); }
          catch (error) { refused = true; throw error; }
        }
        // Awaiting can observe cancellation or identity changes. Invoke transport before yielding again.
        this.check(envelope, grant, row.grantUse ? id : undefined, signal, this.groupPermits.get(id)); attempted = true;
        return { pending: Promise.resolve(send(structuredClone(envelope), this.signal(signal))) };
      });
      const value = await result.pending;
      await this.kernel.serial(async () => {
        const row = this.get(id); if (row.state === 'dispatching') await this.put({ ...row, state: 'delivered' });
      });
      this.permissions.delete(id); return value;
    } catch (error) {
      await this.kernel.serial(async () => {
        const row = this.get(id);
        if (row.state === 'admitted' || row.state === 'dispatching') {
          const envelope = row.envelope;
          // A rejected final check can follow a completed source forget.
          // Drop the staged body before propagating that known refusal.
          await this.put({ ...row, state: attempted ? 'unknown' : 'cancelled', ...(refused && envelope ? {
            envelope: undefined,
            envelopeDigest: createHash('sha256').update(JSON.stringify(envelope)).digest('hex'),
            redactedAt: Date.now(),
          } : {}) });
        }
      });
      this.permissions.delete(id); throw error;
    } finally { this.groupPermits.delete(id); }
  }
  private notificationCopies(refs:readonly NotificationCopyRef[]) {
    return [...this.kernel.domain.table('flows').entries()].flatMap(([,row])=>{
      const ref=refs.find(ref=>row.id===ref.flowId || (row.envelope && ['notify-record','notify-send'].includes(row.envelope.outlet) && ref.sessionId &&
        [ref.operationId,`${ref.operationId}:display`,`${ref.operationId}:send`].some(call=>row.envelope?.binding.invocation===`${ref.sessionId}/${call}`)));
      return ref ? [{row,ref}] : [];
    });
  }
  /** Core operation IDs also locate retained envelopes whose visible notice has
   * already expired. Match both the serialized proactive source and invocation. */
  proactiveNotificationCopyRefs(operationIds:readonly string[]):NotificationCopyRef[] {
    const operations=new Set(operationIds),refs:NotificationCopyRef[]=[];
    for(const [,row] of this.kernel.domain.table('flows').entries()){
      const envelope=row.envelope;
      if(!envelope||!['notify-record','notify-send'].includes(envelope.outlet))continue;
      let source:{kind?:unknown;sessionId?:unknown}|undefined;
      try{source=(JSON.parse(envelope.content) as {source?:typeof source}).source;}catch{continue;}
      if(!source||!['proactive','proactive-review'].includes(String(source.kind))||typeof source.sessionId!=='string')continue;
      const prefix=`${source.sessionId}/`;
      if(!envelope.binding.invocation.startsWith(prefix))continue;
      const invocation=envelope.binding.invocation.slice(prefix.length);
      const candidates=[invocation,...(envelope.outlet==='notify-send'&&/:(display|send)$/.test(invocation)?[invocation.replace(/:(display|send)$/,'')]:[])];
      const operationId=candidates.find(candidate=>operations.has(candidate));
      if(operationId)refs.push({operationId,sessionId:source.sessionId,flowId:row.id});
    }
    return refs;
  }
  notificationCopyStatus(refs:readonly NotificationCopyRef[]) {
    return [...new Set(this.notificationCopies(refs).filter(({row})=>row.state==='dispatching'||row.state==='unknown').map(({ref})=>ref.operationId))];
  }
  async purgeNotificationCopies(refs:readonly NotificationCopyRef[]) {
    return this.kernel.serial(async()=>{
      this.kernel.assertReadable();this.kernel.assertOwnership();
      const rows=this.notificationCopies(refs),blockedOperationIds=[...new Set(rows.filter(({row})=>row.state==='dispatching'||row.state==='unknown').map(({ref})=>ref.operationId))];
      if(blockedOperationIds.length)return {purged:0,blockedOperationIds};
      const purged = await this.redactBodies(rows.map(({ row }) => row));
      return {purged,blockedOperationIds:[]};
    });
  }
  /** Group records own the turn/delivery IDs. Only their exact managed copies
   * are redacted here, without rewriting a native root or child session. */
  purgeProactiveGroupCopies(assignmentIds: ReadonlySet<string>, refs: ReadonlyMap<string, ProactiveGroupCopyRef>,
    mode: 'check' | 'purge' = 'purge') {
    return this.kernel.serial(async () => {
      this.kernel.assertReadable(); this.kernel.assertOwnership();
      const copies: FlowRecord[] = [];
      for (const [callId, ref] of refs) {
        if (!ref.flowId) continue;
        const row = this.kernel.domain.table('flows').get(ref.flowId);
        if (!row) return false;
        if (row.envelope && (!ref.sessionId || row.envelope.outlet !== ref.outlet ||
            row.envelope.binding.invocation !== `${ref.sessionId}/${callId}`)) return false;
      }
      for (const [, row] of this.kernel.domain.table('flows').entries()) {
        const envelope = row.envelope;
        if (!envelope || (envelope.outlet !== 'group-input' && envelope.outlet !== 'group-result')) continue;
        const callId = envelope.binding.invocation.split('/').at(-1);
        const ref = callId && refs.get(callId);
        if (ref) {
          if (ref.outlet !== envelope.outlet || ref.flowId && row.id !== ref.flowId || !ref.sessionId ||
              `${ref.sessionId}/${callId}` !== envelope.binding.invocation ||
              row.state === 'dispatching' || row.state === 'unknown') return false;
          copies.push(row);
        } else if (envelope.outlet === 'group-input') {
          // A root envelope can be committed before the associated turn.
          // An unmatched proactive root is evidence of an incomplete scope.
          let source: { kind?: unknown; assignmentId?: unknown } | undefined;
          try { source = (JSON.parse(envelope.content) as { source?: typeof source } | null)?.source; } catch { continue; }
          if (source?.kind === 'dsh-bot-group-proactive' &&
              typeof source.assignmentId === 'string' && assignmentIds.has(source.assignmentId)) return false;
        }
      }
      if (mode === 'purge') await this.redactBodies(copies);
      return true;
    });
  }
  private async redactBodies(rows: readonly FlowRecord[]) {
    let purged = 0;
    for (const row of rows) {
      if (!row.envelope) continue;
      const envelopeDigest = createHash('sha256').update(JSON.stringify(row.envelope)).digest('hex');
      await this.put({ ...row, state: row.state === 'admitted' ? 'cancelled' : row.state, envelope: undefined, envelopeDigest, redactedAt: Date.now() });
      this.groupPermits.delete(row.id); this.permissions.delete(row.id); purged++;
    }
    return purged;
  }
  private put(row: FlowRecord) { return this.kernel.domain.table('flows').put(row.id, flowRecordSchema.parse(row)); }
  async close() { this.stop(); await Promise.allSettled([...this.pending]); this.groupPermits.clear(); this.permissions.clear(); }
}
