// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { GroupConversation } from '../../src/client/components/GroupsPanel.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import { previewSend, SendPlanChanged } from '../../src/client/group-preflight.js';
import { groupKey, type GroupView } from '../../src/shared/groups.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import { bots, view } from './group-fixture.js';
import { button, click, field, fill } from './helpers.js';
import en from '../../locale/en.json';

const t = ((key: keyof typeof en.ui, params?: Record<string, unknown>) =>
  en.ui[key].replace(/\{(\w+)\}/g, (_match, k) => String(params?.[k] ?? k))) as PropsLocale<'dsh-bot'>['t'];
const ok = <T,>(value: T) => ({ ok: true as const, value });

function client(remote: Partial<GroupMethods>, group: GroupView) {
  const ctx = new Context(), element = document.createElement('div');
  ctx.provide('remote.dshBot.groups', remote as GroupMethods);
  const actions = createGroupActions(ctx, {});
  document.body.append(element);
  const root = createRoot(element);
  return { actions, element,
    async render(catalog = bots) { await act(async () => root.render(<GroupConversation workspace summary={group} actions={actions} bots={catalog}
      expandedTurns={{}} onExpandTurn={() => {}} onOpenSession={async () => {}} t={t} />)); },
    async close() { await act(async () => root.unmount()); element.remove(); await ctx.fiber.dispose(); } };
}

it.each(['poll', 'preview', 'route', 'admission'] as const)('keeps a two-client draft when the responder changes at %s', async when => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const g = view(), key = groupKey(g.group);
  const [alpha, beta] = g.members;
  if (!alpha || !beta) throw Error('Missing fixture members');
  g.jointReply = true;
  g.group.mode = 'natural';
  g.group.onDemand = true;
  g.group.memberRoles = [{ bot: alpha.bot, role: 'forecast' }];
  const target = () => g.group.memberRoles?.[0]?.bot.botId === 'alpha' ? alpha : beta;
  const decision = () => ({ version: 1 as const, id: String(g.group.revision).repeat(64) });
  const delivered: string[] = [];
  const editMembers = vi.fn<GroupMethods['editMembers']>(async (_, input) => {
    g.group = { ...g.group, revision: 2, memberRoles: input.memberRoles };
    return ok({ operationId: input.operationId, status: 'saved', group: g.group });
  });
  const editor = client({ editMembers }, g);
  const change = () => editor.actions.remote().editMembers(key, {
    operationId: 'edit', expectedRevision: 1, expectedMembershipRevision: 1, members: [alpha.bot, beta.bot],
    memberRoles: [{ bot: beta.bot, role: 'forecast' }],
  });
  const preview = vi.fn<GroupMethods['previewSend']>(async (group, input) => {
    const response = ok({ group, operationId: input.operationId, decision: decision(), memberIds: [target().id], maxTurns: 2 });
    if (when === 'route' && !editMembers.mock.calls.length) await change();
    return response;
  });
  const send = vi.fn<GroupMethods['send']>(async (group, input) => {
    if (when === 'admission' && !editMembers.mock.calls.length) await change();
    if (input.expectedDecision?.id !== decision().id) return { ok: false, error: new RemoteError('dsh-bot/conflict', '', {}) };
    delivered.push(target().id);
    return ok({ id: 'turn', group, operationId: input.operationId, inputMessageId: 'q', inputSeq: 1, mode: 'natural', membershipRevision: 1,
      orderedMemberIds: [target().id], contextThroughSeq: -1, state: 'accepted', requestDigest: 'hash', createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1 });
  });
  const operationReceipt = vi.fn<GroupMethods['operationReceipt']>(async (group, input) =>
    ok({ group, operationId: input.operationId, status: 'absent', membershipRevision: 1 }));
  const writer = client({ previewSend: preview, send, operationReceipt,
    list: async () => ok([g]), view: async () => ok(g) }, g);
  try {
    await writer.render();
    const current = () => writer.actions.draft(g.group.rootSessionId);
    const draft = field(writer.element, t('groups.message'));
    await fill(draft, 'forecast');
    expect(current().preview?.audience).toContain('alpha');
    const submit = () => click(button(writer.element, t('groups.send')));
    if (when === 'poll' || when === 'preview') await change();
    if (when === 'poll') await act(async () => writer.actions.messageView(key).refresh());
    else await submit();
    expect(delivered).toEqual([]);
    expect(draft.value).toEqual('forecast');
    expect(current().operation).toBeUndefined();
    const warning = writer.element.querySelector('[data-group-preview-change]');
    expect(warning?.textContent).toContain('alpha');
    expect(warning?.textContent).toContain('beta');
    expect(button(writer.element, t('groups.send')).disabled).toBe(true);
    await click(button(writer.element, t('groups.preview.confirm')));
    expect(delivered).toEqual([]);
    expect(draft.value).toEqual('forecast');
    await submit();
    expect(delivered).toEqual([beta.id]);
    expect(current().operation).toBeUndefined();
    expect(draft.value).toEqual('');
    expect(editMembers).toHaveBeenCalledOnce();
  } finally { await writer.close(); await editor.close(); }
});

