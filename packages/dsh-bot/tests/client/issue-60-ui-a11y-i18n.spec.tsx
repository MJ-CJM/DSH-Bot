// @vitest-environment jsdom
import { required } from '../fixtures/required.js';
import { readFileSync } from 'node:fs';
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { relativeTime } from '../../src/client/activity-view.js';
import { formatDateTime, formatList, formatNumber, resolveLocale } from '../../src/client/format.js';
import { createGroupActions, type GroupActions } from '../../src/client/groups-state.js';
import { createGroupManagementViewStore, GroupWorkspaceView } from '../../src/client/group-views.js';
import { selectGroupComposer, WorkspaceGroupComposer } from '../../src/client/workspace-group.js';
import { registerBotMainGuard } from '../../src/client/bot-main-guard.js';
import { GroupSessionHover } from '../../src/client/components/GroupSessionRow.js';
import { GroupOverview } from '../../src/client/components/GroupOverview.js';
import { GroupTurnExecution } from '../../src/client/components/GroupTurnExecution.js';
import { GroupConversation } from '../../src/client/components/GroupsPanel.js';
import { TeamRecipes } from '../../src/client/components/TeamRecipes.js';
import { BackgroundTasksPanel } from '../../src/client/components/BackgroundTasksPanel.js';
import { CapabilitiesPanel } from '../../src/client/components/CapabilitiesPanel.js';
import { BotEditor } from '../../src/client/components/BotEditor.js';
import { SharedMemoryPanel } from '../../src/client/components/SharedMemoryPanel.js';
import { RoutinePanel } from '../../src/client/components/RoutinePanel.js';
import { NotificationsPanel } from '../../src/client/components/NotificationsPanel.js';
import { ConnectorEditor } from '../../src/client/components/ConnectorEditor.js';
import { MessageCard } from '../../src/client/messaging.js';
import { groupRootPresetName } from '../../src/host/groups/roots.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import type { GroupPermissionState } from '../../src/client/group-permission-state.js';
import type { BotCatalog } from '../../src/client/state.js';
import type { BackgroundActions } from '../../src/client/background-work-state.js';
import type { ModelActions } from '../../src/client/model-catalog-state.js';
import type { RoutineActions } from '../../src/client/automation-state.js';
import type { IntegrationActions } from '../../src/client/integrations-state.js';
import type { SharedMemoryBinding } from '../../src/client/components/SharedMemoryPanel.js';
import type { TeamRecipe } from '../../src/shared/team-recipes.js';
import { bots, summary, view } from './group-fixture.js';
import { bot, button, click, mountClient } from './helpers.js';

const mounted: Array<{ root: Root; element: HTMLDivElement; dispose?: () => Promise<void> }> = [];

afterEach(async () => {
  for (const item of mounted.splice(0).reverse()) {
    await act(async () => item.root.unmount());
    if (item.dispose) await item.dispose();
    item.element.remove();
  }
  vi.restoreAllMocks();
});

function makeT(language: 'en' | 'zh' = 'en'): PropsLocale<'dsh-bot'>['t'] {
  const dict = (language === 'en' ? en : zh).ui;
  return ((key: keyof typeof en.ui, params?: Record<string, unknown>) =>
    dict[key].replace(/\{(\w+)\}/g, (_match, name) => String(params?.[name] ?? `{${name}}`))) as PropsLocale<'dsh-bot'>['t'];
}

function createHostMount() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const element = document.createElement('div');
  document.body.append(element);
  const root = createRoot(element);
  return { element, root };
}

function makeBotCatalog(records = bots): BotCatalog {
  const snapshot = {
    entries: records.map((record) => ({
      bot: record,
      status: { id: record.id, presetId: `bot-${record.id}`, preset: { state: 'ok' as const } },
    })),
    loaded: true,
    loading: false,
    error: undefined,
  };
  return {
    subscribe: () => () => {},
    observe: () => () => {},
    getSnapshot: () => snapshot,
    refresh: async () => {},
    dispose: () => {},
  } as unknown as BotCatalog;
}

