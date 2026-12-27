import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol';
import { historyResultSchema, type GroupHistoryQuery, type GroupHistoryResult } from '../shared/group-history.js';
import type { GroupMethods } from '../shared/groups-contract.js';
import { groupViewSchema, type GroupKey, type GroupView } from '../shared/groups.js';

const pagedHosts = new WeakSet<GroupMethods>();
export const supportsHistory = (remote: GroupMethods) => pagedHosts.has(remote);
export function unavailableMethod(error: { code: string; details?: unknown }, method: 'historyPage' | 'operationReceipt' | 'previewSend') {
  if (error.code !== 'gateway/method-unavailable' && error.code !== 'gateway/invocation-unavailable') return false;
  const details = error.details;
  return !!details && typeof details === 'object' && 'endpoint' in details && details.endpoint === `dshBot.groups/${method}`;
}

export const unwrapGroup = <T>(r: RemoteResult<T>): T => {
  if (!r.ok) throw r.error;
  return r.value;
};
export class GroupRouteUnavailable extends Error {
  constructor() { super('Current group route is unconfirmed'); }
}
function checkIdentity(key: GroupKey, view: GroupView) {
  if (view.group.id !== key.groupId || view.group.createdAt !== key.groupCreatedAt) throw new GroupRouteUnavailable();
  return view;
}
export function checkedGroupView(key: GroupKey, value: unknown): GroupView {
  return checkIdentity(key, groupViewSchema.parse(value));
}

export function mergeGroupHistory(current: GroupView, earlier: GroupView) {
  const g = current.group, other = earlier.group;
  if (g.id !== other.id || g.createdAt !== other.createdAt || g.rootSessionId !== other.rootSessionId ||
      g.membershipRevision !== other.membershipRevision) throw new GroupRouteUnavailable();
  const byId = <T extends { id: string }>(rows: T[]) => [...new Map(rows.map(row => [row.id, row])).values()];
  return {
    ...current,
    turns: byId([...earlier.turns, ...current.turns]).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)),
    deliveries: byId([...earlier.deliveries, ...current.deliveries]),
    messages: byId([...earlier.messages, ...current.messages]).sort((a, b) => a.seq - b.seq),
    taskIndex: current.taskIndex ?? earlier.taskIndex,
  };
}

function validatePage(key: GroupKey, query: GroupHistoryQuery, response: unknown) {
  const page = historyResultSchema.parse(response);
  const view = checkIdentity(key, page.view);
  const ids = new Set(view.turns.map(t => t.id));
  if (view.turns.some(t => t.group.groupId !== key.groupId || t.group.groupCreatedAt !== key.groupCreatedAt) ||
      view.deliveries.some(d => !ids.has(d.turnId)) || view.taskIndex?.rows.some(row => !ids.has(row.turnId)) ||
      (query.scope !== 'route' && query.throughSeq !== undefined && page.throughSeq !== query.throughSeq) ||
      view.messages.some(m => m.seq > page.throughSeq ||
        (query.scope === 'messages' && query.beforeSeq !== undefined && m.seq >= query.beforeSeq) ||
        (query.scope === 'message' && m.id !== query.messageId) ||
        (query.scope === 'turn' && m.turnId !== query.turnId))) throw new GroupRouteUnavailable();
  return page;
}

/** Undefined means an older Host, never a failed or malformed read. */
export async function readHistory(remote: GroupMethods, key: GroupKey, query: GroupHistoryQuery, signal?: AbortSignal) {
  return (await readWindow(remote, key, query, signal))?.view;
}

async function readWindow(remote: GroupMethods, key: GroupKey, query: GroupHistoryQuery, signal?: AbortSignal) {
  if (typeof remote.historyPage !== 'function') return;
  const pages: GroupHistoryResult[] = [];
  const seen = new Set<string>();
  let request = query;
  for (;;) {
    signal?.throwIfAborted();
    const result = await remote.historyPage(key, request);
    signal?.throwIfAborted();
    if (!pages.length && !result.ok) {
      if (unavailableMethod(result.error, 'historyPage')) return;
      // Older strict codecs reject the opt-in field. Only the first, locally
      // constructed probe can negotiate this fallback, never a continuation.
      if (request.scope === 'directory' && request.taskPage && !request.beforeTurnId &&
          result.error.code === 'gateway/input-invalid' && result.error.details.endpoint === 'dshBot.groups/historyPage' &&
          (!result.error.details.field || result.error.details.field === 'query')) return;
    }
    const page = validatePage(key, request, unwrapGroup(result));
    pagedHosts.add(remote);
    const first = pages[0];
    if (first && (first.view.group.rootSessionId !== page.view.group.rootSessionId ||
        first.view.group.membershipRevision !== page.view.group.membershipRevision ||
        first.view.taskIndex?.revision !== page.view.taskIndex?.revision)) throw new GroupRouteUnavailable();
    pages.push(page);
    const { throughSeq, nextTurn, nextDelivery } = page;
    if (nextDelivery && request.scope !== 'route') {
      if (seen.has(nextDelivery) || page.view.deliveries.at(-1)?.id !== nextDelivery) throw new GroupRouteUnavailable();
      seen.add(nextDelivery);
      request = { ...request, throughSeq, afterDeliveryId: nextDelivery };
    } else if (request.scope === 'directory' && request.taskPage) break;
    else if (nextTurn && (request.scope === 'directory' || request.scope === 'activity')) {
      if (seen.has(nextTurn) || page.view.turns[0]?.id !== nextTurn) throw new GroupRouteUnavailable();
      seen.add(nextTurn);
      request = { ...request, throughSeq, beforeTurnId: nextTurn, afterDeliveryId: undefined };
    } else break;
  }
  const first = pages[0];
  if (!first) throw new GroupRouteUnavailable();
  if (pages.length === 1) return first;
  // Directory pages run newest to oldest. A delivery continuation repeats
  // its page's turns. Join by durable IDs, preserving native ordinal order.
  const turns = new Map<string, GroupView['turns'][number]>();
  const deliveries = new Map<string, GroupView['deliveries'][number]>();
  const tasks = new Map<string, NonNullable<GroupView['taskIndex']>['rows'][number]>();
  for (const { view } of pages) {
    for (const row of view.turns) {
      if (turns.has(row.id) && turns.get(row.id)?.revision !== row.revision) throw new GroupRouteUnavailable();
      turns.set(row.id, row);
    }
    for (const row of view.deliveries) deliveries.set(row.id, row);
    for (const row of view.taskIndex?.rows ?? []) tasks.set(row.turnId, row);
  }
  const ordered = first.taskNumbers ? first.view.turns : [...turns.values()].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const index = new Map(ordered.map((turn, i) => [turn.id, i]));
  const rank = (row: { turnId: string }) => index.get(row.turnId) ?? 0;
  return { ...first, view: { ...first.view, turns: ordered, deliveries: [...deliveries.values()].sort((a,b) => rank(a)-rank(b) || a.ordinal-b.ordinal),
    ...(first.view.taskIndex && { taskIndex: { revision: first.view.taskIndex.revision,
      rows: [...tasks.values()].sort((a,b) => rank(a)-rank(b)) } }) } };
}