it('rejects an extra joint recipient, stale identity or disappearing preview endpoint without downgrading an active client', async () => {
  const g = view(), key = groupKey(g.group);
  const request = { operationId: 'ask', text: 'question', expectedMembershipRevision: 1 };
  const controller = new AbortController();
  const value = { group: key, operationId: 'ask', decision: { version: 1 as const, id: 'a'.repeat(64) }, memberIds: ['member:alpha'], maxTurns: 2 };
  const query = vi.fn<GroupMethods['previewSend']>(async () => ok(value));
  const remote = { previewSend: query } as unknown as GroupMethods;
  const read = () => previewSend(remote, g, request, ['member:alpha'], undefined, controller.signal);
  query.mockResolvedValueOnce(ok({ ...value, partnerId: 'member:beta' }));
  await expect(read()).rejects.toBeInstanceOf(SendPlanChanged);
  query.mockResolvedValueOnce(ok({ ...value, group: { ...key, groupCreatedAt: 4 } }));
  await expect(read()).rejects.toThrow();
  await expect(read()).resolves.toMatchObject({ expectedDecision: value.decision });
  query.mockResolvedValueOnce({ ok: false, error: new RemoteError('gateway/invocation-unavailable', '', { endpoint: 'dshBot.groups/previewSend' }) });
  await expect(read()).rejects.toThrow();
  await expect(previewSend({} as GroupMethods, g, request, [], undefined, controller.signal)).resolves.toBe(request);
});

it('abandons a pending preview when the group is closed', async () => {
  const controller = new AbortController();
  const remote = { previewSend: vi.fn(() => new Promise(() => {})) } as unknown as GroupMethods;
  const pending = previewSend(remote, view(), { operationId: 'close', expectedMembershipRevision: 1, text: 'check' },
    ['member:alpha'], undefined, controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow('unconfirmed');
});

it('requires review when an unchanged automatic draft moves after a Bot profile edit, not during loading or explicit edits', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const g = view();
  g.group.mode = 'natural';
  g.group.onDemand = true;
  g.jointReply = true;
  const profiles = (forecast: string) => bots.map(bot => ({
    ...bot, description: bot.id === forecast ? 'forecast' : 'accounting',
  }));
  const writer = client({ list: async () => ok([g]), view: async () => ok(g) }, g);
  const warning = () => writer.element.querySelector('[data-group-preview-change]');
  const draft = () => writer.actions.draft(g.group.rootSessionId);
  try {
    await writer.render([]);
    const input = field(writer.element, t('groups.message'));
    await fill(input, 'forecast');
    const label = () => writer.element.querySelector('[data-group-reply-picker]')?.textContent;
    expect(label()).toContain(t('groups.replyPicker.demand'));
    await writer.render(profiles('beta'));
    expect(label()).not.toContain(t('groups.replyPicker.demand'));
    expect(warning()).toBeNull();
    expect(draft().preview?.automatic?.memberId).toBe('member:beta');
    await writer.render(profiles('beta').map(row => ({ ...row, updatedAt: row.updatedAt + 10 })));
    expect(warning()).toBeNull();
    await writer.render([]);
    await writer.render(profiles('alpha'));
    expect(warning()?.textContent).toContain('beta');
    expect(warning()?.textContent).toContain('alpha');
    expect(button(writer.element, t('groups.send')).disabled).toBe(true);
    await click(button(writer.element, t('groups.preview.confirm')));
    expect(input.value).toBe('forecast');
    expect(warning()).toBeNull();
    await fill(input, 'accounting');
    expect(draft().preview?.automatic?.memberId).toBe('member:beta');
    expect(warning()).toBeNull();
    await act(async () => writer.actions.patchDraft(g.group.rootSessionId, value => ({
      ...value, temporaryReply: { membershipRevision: 1, target: { kind: 'member', memberId: 'member:alpha' } },
    })));
    expect(draft().preview?.automatic).toBeUndefined();
    await writer.render(profiles('beta'));
    expect(warning()).toBeNull();
    expect(draft().text).toBe('accounting');
  } finally { await writer.close(); }
});

it('exposes the pending submission while preflight is in flight and clears it on failure', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const g = view();
  g.group.mode = 'natural';
  g.messages = [];
  g.jointReply = true;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const send = vi.fn<GroupMethods['send']>();
  const writer = client({ send, list: async () => ok([g]), view: async () => ok(g),
    previewSend: async () => { await gate; throw Error('offline'); } }, g);
  try {
    await writer.render();
    const empty = () => writer.element.querySelector('[data-group-empty-conversation]');
    expect(empty()?.textContent).toBe(t('groups.emptyConversation'));
    const draft = field(writer.element, t('groups.message'));
    await fill(draft, 'forecast');
    const submit = button(writer.element, t('groups.send'));
    await click(submit);
    const status = () => writer.element.querySelector('[data-group-submitting][role="status"]');
    expect(status()?.textContent).toBe(t('groups.submitting'));
    expect(empty()).toBeNull();
    expect(submit.disabled).toBe(true);
    await act(async () => release());
    expect(status()).toBeNull();
    expect(empty()?.textContent).toBe(t('groups.emptyConversation'));
    expect(draft.value).toBe('forecast');
    expect(send).not.toHaveBeenCalled();
  } finally { release(); await writer.close(); }
});
