import type { DispatchSummaryPage, DispatchSummaryRequest, DispatchSummaryRow } from '../../shared/dispatch-summary.js';
import { digest } from '../common/operations.js';

function priority(row: DispatchSummaryRow) {
  if (row.state === 'review') return 0;
  if (row.state === 'unknown' && row.resolvedAt === undefined) return 1;
  if (row.state === 'accepted' || row.state === 'running' || row.state === 'stopping') return 2;
  return 3;
}

/** Called only with the caller's authorized, metadata-only projection. */
export function summaryWindow(
  query: DispatchSummaryRequest,
  rows: DispatchSummaryRow[],
  coverage: 'ready' | 'disabled' = 'ready',
): DispatchSummaryPage {
  const limit = query.limit ?? 30;
  rows.sort((a, b) => priority(a) - priority(b) || b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  const revision = digest([coverage, query.bot, query.id, limit, rows]);
  const offset = query.cursor ? Number(query.cursor.split(':')[1]) : 0;
  const kind = 'dispatchSummary' as const;
  if (query.cursor && (query.cursor !== revision + ':' + offset || offset >= rows.length || offset % limit))
    return { kind, coverage: 'stale', revision, rows: [], total: 0, pending: 0 };
  const firstNonPending = rows.findIndex(row => priority(row) > 1);
  const pending = firstNonPending < 0 ? rows.length : firstNonPending;
  const page = { kind, coverage, revision, pending, total: rows.length };
  if (!query.id && !query.cursor && query.knownRevision === revision)
    return { ...page, rows: [], unchanged: true };
  const end = offset + limit;
  return { ...page, rows: rows.slice(offset, end), ...(end < rows.length ? { next: revision + ':' + end } : {}) };
}
