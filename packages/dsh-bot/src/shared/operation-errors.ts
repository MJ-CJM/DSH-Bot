/** Public error identity shared by Host and Client; no Host runtime dependencies. */
export const OPERATION_CODES = {
  invalid: 'dsh-bot/invalid',
  conflict: 'dsh-bot/conflict',
  busy: 'dsh-bot/busy',
  'not-found': 'dsh-bot/not-found',
  unavailable: 'dsh-bot/unavailable',
  unsupported: 'dsh-bot/unsupported',
  'approval-denied': 'dsh-bot/approval-denied',
  'budget-exhausted': 'dsh-bot/budget-exhausted',
  'exchange-closed': 'dsh-bot/exchange-closed',
  'message-too-large': 'dsh-bot/message-too-large',
  'dispatch-scope': 'dsh-bot/dispatch-scope',
  'codex-not-installed': 'dsh-bot/codex-not-installed',
  'codex-ambiguous': 'dsh-bot/codex-ambiguous',
  'codex-unsupported': 'dsh-bot/codex-unsupported',
  'codex-start-timeout': 'dsh-bot/codex-start-timeout',
  'main-not-attached': 'dsh-bot/main-not-attached',
  'codex-sign-in-required': 'dsh-bot/codex-sign-in-required',
  'answers-not-sent': 'dsh-bot/answers-not-sent',
  'route-loop': 'dsh-bot/route-loop',
  'member-limit': 'dsh-bot/member-limit',
  'mention-not-member': 'dsh-bot/mention-not-member',
  'recovery-needed': 'dsh-bot/recovery-needed',
  'memory-text-required': 'dsh-bot/memory-text-required',
  'relay-topic-required': 'dsh-bot/relay-topic-required',
  'guest-ambiguous': 'dsh-bot/guest-ambiguous',
  'leader-unavailable': 'dsh-bot/leader-unavailable',
  'guest-unavailable': 'dsh-bot/guest-unavailable',
  'guest-changed': 'dsh-bot/guest-changed',
  'group-data-blocked': 'dsh-bot/group-data-blocked',
  'dispatch-recipient-unconfirmed': 'dsh-bot/dispatch-recipient-unconfirmed',
  'dispatch-task-unconfirmed': 'dsh-bot/dispatch-task-unconfirmed',
  'dispatch-material-unapproved': 'dsh-bot/dispatch-material-unapproved',
  'group-export-preference-failed': 'dsh-bot/group-export-preference-failed',
  'group-export-sent-receipt-failed': 'dsh-bot/group-export-sent-receipt-failed',
} as const;
export type OperationCode = keyof typeof OPERATION_CODES;
export type OperationErrorCode = (typeof OPERATION_CODES)[OperationCode];
export function hasOperationCode(error: unknown, code: OperationCode): error is { code: OperationErrorCode } {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === OPERATION_CODES[code];
}
