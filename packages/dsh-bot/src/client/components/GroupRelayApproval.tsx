import { useEffect, useId, useRef, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { GroupDelivery, GroupView } from '../../shared/groups.js';
import type { GroupMethods } from '../../shared/groups-contract.js';
import { sameBot, sameGroupReaders } from '../../shared/identity.js';
import { formatList } from '../format.js';
import styles from '../styles/groups.module.css';

type Preview = Extract<Awaited<ReturnType<GroupMethods['reviewExport']>>, { ok: true }>['value'];
type Relay = NonNullable<Preview['relay']>;
type RelayChoice = 'relay-tools' | 'relay-always';

/** The ordinary preview only authorizes the immediate reader. A saved relay
 * also requires the Host's exact pair and full group audience on both steps. */
export function relayApprovalFor(view: GroupView, delivery: GroupDelivery, preview: Preview): Relay | undefined {
  const { relay } = preview;
  if (!relay || view.group.archived || view.group.supergroup || preview.groupName !== view.group.name) return;
  const turn = view.turns.find(row => row.id === delivery.turnId);
  const guest = turn?.guestQuestion, via = guest?.via;
  if (!guest || !via || turn?.membershipRevision !== view.group.membershipRevision ||
      !sameBot(guest.bot, relay.guest.bot) || !sameBot(via.bot, relay.via.bot)) return;
  const readers = view.members.filter(row => row.enabled && row.removedAt === undefined);
  if (!readers.some(row => row.id === via.memberId && sameBot(row.bot, via.bot)) ||
      readers.some(row => sameBot(row.bot, guest.bot)) ||
      !sameGroupReaders(readers.map(row => row.bot), relay.readers.map(row => row.bot))) return;
  if (delivery.ordinal === 0 && sameBot(delivery.bot, guest.bot)) return relay;
  if (delivery.ordinal === 1 && delivery.memberId === via.memberId && sameBot(delivery.bot, via.bot)) return relay;
}

export function GroupRelayApproval({ relay, group, sourceKind, disabled, onConfirm, t }: {
  relay: Relay; group: string; sourceKind: Preview['sourceKind']; disabled: boolean; onConfirm(choice: RelayChoice): void;
} & PropsLocale<'dsh-bot'>) {
  const [choice, setChoice] = useState<RelayChoice>();
  const open = choice !== undefined;
  const trigger = useRef<HTMLButtonElement>(null), confirmation = useRef<HTMLFieldSetElement>(null);
  const id = useId();
  const names = { guest: relay.guest.name, via: relay.via.name };
  const title = t('groups.relay.always', names);
  useEffect(() => { if (open) confirmation.current?.focus(); }, [open]);
  return <>
    <button type="button" ref={trigger} className={styles.exportAccentBtn} data-review-relay-always=""
      aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled}
      onClick={() => setChoice(open ? undefined : sourceKind === 'local-tool' ? 'relay-tools' : 'relay-always')}>{title}</button>
    {open && <fieldset ref={confirmation} id={id} className={styles.exportPolicyConfirm} tabIndex={-1} aria-label={title}>
      <p className={styles.exportQueueMeta}>{t('groups.relay.alwaysScope', { ...names, group })}</p>
      <p className={styles.exportQueueMeta}>{t('groups.relay.alwaysReaders', {
        members: formatList(relay.readers.map(row => row.name), t('activity.locale')),
      })}</p>
      <p className={styles.exportQueueMeta}>{t(choice === 'relay-tools' ? 'groups.relay.scopeTools' : 'groups.relay.scopeAll')}</p>
      {sourceKind === 'local-tool' && <div className={styles.exportQueueHeader}>
        <label><input type="checkbox" data-relay-include-memory="" disabled={disabled} checked={choice === 'relay-always'}
          onChange={event => setChoice(event.currentTarget.checked ? 'relay-always' : 'relay-tools')} />
          {t('groups.relay.includeMemory')}</label>
      </div>}
      <p className={styles.exportQueueMeta}>{t('groups.relay.alwaysReset')}</p>
      <button type="button" className={styles.exportSecondaryBtn} data-cancel-relay-always="" disabled={disabled}
        onClick={() => { setChoice(undefined); trigger.current?.focus(); }}>{t('groups.export.policyCancel')}</button>
      <button type="button" className={styles.exportPrimaryBtn} data-confirm-relay-always="" disabled={disabled}
        onClick={() => onConfirm(choice)}>{t('groups.relay.alwaysConfirm')}</button>
    </fieldset>}
  </>;
}
