import type { BotKey } from '../shared/identity.js';
import { sameBot } from '../shared/identity.js';
import type { DshBotRegistry } from './registry.js';

export const workEvidencePolicy = [
  'For questions about prior work, compare dated saved facts with later authorized results for the SAME task and period.',
  'When allowed, check the relevant artifact or test receipt before concluding. A later verified outcome supersedes an earlier plan.',
  'Give evidence dates and sources. Distinguish an attempted action, a returned answer and verified completion.',
  'Missing summaries, inaccessible evidence, a plan or an activity timestamp alone never establish that work was not started or not completed.',
  'If sources conflict or the result is unavailable, name the uncertainty. Respect user limits. Never quote private records or identifiers to another audience.',
].join(' ');

/** Only status and dates for the authorized Bot incarnation and bound session.
 * A completed run says nothing about which tests passed. */
export function workReceipts(registry: DshBotRegistry, bot: BotKey, sessionId: string) {
  const kernel = registry.memoryKernel;
  const record = registry.botSnapshot(bot.botId, bot.botCreatedAt);
  if (!kernel || kernel.blocked || !record?.allowedExecutors?.length || !registry.config.externalDispatch.enabled) return '';
  kernel.assertReadable();
  const rows = [...kernel.domain.table('external_dispatches').entries()].flatMap(([key, r]) =>
    key === r.id && r.sessionId === sessionId && sameBot(r.bot, bot) && r.memoryEpoch === kernel.epoch &&
    !r.group && !r.chatId && record.allowedExecutors?.includes(r.executor) &&
    ['completed','stopped','failed'].includes(r.state) && Number.isSafeInteger(r.createdAt)
      ? [{ startedAt: new Date(r.createdAt).toISOString(), state: r.state }] : []);
  if (!rows.length) return '';
  return 'Recent private executor status only (no task identity or verified outcome): ' +
    JSON.stringify(rows.sort((a,b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 3));
}
