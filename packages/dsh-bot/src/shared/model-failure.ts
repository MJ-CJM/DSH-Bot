/**
 * Pure classification and normalization of model request failures.
 *
 * Kept free of Node-only and Host-only runtime imports so both Host hooks
 * (stream reclassification, request-error retry gating, onboarding/group
 * evidence) and Client failure formatting share one exact taxonomy.
 */

export const QUOTA_FAILURE_CODE = 'QUOTA';
export const ACCOUNT_QUOTA_FAILURE_CODE = 'ACCOUNT_QUOTA';
export const RATE_LIMIT_FAILURE_CODE = 'RATE_LIMIT';

export interface ModelFailureFacts {
  readonly code?: string;
  readonly status?: number;
  readonly message: string;
  readonly providerRetryAfterMs?: number;
  readonly requestId?: string;
}

export type ModelFailureKind =
  | 'quota'
  | 'rate-limit'
  | 'auth'
  | 'context-window'
  | 'server'
  | 'timeout'
  | 'transport'
  | 'invalid-request'
  | 'other';

export type OnboardingModelFailureReason =
  | 'quota-exhausted'
  | 'rate-limited'
  | 'auth-failed'
  | 'model-request-failed';

/**
 * Onboarding terminal model-failure reasons eligible for explicit **manual**
 * recovery via `dshBot/retryOnboarding` (user clicking "Retry introduction"
 * after fixing balance/package, credentials, model selection, or waiting out
 * a rate limit). Never triggers automatic retries or polling loops.
 */
export const RETRYABLE_ONBOARDING_FAILURE_REASONS: ReadonlySet<string> = new Set<OnboardingModelFailureReason>([
  'quota-exhausted',
  'rate-limited',
  'auth-failed',
  'model-request-failed',
]);

export function isRetryableOnboardingFailureReason(reason: string | undefined): reason is OnboardingModelFailureReason {
  return typeof reason === 'string' && RETRYABLE_ONBOARDING_FAILURE_REASONS.has(reason);
}

/** Explicit provider error code 1113 (Zhipu/GLM: insufficient balance or no available resource package). */
const ZHIPU_INSUFFICIENT_BALANCE_CODE =
  /(?:"code"\s*:\s*|\b(?:error[\s_-]*)?code(?:\s*[:=]\s*|\s+))"?1113\b/i;

/** Strong billing, balance, arrears, or resource-package exhaustion wording (never transient QPS/RPM rate limits). */
const STRONG_BALANCE_OR_PACKAGE_PATTERNS: readonly RegExp[] = [
  // Chinese balance, resource package, recharge, arrears, and plan/package depletion
  /(?:账户|账号)?余额(?:不足|已用尽|用尽|耗尽|已耗尽|为\s*0|为零)/u,
  /(?:无|没有|暂无)可用(?:的)?(?:资源包|套餐|额度包)/u,
  /(?:资源包|套餐|额度包)(?:不足|已用尽|用尽|耗尽|已耗尽|已用完|用完|余量不足|已过期|过期)/u,
  /(?:请|需要|请先)(?:充值|续费|购买资源包)/u,
  /(?:账户|账号)?(?:已)?欠费(?:停服)?/u,
  /(?:点数|积分|代金券|计费额度)不足/u,
  // English balance, credit, billing, and resource-package depletion
  /\binsufficient[\s_-]+(?:balance|credits?|funds?)\b/i,
  /\binsufficient_quota\b/i,
  /\bcheck\s+your\s+plan\s+and\s+billing\b/i,
  /\bno[\s_-]+(?:available[\s_-]+)?resource[\s_-]+package\b/i,
  /\bresource[\s_-]+package[\s_-]+(?:exhausted|expired|depleted|unavailable)\b/i,
  /\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b/i,
  /\bcredit[\s_-]+balance[\s_-]+(?:is[\s_-]+)?too[\s_-]+low\b/i,
  /\bout[\s_-]+of[\s_-]+(?:credits?|budget|balance)\b/i,
  /\bbilling[\s_-]+(?:hard[\s_-]+)?limit[\s_-]+(?:reached|exceeded)\b/i,
  /\bplease[\s_-]+(?:recharge|top[\s_-]?up)\b/i,
  /\baccount[\s_-]+(?:in[\s_-]+)?(?:arrears|overdue)\b/i,
];

