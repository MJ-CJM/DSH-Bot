import { useSettingsDraft } from './SettingsNavigation.js';
import { Input, SegmentedTabs } from '@deepseek-ai/dsh-client-ui-primitives';
import type { ModelActions } from '../model-catalog-state.js';
import { BotModelSettings, modelSummary } from './BotModelSettings.js';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { type ReactNode, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { PageRestartContext } from '../restart-required.js';
import {
  type BotCreateInput,
  type BotPatch,
  type BotRecord,
  botCreateSchema,
  botPatchSchema,
} from '../../shared/schema.js';
import styles from '../styles/bots.module.css';
import { AvatarPicker } from './AvatarPicker.js';
import { BotAvatar } from './BotAvatar.js';
import { Modal } from './Modal.js';
import { DraftReview, reconcileDraft } from './BotDraftReview.js';

export interface BotDraft {
  name: string;
  avatar: BotRecord['avatar'];
  avatarColor: BotRecord['avatarColor'];
  avatarVariant: NonNullable<BotRecord['avatarVariant']>;
  defaultCwd: string;
  description: string;
  persona: string;
  suffix: string;
  complete: boolean;
  template: BotRecord['template'];
  modelEnabled: boolean;
  provider: string;
  modelId: string;
  reasoning: string;
  extraDirs: string;
  memory: boolean;
  injectLimit: string;
  deny: string;
}

function reveal(control: HTMLElement | null | undefined) {
  if (!control) return;
  for (let parent = control.parentElement; parent; parent = parent.parentElement) {
    if (parent instanceof HTMLDetailsElement) parent.open = true;
  }
  control.focus();
  control.scrollIntoView?.({ block: 'nearest' });
}

function draftFromBot(bot: BotRecord | undefined, duplicate: boolean, copyName?: string): BotDraft {
  return {
    name: duplicate && bot ? (copyName ?? bot.name) : (bot?.name ?? ''),
    avatar: bot?.avatar,
    avatarColor: bot?.avatarColor,
    avatarVariant: bot?.avatarVariant ?? (bot ? 'classic' : 'auto'),
    defaultCwd: bot?.defaultCwd ?? '',
    description: bot?.description ?? '',
    persona: bot?.persona.prefix ?? '',
    suffix: bot?.persona.suffix ?? '',
    complete: bot?.persona.complete ?? false,
    template: bot?.template ?? 'standard',
    modelEnabled: Boolean(bot?.model),
    provider: bot?.model?.provider ?? '',
    modelId: bot?.model?.model ?? '',
    reasoning: bot?.model?.reasoningEffort ?? '',
    extraDirs: bot?.skills.extraDirs.join('\n') ?? '',
    memory: bot?.memory.enabled ?? true,
    injectLimit: String(bot?.memory.injectLimit ?? 20),
    deny: bot?.tools.deny.join('\n') ?? '',
  };
}

function serializeDraft(draft: BotDraft): string {
  return JSON.stringify([
    draft.name,
    draft.avatar,
    draft.avatarColor,
    draft.avatarVariant,
    draft.description,
    draft.defaultCwd,
    draft.persona,
    draft.suffix,
    draft.complete,
    draft.template,
    draft.modelEnabled,
    draft.provider,
    draft.modelId,
    draft.reasoning,
    draft.extraDirs,
    draft.memory,
    draft.injectLimit,
    draft.deny,
  ]);
}

export interface BotEditorProps {
  bot?: BotRecord;
  embedded?: boolean;
  models?: ModelActions;
  memoryPanel?: ReactNode;
  avatarWarning?: boolean;
  duplicate?: boolean;
  busy?: boolean;
  creationSaved?: boolean;
  creationUnknown?: boolean;
  onCreateOnly?: (input: BotCreateInput) => void | Promise<void>;
  onOpenTown?: () => void;
  onEnsureHome?: (id: string) => Promise<string>;
  onEnsureBotsWorkspace?: () => Promise<string>;
  onPickDirectory?: () => Promise<string | null>;
  onSave: (input: BotCreateInput | BotPatch) => void | Promise<void>;
  onCancel: () => void;
  t: PropsLocale<'dsh-bot'>['t'];
}

export function BotEditor({
  bot,
  embedded = false,
  models,
  memoryPanel,
  avatarWarning,
  duplicate = false,
  busy = false,
  creationSaved = false,
  creationUnknown = false,
  onCreateOnly,
  onOpenTown,
  onSave,
  onCancel,
  onEnsureHome,
  onEnsureBotsWorkspace: _onEnsureBotsWorkspace,
  onPickDirectory,
  t,
}: BotEditorProps) {
  const [tab, setTab] = useState<'settings' | 'memory'>('settings');
  const editing = Boolean(bot && !duplicate);
  const creating = !editing && !duplicate;
  const formRef = useRef<HTMLFormElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [quickFocus, setQuickFocus] = useState<'model' | 'cwd' | 'memory'>();
  const uid = useId();
  const mounted = useRef(true);
  const [id] = useState(() => duplicate && bot ? `${bot.id.slice(0, 27)}-copy` : (bot?.id ?? `bot-${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`));
  const [avatarOpen, setAvatarOpen] = useState(false);
  const text = (key: string) => t(key as Parameters<typeof t>[0]);
  const copyName = duplicate && bot ? t('editor.copyName', { name: bot.name }) : undefined;
  const initialBotDraft = draftFromBot(bot, duplicate, copyName);
  const [name, setName] = useState(initialBotDraft.name);
  const [avatar, setAvatar] = useState(initialBotDraft.avatar);
  const [avatarColor, setAvatarColor] = useState(initialBotDraft.avatarColor);
  const [avatarVariant, setAvatarVariant] = useState(initialBotDraft.avatarVariant);
  const [defaultCwd, setDefaultCwd] = useState(initialBotDraft.defaultCwd);
  const [home, setHome] = useState<string>();
  const [homeFailed, setHomeFailed] = useState(false);
  const [homeAttempt, setHomeAttempt] = useState(0);
  const [picking, setPicking] = useState(false);
  const [pickFailed, setPickFailed] = useState<'cwd' | 'skills'>();
  const [description, setDescription] = useState(initialBotDraft.description);
  const [persona, setPersona] = useState(initialBotDraft.persona);
  const [modelEnabled, setModelEnabled] = useState(initialBotDraft.modelEnabled);
  const [provider, setProvider] = useState(initialBotDraft.provider);
  const [modelId, setModelId] = useState(initialBotDraft.modelId);
  const [reasoning, setReasoning] = useState(initialBotDraft.reasoning);
  const [customModelMode, setCustomModelMode] = useState<'auto' | 'on' | 'off'>('auto');
  const [extraDirs, setExtraDirs] = useState(initialBotDraft.extraDirs);
  const [suffix, setSuffix] = useState(initialBotDraft.suffix);
  const [complete, setComplete] = useState(initialBotDraft.complete);
  const [template, setTemplate] = useState(initialBotDraft.template);
  const [memory, setMemory] = useState(initialBotDraft.memory);
  const [injectLimit, setInjectLimit] = useState(initialBotDraft.injectLimit);
  const [deny, setDeny] = useState(initialBotDraft.deny);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<'save' | 'conflict'>();
  const [saving, setSaving] = useState(false);
  const disabled = busy || saving || picking;
  // Fields stay editable so the draft can be copied; only saving waits for the Bot service.
  const paused = useContext(PageRestartContext).bots;
  const [baseline, setBaseline] = useState<BotDraft>(initialBotDraft);
  const [version, setVersion] = useState(bot);
  const syncedBotKey = useRef(bot ? `${bot.updatedAt}:${serializeDraft(initialBotDraft)}` : '');
  const currentDraft: BotDraft = {
    name,
    avatar,
    avatarColor,
    avatarVariant,
    defaultCwd,
    description,
    persona,
    suffix,
    complete,
    template,
    modelEnabled,
    provider,
    modelId,
    reasoning,
    extraDirs,
    memory,
    injectLimit,
    deny,
  };
  const draftValue = serializeDraft(currentDraft);
  const baselineValue = serializeDraft(baseline);
  const dirty = draftValue !== baselineValue;
  const replaced = editing && bot && version && (bot.id !== version.id || bot.createdAt !== version.createdAt);
  const review = editing && bot && version && !replaced && dirty && bot.updatedAt !== version.updatedAt
    ? reconcileDraft(baseline, currentDraft, initialBotDraft) : undefined;
  const conflicted = !!review?.conflicts.length;
  useSettingsDraft(!creationSaved && !creationUnknown && (dirty || disabled));

  const applyDraft = useCallback((next: BotDraft, resetUiState = false) => {
    setName(next.name);
    setAvatar(next.avatar);
    setAvatarColor(next.avatarColor);
    setAvatarVariant(next.avatarVariant);
    setDefaultCwd(next.defaultCwd);
    setDescription(next.description);
    setPersona(next.persona);
    setModelEnabled(next.modelEnabled);
    setProvider(next.provider);
    setModelId(next.modelId);
    setReasoning(next.reasoning);
    setCustomModelMode('auto');
    setExtraDirs(next.extraDirs);
    setSuffix(next.suffix);
    setComplete(next.complete);
    setTemplate(next.template);
    setMemory(next.memory);
    setInjectLimit(next.injectLimit);
    setDeny(next.deny);
    setBaseline(next);
    if (resetUiState) {
      setErrors({});
      setFailure(undefined);
      setPickFailed(undefined);
    }
  }, []);

  // Keep a permanently mounted clean editor aligned with external catalog updates
  // while leaving any in-progress dirty draft untouched.
  useLayoutEffect(() => {
    if (!editing || !bot || replaced || dirty || saving || picking) return;
    const next = draftFromBot(bot, false);
    const nextSnapshot = serializeDraft(next);
    const nextKey = `${bot.updatedAt}:${nextSnapshot}`;
    if (nextKey === syncedBotKey.current) return;
    syncedBotKey.current = nextKey;
    setVersion(bot);
    if (nextSnapshot !== draftValue || nextSnapshot !== baselineValue) {
      applyDraft(next);
      setErrors({});
    }
  }, [editing, bot, replaced, dirty, saving, picking, draftValue, baselineValue, applyDraft]);

  const resetDraft = (merged?: BotDraft) => {
    const next = draftFromBot(bot, duplicate, copyName);
    syncedBotKey.current = bot ? `${bot.updatedAt}:${serializeDraft(next)}` : '';
    setVersion(bot);
    applyDraft(merged ?? next, true);
    if (merged) setBaseline(next);
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // A new Bot has no Host record yet; its home is allocated after saving.
  // biome-ignore lint/correctness/useExhaustiveDependencies: homeAttempt explicitly retries the current directory lookups.
  useEffect(() => {
    let current = true;
    setHome(undefined);
    setHomeFailed(false);
    if (editing && bot && onEnsureHome)
      void onEnsureHome(bot.id).then(
        (path) => {
          if (current) setHome(path);
        },
        () => {
          if (current) setHomeFailed(true);
        },
      );
    return () => {
      current = false;
    };
  }, [editing, bot?.id, onEnsureHome, homeAttempt]);

  const chooseDirectory = async (kind: 'cwd' | 'skills') => {
    if (!onPickDirectory || disabled) return;
    setPicking(true);
    setPickFailed(undefined);
    try {
      const path = await onPickDirectory();
      if (!mounted.current || path === null) return;
      if (kind === 'cwd') setDefaultCwd(path);
      else if (path) setExtraDirs(current => [...new Set([...current.split('\n').filter(Boolean), path])].join('\n'));
    } catch {
      if (mounted.current) setPickFailed(kind);
    } finally {
      if (mounted.current) setPicking(false);
    }
  };

  function configure(field: 'model' | 'cwd' | 'memory') {
    setExpanded(true);
    setQuickFocus(field);
  }
  useLayoutEffect(() => {
    if (!quickFocus) return;
    reveal(formRef.current?.querySelector<HTMLElement>(`[data-config-field="${quickFocus}"]`));
    setQuickFocus(undefined);
  }, [quickFocus]);
  useLayoutEffect(() => {
    if (!Object.keys(errors).length) return;
    reveal(formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]'));
  }, [errors]);
  async function submit(only = false) {
    if (disabled || paused || replaced || conflicted) return;
    setFailure(undefined);
    const merged = review?.mine ?? currentDraft;
    const fields: BotPatch = {
      name,
      avatar: avatar ?? null,
      avatarColor: avatarColor ?? null,
      avatarVariant,
      description,
      defaultCwd: defaultCwd.trim() || null,
      // Patches replace a whole top-level field, so retain advanced persona flags.
      persona: {
        prefix: merged.persona,
        ...(merged.suffix || bot?.persona.suffix !== undefined ? { suffix: merged.suffix } : {}),
        ...(merged.complete || bot?.persona.complete !== undefined ? { complete: merged.complete } : {}),
      },
      template,
      model: modelEnabled
        ? {
            provider: provider.trim(),
            model: modelId.trim(),
            ...(reasoning.trim() ? { reasoningEffort: reasoning.trim() } : {}),
          }
        : null,
      skills: {
        extraDirs: [
          ...new Set(
            extraDirs
              .split('\n')
              .map((p) => p.trim())
              .filter(Boolean),
          ),
        ],
      },
      memory: { enabled: merged.memory, injectLimit: merged.injectLimit.trim() === '' ? Number.NaN : Number(merged.injectLimit) },
      tools: {
        deny: [
          ...new Set(
            deny
              .split(/[\n,]/u)
              .map((item) => item.trim())
              .filter(Boolean),
          ),
        ],
      },
    };
    // Compare the draft representation against the form baseline, not normalized record values:
    // untouched arrays, optional flags, whitespace and concurrent external edits must survive intact.
    if (editing && bot) {
      const changed: Record<string, boolean> = {
        name: name !== baseline.name,
        avatar: avatar !== baseline.avatar,
        avatarColor: avatarColor !== baseline.avatarColor,
        avatarVariant: avatarVariant !== baseline.avatarVariant,
        description: description !== baseline.description,
        defaultCwd: defaultCwd !== baseline.defaultCwd,
        persona: persona !== baseline.persona || suffix !== baseline.suffix || complete !== baseline.complete,
        template: template !== baseline.template,
        model:
          modelEnabled !== baseline.modelEnabled ||
          provider !== baseline.provider ||
          modelId !== baseline.modelId ||
          reasoning !== baseline.reasoning,
        skills: extraDirs !== baseline.extraDirs,
        memory: memory !== baseline.memory || injectLimit !== baseline.injectLimit,
        tools: deny !== baseline.deny,
      };
      for (const key of Object.keys(fields) as Array<keyof BotPatch>) if (!changed[key]) delete fields[key];
      // Only advance past a known baseline after the three-way comparison above.
      fields.expectedCreatedAt = version?.createdAt;
      fields.expectedUpdatedAt = review ? bot.updatedAt : version?.updatedAt;
    }
    const input = editing
      ? fields
      : {
          ...fields,
          model: fields.model ?? undefined,
          id,
          avatar,
          avatarColor,
          defaultCwd: defaultCwd.trim() || undefined,
          ...(bot
            ? {
                mcpServers: bot.mcpServers,
                channels: bot.channels,
                order: bot.order,
              }
            : {}),
        };
    const result = editing ? botPatchSchema.safeParse(input) : botCreateSchema.safeParse(input);
    if (!result.success) {
      const next: Record<string, string> = {};
      for (const issue of result.error.issues) {
        const field = String(issue.path[0] ?? 'form');
        next[field] =
          field === 'id'
            ? t('validation.id')
            : field === 'name'
              ? t('validation.name')
              : field === 'persona'
                ? t('validation.persona')
                : field === 'memory'
                  ? t('validation.memory')
                  : field === 'model'
                    ? t('validation.model')
                  : field === 'avatar'
                    ? t('validation.avatar')
                    : field === 'defaultCwd'
                      ? t('validation.defaultCwd')
                      : t('validation.form');
      }
      if (creating && (next.memory || next.model || next.defaultCwd)) setExpanded(true);
      setErrors(next);
      return;
    }
    setErrors({});
    setSaving(true);
    try {
      if (only && onCreateOnly && creating) await onCreateOnly(result.data as BotCreateInput);
      else await onSave(result.data);
      if (embedded && mounted.current) setBaseline(currentDraft);
    } catch (error) {
      if (mounted.current) setFailure(editing && typeof error === 'object' && error !== null &&
        'code' in error && error.code === 'bot/conflict' ? 'conflict' : 'save');
    } finally {
      if (mounted.current) setSaving(false);
    }
  }

  const folderLabel = t(defaultCwd.trim() ? 'editor.projectFolder' : 'editor.privateFolder');
  const memoryLabel = t(memory ? 'editor.memoryOn' : 'editor.memoryOff');
  const modelLabel = modelSummary(currentDraft, t);
  const title = editing ? t('editor.edit') : duplicate ? t('editor.duplicate') : t('editor.create');
  const intro = <>
    <label className={styles.field}>
      {t('editor.description')}
      <textarea rows={2} value={description} onChange={event => setDescription(event.target.value)}
        disabled={disabled} aria-describedby={`${uid}-description-hint`} />
    </label>
    <p id={`${uid}-description-hint`} className={styles.hint}>{t('editor.descriptionHint')}</p>
  </>;
  const form = (
    <form
      ref={formRef}
      data-create-bot={creating ? '' : undefined}
      data-edit-bot={editing ? '' : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      noValidate
    >
      <fieldset disabled={creationSaved || creationUnknown || disabled} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <div className={styles.editorBody}>
        {replaced && <p role="alert" className={styles.error}>{t('errors.detailMissing')}</p>}
        {conflicted && review && <DraftReview review={review} resolve={resetDraft} t={t} />}
        {failure && !conflicted && !replaced && (
          <p className={styles.error} role="alert">
            {creationSaved ? text('chat.savedOpenFailed') : creationUnknown ? t('chat.creationUnknown') :
              failure === 'conflict' ? t('editor.versionConflict') : t('errors.save')}
          </p>
        )}
        {Object.keys(errors).length > 0 && (
          <div className={styles.error} role="alert">
            {Object.entries(errors).map(([field, message]) => (
              <p key={field} id={`${uid}-${field}-error`}>
                {message}
              </p>
            ))}
          </div>
        )}
        <div className={styles.identityEditor}>
          <label className={styles.field} htmlFor={`${uid}-name`}>
            {t('editor.name')}
            <Input id={`${uid}-name`}
              data-modal-autofocus
              placeholder={creating ? t('editor.nameExample') : undefined}
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={disabled}
              required
              aria-invalid={Boolean(errors.name)}
              aria-describedby={errors.name ? `${uid}-name-error` : undefined}
            />
          </label>
        {avatarWarning && <p className={styles.warning}>{t('avatar.invalidStored')}</p>}
        <button type="button" className={styles.button} aria-label={t('editor.avatar')} aria-expanded={avatarOpen} disabled={disabled} onClick={() => setAvatarOpen(!avatarOpen)}>
          <BotAvatar bot={{ id, avatar, avatarColor, avatarVariant }} size={48} />
        </button>
        </div>
        {avatarOpen && <AvatarPicker
          id={id}
          value={avatar}
          color={avatarColor}
          variant={avatarVariant}
          onVariantChange={setAvatarVariant}
          onChange={setAvatar}
          onColorChange={setAvatarColor}
          disabled={disabled}
          t={t}
        />}
        {!creating && intro}
        <label className={styles.field} data-bot-role-field="">
          <span>{t('editor.persona')}{creating && <span className={styles.optional}> · {t('editor.optional')}</span>}</span>
          <textarea
            rows={creating ? 3 : 4}
            placeholder={creating ? t('editor.roleExample') : undefined}
            value={persona}
            onChange={(event) => setPersona(event.target.value)}
            disabled={disabled}
            aria-invalid={Boolean(errors.persona)}
            aria-describedby={[`${uid}-persona-hint`, ...(errors.persona ? [`${uid}-persona-error`] : [])].join(' ')}
          />
        </label>
        <p id={`${uid}-persona-hint`} className={styles.hint}>{t(creating ? 'editor.roleHint' : 'editor.personaHint')}</p>
        {creating && <div className={styles.createOptions}>
          <fieldset className={styles.defaults} aria-label={t('editor.defaults')}>
            <button type="button" aria-controls={`${uid}-model`} title={modelLabel} onClick={() => configure('model')}>{modelLabel}</button>
            <button type="button" aria-controls={`${uid}-cwd`} title={defaultCwd.trim() || undefined} onClick={() => configure('cwd')}>{folderLabel}</button>
            <button type="button" aria-controls={`${uid}-memory`} onClick={() => configure('memory')}>{memoryLabel}</button>
          </fieldset>
          <button type="button" aria-expanded={expanded} aria-controls={`${uid}-advanced`} onClick={() => setExpanded(!expanded)}>
            {t('editor.advanced')}
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m3 6 5 5 5-5" /></svg>
          </button>
        </div>}
        <div id={`${uid}-advanced`} className={styles.advancedFields} hidden={creating && !expanded} data-creation-config="">
        {creating && intro}
        <details data-bot-persona-settings=""><summary>{t('detail.personaSettings')}</summary>
        <label className={styles.field}>
          {t('editor.template')}
          <select
            value={template}
            onChange={(event) => setTemplate(event.target.value as 'standard' | 'minimal')}
            disabled={disabled}
          >
            <option value="standard">{t('editor.templateStandard')}</option>
            <option value="minimal">{t('editor.templateMinimal')}</option>
          </select>
        </label>
        <label className={styles.field}>
          {t('manage.personaSuffix')}
          <textarea rows={3} value={suffix} disabled={disabled} onChange={(e) => setSuffix(e.target.value)} />
        </label>
        <label className={styles.checkboxField}>
          <input
            type="checkbox"
            checked={complete}
            disabled={disabled}
            onChange={(e) => setComplete(e.target.checked)}
          />
          {t('manage.personaComplete')}
        </label>
        </details>
        <BotModelSettings uid={uid} showSummary={!creating} draft={currentDraft} models={models} error={errors.model} t={t}
          customModelMode={customModelMode} setCustomModelMode={setCustomModelMode}
          onChange={patch => {
            if (patch.modelEnabled !== undefined) setModelEnabled(patch.modelEnabled);
            if (patch.provider !== undefined) setProvider(patch.provider);
            if (patch.modelId !== undefined) setModelId(patch.modelId);
            if (patch.reasoning !== undefined) setReasoning(patch.reasoning);
          }} />
        <details id={`${uid}-cwd`} data-bot-directory-settings="">
          <summary>{t('editor.folderSettings')}{!creating && <span>{folderLabel}</span>}</summary>
        <section data-bot-default-cwd="" className={styles.cwdSection} aria-label={t('editor.defaultCwd')}>
          <p className={styles.hint}>{t('editor.cwdHint')}</p>
          <label className={styles.field}>
            {t('editor.defaultCwd')}
            <input
              value={defaultCwd}
              data-config-field="cwd"
              disabled={disabled}
              placeholder={home ?? t('editor.cwdPlaceholder')}
              onChange={(event) => setDefaultCwd(event.target.value)}
              aria-invalid={Boolean(errors.defaultCwd)}
              aria-describedby={`${uid}-cwd-hint${errors.defaultCwd ? ` ${uid}-defaultCwd-error` : ''}`}
            />
          </label>
          {defaultCwd.trim() && (
            <p className={styles.hint} data-effective-cwd="">
              {t('editor.cwdEffective', { path: defaultCwd.trim() })}
            </p>
          )}
          <p className={styles.hint} data-bot-home="" data-effective-cwd={defaultCwd.trim() ? undefined : ''}>
            {t(defaultCwd.trim() ? 'editor.cwdHome' : 'editor.cwdDefault', {
              path:
                home ??
                t(editing ? (homeFailed ? 'editor.cwdUnavailable' : 'editor.cwdLoading') : 'editor.cwdAfterSave'),
            })}
          </p>
          <div className={styles.actions}>
            {onPickDirectory && (
              <button
                type="button"
                className={styles.button}
                disabled={disabled}
                onClick={() => {
                  void chooseDirectory('cwd');
                }}
              >
                {t('editor.cwdChoose')}
              </button>
            )}
            <button
              type="button"
              className={styles.button}
              disabled={disabled || !defaultCwd}
              onClick={() => {
                setDefaultCwd('');
                setPickFailed(undefined);
              }}
            >
              {t('editor.cwdReset')}
            </button>
          </div>
          {homeFailed && (
            <p className={styles.error} role="alert">
              {t('editor.cwdHomeError')}{' '}
              <button
                type="button"
                className={styles.button}
                disabled={disabled}
                onClick={() => setHomeAttempt((value) => value + 1)}
              >
                {t('actions.retry')}
              </button>
            </p>
          )}
          {pickFailed === 'cwd' && (
            <p className={styles.error} role="alert">
              {t('editor.cwdPickError')}
            </p>
          )}
          <p className={styles.hint} id={`${uid}-cwd-hint`}>
            {t('editor.cwdPermissions')}
          </p>
        </section>
        </details>
        <details id={`${uid}-memory`} data-bot-memory-tools-settings="">
          <summary>{t('detail.memoryAndTools')}{!creating && <span>{memoryLabel}</span>}</summary>
        <div className={styles.formRow}>
          <label className={styles.checkboxField}>
            <input
              type="checkbox"
              data-config-field="memory"
              checked={memory}
              onChange={(event) => setMemory(event.target.checked)}
              disabled={disabled}
            />
            {t('editor.memory')}
          </label>
          <label className={styles.field}>
            {t('editor.injectLimit')}
            <input
              type="number"
              min={0}
              step={1}
              value={injectLimit}
              disabled={disabled}
              onChange={(event) => setInjectLimit(event.target.value)}
              aria-invalid={Boolean(errors.memory)}
              aria-describedby={`${uid}-memory-hint${errors.memory ? ` ${uid}-memory-error` : ''}`}
            />
            <span className={styles.hint} id={`${uid}-memory-hint`}>
              {t('editor.injectHint')}
            </span>
          </label>
        </div>
        {!memory && <p className={styles.notice}>{t('memory.disabled')}</p>}
        {memory && complete && <p className={styles.notice}>{t('memory.complete')}</p>}
        </details>
        <details data-bot-tools-settings="">
          <summary>{t('editor.skillsAndTools')}</summary>
        <label className={styles.field}>
          {t('manage.skillDirs')}
          <textarea rows={3} value={extraDirs} disabled={disabled} onChange={(e) => setExtraDirs(e.target.value)} />
        </label>
        <p className={styles.hint}>{t('manage.skillHint')}</p>
        {onPickDirectory && <button type="button" className={styles.button} disabled={disabled}
          onClick={() => void chooseDirectory('skills')}>{t('capabilities.chooseDirectory')}</button>}
        {pickFailed === 'skills' && <p className={styles.error} role="alert">{t('editor.cwdPickError')}</p>}
        <label className={styles.field}>
          {t('editor.hiddenTools')}
          <textarea
            rows={3}
            value={deny}
            onChange={(event) => setDeny(event.target.value)}
            disabled={disabled}
            aria-describedby={`${uid}-tools-hint`}
          />
          <span className={styles.hint} id={`${uid}-tools-hint`}>
            {t('editor.hiddenToolsHint')}
          </span>
        </label>
        </details>
        </div>
      </div>
      </fieldset>
      {creating && !creationSaved && !creationUnknown && (
        <p role="note" className={`${styles.hint} ${styles.dialogNotice}`}>
          {t('onboarding.createNotice')}
        </p>
      )}
      {paused && <p role="alert" className={styles.error} data-restart-required="">{t('errors.restartRequired')}</p>}
      <footer className={styles.dialogFooter}>
        {embedded ? (
          <button type="button" className={styles.button} onClick={() => resetDraft()} disabled={disabled || !dirty || replaced}>
            {t('editor.reset')}
          </button>
        ) : (
          <button type="button" className={styles.button} onClick={onCancel} disabled={disabled}>
            {t('actions.cancel')}
          </button>
        )}
        {creating && onCreateOnly && !creationSaved && !creationUnknown && <button type="button" className={styles.button}
          disabled={disabled || paused} onClick={() => void submit(true)}>{t('chat.createOnly')}</button>}
        <button type="submit" className={styles.primaryButton} disabled={disabled || paused || replaced || conflicted}>
          {disabled ? t('editor.saving') : editing ? t('editor.save') : creationUnknown ? t('chat.checkCreation') : text(creationSaved ? 'chat.openChat' : 'chat.createAndChat')}
        </button>
      </footer>
    </form>
  );
  if (embedded) return form;
  return (
    <Modal title={title} className={creating ? styles.createDialog : undefined} description={editing ? t('bots.newSessionsNotice') : undefined}
      titleAction={creating && onOpenTown && !creationSaved && !creationUnknown ? { onClick: onOpenTown, label: t('editor.fromTown') } : undefined}
      busy={disabled} onClose={onCancel} t={t}>
      {editing && memoryPanel && (
        <div className={styles.tabs}>
          <SegmentedTabs
            label={t('editor.details')}
            value={tab}
            onChange={(next) => {
              if (!disabled) setTab(next);
            }}
            items={[
              { value: 'settings', label: t('editor.settings'), id: `${uid}-settings-tab`, panelId: `${uid}-settings-panel` },
              { value: 'memory', label: t('memory.title'), id: `${uid}-memory-tab`, panelId: `${uid}-memory-panel` },
            ]}
          />
        </div>
      )}
      {tab === 'memory' && (
        <div id={`${uid}-memory-panel`} role="tabpanel" aria-labelledby={`${uid}-memory-tab`}>
          {memoryPanel}
        </div>
      )}
      {memoryPanel ? (
        <div
          id={`${uid}-settings-panel`}
          hidden={tab !== 'settings'}
          role="tabpanel"
          aria-labelledby={`${uid}-settings-tab`}
        >
          {form}
        </div>
      ) : (
        form
      )}
    </Modal>
  );
}
