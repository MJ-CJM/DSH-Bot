import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { acpCatalog, addableCatalogIds, type CatalogId } from '../../shared/acp-catalog.js';
import type { EngineDirectory } from '../../shared/acp.js';
import styles from '../styles/engines.module.css';

type Props = Pick<PropsLocale<'dsh-bot'>, 't'> & {
  busy: boolean;
  detected: EngineDirectory['detected'];
  connections: EngineDirectory['connections'];
  query: string;
  filter(value: string): void;
  back(): void;
  refresh(): void;
  open(id: CatalogId | 'custom', existing?: string): void;
};

export function EngineCatalog({ t, busy, detected, connections, query, filter, open, back, refresh }: Props) {
  const search = query.trim().toLowerCase();
  const rows = addableCatalogIds
    .filter((id) => {
      const { name, commands } = acpCatalog[id];
      return [name, ...commands].some((term) => term.toLowerCase().includes(search));
    })
    .sort((a, b) => Number(!!detected?.[b]) - Number(!!detected?.[a]));
  return (
    <>
      <div className={styles.catalogHeading}>
        <Button size="sm" variant="ghost" disabled={busy} onClick={back}>
          {t('acp.back')}
        </Button>
        <h3>{t('acp.common')}</h3>
        <Button size="sm" variant="ghost" disabled={busy} onClick={refresh}>
          {t('acp.refresh')}
        </Button>
      </div>
      <p>{t('acp.catalogHelp')}</p>
      <input
        type="text"
        aria-label={t('acp.search')}
        placeholder={t('acp.search')}
        value={query}
        onChange={(e) => filter(e.target.value)}
      />
      <div className={styles.catalog}>
        {rows.map((id) => {
          const item = acpCatalog[id];
          const existing = connections.find(
            (c) => c.product === id && (!detected?.[id] || detected[id] === c.path),
          );
          const status = existing
            ? t('acp.added')
            : !detected
              ? t('acp.unchecked')
              : detected[id]
                ? t('acp.found')
                : detected[id] === null
                  ? t('acp.choosePath')
                  : t('acp.notFound');
          return (
            <button
              type="button"
              key={id}
              disabled={busy}
              aria-label={item.name}
              aria-description={status}
              onClick={() => open(id, existing?.id)}
            >
              <span>{item.name}</span>
              <small>
                <span>{status}</span> · {t(id === 'goose' || id === 'qwen' ? 'acp.supportsProfile' : 'acp.offlineOnly')}
              </small>
            </button>
          );
        })}
      </div>
      {!rows.length && <p role="status">{t('acp.noMatch')}</p>}
      <div className={styles.custom}>
        <small>{t('acp.other')}</small>
        <Button disabled={busy} variant="outline" onClick={() => open('custom')}>
          {t('acp.custom')}
        </Button>
      </div>
    </>
  );
}
