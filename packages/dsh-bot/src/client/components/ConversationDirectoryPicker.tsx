import type { DirectoryAccess } from '../../shared/capabilities-contract.js';
import { formatConversationDirectoryLabel, isManagedInternalWorkspacePath } from '../../shared/workspace-paths.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular, Menu, MenuItemButton, PathLabel } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useStyleSheet } from '../use-style-sheet.js';
import { Modal } from './Modal.js';
import styles from '../styles/bots.module.css';
import css from '../styles/bots.module.css?inline';

export function ConversationDirectoryPicker({ cwd, original, ownerWorkspace = false, readAccess, workspaces, canPickDirectory, onChoose, onGrantWrite, t }: {
  readAccess?: () => Promise<DirectoryAccess>;
  onGrantWrite?(signal: AbortSignal): Promise<void>;
  cwd: string; ownerWorkspace?: boolean; original?: string | undefined;
  workspaces: readonly { workspaceId: string; path: string }[];
  canPickDirectory: boolean;
  onChoose(path: string | null, signal: AbortSignal): Promise<void>;
} & PropsLocale<'dsh-bot'>) {
  useStyleSheet('bots', css);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const folder = formatConversationDirectoryLabel(cwd);
  const visibleWorkspaces = workspaces.filter(
    workspace => !isManagedInternalWorkspacePath(workspace.path) || workspace.path === original,
  );
  const [review, setReview] = useState(false);
  const [access, setAccess] = useState<DirectoryAccess>();
  const lastRead = useRef(0);
  const refreshAccess = useCallback(async () => {
    if (!readAccess) return;
    const sequence = ++lastRead.current;
    const value = await readAccess().catch(() => 'unknown' as const);
    if (sequence !== lastRead.current) return;
    setAccess(value);
    return value;
  }, [readAccess]);
  useEffect(() => {
    if (cwd !== original) void refreshAccess();
    return () => { lastRead.current++; };
  }, [refreshAccess, cwd, original]);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); }, []);
  const canGrant = !!onGrantWrite && !!readAccess && access === 'needsGrant' && cwd !== original;
  const reviewGrant = () => {
    if (!canGrant || pending.current) return;
    setOpen(false); setFailed(false); setReview(true);
    setAccess(undefined);
    void refreshAccess();
  };
  const choose = async (path: string | null, grant = false) => {
    if (pending.current) return;
    setOpen(false); setFailed(false);
    if (!grant && path === cwd) return;
    if (grant && (!review || !canGrant || path !== cwd)) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    try {
      if (grant && onGrantWrite) await onGrantWrite(request.signal);
      else await onChoose(path, request.signal);
      if (request.signal.aborted) return;
      const effective = await refreshAccess();
      if (grant && !request.signal.aborted) {
        if (effective === 'writable') setReview(false);
        else setFailed(true);
      }
    } catch {
      if (!request.signal.aborted) {
        setFailed(true);
        if (grant) await refreshAccess();
        else setOpen(true);
      }
    } finally { if (!request.signal.aborted) setBusy(false); pending.current = null; }
  };
  const location = <>
    <div>{t('chat.currentDirectory')}<span dir="auto">{cwd}</span></div>
    {original && original !== cwd && <div>{t('chat.originalWorkspace')}<span dir="auto">{original}</span></div>}
    {readAccess && <p role="status">{access ? t(`chat.directoryAccess.${access}`) : t('chat.directoryChecking')}</p>}
  </>;
  return <div className={styles.conversationDirectory}>
    <Menu open={open} portal side="top" autoFocus onClose={() => setOpen(false)} listClassName={styles.directoryMenu}
      anchor={<Button type="button" variant="ghost" size="sm" className={styles.directoryTrigger} disabled={busy}
        title={cwd} aria-label={`${t('chat.currentDirectory')} · ${cwd}`} aria-expanded={open} aria-haspopup="menu"
        onClick={() => { if (!open) void refreshAccess(); setOpen(!open); }}><IconFolderOpenOutlineRegular size={16} />
        <span className={styles.directoryName} dir="auto">{folder}</span>
        <IconChevronDownOutlineRegular className={styles.directoryChevron} size={12} /></Button>}>
      <div className={styles.directoryInfo}>
        {failed && <div className={styles.error} role="alert">{t('chat.directoryFailed')}</div>}
        {location}
        <p>{t(ownerWorkspace ? 'chat.botDirectoryScope' : 'chat.directoryScope')}</p>
      </div>
      {canGrant && <MenuItemButton onSelect={reviewGrant}>{t('chat.reviewDirectoryWrite')}</MenuItemButton>}
      <div className={styles.directoryHeading}>{t('chat.changeDirectory')}</div>
      {visibleWorkspaces.filter(workspace => !ownerWorkspace || workspace.path !== cwd).map(workspace => <MenuItemButton key={workspace.workspaceId}
        onSelect={() => { void choose(workspace.path); }}>
        <PathLabel path={workspace.path} aria-label={workspace.path} />
      </MenuItemButton>)}
      {canPickDirectory && <MenuItemButton onSelect={() => { void choose(null); }}>
        {t('groups.workspaceOtherFolder')}
      </MenuItemButton>}
    </Menu>
    {canGrant && <Button type="button" variant="ghost" size="sm" disabled={busy} title={cwd}
      onClick={reviewGrant}>{t('chat.reviewDirectoryWrite')}</Button>}
    {review && <Modal title={t('chat.reviewDirectoryWrite')} t={t} busy={busy}
      onClose={() => { setReview(false); setFailed(false); }}>
      <div className={styles.editorBody}>
        <div className={styles.directoryInfo}>{location}</div>
        {canGrant && <div>{t('chat.directoryGrantScope')}</div>}
        {failed && <div className={styles.error} role="alert">{t('chat.directoryGrantFailed')}</div>}
      </div>
      <footer className={styles.dialogFooter}>
        <Button type="button" disabled={busy} onClick={() => { setReview(false); setFailed(false); }}>{t('actions.cancel')}</Button>
        {canGrant && <Button type="button" variant="primary" disabled={busy}
          onClick={() => { void choose(cwd, true); }}>{t('chat.grantDirectoryWrite')}</Button>}
      </footer>
    </Modal>}
  </div>;
}
