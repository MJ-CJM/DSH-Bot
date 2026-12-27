import { useEffect, useMemo, useState } from 'react';
import type { GroupView } from '../shared/groups.js';
import { GroupRouteUnavailable, mergeGroupHistory, readHistory, readTaskPage } from './group-history.js';
import type { GroupActions } from './groups-state.js';

type Page = NonNullable<Awaited<ReturnType<typeof readTaskPage>>>;
type Snapshot = { version: string; page?: Page; legacy?: GroupView; failed?: boolean };

function prepend(current: Page, earlier: Page): Page {
  if (current.throughSeq !== earlier.throughSeq || current.view.taskIndex?.revision !== earlier.view.taskIndex?.revision ||
      earlier.view.turns.some(turn => current.numbers.has(turn.id))) throw new GroupRouteUnavailable();
  if (!current.view.taskIndex) {
    const first = current.view.messages[0], last = earlier.view.messages.at(-1);
    if (!first || !last || current.numbers.get(first.turnId) !== (earlier.numbers.get(last.turnId) ?? -1) + 1)
      throw new GroupRouteUnavailable();
  }
  const view = mergeGroupHistory(current.view, earlier.view);
  if (view.taskIndex && earlier.view.taskIndex) {
    view.taskIndex = { ...view.taskIndex, rows: [...earlier.view.taskIndex.rows, ...view.taskIndex.rows] };
  }
  return { ...earlier, view, numbers: new Map([...earlier.numbers, ...current.numbers]) };
}

/** Open the latest task roots first. Only explicit searches scan all roots.
 * The full directory used by reports and statistics is deliberately separate. */
export function useTaskDirectory(recent: GroupView, actions: GroupActions, open: boolean, full: boolean) {
  const { id, createdAt, rootSessionId, membershipRevision, revision } = recent.group;
  const seq = recent.latest?.seq;
  const version = JSON.stringify([id, createdAt, rootSessionId, membershipRevision, revision, seq]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [more, setMore] = useState(false);
  const needed = open && (recent.hasEarlier || !!recent.group.leader);
  const saved = needed && snapshot?.version === version ? snapshot : undefined;
  const page = saved?.page;
  const loading = needed && (!saved || (!saved.failed && !!page?.nextTurn && (more || full)));
  useEffect(() => {
    if (!needed) { setSnapshot(undefined); setMore(false); return; }
    if (!loading) return;
    const controller = new AbortController();
    const { signal } = controller;
    const check = (view: GroupView) => {
      if (view.group.rootSessionId !== rootSessionId || view.group.membershipRevision !== membershipRevision)
        throw new GroupRouteUnavailable();
    };
    void (async () => {
      const remote = actions.remote();
      const key = { groupId: id, groupCreatedAt: createdAt };
      const next = await readTaskPage(remote, key, page?.throughSeq ?? seq, page?.nextTurn, signal);
      if (next) {
        check(next.view);
        const merged = page ? prepend(page, next) : next;
        if (!signal.aborted) { setMore(false); setSnapshot({ version, page: merged }); }
      } else {
        const legacy = await readHistory(remote, key, { scope: 'directory' }, signal);
        if (legacy) check(legacy);
        if (!signal.aborted) setSnapshot({ version, legacy });
      }
    })().catch(() => {
      if (!signal.aborted) setSnapshot({ version, page, failed: true });
    });
    return () => controller.abort();
  }, [actions, needed, loading, version, id, createdAt, seq, rootSessionId, membershipRevision, page]);
  const legacy = saved?.legacy;
  const view = useMemo(() => page?.view ?? (legacy ? mergeGroupHistory(recent, legacy) : recent), [page, recent, legacy]);
  return {
    view,
    numbers: page?.numbers, legacy: needed && !!saved && !saved.failed && !page,
    loading, failed: saved?.failed, earlier: !!page?.nextTurn, more: () => setMore(true),
    retry: () => { setSnapshot(undefined); setMore(false); },
  };
}
