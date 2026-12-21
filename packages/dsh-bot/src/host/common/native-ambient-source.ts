import type { UserMessage } from '@deepseek-ai/dsh-llm';

/** Exact native context/catalog sources, not human or teammate authorization.
 * Public source definitions: dsh-agent-loop, dsh-system-prompt, dsh-tool-skill
 * (SkillCatalogSource) and dsh-user-approval (ContextFormed policy notice).
 * `repeat-tool-reminder` is the agent loop's own notice inside the current turn when a
 * tool call repeats (a released native producer kind, see dsh-session-format-v3-to-v4).
 * It is neither a new human input nor a background report.
 * Unknown sources intentionally remain substantive to the provenance guards.
 */
export const NATIVE_AMBIENT_SOURCE_KINDS = Object.freeze([
  'agent-instructions', 'runtime-context', 'time-context', 'tmux-context',
  'skill-catalog', 'user-approval', 'model-selection', 'repeat-tool-reminder',
] as const);
const nativeAmbientKinds: ReadonlySet<string> = new Set(NATIVE_AMBIENT_SOURCE_KINDS);
export function isNativeAmbientSource(kind: string): boolean {
  return nativeAmbientKinds.has(kind);
}

// A restored host can append a reset after the Bot's pre-step decision. The
// same source also carries program results and spilled images. Only the fixed
// notices contain no tool or user data, including when replaying an old step.
const resetNotices = new Set([
  'Program environment reset; retained variables cleared. Completed tool effects remain.',
  ...['run_code', 'cua_run_code'].flatMap(name => {
    const text = '<system-reminder>\nThis session has a fresh persistent PTC environment for `' + name +
      '`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.';
    return [`${text}\n</system-reminder>`, `${text} The parent session has its own environment.\n</system-reminder>`];
  }),
]);

export function isNativeAmbientMessage(message: UserMessage): boolean {
  if (message.source.kind !== 'ptc-mode') return isNativeAmbientSource(message.source.kind);
  const [block] = message.content;
  return Object.keys(message.source).length === 1 && message.content.length === 1 && block?.type === 'text' &&
    Object.keys(block).length === 2 && resetNotices.has(block.text);
}
