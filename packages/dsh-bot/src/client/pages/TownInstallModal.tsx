import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useId, useMemo, useState } from 'react';
import { botIdSchema } from '../../shared/ids.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { BotRecord } from '../../shared/schema.js';
import { hasCredential } from '../../shared/secrets.js';
import { substituteTownParams, type TownBotCard } from '../../shared/town.js';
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

  const computedPersona = useMemo(() => {
    try {
      return substituteTownParams(rawTemplate, params, defaultParams);
    } catch {
      return rawTemplate;
    }
  }, [rawTemplate, params, defaultParams]);

  const personaValue = editedPersona ?? computedPersona;
  const rawVerify = language === 'en' && card.verify.en ? card.verify.en : card.verify.zh;
  const starterPreview = useMemo(() => {
    try {
      return substituteTownParams(rawVerify, params, defaultParams);
    } catch {
      return rawVerify;
    }
  }, [rawVerify, params, defaultParams]);

  const idParsed = botIdSchema.safeParse(botId.trim());
  const idTaken = existingIds.has(botId.trim());
  const hasSecret = hasCredential(personaValue) || Object.values(params).some((value) => hasCredential(value));

  const submit = async (openChat: boolean) => {
    if (busy || !idParsed.success || idTaken || hasSecret) return;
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
      setError(hasOperationCode(cause, 'conflict') ? t('town.errorConflict') : t('town.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const prep = language === 'en' ? (card.prep?.en ?? card.prep?.zh) : card.prep?.zh;
  const notes = language === 'en' ? (card.notes?.en ?? card.notes?.zh) : card.notes?.zh;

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

        <div className={styles.modalGrid}>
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
          </label>
          <label htmlFor={`${uid}-bot-name`} className={styles.field}>
            <span className={styles.fieldLabel}>{t('town.botName')}</span>
            <Input id={`${uid}-bot-name`} value={name} maxLength={64} onChange={(event) => setName(event.currentTarget.value)} />
          </label>
        </div>

        {card.params.length > 0 && (
          <div className={styles.modalStack}>
            <span className={styles.fieldLabel}>{t('town.paramsTitle')}</span>
            <div className={styles.modalGrid}>
              {card.params.map((item, index) => (
                <label key={item.key} htmlFor={`${uid}-param-${index}`} className={styles.field}>
                  <span>{language === 'en' ? (item.labelEn ?? item.label) : item.label}</span>
                  <Input
                    id={`${uid}-param-${index}`}
                    data-town-param={item.key}
                    value={params[item.key] ?? ''}
                    placeholder={item.defaultValue}
                    onChange={(event) => {
                      const val = event.currentTarget.value;
                      setParams((prev) => ({ ...prev, [item.key]: val }));
                    }}
                  />
                </label>
              ))}
            </div>
          </div>
        )}

        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.personaPreview')}</span>
          <textarea
            className={styles.textArea}
            data-town-persona-input=""
            value={personaValue}
            onChange={(event) => setEditedPersona(event.currentTarget.value)}
          />
        </label>

        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.starterPreview')}</span>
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

        <div className={styles.badges}>
          <span className={styles.badge}>{t('town.sourceCredit', { origin: card.source.origin })}</span>
          {card.source.author && <span className={styles.badge}>{t('town.authorCredit', { author: card.source.author })}</span>}
        </div>

        {(error || !idParsed.success || idTaken || hasSecret) && (
          <p role="alert" className={styles.errorText}>
            {error ?? (idTaken ? t('town.errorConflict') : t('town.errorGeneric'))}
          </p>
        )}
      </div>

      <footer className={dialogStyles.dialogFooter}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t('actions.cancel')}
        </Button>
        <Button variant="ghost" disabled={busy || !idParsed.success || idTaken || hasSecret} onClick={() => void submit(false)}>
          {t('town.installOnly')}
        </Button>
        <Button
          variant="primary"
          data-town-install-submit=""
          disabled={busy || !idParsed.success || idTaken || hasSecret}
          onClick={() => void submit(true)}
        >
          {t('town.installAndChat')}
        </Button>
      </footer>
    </Modal>
  );
}
