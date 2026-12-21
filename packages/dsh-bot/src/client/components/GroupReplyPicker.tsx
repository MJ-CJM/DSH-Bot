import { useState } from 'react';
import { Button, IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupRecord, GroupReplyMode } from '../../shared/groups.js';
import type { MentionTarget } from '../group-mentions.js';
import type { BotRecord } from '../../shared/schema.js';
import { BotAvatar } from './BotAvatar.js';
import styles from '../styles/groups.module.css';

type Props = PropsLocale<'dsh-bot'> & {
  group: GroupRecord;
  members: MentionTarget[];
  bots: BotRecord[];
  explicitIds: string[];
  disabled: boolean;
  onChoose(mode: GroupReplyMode | null): void;
};

/** The checkmark is the saved group preference. The button previews this draft. */
export function GroupReplyPicker({ group, members, bots, explicitIds, disabled, onChoose, t }: Props) {
  const [open, setOpen] = useState(false);
  const mode = group.replyMode;
  const selected = mode?.kind === 'member' ? `bot:${mode.memberId}` : mode?.kind ?? 'default';
  const all = t('groups.replyPicker.all');
  const mentions = t('groups.replyPicker.mentions');
  const groupRule = group.mode !== 'natural' ? t(`groups.${group.mode}`) :
    group.leader ? t('groups.leader') : group.onDemand ? t('groups.replyPicker.demand') : all;
  const duplicate = (member: MentionTarget) => members.some(other => other.id !== member.id && other.name === member.name);
  const memberName = (id: string) => {
    const member = members.find(row => row.id === id);
    if (!member) return t('groups.unavailable');
    return duplicate(member) ? `${member.name} (${member.botId})` : member.name;
  };
  const saved = mode?.kind === 'member' ? memberName(mode.memberId) :
    mode?.kind === 'all' ? all : mode?.kind === 'mentions' ? mentions : groupRule;
  const current = explicitIds.length > 1
    ? explicitIds.length === members.length ? all : t('groups.replyPicker.count', { count: explicitIds.length })
    : explicitIds[0] ? memberName(explicitIds[0]) : saved;
  const items: MenuEntry[] = [
    { type: 'label', id: 'title', text: t('groups.replyPicker.title') },
    ...members.map(member => {
      const bot = bots.find(row => row.id === member.botId);
      return { id: `bot:${member.id}`, label: <span className={styles.replyMember} data-reply-member={member.id} title={memberName(member.id)}>
        <BotAvatar bot={bot ?? { id: member.botId }} size={20} />
        <span>{member.name}</span>{duplicate(member) && <small>{member.botId}</small>}
      </span> };
    }),
    { type: 'separator', id: 'rules' },
    { id: 'all', label: all },
    { id: 'mentions', label: mentions },
    { id: 'default', label: t('groups.replyPicker.default', { rule: groupRule }) },
  ];
  function choose(id: string) {
    setOpen(false);
    if (disabled || id === selected) return;
    if (id === 'default') onChoose(null);
    else if (id === 'all' || id === 'mentions') onChoose({ kind: id });
    else {
      const member = members.find(row => `bot:${row.id}` === id);
      if (member) onChoose({ kind: 'member', memberId: member.id });
    }
  }
  return <span className={`${styles.modelControl} ${styles.replyChoice}`}>
    <Menu open={open && !disabled} portal autoFocus side="top" selectedId={selected} items={items}
      className={styles.modelMenuAnchor} listClassName={styles.replyMenu} onSelect={choose} onClose={() => setOpen(false)}
      anchor={<Button type="button" variant="ghost" size="sm" data-group-reply-picker="" className={styles.modelTrigger}
        aria-label={t('groups.replyPicker.current', { name: current })} aria-haspopup="menu" aria-expanded={open && !disabled}
        title={t('groups.replyPicker.hint', { name: saved })} disabled={disabled} onClick={() => setOpen(!open)}>
        <span className={styles.replyPrefix}>{t('groups.replyPicker.prefix')}</span>
        <span className={styles.modelTriggerLabel}>{current}</span><IconChevronDownOutlineRegular size={14} />
      </Button>} />
  </span>;
}
