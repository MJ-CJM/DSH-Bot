import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client';
import type {} from '@deepseek-ai/dsh-agent-preset-registry/types';
import type { Context } from '@deepseek-ai/cordis';
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { useWorkStatus,workLabel,type WorkActions } from '../work-status.js';
import { useEffect, useState } from 'react';
import type { BotCatalog, BotCatalogEntry } from '../state.js';
import { requiresRestart } from '../restart-required.js';
import type { ActivityCatalog } from '../activity-state.js';
import { botSessionRows, previewText, relativeTime, sortBotEntries } from '../activity-view.js';
import { type ChatLauncherActions, useChatLauncher } from '../chat-launcher.js';
import { BotIdentity } from './BotIdentity.js';
import { WhaleGlyph } from './WhaleGlyph.js';
import { Modal } from './Modal.js';
import { useStyleSheet } from '../use-style-sheet.js';
import styles from '../styles/sidebar.module.css';
import identityCss from '../styles/identity.module.css?inline';
import css from '../styles/sidebar.module.css?inline';
import modalCss from '../styles/bots.module.css?inline';

export interface BotSessionsSidebarInjected extends ChatLauncherActions {
  hooks: {
    catalog: Pick<BotCatalog, 'getSnapshot' | 'subscribe'>;
    activity: Pick<ActivityCatalog, 'getSnapshot' | 'subscribe'>;
    workspaceCatalog: Context['workspaces']['list'];
  };
  workStatus?:WorkActions;
  sessionLimit: number;
  onOpenSession(id: SessionId): Promise<void>;
  onManage(): void;
  onRefresh(): Promise<void>;
  /**
   * Take a polling lease on the Bot catalog; the footer otherwise only observes
   * it. Held while the open list shows a catalog failure, so a recovered Host is
   * read again without a manual retry; returns the release.
   */
  pollCatalog?(): () => void;
}
export type BotSessionsSidebarProps = Pick<PropsRuntime<'sidebar.footer.action'>, 'wide' | 'useSessions'> &
  PropsLocale<'dsh-bot'> &
  InjectFace<BotSessionsSidebarInjected>;

/** Only Host-list members with an exact Host status mapping belong to a Bot. */
export function groupBotSessions(
  entries: readonly BotCatalogEntry[],
  sessions: SessionListState,
  archived: readonly SessionId[] = [],
) {
  const groups = new Map(entries.map(({ bot }) => [bot.id, [] as SessionSummary[]]));
  const mapping = new Map(entries.flatMap(({ bot, status }) => (status ? [[status.presetId, bot.id] as const] : [])));
  const hidden = new Set(archived);
  for (const id of sessions.ids) {
    const session = sessions.byId[id];
    if (!session || session.parentId || session.origin === 'subagent' || hidden.has(id)) continue;
    const preset = session.projectionValues?.agentPreset;
    const botId = typeof preset === 'string' ? mapping.get(preset) : undefined;
    if (botId && entries.find((entry) => entry.bot.id === botId)?.status?.mainSessionId === id)
      groups.get(botId)?.push(session);
  }
  for (const group of groups.values())
    group.sort((left, right) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id));
  return groups;
}

