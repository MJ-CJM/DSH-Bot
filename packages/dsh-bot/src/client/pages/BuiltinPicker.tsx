import { Button } from '@deepseek-ai/dsh-client-ui-primitives';
import { useId, useState } from 'react';
import { builtinRoles, type BuiltinRole } from '../../shared/builtin-team.js';
import type { BotRecord, InstallBuiltin } from '../../shared/schema.js';
import { builtinCard } from '../builtin-cards.js';
import { BotAvatar } from '../components/BotAvatar.js';
import { formatList } from '../format.js';
import styles from '../styles/default-team.module.css';
import css from '../styles/default-team.module.css?inline';
import { useStyleSheet } from '../use-style-sheet.js';
import type { BotsPageProps } from './bots-page-types.js';

const COLLAPSED_KEY = 'dsh-bot.defaultTeamCard';

function readCollapsed(initial: boolean): boolean {
  try {
    const saved = window.localStorage.getItem(COLLAPSED_KEY);
    return saved === null ? initial : saved === 'collapsed';
  } catch {
    return initial;
  }
}

function writeCollapsed(collapsed: boolean) {
  try {
    if (collapsed) window.localStorage.setItem(COLLAPSED_KEY, 'collapsed');
    else window.localStorage.setItem(COLLAPSED_KEY, 'expanded');
  } catch {
    // Browser storage can be disabled; the card then simply reopens next time.
  }
}

/** First free ID for a role: the seeded ID when free, else the role name, then numbered variants. */
export function freeBuiltinId(role: BuiltinRole, taken: ReadonlySet<string>): string {
  const candidates = [role === 'chief' ? 'assistant' : role, role, `${role}-team`];
  for (const id of candidates) if (!taken.has(id)) return id;
  for (let index = 2; ; index++) if (!taken.has(`${role}-${index}`)) return `${role}-${index}`;
}

/**
 * Upgraded rosters keep their own Bots (0.7.6 design: never claim or replace silently). This card
 * explains the missing default teammates and adds all of them in one step; giving an existing Bot
 * a role stays available as a secondary, explicit action.
 */
