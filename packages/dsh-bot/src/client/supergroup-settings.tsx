import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { z } from 'zod';
import type { leaderDispatchSchema, supergroupConfigureSchema, supergroupSettingsSchema } from '../shared/supergroup.js';
import type { BotCatalog } from './state.js';
import { useStyleSheet } from './use-style-sheet.js';
import settingsCss from './styles/integrations.module.css?inline';
import styles from './styles/integrations.module.css';

type Settings = z.output<typeof supergroupSettingsSchema>;
type LeaderDispatch = z.output<typeof leaderDispatchSchema>;
type SettingsEdit = z.input<typeof supergroupConfigureSchema>;
export interface SupergroupSettingsActions {
  settings(): Promise<Settings>;
  configure(input: SettingsEdit): Promise<Settings>;
}

interface SettingsSnapshot {
  phase: 'idle' | 'reading' | 'ready' | 'saving' | 'readError' | 'saveError';
  enabled?: boolean;
  leaderDispatch?: LeaderDispatch;
}
const initialSnapshot: SettingsSnapshot = { phase: 'idle' };
const getInitialSnapshot = () => initialSnapshot;
const noSubscription = () => () => {};

/** Both owner surfaces share confirmed values and one in-flight operation per Client. */
export function createSupergroupSettingsSource(actions: SupergroupSettingsActions, bots?: BotCatalog) {
  let snapshot = initialSnapshot;
  const listeners = new Set<() => void>();
  function publish(next: SettingsSnapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }
  async function request(phase: 'reading' | 'saving', operation: () => Promise<Settings>) {
    if (snapshot.phase === 'reading' || snapshot.phase === 'saving') return;
    publish({ ...snapshot, phase });
    try {
      publish({ phase: 'ready', ...await operation() });
    } catch {
      // A lost save response can follow a committed edit. Only a fresh read resolves it.
      publish({ ...snapshot, phase: phase === 'saving' ? 'saveError' : 'readError' });
    }
  }
  return {
    bots,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh: () => request('reading', () => actions.settings()),
    configure(enabled: boolean) {
      const expectedEnabled = snapshot.enabled;
      if (snapshot.phase !== 'ready' || expectedEnabled === undefined || enabled === expectedEnabled) return;
      return request('saving', () => actions.configure({ enabled, expectedEnabled }));
    },
    configureLeaderDispatch(value: LeaderDispatch | null) {
      if (snapshot.phase !== 'ready' || snapshot.enabled === undefined) return;
      const enabled = snapshot.enabled;
      const expected = snapshot.leaderDispatch ?? null;
      return request('saving', () => actions.configure({ enabled, expectedEnabled: enabled, leaderDispatch: { expected, value } }));
    },
  };
}
export type SupergroupSettingsSource = ReturnType<typeof createSupergroupSettingsSource>;

