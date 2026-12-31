import type {} from '@deepseek-ai/dsh-agent-preset-registry/types';
import type { SessionListState, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { type ActivitySession, type BotActivity, isHiddenActivityPreview } from '../shared/activity.js';
import type { BotCatalogEntry } from './state.js';
import { channelActivity } from '../shared/channel-chat.js';
import { mainChatActivity } from '../shared/main-chat-command.js';
import { executor, executorNames } from '../shared/external-dispatch.js';
import { createActivityPreview } from '../shared/activity-preview.js';

const engineLabels = new Map(executor.options.map(id => [mainChatActivity(id), executorNames[id]]));

export function previewText(preview: string | undefined, t: PropsLocale<'dsh-bot'>['t']): string {
  if (preview === channelActivity) return t('channels.transcriptName');
  const engine = preview && engineLabels.get(preview);
  if (engine) return t('activity.engineChat', { engine });
  return isHiddenActivityPreview(preview) ? t('activity.hidden') : (preview ?? '');
}

export function relativeTime(at: number, locale: string, now = Date.now()): string {
  if (!Number.isFinite(at) || at <= 0) return '';
  const seconds = Math.min(0, Math.round((at - now) / 1_000));
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' });
  if (seconds > -60) return /^zh\b/i.test(locale) ? '刚刚' : format.format(0, 'second');
  for (const [unit, size] of [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ] as const) {
    if (Math.abs(seconds) >= size) return format.format(Math.ceil(seconds / size), unit);
  }
  return format.format(0, 'second');
}

export function sortBotEntries(
  entries: readonly BotCatalogEntry[],
  activities: readonly BotActivity[],
  locale: string,
): BotCatalogEntry[] {
  const times = new Map(activities.map((item) => [item.botId, item.lastActivityAt]));
  return [...entries].sort(
    (a, b) =>
      (times.get(b.bot.id) ?? 0) - (times.get(a.bot.id) ?? 0) ||
      a.bot.name.localeCompare(b.bot.name, locale) ||
      a.bot.createdAt - b.bot.createdAt ||
      a.bot.id.localeCompare(b.bot.id),
  );
}

/** Order Bot candidates for group creation and roster management consistently with
 * "My Bots": recently created custom Bots stay near the top by creation time even
 * before any conversation succeeds (such as after a failed onboarding greeting),
 * while built-in Bots without activity stay after active and newly created Bots. */
export function sortGroupCandidateEntries(
  entries: readonly BotCatalogEntry[],
  activities: readonly BotActivity[],
  locale: string,
): BotCatalogEntry[] {
  const times = new Map(activities.map((item) => [item.botId, item.lastActivityAt]));
  const recency = (entry: BotCatalogEntry) => {
    const activeAt = times.get(entry.bot.id) ?? 0;
    const createdAt = entry.bot.builtinRole ? 0 : entry.bot.createdAt;
    return Math.max(activeAt, createdAt);
  };
  return [...entries].sort(
    (a, b) =>
      recency(b) - recency(a) ||
      a.bot.name.localeCompare(b.bot.name, locale) ||
      b.bot.createdAt - a.bot.createdAt ||
      a.bot.id.localeCompare(b.bot.id),
  );
}

export interface SessionRow {
  id: SessionId;
  title: string;
  preview: string;
  updatedAt: number;
  unread: boolean;
  running: boolean;
  workspaceTitle?: string;
}

/** displayTitle includes cwd basename/id fallbacks; it is not a conversation title.
 * The public live summary wins over the activity snapshot (which updates on messages).
 */
export function sessionTitle(session: Pick<SessionSummary, 'title'>, activity?: ActivitySession): string {
  for (const candidate of [session.title, activity?.title, activity?.firstUserPreview]) {
    if (typeof candidate !== 'string') continue;
    // Live public titles have not passed through the Host activity sanitizer.
    // Screen the complete text before truncation, just like persisted previews.
    const title = createActivityPreview(candidate);
    if (title) return title;
  }
  return '';
}

interface WorkspaceLabel {
  path: string;
  title: string;
}

/** The public Host catalog owns membership/preset identity and live running
 * state. Blank sessions stay out of history even after their preset resolves.
 * Activity only enriches those rows; a retained projection is not a row. */
export function botSessionRows(
  botId: string,
  entries: readonly BotCatalogEntry[],
  sessions: SessionListState,
  activities: readonly ActivitySession[],
  archived: readonly SessionId[] = [],
  workspaces: readonly WorkspaceLabel[] = [],
): SessionRow[] {
  const status = entries.find((entry) => entry.bot.id === botId)?.status;
  const presetId = status?.presetId;
  if (!presetId || !status?.mainSessionId) return [];
  const hidden = new Set(archived);
  const summaries = new Map(activities.filter((item) => item.botId === botId).map((item) => [item.sessionId, item]));
  const current = Object.values(sessions.byId).filter((session) => (session.retainedBy?.mainView ?? 0) > 0);
  const currentPath = current.length === 1 ? current[0]?.cwd : undefined;
  const knownContext = workspaces.some((workspace) => workspace.path === currentPath);
  return sessions.ids
    .flatMap((id): SessionRow[] => {
      const session = sessions.byId[id];
      if (
        !session ||
        id !== status.mainSessionId ||
        session.parentId ||
        session.origin === 'subagent' ||
        hidden.has(id) ||
        session.projectionValues?.agentPreset !== presetId
      )
        return [];
      const activity = summaries.get(id);
      const workspaceTitle =
        knownContext && session.cwd !== currentPath
          ? workspaces.find((workspace) => workspace.path === session.cwd)?.title.trim()
          : undefined;
      return [
        {
          id,
          title: sessionTitle(session, activity),
          preview: activity?.lastMessage.preview ?? '',
          ...(workspaceTitle ? { workspaceTitle } : {}),
          updatedAt: Math.max(session.updatedAt, activity?.updatedAt ?? 0),
          unread: activity?.unread ?? false,
          running: session.running,
        },
      ];
    })
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}
