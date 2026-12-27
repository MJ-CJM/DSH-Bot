import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { useEffect } from 'react';
import { routingMembers } from '../shared/group-auto-recipient.js';
import { groupPreviewSchema, sendScope } from '../shared/group-preview.js';
import type { GroupMethods } from '../shared/groups-contract.js';
import { groupKey, type GroupSend, type GroupView } from '../shared/groups.js';
import { GroupRouteUnavailable, unavailableMethod, unwrapGroup } from './group-history.js';
import { replyName, type replyTargets } from './group-reply.js';
import type { GroupActions, GroupDraft } from './groups-state.js';

export class SendPlanChanged extends Error {}

type Targets = ReturnType<typeof replyTargets>;
type Translate = PropsLocale<'dsh-bot'>['t'];
export interface DraftPreview {
  scope: string;
  audience: string;
  roles: string;
  permissions: string;
  model: number;
  automatic?: { text: string; memberId: string };
}

function recipientOrder(view: GroupView, audience: string[] | undefined, round: boolean) {
  const live = routingMembers(view.members);
  return live.filter(row => round || !audience || audience.includes(row.id)).map(m => m.id);
}

/** Capture the first displayed policy in the shared draft. Polling, changing
 * tabs and unmounting the conversation must never silently approve a new one. */
export function useDraftPreview(
  actions: GroupActions, rootId: string, draft: GroupDraft, view: GroupView | undefined,
  audience: string[] | undefined, partner: string | undefined, targets: Targets, t: Translate, permission: string | undefined,
  automatic: { memberId: string; ready: boolean } | undefined,
) {
  const active = !!view && (!!draft.text.trim() || !!draft.uploads.length);
  const ids = active ? recipientOrder(view, audience, false) : [];
  const names = ids.map(id => replyName(targets, id, t));
  const current = active ? {
    automatic: automatic?.ready ? { text: draft.text, memberId: automatic.memberId } : undefined,
    scope: JSON.stringify([sendScope(view), permission]),
    audience: partner ? [replyName(targets, partner, t), ...names].join(' → ') : names.join(', ') || t('groups.replyPicker.mentions'),
    roles: JSON.stringify([view.group.memberRoles, view.group.leader, view.group.playbook, view.group.membershipRevision]),
    permissions: JSON.stringify([permission, view.group.cwd, view.group.exportApprovals, view.group.relayApprovals,
      view.engines?.map(r => [r.memberId, r.scope, r.inherited, r.writable, r.access?.write])]),
    model: view.group.modelRevision ?? 0,
  } : undefined;
  const before = draft.preview;
  // Profile descriptions can change the role match without a group edit.
  // Compare only complete, automatic choices for the same source text.
  const redirected = before?.automatic && current?.automatic &&
    before.automatic.text === current.automatic.text && before.automatic.memberId !== current.automatic.memberId;
  const changed = before && current && (before.scope !== current.scope || redirected);
  useEffect(() => {
    // Keep the old evidence during an outage, a temporary mode change, or an unresolved write.
    if (draft.sending || draft.operation || changed || (!current && (draft.text.trim() || draft.uploads.length)) ||
        (automatic && !automatic.ready && before?.automatic?.text === draft.text) ||
        (current?.audience === before?.audience && before?.scope === current?.scope &&
          current?.automatic?.text === before?.automatic?.text && current?.automatic?.memberId === before?.automatic?.memberId)) return;
    actions.patchDraft(rootId, value => value === draft ? { ...value, preview: current } : value);
  }, [actions, rootId, draft, current, before, changed, automatic]);
  if (!changed) return;
  const reason = before.permissions !== current.permissions ? 'groups.preview.access' :
    redirected || before.roles !== current.roles ? 'groups.preview.roles' : before.model !== current.model ? 'groups.preview.model' : 'groups.preview.rules';
  return {
    detail: current.audience === before.audience
      ? t('groups.preview.unchanged', { reason: t(reason), audience: current.audience })
      : t('groups.preview.change', { reason: t(reason), before: before.audience, after: current.audience }),
    confirm() {
      actions.patchDraft(rootId, value => value !== draft || value.sending ? value : {
        ...value, preview: current, ...(!value.operation && { error: false, errorCode: undefined, errorDiagnostic: undefined }),
      });
    },
  };
}

const supported = new WeakSet<GroupMethods>();

/** Never fall back on an error or drop a negotiated check after a disconnect. */
export async function previewSend(
  remote: GroupMethods, view: GroupView, request: GroupSend, audience: string[] | undefined, partner: string | undefined,
  signal: AbortSignal,
): Promise<GroupSend> {
  if (typeof remote.previewSend !== 'function') {
    if (supported.has(remote)) throw new GroupRouteUnavailable();
    return request;
  }
  signal.throwIfAborted();
  const key = groupKey(view.group);
  let cancel: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(new GroupRouteUnavailable());
    signal.addEventListener('abort', cancel, { once: true });
  });
  const result = await Promise.race([remote.previewSend(key, request), cancelled])
    .finally(() => { if (cancel) signal.removeEventListener('abort', cancel); });
  signal.throwIfAborted();
  if (!result.ok && unavailableMethod(result.error, 'previewSend') && !supported.has(remote)) return request;
  const plan = groupPreviewSchema.safeParse(unwrapGroup(result));
  if (!plan.success) throw new GroupRouteUnavailable();
  supported.add(remote);
  const row = plan.data;
  if (row.group.groupId !== key.groupId || row.group.groupCreatedAt !== key.groupCreatedAt || row.operationId !== request.operationId)
    throw new GroupRouteUnavailable();
  // Natural broadcasts can be capped by the Host. Explicit rounds and
  // mentions are exact. The joint partner is always a separate stage.
  const expected = recipientOrder(view, audience, !!request.round);
  if (!audience && !request.round) expected.splice(row.maxTurns);
  if (partner !== row.partnerId || expected.length !== row.memberIds.length ||
      expected.some((member, i) => row.memberIds[i] !== member)) throw new SendPlanChanged();
  return { ...request, expectedDecision: row.decision };
}
