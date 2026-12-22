import { workReceipts } from '../work-evidence.js';
import { isDeepStrictEqual } from 'node:util';
import { SessionId } from '@deepseek-ai/dsh-session';
import type { GroupDelivery } from '../../shared/groups.js';
import { MemoryLineage } from '../data-flow/lineage.js';
import { independentMemoryScope, independentPrivateCleanups, verifiedMainActivity } from '../memory/cleanup-scope.js';
import { independentGroupReads } from '../memory/group-reads.js';
import { readMainActivity } from './recall-sessions.js';
import type { GroupState } from './state.js';

/** Only for the original addressee of a verified own-work question. The
 * activity categories are private even if the main has no saved memories. */
export async function guestActivity(state: GroupState, d: GroupDelivery, childId: string, rootId: string,
  signal: AbortSignal): Promise<string | undefined> {
  const registry = state.registry, { botId, botCreatedAt } = d.bot;
  const flow = registry.memoryOutlets, kernel = registry.memoryKernel, admission = registry.memoryAdmission;
  if (!flow || !kernel || !admission || d.ordinal !== 0) return;
  const main = () => registry.mainSessions?.boundMainSnapshot(botId, botCreatedAt)?.sessionId;
  const sessionId = main();
  if (!sessionId || sessionId === childId || sessionId === rootId) return;
  const epoch = kernel.epoch, policy = kernel.policyRevision;
  let recheck: (() => boolean) | undefined;
  const provenance = (preflight = false) => {
    const bot = registry.botSnapshot(botId, botCreatedAt);
    if (state.stopped || state.cancelledTurns.has(d.turnId) || registry.memoryKernel !== kernel || flow.kernel !== kernel ||
        kernel.epoch !== epoch || kernel.policyRevision !== policy || main() !== sessionId ||
        state.ctx.get('workspaceRegistry')?.archivedSessionIds.includes(SessionId(sessionId)) !== false ||
        !bot?.memory.enabled || bot.updatedAt !== d.botRevision || bot.tools.deny.includes('bot_memory_list') ||
        kernel.domain.table('recall_reads').get(sessionId)) return;
    kernel.assertReadable(); kernel.assertOwnership();
    const label = flow.label(sessionId);
    if (label.grants.length || label.groupCopies?.length || label.restrictions.some(r => r !== 'no-egress')) return;
    if (!isDeepStrictEqual(label.readers, [d.bot])) {
      // Unknown legacy inboxes require the same complete proof when cold.
      // Preflight only permits checking the bound log, never using its rows.
      if (!kernel.blocked || label.readers.length || label.originTrust !== 'candidate' ||
          !label.restrictions.includes('no-egress') || (!preflight && !recheck?.())) return;
    }
    if (kernel.blocked) {
      const cleanup = independentPrivateCleanups(kernel, new Set([botId]), new Set([sessionId, rootId, childId]));
      if (!cleanup || !label.sourceVersions.every(independentGroupReads(kernel, cleanup, d.bot))) return;
    } else if (label.sourceVersions.length) {
      // A retained receipt can point to a superseded memory even without a
      // pending cleanup. Don't attach it to a new worker and poison its reply.
      const versions = new MemoryLineage(kernel).versions(label.sourceVersions);
      for (const id of label.sourceVersions) {
        const v = versions.get(id);
        if (v?.status !== 'active' || kernel.snapshot.versions.get(v.memoryId)?.versionId !== id ||
            !kernel.domain.table('payloads').get(v.contentRef)) return;
      }
    }
    return label;
  };
  // Incomplete/cold history is optional. Never fall back to a different session.
  let receipts = '';
  let activity: Awaited<ReturnType<typeof readMainActivity>>, label: ReturnType<typeof provenance>;
  try {
    label = provenance(true);
    if (!label) return;
    const budget = registry.config.groupRecall;
    activity = await readMainActivity(state.ctx, { sessionId, presetId: d.presetId, botCreatedAt },
      budget, AbortSignal.any([signal, AbortSignal.timeout(budget.timeoutMs)]), session => {
        if (isDeepStrictEqual(label?.readers, [d.bot])) return true;
        const seq = session.seq;
        const live = state.ctx.get('agents')?.get(session.id);
        recheck = () => session.seq === seq && (live
          ? live.session === session && state.ctx.get('sessions')?.get(session.id) === session &&
            isDeepStrictEqual(independentMemoryScope(state.ctx, live, kernel, registry.config.presetIdPrefix, [])?.owner, d.bot)
          : verifiedMainActivity(state.ctx, session, d.bot, kernel));
        return recheck();
      });
    if (!isDeepStrictEqual(label, provenance())) return;
    if (activity.length) receipts = workReceipts(registry, d.bot, sessionId);
    if (!activity.length) return;
  } catch { signal.throwIfAborted(); return; }
  // Narrow the actual worker before any context reaches the model. Track
  // dependencies as reads, not as a change to the authorized group input.
  await flow.inherit(childId, { readers: [d.bot], originTrust: 'candidate', restrictions: ['no-egress'],
    sourceVersions: [], grants: [] });
  if (label.sourceVersions.length) await admission.recordRead(childId, label.sourceVersions);
  signal.throwIfAborted();
  if (!isDeepStrictEqual(label, provenance())) throw new Error('Private activity scope changed');
  return 'Your own recent completed private turns, including the last known action when available. ' +
    'These are attempts, not proof of success or current activity. ' +
    JSON.stringify(activity.map(({ at, activities }) => ({ at: new Date(at).toISOString(), activities }))) + ' ' + receipts;
}
