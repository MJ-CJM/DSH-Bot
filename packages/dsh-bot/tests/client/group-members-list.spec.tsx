// @vitest-environment jsdom
import { required } from '../fixtures/required.js';
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { expect, it, vi } from 'vitest';
import { GroupMembersList, GroupMembersView } from '../../src/client/components/GroupOverview.js';
import { taskState } from '../../src/client/components/TaskRecord.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import type { GroupDelivery, GroupSummary, GroupView } from '../../src/shared/groups.js';
import type { BotRecord } from '../../src/shared/schema.js';
import { bots, view } from './group-fixture.js';
import { click } from './helpers.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';

async function fixture(language: 'en' | 'zh' = 'en', onEdit?: (view: GroupView) => void) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ctx = new Context();
  let data: GroupView = view(), registry: BotRecord[] = bots.map((bot, i) => ({ ...bot, description: `Responsibility ${i}` }));
  const remote = { view: vi.fn(async () => ({ ok: true, value: data })), list: vi.fn(async () => ({ ok: true, value: [] })) };
  ctx.provide('remote.dshBot.groups', remote as unknown as GroupMethods);
  const actions = createGroupActions(ctx, {}), onOpenBot = vi.fn();
  const createView = actions.createView;
  const stores: ReturnType<typeof createView>[] = [];
  vi.spyOn(actions, 'createView').mockImplementation(key => {
    const store = createView(key); vi.spyOn(store, 'dispose'); stores.push(store); return store;
  });
  const followup = { summary: vi.fn(), page: vi.fn() };
  actions.followUp = followup as unknown as NonNullable<typeof actions.followUp>;
  const t = ((key: keyof typeof en.ui, params?: Record<string, unknown>) => (language === 'en' ? en : zh).ui[key]
    .replace(/\{(\w+)\}/g, (_match, name) => String(params?.[name] ?? name))) as PropsLocale<'dsh-bot'>['t'];
  const element = document.createElement('main'), root = createRoot(element);
  let summary: GroupSummary = data;
  const render = (strict = false) => act(async () => {
    const list = <GroupMembersList summary={summary} actions={actions} bots={registry} onOpenBot={onOpenBot} onEdit={onEdit} t={t} />;
    root.render(strict ? <StrictMode>{list}</StrictMode> : list);
  });
  return { element, remote, actions, stores, onOpenBot, followup, t, render,
    data: () => data,
    bots: () => registry,
    setBots(value: BotRecord[]) { registry = value; },
    async navigate(value: GroupSummary) { summary = value; await render(); },
    async refresh() { await act(async () => { await stores.at(-1)?.refresh(); }); },
    async close() { await act(async () => root.unmount()); await ctx.fiber.dispose(); },
  };
}

it.each(['en', 'zh'] as const)('%s member views distinguish an unsent reply from a failed execution', async language => {
  const f = await fixture(language);
  const full = document.createElement('div'), root = createRoot(full);
  try {
    const data = f.data(), member = required(data.members[0]);
    data.turns.push({ id: 'turn:review', group: member.group, operationId: 'op:review', requestDigest: 'digest', inputMessageId: 'msg',
      createdAt: 1, updatedAt: 1, revision: 1, schemaVersion: 1, membershipRevision: 1, orderedMemberIds: [member.id],
      mode: 'natural', contextThroughSeq: 1, state: 'partial' });
    const held: GroupView['deliveries'][number] = { id: 'held', turnId: 'turn:review', memberId: member.id, ordinal: 0,
      bot: member.bot, botRevision: 1, presetId: 'bot-alpha', contextOutputMessageIds: [], contextTruncated: false,
      state: 'failed', reasonCode: 'export-approval-required', exportFlowId: '3776dd87-b30b-462b-8c3d-bd300da5202f' };
    data.deliveries = [held];
    await f.render();
    await vi.waitFor(() => expect(f.element.querySelectorAll('[data-group-member]')).toHaveLength(2));
    const verify = async (label: string, taskLabel = label) => {
      await f.refresh();
      await act(async () => root.render(<GroupMembersView view={data} bots={f.bots()} t={f.t} />));
      expect(taskState(data.group, data.turns, data.deliveries, f.t)).toBe(taskLabel);
      for (const host of [full, f.element]) {
        const row = required(host.querySelector('[data-group-member="member:alpha"]'));
        expect(row.textContent).toContain(label);
        expect(row.textContent).not.toContain(f.t('groups.failed'));
        if (host === f.element && label !== f.t('execution.nativeDenied')) expect(row.getAttribute('data-group-member-state')).toBe('review');
      }
    };
    await verify(f.t('groups.export.pending'));
    data.group.membershipRevision++;
    await verify(f.t('groups.export.expiredStatus'));
    data.deliveries = [{ ...held, staleExportClosedAt: 2 }];
    await verify(f.t('groups.export.expiredClosed'));
    data.deliveries = [{ ...held, reasonCode: 'export-rejected' }];
    await verify(f.t('groups.export.rejected'));
    data.deliveries.push({ ...held, id: 'unrelated-failure', memberId: 'member:beta', reasonCode: 'native-failure', exportFlowId: undefined });
    expect(taskState(data.group, data.turns, data.deliveries, f.t)).toBe(f.t('groups.partial'));
    data.deliveries = [{ ...held, reasonCode: 'native-approval-denied', exportFlowId: undefined }];
    await verify(f.t('execution.nativeDenied'), f.t('groups.partial'));
  } finally { await act(async () => root.unmount()); await f.close(); }
});

