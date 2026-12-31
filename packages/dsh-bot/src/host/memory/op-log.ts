import { defaultRetrievalConfig, type Config as RetrievalConfig } from './retrieval-config.js';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { sameBot } from '../../shared/identity.js';
import { independentPrivateCleanups } from './cleanup-scope.js';
import { metaSchema, opSchema, type MemoryOp } from '../../shared/memory-ops.js';
import { payloadSchema, type MemoryPayload, type MemoryVersion } from '../../shared/memory-v2.js';
import type { MemoryDomain } from './domain-v2.js';
import type { Session } from '@deepseek-ai/dsh-session';
import type { ForgetJob } from '../../shared/memory-forget.js';
import { applyOp, emptyProjection, rebuild, persistProjection, type Projection } from './projection.js';

const jsonValue = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export type Commit = Omit<MemoryOp, 'seq' | 'versions' | 'payloadRefs' | 'receiptRefs'> & {
  versions?: MemoryVersion[]; payloads?: Record<string, MemoryPayload>;
};
/** One queue for durable memory admission, commits and barriers. Not a cross-process lock. */
export class MemoryKernel {
  private tail: Promise<unknown> = Promise.resolve();
  private state: Projection = emptyProjection();
  private writingStop?: Promise<void>;
  /** Native steps can wait for a stop to settle, then check the published state. */
  get settlingStop(): Promise<void> | undefined { return this.writingStop; }
  frozen = true;
  stopped = false;
  cacheFailures = 0;
  readonly listeners = new Set<(pendingStop?: ForgetJob) => void>();
  constructor(readonly domain: MemoryDomain, private readonly assertOwner: () => void,
    readonly retrievalConfig: RetrievalConfig = defaultRetrievalConfig) {}

