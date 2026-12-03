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
