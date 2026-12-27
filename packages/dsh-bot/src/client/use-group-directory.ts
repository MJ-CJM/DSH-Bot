import { useEffect, useMemo, useState } from 'react';
import type { GroupView } from '../shared/groups.js';
import type { GroupActions } from './groups-state.js';
import { mergeGroupHistory, readHistory } from './group-history.js';

/** Directory reads are opt-in. Do not poll a whole group's past while the composer sits idle. */
type Directory<T> = { view: T; loading: boolean; failed: boolean | undefined; retry(): void };
export function useGroupDirectory(recent: GroupView, actions: GroupActions | undefined, open: boolean): Directory<GroupView>;
export function useGroupDirectory(recent: GroupView | undefined, actions: GroupActions | undefined, open: boolean): Directory<GroupView | undefined>;
export function useGroupDirectory(recent: GroupView | undefined, actions: GroupActions | undefined, open: boolean) {
  const { id, createdAt, rootSessionId, membershipRevision } = recent?.group ?? {};
  const [attempt, retry] = useState(0);
  const version = JSON.stringify([id, createdAt, rootSessionId, membershipRevision, recent?.latest?.seq, attempt]);
  const [snapshot, setSnapshot] = useState<{ version: string; directory?: GroupView; failed?: boolean }>();
  const needed = open && !!actions?.remote && !!recent && (recent.hasEarlier || !!recent.group.leader);
  useEffect(() => {
    if (!needed || !actions || !id || createdAt === undefined) return;
    const controller = new AbortController();
    const key = { groupId: id, groupCreatedAt: createdAt };
    void readHistory(actions.remote(), key, { scope: 'directory' }, controller.signal).then(directory => {
      if (directory && (directory.group.rootSessionId !== rootSessionId || directory.group.membershipRevision !== membershipRevision))
        throw new Error('Group membership changed');
      if (!controller.signal.aborted) setSnapshot({ version, directory });
    }).catch(() => { if (!controller.signal.aborted) setSnapshot({ version, failed: true }); });
    return () => controller.abort();
  }, [actions, needed, id, createdAt, rootSessionId, membershipRevision, version]);
  const saved = snapshot?.version === version ? snapshot : undefined;
  const directory = needed ? saved?.directory : undefined;
  const view = useMemo(() => directory && recent ? mergeGroupHistory(recent, directory) : recent, [recent, directory]);
  return { view, loading: needed && !saved, failed: needed && saved?.failed,
    retry: () => { setSnapshot(undefined); retry(n => n + 1); } };
}
