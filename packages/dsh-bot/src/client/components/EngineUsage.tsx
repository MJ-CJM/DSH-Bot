import { useEffect, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionBinding } from '@deepseek-ai/dsh-api-session-controller/client';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { type DispatchPage, engineName } from '../../shared/external-dispatch.js';
import { contextPercent, formatUsagePercent, readStatistics, tokenTotal, type ChildStatistics } from '../group-statistics.js';
import type { MainChatState } from '../main-chat-state.js';
import { Modal } from './Modal.js';
import styles from '../styles/main-chat.module.css';

type Props = PropsLocale<'dsh-bot'> & {
  botName: string; page?: DispatchPage; store: MainChatState; sessionId: string; running?: boolean; binding?: SessionBinding;
};

function useNativeStatistics(binding?: SessionBinding) {
  const [value, setValue] = useState<ChildStatistics>();
  useEffect(() => {
    if (!binding) return;
    const off: Array<() => void> = [];
    const refresh = () => {
      try { setValue(readStatistics(binding)); }
      catch { setValue(undefined); }
    };
    try {
      for (const key of ['sessionStats', 'tokenUsage', 'contextPressure', 'modelSelection'])
        off.push(binding.session.projections.faceOf(key).subscribe(refresh));
    } catch { /* Older hosts can still provide a snapshot. */ }
    refresh();
    return () => { for (const dispose of off) dispose(); };
  }, [binding]);
  return value?.binding === binding && value?.state === 'ready' ? value : undefined;
}

function CodexLimits({ page, store, sessionId, running, t }: Props) {
  const [quota, setQuota] = useState<{ result?: DispatchPage['limits']; pending?: boolean }>();
  const chat = page?.chat;
  if (!chat || (chat.runtime?.engine ?? 'codex') !== 'codex') return <small>{t('statistics.quotaHint')}</small>;
  return <div className={styles.usageBlock}>
    <div className={styles.usageLine}><strong>{t('statistics.quota')}</strong>
      <Button variant="outline" size="sm" disabled={quota?.pending || running} onClick={() => {
        setQuota({ pending: true });
        void store.request({ op: 'readLimits', sessionId, chatId: chat.id })
          .then(reply => setQuota({ result: reply.limits }), () => setQuota({}));
      }}>{t('statistics.limits')}</Button>
    </div>
    {quota && !quota.pending && (quota.result?.primary || quota.result?.secondary ?
      Object.entries(quota.result).map(([key, value]) => value && <div key={key}>
        {value.windowDurationMins ? t('statistics.window', { minutes: value.windowDurationMins }) + ' · ' : ''}
        {t('statistics.used', { percent: value.usedPercent })}
        {value.resetsAt ? ' · ' + t('statistics.reset') + ' ' + new Date(value.resetsAt * 1000).toLocaleString() : ''}
      </div>) : <small>{t('statistics.limitsUnknown')}</small>)}
  </div>;
}

export function EngineUsageBar(props: Props) {
  const { t, page } = props;
  const [open, setOpen] = useState(false);
  const usage = page?.activeUsage;
  if (!usage) return null;
  const context = usage.contextUsed !== undefined && usage.contextWindow
    ? usage.contextUsed * 100 / usage.contextWindow : undefined;
  return <div className={styles.usageBar} data-engine-usage="">
    <span>{t('statistics.segment')} · {usage.reported ? usage.tokens.toLocaleString() + ' tok' : t('statistics.noUsage')}</span>
    {usage.reported < usage.turns && <span>{t('statistics.reported', { count: usage.reported, total: usage.turns })}</span>}
    {usage.cacheRead !== undefined && usage.input > 0 && <span>{t('statistics.cache', { percent: formatUsagePercent(usage.cacheRead * 100 / usage.input) })}</span>}
    {context !== undefined && <span title={t('statistics.latestContext')}>{t('statistics.contextEstimate', { percent: formatUsagePercent(context) })}</span>}
    <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{t('statistics.details')}</button>
    {open && <EngineUsageDialog {...props} onClose={() => setOpen(false)} initialCurrent />}
  </div>;
}

