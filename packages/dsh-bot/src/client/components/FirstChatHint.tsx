import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { OnboardingStatus, StartOnboardingInput } from '../../shared/onboarding.js';
import { onboardingTransportKey, type OnboardingTransport } from '../onboarding-transport.js';
import type { SessionBotBadgeProps } from './SessionBotBadge.js';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/first-chat.module.css?inline';
import styles from '../styles/first-chat.module.css';

const emptyFailures: ReadonlySet<string> = new Set();
const noSubscribe = () => () => {};
const noFailures = () => emptyFailures;

export interface FirstChatActions {
  onboardingTransport?: OnboardingTransport;
  onOnboardingStatus?(botId: string): Promise<OnboardingStatus>;
  onRetryOnboarding?(input: StartOnboardingInput): Promise<OnboardingStatus>;
  onDraftExample?(sessionId: string, owner: { id: string; createdAt: number }, prompt: string): boolean;
}
/** This utility never blocks the native composer or sends a user message. */
export function FirstChatHint({ sessionId, useCatalog, useActivity, onOnboardingStatus, onRetryOnboarding, onDraftExample, onboardingTransport, t }: SessionBotBadgeProps & FirstChatActions) {
  const failures = useSyncExternalStore(onboardingTransport?.subscribe ?? noSubscribe, onboardingTransport?.getSnapshot ?? noFailures);
  const catalog = useCatalog(value => value);
  const entry = catalog.entries.find(row => row.status?.mainSessionId === sessionId);
  const activity = useActivity(value => value);
  const [status, setStatus] = useState<OnboardingStatus>();
  const [unavailable, setUnavailable] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [copyExample, setCopyExample] = useState(false);
  const [readRevision, setReadRevision] = useState(0);
  const exampleId = useId();
  const generation = useRef(0);
  const botId = entry?.bot.id;
  const createdAt = entry?.bot.createdAt;
  const hasActivity = activity.sessions.some(row => row.sessionId === sessionId);
  useStyleSheet('first-chat', css, !!entry && activity.loaded && !hasActivity);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Bot generation changes and explicit safe retries must restart this status read.
  useEffect(() => {
    generation.current++;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setStatus(undefined); setUnavailable(false); setRetrying(false); setCopyExample(false);
    if (botId && !hasActivity && onOnboardingStatus) {
      const read = async () => {
        try {
          const value = await onOnboardingStatus(botId);
          if (!active) return;
          if (value.sessionId && value.sessionId !== sessionId) return;
          setStatus(value); setUnavailable(false);
          // A recoverable, unsent introduction is a user option, not a running task.
          if ((value.state === 'pending' && !value.retryable) || value.state === 'dispatching' || value.state === 'submitted')
            timer = setTimeout(() => { void read(); }, catalog.pollIntervalMs);
        } catch { if (active) setUnavailable(true); }
      };
      void read();
    }
    return () => { active = false; generation.current++; clearTimeout(timer); };
  }, [botId, createdAt, sessionId, hasActivity, onOnboardingStatus, catalog.pollIntervalMs, readRevision]);
  if (!entry || !activity.loaded) return null;
  if (status?.state === 'completed' || status?.state === 'skipped' || hasActivity) return null;
  const transportFailed = status?.operationId && failures.has(onboardingTransportKey({ botId: entry.bot.id, operationId: status.operationId, sessionId }));
  const safePending = status?.state === 'pending' && status.retryable;
  const failed = unavailable || status?.state === 'failed';
  const greeting = entry.bot.builtinRole ? `builtin.${entry.bot.builtinRole}.firstChat` as const : 'chat.firstMessage';
  const failure =
    status?.reason === 'welcome-output-limit' ? 'onboarding.outputLimit'
      : status?.reason === 'quota-exhausted' ? 'onboarding.quotaExhausted'
      : status?.reason === 'rate-limited' ? 'onboarding.rateLimited'
      : status?.reason === 'auth-failed' ? 'onboarding.authFailed'
      : status?.reason === 'model-request-failed' ? 'onboarding.modelFailed'
      : 'onboarding.failed';
  const key = transportFailed && safePending ? 'onboarding.deliveryFailed' : safePending ? greeting : failed ? failure : status?.state === 'uncertain' ? 'onboarding.uncertain' :
    status && ['pending', 'dispatching', 'submitted'].includes(status.state) ? 'onboarding.pending' : greeting;
  // Render and insert the same localized text. An explicit template example
  // wins over the built-in role, even if the Bot has since been renamed.
  const example = entry.bot.starterPrompt ?? t(entry.bot.builtinRole ? `builtin.${entry.bot.builtinRole}.example` : 'chat.firstExample');
  const showExample = key === greeting && (onDraftExample || entry.bot.starterPrompt || entry.bot.builtinRole);
  const intro = entry.bot.description.trim() || [...(entry.bot.persona.prefix.trim().split('\n')[0] ?? '')].slice(0, 96).join('');
  const message = key === 'chat.firstMessage' && intro ? intro : t(key);
  return <span className={styles.hint} role="note" data-bot-first-chat={botId} data-onboarding-state={status?.state ?? (unavailable ? 'unavailable' : 'none')}
    data-onboarding-reason={status?.reason}>
    {key === greeting ? <span className={styles.role} title={message}>{message}</span> : message}
    {showExample && <span id={exampleId} className={styles.example} data-copy={copyExample || undefined} title={example}>
      {onDraftExample ? example : t('town.tryExample', { prompt: example })}
    </span>}
    {onDraftExample && key === greeting && <button type="button" aria-describedby={exampleId} onClick={() => {
      setCopyExample(!onDraftExample(sessionId, { id: entry.bot.id, createdAt: entry.bot.createdAt }, example));
    }}>{t('chat.draftExample')}</button>}
    {copyExample && showExample && <span role="status">{t('chat.exampleBlocked')}</span>}
    {(status?.state === 'failed' || safePending) && status?.retryable && status.operationId && onRetryOnboarding && <button type="button" disabled={retrying}
      onClick={() => {
        setRetrying(true);
        const epoch = generation.current;
        void onRetryOnboarding({ botId: entry.bot.id, operationId: status.operationId as string, sessionId }).then(value => {
          if (epoch !== generation.current) return;
          setRetrying(false); setStatus(value); setReadRevision(value => value + 1);
        }, () => {
          if (epoch !== generation.current) return;
          // A lost acknowledgement can hide a successful dispatch. Re-read before offering another action.
          setStatus(undefined); setUnavailable(true); setReadRevision(value => value + 1);
        }).finally(() => {
          if (epoch === generation.current) setRetrying(false);
        });
      }}>{t(safePending && !transportFailed ? 'onboarding.generate' : 'onboarding.retry')}</button>}
  </span>;
}
