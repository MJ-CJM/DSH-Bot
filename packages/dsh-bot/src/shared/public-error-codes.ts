import { OPERATION_CODES } from './operation-errors.js';

/** Codes of the Host's `DshBotError`; its TypeScript type is derived from this list. */
export const DSH_BOT_ERROR_CODES = [
  'bot/not-found',
  'bot/conflict',
  'bot/invalid',
  'memory/not-found',
  'memory/too-large',
  'memory/rejected',
  'memory/consolidation-limit',
  'store/unavailable',
  'activity/not-found',
  'bot/preset-failed',
  'bot/rollback-failed',
  'bot/unavailable',
  'bot/home-removal-blocked',
  'bot/home-cleanup-failed',
  'bot/session-removal-blocked',
  'bot/session-cleanup-failed',
] as const;

/** Codes this plugin raises with the native `HarnessError` (tools and the model route checks). */
const PLUGIN_RUN_CODES = [
  'automation/approval-off', 'automation/conflict', 'automation/depth', 'automation/invalid', 'automation/unavailable',
  // A teammate exchange that ended or timed out, see host/messaging/tool.ts.
  'automation/exchange-closed', 'automation/exchange-timeout', 'automation/message-too-large',
  'automation/dispatch-scope', 'automation/answers-not-sent',
  // Sidekick model route check, see host/messaging/peer-failure.ts.
  'DSH_BOT_SIDEKICK_MODEL',
] as const;

/** Failure codes DSH publishes: the provider-neutral constants of `@deepseek-ai/dsh-llm`, the classes its
 * providers raise, the code rc.5 records for a hook error, and the gateway's withdrawn-endpoint code. */
const HOST_CODES = [
  'CONTEXT_WINDOW_EXCEEDED', 'QUOTA', 'ACCOUNT_QUOTA', 'EMPTY_RESPONSE', 'INVALID_CREDENTIAL', 'IMAGE_OFFLOAD_REQUIRED',
  'RATE_LIMIT', 'TIMEOUT', 'ABORTED', 'AUTH', 'STREAM_CLOSED', 'UNKNOWN',
  // Structured run and tool codes the group UI already explains (client/group-failure.ts, group-permission-denial.ts).
  'ACCOUNT_SIGNED_OUT', 'ACCOUNT_SIGN_IN_REQUIRED', 'APPROVAL_REJECTED', 'INTERRUPTED', 'FS_SANDBOX_DENIED', 'AUTO_REVIEW_DENIED',
  'gateway/definition-unavailable',
] as const;

/** Error codes known to be public identifiers. Anything else that reached a failure field (an adapter's
 * free-form code, a path, a token) is never copied into a public issue draft. */
export const PUBLIC_ERROR_CODES: ReadonlySet<string> = new Set<string>([
  ...HOST_CODES, ...DSH_BOT_ERROR_CODES, ...Object.values(OPERATION_CODES), ...PLUGIN_RUN_CODES,
  'bot/home-removal-review',
]);
