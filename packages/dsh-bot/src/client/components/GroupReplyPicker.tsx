import { useState, type ReactNode } from 'react';
import { Button, IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupRecord } from '../../shared/groups.js';
import { replyLabels, replyName, type TemporaryReply } from '../group-reply.js';
import type { MentionTarget } from '../group-mentions.js';
import type { BotRecord } from '../../shared/schema.js';
import { BotAvatar } from './BotAvatar.js';
import { Modal } from './Modal.js';
import styles from '../styles/groups.module.css';

type Props = PropsLocale<'dsh-bot'> & {
  memberBadge?(id: string): ReactNode;
  group: GroupRecord;
  members: MentionTarget[];
  bots: BotRecord[];
  explicitIds: string[];
  temporary?: TemporaryReply;
  joint?: boolean;
  explainReview?: boolean;
  disabled: boolean;
  onChoose(mode?: TemporaryReply): void;
  jointDraft?(reviewer: string, partner: string): string | undefined;
  subject?: { id: string; preview: string };
  onInsert(text: string, reviewer: string, partner: string): void;
};

type Selection = { revision: number; subjectId?: string; ids: string[] };

/** Selection is local to the draft. The persistent preference lives in group settings. */
export function GroupReplyPicker({ memberBadge, group, members, bots, explicitIds, temporary, joint, explainReview, disabled, onChoose, jointDraft, subject, onInsert, t }: Props) {
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const selected = temporary?.kind === 'member' ? `bot:${temporary.memberId}` : temporary?.kind ?? 'default';
  const all = t('groups.replyPicker.all');
  const { effective: saved } = replyLabels(group, members, t);
  const duplicate = (member: MentionTarget) => members.some(other => other.id !== member.id && other.name === member.name);
  const memberName = (id: string) => replyName(members, id, t);
  const current = temporary?.kind === 'multiple' && !joint
    ? t('groups.replyPicker.individual', { count: temporary.memberIds.length })
    : explicitIds.length > 1
    ? !joint && explicitIds.length === members.length ? all : t('groups.replyPicker.count', { count: explicitIds.length })
    : explicitIds[0] ? memberName(explicitIds[0]) : saved;
  const items: MenuEntry[] = [
    { type: 'label', id: 'title', text: t('groups.replyPicker.title') },
    { id: 'default', label: t('groups.replyPicker.default', { rule: saved }) },
    ...(members.length >= 2 ? [{ id: 'multiple', label: t('groups.replyPicker.multiple') }] : []),
    { type: 'separator', id: 'rules' },
    ...members.map(member => {
      const bot = bots.find(row => row.id === member.botId);
      return { id: `bot:${member.id}`, label: <span className={styles.replyMember} data-reply-member={member.id} title={memberName(member.id)}>
        <BotAvatar bot={bot ?? { id: member.botId }} size={20} />
        <span>{member.name}</span>{duplicate(member) && <small>{member.botId}</small>}
        {memberBadge?.(member.id)}
      </span> };
    }),
    { id: 'all', label: all },
  ];
  function choose(id: string) {
    setOpen(false);
    if (disabled) return;
    if (id === 'multiple') {
      const ids = temporary?.kind === 'multiple' ? temporary.memberIds : temporary?.kind === 'member' ? [temporary.memberId] : [];
      setSelection({ revision: group.membershipRevision, subjectId: subject?.id, ids: ids.filter(id => members.some(m => m.id === id)) });
      return;
    }
    if (id === selected && id === 'default') return;
    if (id === 'default') onChoose();
    else if (id === 'all') onChoose({ kind: id });
    else {
      const member = members.find(row => `bot:${row.id}` === id);
      if (member) onChoose({ kind: 'member', memberId: member.id });
    }
  }
  return <><span className={`${styles.modelControl} ${styles.replyChoice}`}>
    <Menu open={open && !disabled} portal autoFocus side="top" selectedId={selected} items={items}
      className={styles.modelMenuAnchor} listClassName={styles.replyMenu} onSelect={choose} onClose={() => setOpen(false)}
      anchor={<Button type="button" variant="ghost" size="sm" data-group-reply-picker="" className={styles.modelTrigger}
        aria-label={t('groups.replyPicker.current', { name: current })} aria-haspopup="menu" aria-expanded={open && !disabled}
        title={t('groups.replyPicker.hint', { name: saved })} disabled={disabled} onClick={() => setOpen(!open)}>
        <span className={styles.replyPrefix}>{t('groups.replyPicker.prefix')}</span>
        <span className={styles.modelTriggerLabel}>{current}</span><IconChevronDownOutlineRegular size={14} />
      </Button>} />
  </span>
    {selection && <MultipleRecipients memberBadge={memberBadge} revision={group.membershipRevision} selection={selection} onSelection={setSelection} members={members} bots={bots}
      disabled={disabled} subject={subject} explainReview={explainReview} jointDraft={jointDraft} onChoose={onChoose} onInsert={onInsert} t={t} />}
  </>;
}

