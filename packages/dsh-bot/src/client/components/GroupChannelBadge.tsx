import { useSyncExternalStore } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotRecord } from '../../shared/schema.js';
import type { GroupActions } from '../groups-state.js';
import { localized } from '../channel-label.js';
import { formatList } from '../format.js';
import styles from '../styles/groups.module.css';

const noSubscription = () => () => {};
const empty = () => undefined;

// This is a display hint only. In particular it must never be included in a
// mention's label, saved membership, message text or dispatch destination.
export function GroupChannelBadge({ bot, source, t }: PropsLocale<'dsh-bot'> & {
  bot?: Pick<BotRecord, 'id' | 'createdAt'>;
  source?: GroupActions['channelRoster'];
}) {
  const snapshot = useSyncExternalStore(source?.subscribe ?? noSubscription, source?.getSnapshot ?? empty, empty);
  if (!bot || !snapshot?.loaded || snapshot.error) return null;
  const labels = snapshot.rows
    .filter(row => row.bot.botId === bot.id && row.bot.botCreatedAt === bot.createdAt)
    .map(row => {
      const name = localized(t, row.name);
      return row.count > 1 ? t('channels.groupCount', { name, count: row.count }) : name;
    });
  if (!labels.length) return null;
  const names = formatList(labels, t('activity.locale'));
  const hint = t('channels.groupHint', { names });
  return <small className={styles.memberChannels} data-group-linked-channels="" title={hint} aria-description={hint}>
    {t('channels.groupLinked', { names })}
  </small>;
}
