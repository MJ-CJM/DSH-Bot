import { useMemo, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { currentPlatform, issueReport, type ReportFeature } from '../report-issue.js';
import { useStyleSheet } from '../use-style-sheet.js';
import css from '../styles/report-issue.module.css?inline';
import styles from '../styles/report-issue.module.css';

/**
 * "Report issue" beside an error, or as a standing entry: opens a prefilled GitHub draft and copies the same text.
 * Built only from data the Client already has, so it works while the Host is unreachable.
 */
export function ReportIssue({ feature, code, status, t }: {
  feature?: ReportFeature;
  code?: string;
  status?: number;
} & PropsLocale<'dsh-bot'>) {
  useStyleSheet('report-issue', css);
  const report = useMemo(() => issueReport({ feature, code, status, platform: currentPlatform() }), [feature, code, status]);
  const [copy, setCopy] = useState<'copied' | 'failed'>();
  const copyText = async () => {
    try {
      if (!navigator.clipboard) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(report.text);
      setCopy('copied');
    } catch { setCopy('failed'); }
  };
  return <span className={styles.report} data-report-issue="">
    <a className={styles.action} href={report.url} target="_blank" rel="noopener noreferrer" title={t('reportIssue.openHint')}>{t('reportIssue.open')}</a>
    <button type="button" className={styles.action} onClick={() => { void copyText(); }}>{t('reportIssue.copy')}</button>
    {copy && <span role="status" className={styles.status}>{t(copy === 'copied' ? 'reportIssue.copied' : 'reportIssue.copyFailed')}</span>}
    {copy === 'failed' && <textarea className={styles.text} readOnly rows={8} value={report.text} aria-label={t('reportIssue.copy')}
      onFocus={event => event.currentTarget.select()} />}
  </span>;
}
