import type { Context } from '@deepseek-ai/cordis';
import { isDeepStrictEqual } from 'node:util';
import { sameBot, type BotKey } from '../../shared/identity.js';
import type { FlowRecord } from '../../shared/managed-flow.js';
import type { MemoryVersion } from '../../shared/memory-v2.js';
import type { MemoryKernel } from './op-log.js';

/** The member's final group post may cite the guest's memory and also
 * contain group context. Prove the direction of that historical copy.
 * No content, read capability or reusable grant is returned. */
export function historicalGroupPost(ctx: Context, kernel: MemoryKernel, owner: BotKey, sessions: ReadonlySet<string>,
  post: FlowRecord, versions: ReadonlyMap<string, MemoryVersion>, independent: (id: string) => boolean): boolean {
  const e = post.envelope, groups = ctx.get('dshBotGroups');
  if (!e || e.outlet !== 'group-result' || e.binding.target.kind !== 'group' || !e.label.groupCopies?.length ||
      !groups || !e.binding.sourceVersions.length) return false;
  const id = groups.workerGroupHandoff?.(post);
  const answer = id && kernel.domain.table('flows').get(id);
  if (!answer || answer.id !== id || !answer.envelope || answer.envelope.outlet !== 'group-result' ||
      !sameBot(answer.envelope.binding.bot, owner) || answer.envelope.label.groupCopies?.length ||
      answer.envelope.binding.target.kind !== 'bot' || !sameBot(answer.envelope.binding.target.bot, e.binding.bot) ||
      answer.grantUse === post.grantUse || !groups.isWorkerGroupPost?.(post, answer, owner, sessions)) return false;

  const b = e.binding;
  if (b.epoch > kernel.epoch || b.userScope !== kernel.scope.scope.id || b.policyRevision > kernel.policyRevision ||
      !b.sourceVersions.every(independent) ||
      !isDeepStrictEqual(b.sourceRefs, b.sourceVersions.flatMap(key => versions.get(key)?.sourceRefs ?? []))) return false;
  for (const flow of [answer, post]) {
    const envelope = flow.envelope;
    if (!envelope || flow.state !== 'delivered' || !flow.grantUse || !kernel.snapshot.grantUses.has(flow.grantUse) ||
        kernel.domain.table('ops').get(flow.id)?.grantUse !== flow.grantUse ||
        envelope.binding.userScope !== b.userScope || envelope.binding.epoch !== b.epoch ||
        envelope.binding.policyRevision !== b.policyRevision || envelope.label.grants.length ||
        !isDeepStrictEqual(envelope.label.restrictions, ['no-egress']) ||
        !isDeepStrictEqual(envelope.binding.sourceVersions, b.sourceVersions) ||
        !isDeepStrictEqual(envelope.label.sourceVersions, b.sourceVersions) ||
        !isDeepStrictEqual(envelope.binding.sourceRefs, b.sourceRefs)) return false;
  }
  const [worker] = b.invocation.split('/');
  if (!worker || !isDeepStrictEqual(kernel.domain.table('flow_sessions').get(worker)?.label, e.label)) return false;
  // Check the copies as historical evidence, without opening a destination
  // or issuing new access to this private session.
  try {
    const flow = ctx.get('dshBots')?.memoryOutlets;
    if (!flow || flow.kernel !== kernel) return false;
    flow.checker.checkGroupCopies(e.label.groupCopies, b.target);
  } catch { return false; }
  return true;
}
