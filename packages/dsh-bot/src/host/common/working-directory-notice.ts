import { isDeepStrictEqual } from 'node:util';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { UserMessage } from '@deepseek-ai/dsh-llm';
import type {} from '@deepseek-ai/dsh-working-directory';

/** The native directory service commits the change, then injects one non-waking
 * next-step notice. Verify that exact event pair, content and input identity.
 * A user-facing source name, or an independently queued lookalike, is insufficient. */
export function isWorkingDirectoryNotice(agent: Agent, message: UserMessage): boolean {
  if (message.source.kind !== 'working-directory') return false;
  const events = agent.session.snapshotEvents();
  let from = agent.session.header.cwd ?? agent.ctx.get('workingDirectory')?.defaultDirectory;
  for (let index = 0; index < events.length; index++) {
    const change = events[index];
    if (change?.type !== 'working-directory/change') continue;
    const to = change.data.cwd, inserted = events[index + 1];
    if (from && inserted?.type === 'agent/inbox/spliced' && inserted.data.target === 'next-step' &&
        inserted.data.inserted.length === 1 && isDeepStrictEqual(inserted.data.inserted[0], message)) {
      const [block] = message.content;
      return message.content.length === 1 && block?.type === 'text' &&
        (block.text === `The working directory changed from ${JSON.stringify(from)} to ${JSON.stringify(to)}.` ||
          block.text === `The working directory ${JSON.stringify(from)} is unavailable. The working directory is now ${JSON.stringify(to)}.`);
    }
    from = to;
  }
  return false;
}
