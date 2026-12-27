import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import type { GroupMember, GroupRecord, GroupSummary } from '../../shared/groups.js';
import type { AvatarColor, BotRecord, WhaleVariant } from '../../shared/schema.js';
import { BUILT_IN_TOWN_BOTS, BUILT_IN_TOWN_GROUPS, TOWN_DISTRICT_LIST } from '../../shared/town-catalog.js';
import { townBundleSchema, type TownBotCard, type TownDistrict, type TownGroupCard, type TownReadiness } from '../../shared/town.js';
import { avatarColors, BotAvatar } from '../components/BotAvatar.js';
import { BrandMark } from '../components/BrandMark.js';
import { GroupAvatar } from '../components/GroupAvatar.js';
import { Modal } from '../components/Modal.js';
import { WhaleGlyph } from '../components/WhaleGlyph.js';
import dialogStyles from '../styles/bots.module.css';
import styles from '../styles/town.module.css';
import townCss from '../styles/town.module.css?inline';
import type { TownActions } from '../town-state.js';
import { useStyleSheet } from '../use-style-sheet.js';
import { TownGroupModal } from './TownGroupModal.js';
import { TownInstallModal } from './TownInstallModal.js';

const DISTRICT_GLYPHS: Record<Exclude<TownDistrict, 'team'>, { variant: WhaleVariant; color: AvatarColor }> = {
  base: { variant: 'classic', color: 'indigo' },
  compute: { variant: 'spout', color: 'cyan' },
  office: { variant: 'hat', color: '--dsw-alias-state-business-primary' },
  creator: { variant: 'spout', color: 'purple' },
  life: { variant: 'baby', color: '--dsw-alias-state-success-primary' },
  ecom: { variant: 'hat', color: 'orange' },
  design: { variant: 'spout', color: 'rose' },
  finance: { variant: 'glasses', color: '--dsw-alias-state-warn-label' },
  coding: { variant: 'glasses', color: 'teal' },
};

type KindFilter = 'all' | 'groups' | 'bots' | 'mine';

function sanitizeTownSlug(id: string): string {
  return id.replace(/[^A-Za-z0-9_-]/gu, '-').slice(0, 48) || 'item';
}

function customBotCardId(botId: string): string {
  return `custom-bot-${sanitizeTownSlug(botId)}`;
}

function customGroupCardId(groupId: string): string {
  return `custom-group-${sanitizeTownSlug(groupId)}`;
}

/** Lit only by explicit provenance: a town card id, a built-in role, or this Bot's own My Town card.
 * A user Bot that merely shares the suggested ID is not treated as an installed card. */
function matchInstalledBot(card: TownBotCard, bots: readonly BotRecord[]): BotRecord | undefined {
  return (
    bots.find((bot) => bot.townCardId === card.id) ??
    (card.builtinRole ? bots.find((bot) => bot.builtinRole === card.builtinRole) : undefined) ??
    bots.find((bot) => customBotCardId(bot.id) === card.id)
  );
}

interface ImportPreview {
  bots: TownBotCard[];
  groups: TownGroupCard[];
  fresh: string[];
  overwrite: string[];
  skipped: number;
}

function matchInstalledGroup(card: TownGroupCard, groups: readonly GroupSummary[]): GroupSummary | undefined {
  return groups.find(
    (row) =>
      !row.group.archived &&
      !row.group.supergroup &&
      (row.group.townCardId === card.id || customGroupCardId(row.group.id) === card.id),
  );
}

function syntheticGroupAvatarProps(card: TownGroupCard, language: 'zh' | 'en') {
  const createdAt = 1;
  const members: GroupMember[] = card.roles.slice(0, 4).map((slot, index) => ({
    id: slot.id,
    group: { groupId: card.id, groupCreatedAt: createdAt },
    bot: { botId: slot.preferredBotId, botCreatedAt: createdAt },
    order: index,
    joinedAt: createdAt,
    enabled: true,
  }));
  const bots: BotRecord[] = card.roles.slice(0, 4).map((slot) => ({
    id: slot.preferredBotId,
    createdAt,
    updatedAt: createdAt,
    schemaVersion: 1,
    name: slot.role[language],
    description: slot.role[language],
    template: slot.template,
    avatarColor: slot.avatarColor,
    avatarVariant: slot.avatarVariant,
    persona: { prefix: slot.role[language] },
    skills: { extraDirs: [] },
    mcpServers: [],
    channels: [],
    tools: { deny: [] },
    memory: { enabled: false, injectLimit: 0 },
  }));
  return { members, bots };
}

