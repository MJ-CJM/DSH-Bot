import { useEffect, useRef, useState } from 'react';
import { Button, IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular, Menu, MenuItemButton, PathLabel } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useStyleSheet } from '../use-style-sheet.js';
import styles from '../styles/bots.module.css';
import css from '../styles/bots.module.css?inline';

export function ConversationDirectoryPicker({ cwd, original, workspaces, canPickDirectory, onChoose, t }: {
  cwd: string; original?: string | undefined;
  workspaces: readonly { workspaceId: string; path: string }[];
  canPickDirectory: boolean;
  onChoose(path: string | null, signal: AbortSignal): Promise<void>;
} & PropsLocale<'dsh-bot'>) {
  useStyleSheet('bots', css);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const leaf = cwd.split(cwd.startsWith('/') ? '/' : /[\\/]/u).filter(Boolean).at(-1);
  const folder = /^[a-z]:[\\/]*$/iu.test(cwd) ? cwd : leaf ?? cwd;
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);
  const choose = async (path: string | null) => {
    if (pending.current) return;
    setOpen(false); setFailed(false);
    if (path === cwd) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    try { await onChoose(path, request.signal); }
    catch { if (!request.signal.aborted) { setFailed(true); setOpen(true); } }
    finally { if (!request.signal.aborted) setBusy(false); pending.current = null; }
  };
  return <div className={styles.conversationDirectory}>
    <Menu open={open} portal side="top" autoFocus onClose={() => setOpen(false)} listClassName={styles.directoryMenu}
      anchor={<Button type="button" variant="ghost" size="sm" className={styles.directoryTrigger} disabled={busy}
        title={cwd} aria-label={`${t('chat.currentDirectory')} · ${cwd}`} aria-expanded={open} aria-haspopup="menu"
        onClick={() => setOpen(!open)}><IconFolderOpenOutlineRegular size={16} />
        <span className={styles.directoryName} dir="auto">{folder}</span>
        <IconChevronDownOutlineRegular className={styles.directoryChevron} size={12} /></Button>}>
      <div className={styles.directoryInfo}>
        {failed && <div className={styles.error} role="alert">{t('chat.directoryFailed')}</div>}
        <div>{t('chat.currentDirectory')}<span dir="auto">{cwd}</span></div>
        {original && original !== cwd && <div>{t('chat.originalWorkspace')}<span dir="auto">{original}</span></div>}
        <p>{t('chat.directoryScope')}</p>
      </div>
      <div className={styles.directoryHeading}>{t('chat.changeDirectory')}</div>
      {workspaces.map(workspace => <MenuItemButton key={workspace.workspaceId}
        onSelect={() => { void choose(workspace.path); }}>
        <PathLabel path={workspace.path} aria-label={workspace.path} />
      </MenuItemButton>)}
      {canPickDirectory && <MenuItemButton onSelect={() => { void choose(null); }}>
        {t('groups.workspaceOtherFolder')}
      </MenuItemButton>}
    </Menu>
  </div>;
}
