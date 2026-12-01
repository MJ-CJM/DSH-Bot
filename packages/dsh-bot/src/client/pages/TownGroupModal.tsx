import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useId, useMemo, useState } from 'react';
import type { GroupRecord } from '../../shared/groups.js';
import { botIdSchema } from '../../shared/ids.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { BotRecord } from '../../shared/schema.js';
import { hasCredential } from '../../shared/secrets.js';
import { substituteTownParams, type TownGroupCard, type TownGroupPreview } from '../../shared/town.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { Modal } from '../components/Modal.js';
import dialogStyles from '../styles/bots.module.css';
import styles from '../styles/town.module.css';
import type { TownActions } from '../town-state.js';

type SlotDraft =
  | { mode: 'reuse'; botKey: string }
  | { mode: 'create'; newBotId: string; newBotName: string };

export function TownGroupModal({
  card,
  language,
  existingBots,
  town,
  onClose,
  onAssembled,
  t,
}: {
  card: TownGroupCard;
  language: 'zh' | 'en';
  existingBots: readonly BotRecord[];
  town: TownActions;
  onClose(): void;
  onAssembled(group: GroupRecord, createdCount: number): void;
} & PropsLocale<'dsh-bot'>) {
  const uid = useId();
  const defaultParams = useMemo(() => {
    const record: Record<string, string> = {};
    for (const item of card.params) {
      record[item.key] = item.defaultValue ?? '';
    }
    return record;
  }, [card.params]);

  const [preview, setPreview] = useState<TownGroupPreview>();
  const [groupName, setGroupName] = useState(() => card.name[language]);
  const [params, setParams] = useState<Record<string, string>>(defaultParams);
  const [editedPlaybook, setEditedPlaybook] = useState<string>();
  const [slotDrafts, setSlotDrafts] = useState<Record<string, SlotDraft>>({});
  const [autoAllowExport, setAutoAllowExport] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(undefined);
    void town
      .previewGroup({ cardId: card.id, language, slotOverrides: [] })
      .then((result) => {
        if (!alive) return;
        setPreview(result);
        const initial: Record<string, SlotDraft> = {};
        for (const slot of result.slots) {
          if (slot.mode === 'reuse' && slot.bot) {
            initial[slot.roleId] = { mode: 'reuse', botKey: `${slot.bot.botId}:${slot.bot.botCreatedAt}` };
          } else {
            initial[slot.roleId] = {
              mode: 'create',
              newBotId: slot.newBotId ?? slot.roleId,
              newBotName: slot.newBotName,
            };
          }
        }
        setSlotDrafts(initial);
      })
      .catch(() => {
        if (alive) setError(t('town.errorGeneric'));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [town, card.id, language, t]);

  const computedPlaybook = useMemo(() => {
    try {
      return substituteTownParams(card.playbook[language], params, defaultParams);
    } catch {
      return card.playbook[language];
    }
  }, [card.playbook, language, params, defaultParams]);
  const playbookValue = editedPlaybook ?? computedPlaybook;

  const starterPreview = useMemo(() => {
    try {
      return substituteTownParams(card.starterPrompt[language], params, defaultParams);
    } catch {
      return card.starterPrompt[language];
    }
  }, [card.starterPrompt, language, params, defaultParams]);

  const existingIds = useMemo(() => new Set(existingBots.map((b) => b.id)), [existingBots]);

  const slotsValid = useMemo(() => {
    if (!preview) return false;
    const usedReused = new Set<string>();
    const usedCreateIds = new Set<string>();
    for (const slot of preview.slots) {
      const draft = slotDrafts[slot.roleId];
      if (!draft) return false;
      if (draft.mode === 'reuse') {
        if (!draft.botKey || usedReused.has(draft.botKey)) return false;
        usedReused.add(draft.botKey);
      } else {
        const cleanId = draft.newBotId.trim();
        if (!botIdSchema.safeParse(cleanId).success) return false;
        if (existingIds.has(cleanId) || usedCreateIds.has(cleanId)) return false;
        usedCreateIds.add(cleanId);
      }
    }
    return true;
  }, [preview, slotDrafts, existingIds]);

  const hasSecret = hasCredential(playbookValue) || Object.values(params).some((v) => hasCredential(v));

  const submit = async () => {
    if (busy || !preview || !slotsValid || hasSecret) return;
    setBusy(true);
    setError(undefined);
    try {
      const slots = preview.slots.map((slot) => {
        const draft = slotDrafts[slot.roleId]!;
        if (draft.mode === 'reuse') {
          const candidate = slot.candidates.find((c) => `${c.bot.botId}:${c.bot.botCreatedAt}` === draft.botKey);
          if (!candidate) throw new Error('Invalid candidate');
          return { roleId: slot.roleId, mode: 'reuse' as const, bot: candidate.bot };
        }
        return {
          roleId: slot.roleId,
          mode: 'create' as const,
          newBotId: draft.newBotId.trim(),
          newBotName: draft.newBotName.trim() || undefined,
        };
      });

      const operationId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `town-group-${Date.now()}`;

      const result = await town.assembleGroup({
        operationId,
        cardId: card.id,
        groupName: groupName.trim() || card.name[language],
        language,
        params,
        playbookOverride: playbookValue.trim() || undefined,
        autoAllowExport,
        slots,
      });
      onAssembled(result.group, result.createdBots.length);
    } catch (cause) {
      setError(hasOperationCode(cause, 'conflict') ? t('town.errorConflict') : t('town.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const prep = language === 'en' ? (card.prep?.en ?? card.prep?.zh) : card.prep?.zh;

  return (
    <Modal title={`${card.id} · ${card.name[language]}`} busy={busy} onClose={onClose} t={t}>
      <div className={`${dialogStyles.editorBody} ${styles.modalStack}`} data-town-group-modal={card.id}>
        <div className={styles.badges}>
          <span className={styles.badge}>{t(`groups.${card.mode}`)}</span>
          <span className={styles.badge}>{t('town.membersCount', { count: card.roles.length })}</span>
          <span className={styles.badge}>{t(`town.readiness.${card.readiness}`)}</span>
        </div>
        <p className={styles.oneLiner}>{card.oneLiner[language]}</p>

        <label htmlFor={`${uid}-group-name`} className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.groupName')}</span>
          <Input id={`${uid}-group-name`} value={groupName} maxLength={64} onChange={(event) => setGroupName(event.currentTarget.value)} />
        </label>

        {card.params.length > 0 && (
          <div className={styles.modalGrid}>
            {card.params.map((item, index) => (
              <label key={item.key} htmlFor={`${uid}-gp-${index}`} className={styles.field}>
                <span>{language === 'en' ? (item.labelEn ?? item.label) : item.label}</span>
                <Input
                  id={`${uid}-gp-${index}`}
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
        )}

        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.rolesTitle')}</span>
          {loading ? (
            <p className={styles.oneLiner}>{t('town.previewLoading')}</p>
          ) : (
            <div className={styles.slotList}>
              {preview?.slots.map((slot) => {
                const draft = slotDrafts[slot.roleId];
                const canReuse = slot.candidates.length > 0;
                return (
                  <div key={slot.roleId} className={styles.slotRow} data-town-slot={slot.roleId}>
                    <div className={styles.slotLead}>
                      <BotAvatar
                        bot={{
                          id: draft?.mode === 'create' ? draft.newBotId : (slot.bot?.botId ?? slot.roleId),
                          avatarColor: slot.avatarColor,
                          avatarVariant: slot.avatarVariant,
                        }}
                        size={32}
                      />
                      <div className={styles.cardTitleBlock}>
                        <strong>{slot.role}</strong>
                        <span className={styles.districtCount}>
                          {draft?.mode === 'reuse' ? t(`town.slotMatch.${slot.match === 'create' ? 'manual' : slot.match}`) : t('town.slotMatch.create')}
                        </span>
                      </div>
                    </div>

                    <div className={styles.slotControls}>
                      {canReuse && (
                        <select
                          aria-label={slot.role}
                          className={styles.selectInput}
                          value={draft?.mode === 'reuse' ? `reuse:${draft.botKey}` : 'create'}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            if (value === 'create') {
                              setSlotDrafts((prev) => ({
                                ...prev,
                                [slot.roleId]: {
                                  mode: 'create',
                                  newBotId: slot.newBotId ?? slot.botCardId?.toLowerCase() ?? `${slot.roleId}-bot`,
                                  newBotName: slot.newBotName,
                                },
                              }));
                            } else {
                              const botKey = value.slice('reuse:'.length);
                              setSlotDrafts((prev) => ({ ...prev, [slot.roleId]: { mode: 'reuse', botKey } }));
                            }
                          }}
                        >
                          <option value="create">{t('town.slotCreate')}</option>
                          {slot.candidates.map((candidate) => {
                            const key = `${candidate.bot.botId}:${candidate.bot.botCreatedAt}`;
                            return (
                              <option key={key} value={`reuse:${key}`}>
                                {t('town.slotReuse')}: {candidate.name} ({candidate.bot.botId})
                              </option>
                            );
                          })}
                        </select>
                      )}

                      {draft?.mode === 'create' && (
                        <Input
                          aria-label={`${slot.role} ${t('town.newBotId')}`}
                          data-town-slot-newid={slot.roleId}
                          value={draft.newBotId}
                          onChange={(event) => {
                            const nextId = event.currentTarget.value;
                            setSlotDrafts((prev) => ({
                              ...prev,
                              [slot.roleId]: { ...draft, newBotId: nextId },
                            }));
                          }}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <label className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.playbookPreview')}</span>
          <textarea
            className={styles.textArea}
            value={playbookValue}
            onChange={(event) => setEditedPlaybook(event.currentTarget.value)}
          />
        </label>

        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.starterPreview')}</span>
          <div className={styles.infoBox}>{starterPreview}</div>
        </div>

        {prep && <div className={styles.infoBox}>{prep}</div>}

        <label className={styles.starterToggle} data-town-auto-allow-export="">
          <input
            type="checkbox"
            checked={autoAllowExport}
            disabled={busy}
            onChange={(event) => setAutoAllowExport(event.currentTarget.checked)}
          />
          <span>{t('groups.autoAllowExport')}</span>
        </label>

        {(error || (!loading && (!slotsValid || hasSecret))) && (
          <p role="alert" className={styles.errorText}>
            {error ?? t('town.errorConflict')}
          </p>
        )}
      </div>

      <footer className={dialogStyles.dialogFooter}>
        <Button variant="ghost" disabled={busy} onClick={onClose}>
          {t('actions.cancel')}
        </Button>
        <Button
          variant="primary"
          data-town-group-submit=""
          disabled={busy || loading || !slotsValid || hasSecret}
          onClick={() => void submit()}
        >
          {t('town.assembleAndOpen')}
        </Button>
      </footer>
    </Modal>
  );
}