it('uses all 16 roster places and hides roster edits on archived or automatic groups', async () => {
  const onEdit = vi.fn(), f = await fixture('zh', onEdit);
  try {
    const data = f.data(), owner = required(data.members[0]);
    for (let n = 2; n < 16; n++) data.members.push({ ...owner, id: `member-${n}`, bot: { ...owner.bot, botId: `bot-${n}` }, order: n, enabled: false });
    await f.render();
    const entry = () => f.element.querySelector<HTMLButtonElement>('[data-group-edit-members]');
    expect(entry()?.textContent).toBe(f.t('groups.roster.editInline'));
    await click(required(entry()));
    expect(onEdit).toHaveBeenCalledExactlyOnceWith(data);
    data.group.archived = true;
    await f.refresh();
    expect(entry()).toBeNull();
    data.group.archived = false;
    data.group.supergroup = { workId: 'work', originSessionId: 'origin', originMessageId: 'input',
      owner: owner.bot, readers: [owner.bot], expiresAt: 1000 };
    await f.refresh();
    expect(entry()).toBeNull();
  } finally { await f.close(); }
});

it.each(['en', 'zh'] as const)('%s compact members preserve real roles, state and model sources and only navigate exact Bots', async language => {
  const f = await fixture(language);
  try {
    const data = f.data(), alpha = data.members[0], beta = data.members[1];
    if (!alpha || !beta) throw new Error('Missing roster');
    data.group.memberModelSelections = [{ memberId: alpha.id, modelSelection: { provider: 'native-provider', model: 'member-model' } }];
    data.members.push({ ...alpha, id: 'removed-member', enabled: false, removedAt: 10 });
    const delivery: GroupDelivery = { id: 'real-delivery', turnId: 'real-turn', memberId: alpha.id, ordinal: 0,
      bot: alpha.bot, botRevision: 1, presetId: 'bot-alpha', contextOutputMessageIds: [], contextTruncated: false,
      state: 'completed', startedAt: 10 };
    data.deliveries = [delivery, { ...delivery, id: 'wrong-generation', bot: { ...alpha.bot, botCreatedAt: 999 }, state: 'running', startedAt: 20 }];
    await f.render();
    await vi.waitFor(() => expect(f.element.querySelectorAll('[data-group-member]')).toHaveLength(2));
    const row = f.element.querySelector('[data-group-member="member:alpha"]');
    expect(row?.textContent).toContain('Responsibility 0');
    expect(row?.textContent).toContain('native-provider / member-model');
    expect(row?.textContent).toContain(f.t('groups.modelSourceMember'));
    expect(row?.getAttribute('data-group-member-state')).toBe('completed');
    expect(row?.querySelector('[data-bot-avatar]')?.getAttribute('data-avatar-variant')).toBe('glasses');
    expect(f.element.querySelector('[data-group-member="member:beta"]')?.textContent).toContain(f.t('groups.modelSourceDsh'));
    const navigate = row?.querySelector('button');
    if (!navigate) throw new Error('Missing existing Bot navigation');
    const { name, id } = required(f.bots()[0]);
    const label = `${name} · ${id} · ${f.t('chat.profile')}`;
    expect(navigate.getAttribute('aria-label')).toBe(label);
    expect(navigate.title).toBe(label);
    await click(navigate);
    expect(f.onOpenBot).toHaveBeenCalledExactlyOnceWith(f.bots()[0]);
    expect(f.followup.summary).not.toHaveBeenCalled(); expect(f.followup.page).not.toHaveBeenCalled();
    expect(f.element.querySelector('[data-follow-up]')).toBeNull();
    expect(f.element.querySelector('[data-group-overview]')).toBeNull();
    expect(f.element.querySelector('table, input, textarea, [data-group-statistics]')).toBeNull();
  } finally { await f.close(); }
});

it('checks the independent profile read before opening a cached group member', async () => {
  const f = await fixture();
  try {
    f.actions.readMemberProfile = vi.fn().mockRejectedValue(new Error('unavailable'));
    await f.render();
    const link = f.element.querySelector<HTMLButtonElement>('[data-group-member="member:alpha"] button');
    if (!link) throw new Error('Missing profile link');
    await click(link);
    expect(f.actions.readMemberProfile).toHaveBeenCalledWith(f.bots()[0]);
    expect(f.onOpenBot).not.toHaveBeenCalled();
    expect(f.element.querySelector('[role="alert"]')?.textContent).toBe(f.t('errors.detailMissing'));
  } finally { await f.close(); }
});

