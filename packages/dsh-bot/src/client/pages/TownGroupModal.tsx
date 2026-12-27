import { Button, Input } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { generatedGroupName, GROUP_NAME_MAX_CHARS, type GroupRecord } from '../../shared/groups.js';
import { botIdSchema } from '../../shared/ids.js';
import { hasOperationCode } from '../../shared/operation-errors.js';
import type { BotRecord } from '../../shared/schema.js';
import { hasCredential } from '../../shared/secrets.js';
import { previewTownTemplate, type TownGroupCard, type TownGroupPreview } from '../../shared/town.js';
import { townLeaderRole } from '../../shared/town-leader.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { Modal } from '../components/Modal.js';
import dialogStyles from '../styles/bots.module.css';
import styles from '../styles/town.module.css';
import type { TownActions } from '../town-state.js';
import { townParamLabel, TownTemplateComparison, visibleTownParams } from './TownInstallModal.js';

function newOperationId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `town-group-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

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
  const [groupName, setGroupName] = useState(() => generatedGroupName(card.name[language]));
  const nameOverLimit = [...groupName.trim()].length > GROUP_NAME_MAX_CHARS;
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

  const computedPlaybook = useMemo(
    () => previewTownTemplate(card.playbook[language], card.params, params, language),
    [card.playbook, card.params, language, params],
  );
  const playbookValue = editedPlaybook ?? computedPlaybook;
  const starterPreview = useMemo(
    () => previewTownTemplate(card.starterPrompt[language], card.params, params, language),
    [card.starterPrompt, card.params, language, params],
  );
  const shownParams = useMemo(
    () => visibleTownParams(card.params, card.playbook[language], card.starterPrompt[language]),
    [card.params, card.playbook, card.starterPrompt, language],
  );
  // One operation per reviewed input: a retry after a lost response replays the same group.
  const intent = useRef<{ signature?: string; operationId: string }>({ operationId: newOperationId() });

  const existingIds = useMemo(() => new Set(existingBots.map((b) => b.id)), [existingBots]);

  const slotsValid = useMemo(() => {
    if (!preview) return false;
    const usedReused = new Set<string>();
    const usedCreateIds = new Set<string>();
    for (const slot of preview.slots) {
      const draft = slotDrafts[slot.roleId];
      if (!draft) return false;
      if (draft.mode === 'reuse') {
        if (!slot.candidates.some(c => `${c.bot.botId}:${c.bot.botCreatedAt}` === draft.botKey) || usedReused.has(draft.botKey)) return false;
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

  const hasSecret = hasCredential(groupName) || hasCredential(playbookValue) || Object.values(params).some((v) => hasCredential(v));
  const issue = hasSecret ? t('town.errorSecret') : !slotsValid ? t('town.invalidSlot') :
    !playbookValue.trim() ? t('town.errorInvalidInstall') : undefined;

  const submit = async () => {
    if (busy || loading || !preview || issue || nameOverLimit) return;
    setBusy(true);
    setError(undefined);
    try {
      const slots = preview.slots.map((slot) => {
        const draft = slotDrafts[slot.roleId];
        if (!draft) throw new Error('Missing slot draft');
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

      const request = {
        cardId: card.id,
        groupName: groupName.trim() || generatedGroupName(card.name[language]),
        language,
        params,
        playbookOverride: playbookValue.trim() || undefined,
        autoAllowExport,
        slots,
      };
      const signature = JSON.stringify(request);
      if (intent.current.signature !== undefined && intent.current.signature !== signature) {
        intent.current.operationId = newOperationId();
      }
      intent.current.signature = signature;
      const result = await town.assembleGroup({ operationId: intent.current.operationId, ...request });
      onAssembled(result.group, result.createdBots.length);
    } catch (cause) {
      setError(hasOperationCode(cause, 'conflict') ? t('town.errorConflict') : t('town.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  const prep = language === 'en' ? (card.prep?.en ?? card.prep?.zh) : card.prep?.zh;
  const leaderRole = townLeaderRole(card);
  const created = preview?.slots.filter(slot => slotDrafts[slot.roleId]?.mode === 'create').length ?? 0;
  const leaderSlot = preview?.slots.find(slot => slot.roleId === leaderRole);
  const leaderDraft = leaderSlot && slotDrafts[leaderSlot.roleId];
  const leaderName = leaderDraft?.mode === 'reuse'
    ? leaderSlot?.candidates.find(candidate => `${candidate.bot.botId}:${candidate.bot.botCreatedAt}` === leaderDraft.botKey)?.name
    : leaderDraft?.newBotName;

  return (
    <Modal title={`${card.id} · ${card.name[language]}`} busy={busy} onClose={onClose} t={t}>
      <div className={`${dialogStyles.editorBody} ${styles.modalStack}`} data-town-group-modal={card.id}>
        <div className={styles.badges}>
          <span className={styles.badge}>{t(leaderRole ? 'groups.leader' : `groups.${card.mode}`)}</span>
          <span className={styles.badge}>{t('town.membersCount', { count: card.roles.length })}</span>
          <span className={styles.badge}>{t(`town.readiness.${card.readiness}`)}</span>
        </div>
        <p className={styles.oneLiner}>{card.oneLiner[language]}</p>
        {!loading && preview && <div className={styles.impact} data-town-group-impact="">
          <strong role="status">{t('town.groupScope', { create: created, reuse: preview.slots.length - created })}</strong>
          {leaderSlot && <span>{t('town.leaderSummary', { name: leaderName || leaderSlot.role })}</span>}
          <span>{t('town.groupWorkspace')}</span>
          <label className={styles.starterToggle} data-town-auto-allow-export="">
            <input type="checkbox" checked={autoAllowExport} disabled={busy}
              aria-describedby={`${uid}-export-impact`} onChange={event => setAutoAllowExport(event.currentTarget.checked)} />
            <span>{t('town.postDirectly')}</span>
          </label>
          <span id={`${uid}-export-impact`}>{t(autoAllowExport ? 'town.exportOn' : 'town.exportOff')}</span>
        </div>}

        <label htmlFor={`${uid}-group-name`} className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.groupName')}</span>
          <Input id={`${uid}-group-name`} value={groupName} aria-invalid={nameOverLimit} onChange={(event) => setGroupName(event.currentTarget.value)} />
          {nameOverLimit && <span role="alert">{t('groups.nameLimit', { max: GROUP_NAME_MAX_CHARS })}</span>}
        </label>

        {shownParams.length > 0 && (
          <div className={styles.modalGrid}>
            {shownParams.map((item, index) => (
              <label key={item.key} htmlFor={`${uid}-gp-${index}`} className={styles.field}>
                <span>{townParamLabel(item, language)}</span>
                <Input
                  id={`${uid}-gp-${index}`}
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
                const reused = draft?.mode === 'reuse'
                  ? slot.candidates.find(candidate => `${candidate.bot.botId}:${candidate.bot.botCreatedAt}` === draft.botKey) : undefined;
                const originalMatch = reused && slot.bot && reused.bot.botId === slot.bot.botId && reused.bot.botCreatedAt === slot.bot.botCreatedAt;
                return (
                  <div key={slot.roleId} className={styles.slotRow} data-town-slot={slot.roleId}>
                    <div className={styles.slotLead}>
                      <BotAvatar
                        bot={{
                          id: draft?.mode === 'create' ? draft.newBotId : (reused?.bot.botId ?? slot.roleId),
                          avatar: reused?.avatar,
                          avatarColor: reused?.avatarColor ?? slot.avatarColor,
                          avatarVariant: reused?.avatarVariant ?? slot.avatarVariant,
                        }}
                        size={32}
                      />
                      <div className={styles.cardTitleBlock}>
                        <strong>{slot.role}</strong>
                        {slot.roleId === leaderRole && <span className={styles.badge}>{t('groups.supervision')}</span>}
                        <span className={styles.districtCount}>
                          {draft?.mode === 'reuse' ? t(`town.slotMatch.${originalMatch ? slot.match : 'manual'}`) : t('town.slotMatch.create')}
                        </span>
                      </div>
                    </div>

                    <div className={styles.slotControls}>
                      {canReuse && (
                        <select
                          aria-label={slot.role}
                          disabled={busy}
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
                          disabled={busy}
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
            data-town-playbook-input=""
            value={playbookValue}
            onChange={(event) => setEditedPlaybook(event.currentTarget.value)}
          />
        </label>

        {editedPlaybook !== undefined && editedPlaybook !== computedPlaybook && !hasSecret &&
          <TownTemplateComparison generated={computedPlaybook} restore={() => setEditedPlaybook(undefined)} busy={busy} t={t} />}
        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t('town.draftStarter')}</span>
          <div className={styles.infoBox}>{starterPreview}</div>
        </div>

        {prep && <div className={styles.infoBox}>{prep}</div>}

        {(error || (!loading && issue)) && (
          <p role="alert" className={styles.errorText}>
            {error ?? issue}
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
          disabled={busy || loading || Boolean(issue) || nameOverLimit}
          onClick={() => void submit()}
        >
          {t('town.assembleAndOpen')}
        </Button>
      </footer>
    </Modal>
  );
}
