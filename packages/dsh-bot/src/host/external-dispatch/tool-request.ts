import type { DispatchRow } from '../../shared/external-dispatch.js';
import { digest } from '../common/operations.js';

export interface ToolRequest {
  signal: AbortSignal;
  validate(): void;
  revision?: number;
  verbatim: boolean;
}
export interface PendingTask {
  validate(): void;
  finish(): void;
  scope: string;
  revision?: number;
}
export interface ReadPermission {
  revision?: number;
  scope: string;
  directory: string;
  expires: number;
}

// Bind permission to the entire verified snapshot except the two changing human fields.
// Only the exact current user text may ever be sent on this path.
export function readScope(snapshot: string, row: DispatchRow, policy: number) {
  const { messageId, text, ...scope } = JSON.parse(snapshot);
  return digest([row.bot, row.memoryEpoch, policy, scope]);
}
