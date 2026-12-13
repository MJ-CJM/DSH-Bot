import type { MemoryAddInput, MemoryListOptions, MemoryRecord, MemorySaveResult } from '../../shared/schema.js';
import type { MemoryStore } from '../stores/memory.js';
export type MemoryPort = Pick<MemoryStore, 'add' | 'update' | 'remove' | 'listByBot' | 'countByBot' | 'removeByBot'> & {
  saveUnique(input: MemoryAddInput, signal?: AbortSignal, origin?: 'manual'): Promise<MemorySaveResult>;
  readableByBot?(id: string, options: MemoryListOptions, sharedOnly?: boolean, include?: (versionId: string) => boolean): (MemoryRecord & { scope?: 'private' | 'shared' })[];
  forBot?(id: string): MemoryPort;
  captureEpoch?(): number;
  assertEpoch?(epoch: number): void;
};
