import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupFailure } from '../shared/groups.js';
import { normalizeModelFailure } from '../shared/model-failure.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';

type Translate = PropsLocale<'dsh-bot'>['t'];

/**
 * Same code routing and wording as the native Chat failure row (`message.failure.*`
 * in dsh-client-ui-chat, not exported): known codes are localized, any other code
 * keeps the provider's own message.
 */
export function groupFailureText(failure: GroupFailure, t: Translate): string {
  // Older Hosts keep the plugin's refusal text but replace its code with UNKNOWN.
  if ((!failure.code || failure.code === 'UNKNOWN' || failure.code === 'DSH_BOT_SIDEKICK_MODEL') &&
      (failure.message === en.ui['teamUsage.chooseModel'] || failure.message === zh.ui['teamUsage.chooseModel']))
    return t('groups.failure.sidekickModel');
  const normalized = normalizeModelFailure(failure);
  switch (normalized.code) {
    case 'DSH_BOT_MEMORY_ADMISSION': return t('groups.failure.memoryAdmission');
    case 'DSH_BOT_MEMORY_TOOL_BLOCKED': return t('groups.failure.memoryToolBlocked');
    case 'DSH_BOT_MODEL_UNAVAILABLE': return t('groups.failure.modelUnavailable');
    case 'EMPTY_RESPONSE': return t('groups.failure.emptyResponse');
    case 'QUOTA':
    case 'ACCOUNT_QUOTA': return t('groups.failure.quota');
    case 'RATE_LIMIT': return t('groups.failure.rateLimit');
    case 'AUTH': return t('groups.failure.auth');
    case 'ACCOUNT_SIGNED_OUT': return t('groups.failure.accountSignedOut');
    case 'ACCOUNT_SIGN_IN_REQUIRED': return t('groups.failure.accountSignInRequired');
    case 'APPROVAL_REJECTED': return t('groups.failure.approvalRejected');
    case 'INTERRUPTED': return t('groups.failure.interrupted');
    default: return failure.message;
  }
}

/** Machine facts kept beside the readable text, e.g. `QUOTA · 402`. */
export const groupFailureCode = (failure: GroupFailure) => {
  const normalized = normalizeModelFailure(failure);
  return [normalized.code, normalized.status].filter(part => part !== undefined).join(' · ');
};

/** Readable cause for a non-completed native stop reason; the raw value is never shown alone. */
export function groupStopText(stopReason: string, failure: GroupFailure | undefined, t: Translate): string {
  if (failure?.code === 'DSH_BOT_MEMORY_ADMISSION' || failure?.code === 'DSH_BOT_MEMORY_TOOL_BLOCKED') return groupFailureText(failure, t);
  if (stopReason === 'error') return failure ? groupFailureText(failure, t) : t('groups.stop.error');
  if (stopReason === 'aborted') return t('groups.stop.aborted');
  if (stopReason === 'max-tokens') return t('groups.stop.maxTokens');
  if (stopReason === 'refusal') return t('groups.stop.refusal');
  return stopReason;
}
