import type { BotKey } from '../shared/identity.js';
import type { DispatchSummaryRow } from '../shared/dispatch-summary.js';
import type { FollowUpOrigin } from '../shared/proactive/follow-up.js';
import type { ProactiveWork } from '../shared/proactive/work.js';

export const sections = ['pending', 'running', 'waiting', 'recent'] as const;
export type WorkSection = (typeof sections)[number];
export const sources = ['native', 'follow', 'work', 'dispatch', 'chat'] as const;
export type SourceKind = (typeof sources)[number];
export interface WorkOwner { owner: BotKey; name: string }
export interface NativeReference extends WorkOwner { id: string; origin?: FollowUpOrigin }
export interface PendingWorkRow extends NativeReference {
  source: SourceKind;
  title: string;
  section: WorkSection;
  kind: 'approval' | 'input' | 'unknown' | 'review' | 'native' | 'tracking' | 'closed';
  at?: number;
  receipt?: DispatchSummaryRow;
  workState?: ProactiveWork['state'];
  condition?: 'failed' | 'needs-review' | 'tracking' | 'closed' | 'approval-pending' | 'waiting-input';
  reason?: string;
  revision?: number;
  suggestion?: boolean;
  related?: PendingWorkRow[];
}
export function receiptRow(name: string, receipt: DispatchSummaryRow): PendingWorkRow {
  const { bot: owner, id, state, chat, createdAt } = receipt;
  const pending = state === 'review' || (state === 'unknown' && receipt.resolvedAt === undefined);
  return { owner, name, id, title: '', receipt, source: chat ? 'chat' : 'dispatch', at: createdAt,
    kind: pending ? state === 'review' ? 'approval' : 'unknown' : 'closed',
    section: pending ? 'pending' : ['accepted', 'running', 'stopping'].includes(state) ? 'running' : 'recent' };
}

// Only authoritative references identify a shared item. A title, directory or
// session with several different turns is never sufficient for a merge.
export function workKey(row: PendingWorkRow): string {
  const { owner, origin } = row;
  return JSON.stringify([owner.botId, owner.botCreatedAt, ...(row.receipt ? ['dispatch', row.receipt.sessionId, row.id]
    : origin?.kind === 'work' ? ['work', origin.ticketId]
    : row.source === 'native' ? ['native', row.id]
    : [row.source, row.id])]);
}

export function priority(row: PendingWorkRow) {
  if (row.section !== 'pending') return sections.indexOf(row.section) + 4;
  return ['approval', 'native', 'input', 'unknown', 'review'].indexOf(row.kind);
}
export function mergeWork(rows: PendingWorkRow[]) {
  const unique = new Map<string, PendingWorkRow>();
  for (const row of rows) {
    const key = workKey(row), old = unique.get(key);
    if (!old) { unique.set(key, row); continue; }
    const wins = priority(row) < priority(old) ||
      priority(row) === priority(old) && (row.at ?? 0) > (old.at ?? 0);
    const first = wins ? row : old, other = wins ? old : row;
    const related = [...first.related ?? [], ...other.related ?? []];
    if (first.source !== other.source && other.section === 'pending' &&
        !related.some(r => r.source === other.source && r.id === other.id)) {
      related.push({ ...other, related: undefined });
    }
    unique.set(key, related.length ? { ...first, related } : first);
  }
  return [...unique.values()].sort((a, b) => priority(a) - priority(b) ||
    (b.at ?? 0) - (a.at ?? 0) || workKey(a).localeCompare(workKey(b)));
}

export type NativeMap = ReadonlyMap<string, { pendingInteraction?: unknown }>;
export function withNative(rows: PendingWorkRow[], references: NativeReference[], statuses?: NativeMap) {
  if (!statuses) return mergeWork(rows);
  const pending = references.filter(r => statuses.get(r.id)?.pendingInteraction != null);
  const children = new Set(pending.map(r => JSON.stringify([r.owner.botId, r.owner.botCreatedAt, r.id])));
  // A linked child with a live question takes the user directly to that question.
  return mergeWork([...rows.filter(r => r.origin?.kind !== 'native-subagent' ||
    !children.has(JSON.stringify([r.owner.botId, r.owner.botCreatedAt, r.origin.childSessionId]))),
    ...pending.map((r): PendingWorkRow => ({ ...r, source: 'native', title: '', kind: 'native', section: 'pending' }))]);
}
