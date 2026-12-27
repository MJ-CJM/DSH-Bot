import { hasOperationCode } from '../shared/operation-errors.js';
import { RESTART_REQUIRED_CODE, requiresRestart } from './restart-required.js';
import type { CatalogError } from './state.js';

// A missing group in a just-restored native chat may precede registration.
// Never treat a denied read, a broken contract or a confirmed withdrawal as startup.
export function canRecoverGroupRead(error?: CatalogError): boolean {
  if (!error?.code) return true;
  if (requiresRestart(error)) return false;
  return error.code === RESTART_REQUIRED_CODE || hasOperationCode(error, 'unavailable') ||
    ['gateway/service-unavailable', 'gateway/context-unavailable', 'gateway/invocation-unavailable',
      'gateway/lookup-unavailable', 'gateway/method-unavailable'].includes(error.code);
}
