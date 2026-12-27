import { Button, IconChevronDownOutlineRegular, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { type ReactNode, useId, useRef, useState } from 'react';
import { formatConversationDirectoryLabel, isGroupWorkspaceFolder } from '../../shared/workspace-paths.js';
import styles from '../styles/groups.module.css';

/** Keep both pickers mounted while collapsed. This preserves in-flight changes
 * and lets /model open its native menu in the same render as the disclosure. */
export function GroupComposerTools({ cwd, groupId, openRequest, children, t }: {
  cwd: string; groupId?: string; openRequest: number; children: ReactNode;
} & PropsLocale<'dsh-bot'>) {
  const [closedAt, setClosedAt] = useState(openRequest);
  const toggle = useRef<HTMLButtonElement>(null), bodyId = useId();
  const expanded = closedAt !== openRequest;
  const folder = formatConversationDirectoryLabel(cwd);
  const managed = groupId && isGroupWorkspaceFolder(cwd, groupId);
  const title = `${t('groups.composer.tools')} · ${cwd}`;
  return <>
    <Button type="button" size="sm" variant="ghost" data-group-tools-toggle="" ref={toggle}
      className={`${styles.modelTrigger} ${styles.composerToolsToggle}`} aria-label={title} title={title}
      aria-controls={bodyId} aria-expanded={expanded}
      onClick={() => setClosedAt(expanded ? openRequest : -1)}>
      <IconFolderOpenOutlineRegular size={16} />
      <span className={styles.modelTriggerLabel} dir="auto">{managed ? t('groups.composer.managed') : folder}</span>
      <span className={styles.toolsModelLabel}>{t('groups.model')}</span>
      <IconChevronDownOutlineRegular size={12} />
    </Button>
    <fieldset data-group-tools="" id={bodyId} aria-label={t('groups.composer.tools')}
      className={styles.composerTools} hidden={!expanded} onKeyDown={event => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.currentTarget.querySelector('[aria-expanded="true"]')) return;
        event.preventDefault();
        setClosedAt(openRequest);
        toggle.current?.focus();
      }}>
      {children}
    </fieldset>
  </>;
}
