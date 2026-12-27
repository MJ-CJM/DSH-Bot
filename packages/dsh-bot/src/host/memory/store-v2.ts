import type { SaveOrigin } from './port.js';
import { consolidationReadable } from './consolidation-source.js';
import { MemoryLineage } from '../data-flow/lineage.js';
import { mergeLabels } from '../data-flow/labels.js';
import { createHash, randomUUID } from 'node:crypto';
import { sameBot, type BotKey } from '../../shared/identity.js';
import { memoryAddSchema, memoryPatchSchema, memoryListOptionsSchema, memorySchema, normalizeMemoryContent,
  type MemoryAddInput, type MemoryRecord, type MemoryPatch, type MemoryListOptions } from '../../shared/schema.js';
import { DshBotError, parseInput } from '../errors.js';
import { missingMemory, nextTimestamp, missingBot, compareId } from '../stores/domain.js';
import { lexicalMemorySearch } from '../stores/memory.js';
import type { BotStore } from '../stores/bots.js';
import type { MemoryKernel } from './op-log.js';
import { readableFacts, rankFacts } from './query.js';
import { privateVersion } from './version.js';
import { pendingModelFact } from './conflicts.js';

const compare = (a: { id: string; pinned: boolean; updatedAt: number }, b: typeof a) =>
  Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt || compareId(a.id, b.id);
