/** Shared pure path helpers for UI workspace pickers and labels (no Node fs imports). */
function splitPathSegments(path: string): string[] {
  return path.split(path.startsWith('/') ? '/' : /[\\/]/u).filter(Boolean);
}

/** The Host validates the ID and resulting directory separately. The Client
 * uses the same naming rule only for display, never to infer permissions. */
export function groupWorkspaceFolder(id: string, groupName?: string): string {
  const shortHash = id.slice('group:'.length, 'group:'.length + 12);
  const slug = (groupName ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 24)
    .replace(/-+$/gu, '');
  return slug ? `${slug}-${shortHash}` : `group-${shortHash}`;
}

/** A renamed group can keep the directory created under its previous name. */
export function isGroupWorkspaceFolder(cwd: string, groupId: string): boolean {
  if (!/^group:[a-f0-9]{64}$/u.test(groupId)) return false;
  const segments = splitPathSegments(cwd);
  if (segments.at(-3)?.toLowerCase() !== 'dsh-bot' || segments.at(-2)?.toLowerCase() !== 'groups') return false;
  const folder = segments.at(-1);
  const split = folder?.lastIndexOf('-') ?? -1;
  return !!folder && split > 0 && groupWorkspaceFolder(groupId, folder.slice(0, split)) === folder;
}

/** Whether a workspace path matches an internal DSH or DSH-Bot managed layout
 * (`.../.dsh[/...]`, `.../dsh-bot/bots[/...]`, `.../dsh-bot/groups[/...]`, or
 * `.../dsh-bot/bot-files[/...]` at any depth) that should be hidden from UI
 * quick-pick dropdowns for other Bots or groups.
 *
 * Case-insensitive segment matching is intentional so macOS/Windows case-insensitive
 * volumes do not leak internal paths into quick-pick lists. Because a pure browser
 * helper cannot inspect POSIX volume case-sensitivity or custom `DSH_HOME`, this is
 * strictly a UI quick-list filter; manual directory selection remains available and
 * Host `home.ts` (`resolveUserCwd` / `isManagedWorkspacePath`) is the sole security boundary.
 */
export function isManagedInternalWorkspacePath(path: string): boolean {
  const segments = splitPathSegments(path).map(segment => segment.toLowerCase());
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === '.dsh') return true;
    if (seg === 'dsh-bot') {
      const next = segments[i + 1];
      if (next === 'bots' || next === 'groups' || next === 'bot-files') return true;
    }
  }
  return false;
}

/** Compact display label for the conversation directory button.
 * Shows `<botId>/home` for Bot private homes (matching case-insensitively with
 * `isManagedInternalWorkspacePath`) so distinct Bots remain distinguishable.
 */
export function formatConversationDirectoryLabel(cwd: string): string {
  if (/^[a-z]:[\\/]*$/iu.test(cwd)) return cwd;
  const segments = splitPathSegments(cwd);
  const leaf = segments.at(-1);
  const managedBotHome =
    segments.length >= 4 &&
    leaf?.toLowerCase() === 'home' &&
    segments.at(-3)?.toLowerCase() === 'bots' &&
    segments.at(-4)?.toLowerCase() === 'dsh-bot';
  return managedBotHome ? `${segments.at(-2)}/${leaf}` : leaf ?? cwd;
}