/** General account quota exhaustion wording aligned with `@deepseek-ai/dsh-llm`'s `isQuotaExceededError`. */
const GENERAL_QUOTA_PATTERNS: readonly RegExp[] = [
  /(?:免费|账号|账户|请求|调用|套餐)?(?:额度|配额)(?:不足|已用尽|用尽|耗尽|已耗尽|已用完|用完)/u,
  /\binsufficient[\s_-]+quota\b/i,
  /\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b/i,
  /\bexceed(?:ed|s)?[\s_-]+(?:(?:your|the)[\s_-]+)?(?:current[\s_-]+)?quota\b/i,
];

/** Short-window rate/concurrency signals that indicate a transient throttle rather than exhausted balance. */
const TRANSIENT_RATE_WINDOW =
  /\b(?:per[\s_-]+(?:second|minute|min|sec)|requests?[\s_-]+per[\s_-]+(?:second|minute|min|sec)|tokens?[\s_-]+per[\s_-]+(?:second|minute|min|sec)|rpm|tpm|qps|rps|concurrency)\b|每(?:秒|分钟)|并发(?:数|限制)|频次|请求过于频繁/iu;

const AUTH_CODES = new Set([
  'AUTH',
  'INVALID_CREDENTIAL',
  'MISSING_CREDENTIAL',
  'ACCOUNT_SIGNED_OUT',
  'ACCOUNT_SIGN_IN_REQUIRED',
]);

const NON_QUOTA_DEFINITIVE_CODES = new Set([
  'CONTEXT_WINDOW_EXCEEDED',
  'IMAGE_OFFLOAD_REQUIRED',
  'INVALID_REQUEST',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'ABORTED',
  'EMPTY_RESPONSE',
]);

const RETRYABLE_TRANSIENT_CODES = new Set([
  RATE_LIMIT_FAILURE_CODE,
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'EMPTY_RESPONSE',
]);

function isDefinitiveAuthFailure(failure: ModelFailureFacts): boolean {
  const code = failure.code?.trim();
  return (code !== undefined && AUTH_CODES.has(code)) || failure.status === 401 || failure.status === 403;
}

function isDefinitiveNonQuotaFailure(failure: ModelFailureFacts): boolean {
  if (isDefinitiveAuthFailure(failure)) return true;
  const code = failure.code?.trim();
  if (code !== undefined && NON_QUOTA_DEFINITIVE_CODES.has(code)) return true;
  const status = failure.status;
  return status === 400 || status === 404 || status === 422 || (status !== undefined && status >= 500);
}

function matchesZhipu1113(failure: ModelFailureFacts): boolean {
  const code = failure.code?.trim();
  if (code === '1113') return true;
  if (!ZHIPU_INSUFFICIENT_BALANCE_CODE.test(failure.message)) return false;
  return (
    failure.status === 429 ||
    code === undefined ||
    code === '' ||
    code === RATE_LIMIT_FAILURE_CODE ||
    code === 'HTTP_429' ||
    code === 'UNKNOWN'
  );
}

/**
 * Identify failures that unambiguously indicate exhausted account balance,
 * resource packages, or billing quota — even when an upstream adapter surfaced
 * HTTP 429 as `RATE_LIMIT`.
 *
 * Definitive auth (`401`/`403`/`AUTH`), client request (`400`/`404`/`422`/`INVALID_REQUEST`),
 * context-window, server (`5xx`), timeout, transport, and plain transient HTTP 429
 * rate-limit failures return `false` even when message text contains misleading
 * billing/quota phrases.
 */