it('a recreated Bot cannot supply a removed incarnation’s face, role, model or navigation', async () => {
  const f = await fixture();
  try {
    const original = f.bots()[0];
    if (!original) throw new Error('Missing original Bot');
    f.data().messages.push({ id: 'historical-alpha', seq: 2, at: 2, text: 'Public reply', turnId: 'old-turn',
      speaker: { bot: { botId: original.id, botCreatedAt: original.createdAt }, name: 'Original expert', avatar: '🧪' } });
    f.setBots([{ ...original, createdAt: 999, name: 'Wrong replacement', description: 'Private replacement role', model: { provider: 'replacement', model: 'private-model' } }]);
    await f.render();
    await vi.waitFor(() => expect(f.element.querySelector('[data-group-members-list]')).toBeTruthy());
    const row = f.element.querySelector('[data-group-member="member:alpha"]');
    expect(row?.textContent).toContain('Original expert');
    expect(row?.textContent).not.toContain('Wrong replacement');
    expect(row?.textContent).not.toContain('Private replacement role');
    expect(row?.textContent).not.toContain('private-model');
    expect(row?.getAttribute('data-group-member-state')).toBe('unavailable');
    expect(row?.querySelector('[data-bot-avatar]')?.textContent).toBe('🧪');
    expect(row?.querySelector('button[aria-label$="Profile"]')).toBeNull();
    expect(row?.querySelector('button[aria-haspopup="menu"]')).toBeTruthy();
  } finally { await f.close(); }
});

it('retains a labelled prior roster on disconnection and disposes its view on a generation change', async () => {
  const f = await fixture();
  try {
    await f.render();
    await vi.waitFor(() => expect(f.element.querySelector('[data-group-members-list]')).toBeTruthy());
    f.remote.view.mockRejectedValueOnce(new Error('Disconnected')); await f.refresh();
    expect(f.element.querySelector('[role="alert"]')?.textContent).toContain(f.t('groups.disconnected'));
    expect(f.element.querySelectorAll('[data-group-member]')).toHaveLength(2);
    await f.navigate({ ...f.data(), group: { ...f.data().group, createdAt: 999 } });
    expect(f.stores[0]?.dispose).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(f.element.querySelector('[role="alert"]')).toBeTruthy());
    expect(f.element.querySelector('[data-group-member]')).toBeNull();
  } finally { await f.close(); }
  expect(f.stores[1]?.dispose).toHaveBeenCalledOnce();
});

it('recreates a usable view after a strict effect replay and releases every view on exit', async () => {
  const f = await fixture();
  try {
    await f.render(true);
    await vi.waitFor(() => expect(f.element.querySelectorAll('[data-group-member]')).toHaveLength(2));
    expect(f.stores).toHaveLength(2);
    expect(f.stores[0]?.dispose).toHaveBeenCalledOnce();
    expect(f.stores[1]?.dispose).not.toHaveBeenCalled();
  } finally { await f.close(); }
  expect(f.stores[1]?.dispose).toHaveBeenCalledOnce();
});

it('compact member menu opens one direct removal dialog even for an unavailable member', async () => {
  const f = await fixture();
  try {
    const data = f.data(), owner = data.members[0];
    if (!owner) throw new Error('Missing member fixture');
    data.members.push({ ...owner, id: 'missing-member', bot: { botId: 'deleted-bot', botCreatedAt: 1 }, order: 2 });
    await f.render();
    const row = f.element.querySelector('[data-group-member="missing-member"]');
    const menu = row?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    expect(menu).toBeTruthy();
    if (!menu || !row) throw new Error('Missing member action menu');
    await click(menu);
    const remove = [...row.querySelectorAll('button')].find(button => button.textContent === f.t('groups.roster.remove'));
    expect(remove).toBeTruthy();
    if (!remove) throw new Error('Missing remove action');
    await click(remove);
    expect(f.element.querySelectorAll('[data-member-removal]')).toHaveLength(1);
    expect(f.element.querySelectorAll('dialog')).toHaveLength(1);
    expect(f.element.querySelector('[data-member-removal]')?.textContent).toContain('deleted-bot');
  } finally { await f.close(); }
});

it('asks for a full DSH restart instead of a refresh once the group definitions stay withdrawn', async () => {
  const f = await fixture('zh');
  try {
    await f.render();
    await vi.waitFor(() => expect(f.element.querySelector('[data-group-members-list]')).toBeTruthy());
    const withdrawn = new RemoteError('gateway/definition-unavailable', 'its strict definition was withdrawn and SRC fallback is forbidden', { endpoint: 'dshBot.groups/view' });
    f.remote.view.mockRejectedValueOnce(withdrawn).mockRejectedValueOnce(withdrawn);
    await f.refresh();
    // One withdrawn read can be an in-process reload: keep the ordinary notice and its refresh button.
    expect(f.element.querySelector('[role="alert"]')?.textContent).toContain(f.t('groups.disconnected'));
    await f.refresh();
    const alert = f.element.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe(f.t('errors.restartRequired'));
    expect(alert?.querySelector('button')).toBeNull();
    expect(f.element.textContent).not.toContain(f.t('groups.disconnected'));
    expect(f.element.querySelectorAll('[data-group-member]')).toHaveLength(2);
    await f.refresh();
    expect(f.element.querySelector('[role="alert"]')).toBeNull();
  } finally { await f.close(); }
});
