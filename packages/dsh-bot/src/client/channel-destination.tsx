import {
  Button,
  IconChevronDownOutlineRegular,
  IconSettingsOutlineRegular,
  IconShieldOutlineRegular,
  IconUserOutlineRegular,
  IconUsersOutlineRegular,
  Menu,
  type MenuEntry,
} from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useId, useState, useSyncExternalStore } from 'react';
import type { SyncRoute } from '../shared/channel-chat.js';
import { channelTitle, localized } from './channel-label.js';
import { defaultDM, type ChannelDraft } from './channel-draft.js';
import { useStyleSheet } from './use-style-sheet.js';
import css from './styles/channel-composer.module.css?inline';
import styles from './styles/channel-composer.module.css';

export type DestinationProps = PropsLocale<'dsh-bot'> & { store: ChannelDraft; onSettings(channelId?: string): void };
type Text = DestinationProps['t'];

const local = 'local';
const settings = 'settings';

function scope(t: Text, route: SyncRoute, routes: SyncRoute[]) {
  // A paired name identifies the sender, never the group. Only indistinguishable
  // recipients within the same binding and scope need a disambiguator.
  const name = route.name?.trim() || '';
  const same = routes.filter(
    (r) =>
      r.id !== route.id &&
      r.channel?.id === route.channel?.id &&
      r.kind === route.kind &&
      (r.name?.trim() || '') === name
  );
  let width = 6;
  while (width < route.id.length && same.some((r) => r.id.endsWith(route.id.slice(-width)))) width++;
  const person = name && (route.kind === 'dm' ? name : t('channels.replyTo', { name }));
  const kind = t(`channels.channel.${route.kind}`);
  return [kind, person, same.length ? `#${route.id.slice(-width)}` : ''].filter(Boolean).join(' · ');
}

function currentLabel(t: Text, target: SyncRoute, routes: SyncRoute[]) {
  const app = target.channel;
  // Sibling bindings can exist before their first inbound message. The host's
  // binding code remains meaningful even if this is the only eligible route.
  const multi = !!app?.shortId || routes.some((r) => r.channel?.id !== app?.id);
  return [app && localized(t, app.name), scope(t, target, routes), app?.alias || (multi && app?.account)]
    .filter(Boolean)
    .join(' · ');
}

function entries(t: Text, routes: SyncRoute[], selected: string, available: boolean) {
  const primary = defaultDM(routes);
  const items: MenuEntry[] = [
    {
      id: local,
      icon: <IconShieldOutlineRegular size={14} />,
      label: (
        <span className={styles.choice} data-channel-choice="local" aria-current={!selected}>
          {t('channels.localOnly')}
          <small>{t('channels.localHint')}</small>
        </span>
      ),
    },
  ];
  const groups = new Map<string, SyncRoute[]>();
  for (const route of routes) {
    const key = route.channel?.id ?? '';
    const bucket = groups.get(key) ?? [];
    bucket.push(route);
    groups.set(key, bucket);
  }
  for (const [key, group] of groups) {
    items.push({ type: 'separator', id: `divider-${key}` });
    const title = channelTitle(t, group[0]?.channel);
    if (title) items.push({ type: 'label', id: `channel-${key}`, text: title });
    // Keep private conversations above group targets regardless of arrival order.
    const order = { dm: 0, group: 1, topic: 2 };
    for (const route of group.sort((a, b) => order[a.kind] - order[b.kind])) {
      const dm = route.kind === 'dm';
      const Icon = dm ? IconUserOutlineRegular : IconUsersOutlineRegular;
      items.push({
        id: route.id,
        icon: <Icon size={14} />,
        label: (
          <span className={styles.choice} data-channel-choice={route.kind} aria-current={route.id === selected}>
            {groups.size > 1 && <span className={styles.context}>{title} </span>}
            <span className={styles.name}>
              <bdi>{scope(t, route, group)}</bdi>
              {route.id === primary && <span className={styles.badge}>{t('channels.primary')}</span>}
              {(!available || route.online === false) && <small>{t('channels.disconnected')}</small>}
            </span>
            <small>{t(dm ? 'channels.shareDM' : 'channels.shareGroup')}</small>
          </span>
        ),
      });
    }
  }
  return items;
}

export function LocalDestination(props: DestinationProps) {
  const { store } = props;
  const visible = useSyncExternalStore(store.subscribe, () => {
    const { selected, routes } = store.get();
    return !selected && routes.length > 0;
  });
  return visible ? <Destination {...props} native /> : null;
}

export function Destination({
  store,
  t,
  native,
  help,
  onSettings,
}: DestinationProps & { native?: boolean; help?: string }) {
  const { routes, selected, draft, available } = useSyncExternalStore(store.subscribe, store.get);
  const [open, setOpen] = useState(false);
  const localHelp = useId();
  useStyleSheet('channel-composer', css);
  const route = routes.find((r) => r.id === selected);
  const label = route ? currentLabel(t, route, routes) : t(selected ? 'channels.lostTarget' : 'channels.localOnly');
  const code = route?.channel?.shortId;
  const title = code ? `${label} · ${code}` : label;
  const hint = !selected
    ? t('channels.localHint')
    : !route || !available || route.online === false
      ? t('channels.unavailable')
      : t(route.kind === 'dm' ? 'channels.shareDM' : 'channels.shareGroup');
  const expanded = open && !draft.pending;
  return (
    <div
      className={native ? styles.dock : styles.top}
      data-channel-target={route?.kind ?? (selected ? 'disabled' : 'local')}
    >
      <Menu
        open={expanded}
        portal
        autoFocus
        side="top"
        selectedId={selected || local}
        className={styles.anchor}
        listClassName={styles.menu}
        items={expanded ? entries(t, routes, selected, available) : []}
        footer={[
          { id: settings, label: t('channels.manageDestinations'), icon: <IconSettingsOutlineRegular size={14} /> },
        ]}
        onSelect={(id) => {
          setOpen(false);
          if (draft.pending) return;
          if (id === settings) onSettings(route?.channel?.id);
          else store.choose(id === local ? '' : id);
        }}
        onClose={() => setOpen(false)}
        anchor={
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-channel-destination=""
            className={styles.destination}
            disabled={draft.pending}
            aria-label={t('channels.currentTarget', { name: title })}
            aria-describedby={help ?? localHelp}
            aria-haspopup="menu"
            aria-expanded={expanded}
            title={`${title} · ${hint}`}
            onClick={() => setOpen(!open)}
          >
            <span className={styles.prefix}>{t('channels.destination')}</span>
            <bdi className={styles.current}>{label}</bdi>
            {code && <span className={styles.code}>· {code}</span>}
            <IconChevronDownOutlineRegular size={14} />
          </Button>
        }
      />
      <span id={help ?? localHelp} className={styles.hint}>
        {hint}
      </span>
    </div>
  );
}
