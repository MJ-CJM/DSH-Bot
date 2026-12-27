import type { MemoryAddInput, MemoryListOptions, MemoryRecord, MemorySaveResult } from '../../shared/schema.js';
import type { MemoryStore } from '../stores/memory.js';
// Host-only commit guard. Recheck after waiting on the registry and memory queues.
export type SaveOrigin = 'manual' | { reviewed: 'model' | 'independent'; validate: () => void };
export type MemoryPort = Pick<MemoryStore, 'add' | 'update' | 'remove' | 'countByBot'> & {
  removalScope?(botId: string): { count: number; token: string };
  removeByBot(botId: string, reviewed?: string): Promise<number>;
  listByBot(id: string, options: MemoryListOptions, purpose?: 'inventory' | 'copy'): MemoryRecord[];
  saveUnique(input: MemoryAddInput, signal?: AbortSignal, origin?: SaveOrigin): Promise<MemorySaveResult>;
  readableByBot?(id: string, options: MemoryListOptions, sharedOnly?: boolean, include?: (versionId: string) => boolean): (MemoryRecord & { scope?: 'private' | 'shared' })[];
  forBot?(id: string): MemoryPort;
  captureEpoch?(): number;
  assertEpoch?(epoch: number): void;
};
