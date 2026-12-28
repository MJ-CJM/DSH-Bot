// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { GroupMembersList, GroupMembersView, GroupOverview, type GroupOverviewSection } from '../../src/client/components/GroupOverview.js';
import { GroupEditor } from '../../src/client/components/GroupsPanel.js';
import { PageRestartContext } from '../../src/client/restart-required.js';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { RosterManagement } from '../../src/client/components/RosterManagement.js';
import { SettingsDrafts, useSettingsNavigation } from '../../src/client/components/SettingsNavigation.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import { GROUP_PLAYBOOK_MAX_BYTES, type GroupRecord, type GroupView } from '../../src/shared/groups.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import { bots as fixtureBots, view } from './group-fixture.js';
import { bot, button, click, fill } from './helpers.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

const makeT = (language: 'en' | 'zh') =>
  ((key: keyof typeof en.ui, params?: Record<string, unknown>) =>
    (language === 'en' ? en : zh).ui[key].replace(/\{(\w+)\}/g, (_match, name) => String(params?.[name] ?? name))) as PropsLocale<'dsh-bot'>['t'];

async function mountNode(node: React.ReactNode) {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () => root.render(node));
  return {
    container,
    render: (next: React.ReactNode) => act(async () => root.render(next)),
  };
}

describe('Manual group creation & settings collaboration UI', () => {
  it.each(['en', 'zh'] as const)('GroupEditor (%s) exposes routing mode & per-member roles directly, enforces 4 KiB playbook limit, and submits collaboration fields', async (language) => {
    const t = makeT(language);
    const records = [bot({ id: 'lead', name: 'Coordinator' }), bot({ id: 'checker', name: 'Checker' })];
    const onSave = vi.fn<Parameters<typeof GroupEditor>[0]['onSave']>(async () => {});
    const app = await mountNode(<GroupEditor bots={records} onSave={onSave} onCancel={() => {}} t={t} />);

    // Routing and member roles are one click away under More settings (review 2026-12-02 U2).
    const routing = app.container.querySelector('[data-group-routing-section]');
    expect(routing).not.toBeNull();
    expect(routing?.closest('[data-group-create-more]')).not.toBeNull();
    expect(app.container.querySelector('[data-group-history-consent]')).toBeNull();

    const memberChecks = [...app.container.querySelectorAll<HTMLInputElement>('fieldset:first-of-type input[type="checkbox"]')];
    for (const check of memberChecks) await click(check);

    const leadRoleInput = app.container.querySelector('[data-editor-member-role="lead"]') as HTMLInputElement;
    const checkerRoleInput = app.container.querySelector('[data-editor-member-role="checker"]') as HTMLInputElement;
    expect(leadRoleInput).not.toBeNull();
    expect(checkerRoleInput).not.toBeNull();
    await fill(leadRoleInput, 'Lead planner');
    await fill(checkerRoleInput, 'Evidence verifier');

    // Open optional collaboration <details> and verify oversized playbook blocks save.
    const playbookArea = app.container.querySelector('[data-group-editor-playbook]') as HTMLTextAreaElement;
    const starterInput = app.container.querySelector('[data-group-editor-starter]') as HTMLInputElement;

    await fill(playbookArea, 'x'.repeat(GROUP_PLAYBOOK_MAX_BYTES + 1));
    expect(button(app.container, t('groups.createSubmit')).disabled).toBe(true);
    expect(app.container.querySelector('[data-group-save-hint]')?.textContent).toContain(
      t('groups.saveRequirement.playbookMax', { max: GROUP_PLAYBOOK_MAX_BYTES }),
    );

    await fill(playbookArea, 'Break down first, verify claims second.');
    await fill(starterInput, 'Analyze this proposal carefully.');
    expect(button(app.container, t('groups.createSubmit')).disabled).toBe(false);

    await click(button(app.container, t('groups.createSubmit')));
    expect(onSave).toHaveBeenCalledOnce();
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      mode: 'natural',
      onDemand: true,
      memberRoles: [
        { bot: { botId: 'lead', botCreatedAt: 1 }, role: 'Lead planner' },
        { bot: { botId: 'checker', botCreatedAt: 1 }, role: 'Evidence verifier' },
      ],
      playbook: 'Break down first, verify claims second.',
      starterPrompt: 'Analyze this proposal carefully.',
      historyConfirmed: true,
    });
  });

  it('GroupMembersList & GroupMembersView show group-scoped roles only for exact Bot incarnations', async () => {
    const t = makeT('en');
    const data = view();
    data.group.memberRoles = [{ bot: { botId: 'alpha', botCreatedAt: 1 }, role: 'Research Coordinator' }];
    const ctx = new Context();
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: data }),
      list: async () => ({ ok: true, value: [] }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    cleanups.push(() => ctx.fiber.dispose());

    const compact = await mountNode(<GroupMembersList summary={data} actions={actions} bots={fixtureBots} onOpenBot={() => {}} t={t} />);
    await vi.waitFor(() => expect(compact.container.querySelector('[data-group-member-role="member:alpha"]')).not.toBeNull());
    expect(compact.container.querySelector('[data-group-member-role="member:alpha"]')?.textContent).toBe('Role: Research Coordinator');
    expect(compact.container.querySelector('[data-group-member-role="member:beta"]')).toBeNull();
    // Sidecar contract still forbids inputs/tables inside GroupMembersList.
    expect(compact.container.querySelector('table, input, textarea, [data-group-statistics]')).toBeNull();

    const overview = await mountNode(<GroupMembersView view={data} bots={fixtureBots} actions={actions} t={t} />);
    expect(overview.container.querySelector('[data-group-member-role="member:alpha"]')?.textContent).toBe('Role: Research Coordinator');
    expect(overview.container.querySelector('[data-group-member-role="member:beta"]')).toBeNull();
  });

  it('RosterManagement edits and clears memberRoles without historyConsent and guards unsaved drafts', async () => {
    const t = makeT('en');
    const data = view();
    data.group.memberRoles = [{ bot: { botId: 'alpha', botCreatedAt: 1 }, role: 'Initial Lead' }];
    const editMembers = vi.fn(async (_key: unknown, input: { operationId: string; memberRoles?: Array<{ bot: { botId: string; botCreatedAt: number }; role: string }> }) => {
      data.group = { ...data.group, revision: data.group.revision + 1, memberRoles: input.memberRoles ?? [] };
      return { ok: true as const, value: { operationId: input.operationId, status: 'saved' as const, group: data.group } };
    });
    const actions = {
      remote: () => ({ editMembers, view: async () => ({ ok: true, value: data }) }),
      refreshRoster: vi.fn(async () => {}),
      memberEdits: new Map(),
    } as unknown as Parameters<typeof RosterManagement>[0]['actions'];

    const onClose = vi.fn();
    function Harness() {
      const nav = useSettingsNavigation(t);
      return (
        <SettingsDrafts.Provider value={nav.registry}>
          <button type="button" data-parent-leave="" onClick={() => nav.leave(onClose)}>
            Leave
          </button>
          <RosterManagement initial={data} actions={actions} bots={fixtureBots} onClose={onClose} t={t} />
          {nav.confirmation}
        </SettingsDrafts.Provider>
      );
    }

    const app = await mountNode(<Harness />);
    expect(button(app.container, t('integrations.save')).disabled).toBe(true);

    const alphaRole = app.container.querySelector('[data-roster-member-role="alpha"]') as HTMLInputElement;
    expect(alphaRole.value).toBe('Initial Lead');
    await fill(alphaRole, 'Routing Chief');

    expect(button(app.container, t('integrations.save')).disabled).toBe(false);
    expect(app.container.textContent).toContain(t('groups.roster.roleSummary'));

    // Unsaved draft prompt appears on parent leave, and cancelling stays in editor.
    await click(app.container.querySelector('[data-parent-leave]') as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
    expect(app.container.querySelectorAll('dialog')).toHaveLength(2);
    await click(button(app.container, t('navigation.keepEditing')));

    await click(button(app.container, t('integrations.save')));
    expect(editMembers).toHaveBeenCalledOnce();
    const sent = editMembers.mock.calls[0]?.[1] as { memberRoles?: unknown[]; historyConfirmed?: boolean };
    expect(sent.historyConfirmed).toBeUndefined();
    expect(sent.memberRoles).toEqual([{ bot: { botId: 'alpha', botCreatedAt: 1 }, role: 'Routing Chief' }]);

    // Remount and clear the role -> sends memberRoles: [].
    const app2 = await mountNode(<RosterManagement initial={data} actions={actions} bots={fixtureBots} onClose={onClose} t={t} />);
    await fill(app2.container.querySelector('[data-roster-member-role="alpha"]') as HTMLInputElement, '');
    await click(button(app2.container, t('integrations.save')));
    expect(editMembers).toHaveBeenCalledTimes(2);
    const secondCall = editMembers.mock.calls[1]?.[1] as { memberRoles?: unknown[] } | undefined;
    expect(secondCall?.memberRoles).toEqual([]);
  });

  it('edits the group default only on save, preserves the base rule, and refuses to rebase stale drafts', async () => {
    const t = makeT('zh');
    const current = view();
    current.group = { ...current.group, mode: 'natural', onDemand: true, replyMode: { kind: 'all' } };
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    const setReplyMode = vi.fn<GroupMethods['setReplyMode']>(async (_key, input) => {
      current.group = { ...current.group, replyMode: input.replyMode ?? undefined, revision: current.group.revision + 1 };
      return { ok: true, value: current.group };
    });
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: current }),
      list: async () => {
        const { turns: _t, deliveries: _d, messages: _m, hasEarlier: _h, ...summary } = current;
        return { ok: true, value: [summary] };
      },
      setReplyMode,
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const key = { groupId: current.group.id, groupCreatedAt: current.group.createdAt };
    const app = await mountNode(<GroupOverview summary={current} actions={actions} bots={fixtureBots} section="rules" showTabs={false} showHeader={false} t={t} />);
    const select = app.container.querySelector('[data-group-default-reply]') as HTMLSelectElement;
    expect(select.closest('details')).toBeNull();
    expect(app.container.querySelector<HTMLDetailsElement>('[data-group-advanced-rules]')?.open).toBe(false);
    const save = app.container.querySelector('[data-group-default-save]') as HTMLButtonElement;
    expect(select.value).toBe('all');
    expect(save.disabled).toBe(true);
    await fill(select, 'member');
    expect(app.container.querySelector<HTMLFieldSetElement>('[data-group-collaboration-settings]')?.disabled).toBe(true);
    expect(save.disabled).toBe(true);
    await fill(app.container.querySelector('[data-group-default-member]') as HTMLSelectElement, 'bot:member:beta');
    expect(setReplyMode).not.toHaveBeenCalled();
    expect(app.container.querySelector('[data-group-default-active]')?.textContent).toContain(t('groups.replyPicker.all'));
    await click(save);
    expect(setReplyMode).toHaveBeenCalledWith(key, { expectedRevision: 1, replyMode: { kind: 'member', memberId: 'member:beta' } });
    expect(app.container.querySelector('[data-group-default-active]')?.textContent).toContain('Same name (beta)');
    expect(app.container.querySelector<HTMLFieldSetElement>('[data-group-collaboration-settings]')?.disabled).toBe(false);
    await fill(select, 'mentions');
    current.group = { ...current.group, revision: current.group.revision + 1 };
    await act(async () => actions.refreshRoster(key));
    expect(save.disabled).toBe(true);
    expect(app.container.textContent).toContain(t('groups.replyPicker.changed'));
    await fill(select, 'default');
    await click(save);
    expect(setReplyMode.mock.calls[1]?.[1]).toEqual({ expectedRevision: 3, replyMode: null });
    expect(app.container.querySelector('[data-group-default-active]')?.textContent).toContain(t('groups.replyPicker.demand'));
  });

  it('keeps the selected fallback if an older Host refuses automatic routing', async () => {
    const t = makeT('en');
    const current = view();
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    const setReplyMode = vi.fn<GroupMethods['setReplyMode']>().mockRejectedValue(new Error('unsupported parameter'));
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: current }), list: async () => ({ ok: true, value: [] }), setReplyMode,
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const app = await mountNode(<GroupOverview summary={current} actions={actions} bots={fixtureBots} section="rules" t={t} />);
    const select = app.container.querySelector('[data-group-default-reply]') as HTMLSelectElement;
    expect(select.value).toBe('default');
    expect(app.container.textContent).toContain(t('groups.replyPicker.requiredRule'));
    await fill(select, 'automatic');
    await click(app.container.querySelector('[data-group-default-save]') as HTMLButtonElement);
    expect(setReplyMode.mock.calls[0]?.[1]).toEqual({ expectedRevision: 1, replyMode: null, automatic: true });
    expect(setReplyMode).toHaveBeenCalledOnce();
    expect(app.container.textContent).toContain(t('groups.replyPicker.autoFailed'));
    expect(app.container.querySelector('[data-group-default-active]')?.textContent).toContain(t('groups.mention'));
  });

  it('GroupOverview exposes three tabs, saves mode+onDemand+playbook+starter in one edit, supports inline roster roles, and keeps settings clean', async () => {
    const t = makeT('zh');
    let current: GroupView = view();
    current.group = { ...current.group, mode: 'natural', onDemand: true, replyMode: { kind: 'all' }, playbook: 'Old playbook', starterPrompt: 'Old starter' };
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());

    const edit = vi.fn<GroupMethods['edit']>(async (_key, input) => {
      const record: GroupRecord = {
        ...current.group,
        name: input.name,
        mode: input.mode,
        ...(input.onDemand !== undefined ? { onDemand: input.onDemand } : {}),
        ...(input.playbook === null ? {} : input.playbook !== undefined ? { playbook: input.playbook } : current.group.playbook ? { playbook: current.group.playbook } : {}),
        ...(input.starterPrompt === null
          ? {}
          : input.starterPrompt !== undefined
            ? { starterPrompt: input.starterPrompt }
            : current.group.starterPrompt
              ? { starterPrompt: current.group.starterPrompt }
              : {}),
        revision: current.group.revision + 1,
      };
      if (input.leader) record.leader = input.leader;
      if (input.supervision!==undefined) record.supervision=input.supervision;
      if (input.leader === null) delete record.leader;
      if (input.playbook === null) delete record.playbook;
      if (input.starterPrompt === null) delete record.starterPrompt;
      current = { ...current, group: record };
      return { ok: true, value: record };
    });

    const editMembers = vi.fn<GroupMethods['editMembers']>(async (_key, input) => {
      const group: GroupRecord = {
        ...current.group,
        revision: current.group.revision + 1,
        membershipRevision: current.group.membershipRevision + 1,
        ...(input.memberRoles !== undefined ? { memberRoles: input.memberRoles } : {}),
      };
      current = { ...current, group };
      return { ok: true, value: { operationId: input.operationId, status: 'saved', group } };
    });

    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: current }),
      list: async () => {
        const { turns: _t, deliveries: _d, messages: _m, hasEarlier: _h, ...sum } = current;
        return { ok: true, value: [sum] };
      },
      edit,
      editMembers,
      getExportApprovalSettings: async () => ({
        ok: true,
        value: { groupRevision: current.group.revision, membershipRevision: current.group.membershipRevision, readers: [], eligibleBots: [], enabledBots: [], canEnable: false },
      }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});

    const onLeave = vi.fn();
    function Harness() {
      const [section, setSection] = useState<GroupOverviewSection>('members');
      const nav = useSettingsNavigation(t);
      return (
        <SettingsDrafts.Provider value={nav.registry}>
          <button type="button" data-test-leave="" onClick={() => nav.leave(onLeave)}>
            Leave
          </button>
          <GroupOverview
            summary={current}
            actions={actions}
            bots={fixtureBots}
            section={section}
            onSectionChange={(next) => nav.leave(() => setSection(next))}
            t={t}
          />
          {nav.confirmation}
        </SettingsDrafts.Provider>
      );
    }

    const app = await mountNode(<Harness />);
    await vi.waitFor(() => expect(app.container.querySelector('[data-group-overview]')).not.toBeNull());

    // Unified tabs in exact order; materials joined management in the desktop run of 2026-12-02.
    const tabLabels = [...app.container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim());
    expect(tabLabels).toEqual([
      t('groups.view.members'),
      t('botMode.materials'),
      t('groups.view.settings'),
    ]);

    // Inline member role editing inside Members & roles tab renders no dialog and saves via editMembers.
    await click(app.container.querySelector('[data-group-edit-members]') as HTMLElement);
    expect(app.container.querySelector('dialog, [role="dialog"]')).toBeNull();
    expect(app.container.querySelector('[data-roster-inline]')).not.toBeNull();
    await fill(app.container.querySelector('[data-roster-member-role="alpha"]') as HTMLInputElement, '调研统筹');
    await click(button(app.container, t('groups.roster.saveInline')));
    await vi.waitFor(() => expect(app.container.querySelector('[data-roster-inline]')).toBeNull());
    expect(editMembers).toHaveBeenCalledOnce();
    expect(editMembers.mock.calls[0]?.[1]?.memberRoles).toEqual([{ bot: { botId: 'alpha', botCreatedAt: 1 }, role: '调研统筹' }]);

    // Open advanced rules in Settings: all 4 fields share one draft and save in ONE edit call.
    await click(button(app.container, t('groups.view.settings')));
    await vi.waitFor(() => expect(app.container.querySelector('[data-group-collaboration-settings]')).not.toBeNull());
    const advanced = app.container.querySelector('[data-group-advanced-rules]') as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
    expect(app.container.querySelector('[data-group-settings-mode]')?.closest('details')).toBeNull();
    expect(app.container.querySelector('[data-group-collaboration-save]')?.closest('details')).toBeNull();
    expect(advanced.querySelector('[data-group-settings-playbook]')).not.toBeNull();
    await click(advanced.querySelector('summary') as HTMLElement);
    expect(advanced.open).toBe(true);
    expect(app.container.querySelector('[data-group-routing-hint]')?.textContent).toBe(t('groups.replyPicker.override', { name: t('groups.replyPicker.all') }));

    const playbookArea = app.container.querySelector('[data-group-settings-playbook]') as HTMLTextAreaElement;
    const starterInput = app.container.querySelector('[data-group-settings-starter]') as HTMLInputElement;
    const saveBtn = app.container.querySelector('[data-group-collaboration-save]') as HTMLButtonElement;
    expect(playbookArea.value).toBe('Old playbook');
    expect(starterInput.value).toBe('Old starter');
    expect(saveBtn.disabled).toBe(true);

    // Toggle onDemand + edit playbook & starter without firing any immediate edit call.
    const behavior = app.container.querySelector('[data-group-settings-mode]') as HTMLSelectElement;
    expect(behavior.value).toBe('natural');
    await fill(behavior, 'broadcast');
    expect(app.container.querySelector('[data-group-mode-hint]')?.textContent).toBe(t('groups.behavior.broadcastHelp'));
    await fill(playbookArea, 'New strict playbook');
    await fill(starterInput, 'New starter prompt');
    expect(app.container.querySelector<HTMLSelectElement>('[data-group-default-reply]')?.disabled).toBe(true);
    expect(edit).not.toHaveBeenCalled();
    expect(saveBtn.disabled).toBe(false);

    // Attempt leave while dirty -> prompt dialog appears; cancel to stay, then save once.
    await click(app.container.querySelector('[data-test-leave]') as HTMLElement);
    expect(onLeave).not.toHaveBeenCalled();
    await click(button(app.container, t('navigation.keepEditing')));

    await click(saveBtn);
    await vi.waitFor(() => expect(app.container.querySelector('[data-group-collaboration-saved]')?.textContent).toBe(t('groups.collaboration.saved')));
    expect(edit).toHaveBeenCalledTimes(1);
    expect(edit.mock.calls[0]?.[1]).toMatchObject({
      mode: 'natural',
      onDemand: false,
      playbook: 'New strict playbook',
      starterPrompt: 'New starter prompt',
    });

    // Switch mode + clear playbook & starter -> saves in ONE edit call with explicit null values.
    await fill(app.container.querySelector('[data-group-settings-mode]') as HTMLSelectElement, 'mention');
    expect(app.container.querySelector('[data-group-mode-hint]')?.textContent).toBe(t('groups.modeHint.mention'));
    expect(edit).toHaveBeenCalledTimes(1);
    await fill(app.container.querySelector('[data-group-settings-playbook]') as HTMLTextAreaElement, '');
    await fill(app.container.querySelector('[data-group-settings-starter]') as HTMLInputElement, '');
    await click(app.container.querySelector('[data-group-collaboration-save]') as HTMLElement);
    await vi.waitFor(() => expect(edit).toHaveBeenCalledTimes(2));
    expect(edit.mock.calls[1]?.[1]).toMatchObject({ mode: 'mention', playbook: null, starterPrompt: null });
    expect(current.group.playbook).toBeUndefined();
    expect(current.group.starterPrompt).toBeUndefined();

    const routing = app.container.querySelector('[data-group-settings-mode]') as HTMLSelectElement;
    await fill(routing, 'leader');
    const overrideHint = () => app.container.querySelector('[data-group-leader-reply-hint]');
    expect(overrideHint()).toBeNull();
    expect(saveBtn.disabled).toBe(true);
    const leader = app.container.querySelector('[data-group-settings-leader]') as HTMLSelectElement;
    const selectedLeader = current.members[1];
    if (!selectedLeader) throw new Error('Missing second member');
    await fill(leader, selectedLeader.id);
    expect(overrideHint()?.textContent).toContain(t('groups.replyPicker.followMode'));
    const supervision=app.container.querySelector('[data-group-settings-supervision]') as HTMLInputElement;
    expect(supervision.checked).toBe(false);
    await click(supervision);
    await click(saveBtn);
    await vi.waitFor(() => expect(current.group.leader).toEqual(selectedLeader.bot));
    expect(edit.mock.calls[2]?.[1]).toMatchObject({ mode: 'natural', leader: selectedLeader.bot, supervision:true });
    await vi.waitFor(() => expect(saveBtn.disabled).toBe(true));
    expect(current.group.replyMode).toEqual({ kind: 'all' });
    expect(overrideHint()).not.toBeNull();
    await fill(routing, 'natural');
    expect(overrideHint()).toBeNull();
    await click(saveBtn);
    await vi.waitFor(() => expect(current.group.leader).toBeUndefined());
    expect(edit.mock.calls[3]?.[1].leader).toBeNull();

    // Settings tab has no duplicate mode row, shows Group info, Team & town, and Danger zone.
    await click(button(app.container, t('groups.view.settings')));
    const infoTerms = [...app.container.querySelectorAll('[data-group-settings-info] dt')].map((dt) => dt.textContent?.trim());
    expect(infoTerms).not.toContain(t('groups.mode'));
    expect(app.container.querySelector('[data-group-settings-team]')).not.toBeNull();
    expect(app.container.querySelector('[data-group-settings-danger]')).not.toBeNull();
    expect(app.container.querySelector('[data-group-archive]')).not.toBeNull();
    expect(app.container.querySelector('[data-group-delete]')).not.toBeNull();
    expect(app.container.querySelector('[data-group-open-rules]')).toBeNull();
    expect(app.container.querySelectorAll('[data-group-default-reply]')).toHaveLength(1);
    expect(app.container.querySelector('[role="tabpanel"]:not([hidden]) [data-group-default-reply]')).not.toBeNull();
  });

  it.each([
    [undefined, false],
    [{ kind: 'member', memberId: 'member:alpha' }, false],
    [{ kind: 'member', memberId: 'member:beta' }, true],
    [{ kind: 'mentions' }, true],
  ] as const)('only warns when the saved recipient overrides the selected leader (%j)', async (replyMode, conflict) => {
    const t = makeT('en');
    const current = view();
    current.group = { ...current.group, mode: 'natural', leader: current.members[0]?.bot, supervision: true, replyMode };
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: current }),
    } as unknown as GroupMethods);
    const app = await mountNode(<GroupOverview summary={current} actions={createGroupActions(ctx, {})} bots={fixtureBots} section="rules" t={t} />);
    await vi.waitFor(() => expect(app.container.querySelector('[data-group-settings-leader]')).not.toBeNull());
    expect(app.container.querySelector('[data-group-settings-leader]')?.closest('details')).toBeNull();
    expect(app.container.querySelector('[data-group-settings-supervision]')?.closest('details')).toBeNull();
    expect(app.container.querySelector('[data-group-leader-status]')?.textContent).toContain(t('groups.supervision'));
    expect(app.container.querySelector('[data-group-leader-status]')?.textContent).toContain('alpha');
    const hint = app.container.querySelector('[data-group-leader-reply-hint]');
    if (conflict) expect(hint?.textContent).toContain(t('groups.replyPicker.followMode'));
    else expect(hint).toBeNull();
  });

  it('keeps a lasting withdrawal ahead of a failed rules save and pauses saving while the draft stays editable', async () => {
    const t = makeT('zh');
    const current: GroupView = view();
    current.group = { ...current.group, mode: 'natural', playbook: 'Old playbook' };
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    const withdrawn = new RemoteError('gateway/definition-unavailable', 'its strict definition was withdrawn and SRC fallback is forbidden', { endpoint: 'dshBot.groups/edit' });
    const edit = vi.fn<GroupMethods['edit']>(async () => { throw withdrawn; });
    const groupView = vi.fn<GroupMethods['view']>(async () => ({ ok: true, value: current }));
    ctx.provide('remote.dshBot.groups', {
      view: groupView,
      list: async () => ({ ok: true, value: [] }),
      edit,
      getExportApprovalSettings: async () => ({
        ok: true,
        value: { groupRevision: current.group.revision, membershipRevision: current.group.membershipRevision, readers: [], eligibleBots: [], enabledBots: [], canEnable: false },
      }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const createView = actions.createView;
    const stores: ReturnType<typeof createView>[] = [];
    vi.spyOn(actions, 'createView').mockImplementation(key => { const store = createView(key); stores.push(store); return store; });
    const app = await mountNode(<GroupOverview summary={current} actions={actions} bots={fixtureBots} section="rules" t={t} />);
    await vi.waitFor(() => expect(app.container.querySelector('[data-group-collaboration-settings]')).not.toBeNull());
    const playbook = app.container.querySelector('[data-group-settings-playbook]') as HTMLTextAreaElement;
    const save = app.container.querySelector('[data-group-collaboration-save]') as HTMLButtonElement;
    await click(app.container.querySelector('[data-group-advanced-rules] summary') as HTMLElement);
    await fill(playbook, 'Unsaved playbook');
    await click(save);
    await vi.waitFor(() => expect(app.container.querySelector('[role="alert"]')?.textContent).toBe(t('groups.conflict')));
    groupView.mockRejectedValue(withdrawn);
    await act(async () => { await stores.at(-1)?.refresh(); });
    await act(async () => { await stores.at(-1)?.refresh(); });
    expect([...app.container.querySelectorAll('[role="alert"]')].map(node => node.textContent)).toEqual([t('errors.restartRequired')]);
    expect(save.disabled).toBe(true);
    expect(playbook.value).toBe('Unsaved playbook');
    expect(playbook.disabled).toBe(false);
    expect(edit).toHaveBeenCalledOnce();
  });

  it('GroupEditor pauses creation only while the group service is withdrawn, and the restart hint outranks a failed submit', async () => {
    const t = makeT('en');
    const records = [bot({ id: 'lead', name: 'Coordinator' }), bot({ id: 'checker', name: 'Checker' })];
    const onSave = vi.fn<Parameters<typeof GroupEditor>[0]['onSave']>(async () => { throw new Error('withdrawn'); });
    const editor = (groups: boolean) => <PageRestartContext.Provider value={{ notice: true, bots: !groups, groups }}>
      <GroupEditor bots={records} onSave={onSave} onCancel={() => {}} t={t} />
    </PageRestartContext.Provider>;
    // Only the Bot service is withdrawn: creating a group still goes through.
    const app = await mountNode(editor(false));
    const name = app.container.querySelector<HTMLInputElement>(`input[placeholder="${t('groups.namePlaceholder')}"]`) as HTMLInputElement;
    await fill(name, 'Unsaved team');
    for (const check of app.container.querySelectorAll<HTMLInputElement>('fieldset:first-of-type input[type="checkbox"]')) await click(check);
    const submit = app.container.querySelector<HTMLButtonElement>('button[type="submit"]') as HTMLButtonElement;
    expect(app.container.querySelector('[data-restart-required]')).toBeNull();
    expect(submit.disabled).toBe(false);
    await act(async () => { submit.form?.requestSubmit(); });
    expect(onSave).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(app.container.querySelector('[role="alert"]')?.textContent).toBe(t('groups.conflict')));
    // The group service is then confirmed withdrawn: one restart hint replaces the generic failure.
    await app.render(editor(true));
    expect([...app.container.querySelectorAll('[role="alert"]')].map(node => node.textContent)).toEqual([t('errors.restartRequired')]);
    expect(submit.disabled).toBe(true);
    await act(async () => { submit.form?.requestSubmit(); });
    expect(onSave).toHaveBeenCalledOnce();
    expect(name.value).toBe('Unsaved team');
    expect(name.disabled).toBe(false);
  });

  it('explains inside an open archive dialog why confirming is paused, keeping cancel', async () => {
    const t = makeT('en');
    const current: GroupView = view();
    const ctx = new Context();
    cleanups.push(() => ctx.fiber.dispose());
    const withdrawn = new RemoteError('gateway/definition-unavailable', 'its strict definition was withdrawn and SRC fallback is forbidden', { endpoint: 'dshBot.groups/view' });
    const groupView = vi.fn<GroupMethods['view']>(async () => ({ ok: true, value: current }));
    ctx.provide('remote.dshBot.groups', {
      view: groupView,
      list: async () => ({ ok: true, value: [] }),
      getExportApprovalSettings: async () => ({
        ok: true,
        value: { groupRevision: current.group.revision, membershipRevision: current.group.membershipRevision, readers: [], eligibleBots: [], enabledBots: [], canEnable: false },
      }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const createView = actions.createView;
    const stores: ReturnType<typeof createView>[] = [];
    vi.spyOn(actions, 'createView').mockImplementation(key => { const store = createView(key); stores.push(store); return store; });
    const app = await mountNode(<GroupOverview summary={current} actions={actions} bots={fixtureBots} section="settings" t={t} />);
    await vi.waitFor(() => expect(app.container.querySelector('[data-group-archive]')).not.toBeNull());
    await click(app.container.querySelector('[data-group-archive]') as HTMLElement);
    const dialog = app.container.querySelector<HTMLElement>('dialog,[role="dialog"]') as HTMLElement;
    expect(button(dialog, t('groups.archive')).disabled).toBe(false);
    groupView.mockRejectedValue(withdrawn);
    await act(async () => { await stores.at(-1)?.refresh(); });
    await act(async () => { await stores.at(-1)?.refresh(); });
    expect(dialog.querySelector('[data-restart-required]')?.textContent).toBe(t('errors.restartRequired'));
    expect(button(dialog, t('groups.archive')).disabled).toBe(true);
    expect(button(dialog, t('actions.cancel')).disabled).toBe(false);
  });

  it('BotsTab overview lists non-archived groups & roles and navigates to group detail on click', async () => {
    const { mountClient } = await import('./helpers.js');
    const { configure, summary: makeSummary } = await import('./group-fixture.js');
    const app = await mountClient(fixtureBots, 'zh', (remote) => {
      configure(remote);
      const activeGroup = makeSummary();
      activeGroup.group = {
        ...activeGroup.group,
        name: '深度调研组',
        memberRoles: [{ bot: { botId: 'alpha', botCreatedAt: 1 }, role: '调研统筹' }],
      };
      const archivedGroup = {
        ...makeSummary(),
        group: { ...makeSummary().group, id: 'group:arch', name: '旧归档群', archived: true },
      };
      remote.data.groups = [activeGroup, archivedGroup];
      remote.data.groupView = { ...view(), group: activeGroup.group };
    });
    cleanups.push(() => app.dispose());

    // Click Bot row in My Bots -> opens Bot detail directly.
    await click(app.container.querySelector('[data-bot-id="alpha"][data-directory-detail]') as HTMLElement);
    const groupsSection = app.container.querySelector('[data-bot-groups="alpha"]');
    expect(groupsSection).not.toBeNull();
    expect(groupsSection?.textContent).toContain('深度调研组');
    expect(groupsSection?.querySelector('[data-bot-group-role="group:one"]')?.textContent).toBe('调研统筹');
    expect(groupsSection?.textContent).not.toContain('旧归档群');

    // Click group entry -> navigates to Groups tab with that group selected.
    await click(groupsSection?.querySelector('[data-bot-group="group:one"]') as HTMLElement);
    await vi.waitFor(() => expect(app.container.querySelector('[data-group-overview="group:one"]')).not.toBeNull());
  });
});

it('moves a group draft with the keyboard, skips disabled choices and only saves on submit', async () => {
  const t = makeT('zh');
  const records = [bot({ id: 'lead', name: 'Coordinator' }), bot({ id: 'checker', name: 'Checker' })];
  const onSave = vi.fn<Parameters<typeof GroupEditor>[0]['onSave']>(async () => {});
  const { container } = await mountNode(<GroupEditor bots={records} onSave={onSave} onCancel={() => {}} t={t} />);
  const select = container.querySelector<HTMLSelectElement>('[data-group-settings-mode]');
  if (!select) throw new Error('Missing mode control');
  const move = async (key: string, extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
    await act(async () => { select.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  expect(await move('ArrowDown', { altKey: true })).toBe(false);
  expect(await move(' ')).toBe(false);
  expect(select.value).toBe('natural');
  expect(await move('ArrowDown')).toBe(true);
  expect(select.value).toBe('leader');
  await move('End');
  expect(select.value).toBe('mention');
  await move('ArrowUp');
  expect(select.value).toBe('broadcast');
  await move('Home');
  expect(select.value).toBe('natural');
  const disabled = select.querySelector<HTMLOptionElement>('[value="leader"]');
  if (!disabled) throw new Error('Missing leader option');
  disabled.disabled = true;
  await move('ArrowDown');
  expect(select.value).toBe('round-robin');
  expect(onSave).not.toHaveBeenCalled();
});
