import { useState, type ReactElement } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { ChannelView, PlatformInfo } from '../../shared/channels.js';
import type { WorkspaceActions } from '../workspace-state.js';
import { localized } from '../channel-label.js';
import { Modal } from './Modal.js';
import styles from '../styles/bot-services.module.css';

type Locale = PropsLocale<'dsh-bot'>;
type SetupProps = Locale & {
  platform: PlatformInfo;
  imPanel?: WorkspaceActions['imPanel'];
  primary?: boolean;
  linked?: { name: string; state: ChannelView['state'] };
  showHint?: boolean;
  onReturn(): void;
};

function FeishuSetup({ t }: Locale) {
  return (
    <details className={styles.setupHelp}>
      <summary>{t('providers.feishu.manual')}</summary>
      <ol>
        <li>
          <a href="https://open.feishu.cn/app" target="_blank" rel="noopener noreferrer">
            {t('providers.feishu.console')}
          </a>{' '}
          {t('providers.feishu.create')}
        </li>
        <li>
          {t('providers.feishu.permissions')}
          <ul className={styles.scopeList}>
            <li>
              <code>im:message.p2p_msg:readonly</code> {t('providers.feishu.receive')}
            </li>
            <li>
              <code>im:message:send_as_bot</code> {t('providers.feishu.send')}
            </li>
            <li>
              <code>im:message:readonly</code> {t('providers.feishu.read')}
            </li>
            <li>
              <code>im:message.group_at_msg:readonly</code> {t('providers.feishu.mention')}
            </li>
          </ul>
        </li>
        <li>{t('providers.feishu.credentials')}</li>
        <li>{t('providers.feishu.publish', { event: 'im.message.receive_v1' })}</li>
      </ol>
    </details>
  );
}

// Only known client integrations may choose an IM section. An unknown ID
// would open dsh-im's default channel, which could configure the wrong app.
const guides = new Map([
  [
    'feishu',
    {
      section: 'feishu',
      hint: 'providers.feishu.quick' as const,
      scopeHint: 'providers.feishu.scopeHint' as const,
      install: 'providers.feishu.install' as const,
      upgrade: 'providers.feishu.upgrade' as const,
      Manual: FeishuSetup,
    },
  ],
]);

export function ChannelSetup({ platform, imPanel, primary, linked, showHint, onReturn, t }: SetupProps) {
  const guide = guides.get(platform.id);
  const available = platform.availability === 'ready';
  const panel = available && guide ? imPanel?.() : undefined;
  const [opened, setOpened] = useState<{ owner: typeof panel; content: ReactElement }>();
  const [failed, fail] = useState(false);
  const name = localized(t, platform.name);
  const fallback = localized(t, platform.setup);
  // A reconnect may complete mid-edit. Keep the IM owner's view mounted
  // until the user closes it, even when the next status poll reports success.
  if (linked && (linked.state === 'connected' || linked.state === 'connecting') && !opened) return null;
  if (!available) {
    const hint =
      platform.availability === 'missing'
        ? (guide?.install ?? 'channels.installPlugin')
        : (guide?.upgrade ?? 'channels.upgradePlugin');
    return (
      <p>
        {t(hint, { platform: name })}
        {!guide && ` ${fallback}`}
      </p>
    );
  }
  if (!guide) return <p>{fallback}</p>;
  const open = () => {
    try {
      const owner = imPanel?.();
      const content = owner?.render({ preferredSectionId: guide.section });
      if (!content) return fail(true);
      fail(false);
      setOpened({ owner, content });
    } catch {
      fail(true);
    }
  };
  return (
    <>
      {linked && (
        <p>
          {t(
            linked.state === 'changed' || linked.state === 'conflict'
              ? 'channels.identityHint'
              : 'channels.reconnect',
            { name: linked.name }
          )}
        </p>
      )}
      {showHint && panel && <p>{t(guide.hint)}</p>}
      {panel && (
        <button
          className={primary ? styles.primary : undefined}
          type="button"
          data-channel-configure={platform.id}
          onClick={open}
        >
          {t('channels.configure', { platform: name })}
        </button>
      )}
      {(!panel || failed || (opened && opened.owner !== panel)) && (
        <p role={failed ? 'alert' : undefined}>
          {fallback} {t(guide.scopeHint)}
        </p>
      )}
      {opened && opened.owner === panel && (
        <Modal
          t={t}
          title={t('channels.configureTitle', { platform: name })}
          className={styles.imDialog}
          description={`${t(guide.scopeHint)} ${t('channels.returnHint')}`}
          closeLabel={t('channels.backCheck')}
          onClose={() => {
            setOpened(undefined);
            onReturn();
          }}
        >
          <div className={styles.imPanel}>{opened.content}</div>
        </Modal>
      )}
    </>
  );
}

export function ChannelManual({ platform, t }: Locale & { platform: PlatformInfo }) {
  const Manual = guides.get(platform.id)?.Manual;
  return Manual ? <Manual t={t} /> : null;
}

export function ChannelSteps({ step, t }: Locale & { step: 1 | 2 | 3 }) {
  const steps = ['channels.prepare', 'channels.connect', 'channels.authorize'] as const;
  return (
    <ol className={styles.channelSteps} aria-label={t('channels.setup')}>
      {steps.map((key, index) => (
        <li key={key} aria-current={index + 1 === step ? 'step' : undefined}>
          <span aria-hidden="true">{index + 1 < step ? '✓' : index + 1}</span>
          {t(key)}
        </li>
      ))}
    </ol>
  );
}