export function useSupergroupSettings(source?: SupergroupSettingsSource) {
  const snapshot = useSyncExternalStore(source?.subscribe ?? noSubscription, source?.getSnapshot ?? getInitialSnapshot);
  useEffect(() => {
    if (!source) return;
    const refresh = () => { if (document.visibilityState !== 'hidden') void source.refresh(); };
    void source.refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [source]);
  return snapshot;
}

export function supergroupStatusLabel({ phase, enabled }: SettingsSnapshot) {
  switch (phase) {
    case 'idle': case 'reading': return 'supergroup.stateLoading';
    case 'saving': return 'supergroup.stateSaving';
    case 'readError': case 'saveError': return 'supergroup.stateUnknown';
    case 'ready': return enabled ? 'supergroup.stateOn' : 'supergroup.stateOff';
  }
}

type SettingsProps = { source: SupergroupSettingsSource } & PropsLocale<'dsh-bot'>;
const selectionKey = ({ botId, botCreatedAt }: LeaderDispatch['leader']) => `${botId}@${botCreatedAt}`;

function LeaderDispatchSettings({ bots, snapshot, source, t }: SettingsProps & { bots: BotCatalog; snapshot: SettingsSnapshot }) {
  const { leaderDispatch } = snapshot;
  const catalog = useSyncExternalStore(bots.subscribe, bots.getSnapshot);
  const [leaderKey, setLeader] = useState(leaderDispatch ? selectionKey(leaderDispatch.leader) : '');
  const [memberKeys, setMembers] = useState(leaderDispatch?.members.map(selectionKey) ?? []);
  const choices = catalog.entries.map(({ bot }) => ({ key: selectionKey({ botId: bot.id, botCreatedAt: bot.createdAt }),
    name: bot.name, identity: { botId: bot.id, botCreatedAt: bot.createdAt } }));
  const leader = choices.find(choice => choice.key === leaderKey)?.identity;
  const members = choices.filter(choice => memberKeys.includes(choice.key)).map(choice => choice.identity);
  const ready = snapshot.phase === 'ready';

  return <form aria-label={t('supergroup.leaderDispatch')} onSubmit={event => {
    event.preventDefault();
    if (ready && leader && members.length && members.length === memberKeys.length) {
      void source.configureLeaderDispatch({ leader, members });
    }
  }}>
    <p>{t('supergroup.leaderDispatchScope')}</p>
    <label>{t('supergroup.dispatchLeader')}
      <select value={leaderKey} disabled={!ready || !catalog.loaded} onChange={event => {
        const value = event.currentTarget.value;
        setLeader(value);
        setMembers([]);
      }}>
        <option value="">{t('supergroup.dispatchChooseLeader')}</option>
        {choices.map(choice => <option key={choice.key} value={choice.key}>{choice.name} ({choice.identity.botId})</option>)}
      </select>
    </label>
    {leader && <fieldset disabled={!ready}>
      <legend>{t('supergroup.dispatchMembers')}</legend>
      {choices.filter(choice => choice.key !== leaderKey).map(choice => <label key={choice.key}>
        <input type="checkbox" checked={memberKeys.includes(choice.key)} onChange={event => {
          const checked = event.currentTarget.checked;
          setMembers(keys => checked ? [...keys, choice.key] : keys.filter(key => key !== choice.key));
        }} />
        {choice.name} ({choice.identity.botId})
      </label>)}
    </fieldset>}
    <button type="submit" disabled={!ready || !leader || !members.length || members.length !== memberKeys.length}>
      {t('supergroup.dispatchAuthorize')}
    </button>
    {leaderDispatch && <button type="button" disabled={!ready} onClick={() => { void source.configureLeaderDispatch(null); }}>
      {t('supergroup.dispatchRevoke')}
    </button>}
  </form>;
}

export function SupergroupSettingsPanel({ source, snapshot, t }: SettingsProps & { snapshot: SettingsSnapshot }) {
  useStyleSheet('integrations', settingsCss);
  const { enabled, phase } = snapshot;
  const failed = phase === 'readError' || phase === 'saveError';
  return <section className={styles.panel} data-supergroup-settings="" aria-label={t('supergroup.settingsTitle')}>
    <h3>{t('supergroup.settingsTitle')}</h3>
    <p>{t('supergroup.settingsScope')}</p>
    <div className={styles.switchRow}>
      <span>{t('supergroup.settingsGlobal')}</span>
      <Switch label={t('supergroup.settingsTitle')} checked={enabled ?? false} disabled={phase !== 'ready'}
        onChange={next => { void source.configure(next); }} />
    </div>
    <p role="status">{phase === 'ready' ? t(enabled ? 'supergroup.settingsEnabled' : 'supergroup.settingsDisabled')
      : failed ? t('supergroup.settingsUnknown') : t('supergroup.settingsSaving')}</p>
    <p>{t('supergroup.settingsPermissions')}</p>
    <p>{t('supergroup.settingsReturn')}</p>
    {source.bots && (enabled || snapshot.leaderDispatch) && <LeaderDispatchSettings key={JSON.stringify(snapshot.leaderDispatch ?? null)}
      bots={source.bots} snapshot={snapshot} source={source} t={t} />}
    {failed && <><p role="alert">{t(phase === 'saveError' ? 'supergroup.settingsFailed' : 'supergroup.settingsReadFailed')}</p>
      <Button onClick={() => { void source.refresh(); }}>{t('bots.refresh')}</Button></>}
  </section>;
}

export function SupergroupSettings({ source, t }: SettingsProps) {
  const snapshot = useSupergroupSettings(source);
  return <SupergroupSettingsPanel source={source} snapshot={snapshot} t={t} />;
}