export function TownPage({
  bots,
  groups,
  town,
  onOpenBotChat,
  onOpenGroup,
  onNotice,
  t,
}: {
  bots: readonly BotRecord[];
  groups: readonly GroupSummary[];
  town?: TownActions;
  onOpenBotChat(bot: BotRecord): void;
  onOpenGroup(group: GroupRecord): void;
  onNotice?(message: string, error?: boolean): void;
} & PropsLocale<'dsh-bot'>) {
  useStyleSheet('town', townCss);

  const customCatalog = useSyncExternalStore(
    town?.catalog.subscribe ?? (() => () => {}),
    town?.catalog.getSnapshot ?? (() => ({ bots: [], groups: [], loading: false, loaded: true, pollIntervalMs: 5000 })),
  );

  const language: 'zh' | 'en' = t('activity.locale').startsWith('zh') ? 'zh' : 'en';

  const [stripExpanded, setStripExpanded] = useState(true);
  const [kind, setKind] = useState<KindFilter>('all');
  const [district, setDistrict] = useState<TownDistrict | 'all'>('all');
  const [readiness, setReadiness] = useState<TownReadiness | 'all'>('all');
  const [starterOnly, setStarterOnly] = useState(false);
  const [browseAll, setBrowseAll] = useState(false);
  const [search, setSearch] = useState('');
  const [installingBot, setInstallingBot] = useState<TownBotCard>();
  const [assemblingGroup, setAssemblingGroup] = useState<TownGroupCard>();
  const [importPreview, setImportPreview] = useState<ImportPreview>();
  const [removing, setRemoving] = useState<{ id: string; name: string }>();
  const [dialogBusy, setDialogBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const allBots = useMemo(() => [...BUILT_IN_TOWN_BOTS, ...customCatalog.bots], [customCatalog.bots]);
  const allGroups = useMemo(() => [...BUILT_IN_TOWN_GROUPS, ...customCatalog.groups], [customCatalog.groups]);
  const totalCount = allBots.length + allGroups.length;
  const customBotIds = useMemo(() => new Set(customCatalog.bots.map((b) => b.id)), [customCatalog.bots]);
  const customGroupIds = useMemo(() => new Set(customCatalog.groups.map((g) => g.id)), [customCatalog.groups]);

  const { districtStats, mineCatalogBots, mineCatalogGroups, unmatchedLocalBots, unmatchedLocalGroups } = useMemo(() => {
    let totalLit = 0;
    const map = new Map<TownDistrict, { total: number; lit: number }>();
    for (const d of TOWN_DISTRICT_LIST) map.set(d, { total: 0, lit: 0 });
    const myGroups: TownGroupCard[] = [];
    const myBots: TownBotCard[] = [];
    const claimedGroups = new Set<string>();
    const claimedBots = new Set<string>();

    for (const card of allGroups) {
      const row = map.get('team') ?? { total: 0, lit: 0 };
      map.set('team', row);
      row.total += 1;
      const installed = matchInstalledGroup(card, groups);
      if (installed) {
        row.lit += 1;
        totalLit += 1;
        claimedGroups.add(`${installed.group.id}:${installed.group.createdAt}`);
      }
      if (customGroupIds.has(card.id) || installed) myGroups.push(card);
    }

    for (const card of allBots) {
      const row = map.get(card.district) ?? { total: 0, lit: 0 };
      map.set(card.district, row);
      row.total += 1;
      const installed = matchInstalledBot(card, bots);
      if (installed) {
        row.lit += 1;
        totalLit += 1;
        claimedBots.add(`${installed.id}:${installed.createdAt}`);
      }
      if (customBotIds.has(card.id) || installed) myBots.push(card);
    }

    const extraGroups = groups.filter(
      (row) => !row.group.archived && !row.group.supergroup && !claimedGroups.has(`${row.group.id}:${row.group.createdAt}`),
    );
    const extraBots = bots.filter((bot) => !claimedBots.has(`${bot.id}:${bot.createdAt}`));

    return {
      districtStats: { totalLit, map },
      mineCatalogGroups: myGroups,
      mineCatalogBots: myBots,
      unmatchedLocalGroups: extraGroups,
      unmatchedLocalBots: extraBots,
    };
  }, [allBots, allGroups, bots, groups, customBotIds, customGroupIds]);

  const mineCount =
    mineCatalogGroups.length + unmatchedLocalGroups.length + mineCatalogBots.length + unmatchedLocalBots.length;

  const query = search.trim().toLowerCase();

  const visibleGroups = useMemo(() => {
    if (kind === 'bots') return [];
    const pool = kind === 'mine' ? mineCatalogGroups : allGroups;
    return pool.filter((card) => {
      if (district !== 'all' && card.district !== district) return false;
      if (readiness !== 'all' && card.readiness !== readiness) return false;
      if (starterOnly && !card.featured) return false;
      if (!query) return true;
      return `${card.id} ${card.name.zh} ${card.name.en} ${card.oneLiner.zh} ${card.oneLiner.en}`
        .toLowerCase()
        .includes(query);
    });
  }, [kind, mineCatalogGroups, allGroups, district, readiness, starterOnly, query]);

  const visibleBots = useMemo(() => {
    if (kind === 'groups' || district === 'team') return [];
    const pool = kind === 'mine' ? mineCatalogBots : allBots;
    return pool.filter((card) => {
      if (district !== 'all' && card.district !== district) return false;
      if (readiness !== 'all' && card.readiness !== readiness) return false;
      if (starterOnly && !card.starter) return false;
      if (!query) return true;
      return `${card.id} ${card.suggestedBotId} ${card.name.zh} ${card.name.en} ${card.oneLiner.zh} ${card.oneLiner.en}`
        .toLowerCase()
        .includes(query);
    });
  }, [kind, district, mineCatalogBots, allBots, readiness, starterOnly, query]);

  const visibleLocalGroups = useMemo(() => {
    if (kind !== 'mine') return [];
    if (district !== 'all' && district !== 'team') return [];
    if (readiness !== 'all' && readiness !== 'ready') return [];
    if (starterOnly) return [];
    if (!query) return unmatchedLocalGroups;
    return unmatchedLocalGroups.filter((row) =>
      `${row.group.id} ${row.group.name} ${row.group.playbook ?? ''}`.toLowerCase().includes(query),
    );
  }, [kind, district, readiness, starterOnly, query, unmatchedLocalGroups]);

  const visibleLocalBots = useMemo(() => {
    if (kind !== 'mine' || district === 'team') return [];
    if (readiness !== 'all' && readiness !== 'ready') return [];
    if (starterOnly) return [];
    return unmatchedLocalBots.filter((bot) => {
      if (district !== 'all' && !(bot.builtinRole && district === 'base') && !(!bot.builtinRole && district === 'office')) {
        return false;
      }
      if (!query) return true;
      return `${bot.id} ${bot.name} ${bot.description}`.toLowerCase().includes(query);
    });
  }, [kind, district, readiness, starterOnly, query, unmatchedLocalBots]);

  const customCount = customCatalog.bots.length + customCatalog.groups.length;
  // A first visit stays small. Every filter, including search, still covers the full catalog.
  const suggest = !browseAll && !query && kind === 'all' && readiness === 'all' && district === 'all' && !starterOnly &&
    !customCount && !bots.some(bot => bot.townCardId) && !groups.some(item => item.group.townCardId);
  const shownGroups = suggest ? visibleGroups.filter(card => card.featured && card.readiness === 'ready').slice(0, 2) : visibleGroups;
  const shownBots = suggest ? visibleBots.filter(card => card.starter && card.readiness === 'ready').slice(0, 4) : visibleBots;

  const handleExport = async () => {
    if (!town) return;
    // Built-in cards ship with every install; only My Town custom cards are worth sharing.
    if (customCount === 0) {
      onNotice?.(t('town.exportEmpty'));
      return;
    }
    try {
      const bundle = await town.exportBundle();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'dsh-bot-town.json';
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      onNotice?.(t('town.errorGeneric'), true);
    }
  };

  const captureBotTemplate = async (bot: BotRecord) => {
    if (!town) return;
    try {
      await town.captureBot({ bot: { botId: bot.id, botCreatedAt: bot.createdAt } });
      onNotice?.(t('town.savedNotice'));
    } catch {
      onNotice?.(t('town.errorGeneric'), true);
    }
  };

  const captureGroupTemplate = async (group: GroupRecord) => {
    if (!town) return;
    try {
      await town.captureGroup({ group: { groupId: group.id, groupCreatedAt: group.createdAt } });
      onNotice?.(t('town.savedNotice'));
    } catch {
      onNotice?.(t('town.errorGeneric'), true);
    }
  };

  const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !town) return;
    let raw: unknown;
    try {
      raw = JSON.parse(await file.text());
    } catch {
      onNotice?.(t('town.importInvalidFile'), true);
      return;
    }
    const parsed = townBundleSchema.safeParse(raw);
    if (!parsed.success) {
      const secret = parsed.error.issues.some((issue) => issue.message.startsWith('Credential-like'));
      onNotice?.(t(secret ? 'town.importSecret' : 'town.importInvalidFile'), true);
      return;
    }
    const builtIn = (id: string) => BUILT_IN_TOWN_BOTS.some((card) => card.id === id) || BUILT_IN_TOWN_GROUPS.some((card) => card.id === id);
    const bundleBots = parsed.data.bots.filter((card) => !builtIn(card.id));
    const bundleGroups = parsed.data.groups.filter((card) => !builtIn(card.id));
    const skipped = parsed.data.bots.length + parsed.data.groups.length - bundleBots.length - bundleGroups.length;
    if (!bundleBots.length && !bundleGroups.length) {
      onNotice?.(t('town.importOnlyBuiltIn', { skipped }));
      return;
    }
    const label = (card: TownBotCard | TownGroupCard) => card.name[language];
    const fresh: string[] = [];
    const overwrite: string[] = [];
    for (const card of bundleBots) (customBotIds.has(card.id) ? overwrite : fresh).push(label(card));
    for (const card of bundleGroups) (customGroupIds.has(card.id) ? overwrite : fresh).push(label(card));
    setImportPreview({ bots: bundleBots, groups: bundleGroups, fresh, overwrite, skipped });
  };

  const confirmImport = async (includeOverwrites: boolean) => {
    if (!town || !importPreview) return;
    const keep = <T extends { id: string }>(cards: T[], existing: Set<string>) =>
      includeOverwrites ? cards : cards.filter((card) => !existing.has(card.id));
    const bots = keep(importPreview.bots, customBotIds);
    const groups = keep(importPreview.groups, customGroupIds);
    if (!bots.length && !groups.length) {
      setImportPreview(undefined);
      return;
    }
    setDialogBusy(true);
    try {
      await town.importBundle({ format: 'dsh-bot-town', version: 1, bots, groups });
      setImportPreview(undefined);
      setKind('mine');
      setDistrict('all');
      onNotice?.(t('town.importDoneCount', { count: bots.length + groups.length, skipped: importPreview.skipped }));
    } catch {
      onNotice?.(t('town.importFailed'), true);
    } finally {
      setDialogBusy(false);
    }
  };

  const confirmRemove = async () => {
    if (!town || !removing) return;
    setDialogBusy(true);
    try {
      await town.removeCustom(removing.id);
      setRemoving(undefined);
      onNotice?.(t('town.removeDone'));
    } catch {
      onNotice?.(t('town.removeFailed'), true);
    } finally {
      setDialogBusy(false);
    }
  };

  const isCustomCard = (id: string) => customBotIds.has(id) || customGroupIds.has(id);

  return (
    <section className={styles.town} data-town-page="">
      <div className={styles.banner}>
        <div className={styles.bannerText}>
          <div className={styles.bannerTitleRow}>
            <BrandMark size={24} />
            <h2 className={styles.bannerTitle}>{t('town.title')}</h2>
            <span className={styles.progressPill} data-town-lit-count="">
              {t('town.litProgress', { lit: districtStats.totalLit, total: totalCount })}
            </span>
          </div>
          <p className={styles.bannerSubtitle}>{t('town.subtitle')}</p>
        </div>

        <div className={styles.bannerMeta}>
          <Button
            variant="ghost"
            size="sm"
            data-town-strip-toggle=""
            onClick={() => setStripExpanded((value) => !value)}
          >
            {t(stripExpanded ? 'town.stripToggleHide' : 'town.stripToggleShow')}
          </Button>
          {town && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className={styles.hiddenInput}
                data-town-import-input=""
                onChange={(event) => void handleImportFile(event)}
              />
              <Button variant="ghost" size="sm" onClick={() => fileInputRef.current?.click()}>
                {t('town.importJson')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                data-town-export=""
                disabled={customCount === 0}
                title={customCount === 0 ? t('town.exportEmpty') : undefined}
                onClick={() => void handleExport()}
              >
                {t('town.exportJson')}
              </Button>
            </>
          )}
        </div>
      </div>

      {stripExpanded && (
        <div className={styles.strip} data-town-whale-strip="">
          {TOWN_DISTRICT_LIST.map((item) => {
            const stat = districtStats.map.get(item) ?? { total: 0, lit: 0 };
            const active = district === item;
            const iconStyle =
              item === 'team' ? { display: 'inline-flex' } : { color: avatarColors[DISTRICT_GLYPHS[item].color].color, display: 'inline-flex' };
            return (
              <button
                key={item}
                type="button"
                data-town-district={item}
                aria-pressed={active}
                className={`${styles.districtTile} ${active ? styles.districtTileActive : ''}`}
                onClick={() => {
                  setDistrict((current) => (current === item ? 'all' : item));
                  if (item === 'team') setKind((k) => (k === 'bots' ? 'all' : k));
                }}
              >
                <span style={iconStyle}>
                  {item === 'team' ? (
                    <BrandMark size={22} />
                  ) : (
                    <WhaleGlyph size={22} variant={DISTRICT_GLYPHS[item].variant} />
                  )}
                </span>
                <span className={styles.districtInfo}>
                  <span className={styles.districtName}>{t(`town.district.${item}`)}</span>
                  <span className={styles.districtCount}>
                    {stat.lit}/{stat.total}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className={styles.toolbar}>
        <nav className={styles.kindTabs} aria-label={t('town.title')}>
          {([
            ['all', t('town.kindAll', { count: totalCount })],
            ['groups', t('town.kindGroups', { count: allGroups.length })],
            ['bots', t('town.kindBots', { count: allBots.length })],
            ['mine', t('town.kindMine', { count: mineCount })],
          ] as const).map(([value, label]) => (
            <button
              key={value}
              type="button"
              data-town-kind={value}
              className={`${styles.tabButton} ${kind === value ? styles.tabButtonActive : ''}`}
              aria-pressed={kind === value}
              onClick={() => {
                setKind(value);
                if (value === 'all') setBrowseAll(true);
                if (value === 'bots' && district === 'team') setDistrict('all');
              }}
            >
              {label}
            </button>
          ))}
        </nav>

        <div className={styles.filters}>
          <input
            type="search"
            className={styles.searchInput}
            data-town-search=""
            value={search}
            placeholder={t('town.searchPlaceholder')}
            aria-label={t('town.searchPlaceholder')}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          <select
            className={styles.selectInput}
            data-town-readiness=""
            value={readiness}
            aria-label={t('town.readinessAll')}
            onChange={(event) => setReadiness(event.currentTarget.value as TownReadiness | 'all')}
          >
            <option value="all">{t('town.readinessAll')}</option>
            <option value="ready">{t('town.readiness.ready')}</option>
            <option value="schedule">{t('town.readiness.schedule')}</option>
            <option value="integration">{t('town.readiness.integration')}</option>
          </select>
          <select
            className={styles.selectInput}
            value={district}
            aria-label={t('town.district.all')}
            onChange={(event) => setDistrict(event.currentTarget.value as TownDistrict | 'all')}
          >
            <option value="all">{t('town.district.all')}</option>
            {TOWN_DISTRICT_LIST.map((item) => (
              <option key={item} value={item}>
                {t(`town.district.${item}`)}
              </option>
            ))}
          </select>
          <label className={styles.starterToggle}>
            <input
              type="checkbox"
              data-town-starter-filter=""
              checked={starterOnly}
              onChange={(event) => setStarterOnly(event.currentTarget.checked)}
            />
            <span>{t('town.starterOnly')}</span>
          </label>
        </div>
      </div>

      {suggest && <div className={styles.starterHeader} data-town-suggestions="">
        <strong>{t('town.starterHeading')}</strong>
        <Button variant="ghost" size="sm" data-town-browse-all="" onClick={() => setBrowseAll(true)}>
          {t('town.browseAll', { count: visibleGroups.length + visibleBots.length })}
        </Button>
      </div>}
      {visibleGroups.length === 0 && visibleLocalGroups.length === 0 && visibleBots.length === 0 && visibleLocalBots.length === 0 ? (
        <div className={styles.emptyState}>{t(kind === 'mine' ? 'town.emptyMine' : 'town.emptySearch')}</div>
      ) : (
        <div className={styles.grid}>
          {shownGroups.map((card) => {
            const installed = matchInstalledGroup(card, groups);
            const synthetic = syntheticGroupAvatarProps(card, language);
            const installedMembers = installed
              ? installed.members.filter((m) => m.removedAt === undefined).sort((a, b) => a.order - b.order)
              : [];
            const avatarProps =
              installedMembers.length > 0 &&
              installedMembers.every((m) => bots.some((b) => b.id === m.bot.botId && b.createdAt === m.bot.botCreatedAt))
                ? { members: installedMembers, bots: [...bots] }
                : synthetic;
            const custom = isCustomCard(card.id);
            const canCapture =
              Boolean(installed && !custom && town && !customGroupIds.has(customGroupCardId(installed.group.id)));
            return (
              <article
                key={card.id}
                data-town-card={card.id}
                className={`${styles.card} ${styles.cardGroup} ${installed ? styles.cardLit : ''}`}
              >
                <div className={styles.cardHead}>
                  <GroupAvatar size={40} {...avatarProps} />
                  <div className={styles.cardTitleBlock}>
                    <div className={styles.cardTitleRow}>
                      <span className={styles.cardId}>{card.id}</span>
                      <h3 className={styles.cardName}>{card.name[language]}</h3>
                    </div>
                    <div className={styles.badges}>
                      <span className={styles.badge}>{t('town.membersCount', { count: card.roles.length })}</span>
                      <span className={styles.badge}>{t(`town.readiness.${card.readiness}`)}</span>
                      {installed && <span className={`${styles.badge} ${styles.badgeLit}`}>{t('town.installedBadge')}</span>}
                      {custom && <span className={styles.badge}>{t('town.customBadge')}</span>}
                    </div>
                  </div>
                </div>
                <p className={styles.oneLiner}>{card.oneLiner[language]}</p>
                <div className={styles.cardFooter}>
                  <div className={styles.cardActions}>
                    {installed ? (
                      <>
                        <Button variant="primary" size="sm" onClick={() => onOpenGroup(installed.group)}>
                          {t('town.openGroup')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={!town}
                          data-town-action={card.id}
                          onClick={() => setAssemblingGroup(card)}
                        >
                          {t('town.previewGroup')}
                        </Button>
                      </>
                    ) : (
                      <Button
                        variant="primary"
                        size="sm"
                        disabled={!town}
                        data-town-action={card.id}
                        onClick={() => setAssemblingGroup(card)}
                      >
                        {t('town.previewGroup')}
                      </Button>
                    )}
                    {canCapture && installed && (
                      <Button
                        variant="ghost"
                        size="sm"
                        data-town-capture-group={installed.group.id}
                        onClick={() => void captureGroupTemplate(installed.group)}
                      >
                        {t('town.saveTemplateShort')}
                      </Button>
                    )}
                    {custom && town && (
                      <Button
                        variant="ghost"
                        size="sm"
                        data-town-remove={card.id}
                        onClick={() => setRemoving({ id: card.id, name: card.name[language] })}
                      >
                        {t('actions.delete')}
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}

          {visibleLocalGroups.map((row) => {
            const activeMembers = row.members.filter((m) => m.removedAt === undefined).sort((a, b) => a.order - b.order);
            return (
              <article
                key={`${row.group.id}:${row.group.createdAt}`}
                data-town-local-group={row.group.id}
                className={`${styles.card} ${styles.cardGroup} ${styles.cardLit}`}
              >
                <div className={styles.cardHead}>
                  <GroupAvatar size={40} members={activeMembers} bots={[...bots]} />
                  <div className={styles.cardTitleBlock}>
                    <div className={styles.cardTitleRow}>
                      <h3 className={styles.cardName}>{row.group.name}</h3>
                    </div>
                    <div className={styles.badges}>
                      <span className={styles.badge}>{t('town.membersCount', { count: activeMembers.length })}</span>
                      <span className={styles.badge}>{t('town.localBadge')}</span>
                      <span className={`${styles.badge} ${styles.badgeLit}`}>{t('town.installedBadge')}</span>
                    </div>
                  </div>
                </div>
                <p className={styles.oneLiner}>
                  {row.group.playbook?.slice(0, 120) || t('navigation.memberCount', { count: activeMembers.length })}
                </p>
                <div className={styles.cardFooter}>
                  <div className={styles.cardActions}>
                    <Button
                      variant="primary"
                      size="sm"
                      data-town-open-local-group={row.group.id}
                      onClick={() => onOpenGroup(row.group)}
                    >
                      {t('town.openGroup')}
                    </Button>
                    {town && activeMembers.length >= 2 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        data-town-capture-group={row.group.id}
                        onClick={() => void captureGroupTemplate(row.group)}
                      >
                        {t('town.saveTemplateShort')}
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}

          {shownBots.map((card) => {
            const installed = matchInstalledBot(card, bots);
            const custom = isCustomCard(card.id);
            const canCapture =
              Boolean(installed && !custom && town && !customBotIds.has(customBotCardId(installed.id)));
            return (
              <article
                key={card.id}
                data-town-card={card.id}
                className={`${styles.card} ${installed ? styles.cardLit : ''}`}
              >
                <div className={styles.cardHead}>
                  <BotAvatar
                    bot={{
                      id: card.suggestedBotId,
                      avatarColor: card.avatarColor,
                      avatarVariant: card.avatarVariant,
                    }}
                    size={40}
                  />
                  <div className={styles.cardTitleBlock}>
                    <div className={styles.cardTitleRow}>
                      <span className={styles.cardId}>{card.id}</span>
                      <h3 className={styles.cardName}>{card.name[language]}</h3>
                    </div>
                    <div className={styles.badges}>
                      <span className={styles.badge}>{t(`town.district.${card.district}`)}</span>
                      <span className={`${styles.badge} ${card.readiness === 'integration' ? styles.badgeWarn : ''}`}>
                        {t(`town.readiness.${card.readiness}`)}
                      </span>
                      {installed && <span className={`${styles.badge} ${styles.badgeLit}`}>{t('town.installedBadge')}</span>}
                      {language === 'en' && card.promptLanguage === 'zh' && <span className={styles.badge}>{t('town.zhOnlyBadge')}</span>}
                      {custom && <span className={styles.badge}>{t('town.customBadge')}</span>}
                    </div>
                  </div>
                </div>
                <p className={styles.oneLiner}>{card.oneLiner[language]}</p>
                <div className={styles.cardFooter}>
                  <div className={styles.cardActions}>
                    {installed ? (
                      <>
                        <Button variant="primary" size="sm" data-town-open={card.id} onClick={() => onOpenBotChat(installed)}>
                          {t('town.openInstalled')}
                        </Button>
                        <Button variant="ghost" size="sm" disabled={!town} data-town-action={card.id} onClick={() => setInstallingBot(card)}>
                          {t('town.previewCopy')}
                        </Button>
                        {canCapture && (
                          <Button
                            variant="ghost"
                            size="sm"
                            data-town-capture-bot={installed.id}
                            onClick={() => void captureBotTemplate(installed)}
                          >
                            {t('town.saveTemplateShort')}
                          </Button>
                        )}
                      </>
                    ) : (
                      <Button variant="primary" size="sm" disabled={!town} data-town-action={card.id} onClick={() => setInstallingBot(card)}>
                        {t('town.previewBot')}
                      </Button>
                    )}
                    {custom && town && (
                      <Button
                        variant="ghost"
                        size="sm"
                        data-town-remove={card.id}
                        onClick={() => setRemoving({ id: card.id, name: card.name[language] })}
                      >
                        {t('actions.delete')}
                      </Button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}

          {visibleLocalBots.map((bot) => (
            <article
              key={`${bot.id}:${bot.createdAt}`}
              data-town-local-bot={bot.id}
              className={`${styles.card} ${styles.cardLit}`}
            >
              <div className={styles.cardHead}>
                <BotAvatar bot={bot} size={40} />
                <div className={styles.cardTitleBlock}>
                  <div className={styles.cardTitleRow}>
                    <span className={styles.cardId}>{bot.id}</span>
                    <h3 className={styles.cardName}>{bot.name}</h3>
                  </div>
                  <div className={styles.badges}>
                    <span className={styles.badge}>{t('town.localBadge')}</span>
                    <span className={`${styles.badge} ${styles.badgeLit}`}>{t('town.installedBadge')}</span>
                  </div>
                </div>
              </div>
              <p className={styles.oneLiner}>{bot.description.trim() || bot.persona.prefix.slice(0, 120)}</p>
              <div className={styles.cardFooter}>
                <div className={styles.cardActions}>
                  <Button
                    variant="primary"
                    size="sm"
                    data-town-open-local-bot={bot.id}
                    onClick={() => onOpenBotChat(bot)}
                  >
                    {t('town.openInstalled')}
                  </Button>
                  {town && (
                    <Button
                      variant="ghost"
                      size="sm"
                      data-town-capture-bot={bot.id}
                      onClick={() => void captureBotTemplate(bot)}
                    >
                      {t('town.saveTemplateShort')}
                    </Button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {installingBot && town && (
        <TownInstallModal
          card={installingBot}
          language={language}
          existingBots={bots}
          town={town}
          onClose={() => setInstallingBot(undefined)}
          onInstalled={(bot, openChat) => {
            setInstallingBot(undefined);
            onNotice?.(t('town.installDone', { name: bot.name }));
            if (openChat) onOpenBotChat(bot);
          }}
          t={t}
        />
      )}

      {importPreview && (
        <Modal title={t('town.importPreviewTitle')} busy={dialogBusy} onClose={() => setImportPreview(undefined)} t={t}>
          <div className={dialogStyles.editorBody} data-town-import-preview="">
            {importPreview.fresh.length > 0 && <p>{t('town.importPreviewNew', { count: importPreview.fresh.length, names: importPreview.fresh.join('、') })}</p>}
            {importPreview.overwrite.length > 0 && (
              <p data-town-import-overwrite="">{t('town.importPreviewOverwrite', { count: importPreview.overwrite.length, names: importPreview.overwrite.join('、') })}</p>
            )}
            {importPreview.skipped > 0 && <p>{t('town.importPreviewSkipped', { count: importPreview.skipped })}</p>}
          </div>
          <footer className={dialogStyles.dialogFooter}>
            <Button variant="ghost" disabled={dialogBusy} onClick={() => setImportPreview(undefined)}>{t('actions.cancel')}</Button>
            {importPreview.overwrite.length > 0 && importPreview.fresh.length > 0 && (
              <Button variant="ghost" disabled={dialogBusy} data-town-import-new-only="" onClick={() => void confirmImport(false)}>
                {t('town.importNewOnly')}
              </Button>
            )}
            <Button variant="primary" disabled={dialogBusy} data-town-import-confirm="" onClick={() => void confirmImport(true)}>
              {t(importPreview.overwrite.length ? 'town.importOverwrite' : 'town.importConfirm')}
            </Button>
          </footer>
        </Modal>
      )}

      {removing && (
        <Modal title={t('town.removeTitle')} busy={dialogBusy} onClose={() => setRemoving(undefined)} t={t}>
          <div className={dialogStyles.editorBody} data-town-remove-confirm={removing.id}>
            <p>{t('town.removeBody', { name: removing.name })}</p>
          </div>
          <footer className={dialogStyles.dialogFooter}>
            <Button variant="ghost" disabled={dialogBusy} onClick={() => setRemoving(undefined)}>{t('actions.cancel')}</Button>
            <Button variant="primary" disabled={dialogBusy} data-town-remove-submit="" onClick={() => void confirmRemove()}>
              {t('actions.delete')}
            </Button>
          </footer>
        </Modal>
      )}

      {assemblingGroup && town && (
        <TownGroupModal
          card={assemblingGroup}
          language={language}
          existingBots={bots}
          town={town}
          onClose={() => setAssemblingGroup(undefined)}
          onAssembled={(group, createdCount) => {
            setAssemblingGroup(undefined);
            onNotice?.(t('town.assembleDone', { name: group.name, created: createdCount }));
            onOpenGroup(group);
          }}
          t={t}
        />
      )}
    </section>
  );
}
