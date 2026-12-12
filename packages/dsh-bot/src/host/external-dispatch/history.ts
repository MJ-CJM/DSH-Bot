import type { DispatchOperation, DispatchPage, DispatchRow } from '../../shared/external-dispatch.js';
import { digest } from '../common/operations.js';

// Start with one window. Older native rows that are on screen are pinned by reference.
// All filtering runs AFTER ownership, epoch redaction and active-state reconciliation.
const windowSize = 32;
const legacy = (row: DispatchRow) => row.chatId && !row.timelineCommandId && !row.operationId &&
  row.state !== 'review' && row.state !== 'expired';

export function historyPage(page: DispatchPage, op: DispatchOperation): DispatchPage {
  if ((op.op !== 'list' && op.op !== 'sendChat') || op.visible === undefined) return page; // Legacy callers.
  const pins = new Set(op.visible);
  if (op.op === 'sendChat') pins.add('operation:' + op.operationId);
  const index = op.cursor ? page.rows.findIndex(row => row.id === op.cursor) : -1;
  const end = pins.has('all') ? page.rows.length : Math.max(index + 1, windowSize);
  const cursor = page.rows.length > end ? page.rows[Math.min(end + windowSize, page.rows.length) - 1]?.id : undefined;
  let taskCount = 0, legacyCount = 0, lastOperation = false;
  const rows: DispatchRow[] = [];
  for (const [i, row] of page.rows.entries()) {
    if (!row.chatId) taskCount++;
    if (legacy(row)) legacyCount++;
    const last = !lastOperation && row.operationId && row.chatId === page.chat?.id;
    if (last) lastOperation = true;
    if (i >= end && !last && !['accepted', 'running', 'stopping', 'review'].includes(row.state) &&
      !(row.operationId && pins.has('operation:' + row.operationId)) &&
      !pins.has('id:' + row.id) && !(row.timelineCommandId && pins.has('command:' + row.timelineCommandId)) &&
      !(row.messageId && pins.has('message:' + row.messageId))) continue;
    // Only legacy messages without separate original text need the combined prompt.
    const { sentText, ...publicRow } = row;
    rows.push(legacy(row) ? { ...publicRow, sentText } : publicRow);
  }
  const result = { ...page, rows, cursor, taskCount, legacyCount };
  const revision = digest(result);
  return op.op === 'list' && revision === op.known ? { ...result, rows: [], revision, unchanged: true } : { ...result, revision };
}
