import type { BotKey } from '../../shared/identity.js';
import { sameBot } from '../../shared/identity.js';
import type { FlowEnvelope } from '../../shared/managed-flow.js';
import type { MemoryKernel } from './op-log.js';
import { digest } from '../common/operations.js';
import en from '../../../locale/en.json' with { type: 'json' };

/** The raw transcript remains restricted even after all cleanup jobs have receipts. */
export function requiresScopedExchange(kernel?: MemoryKernel): boolean {
  return !!kernel && (kernel.blocked || !!kernel.snapshot?.forgotten?.size);
}

export const scopedMessageId = (workId: string, operationId: string, phase: 'request' | 'reply') =>
  `scoped:${digest([workId, operationId, phase])}`;

/** A scoped worker can only produce text for the exchange that created it. Keep its
 * authority through delivery of its result, then release it even on cancellation. */
type Route = { workId: string; operationId: string; from: BotKey; to: BotKey; phase: 'draft' | 'reply' };
type Producer = Route & { kernel: MemoryKernel; epoch: number; valid: () => boolean };
const producers = new Map<string, Producer>();
export function reserveExchangeSource(id: string, kernel: MemoryKernel, route: Route, valid: () => boolean) {
  if (!id || producers.has(id) || !route.operationId || !route.workId || sameBot(route.from, route.to))
    throw new Error('Invalid or duplicate exchange source');
  const entry = { ...structuredClone(route), kernel, epoch: kernel.epoch, valid };
  producers.set(id, entry);
  return () => { if (producers.get(id) === entry) producers.delete(id); };
}
export function liveExchangeSource(kernel: MemoryKernel, id: string): boolean {
  const entry = producers.get(id);
  return !!entry && entry.kernel === kernel && entry.epoch === kernel.epoch && entry.valid();
}
export function cleanExchangeEnvelope(kernel: MemoryKernel, envelope: Pick<FlowEnvelope, 'binding' | 'label'> & { outlet?: string }): boolean {
  const { binding, label, outlet } = envelope, source = binding.invocation.split('/')[0];
  if (!source || !outlet || !['delegate-input', 'message', 'delegate-result'].includes(outlet) ||
      binding.target.kind !== 'bot' || binding.sourceRefs.length || binding.sourceVersions.length ||
      label.sourceVersions.length || label.grants.length || label.groupCopies?.length || label.restrictions.length) return false;
  const target = binding.target.bot, entry = producers.get(source);
  if (!entry || !liveExchangeSource(kernel, source)) return false;
  const { workId, operationId, from, to, phase } = entry;
  const call = binding.invocation.slice(source.length + 1);
  if (phase === 'draft') {
    if (!sameBot(binding.bot, from)) return false;
    if (outlet === 'delegate-input') return (call === `${operationId}:draft` && sameBot(target, from)) ||
      (call === `${operationId}:reply` && sameBot(target, to));
    return outlet === 'message' && call === scopedMessageId(workId, operationId, 'request') && sameBot(target, to);
  }
  return sameBot(binding.bot, to) && sameBot(target, from) &&
    ((outlet === 'message' && call === scopedMessageId(workId, operationId, 'reply')) ||
     (outlet === 'delegate-result' && call === operationId));
}

export const EXCHANGE_FAILED = en.tools['bot_message.scopedFailed'];

/** Set only by the plugin's pre-execute path once upstream approval is resolved. */
export const scopedDelegateCalls = new WeakSet<object>();