/** rc.2 exposes footer actions, but no additive workspace section slot. */
export function BotSessionsSidebar({
  wide,
  useSessions,
  useCatalog,
  useActivity,
  workStatus,
  useWorkspaceCatalog,
  sessionLimit,
  onStart,
  onStartInWorkspace,
  getPreferredWorkspace,
  onOpenSession,
  onManage,
  onRefresh,
  pollCatalog,
  t,
}: BotSessionsSidebarProps) {
  const snapshot = useCatalog((value) => value);
  const sessions = useSessions((value) => value);
  const activity = useActivity((value) => value);
  // Both reads go through this plugin's Remote; either lasting in the withdrawn state suggests a restart.
  const restart = requiresRestart([snapshot.error, activity.error]);
  const workspaces = useWorkspaceCatalog((value) => value);
  const [open, setOpen] = useState(false);
  const {rows:workRows}=useWorkStatus(workStatus,open?{topic:'team-overview'}:undefined,true);
  const catalogFailing = Boolean(snapshot.error);
  // The restart hint has no retry button, and an observer never reads by itself: poll while the
  // open list shows the failure, and release the lease once the catalog recovers or the list closes.
  useEffect(() => (open && catalogFailing && pollCatalog ? pollCatalog() : undefined), [open, catalogFailing, pollCatalog]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const chat = useChatLauncher({
    workspaces,
    getPreferredWorkspace,
    t,
    onStart: async (...args) => {
      await onStart(...args);
      if (!args[1]?.aborted) setOpen(false);
    },
    onStartInWorkspace: async (...args) => {
      await onStartInWorkspace(...args);
      if (!args[2]?.aborted) setOpen(false);
    },
  });
  const locale = t('activity.locale');
  const unreadCount = activity.bots.reduce((total, bot) => total + bot.unreadCount, 0);
  const entries = sortBotEntries(snapshot.entries, activity.bots, locale);
  const openSession = (id: SessionId) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    // The injected action awaits markRead before navigating. A refused read
    // keeps the dialog available for retry instead of hiding the failure.
    void onOpenSession(id)
      .then(() => setOpen(false))
      .catch(() => {
        setError(t('activity.openError'));
      })
      .finally(() => setBusy(false));
  };
  const manage = () => {
    onManage();
    setOpen(false);
  };
  const start = (id: string) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    void chat.start(id)
      .catch((reason: unknown) => {
        setError(`${t('errors.start')} ${reason instanceof Error ? reason.message : ''}`.trim());
      })
      .finally(() => setBusy(false));
  };
  useStyleSheet('sidebar', css);
  useStyleSheet('identity', identityCss);
  useStyleSheet('bots', modalCss, open || Boolean(chat.dialog));
  return (
    <>
      <button
        type="button"
        className={styles.trigger}
        aria-label={t('sidebar.sessions')}
        title={t('sidebar.sessions')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          setError(undefined);
          setOpen((value) => !value);
        }}
      >
        <span className={styles.chatIcon} aria-hidden="true">
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            aria-hidden="true"
          >
            <path d="M5 5h14v11H9l-4 4V5Z" />
            <path d="M9 9h6M9 12h4" />
          </svg>
          <span className={styles.whaleBadge}>
            <WhaleGlyph size={11} />
          </span>
        </span>
        {wide && <span>{t('sidebar.sessions')}</span>}
        {unreadCount > 0 && (
          <span
            className={styles.unreadDot}
            role="status"
            data-bot-unread="footer"
            data-unread="true"
            aria-label={t('activity.unreadCount', { count: unreadCount })}
          />
        )}
      </button>
      {open && !chat.dialog && (
        <Modal
          title={t('sidebar.sessions')}
          titleAction={{ onClick: manage, label: t('sidebar.manage') }}
          busy={busy}
          onClose={() => setOpen(false)}
          t={t}
        >
          <section className={styles.content} aria-label={t('bots.title')}>
            {(snapshot.error || restart) && (
              <div role="alert" className={styles.error}>
                <p>{t(restart ? 'errors.restartRequired' : 'errors.load')}</p>
                {!restart && <button
                  type="button"
                  className={styles.action}
                  onClick={() => {
                    void onRefresh();
                  }}
                >
                  {t('actions.retry')}
                </button>}
              </div>
            )}
            {!snapshot.loaded && snapshot.loading && (
              <p role="status" className={styles.empty}>
                {t('bots.loading')}
              </p>
            )}
            {activity.error && !restart && (
              <div role="alert" className={styles.error}>
                <p>{t('activity.loadError')}</p>
                <button
                  type="button"
                  className={styles.action}
                  onClick={() => {
                    void onRefresh();
                  }}
                >
                  {t('actions.retry')}
                </button>
              </div>
            )}
            {snapshot.loaded && !snapshot.error && !snapshot.entries.length && (
              <p className={styles.empty}>{t('bots.empty')}</p>
            )}
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            {entries.map(({ bot, status }) => {
              const rows = botSessionRows(
                bot.id,
                snapshot.entries,
                sessions,
                activity.sessions,
                workspaces.archivedSessionIds,
                workspaces.items,
              );
              const summary=workRows?.find(r=>r.bot.botId===bot.id && r.bot.botCreatedAt===bot.createdAt);
              const botUnread = activity.bots.find((item) => item.botId === bot.id)?.unreadCount ?? 0;
              const limit = limits[bot.id] ?? sessionLimit;
              const expanded = !collapsed.has(bot.id);
              return (
                <section key={bot.id} className={styles.group} data-bot-id={bot.id}>
                  <div className={styles.botRow}>
                    <button
                      type="button"
                      className={styles.botButton}
                      aria-expanded={expanded}
                      aria-label={t('sidebar.toggle', { name: bot.name })}
                      onClick={() =>
                        setCollapsed((current) => {
                          const next = new Set(current);
                          if (next.has(bot.id)) next.delete(bot.id);
                          else next.add(bot.id);
                          return next;
                        })
                      }
                    >
                      <span className={styles.chevron} aria-hidden="true">
                        {expanded ? '⌄' : '›'}
                      </span>
                      <BotIdentity bot={bot} size={28} disambiguate={entries.filter(entry => entry.bot.name === bot.name).length > 1} />
                      {summary&&<small title={`${summary.engine} · ${workLabel(summary,t)}`}>{workLabel(summary,t)}</small>}
                      {botUnread > 0 && (
                        <span
                          className={styles.unreadCount}
                          role="img"
                          data-bot-unread={bot.id}
                          data-unread="true"
                          aria-label={t('activity.unreadCount', { count: botUnread })}
                        >
                          {botUnread}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      className={styles.newSession}
                      aria-label={t('sidebar.newSession', { name: bot.name })}
                      title={t('sidebar.newSession', { name: bot.name })}
                      disabled={busy || snapshot.loading || Boolean(snapshot.error) || status?.preset.state !== 'ok'}
                      onClick={() => start(bot.id)}
                    >
                      +
                    </button>
                  </div>
                  {expanded && (
                    <div className={styles.sessions}>
                      {sessions.phase !== 'ready' ? (
                        <p role="status" className={styles.empty}>
                          {t('sidebar.loading')}
                        </p>
                      ) : rows.length === 0 ? (
                        <p className={styles.empty}>{t('sidebar.emptySessions')}</p>
                      ) : (
                        rows.slice(0, limit).map((session) => {
                          const title = previewText(session.title, t) || t('sidebar.untitled');
                          const preview = previewText(session.preview, t);
                          return (
                            <button
                              type="button"
                              key={session.id}
                              className={styles.session}
                              disabled={busy}
                              data-session-id={session.id}
                              aria-label={title}
                              title={title}
                              onClick={() => openSession(session.id)}
                            >
                              <span className={styles.sessionHeading}>
                                <span className={styles.sessionTitle}>{title}</span>
                                <span className={styles.time}>{relativeTime(session.updatedAt, locale)}</span>
                                {session.unread && (
                                  <span
                                    className={styles.unreadDot}
                                    role="img"
                                    data-session-unread={session.id}
                                    data-unread="true"
                                    aria-label={t('activity.unread')}
                                  />
                                )}
                              </span>
                              {session.workspaceTitle && (
                                <span className={styles.time} data-workspace-meta="">
                                  {session.workspaceTitle}
                                </span>
                              )}
                              {preview && (
                                <span className={styles.preview} data-activity-preview="" title={preview}>
                                  {preview}
                                </span>
                              )}
                              {session.running && <span className={styles.running}>{t('activity.running')}</span>}
                            </button>
                          );
                        })
                      )}
                      {rows.length > limit && (
                        <button
                          type="button"
                          className={styles.more}
                          onClick={() => setLimits((current) => ({ ...current, [bot.id]: limit + sessionLimit }))}
                        >
                          {t('sidebar.more')}
                        </button>
                      )}
                    </div>
                  )}
                </section>
              );
            })}
          </section>
        </Modal>
      )}
      {chat.dialog}
    </>
  );
}
