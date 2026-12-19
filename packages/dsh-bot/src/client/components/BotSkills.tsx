import { useEffect, useId, useState } from 'react';
import type { BotRecord } from '../../shared/schema.js';
import type { ModelActions } from '../model-catalog-state.js';
import type { BotsPageProps } from '../pages/bots-page-types.js';
import styles from '../styles/detail.module.css';

type Shelf = Awaited<ReturnType<ModelActions['ownedSkills']>>;
type Props = { bot: Pick<BotRecord, 'id' | 'createdAt'>; actions: ModelActions; t: BotsPageProps['t'] };

// Both the caller and the host bind reads to the exact Bot generation. A
// preview is short-lived, plain text only and never available to another Bot.
export function BotSkills({ bot, actions, t }: Props) {
  const heading = useId(), preview = useId();
  const [data, setData] = useState<Shelf | 'error'>();
  const [selected, setSelected] = useState('');
  const [body, setBody] = useState<{ content: string } | 'error'>();
  const { id, createdAt } = bot;
  useEffect(() => {
    if (data !== undefined) return;
    let live = true;
    void (async () => {
      try {
        const value = await actions.ownedSkills({ id, createdAt });
        if (live) setData(value);
      } catch { if (live) setData('error'); }
    })();
    return () => { live = false; };
  }, [actions, id, createdAt, data]);
  useEffect(() => {
    if (!selected) return;
    let live = true;
    void (async () => {
      try {
        const content = await actions.previewSkill({ id, createdAt }, selected);
        if (live) setBody({ content });
      } catch { if (live) setBody('error'); }
    })();
    return () => { live = false; };
  }, [actions, id, createdAt, selected]);
  const refresh = () => {
    setSelected(''); setBody(undefined); setData(undefined);
  };
  const shelf = data === 'error' ? undefined : data;
  const choose = (name: string) => {
    setBody(undefined);
    setSelected(selected === name ? '' : name);
  };
  return <section data-bot-skills={id} className={styles.skills} aria-labelledby={heading}>
    <div className={styles.skillHeader}>
      <h2 id={heading}>{t('detail.skills')}{shelf && <span data-skill-count="">{shelf.items.length}</span>}</h2>
      <button type="button" className={styles.refreshSkills} onClick={refresh} disabled={!data}
        title={t('detail.skillRefresh')} aria-label={t('detail.skillRefresh')}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.45" aria-hidden="true">
          <path d="M13.2 6A5.5 5.5 0 1 0 13 10.4M13.4 2.3V6H9.7"/>
        </svg>
      </button>
    </div>
    {!data && <p role="status">{t('detail.skillLoading')}</p>}
    {data === 'error' && <p role="alert">{t('detail.skillError')}</p>}
    {shelf && (shelf.items.length === 0
      ? <p data-skills-empty="">{t(shelf.readOnly ? 'detail.skillPrivateEmpty' : 'detail.skillLocalEmpty')}</p>
      : <div className={styles.skillGrid}>
        <div className={styles.skillList}>
          {shelf.items.map(item => <button key={item.name} type="button" aria-pressed={selected === item.name} aria-controls={preview}
            data-bot-skill={item.name} onClick={() => choose(item.name)}>
            <strong>{item.name}</strong>
            {item.description && <span>{item.description}</span>}
          </button>)}
        </div>
        <div className={styles.skillPreview} id={preview} aria-live="polite" data-skill-preview="">
          {!selected ? <p>{t('detail.skillChoose')}</p> : <>
            <div className={styles.skillCaption}><strong>{selected}</strong><span>{t('detail.skillReadOnly')}</span></div>
            {!body ? <p>{t('detail.skillReading')}</p> : body === 'error' ? <p role="alert">{t('detail.skillReadError')}</p> :
              <pre key={selected}>{body.content}</pre>}
          </>}
        </div>
      </div>)}
  </section>;
}
