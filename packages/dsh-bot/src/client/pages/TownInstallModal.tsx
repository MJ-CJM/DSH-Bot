import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useId, useMemo, useState } from 'react';
import { botIdSchema } from '../../shared/ids.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { BotRecord } from '../../shared/schema.js';
import { hasCredential } from '../../shared/secrets.js';
import { extractTownParams, previewTownTemplate, type TownBotCard, type TownParam } from '../../shared/town.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { Modal } from '../components/Modal.js';
import dialogStyles from '../styles/bots.module.css';
import styles from '../styles/town.module.css';
import type { TownActions } from '../town-state.js';

function nextFreeBotId(preferred: string, existingIds: Set<string>): string {
  if (!existingIds.has(preferred)) return preferred;
  const stem = preferred.slice(0, 26).replace(/-+$/u, '') || 'bot';
  for (let i = 2; i < 999; i++) {
    const candidate = `${stem}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${stem}-copy`;
}

/** Template fields the selected language actually uses; others would silently do nothing. */
export function visibleTownParams(params: readonly TownParam[], ...texts: string[]): TownParam[] {
  const used = new Set(extractTownParams(texts.join('\n')));
  return params.filter((param) => used.has(param.key));
}

export function townParamLabel(param: TownParam, language: 'zh' | 'en'): string {
  return language === 'en' ? (param.labelEn ?? param.label) : param.label;
}

export function TownTemplateComparison({ generated, restore, busy, t }: {
  generated: string; restore(): void; busy: boolean;
} & PropsLocale<'dsh-bot'>) {
  return <details className={styles.advanced} data-town-compare="">
    <summary>{t('town.compare')}</summary>
    <div className={styles.infoBox} data-town-generated="">{generated}</div>
    <Button type="button" size="sm" disabled={busy} onClick={restore}>{t('town.restore')}</Button>
  </details>;
}

export function TownInstallModal({
  card,
  language,
  existingBots,
  town,
  onClose,
  onInstalled,
  t,
}: {
  card: TownBotCard;
  language: 'zh' | 'en';
  existingBots: readonly BotRecord[];
  town: TownActions;
  onClose(): void;
  onInstalled(bot: BotRecord, openChat: boolean): void;
} & PropsLocale<'dsh-bot'>) {
  const uid = useId();
  const existingIds = useMemo(() => new Set(existingBots.map((bot) => bot.id)), [existingBots]);
  const defaultParams = useMemo(() => {
    const record: Record<string, string> = {};
    for (const item of card.params) {
      record[item.key] = item.defaultValue ?? '';
    }
    return record;
  }, [card.params]);

  const [botId, setBotId] = useState(() => nextFreeBotId(card.suggestedBotId, existingIds));
  const [name, setName] = useState(() => card.name[language]);
  const [params, setParams] = useState<Record<string, string>>(defaultParams);
  const [editedPersona, setEditedPersona] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const rawTemplate =
    card.promptLanguage === 'bilingual' && language === 'en' && card.persona.en ? card.persona.en : card.persona.zh;
  const rawVerify = language === 'en' && card.verify.en ? card.verify.en : card.verify.zh;
  const shownParams = useMemo(() => visibleTownParams(card.params, rawTemplate, rawVerify), [card.params, rawTemplate, rawVerify]);

  const computedPersona = useMemo(() => previewTownTemplate(rawTemplate, card.params, params, language), [rawTemplate, card.params, params, language]);
  const starterPreview = useMemo(() => previewTownTemplate(rawVerify, card.params, params, language), [rawVerify, card.params, params, language]);

  const personaValue = editedPersona ?? computedPersona;
  const personaStale = editedPersona !== undefined && editedPersona !== computedPersona;
  const unfilled = shownParams.filter((param) => !params[param.key]?.trim() && !param.defaultValue);

  const idParsed = botIdSchema.safeParse(botId.trim());
  const idTaken = existingIds.has(botId.trim());
  const hasSecret = hasCredential(name) || hasCredential(personaValue) || Object.values(params).some((value) => hasCredential(value));
  const blockedReason = !idParsed.success
    ? t('town.errorBotId')
    : idTaken
      ? t('town.errorConflict')
      : hasSecret
        ? t('town.errorSecret')
        : !personaValue.trim() ? t('town.errorInvalidInstall') : undefined;

  const submit = async (openChat: boolean) => {
    if (busy || blockedReason || !idParsed.success) return;
    setBusy(true);
    setError(undefined);
    try {
      const bot = await town.installBot({
        cardId: card.id,
        botId: idParsed.data,
        name: name.trim() || card.name[language],
        language,
        params,
        personaOverride: personaValue.trim() || undefined,
      });
      onInstalled(bot, openChat);
    } catch (cause) {
      setError(
        hasOperationCode(cause, 'conflict')
          ? t('town.errorConflict')
          : hasOperationCode(cause, 'invalid')
            ? t('town.errorInvalidInstall')
            : t('town.errorGeneric'),
      );
    } finally {
      setBusy(false);
    }
  };

  const prep = language === 'en' ? (card.prep?.en ?? card.prep?.zh) : card.prep?.zh;
  const notes = language === 'en' ? (card.notes?.en ?? card.notes?.zh) : card.notes?.zh;
  const source = card.source.origin === 'grok-bot-town' ? t('town.sourceGrok') : card.source.origin === 'custom' ? t('town.sourceCustom') : t('town.sourceDshBot');
  const message = error ?? blockedReason;

  return (
    <Modal title={`${card.id} · ${card.name[language]}`} busy={busy} onClose={onClose} t={t}>
      <div className={`${dialogStyles.editorBody} ${styles.modalStack}`} data-town-install-modal={card.id}>
        <div className={styles.cardHead}>
          <BotAvatar
            bot={{
              id: idParsed.success ? idParsed.data : card.suggestedBotId,
              avatarColor: card.avatarColor,
              avatarVariant: card.avatarVariant,
            }}
            size={44}
          />
          <div className={styles.cardTitleBlock}>
            <div className={styles.badges}>
              <span className={styles.badge}>{t(`town.district.${card.district}`)}</span>
              <span className={styles.badge}>{t(`town.readiness.${card.readiness}`)}</span>
              {card.scheduleHint && <span className={styles.badge}>{t('town.scheduleLabel', { schedule: card.scheduleHint })}</span>}
              {language === 'en' && card.promptLanguage === 'zh' && <span className={styles.badge}>{t('town.zhOnlyBadge')}</span>}
            </div>
            <p className={styles.oneLiner}>{card.oneLiner[language]}</p>
          </div>
        </div>

        <div className={styles.impact} data-town-bot-impact="">
          <strong>{t('town.soloScope')}</strong>
          <span>{t('town.noAutomation')}</span>
        </div>
        <label htmlFor={`${uid}-bot-name`} className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.botName')}</span>
          <Input id={`${uid}-bot-name`} value={name} maxLength={64} onChange={(event) => setName(event.currentTarget.value)} />
        </label>

        {shownParams.length > 0 && (
          <div className={styles.modalStack}>
            <span className={styles.fieldLabel}>{t('town.paramsTitle')}</span>
            <div className={styles.modalGrid}>
              {shownParams.map((item, index) => (
                <label key={item.key} htmlFor={`${uid}-param-${index}`} className={styles.field}>
                  <span>{townParamLabel(item, language)}</span>
                  <Input
                    id={`${uid}-param-${index}`}
                    data-town-param={item.key}
                    value={params[item.key] ?? ''}
                    placeholder={item.example ? t('town.paramExample', { example: item.example }) : undefined}
                    onChange={(event) => {
                      const val = event.currentTarget.value;
                      setParams((prev) => ({ ...prev, [item.key]: val }));
                    }}
                  />
                </label>
              ))}
            </div>
            {unfilled.length > 0 && (
              <p className={styles.hintText} data-town-unfilled="">
                {t('town.unfilledHint', { fields: unfilled.map((param) => townParamLabel(param, language)).join(language === 'zh' ? '、' : ', ') })}
              </p>
            )}
          </div>
        )}

        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.personaPreview')}</span>
          {language === 'en' && card.promptLanguage === 'zh' && <span className={styles.hintText}>{t('town.zhPersonaHint')}</span>}
          <textarea
            className={styles.textArea}
            data-town-persona-input=""
            value={personaValue}
            onChange={(event) => setEditedPersona(event.currentTarget.value)}
          />
        </label>
        {personaStale && !hasSecret && <TownTemplateComparison generated={computedPersona}
          restore={() => setEditedPersona(undefined)} busy={busy} t={t} />}

        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.draftStarter')}</span>
          <div className={styles.infoBox}>{starterPreview}</div>
        </div>

        {prep && (
          <div className={styles.field}>
            <span className={styles.fieldLabel}>{t('town.prepTitle')}</span>
            <div className={styles.infoBox}>{prep}</div>
          </div>
        )}

        {notes && (
          <div className={styles.field}>
            <span className={styles.fieldLabel}>{t('town.notesTitle')}</span>
            <div className={styles.infoBox}>{notes}</div>
          </div>
        )}

        <details className={styles.advanced} data-town-install-advanced="" open={!idParsed.success || idTaken || undefined}>
          <summary>{t('town.advanced')}</summary>
          <label htmlFor={`${uid}-bot-id`} className={styles.field}>
            <span className={styles.fieldLabel}>{t('town.botId')}</span>
            <Input
              id={`${uid}-bot-id`}
              value={botId}
              data-town-install-id=""
              onChange={(event) => {
                setBotId(event.currentTarget.value);
                setError(undefined);
              }}
            />
            <span className={styles.hintText}>{t('town.botIdHint')}</span>
          </label>
        </details>

        <div className={styles.badges}>
          {card.source.origin === 'grok-bot-town' && card.source.url ? (
            <a className={styles.badge} href={card.source.url} target="_blank" rel="noreferrer">{t('town.sourceCredit', { origin: source })}</a>
          ) : (
            <span className={styles.badge}>{t('town.sourceCredit', { origin: source })}</span>
          )}
          {card.source.author && <span className={styles.badge}>{t('town.authorCredit', { author: card.source.author })}</span>}
        </div>

        {message && (
          <p role="alert" className={styles.errorText} data-town-install-error="">
            {message}
          </p>
        )}
      </div>

      <footer className={dialogStyles.dialogFooter}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t('actions.cancel')}
        </Button>
        <Button variant="ghost" disabled={busy || Boolean(blockedReason)} onClick={() => void submit(false)}>
          {t('town.installOnly')}
        </Button>
        <Button
          variant="primary"
          data-town-install-submit=""
          disabled={busy || Boolean(blockedReason)}
          onClick={() => void submit(true)}
        >
          {t('town.installAndChat')}
        </Button>
      </footer>
    </Modal>
  );
}