function MultipleRecipients({ memberBadge, revision, selection, onSelection, members, bots, disabled, subject, explainReview, jointDraft, onChoose, onInsert, t }:
  Pick<Props, 'memberBadge' | 'members' | 'bots' | 'disabled' | 'subject' | 'explainReview' | 'jointDraft' | 'onChoose' | 'onInsert' | 't'> & {
    revision: number; selection: Selection; onSelection(value?: Selection): void;
  }) {
  const memberName = (id: string) => replyName(members, id, t);
  const checked = members.filter(member => selection.ids.includes(member.id));
  const stale = revision !== selection.revision || selection.ids.length !== checked.length;
  const changed = selection.subjectId !== subject?.id;
  const preview = checked.length === 2 && !stale && !changed && subject ? checked.flatMap((reviewer, i) => {
    const peer = checked[1 - i];
    const text = peer && jointDraft?.(reviewer.id, peer.id);
    return text && peer ? [{ reviewer, peer, text }] : [];
  }) : [];
  return <Modal t={t} title={t('groups.replyPicker.multiple')} description={t('groups.replyPicker.multiHint')}
      onClose={() => onSelection()}>
      <div className={styles.multipleReplies} data-group-multiple-replies="">
        <fieldset className={styles.multipleList} aria-label={t('groups.view.members')}>
          {members.map(member => <label key={member.id}>
            <input type="checkbox" value={member.id} disabled={disabled || stale} checked={selection.ids.includes(member.id)}
              onChange={event => onSelection({ ...selection, ids: event.target.checked
                ? [...selection.ids, member.id] : selection.ids.filter(id => id !== member.id) })} />
            <BotAvatar bot={bots.find(bot => bot.id === member.botId) ?? { id: member.botId }} size={20} />
            {memberName(member.id)}{memberBadge?.(member.id)}
          </label>)}
        </fieldset>
        {stale && <p role="alert">{t('groups.replyPicker.stale')}</p>}
        <Button type="button" variant="primary" disabled={disabled || stale || checked.length < 2}
          onClick={() => { onChoose({ kind: 'multiple', memberIds: checked.map(m => m.id) }); onSelection(); }}>
          {t('groups.replyPicker.individual', { count: checked.length })}
        </Button>
        {checked.length === 2 && !stale && changed && <p role="alert">{t('groups.replyPicker.reviewChanged')}</p>}
        {checked.length === 2 && !stale && !changed && !preview.length && explainReview &&
          <p className={styles.modeHint} data-review-guidance="">{t('groups.replyPicker.reviewGuide')}</p>}
        {preview.length > 0 && <div className={styles.multipleSynthesis}>
          <strong className={styles.synthesisTitle}>{t('groups.replyPicker.synthesize')}</strong>
          <p data-review-subject="">{t('groups.replyPicker.subject', { text: subject?.preview ?? '' })}</p>
          {preview.map(({ reviewer, peer, text }) => <Button key={reviewer.id} className={styles.synthesisOption} type="button" variant="outline" size="sm"
            title={text} aria-description={t('groups.replyPicker.joint', { first: memberName(peer.id), last: memberName(reviewer.id) })}
            disabled={disabled} onClick={() => { onInsert(text, reviewer.id, peer.id); onSelection(); }}>
            {t('groups.replyPicker.reviewer', { name: memberName(reviewer.id) })}
          </Button>)}
          <p className={styles.modeHint}>{t('groups.replyPicker.jointHint')}</p>
        </div>}
      </div>
    </Modal>;
}
