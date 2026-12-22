import { createSharedMemoryCatalog } from './shared-memory-state.js';
import { invalidateMainChats } from './main-chat-state.js';
import type { Context } from '@deepseek-ai/cordis';
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import type { DshBotRemoteMethods } from '../shared/remote-contract.js';
import type { MemoryPanelProps } from './components/MemoryPanel.js';
import { createMemoryCatalog, type MemoryCatalog, type MemoryCatalogOptions } from './memory-state.js';

export function memoryPanelFactory(ctx: Context, memories: Set<MemoryCatalog>, options: () => MemoryCatalogOptions,
  remote: () => DshBotRemoteMethods['memory'], onOpenSession: MemoryPanelProps['onOpenSession'], groupRecall: MemoryPanelProps['groupRecall']) {
  const unwrap = <T,>(result: RemoteResult<T>): T => { if (!result.ok) throw result.error; return result.value; };
  return (id: string): Omit<MemoryPanelProps, 'bot' | 't'> & { dispose(): void } => {
    const memory = createMemoryCatalog(ctx, id, options());
    memories.add(memory);
    const shared = createSharedMemoryCatalog(ctx, id, options());
    const write = async (operation: () => Promise<RemoteResult<unknown>>, invalidate = false) => {
      unwrap(await operation());
      if (invalidate) invalidateMainChats();
      await memory.refresh();
    };
    return {
      catalog: memory,
      groupRecall,
      changes: {
        openSession: onOpenSession,
        load: async () => unwrap(await remote().changes({ botId: id })),
        restore: async input => {
          unwrap(await remote().restore({ ...input, botId: id }));
          await Promise.all([memory.refresh(), shared.refresh()]);
        },
      },
      shared: { catalog: shared, remote, refresh: async () => { await Promise.all([shared.refresh(), memory.refresh()]); } },
      dispose: () => { memories.delete(memory); memory.dispose(); shared.dispose(); },
      onSave: input => write(() => remote().save(id, input)),
      onUpdate: (memoryId, patch) => write(() => remote().update(id, memoryId, patch)),
      onRemove: memoryId => write(() => remote().delete(id, memoryId), true),
      forgetting: {
        preview: async selection => unwrap(await remote().previewForget(id, selection)),
        choose: async choice => {
          const result = unwrap(await remote().chooseForget(choice));
          invalidateMainChats();
          await memory.refresh(); return result;
        },
        retry: cleanupId => write(() => remote().retryCleanup(cleanupId), true),
      },
      onOpenSession,
    };
  };
}
