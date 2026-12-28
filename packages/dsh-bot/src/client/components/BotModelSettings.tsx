import { useEffect, useState } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { ModelActions, ModelCatalogData } from '../model-catalog-state.js';
import type { CapabilityKey } from './CapabilitiesPanel.js';
import type { BotDraft } from './BotEditor.js';
import styles from '../styles/bots.module.css';

type ModelDraft = Pick<BotDraft, 'modelEnabled' | 'provider' | 'modelId' | 'reasoning'>;
type CustomMode = 'auto' | 'on' | 'off';

export function modelSummary({ modelEnabled, provider, modelId }: ModelDraft, t: PropsLocale<'dsh-bot'>['t']) {
  if (!modelEnabled) return t('profile.inheritModel');
  return provider && modelId ? `${provider} / ${modelId}` : t('manage.model');
}

/** The editor owns its entire draft. Resolve model capabilities only for an override. */
export function BotModelSettings({ uid, draft, models, error, showSummary, onChange, customModelMode, setCustomModelMode, t }: PropsLocale<'dsh-bot'> & {
  uid: string;
  showSummary: boolean;
  draft: ModelDraft;
  models?: ModelActions;
  error?: string;
  onChange(patch: Partial<ModelDraft>): void;
  customModelMode: CustomMode;
  setCustomModelMode(mode: CustomMode): void;
}) {
  const { modelEnabled, provider, modelId, reasoning } = draft;
  const [modelCatalog, setModelCatalog] = useState<{ providers: ModelCatalogData['providers']; error?: unknown }>();
  const [efforts, setEfforts] = useState<{ id: string; name: string }[]>([]);
  const cap = (key: CapabilityKey) => t(key as Parameters<typeof t>[0]);
  const catalogHasModel = Boolean(
    provider &&
      modelId &&
      modelCatalog?.providers.some((route) => route.id === provider && route.models.some((model) => model.id === modelId)),
  );
  const hasCustomModelValue = Boolean((provider || modelId) && !catalogHasModel);
  const showCustomModelInputs = !models || customModelMode === 'on' || (customModelMode === 'auto' && hasCustomModelValue);
  useEffect(() => {
    if (!models || !modelEnabled) return;
    const update = () => setModelCatalog(models.catalog.getSnapshot());
    update(); return models.catalog.observe(update);
  }, [models, modelEnabled]);
  useEffect(() => {
    let active = true; setEfforts([]);
    if (modelEnabled && models && provider && modelId) void models.modelInfo(provider, modelId).then(info => {
      if (active) setEfforts(info.reasoning?.efforts ?? []);
    }, () => {});
    return () => { active = false; };
  }, [models, modelEnabled, provider, modelId]);

  return <details id={`${uid}-model`} data-compatibility-settings="">
    <summary>{t('detail.modelAndWorkspace')}{showSummary && <span>{modelSummary(draft, t)}</span>}</summary>
    <p className={styles.hint}>{t('manage.modelHint')}</p>
    <label className={styles.checkboxField}>
      <input type="checkbox" data-config-field="model" checked={modelEnabled} onChange={(e) => onChange({ modelEnabled: e.target.checked })} />
      {t('manage.modelOverride')}
    </label>
    {modelEnabled && (
      <>
        {models && <label className={styles.field}>{cap('capabilities.catalogModel')}
          <select aria-invalid={!!error && !showCustomModelInputs} aria-describedby={error ? `${uid}-model-error` : undefined}
            value={JSON.stringify([provider, modelId])} onChange={event => {
            const [nextProvider, nextModel] = JSON.parse(event.target.value) as [string, string];
            onChange({ provider: nextProvider, modelId: nextModel, reasoning: '' }); setCustomModelMode('auto');
          }}>
            <option value={JSON.stringify([provider, modelId])}>{provider && modelId ? `${provider} / ${modelId}` : cap('capabilities.modelDefault')}</option>
            {(modelCatalog?.providers ?? []).map(route => <optgroup key={route.id} label={route.name}>
              {route.models.filter(model => model.provider !== provider || model.id !== modelId).map(model => <option key={model.id} value={JSON.stringify([route.id, model.id])}>{model.name}</option>)}
            </optgroup>)}
          </select>
          {(!!modelCatalog?.error || !!(modelCatalog && provider && modelId)) && (
            <span className={styles.hint}>{cap(modelCatalog?.error || modelCatalog?.providers.some(route => route.id === provider && !route.available) ? 'capabilities.modelUnavailable' : catalogHasModel ? 'capabilities.modelLoaded' : 'capabilities.modelUnknown')}</span>
          )}
        </label>}
        {models && (
          <label className={styles.checkboxField}>
            <input
              type="checkbox"
              data-bot-custom-model-toggle=""
              checked={showCustomModelInputs}
              onChange={(event) => setCustomModelMode(event.target.checked ? 'on' : 'off')}
            />
            {t('manage.customModel')}
          </label>
        )}
        {showCustomModelInputs && (
          <>
            <label className={styles.field}>
              {t('manage.provider')}
              <input aria-invalid={!!error && !provider.trim()} aria-describedby={error ? `${uid}-model-error` : undefined}
                value={provider} onChange={(e) => onChange({ provider: e.target.value })} />
            </label>
            <label className={styles.field}>
              {t('manage.modelId')}
              <input aria-invalid={!!error && !modelId.trim()} aria-describedby={error ? `${uid}-model-error` : undefined}
                value={modelId} onChange={(e) => onChange({ modelId: e.target.value })} />
            </label>
          </>
        )}
        <label className={styles.field}>
          {t('manage.reasoning')}
          <input list={`${uid}-reasoning-values`} value={reasoning} onChange={(e) => onChange({ reasoning: e.target.value })} />
          <datalist id={`${uid}-reasoning-values`}>{efforts.map(effort => <option key={effort.id} value={effort.id}>{effort.name}</option>)}</datalist>
        </label>
      </>
    )}
  </details>;
}