export function isQuotaOrBalanceExhaustedFailure(failure: ModelFailureFacts): boolean {
  if (isDefinitiveAuthFailure(failure)) return false;
  const code = failure.code?.trim();
  if (code === QUOTA_FAILURE_CODE || code === ACCOUNT_QUOTA_FAILURE_CODE || failure.status === 402) {
    return true;
  }
  if (isDefinitiveNonQuotaFailure(failure)) return false;
  if (matchesZhipu1113(failure)) return true;
  const detail = [code, failure.message].filter((part): part is string => typeof part === 'string' && part.length > 0).join(' ');
  if (STRONG_BALANCE_OR_PACKAGE_PATTERNS.some((pattern) => pattern.test(detail))) return true;
  if (GENERAL_QUOTA_PATTERNS.some((pattern) => pattern.test(detail))) {
    // Do not misclassify transient per-minute/concurrency rate-limit messages
    // (for example "Quota exceeded for requests per minute") as billing quota exhaustion.
    return !TRANSIENT_RATE_WINDOW.test(failure.message);
  }
  return false;
}

/**
 * Reclassify a misclassified balance/resource-package exhaustion failure
 * (e.g. HTTP 429 + code 1113 reported as `RATE_LIMIT`) to canonical `QUOTA`
 * and clear `providerRetryAfterMs`. Unrelated failures are returned unchanged.
 */
export function normalizeModelFailure<T extends ModelFailureFacts>(failure: T): T {
  if (!isQuotaOrBalanceExhaustedFailure(failure)) return failure;
  const trimmedCode = failure.code?.trim();
  const canonicalCode = trimmedCode === ACCOUNT_QUOTA_FAILURE_CODE ? ACCOUNT_QUOTA_FAILURE_CODE : QUOTA_FAILURE_CODE;
  if (failure.code === canonicalCode && failure.providerRetryAfterMs === undefined) {
    return failure;
  }
  const { providerRetryAfterMs: _droppedRetryAfter, ...rest } = failure;
  return {
    ...rest,
    code: canonicalCode,
  } as T;
}

export interface ClassifiedModelFailure {
  readonly kind: ModelFailureKind;
  readonly code: string;
  readonly autoRetryable: boolean;
  readonly onboardingReason: OnboardingModelFailureReason;
}

/** Classify normalized model failure facts for retry gating and recovery UI. */
export function classifyModelFailure(failure: ModelFailureFacts): ClassifiedModelFailure {
  const normalized = normalizeModelFailure(failure);
  const code = normalized.code?.trim() || 'UNKNOWN';
  const status = normalized.status;

  if (AUTH_CODES.has(code) || status === 401 || status === 403) {
    return { kind: 'auth', code, autoRetryable: false, onboardingReason: 'auth-failed' };
  }
  if (code === QUOTA_FAILURE_CODE || code === ACCOUNT_QUOTA_FAILURE_CODE || status === 402) {
    return { kind: 'quota', code, autoRetryable: false, onboardingReason: 'quota-exhausted' };
  }
  if (code === RATE_LIMIT_FAILURE_CODE || status === 429) {
    return { kind: 'rate-limit', code, autoRetryable: true, onboardingReason: 'rate-limited' };
  }
  if (code === 'CONTEXT_WINDOW_EXCEEDED') {
    return { kind: 'context-window', code, autoRetryable: false, onboardingReason: 'model-request-failed' };
  }
  if (code === 'IMAGE_OFFLOAD_REQUIRED') {
    return { kind: 'other', code, autoRetryable: false, onboardingReason: 'model-request-failed' };
  }
  if (code === 'TIMEOUT') {
    return { kind: 'timeout', code, autoRetryable: true, onboardingReason: 'model-request-failed' };
  }
  if (code === 'TRANSPORT') {
    return { kind: 'transport', code, autoRetryable: true, onboardingReason: 'model-request-failed' };
  }
  if (code === 'SERVER' || (status !== undefined && status >= 500)) {
    return { kind: 'server', code, autoRetryable: true, onboardingReason: 'model-request-failed' };
  }
  if (code === 'INVALID_REQUEST' || status === 400 || status === 404 || status === 422) {
    return { kind: 'invalid-request', code, autoRetryable: false, onboardingReason: 'model-request-failed' };
  }
  return {
    kind: 'other',
    code,
    autoRetryable: RETRYABLE_TRANSIENT_CODES.has(code),
    onboardingReason: 'model-request-failed',
  };
}

export function onboardingFailureReason(failure: ModelFailureFacts): OnboardingModelFailureReason {
  return classifyModelFailure(failure).onboardingReason;
}
