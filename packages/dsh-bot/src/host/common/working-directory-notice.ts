import { isDeepStrictEqual } from 'node:util';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-working-directory';
import type { HistorySubject } from '../memory/history-subject.js';

type DirectoryChange = 'working-directory/change' | 'workspace-root/change';

// The build-time 0.2 event union omits the 0.3 Host's workspace-root event.
// Both invalidate grants, even when a directory is selected again later.
export function isDirectoryChange(type: string): type is DirectoryChange {
  return type === 'working-directory/change' || type === 'workspace-root/change';
}

/** The native directory service commits the change, then injects one non-waking
 * next-step notice. Verify that exact event pair, content and input identity.
 * A user-facing source name, or an independently queued lookalike, is insufficient. */
export function isWorkingDirectoryNotice(agent: HistorySubject, message: UserMessage): boolean {
  if (message.source.kind !== 'working-directory') return false;
  const events = agent.session.snapshotEvents();
  const initial = agent.session.header.cwd ?? agent.ctx.get('workingDirectory')?.defaultDirectory;
  // 0.3 starts at header.cwd and ignores old model-controlled cd events.
  // Keep their histories separate when replaying sessions across an upgrade.
  const previous: Record<DirectoryChange, string | undefined> = {
    'working-directory/change': initial, 'workspace-root/change': initial,
  };
  for (let index = 0; index < events.length; index++) {
    const change: { type: string; data: unknown } | undefined = events[index];
    if (!change || !isDirectoryChange(change.type)) continue;
    const data = change.data;
    if (!data || typeof data !== 'object' || !('cwd' in data) || typeof data.cwd !== 'string' || !data.cwd) return false;
    const from = previous[change.type], to = data.cwd, inserted = events[index + 1];
    if (from && from !== to && inserted?.type === 'agent/inbox/spliced' && inserted.data.target === 'next-step' &&
        inserted.data.inserted.length === 1 && isDeepStrictEqual(inserted.data.inserted[0], message)) {
      const [block] = message.content;
      return message.content.length === 1 && block?.type === 'text' &&
        (block.text === `The working directory changed from ${JSON.stringify(from)} to ${JSON.stringify(to)}.` ||
          block.text === `The working directory ${JSON.stringify(from)} is unavailable. The working directory is now ${JSON.stringify(to)}.`);
    }
    previous[change.type] = to;
  }
  return false;
}
