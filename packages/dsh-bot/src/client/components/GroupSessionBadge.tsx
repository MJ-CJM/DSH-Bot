import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupSummary } from '../../shared/groups.js';
import type { GroupActions } from '../groups-state.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { GroupAvatar } from './GroupAvatar.js';
import styles from '../styles/groups.module.css';
import css from '../styles/groups.module.css?inline';
export interface GroupSessionBadgeInjected {
  hooks: { groups: GroupActions['catalog'] };
  onOpenGroup(summary: GroupSummary, section?: 'settings'): void;
}
export function GroupSessionBadge({
  sessionId,
  useGroups,
  onOpenGroup,
  t,
}: Pick<PropsRuntime<'conversation.session.header.utilities'>, 'sessionId'> &
  InjectFace<GroupSessionBadgeInjected> &
  PropsLocale<'dsh-bot'>) {
  const group = useGroups((s) => s.groups.find((g) => g.group.rootSessionId === sessionId));
  useStyleSheet('groups', css, Boolean(group));
  if (!group) return null;
  const { leader, mode, replyMode, supervision, onDemand } = group.group;
  const current = replyMode?.kind === 'member' ? t('groups.replyPicker.fixed')
    : replyMode?.kind === 'all' ? t('groups.replyPicker.all')
    : replyMode?.kind === 'mentions' ? t('groups.replyPicker.mentions')
    : leader ? t(supervision ? 'groups.supervision' : 'groups.leader')
    : mode === 'mention' ? t('groups.behavior.require')
    : mode === 'round-robin' ? t('groups.round-robin')
    : t(onDemand ? 'groups.replyPicker.demand' : 'groups.behavior.broadcast');
  const label = t('groups.openMode', { mode: current });
  return <>
    {!group.group.supergroup && <button type="button" data-group-mode-opener={group.group.id}
      className={styles.sessionBadge} title={label} aria-label={label}
      onClick={() => onOpenGroup(group, 'settings')}>
      <span>{t('groups.mode')}</span>
      <span className={styles.sessionMode}>{current}</span>
    </button>}
    <button
      type="button"
      data-group-details-opener={group.group.id}
      onClick={() => onOpenGroup(group)}
      title={`${t('botMode.detailsAndMaterials')} · ${group.group.name}`}
      aria-label={`${t('botMode.detailsAndMaterials')} · ${group.group.name}`}
      className={styles.sessionBadge}
    >
      <GroupAvatar size={20} />
      <span className={styles.sessionBadgeText}>{group.group.name} · {group.members.filter(member => member.removedAt === undefined).length}</span>
    </button>
  </>;
}