export async function readTaskPage(remote: GroupMethods, key: GroupKey, throughSeq: number | undefined,
  beforeTurnId: string | undefined, signal: AbortSignal) {
  const page = await readWindow(remote, key, { scope: 'directory', taskPage: true, throughSeq, beforeTurnId }, signal);
  if (!page) {
    if (beforeTurnId) throw new GroupRouteUnavailable();
    return;
  }
  const { view, taskNumbers, nextTurn } = page;
  const ids = new Set(view.turns.map(turn => turn.id));
  const roots = new Map(view.taskIndex?.rows.map(row => [row.turnId, row.root]));
  const turns = new Map(view.turns.map(turn => [turn.id, turn]));
  if (!taskNumbers || taskNumbers.length !== view.messages.length || ids.size !== view.turns.length || view.taskIndex?.rows.some(row => !ids.has(row.root)) ||
      (nextTurn && (nextTurn === beforeTurnId || !ids.has(nextTurn) || (roots.get(nextTurn) ?? nextTurn) !== nextTurn)))
    throw new GroupRouteUnavailable();
  const numbers = new Map<string, number>();
  for (const [i, message] of view.messages.entries()) {
    const turn = turns.get(message.turnId), number = taskNumbers[i];
    if (!number || number <= (taskNumbers[i - 1] ?? 0) || !turn || numbers.has(turn.id) || message.authorKind !== 'user' || message.speaker ||
        message.turnId !== turn.id || message.id !== turn.inputMessageId ||
        (turn.inputSeq !== undefined && turn.inputSeq !== message.seq)) throw new GroupRouteUnavailable();
    numbers.set(turn.id, number);
  }
  if (!view.taskIndex && (
    (!!nextTurn !== ((taskNumbers[0] ?? 1) > 1)) || (nextTurn && view.messages[0]?.turnId !== nextTurn) ||
    taskNumbers.some((number, i) => number !== (taskNumbers[0] ?? 1) + i))) throw new GroupRouteUnavailable();
  if (view.turns.some(turn => !turn.proactive && !turn.ownerFollowUp && !numbers.has(turn.id))) throw new GroupRouteUnavailable();
  return { view, numbers, nextTurn, throughSeq: page.throughSeq };
}

export async function readGroupPage(remote: GroupMethods, key: GroupKey, query: GroupHistoryQuery, signal?: AbortSignal) {
  const page = typeof remote.historyPage === 'function' ? await readHistory(remote, key, query, signal) : undefined;
  if (page) return page;
  signal?.throwIfAborted();
  const legacy = query.scope === 'messages' ? {
    ...(query.beforeSeq !== undefined && { beforeSeq: query.beforeSeq }), ...(query.limit && { limit: query.limit }),
  } : {};
  const result = await remote.view(key, legacy);
  signal?.throwIfAborted();
  return checkedGroupView(key, unwrapGroup(result));
}

export async function readConversation(remote: GroupMethods, key: GroupKey, signal: AbortSignal) {
  const recent = typeof remote.historyPage === 'function' ? await readHistory(remote, key, { scope: 'messages', limit: 100 }, signal) : undefined;
  if (!recent) {
    signal.throwIfAborted();
    const result = await remote.view(key, {});
    signal.throwIfAborted();
    return checkedGroupView(key, unwrapGroup(result));
  }
  const extra = await readHistory(remote, key, {
    scope: 'activity', throughSeq: recent.latest?.seq ?? 0,
  }, signal);
  if (!extra) throw new GroupRouteUnavailable();
  return mergeGroupHistory(recent, extra);
}
