import { Button, Checkbox } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { ContextPreview } from '../../shared/external-dispatch.js';
import styles from '../styles/main-chat.module.css';

type Props = Pick<PropsLocale<'dsh-bot'>, 't'> & {
  context: ContextPreview;
  botName: string;
  selected: string[];
  disabled: boolean;
  onChange(keys: string[]): void;
};

export function HistorySelection({ context, botName, selected, disabled, onChange, t }: Props) {
  // Only the exchanges in the current Host preview are eligible for handoff.
  const keys = context.history.map(h => h.key);
  const count = keys.filter(key => selected.includes(key)).length;
  const all = count === keys.length;
  return <>
    <p className={styles.sectionNote}>{t('engine.historyHelp', { count: context.omitted })}</p>
    {context.historyRestricted && <p className={styles.sectionNote}>{t('materials.restricted')}</p>}
    {keys.length > 1 && (
      <div className={styles.historyControls}>
        <span role="status" className={styles.sectionNote}>
          {t('engine.selectedPairs', { count, total: keys.length })}
        </span>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onChange(all ? [] : keys)}>
          {t(all ? 'engine.clearPairs' : 'engine.selectPairs')}
        </Button>
      </div>
    )}
    {context.history.map((h, index) => (
      <details key={h.key} className={styles.sourcesDetails} open>
        <summary>{t('engine.pair', { count: index + 1 })}</summary>
        <Checkbox
          checked={selected.includes(h.key)}
          disabled={disabled}
          label={t('engine.includePair')}
          onChange={yes => onChange(keys.filter(key => key === h.key ? yes : selected.includes(key)))}
        />
        <pre className={styles.excerpt}>{h.question}{'\n'}{botName} · {h.answer}</pre>
      </details>
    ))}
  </>;
}
