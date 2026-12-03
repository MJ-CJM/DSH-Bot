import en from '../../../locale/en.json' with { type: 'json' };
import zh from '../../../locale/zh.json' with { type: 'json' };

// Kept free of other plugin imports: the route check, inbox evidence and peer results all use it.
/** Error code of the Sidekick route check; a recipient turn that ends with it is reported as a model mismatch. */
export const SIDEKICK_MODEL_CODE = 'DSH_BOT_SIDEKICK_MODEL';
// The 0.2.2-rc.5 Host records an error thrown from a model-stream hook as code UNKNOWN, so the check's
// own refusal texts (both languages) identify it. Matching yields only the code above, never the text.
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
const sidekickRefusals = [en.ui, zh.ui].flatMap(ui => [
  new RegExp(`^${literal(ui['teamUsage.chooseModel'])}$`, 'u'),
  new RegExp(`^${literal(ui['teamUsage.modelMismatch']).replace(/\\\{(?:route|model)\\\}/gu, '.+?')}$`, 'u'),
]);
export function isSidekickRefusal(message: string): boolean {
  return sidekickRefusals.some(pattern => pattern.test(message));
}

/** Desktop 2026-12-03: a bare "closed" left the sender guessing (it blamed the approval setting).
 * The recipient's turn end is recorded as a code only, never its private text. */
export function peerFailureReason(code: string): string {
  if (code === `turn:error:${SIDEKICK_MODEL_CODE}`) return en.tools['bot_message.failedModel'];
  if (code === 'turn:aborted') return en.tools['bot_message.failedStopped'];
  return en.tools['bot_message.failedError'].replace('{code}', () => code.replace(/^turn:(?:error:)?/u, ''));
}
