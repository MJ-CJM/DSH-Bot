import { useCallback, useEffect, useRef, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotRecord } from '../../shared/schema.js';
import type { ChannelInput, ChannelView, PlatformInfo } from '../../shared/channels.js';
import type { WorkspaceActions } from '../workspace-state.js';
import { localized } from '../channel-label.js';
import { ChannelManual, ChannelSetup, ChannelSteps } from './ChannelSetup.js';
import styles from '../styles/bot-services.module.css';

type Props = PropsLocale<'dsh-bot'> & {
  bot: BotRecord;
  view: ChannelView;
  send(action: ChannelInput['action'], revision?: number): Promise<ChannelView | undefined>;
  active: boolean;
  imPanel?: WorkspaceActions['imPanel'];
};

export function ChannelConnect(props: Props) {
  const { view, t } = props;
  const [chosen, choose] = useState<string>();
  const all = view.platforms ?? [];
  const platform = all.find((p) => p.id === chosen) ?? all.find((p) => p.availability === 'ready') ?? all[0];
  if (!platform) return <p>{t('channels.noAdapter')}</p>;
  return (
    <>
      {all.length > 1 && (
        <label>
          {t('channels.platform')}
          <select data-channel-platform="" value={platform.id} onChange={(e) => choose(e.currentTarget.value)}>
            {all.map((p) => (
              <option key={p.id} value={p.id}>
                {localized(t, p.name)}
              </option>
            ))}
          </select>
        </label>
      )}
      <AddAccount key={JSON.stringify([platform.id, platform.availability])} {...props} platform={platform} />
    </>
  );
}

type Discovery = Pick<ChannelView, 'choices' | 'hasBoundAccounts'>;
type Account = NonNullable<Discovery['choices']>[number];
const usable = (app: Account) => !!(app.ready && app.fingerprint && app.connected);

function discoveryMessage(result: Discovery | undefined) {
  if (!result) return 'channels.looking';
  if (!result.choices) return 'channels.lookupFailed';
  if (!result.choices.length) return result.hasBoundAccounts ? 'channels.occupied' : 'channels.empty';
  if (result.choices.some(usable)) return 'channels.intro';
  return result.choices.some((a) => a.ready && a.fingerprint)
    ? 'channels.offlineHint'
    : 'channels.unsupportedHint';
}

// The IM service supplies an opaque bot ID. Use it when names are ambiguous.
function accountName(app: Account, choices: Account[]) {
  if (!app.name) return app.botId;
  return choices.some((other) => other !== app && app.name === other.name)
    ? [app.name, app.botId].join(' · ')
    : app.name;
}

function AddAccount({ platform, view, bot, send, active, imPanel, t }: Props & { platform: PlatformInfo }) {
  const [result, show] = useState<Discovery>();
  const [selected, select] = useState('');
  const [trusted, trust] = useState(false);
  const visible = useRef(false);
  const ready = platform.availability === 'ready';
  const discover = useCallback(async () => {
    trust(false);
    select('');
    show(undefined);
    const response = await send({ kind: 'discover', platform: platform.id });
    const choices = response?.choices;
    const online = choices?.filter(usable);
    if (online?.length === 1) select(online[0]?.botId ?? '');
    show({ choices, hasBoundAccounts: response?.hasBoundAccounts });
  }, [send, platform.id]);

  // Only the visible add screen asks for accounts. Background status polls
  // must never reselect an app, reopen the IM panel or reset consent.
  useEffect(() => {
    if (active && ready && !visible.current) void discover();
    visible.current = active && ready;
  }, [active, ready, discover]);

  const app = result?.choices?.find((a) => a.botId === selected && usable(a));
  const fingerprint = app?.fingerprint;
  const name = localized(t, platform.name);
  const list = result?.choices;
  const message = discoveryMessage(result);
  const eligible = list?.some(usable);
  const preparing = list?.length === 0;
  const title = eligible ? 'channels.pickFor' : list?.length ? 'channels.checkFor' : 'channels.prepareFor';
  const loading = ready && !result;
  return (
    <section className={styles.card} data-channel-setup={platform.id}>
      <ChannelSteps t={t} step={eligible ? 2 : 1} />
      <h3>{t(title, { name: bot.name, platform: name })}</h3>
      {ready && (
        <p role={message === 'channels.lookupFailed' ? 'alert' : 'status'}>
          {t(message, { platform: name, name: bot.name })}
        </p>
      )}
      {!!list?.length && (
        <label>
          {t('channels.account')}
          <select
            value={eligible ? selected : list[0]?.botId}
            disabled={!eligible}
            onChange={(e) => {
              select(e.currentTarget.value);
              trust(false);
            }}
          >
            {eligible && <option value="">{t('channels.pick')}</option>}
            {list.map((a) => (
              <option value={a.botId} key={a.botId} disabled={!usable(a)}>
                {accountName(a, list)} ·{' '}
                {t(
                  !a.ready || !a.fingerprint
                    ? 'channels.appUnavailable'
                    : a.connected
                      ? 'channels.connected'
                      : 'channels.disconnected'
                )}
              </option>
            ))}
          </select>
        </label>
      )}
      {app && fingerprint && (
        <>
          <details>
            <summary>{t('channels.accountIdentity')}</summary>
            <small>
              <code>{app.botId}</code> · {t('channels.fingerprint')} · <code>{fingerprint}</code>
            </small>
          </details>
          <p>{localized(t, platform.takeover)}</p>
          <label>
            <input type="checkbox" checked={trusted} onChange={(e) => trust(e.currentTarget.checked)} />
            {localized(t, platform.trust)}
          </label>
        </>
      )}
      {!loading && (
        <div className={styles.actions}>
          {app && fingerprint && (
            <button
              type="button"
              className={styles.primary}
              disabled={!trusted}
              onClick={() =>
                void send(
                  { kind: 'bind', platform: platform.id, account: app.botId, fingerprint, internalOnly: true },
                  view.revision
                )
              }
            >
              {t('channels.bind', { name: bot.name })}
            </button>
          )}
          <ChannelSetup
            platform={platform}
            t={t}
            primary={!eligible}
            showHint={preparing}
            imPanel={imPanel}
            onReturn={discover}
          />
          {ready && (
            <button type="button" onClick={discover}>
              {t('channels.discover')}
            </button>
          )}
        </div>
      )}
      {ready && !loading && <ChannelManual platform={platform} t={t} />}
    </section>
  );
}
