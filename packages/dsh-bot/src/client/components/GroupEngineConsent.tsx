import { Button, Checkbox, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useState } from 'react';
import { engineName, type RuntimeSource } from '../../shared/external-dispatch.js';
import type { GroupView } from '../../shared/groups.js';
import { BotAvatar, type BotAvatarProps } from './BotAvatar.js';
import { TimedStatus } from './ChatReceipt.js';
import { Modal } from './Modal.js';
import { useStyleSheet } from '../use-style-sheet.js';
import dialogStyles from '../styles/bots.module.css';
import css from '../styles/group-engine-consent.module.css?inline';
import styles from '../styles/group-engine-consent.module.css';

type Route = NonNullable<GroupView['engines']>[number];
export type InspectedEngine = {
  scope: string; proof: string; account: string; model: string; source: RuntimeSource; version: string;
};
export type GroupEngineReview = {
  settings?: boolean; team?: boolean; handoff?: boolean; excluded?: string[]; key: string; round: boolean; once: boolean; directory: string; canWrite: boolean; write: boolean; instructions: boolean;
  recipients: { route: Route; optional?: boolean; name: string; avatar: BotAvatarProps['bot'] }[];
  canRemember?: boolean; remember?: boolean;
  checks?: InspectedEngine[]; failure?: string; stale?: boolean;
};

export function GroupEngineConsent({ review, checkingIndex, canConfirm, onChange, onClose, onConfirm, onRevoke, t }: PropsLocale<'dsh-bot'> & {
  review: GroupEngineReview; checkingIndex: number; canConfirm: boolean; onChange(value: GroupEngineReview): void; onClose(): void; onConfirm(): void; onRevoke?(): void;
}) {
  useStyleSheet('group-engine-consent', css);
  const [startedAt] = useState(Date.now);
  const current = review.recipients[checkingIndex];
  const needsDelegate = review.handoff && !review.recipients.some(r => r.optional && !review.excluded?.includes(r.route.memberId));
  const ready = !review.failure && review.recipients.length > 0 && !needsDelegate &&
    review.recipients.every(({ route }) => review.checks?.some(check => check.scope === route.scope && check.proof));
  const write = review.canWrite && review.write;
  return <Modal title={t(review.settings ? 'groupCode.settings' : review.once ? 'groupCode.taskTitle' : 'groupCode.consentTitle')} t={t} onClose={onClose} className={styles.consentDialog}>
    <div className={styles.engineConsent} data-group-engine-consent="">
      <div className={styles.consentRecipients}>
        {review.recipients.map(({ route, name, avatar, optional }) => {
          const check = review.checks?.find(item => item.scope === route.scope);
          return <div className={styles.consentRecipient} key={route.memberId}>
            <BotAvatar bot={avatar} size={32} />
            <div>
              <div className={styles.consentIdentity}>
                {optional ? <Checkbox disabled={!review.checks} checked={!review.excluded?.includes(route.memberId)} label={name}
                  onChange={include => onChange({ ...review, excluded: include ? review.excluded?.filter(id => id !== route.memberId)
                    : [...(review.excluded ?? []), route.memberId] })} /> : <strong>{name}</strong>}
                <span>{route.engine || !check ? engineName(route) : t(`engine.${check.source}`)} {check?.version}</span>
              </div>
              {check && <div className={styles.consentRuntime}>
                <span>{check.model}</span><span>{check.account}</span>
              </div>}
              {route.engine && check && <p>{route.files?.length ? `${t('engine.snapshot')} · ${route.files.join(', ')}` : t('engine.product.ready')}
                {route.editable && ` · ${t('engine.canWrite')} ${route.editable}`}</p>}
            </div>
          </div>;
        })}
      </div>
      {review.failure ? <div role="alert">{review.failure} · {t(review.stale ? 'groupCode.scopeChanged' : 'engine.changed')}</div>
        : !review.checks && current ? <p><TimedStatus t={t} startedAt={startedAt} stage={t('groupCode.checkingMember', {
          name: current.name, index: checkingIndex + 1, total: review.recipients.length,
        })} /></p>
        : needsDelegate ? <p role="status">{t('groupCode.chooseDelegate')}</p>
        : !ready && <p role="alert">{t('engine.changed')}</p>}
      {review.settings && review.recipients[0]?.route.hostReview && <p>{t('groupCode.hostReview')}</p>}
      <div className={styles.consentDirectory}>
        <div><IconFolderOpenOutlineRegular size={16} />{t('dispatch.directory')}
          <span data-write={write}>{t(!write ? 'groupCode.readOnly' : review.remember ? 'groupCode.alwaysWritable' : review.settings ? 'groupCode.nextWritable' : 'groupCode.writable')}</span>
        </div>
        <code dir="auto">{review.directory}</code>
      </div>
      {!review.once && <div className={styles.consentChoices}>
        <Checkbox disabled={!ready} checked={review.instructions} label={t('groupCode.instructions')}
          onChange={instructions => onChange({ ...review, instructions })} />
        {review.canRemember ? <>
          <div className={styles.accessLevels} role="radiogroup" aria-label={t('dispatch.directory')}>
            {(['readOnly', 'readAlways', 'writeOnce', 'writeAlways'] as const).map(level => {
              const edit = level === 'writeOnce' || level === 'writeAlways';
              const remember = level === 'readAlways' || level === 'writeAlways';
              if (edit && !review.canWrite) return null;
              return <label key={level}>
                <input type="radio" name="group-engine-access" disabled={!ready}
                  checked={write === edit && !!review.remember === remember}
                  onChange={() => onChange({ ...review, write: edit, remember })} />
                {t(review.settings && level === 'writeOnce' ? 'groupCode.writeNext' : `groupCode.${level}`)}
              </label>;
            })}
          </div>
          <p>{t('groupCode.scopeHint')}</p>
        </> : review.canWrite && <Checkbox disabled={!ready} checked={write} label={t(review.settings ? 'groupCode.writeNext' : 'groupCode.writeOnce')}
          onChange={value => onChange({ ...review, write: value })} />}
      </div>}
      <p>{t(review.handoff ? 'groupCode.handoffHint' : review.team ? 'groupCode.team' : review.once ? 'groupCode.once' : 'groupCode.share')}</p>
    </div>
    <footer className={dialogStyles.dialogFooter}>
      {onRevoke && <Button type="button" variant="ghost" disabled={!canConfirm} onClick={onRevoke}>
        {t('groupCode.revoke')}
      </Button>}
      <Button type="button" variant="ghost" onClick={onClose}>{t('actions.cancel')}</Button>
      <Button type="button" variant="primary" disabled={!canConfirm || !ready} onClick={onConfirm}>
        {t(review.settings ? 'groupCode.save' : review.remember ? 'groupCode.saveSend' : write ? 'groupCode.sendWrite' : 'groupCode.sendRead')}
      </Button>
    </footer>
  </Modal>;
}