  async recover(timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone): Promise<void> {
    await this.serial(async () => {
      this.assertOwner();
      if (!this.domain.table('meta').get('scope')) {
        if (this.domain.table('ops').size || this.domain.table('migration').size) throw new Error('Missing durable memory UserScope');
        await this.domain.table('meta').put('scope', metaSchema.parse({
          scope: { id: randomUUID(), createdAt: Date.now() }, policyRevision: 1, quotaTimeZone: timeZone,
        }));
      }
      this.state = rebuild(this.domain);
      // Forget intent is authority even when the barrier cache write was interrupted.
      for (const [, op] of this.domain.table('ops').entries()) if (op.kind === 'forget' && !this.domain.table('barriers').get(op.opId)) {
        await this.domain.table('barriers').put(op.opId, { id: op.opId, epoch: op.forgetEpoch, targets: op.subjectIds,
          affectedSessionIds: [], state: 'blocked', scope: 'private', previewRevision: op.seq - 1, receipts: [] });
      }
      await persistProjection(this.domain, this.state);
      this.frozen = false;
    });
  }
  get snapshot(): Projection { this.assertReadable(); return this.state; }
  get scope() {
    const meta = this.domain.table('meta').get('scope');
    if (!meta) throw new Error('Memory scope is not ready'); return meta;
  }
  get epoch(): number { return this.state.epoch; }
  get seq(): number { return this.state.seq; }
  get blocked(): boolean {
    // A native Agent can outlive this generation of its Bot plugin.
    if (this.frozen || this.stopped) return true;
    const jobs = this.domain.table('forget_jobs');
    return [...this.domain.table('barriers').entries()].some(([id, b]) => b.state !== 'verified' && !this.contextRecovery(jobs.get(id))) ||
      [...jobs.entries()].some(([, job]) => job.phase !== 'verified' && !this.contextRecovery(job));
  }
  private contextRecovery(job: ForgetJob | undefined) {
    const recovery = job?.contextRecovery;
    if (!job || !recovery || job.phase !== 'stopped' || job.choice !== 'stop' || job.epoch > this.epoch ||
      !recovery.at || !recovery.sessions.length) return;
    const op = this.domain.table('ops').get(job.id), barrier = this.domain.table('barriers').get(job.id);
    if (op?.kind !== 'forget' || op.forgetEpoch !== job.epoch || barrier?.epoch !== job.epoch ||
      !isDeepStrictEqual(op.subjectIds, job.targets)) return;
    const ids = [...recovery.sessions.map(row => row.id), ...recovery.projections], known = new Set(ids);
    if (known.size !== ids.length || ids.length !== job.sessionIds.length || job.sessionIds.some(id => !known.has(id))) return;
    if (recovery.projections.some(id => this.domain.table('flow_sessions').get(id)?.sessionId !== id)) return;
    return recovery;
  }
  get contextsRecovered(): boolean {
    return [...this.domain.table('forget_jobs').entries()].some(([, job]) => this.contextRecovery(job));
  }
  /** Only new, unseeded children after every retained stop may use the recovered group path. */
  isFreshAfterRecovery(session: Session): boolean {
    if (session.header.isSeeded !== false || session.header.origin !== 'subagent' || this.blocked) return false;
    const jobs = [...this.domain.table('forget_jobs').entries()];
    return jobs.length > 0 && jobs.every(([, job]) => {
      const recovery = this.contextRecovery(job);
      return !!recovery && session.header.createdAt > recovery.at && !job.sessionIds.includes(session.id);
    });
  }
  assertSessionContext(session: Session): void {
    for (const [, job] of this.domain.table('forget_jobs').entries()) {
      const recovery = this.contextRecovery(job);
      if (!recovery) continue;
      const marker = recovery.sessions.find(row => row.id === session.id);
      if (!marker && !session.header.isSeeded && session.header.createdAt > recovery.at) continue;
      if (marker && session.snapshotEvents().some(event => event.type === 'user/message' &&
        event.data.id === marker.markerId && event.data.source.kind === 'dsh-bot-memory-forget' &&
        event.data.source.summary === 'Legacy context rebuilt')) continue;
      throw new Error('Legacy memory context has not been rebuilt');
    }
  }
  assertReadable(): void {
    if (this.frozen || this.stopped) throw new Error('Memory unavailable: reconciliation required');
  }
  assertOwnership(): void { this.assertOwner(); }
  serial<T>(operation: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(operation); this.tail = result.catch(() => {}); return result;
  }
  get policyRevision(): number { return this.state.autoPolicy?.revision ?? this.scope.policyRevision; }
  transact(build: () => Commit): Promise<MemoryOp> { return this.serial(() => this.commitNow(build())); }
  async commit(input: Commit, beforeCommit?: () => Promise<void>): Promise<MemoryOp> {
    return this.serial(() => this.commitNow(input, beforeCommit));
  }
  /** A new owner-authored private row has no session input to replay. Recheck
   * both the operation and all cleanup evidence inside the commit queue. */
  private independentManualCreate(op: MemoryOp, payloads: Record<string, MemoryPayload>): boolean {
    const [v] = op.versions;
    if (v?.scope !== 'private' || op.versions.length !== 1 || v.revision !== 1 || v.status !== 'active' ||
        v.consolidation || v.provenance.channel !== 'management' || !sameBot(v.provenance.bot, v.ownerBotKey) ||
        op.owner || op.grantUse || op.autoPolicy || op.quotaCharge ||
        !isDeepStrictEqual(op.subjectIds, [v.memoryId]) || !isDeepStrictEqual(op.payloadRefs, [v.contentRef]) ||
        !isDeepStrictEqual(v.sourceRefs, [{ managementOpId: op.opId }])) return false;
    const trust = op.kind === 'accept' ? 'user_confirmed' : op.kind === 'propose' ? 'candidate' : undefined;
    const owner = v.ownerBotKey, payload = payloads[v.contentRef], row = payload?.legacy;
    if (v.trust !== trust || !isDeepStrictEqual(v.labels, {
      readers: [owner], originTrust: trust, sourceVersions: [], restrictions: ['no-egress'], grants: [],
    }) || !payload || !row || row.id !== v.memoryId || row.botId !== owner.botId || row.source?.by !== 'user' ||
        row.source.sessionId !== undefined || payload.sourceExcerpt !== undefined || payload.confirmation !== undefined ||
        this.state.retired.has(JSON.stringify(owner)) || this.state.versions.has(v.memoryId) ||
        this.state.forgotten.has(v.memoryId) || this.domain.table('payloads').get(v.contentRef)) return false;
    const proof = independentPrivateCleanups(this, new Set([owner.botId]), new Set());
    if (!proof || proof.versions.has(v.versionId)) return false;
    for (const old of proof.versions.values()) if (old.contentRef === v.contentRef) return false;
    return true;
  }
  private async commitNow(input: Commit, beforeCommit?: () => Promise<void>): Promise<MemoryOp> {
    let finishStop: (() => void) | undefined;
    try {
      this.assertReadable();
      this.assertOwner();
      const payloads = Object.fromEntries(Object.entries(input.payloads ?? {}).map(([id, p]) => [id, jsonValue(payloadSchema.parse(p))]));
      const old = this.domain.table('ops').get(input.opId);
      const { payloads: _payloads, ...header } = input;
      const op = jsonValue(opSchema.parse({ ...header, seq: old?.seq ?? this.state.seq + 1,
        versions: input.versions ?? [], payloadRefs: Object.keys(payloads), receiptRefs: [] }));
      if (old) {
        if (!isDeepStrictEqual(old, op) || Object.entries(payloads).some(([id, p]) =>
          !isDeepStrictEqual(this.domain.table('payloads').get(id), p))) throw new Error('Memory opId reused with different or erased parameters');
        return structuredClone(old);
      }
      const disabling = op.kind === 'policy' && op.autoPolicy?.enabled === false;
      if (this.blocked && !disabling && !['forget', 'cleanup', 'retire_shard'].includes(op.kind) &&
          (beforeCommit || !this.independentManualCreate(op, payloads)))
        throw new Error('Memory cleanup pending; writes blocked');
      if (input.forgetEpoch !== this.state.epoch + Number(input.kind === 'forget')) throw new Error('Stale memory epoch');
      if (input.expectedRevision !== this.state.seq) throw new Error('Memory revision conflict');
      await beforeCommit?.();
      if (!Number.isSafeInteger(op.seq)) throw new Error('Memory sequence exhausted');
      if (op.versions.some(v => v.userScope !== this.scope.scope.id || !op.subjectIds.includes(v.memoryId) ||
        (!payloads[v.contentRef] && !this.domain.table('payloads').get(v.contentRef)))) throw new Error('Invalid memory version references');
      const next = applyOp(this.state, op);
      for (const [id, payload] of Object.entries(payloads)) {
        const previous = this.domain.table('payloads').get(id);
        if (previous && !isDeepStrictEqual(previous, payload)) throw new Error('Payload identity conflict');
        await this.domain.table('payloads').put(id, payload);
      }
      let stop: ForgetJob | undefined;
      if (op.kind === 'forget') {
        const intent = this.domain.table('forget_jobs').get(op.opId);
        if (!intent) {
          const sessionIds = [...new Set([...this.domain.table('receipts').entries()]
            .filter(([, r]) => r.state === 'read').map(([, r]) => r.sessionId))];
          stop = { id: op.opId, targets: op.subjectIds,
            sessionIds, epoch: op.forgetEpoch, revision: op.expectedRevision, choice: 'stop', phase: 'intent',
            reasons: [], historyVerified: [], copiesVerified: false };
        } else if (intent.choice === 'stop' && intent.phase === 'intent' && intent.id === op.opId &&
            intent.epoch === op.forgetEpoch && intent.revision === op.expectedRevision &&
            isDeepStrictEqual(intent.targets, op.subjectIds)) {
          stop = intent;
        }
        // Notify synchronously while the old projection can still identify affected
        // readers. Freeze before the first await. Strong cleanup has no exception.
        if (stop) {
          this.writingStop = new Promise<void>(resolve => { finishStop = resolve; });
          this.publish(stop);
        }
        this.frozen = true;
        if (!stop) this.publish();
        if (!intent && stop) {
          try { await this.domain.table('forget_jobs').put(op.opId, stop); }
          catch (error) { this.publish(); throw error; }
        }
      }
      try { this.assertOwner(); await this.domain.table('ops').put(op.opId, op); }
      catch (cause) {
        this.frozen = true;
        this.publish();
        throw new Error('Memory commit outcome unknown; reopen and reconcile this opId', { cause });
      }
      this.state = next;
      if (op.kind === 'forget') {
        try {
          await this.domain.table('barriers').put(op.opId, { id: op.opId, epoch: op.forgetEpoch, targets: op.subjectIds,
            affectedSessionIds: [], state: 'blocked', scope: 'private', previewRevision: op.expectedRevision, receipts: [] });
          // Readers first see the new projection with its matching settled stop.
          if (stop) await this.domain.table('forget_jobs').put(op.opId, { ...stop, phase: 'stopped' });
          this.frozen = false;
        } catch (cause) { this.publish(); throw new Error('Forget committed; barrier recovery required', { cause }); }
      }
      this.publish();
      try {
        // A disposable watermark is useful only at recovery/erasure, never on the ordinary commit path.
        if (op.kind === 'forget') await persistProjection(this.domain, next);
      } catch { this.cacheFailures++; }
      return structuredClone(op);
    } finally {
      this.writingStop = undefined;
      finishStop?.();
    }
  }
  private publish(pendingStop?: ForgetJob): void { for (const listener of this.listeners) listener(pendingStop); }
  async close(): Promise<void> { this.stopped = true; this.publish(); await this.tail; await this.domain.close(); }
}