export function EngineUsageDialog(props: Props & { onClose(): void; initialCurrent?: boolean }) {
  const { t, page, botName, binding, onClose } = props;
  const native = useNativeStatistics(binding);
  const current = page?.preference ? page.preference.connectionId ?? page.preference.engine ?? 'codex' : 'dsh';
  const name = page?.preference ? engineName(page.preference) : 'DSH';
  const [selected, select] = useState(props.initialCurrent ? current : 'overview');
  const engines = page?.engineTotals ?? [];
  const nativeTotal = native?.usage ? tokenTotal(native.usage) : undefined;
  const count = engines.reduce((n, e) => n + e.reported, 0);
  const total = engines.reduce((n, e) => n + e.turns, 0);
  const recorded = engines.reduce((n, e) => n + e.tokens, nativeTotal ?? 0);
  const readings = [{ id: 'dsh', name: 'DSH', tokens: nativeTotal || undefined, coverage: t('statistics.native') },
    ...engines.map(e => ({ id: e.id, name: e.name, tokens: e.reported ? e.tokens : undefined,
      coverage: t('statistics.reported', { count: e.reported, total: e.turns }) }))];
  if (!readings.some(e => e.id === current))
    readings.push({ id: current, name, tokens: undefined, coverage: t('statistics.noUsage') });
  const chosen = readings.find(e => e.id === selected);
  const external = engines.find(e => e.id === selected);
  const usage = chosen?.id === 'dsh' ? native?.usage : undefined;
  const context = chosen?.id === 'dsh' && native ? contextPercent(native) : undefined;
  const model = selected === 'dsh' ? native?.modelSelection?.lastUsed?.model : external?.model;
  const metric = (label: string, value?: number) => value !== undefined &&
    <div className={styles.usageLine}><span>{label}</span><strong>{value.toLocaleString()}</strong></div>;
  const amount = (tokens?: number) => tokens === undefined ? t('statistics.noUsage') : tokens.toLocaleString() + ' tok';
  return <Modal title={t('statistics.title') + ' · ' + botName} className={styles.taskDialog} t={t} onClose={onClose}>
    <div className={styles.dialogBody} data-usage-dialog="">
      <div className={styles.usageTabs}>
        {[{ id: 'overview', name: t('statistics.overview') }, ...readings].map(e =>
          <button key={e.id} type="button" aria-pressed={(chosen?.id ?? 'overview') === e.id} onClick={() => select(e.id)}>{e.name}</button>)}
      </div>
      <div className={styles.usageHero}>
        <span>{chosen?.name ?? t('statistics.usage')} · {t('statistics.selected', { name })}</span>
        <strong>{amount(chosen ? chosen.tokens : nativeTotal || count ? recorded : undefined)}</strong>
        {chosen ? <small>{chosen.coverage}</small> : count < total && <small>{t('statistics.partialNote')}</small>}
      </div>
      {!chosen ? <div className={styles.usageBlock}>{readings.map(e =>
        <button key={e.id} type="button" className={styles.usageLine} onClick={() => select(e.id)}>
          <span>{e.name}{current === e.id && <small> · {t('statistics.current')}</small>}</span>
          <span>{amount(e.tokens)}<small>{e.coverage}</small></span>
        </button>)}</div> : <>
        <div className={styles.usageBlock}>
          {model && <div className={styles.usageLine}><span>{t('statistics.model')}</span><strong>{model}</strong></div>}
          {selected === 'dsh' && native?.activity && <span>{t('statistics.counts', native.activity)}</span>}
          {metric(t('statistics.gross'), usage ? tokenTotal(usage) - usage.outputTokens : external?.reported ? external.input : undefined)}
          {metric(t('statistics.read'), usage?.cacheReadTokens ?? external?.cacheRead)}
          {metric(t('statistics.write'), usage?.cacheWriteTokens ?? external?.cacheWrite)}
          {metric(t('statistics.output'), usage?.outputTokens ?? (external?.reported ? external.output : undefined))}
          {metric(t('statistics.reasoning'), external?.reasoning)}
          {context !== undefined && <span>{t('statistics.contextEstimate', { percent: formatUsagePercent(context) })}</span>}
        </div>
        {external && <>
          <div className={styles.usageBlock}><strong>{t('statistics.sources')}</strong>
            {external.sources.map(s => <div className={styles.usageLine} key={s.source}>
              <span>{t(`statistics.${s.source}`)} · {t('statistics.reported', { count: s.reported, total: s.turns })}</span>
              <span>{amount(s.reported ? s.tokens : undefined)}</span>
            </div>)}
            <small>{t('statistics.outcomes', { failed: external.failed, stopped: external.stopped, unknown: external.unknown })}</small>
          </div>
          <div className={styles.usageBlock}><strong>{t('statistics.recent')}</strong>
            {external.recent.map(r => <div className={styles.usageLine} key={r.id}>
              <span>{new Date(r.at).toLocaleString()} · {t(r.task ? 'receipt.task' : 'receipt.main')} · {t(`dispatch.${r.state}`)}</span>
              <span>{r.tokens === undefined ? t('statistics.noReport') : amount(r.tokens)}</span>
            </div>)}
          </div>
        </>}
        {selected === 'codex' && <CodexLimits key={page?.chat?.id} {...props} />}
      </>}
      <small className={styles.hint}>{t('statistics.detailsNote')}</small>
    </div>
  </Modal>;
}
