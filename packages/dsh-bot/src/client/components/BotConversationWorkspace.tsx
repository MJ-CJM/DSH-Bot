import type {} from '@deepseek-ai/dsh-working-directory';
import type { Context } from '@deepseek-ai/cordis';
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import type { BotKey } from '../../shared/identity.js';
import type { BotCatalog } from '../state.js';
import { ConversationDirectoryPicker } from './ConversationDirectoryPicker.js';

export interface BotWorkspaceInjected {
  hooks: {
    catalog: Pick<BotCatalog, 'getSnapshot' | 'subscribe'>;
    workspaceCatalog: Context['workspaces']['list'];
  };
  canPickDirectory: boolean;
  setDirectory(bot: BotKey, sessionId: string, expectedCwd: string, path: string | null, signal: AbortSignal): Promise<void>;
}
export type BotWorkspaceProps = Pick<PropsRuntime<'conversation.input.left'>, 'sessionId' | 'useSessions'> &
  InjectFace<BotWorkspaceInjected> & PropsLocale<'dsh-bot'>;

export function BotConversationWorkspace({ sessionId, useSessions, useCatalog, useWorkspaceCatalog, ...actions }: BotWorkspaceProps) {
  const session = useSessions(s => s.byId[sessionId]);
  const entry = useCatalog(s => s.entries.find(({ status }) => status?.mainSessionId === sessionId));
  const workspaces = useWorkspaceCatalog(s => s.items);
  if (!entry || !session || session.parentId || session.origin === 'subagent' ||
      (session.projectionValues?.agentPreset && session.projectionValues.agentPreset !== entry.status?.presetId)) return null;
  const cwd = session.projectionValues?.workingDirectory ?? session.cwd;
  if (!cwd) return null;
  const bot = { botId: entry.bot.id, botCreatedAt: entry.bot.createdAt };
  return <div data-bot-conversation-workspace={bot.botId}>
    <ConversationDirectoryPicker key={JSON.stringify([sessionId, bot.botId, bot.botCreatedAt])}
      cwd={cwd} original={session.cwd} workspaces={workspaces} canPickDirectory={actions.canPickDirectory} t={actions.t}
      onChoose={(path, signal) => actions.setDirectory(bot, sessionId, cwd, path, signal)} />
  </div>;
}