describe('Issue #60: UI & visual bug fixes', () => {
  it('hides workspace group composer while Manage group view is mounted (including React StrictMode) and restores it on unmount', async () => {
    const ctx = new Context();
    const data = view();
    const row = summary();
    const remote = {
      view: async () => ({ ok: true, value: data }),
      list: async () => ({ ok: true, value: [row] }),
    } as unknown as GroupMethods;
    ctx.provide('remote.dshBot.groups', remote);
    const actions = createGroupActions(ctx, {});
    await actions.catalog.refresh();
    const botCatalog = makeBotCatalog();
    const managementViews = createGroupManagementViewStore();
    const t = makeT('en');
    const { element, root } = createHostMount();
    mounted.push({ root, element, dispose: async () => { managementViews.clear(); await ctx.fiber.dispose(); } });

    actions.patchDraft(row.group.rootSessionId, (draft) => ({ ...draft, text: 'Keep draft across Manage tab' }));

    const render = async (showManage: boolean) => {
      await act(async () => {
        root.render(
          <StrictMode>
            <div data-composer-host="">
              <WorkspaceGroupComposer
                matched={{ sessionId: row.group.rootSessionId }}
                actions={actions}
                bots={botCatalog}
                managementViews={managementViews}
                onOpenSession={async () => {}}
                t={t}
              />
            </div>
            {showManage && (
              <GroupWorkspaceView
                {...({} as PropsRuntime<'conversation.view'>)}
                sessionId={row.group.rootSessionId as never}
                summary={row}
                actions={actions}
                bots={botCatalog}
                managementViews={managementViews}
                inspectCall={undefined}
                viewRequest={null}
                openView={() => {}}
                completeViewRequest={() => {}}
                t={t}
              />
            )}
          </StrictMode>,
        );
      });
    };

    await render(false);
    await vi.waitFor(() => expect(element.querySelector('[data-workspace-group-composer]')).not.toBeNull());
    expect((element.querySelector('[data-workspace-group-composer] textarea') as HTMLTextAreaElement).value).toBe('Keep draft across Manage tab');

    // Switch to Manage group: slot still elects the group root (preventing native fallback), while WorkspaceGroupComposer returns null.
    await render(true);
    expect(selectGroupComposer({ sessionId: row.group.rootSessionId as never }, actions)).toEqual({ sessionId: row.group.rootSessionId });
    expect(managementViews.isActive(row.group.rootSessionId)).toBe(true);
    expect(managementViews.isActive('other-group-session')).toBe(false);
    expect(element.querySelector('[data-workspace-group-composer]')).toBeNull();
    expect(element.querySelector('[data-composer-host]')?.innerHTML).toBe('');

    // Switch back to Chat: composer returns cleanly with its preserved draft.
    await render(false);
    expect(managementViews.isActive(row.group.rootSessionId)).toBe(false);
    await vi.waitFor(() => expect(element.querySelector('[data-workspace-group-composer]')).not.toBeNull());
    expect((element.querySelector('[data-workspace-group-composer] textarea') as HTMLTextAreaElement).value).toBe('Keep draft across Manage tab');
  });

  it.each(['en', 'zh'] as const)('recovers a cold group composer without replaying its draft (%s)', async (language) => {
    const ctx = new Context(), row = summary(), id = row.group.rootSessionId;
    const list = vi.fn(async () => ({ ok: true, value: [row] }));
    list.mockRejectedValueOnce(Error('Remote not registered')).mockResolvedValueOnce({ ok: true, value: [] });
    const send = vi.fn();
    ctx.provide('remote.dshBot.groups', {
      list, send, view: async () => ({ ok: true, value: view() }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const { root, element } = createHostMount(), t = makeT(language);
    mounted.push({ root, element, dispose: () => ctx.fiber.dispose() });
    actions.patchDraft(id, draft => ({ ...draft, text: 'Unsent draft' }));
    await act(async () => root.render(<WorkspaceGroupComposer matched={{ sessionId: id }}
      actions={actions} bots={makeBotCatalog()} onOpenSession={async () => {}} t={t} />));
    expect(list).toHaveBeenCalledTimes(1);
    expect(element.querySelector('[role="status"]')?.textContent).toBe(t('groups.loading'));
    expect(element.textContent).not.toContain('Remote not registered');
    expect(element.querySelector('textarea')?.disabled).toBe(true);
    const refresh = () => button(element, t('groups.reloadGroup'));
    await click(refresh());
    expect(list).toHaveBeenCalledTimes(2);
    expect(element.textContent).toContain(t('groups.restoreHint'));
    expect(button(element, t('groups.send')).disabled).toBe(true);
    expect(actions.draft(id).text).toBe('Unsent draft');
    let release!: () => void;
    list.mockImplementationOnce(() => new Promise(resolve => {
      release = () => resolve({ ok: true, value: [row] });
    }));
    await click(refresh());
    expect(refresh().disabled).toBe(true);
    expect(element.querySelector('[role="status"]')?.textContent).toBe(t('groups.loading'));
    await click(refresh());
    expect(list).toHaveBeenCalledTimes(3);
    await act(async () => release());
    await vi.waitFor(() => expect(element.querySelector<HTMLTextAreaElement>('[data-workspace-group-composer] textarea')?.value).toBe('Unsent draft'));
    expect(element.textContent).not.toContain(t('groups.reloadGroup'));
    expect(send).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'] as const)('renders non-duplicated permission label in GroupOverview (%s)', async (language) => {
    const ctx = new Context();
    const data = view();
    const row = summary();
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: data }),
      list: async () => ({ ok: true, value: [row] }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const t = makeT(language);
    const permSnapshot = {
      currentValue: 'workspace-write',
      catalog: { options: [{ value: 'workspace-write', name: 'Workspace Write' }] },
      catalogVersion: 1,
      loading: false,
      saving: false,
      loadError: false,
      saveError: false,
    };
    const permissionState = {
      rootSessionId: row.group.rootSessionId,
      store: {
        subscribe: () => () => {},
        getSnapshot: () => permSnapshot,
      },
      refresh: async () => {},
      select: async () => {},
      dispose: () => {},
    } as unknown as GroupPermissionState;
    const { element, root } = createHostMount();
    mounted.push({ root, element, dispose: () => ctx.fiber.dispose() });

    await act(async () => {
      root.render(<GroupOverview summary={row} actions={actions} bots={bots} permissionState={permissionState} t={t} />);
    });
    await vi.waitFor(() => expect(element.querySelector('[data-group-overview]')).not.toBeNull());
    const expected = `${t('groups.permission')}: ${t('groups.permissionWorkspaceWrite')}`;
    const doubled = `${t('groups.permissionWorkspaceWrite')}: ${t('groups.permissionWorkspaceWrite')}`;
    expect(element.textContent).toContain(expected);
    expect(element.textContent).not.toContain(doubled);
  });

  it('omits empty member action menu in GroupTurnExecution and marks Stop as danger when protocol 2', async () => {
    const ctx = new Context();
    const data = view();
    const delivery = {
      id: 'delivery-1',
      turnId: 'turn-1',
      memberId: required(data.members[0]).id,
      ordinal: 0,
      bot: required(data.members[0]).bot,
      botRevision: 1,
      presetId: 'bot-alpha',
      contextOutputMessageIds: [],
      contextTruncated: false,
      state: 'running' as const,
    };
    const turn = {
      id: 'turn-1',
      group: { groupId: data.group.id, groupCreatedAt: data.group.createdAt },
      operationId: 'op-1',
      requestDigest: 'digest',
      inputMessageId: 'msg-1',
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
      schemaVersion: 1 as const,
      membershipRevision: 1,
      orderedMemberIds: [required(data.members[0]).id],
      mode: 'natural' as const,
      contextThroughSeq: 0,
      state: 'running' as const,
    };
    data.turns = [turn];
    data.deliveries = [delivery];
    const actions = createGroupActions(ctx, {});
    const botCatalog = makeBotCatalog();
    const t = makeT('en');
    const { element, root } = createHostMount();
    mounted.push({ root, element, dispose: () => ctx.fiber.dispose() });

    await act(async () => {
      root.render(
        <GroupTurnExecution
          view={data}
          turn={turn}
          actions={actions}
          bots={botCatalog}
          onOpenExecution={() => {}}
          onRequestSupplement={null}
          t={t}
        />,
      );
    });
    await click(element.querySelector('button[aria-expanded]') as HTMLButtonElement);
    expect(element.querySelector('button[aria-haspopup="menu"]')).toBeNull();

    const p2Turn = { ...turn, protocol: 2 as const };
    await act(async () => {
      root.render(
        <GroupTurnExecution
          view={{ ...data, turns: [p2Turn] }}
          turn={p2Turn}
          actions={actions}
          bots={botCatalog}
          onOpenExecution={() => {}}
          onRequestSupplement={null}
          t={t}
        />,
      );
    });
    const menuTrigger = element.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    expect(menuTrigger).not.toBeNull();
    const menuWrapper = menuTrigger?.closest('[data-menu-portal]');
    expect(menuWrapper).not.toBeNull();
    expect(menuWrapper?.hasAttribute('data-menu-autofocus')).toBe(true);
    await click(required(menuTrigger));
    const stopItem = element.querySelector<HTMLButtonElement>('[role="menuitem"]');
    expect(stopItem?.textContent).toBe(en.ui['execution.stopMember']);
    expect(stopItem?.hasAttribute('data-menu-danger')).toBe(true);
  });

  it('styles fallback composers and GroupSessionHover with theme tokens for light/dark themes', async () => {
    const ctx = new Context();
    const actions = createGroupActions(ctx, {});
    const botCatalog = makeBotCatalog();
    const t = makeT('en');
    const { element, root } = createHostMount();
    mounted.push({ root, element, dispose: () => ctx.fiber.dispose() });

    // WorkspaceGroupComposer fallback when group is unavailable
    await act(async () => {
      root.render(
        <WorkspaceGroupComposer
          matched={{ sessionId: 'missing-group-root' }}
          actions={actions}
          bots={botCatalog}
          onOpenSession={async () => {}}
          t={t}
        />,
      );
    });
    expect(document.head.querySelector('style[data-dsh-bot-style="groups"]')).not.toBeNull();
    expect(element.querySelector('section')?.className).toContain('fallbackComposer');

    // registerBotMainGuard fallback composer
    type GuardProps = { matched: { botId: string; sessionId?: string; blank?: boolean; unavailable?: boolean }; t: PropsLocale<'dsh-bot'>['t'] };
    type GuardSelect = (owner: { sessionId?: string }) => unknown;
    const registered: Array<{ select: GuardSelect; component: (props: GuardProps) => JSX.Element }> = [];
    const guardCtx = new Context();
    const rows: Record<string, { blank: boolean; projectionValues: { agentPreset: string } }> = {};
    guardCtx.provide('sessions', { list: { getSnapshot: () => ({ byId: rows }) } } as never);
    guardCtx.provide('slots', {
      inject: (_name: string, fn: () => () => void) => fn(),
      register: (opts: { select: GuardSelect }, component: (props: GuardProps) => JSX.Element) => {
        registered.push({ select: opts.select, component });
        return () => {};
      },
    } as never);
    const openMain = vi.fn(async () => {});
    registerBotMainGuard(guardCtx, botCatalog, () => {}, openMain);
    const GuardComponent = registered[0]?.component;
    expect(GuardComponent).toBeDefined();
    await act(async () => {
      root.render(GuardComponent ? <GuardComponent matched={{ botId: 'alpha' }} t={t} /> : null);
    });
    const guardSection = element.querySelector('[data-bot-main-unavailable="alpha"]');
    expect(guardSection?.className).toContain('fallbackComposer');
    expect(document.head.querySelector('style[data-dsh-bot-style="groups"]')).not.toBeNull();
    // One entry per Bot (#92): another conversation in the Bot's mode points to its main conversation.
    const OtherComponent = registered[1]?.component;
    expect(OtherComponent).toBeDefined();
    const alphaName = botCatalog.getSnapshot().entries.find(entry => entry.bot.id === 'alpha')?.bot.name ?? '';
    // A conversation with history stays readable; only the button opens the main conversation.
    await act(async () => {
      root.render(OtherComponent ? <OtherComponent matched={{ botId: 'alpha', sessionId: 'side', blank: false }} t={t} /> : null);
    });
    const other = element.querySelector('[data-bot-other-conversation="alpha"]');
    expect(other?.className).toContain('fallbackComposer');
    expect(other?.querySelector('[role="status"]')?.textContent).toBe(t('chat.notMain', { name: alphaName }));
    expect(openMain).not.toHaveBeenCalled();
    const openButton = other?.querySelector('button');
    expect(openButton?.textContent).toBe(t('sidebar.newSession', { name: alphaName }));
    await act(async () => openButton?.click());
    expect(openMain).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'alpha' }));
    // A blank conversation switched to the Bot opens its main conversation at once, once.
    openMain.mockClear();
    await act(async () => {
      root.render(OtherComponent ? <OtherComponent matched={{ botId: 'alpha', sessionId: 'fresh', blank: true }} t={t} /> : null);
    });
    expect(element.querySelector('[data-bot-other-conversation="alpha"] [role="status"]')?.textContent).toBe(t('chat.openingMain', { name: alphaName }));
    await act(async () => {
      root.render(OtherComponent ? <OtherComponent matched={{ botId: 'alpha', sessionId: 'fresh', blank: true }} t={t} /> : null);
    });
    expect(openMain).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'alpha' }));
    // The native workspace reuses one blank id for later new conversations (#92 review): choosing beta on it
    // opens beta, and after the conversation goes back to another mode, choosing alpha opens alpha again.
    openMain.mockClear();
    await act(async () => {
      root.render(OtherComponent ? <OtherComponent matched={{ botId: 'beta', sessionId: 'fresh', blank: true }} t={t} /> : null);
    });
    expect(openMain).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'beta' }));
    rows.fresh = { blank: true, projectionValues: { agentPreset: 'standard' } };
    expect(registered[1]?.select({ sessionId: 'fresh' })).toBeNull();
    rows.fresh = { blank: true, projectionValues: { agentPreset: 'bot-alpha' } };
    expect(registered[1]?.select({ sessionId: 'fresh' })).toBeNull(); // alpha has no main yet in this catalog
    openMain.mockClear();
    await act(async () => {
      root.render(OtherComponent ? <OtherComponent matched={{ botId: 'alpha', sessionId: 'fresh', blank: true }} t={t} /> : null);
    });
    expect(openMain).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'alpha' }));
    // A failed jump leaves the opening state, so the card offers the button to try again.
    openMain.mockClear();
    openMain.mockRejectedValueOnce(new Error('offline'));
    await act(async () => {
      root.render(OtherComponent ? <OtherComponent matched={{ botId: 'alpha', sessionId: 'retry', blank: true }} t={t} /> : null);
    });
    expect(openMain).toHaveBeenCalledTimes(1);
    expect(element.querySelector('[data-bot-other-conversation="alpha"] [role="status"]')?.textContent).toBe(t('chat.notMain', { name: alphaName }));
    await act(async () => element.querySelector<HTMLButtonElement>('[data-bot-other-conversation="alpha"] button')?.click());
    expect(openMain).toHaveBeenCalledTimes(2);
    // A main that no longer opens: recovery (refresh, profile) instead of opening it, even when blank.
    openMain.mockClear();
    await act(async () => {
      root.render(OtherComponent ? <OtherComponent matched={{ botId: 'alpha', sessionId: 'gone', blank: true, unavailable: true }} t={t} /> : null);
    });
    const recovery = element.querySelector('[data-bot-main-unavailable="alpha"]');
    expect(recovery?.querySelector('[role="status"]')?.textContent).toBe(t('chat.mainUnavailable', { name: alphaName }));
    expect([...recovery?.querySelectorAll('button') ?? []].map(button => button.textContent)).toEqual([t('bots.refresh'), t('chat.profile')]);
    expect(openMain).not.toHaveBeenCalled();
    await guardCtx.fiber.dispose();

    // GroupSessionHover inline theme tokens
    const row = summary();
    await act(async () => {
      root.render(
        <GroupSessionHover
          sessionId={row.group.rootSessionId as never}
          useGroups={(select) => select({ groups: [row], loading: false, loaded: true, pollIntervalMs: 0 })}
          useCatalog={(select) => select(botCatalog.getSnapshot())}
          t={t}
        />,
      );
    });
    const hover = element.querySelector<HTMLElement>('[data-group-session-hover]');
    expect(hover?.style.color).toBe('var(--dsw-alias-label-primary)');
    expect(hover?.style.background).toBe('var(--dsw-alias-bg-base)');
  });

  it('removes dead single-item chat.inWorkspace menus from BotSessionsSidebar and BotsRightTab', async () => {
    const app = await mountClient([bot()], 'en', undefined, {}, undefined, true);
    try {
      await app.unmountPage();
      const sidebar = await app.mountSidebar();
      await click(button(sidebar, en.ui['sidebar.sessions']));
      expect(sidebar.querySelector(`button[aria-label="${en.ui['sidebar.moreActions'].replace('{name}', 'Alpha Bot')}"]`)).toBeNull();

      const rightTab = await app.mountRightTab();
      expect(rightTab.querySelector(`button[aria-label="${en.ui['card.more']}"]`)).toBeNull();
      expect(rightTab.textContent).not.toContain(en.ui['chat.inWorkspace']);
    } finally {
      await app.dispose();
    }
  });

  it('fixes CSS clobbering, double checkboxes, error alert tokens, coarse pointer heights, popover elevation, and duplicate CSS blocks', () => {
    const groupsCss = readFileSync('src/client/styles/groups.module.css', 'utf8');
    expect(groupsCss).toContain(':where(.panel:not(.managementPanel), .managementPanel .editor) :where(button, input, textarea, select)');
    expect(groupsCss).not.toMatch(/\.exportQueueHeader\s+input\[type="checkbox"\][^}]*appearance:\s*auto/);
    expect(groupsCss).toMatch(/\.panel\s+input\[type="checkbox"\][^{]*\{[^}]*appearance:\s*none;/s);
    expect(groupsCss).toMatch(/\.mentionMenu\s*\{[^}]*border:\s*1px solid var\(--dsw-alias-border-l3\)[^}]*box-shadow:/s);

    const groupsPanelSrc = readFileSync('src/client/components/GroupsPanel.tsx', 'utf8');
    expect(groupsPanelSrc).toMatch(/memory:\s*\{\s*icon:\s*IconDatabaseOutlineRegular/);
    expect(groupsPanelSrc).toMatch(/model:\s*\{\s*icon:\s*IconDataOutlineRegular/);

    for (const cssPath of [
      'src/client/styles/background-work.module.css',
      'src/client/styles/capabilities.module.css',
      'src/client/styles/routines.module.css',
      'src/client/proactive/follow-up.module.css',
      'src/client/proactive/responsibility.module.css',
      'src/client/proactive/workspace.module.css',
    ]) {
      const css = readFileSync(cssPath, 'utf8');
      expect(css, `${cssPath} should style [role="alert"] with --dsw-alias-state-error-primary`).toMatch(
        /\[role="alert"\][^{]*\{[^}]*color:\s*var\(--dsw-alias-state-error-primary\)/s,
      );
    }

    const detailCss = readFileSync('src/client/styles/detail.module.css', 'utf8');
    expect(detailCss).toMatch(/@media\s*\(pointer:\s*coarse\)\s*\{\s*\.page button\s*\{\s*min-height:\s*44px;/s);

    const botsCss = readFileSync('src/client/styles/bots.module.css', 'utf8');
    expect(botsCss.match(/^\.activityPreview\s*\{/gm)).toHaveLength(1);
    expect(botsCss.match(/^\.relativeTime\s*\{/gm)).toHaveLength(1);
  });
});

describe('Issue #60: accessibility and destructive confirmation modals', () => {
  it('renders TeamRecipes inside <Modal> with Escape close and confirms recipe removal', async () => {
    const data = view();
    const recipe: TeamRecipe = {
      format: 'dsh-bot-team',
      version: 1,
      name: 'Portable Team',
      mode: 'natural',
      onDemand: false,
      roles: data.members.map((member, index) => ({
        id: `role-${index}`,
        role: `Role ${index}`,
        preferredBotId: member.bot.botId,
        template: 'standard',
      })),
    };
    const preview = {
      recipe,
      roles: data.members.map((member, index) => ({
        roleId: `role-${index}`,
        bot: member.bot,
        match: 'preferred',
        capabilityMatch: true,
        candidates: bots.map((b) => ({ bot: { botId: b.id, botCreatedAt: b.createdAt }, name: b.name, template: 'standard' })),
      })),
    };
    const teamRemove = vi.fn(async () => ({ ok: true, value: undefined }));
    const remote = {
      teamList: vi.fn(async () => ({ ok: true, value: [{ id: 'saved-1', savedAt: 1, recipe }] })),
      teamCapture: vi.fn(async () => ({ ok: true, value: recipe })),
      teamPreview: vi.fn(async () => ({ ok: true, value: preview })),
      teamRemove,
    };
    const actions = { remote: () => remote } as unknown as GroupActions;
    const onClose = vi.fn();
    const t = makeT('en');
    const { element, root } = createHostMount();
    mounted.push({ root, element });

    await act(async () => {
      root.render(<TeamRecipes view={data} bots={bots} actions={actions} onSaved={async () => {}} onClose={onClose} t={t} />);
    });

    const mainDialog = element.querySelector('dialog[aria-modal="true"]');
    expect(mainDialog).not.toBeNull();
    expect(element.querySelector('section[role="dialog"]')).toBeNull();

    // Remove recipe requires confirmation modal
    await click(button(element, en.ui['teams.remove']));
    expect(teamRemove).not.toHaveBeenCalled();
    const dialogs = [...element.querySelectorAll('dialog')];
    expect(dialogs).toHaveLength(2);
    const confirmDialog = required(dialogs[1]);
    expect(confirmDialog.textContent).toContain(t('teams.removeConfirm', { name: 'Portable Team' }));
    await click(button(confirmDialog, en.ui['actions.cancel']));
    expect(teamRemove).not.toHaveBeenCalled();

    // Confirm remove executes teamRemove
    await click(button(element, en.ui['teams.remove']));
    const confirmDialog2 = required([...element.querySelectorAll('dialog')][1]);
    await click(button(confirmDialog2, en.ui['teams.remove']));
    expect(teamRemove).toHaveBeenCalledExactlyOnceWith('saved-1');

    // Escape closes the TeamRecipes Modal
    await act(async () => {
      required(mainDialog).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('adds combobox ARIA, blur dismissal, and + launcher aria-expanded in GroupComposer', async () => {
    const ctx = new Context();
    const data = view();
    const row = summary();
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: data }),
      list: async () => ({ ok: true, value: [row] }),
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const t = makeT('en');
    const { element, root } = createHostMount();
    mounted.push({ root, element, dispose: () => ctx.fiber.dispose() });

    await act(async () => {
      root.render(
        <div>
          <button type="button" data-outside="">Outside</button>
          <GroupConversation
            workspace
            summary={row}
            actions={actions}
            bots={bots}
            expandedTurns={{}}
            onExpandTurn={() => {}}
            onOpenSession={async () => {}}
            t={t}
          />
        </div>,
      );
    });
    await vi.waitFor(() => expect(element.querySelector('textarea')).not.toBeNull());
    const textarea = required(element.querySelector<HTMLTextAreaElement>('textarea'));
    const launcher = required(element.querySelector<HTMLButtonElement>('[data-group-command-launcher]'));
    expect(textarea.getAttribute('role')).toBe('combobox');
    expect(textarea.getAttribute('aria-expanded')).toBe('false');
    expect(launcher.getAttribute('aria-expanded')).toBe('false');

    // Open command menu via + launcher
    await click(launcher);
    await vi.waitFor(() => expect(element.querySelector('[data-group-command-menu]')).not.toBeNull());
    expect(textarea.getAttribute('aria-expanded')).toBe('true');
    expect(launcher.getAttribute('aria-expanded')).toBe('true');
    expect(textarea.getAttribute('aria-controls')).toBe(element.querySelector('[role="listbox"]')?.id);

    // Blur to an outside element dismisses the popup (React 18 onBlur listens to focusout).
    const outside = required(element.querySelector<HTMLButtonElement>('[data-outside]'));
    await act(async () => {
      textarea.focus();
      outside.focus();
    });
    await vi.waitFor(() => expect(element.querySelector('[role="listbox"]')).toBeNull());
    expect(textarea.getAttribute('aria-expanded')).toBe('false');
    expect(launcher.getAttribute('aria-expanded')).toBe('false');
  });

  it('gives BackgroundTasksPanel radios a shared name and replaces window.confirm with Modal', async () => {
    const stopAll = vi.fn(async () => {});
    const task = {
      label: 'Worker 1',
      running: true,
      address: { childSessionId: 'child-1', mode: 'continuable' as const },
    };
    const snapshot = { loaded: true, loading: false, error: undefined, tasks: [task] };
    const actions = {
      forBot: () => ({
        catalog: { subscribe: () => () => {}, getSnapshot: () => snapshot, refresh: async () => {} },
        open: async () => {},
        stop: async () => {},
        stopAll,
        supplement: async () => {},
        dispose: () => {},
      }),
    } as unknown as BackgroundActions;
    const t = makeT('en');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { element, root } = createHostMount();
    mounted.push({ root, element });

    await act(async () => {
      root.render(<BackgroundTasksPanel bot={bot()} actions={actions} t={t} />);
    });

    // Radios share a non-empty name
    await click(button(element, en.ui['background.supplement']));
    const radios = [...element.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios).toHaveLength(2);
    expect(required(radios[0]).name).toBeTruthy();
    expect(required(radios[0]).name).toBe(required(radios[1]).name);

    // Stop all uses Modal instead of window.confirm
    await click(button(element, en.ui['background.stopAll']));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(stopAll).not.toHaveBeenCalled();
    const dialog = element.querySelector('dialog');
    expect(dialog?.textContent).toContain(en.ui['background.stopConfirm']);
    await click(button(required(dialog), en.ui['actions.cancel']));
    expect(stopAll).not.toHaveBeenCalled();

    await click(button(element, en.ui['background.stopAll']));
    const dialog2 = required(element.querySelector('dialog'));
    await click(button(dialog2, en.ui['background.stopAll']));
    expect(stopAll).toHaveBeenCalledOnce();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it('uses Modal (not window.confirm) when deleting a skill in CapabilitiesPanel', async () => {
    const removeSkill = vi.fn(async () => {});
    const actions = {
      inspect: vi.fn(async () => ({
        kind: 'inspect',
        mainSessionId: 'main-1',
        dataFlow: { state: 'clear', reasons: [] },
        online: true,
        skillsAvailable: true,
        skills: [],
        ownSkills: ['review'],
        tools: [],
        extraDirs: [],
      })),
      readSkill: vi.fn(async () => ({ kind: 'skill', name: 'review', hash: 'h1', content: 'body' })),
      writeSkill: vi.fn(),
      removeSkill,
      freshConversation: vi.fn(),
      openConversation: vi.fn(),
    } as unknown as ModelActions;
    const t = makeT('en');
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { element, root } = createHostMount();
    mounted.push({ root, element });

    await act(async () => {
      root.render(<CapabilitiesPanel expanded bot={bot()} actions={actions} t={t} />);
    });
    await click(button(element, en.ui['capabilities.edit']));
    await click(button(element, en.ui['capabilities.remove']));
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(removeSkill).not.toHaveBeenCalled();
    const dialog = required(element.querySelector('dialog'));
    expect(dialog.textContent).toContain(en.ui['capabilities.removeConfirm']);
    await click(button(dialog, en.ui['actions.cancel']));
    expect(removeSkill).not.toHaveBeenCalled();

    await click(button(element, en.ui['capabilities.remove']));
    await click(required(element.querySelector<HTMLButtonElement>('dialog [data-capability-confirm="remove-skill"]')));
    expect(removeSkill).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'alpha-bot' }), 'review', 'h1');
  });

  it('uses SegmentedTabs in BotEditor and SharedMemoryPanel', async () => {
    const t = makeT('en');
    const { element, root } = createHostMount();
    mounted.push({ root, element });

    await act(async () => {
      root.render(
        <BotEditor
          bot={bot()}
          memoryPanel={<div data-memory-content="">Memory</div>}
          onSave={async () => {}}
          onCancel={() => {}}
          t={t}
        />,
      );
    });
    const editorTabs = [...element.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')];
    expect(editorTabs).toHaveLength(2);
    const settingsPanelId = required(editorTabs[0]).getAttribute('aria-controls');
    expect(settingsPanelId).toContain('-settings-panel');
    expect(document.getElementById(required(settingsPanelId))?.getAttribute('role')).toBe('tabpanel');
    await click(required(editorTabs[1]));
    const memoryEditorPanelId = required(editorTabs[1]).getAttribute('aria-controls');
    expect(document.getElementById(required(memoryEditorPanelId))?.getAttribute('role')).toBe('tabpanel');
    expect(element.querySelector('[data-memory-content]')).not.toBeNull();

    const select = vi.fn();
    const memorySnapshot = {
      input: { scope: 'shared' as const, view: 'facts' as const, query: '' },
      rows: [],
      total: 0,
      revision: 1,
      loaded: true,
      loading: false,
      error: undefined,
      next: undefined,
    };
    const binding = {
      catalog: {
        subscribe: () => () => {},
        getSnapshot: () => memorySnapshot,
        select,
        refresh: async () => {},
        nextPage: () => {},
      },
      remote: () => ({ cleanupStatuses: async () => ({ ok: true, value: [] }), autoShareStatus: async () => ({ ok: true, value: { enabled: false, recent: [] } }) }),
      refresh: async () => {},
    } as unknown as SharedMemoryBinding;

    await act(async () => {
      root.render(<SharedMemoryPanel binding={binding} scope="shared" botId="alpha-bot" t={t} />);
    });
    const memoryTabs = [...element.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')];
    expect(memoryTabs).toHaveLength(5);
    for (const tab of memoryTabs) {
      const panelId = tab.getAttribute('aria-controls');
      expect(tab.id).toBeTruthy();
      expect(panelId).toBeTruthy();
      const panel = document.getElementById(required(panelId));
      expect(panel).not.toBeNull();
      expect(panel?.getAttribute('role')).toBe('tabpanel');
    }
    const activeTab = required(memoryTabs[0]);
    const activePanel = document.getElementById(required(activeTab.getAttribute('aria-controls')));
    expect(activePanel?.getAttribute('aria-labelledby')).toBe(activeTab.id);
    await click(required(memoryTabs[1]));
    expect(select).toHaveBeenCalledWith({ view: 'journal', cursor: undefined, revision: undefined });
  });

  it('requires confirmation modal to archive a group in GroupOverview and GroupsPanel, and adds Cancel to RoutinePanel delete modal', async () => {
    const ctx = new Context();
    const data = view();
    const row = summary();
    const archive = vi.fn(async () => ({ ok: true, value: { ...data.group, archived: true } }));
    ctx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: data }),
      list: async () => ({ ok: true, value: [row] }),
      archive,
    } as unknown as GroupMethods);
    const actions = createGroupActions(ctx, {});
    const t = makeT('en');
    const { element, root } = createHostMount();
    mounted.push({ root, element, dispose: () => ctx.fiber.dispose() });

    // GroupOverview archive confirmation in Settings -> Danger zone
    await act(async () => {
      root.render(<GroupOverview summary={row} actions={actions} bots={bots} t={t} />);
    });
    await vi.waitFor(() => expect(element.querySelector('[data-group-overview]')).not.toBeNull());
    await click(button(element, en.ui['groups.view.settings']));
    const archiveBtn = element.querySelector<HTMLButtonElement>('[data-group-archive]');
    const deleteBtn = element.querySelector<HTMLButtonElement>('[data-group-delete]');
    expect(archiveBtn).not.toBeNull();
    expect(deleteBtn).not.toBeNull();
    if (!archiveBtn) throw new Error('Missing archive button');
    await click(archiveBtn);
    expect(archive).not.toHaveBeenCalled();
    const overviewDialog = element.querySelector('dialog');
    if (!overviewDialog) throw new Error('Missing archive confirm dialog');
    expect(overviewDialog.textContent).toContain(t('groups.archiveConfirm', { name: data.group.name }));
    await click(button(overviewDialog, en.ui['actions.cancel']));
    expect(archive).not.toHaveBeenCalled();

    await click(archiveBtn);
    const confirmDialog = element.querySelector('dialog');
    if (!confirmDialog) throw new Error('Missing second archive confirm dialog');
    await click(button(confirmDialog, en.ui['groups.archive']));
    expect(archive).toHaveBeenCalledOnce();

    // Non-workspace GroupConversation archive confirmation
    archive.mockClear();
    await act(async () => {
      root.render(
        <GroupConversation
          workspace={false}
          summary={row}
          actions={actions}
          bots={bots}
          expandedTurns={{}}
          onExpandTurn={() => {}}
          onOpenSession={async () => {}}
          t={t}
        />,
      );
    });
    await vi.waitFor(() => expect(button(element, en.ui['groups.archive'])).toBeTruthy());
    await click(button(element, en.ui['groups.archive']));
    expect(archive).not.toHaveBeenCalled();
    const convDialog = required(element.querySelector('dialog'));
    await click(button(convDialog, en.ui['actions.cancel']));
    expect(archive).not.toHaveBeenCalled();
    await click(button(element, en.ui['groups.archive']));
    await click(button(required(element.querySelector('dialog')), en.ui['groups.archive']));
    expect(archive).toHaveBeenCalledOnce();

    // RoutinePanel delete modal has a Cancel button
    const removeRoutine = vi.fn(async () => {});
    const routineRecord = {
      id: 'routine-1',
      botId: 'alpha-bot',
      sessionId: 'session-1',
      title: 'Daily digest',
      prompt: 'Summarize updates',
      kind: 'every' as const,
      everySeconds: 3600,
      status: 'active' as const,
      scheduledAt: '2026-11-26T10:00:00.000Z',
    };
    const routineSnapshot = {
      loaded: true,
      error: undefined,
      nativeAvailable: true,
      routines: [routineRecord],
      legacy: [],
      legacyUnavailable: false,
      legacySkipped: 0,
    };
    const historySnapshot = { loaded: true, records: [], error: undefined, unavailable: false, more: false };
    const routineActions = {
      catalog: {
        subscribe: () => () => {},
        getSnapshot: () => routineSnapshot,
        refresh: async () => {},
      },
      remove: removeRoutine,
      deleteLegacy: vi.fn(),
      runNow: vi.fn(),
      update: vi.fn(),
      history: () => ({ subscribe: () => () => {}, getSnapshot: () => historySnapshot, loadMore: async () => {}, dispose: () => {} }),
    } as unknown as RoutineActions;
    await act(async () => {
      root.render(<RoutinePanel actions={routineActions} bots={[bot()]} botId="alpha-bot" onOpenSession={async () => {}} t={t} />);
    });
    await click(button(element, en.ui['actions.delete']));
    const routineDialog = required(element.querySelector('dialog'));
    await click(button(routineDialog, en.ui['actions.cancel']));
    expect(element.querySelector('dialog')).toBeNull();
    expect(removeRoutine).not.toHaveBeenCalled();
  });
});

describe('Issue #60: i18n formatting, enums, and copy parity', () => {
  it('formats lists, dates, numbers, relative time, and group preset names cleanly per locale', () => {
    expect(formatList(['Alpha', 'Beta'], 'en')).toBe(new Intl.ListFormat('en', { style: 'short', type: 'conjunction' }).format(['Alpha', 'Beta']));
    expect(formatList(['Alpha', 'Beta'], 'zh-CN')).toBe(new Intl.ListFormat('zh-CN', { style: 'short', type: 'conjunction' }).format(['Alpha', 'Beta']));
    expect(formatList(['Alpha', 'Beta'], 'en')).not.toContain('、');
    expect(resolveLocale('activity.locale')).toBeUndefined();
    expect(resolveLocale('en')).toBe('en');
    expect(resolveLocale('zh-CN')).toBe('zh-CN');
    expect(() => formatDateTime(Date.UTC(2026, 10, 26, 12, 0), 'activity.locale')).not.toThrow();
    expect(() => formatNumber(1234.5, 'activity.locale')).not.toThrow();

    const now = 1_700_000_000_000;
    expect(relativeTime(now, 'zh-CN', now)).toBe('刚刚');
    expect(relativeTime(now - 30_000, 'zh-CN', now)).toBe('刚刚');
    expect(relativeTime(now, 'zh', now)).toBe('刚刚');
    expect(relativeTime(now, 'en', now)).toBe(new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'short' }).format(0, 'second'));

    expect(groupRootPresetName('en-US')).toBe(en.ui['groups.presetName']);
    expect(groupRootPresetName('zh-CN')).toBe(zh.ui['groups.presetName']);
    expect(groupRootPresetName('en-US')).not.toContain('/');
    expect(groupRootPresetName('zh-CN')).not.toContain('/');
    // Desktop Host processes can report en-US while the built-in team was created in Chinese.
    expect(groupRootPresetName('en-US', ['总管 Bot', '杂活哥', '额度管家'])).toBe(zh.ui['groups.presetName']);
    expect(groupRootPresetName('zh-CN', ['Chief', 'Sidekick', 'Tally'])).toBe(en.ui['groups.presetName']);
  });

  it('localizes notification channels, connector transports, and replyTo labels while preserving wire values', async () => {
    const tZh = makeT('zh');
    const savePolicy = vi.fn(async (policy) => ({ ...policy, revision: 1, createdAt: 1, updatedAt: 1, schemaVersion: 1, scopeDigest: 'scope', targetDigest: 'in-app' }));
    const integrationsSnapshot = {
      loaded: true,
      loading: false,
      error: undefined,
      imSupported: true,
      desktopSupported: false,
      defaults: { dailyLimit: 20, cooldownSec: 60 },
      definitions: [],
      assignments: [],
      policies: [
        {
          id: 'pol-1',
          owner: { botId: 'alpha-bot', botCreatedAt: 1 },
          channel: 'in-app' as const,
          enabled: true,
          timezone: 'UTC',
          dailyLimit: 20,
          cooldownSec: 60,
          authorization: { mode: 'ask' as const },
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
          schemaVersion: 1 as const,
          scopeDigest: 'scope',
          targetDigest: 'in-app',
        },
      ],
      notifications: [],
    };
    const integrations = {
      catalog: {
        subscribe: () => () => {},
        getSnapshot: () => integrationsSnapshot,
        refresh: async () => {},
      },
      write: async <T,>(fn: () => Promise<T>) => fn(),
      notifications: () => ({ savePolicy, test: vi.fn(), markRead: vi.fn() }),
      connectors: () => ({ saveDefinition: vi.fn(), saveAssignment: vi.fn(), apply: vi.fn() }),
      credentials: () => undefined,
    } as unknown as IntegrationActions;
    const { element, root } = createHostMount();
    mounted.push({ root, element });

    await act(async () => {
      root.render(<NotificationsPanel actions={integrations} bots={[bot()]} onOpenSession={async () => {}} t={tZh} />);
    });
    await click(button(element, zh.ui['notifications.policies']));
    expect(element.textContent).toContain(zh.ui['notifications.channel.in-app']);
    await click(button(element, zh.ui['notifications.newPolicy']));
    const channelSelect = required([...element.querySelectorAll('select')].find((select) => [...select.options].some((o) => o.value === 'in-app')));
    expect([...channelSelect.options].map((o) => [o.value, o.textContent])).toEqual([
      ['in-app', zh.ui['notifications.channel.in-app']],
      ['im', zh.ui['notifications.channel.im']],
    ]);

    await act(async () => {
      root.render(
        <ConnectorEditor
          actions={integrations}
          active
          busy={false}
          perform={async (fn) => { await fn(); }}
          onCancel={() => {}}
          t={tZh}
        />,
      );
    });
    const transportSelect = required([...element.querySelectorAll('select')][1]);
    expect([...transportSelect.options].map((o) => [o.value, o.textContent])).toEqual([
      ['streamable-http', zh.ui['connectors.transport.streamable-http']],
      ['stdio', zh.ui['connectors.transport.stdio']],
    ]);

    await act(async () => {
      root.render(
        <MessageCard
          node={{
            key: 'k1',
            id: 'm1',
            kind: 'dsh-bot-message',
            target: 'chat',
            anchorSeq: 1,
            location: { kind: 'unresolved' },
            visibility: 'visible',
            data: {
              source: {
                kind: 'dsh-bot-message',
                direction: 'received',
                mode: 'reply',
                priority: 'normal',
                from: { botId: 'alpha', botCreatedAt: 1 },
                to: { botId: 'beta', botCreatedAt: 1 },
                threadId: 'thread-12345678',
                replyTo: 'origin-87654321',
                requestId: 'req-1',
                displaySnapshots: { from: { name: 'Alpha' }, to: { name: 'Beta' } },
              },
              text: 'Hello back',
              time: 1_700_000_000_000,
            },
          } as never}
          t={tZh}
        />,
      );
    });
    await click(element.querySelector('button[aria-expanded]') as HTMLButtonElement);
    expect(element.textContent).toContain(`${zh.ui['messages.replyTo']}: origin-8`);
    expect(element.textContent).not.toContain('replyTo:');
  });

  it('maintains EN/ZH parity, resolves ZH 资料 collision, aligns semantic drifts, and removes Supergroup codename from user-facing copy', () => {
    expect(Object.keys(en.ui).sort()).toEqual(Object.keys(zh.ui).sort());
    expect(zh.ui['groups.export.receipt.preferenceFailed']).toContain('不要重发');
    expect(en.ui['groups.mentionRequired']).toContain('round');
    expect(zh.ui['groups.mentionRequired']).toContain('开始一轮');
    expect(en.ui['simple.automaticTeam']).not.toMatch(/Supergroup/i);
    expect(zh.ui['simple.automaticTeam']).not.toMatch(/Supergroup/i);
    expect(en.config.supergroup.$description).not.toMatch(/Supergroup/i);
    expect(zh.config.supergroup.$description).not.toMatch(/Supergroup/i);

    // Three-way "资料" collision resolved into distinct ZH labels
    expect(new Set([zh.ui['chat.profile'], zh.ui['memory.kindProfile'], zh.ui['botMode.materials']]).size).toBe(3);
    expect(zh.ui['chat.profile']).not.toBe('资料');
    expect(zh.ui['memory.kindProfile']).not.toBe('资料');
    expect(zh.ui['botMode.materials']).not.toBe('资料');

    // No hardcoded Chinese list joins remain in client components
    for (const file of [
      'src/client/components/GroupsPanel.tsx',
      'src/client/components/GroupExportQueue.tsx',
      'src/client/components/GroupExportReview.tsx',
      'src/client/components/MemberRemovalDialog.tsx',
      'src/client/components/RosterManagement.tsx',
      'src/client/components/TeamRecipes.tsx',
    ]) {
      expect(readFileSync(file, 'utf8'), `${file} must not hardcode join('、')`).not.toContain("join('、')");
    }
  });
});
