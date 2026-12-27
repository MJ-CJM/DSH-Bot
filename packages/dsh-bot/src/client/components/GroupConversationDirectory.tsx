import type { Context } from '@deepseek-ai/cordis';
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import { type ReactNode, useCallback, useSyncExternalStore } from 'react';
import { groupKey, type GroupRecord } from '../../shared/groups.js';
import { unwrapGroup, type GroupActions } from '../groups-state.js';
import { GroupComposerTools } from './GroupComposerTools.js';
import { ConversationDirectoryPicker } from './ConversationDirectoryPicker.js';

export function GroupConversationDirectory({ ctx, group, actions, children, openRequest = 0, t }: {
  children?: ReactNode; openRequest?: number;
  ctx: Context; group: GroupRecord; actions: GroupActions;
} & PropsLocale<'dsh-bot'>) {
  const sessions = ctx.sessions as unknown as ISessions;
  const root = group.rootSessionId as SessionId;
  const sessionList = sessions.list, workspaceList = ctx.workspaces.list;
  const subscribeSessions = useCallback((notify: () => void) => sessionList.subscribe(notify), [sessionList]);
  const subscribeWorkspaces = useCallback((notify: () => void) => workspaceList.subscribe(notify), [workspaceList]);
  const session = useSyncExternalStore(subscribeSessions, () => sessionList.getSnapshot().byId[root]);
  const choices = useSyncExternalStore(subscribeWorkspaces, () => workspaceList.getSnapshot().items);
  const projected = session?.projectionValues;
  const selected = projected && 'workingDirectory' in projected ? projected.workingDirectory : undefined;
  const cwd = typeof selected === 'string' ? selected : session?.cwd ?? group.cwd;
  const pick = typeof ctx.uiWorkspace.pickDirectory === 'function';
  const directory = <ConversationDirectoryPicker cwd={cwd} original={group.cwd} workspaces={choices} canPickDirectory={pick} t={t}
    onChoose={async (choice, signal) => {
      const navigation = ctx.layout.beginNavigation();
      const path = choice ?? (pick ? await ctx.uiWorkspace.pickDirectory() : null);
      if (!path || signal.aborted || navigation.aborted) return;
      try {
        const result = unwrapGroup(await actions.remote().setWorkingDirectory(groupKey(group), cwd, path));
        if (result.sessionId !== root) throw new Error('Group identity changed');
      } finally {
        if (!signal.aborted && !navigation.aborted) await sessions.refreshProjections(root);
      }
    }} />;
  return children ? <GroupComposerTools cwd={cwd} groupId={group.id} openRequest={openRequest} t={t}>
    {directory}{children}
  </GroupComposerTools> : directory;
}
