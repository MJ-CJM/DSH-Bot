import { groupChoice } from './group-choice.js';
import { useId } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupRecord } from '../../shared/groups.js';
import styles from '../styles/groups.module.css';

type Mode = GroupRecord['mode'] | 'leader';

/** The Host stores natural + onDemand separately. Show the actual outcome
 * as one choice, including old groups where an absent flag means everyone. */
export function GroupBehavior({ mode, onDemand, disabled, onChange, t }: {
  mode: Mode;
  onDemand: boolean;
  disabled: boolean;
  onChange(mode: Mode, onDemand: boolean): void;
} & PropsLocale<'dsh-bot'>) {
  const hint = useId();
  const value = mode === 'natural' && !onDemand ? 'broadcast' : mode;
  return <>
    <label className={styles.collaborationField}>
      <span>{t('groups.mode')}</span>
      <select className={`${styles.collaborationControl} ${styles.collaborationSelect}`}
        data-group-settings-mode="" aria-describedby={hint} disabled={disabled} value={value}
        {...groupChoice(next => {
          if (next === 'natural' || next === 'broadcast') onChange('natural', next === 'natural');
          else if (next === 'leader' || next === 'mention' || next === 'round-robin') onChange(next, onDemand);
        })}>
        <option value="natural">{t('groups.replyPicker.demand')}</option>
        <option value="leader">{t('groups.leader')}</option>
        <option value="round-robin">{t('groups.round-robin')}</option>
        <option value="broadcast">{t('groups.behavior.broadcast')}</option>
        <option value="mention">{t('groups.behavior.require')}</option>
      </select>
    </label>
    <p id={hint} className={styles.modeHint} data-group-mode-hint="">
      {t(value === 'broadcast' ? 'groups.behavior.broadcastHelp' : value === 'natural' ? 'groups.rules.routingHint' : `groups.modeHint.${value}`)}
    </p>
  </>;
}