export class V2MemoryStore {
  constructor(readonly kernel: MemoryKernel, private readonly bots: BotStore,
    private readonly queue = { tail: Promise.resolve() as Promise<unknown> }, private readonly bound?: BotKey) {}
  forBot(botId: string): V2MemoryStore { return new V2MemoryStore(this.kernel, this.bots, this.queue, this.owner(botId)); }
  captureEpoch(): number { return this.kernel.epoch; }
  assertEpoch(epoch: number): void { this.kernel.assertReadable(); if (epoch !== this.kernel.epoch) throw new Error('Stale memory epoch'); }
  private owner(botId: string): BotKey {
    const bot = this.bots.get(botId);
    const key = { botId, botCreatedAt: bot.createdAt };
    if (this.bound && !sameBot(this.bound, key)) throw missingBot(botId);
    return key;
  }
  private mutate<T>(work: () => Promise<T>): Promise<T> {
    const epoch = this.captureEpoch();
    const result = this.queue.tail.then(() => { this.assertEpoch(epoch); return work(); });
    this.queue.tail = result.catch(() => {}); return result;
  }
  private compare = (a: { id: string; pinned: boolean; updatedAt: number }, b: typeof a): number => {
    const sourceId = (id: string) => {
      const v = this.kernel.snapshot.versions.get(id);
      return v && this.kernel.domain.table('payloads').get(v.contentRef)?.legacy?.id || id;
    };
    return compare({ ...a, id: sourceId(a.id) }, { ...b, id: sourceId(b.id) });
  };
  /** Read-only legacy DTO. Host version/provenance fields never enter the old Remote/tool contract. */
  records(botId: string, purpose: 'inventory' | 'copy' = 'inventory'): MemoryRecord[] {
    const owner = this.owner(botId), rows: MemoryRecord[] = [];
    for (const v of this.kernel.snapshot.versions.values()) {
      if (!consolidationReadable(this.kernel, v) || v.scope !== 'private' || !sameBot(v.ownerBotKey, owner) || v.status !== 'active') continue;
      if (v.labels.readers === 'shared' || !v.labels.readers.some(reader => sameBot(reader, owner)) ||
        v.labels.restrictions.some(r => r === 'revoked' || r === 'pending-cleanup')) continue;
      const payload = this.kernel.domain.table('payloads').get(v.contentRef);
      // Copies lose provenance in the legacy format. Filter before sorting/paging
      // and keep the original available for review, conflict checks and erasure.
      if (purpose === 'copy' && payload && pendingModelFact({ version: v, payload })) continue;
      if (payload?.legacy) rows.push(memorySchema.parse({ ...payload.legacy, id: v.memoryId, content: payload.content }));
    }
    return rows.sort(this.compare);
  }
  listByBot(botId: string, options: MemoryListOptions, purpose?: 'inventory' | 'copy'): MemoryRecord[] {
    const f = parseInput(memoryListOptionsSchema, options);
    return this.records(botId, purpose).filter(r => (f.pinned === undefined || r.pinned === f.pinned) &&
      (f.tag === undefined || r.tags.includes(f.tag)) && (!f.query || lexicalMemorySearch.matches(r, f.query)) &&
      (!f.before || this.compare(r, f.before) > 0)).slice(0, f.limit);
  }
  readableByBot(botId: string, options: MemoryListOptions, sharedOnly = false, include?: (versionId: string) => boolean): (MemoryRecord & { scope?: 'private' | 'shared' })[] {
    const f = parseInput(memoryListOptionsSchema, options), owner = this.owner(botId);
    // Test the actual temporal version before ranking. The legacy DTO only carries a memory ID.
    const facts = readableFacts(this.kernel, owner, { at: Date.now(), sharedOnly })
      .filter(({ version }) => !include || include(version.versionId));
    return rankFacts(facts, f.query ?? '', 10000, this.kernel.retrievalConfig).flatMap(({ version: v, payload: p }) => {
      const record = p.legacy ? memorySchema.parse({ ...p.legacy, id: v.memoryId, content: p.content, botId }) : memorySchema.parse({
        id: v.memoryId, botId, content: p.content, kind: 'fact', tags: [], pinned: false,
        createdAt: v.recordedAt, updatedAt: v.recordedAt,
      });
      if (f.tag !== undefined && !record.tags.includes(f.tag) || f.pinned !== undefined && record.pinned !== f.pinned) return [];
      return [{ ...record, ...(v.scope === 'shared' ? { scope: 'shared' as const } : {}) }];
    }).slice(0, f.limit);
  }
  countByBot(botId: string): number { return this.records(botId).length; }
  async add(input: MemoryAddInput): Promise<MemoryRecord> { return (await this.persist(input, false)).record; }
  async saveUnique(input: MemoryAddInput, signal?: AbortSignal, origin?: SaveOrigin) {
    const result = await this.persist(input, true, signal, origin);
    return { id: result.record.id, deduplicated: result.deduplicated };
  }
  private persist(input: MemoryAddInput, deduplicate: boolean, signal?: AbortSignal, origin?: SaveOrigin) {
    const fields = parseInput(memoryAddSchema, input);
    return this.mutate(async () => {
      signal?.throwIfAborted();
      const owner = this.owner(fields.botId);
      if (typeof origin === 'object') origin.validate();
      const previous = deduplicate ? this.records(fields.botId).filter(r =>
        normalizeMemoryContent(r.content) === normalizeMemoryContent(fields.content))
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0] : undefined;
      if (previous && (typeof origin === 'object' || (fields.source?.by === 'model' &&
          this.kernel.snapshot.versions.get(previous.id)?.trust === 'user_confirmed'))) {
        // A repeated review or model save must not attach unreviewed metadata to an owner's confirmation.
        return { record: previous, deduplicated: true };
      }
      const record = memorySchema.parse(previous ? { ...previous, tags: [...new Set([...previous.tags, ...fields.tags])],
        pinned: previous.pinned || fields.pinned, updatedAt: nextTimestamp(previous.updatedAt) }
        : { ...fields, id: randomUUID(), createdAt: Date.now(), updatedAt: Date.now() });
      await this.put(record, owner, origin);
      return { record, deduplicated: !!previous };
    });
  }
  private async put(record: MemoryRecord, owner: BotKey, origin?: SaveOrigin): Promise<void> {
    const previous = this.kernel.snapshot.versions.get(record.id);
    if (previous?.consolidation) throw new Error('Use consolidation review for derived memories');
    const next = privateVersion(this.kernel, record, owner, { memoryId: record.id,
      versionId: randomUUID(), contentRef: randomUUID(), revision: (previous?.revision ?? 0) + 1 },
      record.source?.by === 'model' ? 'model' : 'management');
    const { version } = next;
    let payload = next.payload;
    let applySource = true;
    if (previous) {
      const stored = this.kernel.domain.table('payloads').get(previous.contentRef);
      if (!stored?.legacy) throw missingMemory();
      // The legacy view edits only the fields it exposes. Keep the structured
      // fact, including its effective interval and classification, in the same revision.
      payload = { ...stored, content: record.content, legacy: { ...stored.legacy, ...next.payload.legacy, id: stored.legacy.id } };
      const sameContent = stored.content === record.content;
      version.kind = previous.kind;
      version.recordedAt = Math.max(version.recordedAt, previous.recordedAt + 1);
      if (sameContent) {
        version.trust = previous.trust;
        version.provenance = previous.provenance;
      } else {
        delete payload.confirmation;
        delete payload.sourceExcerpt;
      }
      applySource = !sameContent || stored.legacy.source?.sessionId !== record.source?.sessionId || stored.legacy.source?.by !== record.source?.by;
      version.labels = sameContent ? { ...previous.labels } : mergeLabels(version.labels, previous.labels);
      version.labels.sourceVersions = [...new Set([...version.labels.sourceVersions, previous.versionId])];
      version.sourceRefs = [...previous.sourceRefs, ...(applySource ? version.sourceRefs : []), { parentVersionId: previous.versionId }];
    }
    if (applySource && record.source?.by === 'model' && record.source.sessionId) {
      const lineage = new MemoryLineage(this.kernel), seen = lineage.seen(record.source.sessionId);
      if (seen.length) version.labels = mergeLabels(version.labels, lineage.label(seen));
      const session = this.kernel.domain.table('flow_sessions').get(record.source.sessionId);
      if (session) version.labels = mergeLabels(version.labels, session.label);
    }
    const opId = randomUUID();
    if (typeof origin === 'object') {
      if (version.labels.readers === 'shared' || !version.labels.readers.some(key => sameBot(key, owner)) ||
          version.labels.groupCopies?.length || version.labels.restrictions.some(r => r !== 'no-egress'))
        throw new Error('Reviewed note is not readable by its owner');
    }
    if (!previous && (origin === 'manual' || (typeof origin === 'object' && origin.reviewed === 'independent'))) version.sourceRefs.push({ managementOpId: opId });
    await this.kernel.commit({ opId, kind: previous ? 'revise' : 'propose', subjectIds: [record.id],
      expectedRevision: this.kernel.seq, forgetEpoch: this.kernel.epoch, versions: [version], payloads: { [version.contentRef]: payload } });
  }
  async update(botId: string, id: string, patch: MemoryPatch): Promise<MemoryRecord> {
    const fields = parseInput(memoryPatchSchema, patch);
    return this.mutate(async () => {
      const record = this.records(botId).find(r => r.id === id);
      if (!record) throw missingMemory();
      const updated = memorySchema.parse({ ...record, ...fields, updatedAt: nextTimestamp(record.updatedAt) });
      await this.put(updated, this.owner(botId)); return updated;
    });
  }
  async remove(botId: string, id: string): Promise<void> {
    return this.mutate(async () => {
      if (!this.records(botId).some(r => r.id === id)) throw missingMemory();
      await this.forget([id]);
    });
  }
  private async forget(ids: string[]): Promise<void> {
    if (!ids.length) return;
    await this.kernel.commit({ opId: randomUUID(), kind: 'forget', subjectIds: ids,
      expectedRevision: this.kernel.seq, forgetEpoch: this.kernel.epoch + 1 });
  }
  // Deletion includes pending and non-legacy private versions. Do not use this
  // scope for the ordinary readable inventory, copy or model context.
  private removalSelection(botId: string) {
    this.kernel.assertReadable();
    const owner = this.owner(botId);
    const entries = [...this.kernel.snapshot.versions.values()]
      .filter(v => v.scope === 'private' && sameBot(v.ownerBotKey, owner))
      .map(v => [v.memoryId, v.versionId] as const)
      .sort(([a], [b]) => compareId(a, b));
    const token = createHash('sha256').update(JSON.stringify([owner, entries])).digest('hex');
    return { ids: entries.map(([id]) => id), token };
  }
  removalScope(botId: string) {
    const { ids, token } = this.removalSelection(botId);
    return { count: ids.length, token };
  }
  async removeByBot(botId: string, reviewed?: string): Promise<number> {
    return this.mutate(async () => {
      const { ids, token } = this.removalSelection(botId);
      if (reviewed !== undefined && token !== reviewed)
        throw new DshBotError('bot/conflict', 'Private memory changed after review');
      await this.forget(ids); return ids.length;
    });
  }
}