export function BuiltinPicker({ bots, install, t, compact = false }: {
  compact?: boolean;
  bots: BotRecord[]; install(input: InstallBuiltin): Promise<void>; t: BotsPageProps['t'];
}) {
  useStyleSheet('default-team', css);
  const uid = useId();
  const [collapsed, setCollapsed] = useState(() => readCollapsed(compact));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ added: BuiltinRole[]; failed: BuiltinRole[] }>();
  const [assignRole, setAssignRole] = useState<BuiltinRole>();
  const [assignBot, setAssignBot] = useState('');
  const [usePersona, setUsePersona] = useState(false);
  const [assignError, setAssignError] = useState(false);
  const locale = t('activity.locale');
  const language: 'zh' | 'en' = locale.startsWith('zh') ? 'zh' : 'en';
  const missing = builtinRoles.filter(role => !bots.some(bot => bot.builtinRole === role));
  const roleName = (role: BuiltinRole) => t(`builtin.${role}.name`);
  const names = (roles: readonly BuiltinRole[]) => formatList(roles.map(roleName), locale);

  if (!missing.length) {
    return result?.added.length ? <p role="status" className={styles.status} data-default-team-added="">{t('builtin.added', { names: names(result.added) })}</p> : null;
  }

  if (collapsed) {
    return <div className={styles.collapsed} data-default-team-collapsed="">
      <span>{t('builtin.collapsed', { count: missing.length })}</span>
      <Button variant="ghost" size="sm" onClick={() => { writeCollapsed(false); setCollapsed(false); }}>{t('builtin.expand')}</Button>
    </div>;
  }

  const addAll = async () => {
    setBusy(true);
    setResult(undefined);
    const taken = new Set(bots.map(bot => bot.id));
    const added: BuiltinRole[] = [], failed: BuiltinRole[] = [];
    for (const role of missing) {
      const id = freeBuiltinId(role, taken);
      try {
        await install({ role, id, language });
        taken.add(id);
        added.push(role);
      } catch {
        failed.push(role);
      }
    }
    setResult({ added, failed });
    setBusy(false);
  };

  const candidates = bots.filter(bot => !bot.builtinRole);
  const chosenRole = assignRole && missing.includes(assignRole) ? assignRole : missing[0];
  const chosenBot = candidates.find(bot => bot.id === assignBot);
  const assign = async () => {
    if (!chosenRole || !chosenBot) return;
    setBusy(true);
    setAssignError(false);
    try {
      await install({
        role: chosenRole, id: chosenBot.id, language,
        existing: { createdAt: chosenBot.createdAt, updatedAt: chosenBot.updatedAt, usePersona },
      });
      setAssignBot('');
      setUsePersona(false);
      setResult({ added: [chosenRole], failed: [] });
    } catch {
      setAssignError(true);
    } finally {
      setBusy(false);
    }
  };

  return <section className={styles.card} aria-labelledby={`${uid}-title`} data-default-team-card="">
    <h3 id={`${uid}-title`} className={styles.title}>{t('builtin.cardTitle')}</h3>
    <p className={styles.body}>{t('builtin.cardBody', { count: missing.length })}</p>
    <div className={styles.roles}>
      {missing.map(role => {
        const card = builtinCard(role, language);
        return <div key={role} className={styles.role} data-default-team-role={role}>
          <BotAvatar bot={{ id: role === 'chief' ? 'assistant' : role }} size={32} />
          <div className={styles.roleText}>
            <strong>{card.name}</strong>
            <span>{card.description}</span>
            <details className={styles.persona}>
              <summary>{t('builtin.viewPersona')}</summary>
              <p>{card.persona}</p>
            </details>
          </div>
        </div>;
      })}
    </div>
    {result && result.added.length > 0 && <p role="status" className={styles.status} data-default-team-added="">{t('builtin.added', { names: names(result.added) })}</p>}
    {result && result.failed.length > 0 && <p role="alert" className={styles.error} data-default-team-failed="">{t('builtin.partial', { failed: names(result.failed) })}</p>}
    <div className={styles.actions}>
      <Button variant="primary" disabled={busy} data-default-team-add-all="" onClick={() => void addAll()}>
        {busy ? t('builtin.adding') : t('builtin.addAll', { count: missing.length })}
      </Button>
      <Button variant="ghost" disabled={busy} data-default-team-later="" onClick={() => { writeCollapsed(true); setCollapsed(true); }}>
        {t('builtin.later')}
      </Button>
    </div>
    {candidates.length > 0 && <details className={styles.assign} data-default-team-assign="">
      <summary>{t('builtin.assignTitle')}</summary>
      <p className={styles.hint}>{t('builtin.assignHint')}</p>
      <div className={styles.assignFields}>
        <label>
          <span>{t('builtin.role')}</span>
          <select value={chosenRole} disabled={busy} onChange={event => setAssignRole(event.target.value as BuiltinRole)}>
            {missing.map(role => <option key={role} value={role}>{roleName(role)}</option>)}
          </select>
        </label>
        <label>
          <span>{t('builtin.assignBot')}</span>
          <select value={assignBot} disabled={busy} data-default-team-assign-bot="" onChange={event => { setAssignBot(event.target.value); setAssignError(false); }}>
            <option value="">{t('builtin.assignChoose')}</option>
            {candidates.map(bot => <option key={bot.id} value={bot.id}>{bot.name}</option>)}
          </select>
        </label>
      </div>
      <label className={styles.check}>
        <input type="checkbox" checked={usePersona} disabled={busy || !chosenBot} onChange={event => setUsePersona(event.target.checked)} />
        {t('builtin.assignPersona')}
      </label>
      <div className={styles.actions}>
        <Button variant="ghost" disabled={busy || !chosenBot || !chosenRole} data-default-team-assign-submit="" onClick={() => void assign()}>
          {chosenBot && chosenRole ? t('builtin.assignSubmit', { bot: chosenBot.name, role: roleName(chosenRole) }) : t('builtin.assignSubmitIdle')}
        </Button>
      </div>
      {assignError && <p role="alert" className={styles.error}>{t('builtin.error')}</p>}
    </details>}
  </section>;
}
