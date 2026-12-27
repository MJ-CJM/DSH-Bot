// @vitest-environment jsdom
import { required } from '../fixtures/required.js';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Context } from '@deepseek-ai/cordis';
import type { SessionId } from '@deepseek-ai/dsh-session/types';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { FirstChatHint } from '../../src/client/components/FirstChatHint.js';
import { GroupOverview } from '../../src/client/components/GroupOverview.js';
import { GroupConversation } from '../../src/client/components/GroupsPanel.js';
import { createGroupActions } from '../../src/client/groups-state.js';
import type { GroupMethods } from '../../src/shared/groups-contract.js';
import { bots as fixtureBots, summary, view } from './group-fixture.js';
import { bot, button, click, fill, mountClient } from './helpers.js';
import { findBuiltInTownBot } from '../../src/shared/town-catalog.js';
import { townBotCardSchema } from '../../src/shared/town.js';

const mounted: Awaited<ReturnType<typeof mountClient>>[] = [];
async function mount(...args: Parameters<typeof mountClient>) {
  const app = await mountClient(...args);
  mounted.push(app);
  return app;
}

afterEach(async () => {
  for (const app of mounted.splice(0).reverse()) await app.dispose();
  vi.restoreAllMocks();
});

describe('Bot & Group Town Client UI', () => {
  it('starts with six or fewer ready templates, searches the entire catalog and expands without creating anything', async () => {
    const app = await mount([], 'zh');
    await click(button(app.container, zh.ui['navigation.town']));
    const cards = () => [...app.container.querySelectorAll('[data-town-card]')];
    expect(cards().length).toBeGreaterThan(0);
    expect(cards().length).toBeLessThanOrEqual(6);
    expect(cards().every(card => card.textContent?.includes(zh.ui['town.readiness.ready']))).toBe(true);
    const search = required(app.container.querySelector<HTMLInputElement>('[data-town-search]'));
    await fill(search, 'T09');
    expect(app.container.querySelector('[data-town-action="T09"]')?.textContent).toContain(zh.ui['town.previewGroup']);
    await fill(search, '');
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-town-browse-all]')));
    expect(cards()).toHaveLength(126);
    expect(app.remote.town.assembleGroup).not.toHaveBeenCalled();
    expect(app.remote.town.installBot).not.toHaveBeenCalled();
  });

  it('keeps a manual role until the generated version is selected and does not write during comparison', async () => {
    const app = await mount([], 'en');
    await click(button(app.container, en.ui['navigation.town']));
    await fill(required(app.container.querySelector<HTMLInputElement>('[data-town-search]')), 'G07');
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-town-action="G07"]')));
    const modal = required(document.querySelector('[data-town-install-modal="G07"]'));
    expect(modal.querySelector('[data-town-bot-impact]')?.textContent).toContain(en.ui['town.noAutomation']);
    const role = required(modal.querySelector<HTMLTextAreaElement>('[data-town-persona-input]'));
    await fill(role, 'Keep my edits.');
    await fill(required(modal.querySelector<HTMLInputElement>('[data-town-param="关注领域"]')), 'Research Methods');
    expect(role.value).toBe('Keep my edits.');
    expect(modal.querySelector('[data-town-generated]')?.textContent).toContain('Research Methods');
    await click(required(modal.querySelector<HTMLElement>('[data-town-compare] summary')));
    await click(button(modal, en.ui['town.restore']));
    expect(role.value).toContain('Research Methods');
    expect(modal.querySelector('[data-town-compare]')).toBeNull();
    expect(app.remote.town.installBot).not.toHaveBeenCalled();
  });

  it('tracks member reuse, publication scope, manual role changes and invalid playbooks before writing', async () => {
    const app = await mount([bot({ id: 'assistant', name: 'Chief' }), bot({ id: 'alternative', name: 'New lead' })], 'en');
    await click(button(app.container, en.ui['navigation.town']));
    await fill(required(app.container.querySelector<HTMLInputElement>('[data-town-search]')), 'T05');
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-town-action="T05"]')));
    const impact = await vi.waitFor(() => required(document.querySelector('[data-town-group-impact]')));
    expect(impact.textContent).toContain('1 new group · Create 2 · Reuse 1');
    expect(impact.textContent).toContain(en.ui['town.groupWorkspace']);
    expect(impact.textContent).toContain(en.ui['town.exportOn']);
    const slot = required(document.querySelector('[data-town-slot="role-1"]'));
    const member = required(slot.querySelector('select'));
    await fill(member, 'create');
    expect(impact.textContent).toContain('1 new group · Create 3 · Reuse 0');
    await fill(member, 'reuse:alternative:1');
    expect(slot.textContent).toContain(en.ui['town.slotMatch.manual']);
    expect(impact.textContent).toContain('New lead supervises delivery');
    await click(required(impact.querySelector('input')));
    expect(impact.textContent).toContain(en.ui['town.exportOff']);
    const playbook = required(document.querySelector<HTMLTextAreaElement>('[data-town-playbook-input]'));
    const submit = required(document.querySelector<HTMLButtonElement>('[data-town-group-submit]'));
    await fill(playbook, `sk-${'x'.repeat(24)}`);
    expect(submit.disabled).toBe(true);
    expect(document.querySelector('[data-town-group-modal] [role="alert"]')?.textContent).toBe(en.ui['town.errorSecret']);
    await fill(playbook, 'Check the result');
    expect(document.querySelector('[data-town-compare]')).not.toBeNull();
    expect(app.remote.town.assembleGroup).not.toHaveBeenCalled();
    expect(app.remote.town.installBot).not.toHaveBeenCalled();
    await click(submit);
    expect(app.remote.town.assembleGroup).toHaveBeenCalledWith(expect.objectContaining({
      autoAllowExport: false, playbookOverride: 'Check the result',
      slots: expect.arrayContaining([{ roleId: 'role-1', mode: 'reuse', bot: { botId: 'alternative', botCreatedAt: 1 } }]),
    }));
  });

  it('navigates to Town, displays 10-district Whale Strip, filters cards, and installs a single Bot', async () => {
    const chief = { ...bot({ id: 'assistant', name: 'Chief' }), builtinRole: 'chief' as const };
    const app = await mount([chief], 'en');

    await click(button(app.container, en.ui['navigation.town']));

    expect(app.container.querySelector('[data-town-page]')).not.toBeNull();
    expect(app.container.textContent).toContain('Bot & Group Town');
    expect(app.container.querySelector('[data-town-page] svg[data-bot-brand-color]')?.getAttribute('data-bot-brand')).toBe('companions');
    expect(app.container.querySelector('[data-town-district="team"] svg[data-bot-brand-color]')?.getAttribute('data-bot-brand')).toBe('companions');
    expect(app.container.querySelector('[data-town-whale-strip]')).not.toBeNull();
    expect(app.container.querySelectorAll('[data-town-district]')).toHaveLength(10);
    // Chief lights up M01 (1 / 126), and My Town immediately shows My Town (1).
    expect(app.container.querySelector('[data-town-lit-count]')?.textContent).toContain('1 / 126');
    expect(app.container.querySelector('[data-town-kind="mine"]')?.textContent).toBe('My Town (1)');
    await click(app.container.querySelector('[data-town-kind="mine"]') as HTMLElement);
    expect(app.container.querySelector('[data-town-card="M01"]')).not.toBeNull();
    expect(app.container.querySelector('[data-town-card="G07"]')).toBeNull();
    await click(app.container.querySelector('[data-town-kind="all"]') as HTMLElement);

    // Filter to M01 via search and verify Open Chat action appears.
    const search = app.container.querySelector('[data-town-search]') as HTMLInputElement;
    await fill(search, 'M01');
    expect(app.container.querySelector('[data-town-card="M01"]')).not.toBeNull();
    expect(app.container.querySelector('[data-town-open="M01"]')).not.toBeNull();

    // Search G07 Deep Researcher, open install modal, fill param, and install.
    await fill(search, 'G07');
    await click(app.container.querySelector('[data-town-action="G07"]') as HTMLElement);
    const modal = document.querySelector('[data-town-install-modal="G07"]');
    expect(modal).not.toBeNull();

    const paramInput = document.querySelector('[data-town-param="关注领域"]') as HTMLInputElement;
    await fill(paramInput, 'Privacy Systems');
    const personaArea = document.querySelector('[data-town-persona-input]') as HTMLTextAreaElement;
    expect(personaArea.value).toContain('Privacy Systems');

    await click(document.querySelector('[data-town-install-submit]') as HTMLElement);
    await vi.waitFor(() => {
      expect(app.remote.town.installBot).toHaveBeenCalledWith(
        expect.objectContaining({ cardId: 'G07', botId: 'deep-researcher', language: 'en' }),
      );
    });
  });

  it.each([['T01', undefined], ['T05', 'role-1'], ['T09', 'role-3']] as const)(
    'previews the actual group mode and supervised role for %s', async (cardId, leaderRole) => {
      const app = await mount([], 'en');
      await click(button(app.container, en.ui['navigation.town']));
      await fill(app.container.querySelector('[data-town-search]') as HTMLInputElement, cardId);
      await click(app.container.querySelector(`[data-town-action="${cardId}"]`) as HTMLElement);
      const modal = required(document.querySelector(`[data-town-group-modal="${cardId}"]`));
      await vi.waitFor(() => expect(modal.querySelector('[data-town-slot]')).not.toBeNull());
      expect(modal.textContent).toContain(en.ui[leaderRole ? 'groups.leader' : 'groups.natural']);
      expect(modal.textContent).not.toContain(en.ui[leaderRole ? 'groups.natural' : 'groups.leader']);
      const supervised = [...modal.querySelectorAll('[data-town-slot]')]
        .filter(slot => slot.textContent?.includes(en.ui['groups.supervision']));
      expect(supervised.map(slot => slot.getAttribute('data-town-slot'))).toEqual(leaderRole ? [leaderRole] : []);
    },
  );

  it('assembles a Bot Group through TownGroupModal, shows starterPrompt in FirstChatHint, and fills group starter prompt', async () => {
    const chief = { ...bot({ id: 'assistant', name: 'Chief' }), builtinRole: 'chief' as const };
    const app = await mount([chief], 'en');
    await click(button(app.container, en.ui['navigation.town']));

    const search = app.container.querySelector('[data-town-search]') as HTMLInputElement;
    await fill(search, 'T05');
    await click(app.container.querySelector('[data-town-action="T05"]') as HTMLElement);

    await vi.waitFor(() => {
      expect(document.querySelector('[data-town-group-modal="T05"] [data-town-slot="role-1"]')).not.toBeNull();
    });
    expect(app.remote.town.previewGroup).toHaveBeenCalledWith({ cardId: 'T05', language: 'en', slotOverrides: [] });

    await click(document.querySelector('[data-town-group-submit]') as HTMLElement);
    await vi.waitFor(() => {
      expect(app.remote.town.assembleGroup).toHaveBeenCalledWith(
        expect.objectContaining({
          cardId: 'T05',
          language: 'en',
          slots: expect.arrayContaining([expect.objectContaining({ roleId: 'role-1', mode: 'reuse' })]),
        }),
      );
    });

    // Verify FirstChatHint uses Bot.starterPrompt for a Town-installed Bot on a blank session.
    const tFn = ((key: keyof typeof en.ui, params?: Record<string, unknown>) => {
      const raw = en.ui[key] ?? String(key);
      return params ? raw.replace(/\{(\w+)\}/gu, (_, name) => String(params[name] ?? '')) : raw;
    }) as PropsLocale<'dsh-bot'>['t'];

    const hostEl = document.createElement('div');
    document.body.append(hostEl);
    const root = createRoot(hostEl);
    const townBot = bot({
      id: 'fridge-recipes',
      name: 'Fridge Recipe Planner',
      description: 'Suggests 3 dinner recipes.',
      townCardId: 'L02',
      starterPrompt: 'I have eggs and tomatoes.',
    });
    const fakeCatalog = () => ({
      loaded: true,
      loading: false,
      pollIntervalMs: 5000,
      entries: [
        {
          bot: townBot,
          status: {
            id: 'fridge-recipes',
            presetId: 'p',
            mainSessionId: 's-town',
            mainSessionState: 'ok' as const,
            preset: { state: 'ok' as const },
          },
        },
      ],
    });
    const fakeActivity = () => ({ loaded: true, loading: false, pollIntervalMs: 5000, sessions: [], bots: [] });
    await act(async () => {
      root.render(
        <FirstChatHint
          sessionId={'s-town' as SessionId}
          useSessions={(() => ({ ids: [], byId: {} })) as never}
          usePanelInfo={(() => ({})) as never}
          useCatalog={fakeCatalog as never}
          useActivity={fakeActivity as never}
          onOpenBot={() => {}}
          onMarkRead={async () => {}}
          t={tFn}
        />,
      );
    });
    expect(hostEl.textContent).toContain('Try asking: I have eggs and tomatoes.');
    await act(async () => {
      root.unmount();
    });
    hostEl.remove();

    // Verify blank GroupConversation with townCardId/starterPrompt renders fill button and populates draft.
    const gCtx = new Context();
    const gData = view();
    gData.messages = [];
    gData.turns = [];
    gData.hasEarlier = false;
    gData.group.townCardId = 'T05';
    gData.group.playbook = 'Coordinate strictly by role.';
    gData.group.starterPrompt = 'Chief: assign Sidekick to summarize this brief.';
    const remote = {
      view: async () => ({ ok: true, value: gData }),
      list: async () => ({ ok: true, value: [summary()] }),
    } as unknown as GroupMethods;
    gCtx.provide('remote.dshBot.groups', remote);
    const actions = createGroupActions(gCtx, {});
    const gEl = document.createElement('div');
    document.body.append(gEl);
    const gRoot = createRoot(gEl);
    await act(async () => {
      gRoot.render(
        <GroupConversation
          workspace={true}
          summary={summary()}
          actions={actions}
          bots={fixtureBots}
          expandedTurns={{}}
          onExpandTurn={() => {}}
          onOpenSession={async () => {}}
          t={tFn}
        />,
      );
    });
    await vi.waitFor(() => expect(gEl.querySelector('[data-group-fill-starter]')).not.toBeNull());
    await click(gEl.querySelector('[data-group-fill-starter]') as HTMLElement);
    expect((gEl.querySelector('textarea') as HTMLTextAreaElement).value).toBe(
      'Chief: assign Sidekick to summarize this brief.',
    );
    await act(async () => {
      gRoot.unmount();
    });
    await gCtx.fiber.dispose();
    gEl.remove();
  });

  it('lists unmatched local Bots in My Town and exposes direct save-to-town actions on Bot profiles and Groups', async () => {
    const chief = { ...bot({ id: 'assistant', name: 'Chief' }), builtinRole: 'chief' as const };
    const customHelper = bot({
      id: 'custom-helper',
      name: 'Custom Helper',
      description: 'Reviews pull requests concisely.',
      persona: { prefix: 'Review diffs carefully.' },
    });
    const app = await mount([chief, customHelper], 'en');

    await click(button(app.container, en.ui['navigation.town']));
    expect(app.container.querySelector('[data-town-kind="mine"]')?.textContent).toBe('My Town (2)');

    await click(app.container.querySelector('[data-town-kind="mine"]') as HTMLElement);
    expect(app.container.querySelector('[data-town-card="M01"]')).not.toBeNull();
    expect(app.container.querySelector('[data-town-local-bot="custom-helper"]')).not.toBeNull();
    expect(app.container.querySelector('[data-town-open-local-bot="custom-helper"]')).not.toBeNull();

    await click(app.container.querySelector('[data-town-capture-bot="custom-helper"]') as HTMLElement);
    await vi.waitFor(() => {
      expect(app.remote.town.captureBot).toHaveBeenCalledWith({
        bot: { botId: 'custom-helper', botCreatedAt: customHelper.createdAt },
        language: 'en',
      });
    });

    // Open Custom Helper's Bot detail via My Bots row click, and verify direct Save to My Town button.
    await click(button(app.container, en.ui['navigation.myBots']));
    await click(button(app.container, 'Custom Helper'));
    const saveBotBtn = app.container.querySelector('[data-bot-save-town]') as HTMLButtonElement | null;
    expect(saveBotBtn).not.toBeNull();
    expect(saveBotBtn?.textContent).toBe(en.ui['town.saveBotToTown']);
    await click(required(saveBotBtn));
    await vi.waitFor(() => {
      expect(app.remote.town.captureBot).toHaveBeenCalledTimes(2);
    });

    // Verify GroupOverview surfaces Save Team to My Town in the Settings tab.
    const tFn = ((key: keyof typeof en.ui, params?: Record<string, unknown>) => {
      const raw = en.ui[key] ?? String(key);
      return params ? raw.replace(/\{(\w+)\}/gu, (_, name) => String(params[name] ?? '')) : raw;
    }) as PropsLocale<'dsh-bot'>['t'];
    const gCtx = new Context();
    const gData = view();
    gCtx.provide('remote.dshBot.groups', {
      view: async () => ({ ok: true, value: gData }),
      list: async () => ({ ok: true, value: [summary()] }),
    } as unknown as GroupMethods);
    const saveToTown = vi.fn(async () => {});
    const actions = { ...createGroupActions(gCtx, {}), saveToTown };
    const gEl = document.createElement('div');
    document.body.append(gEl);
    const gRoot = createRoot(gEl);
    await act(async () => {
      gRoot.render(
        <GroupOverview
          summary={summary()}
          actions={actions}
          bots={fixtureBots}
          t={tFn}
        />,
      );
    });
    await vi.waitFor(() => expect(button(gEl, en.ui['groups.view.settings'])).not.toBeNull());
    await click(button(gEl, en.ui['groups.view.settings']));
    await vi.waitFor(() => expect(gEl.querySelector('[data-group-save-town]')).not.toBeNull());
    await click(gEl.querySelector('[data-group-save-town]') as HTMLElement);
    await vi.waitFor(() => {
      expect(saveToTown).toHaveBeenCalledWith({ groupId: gData.group.id, groupCreatedAt: gData.group.createdAt });
    });
    await act(async () => {
      gRoot.unmount();
    });
    await gCtx.fiber.dispose();
    gEl.remove();
  });

  it('surfaces Save Team to My Town inside the left GroupDirectory More menu only for eligible groups', async () => {
    const activeGroup = summary();
    const archivedGroup = {
      ...summary(),
      group: { ...summary().group, id: 'group:archived', name: 'Archived team', rootSessionId: 'root-archived', archived: true },
    };
    const autoGroup = {
      ...summary(),
      group: {
        ...summary().group,
        id: 'group:auto',
        name: 'Auto team',
        rootSessionId: 'root-auto',
        supergroup: {
          workId: 'work-1',
          originSessionId: 'origin-1',
          originMessageId: 'msg-1',
          owner: { botId: 'alpha', botCreatedAt: 1 },
          readers: [{ botId: 'alpha', botCreatedAt: 1 }],
          expiresAt: Date.now() + 60_000,
        },
      },
    };
    const app = await mount([...fixtureBots], 'en', (remote) => {
      remote.data.groups = [activeGroup, archivedGroup, autoGroup];
      remote.data.groupView = view();
    });

    await click(button(app.container, en.ui['groups.title']));
    await vi.waitFor(() => {
      expect(app.container.querySelector('[data-group-directory-row="group:one"]')).not.toBeNull();
    });

    await click(button(app.container, `${en.ui['card.more']} · ${activeGroup.group.name}`));
    const saveItem = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (el) => el.textContent?.trim() === en.ui['town.saveGroupToTown'],
    );
    expect(saveItem).toBeDefined();
    if (!saveItem) throw new Error('Missing Save Team to My Town menu item');
    await click(saveItem);
    await vi.waitFor(() => {
      expect(app.remote.town.captureGroup).toHaveBeenCalledWith({
        group: { groupId: activeGroup.group.id, groupCreatedAt: activeGroup.group.createdAt },
        language: 'en',
      });
    });
    await vi.waitFor(() => {
      expect(app.container.textContent).toContain(en.ui['town.savedNotice']);
    });

    await click(button(app.container, `${en.ui['card.more']} · ${archivedGroup.group.name}`));
    expect(
      [...document.querySelectorAll('[role="menuitem"]')].some((el) => el.textContent?.trim() === en.ui['town.saveGroupToTown']),
    ).toBe(false);

    await click(button(app.container, `${en.ui['card.more']} · ${autoGroup.group.name}`));
    expect(
      [...document.querySelectorAll('[role="menuitem"]')].some((el) => el.textContent?.trim() === en.ui['town.saveGroupToTown']),
    ).toBe(false);
  });

  it('previews imports (new, overwrite, built-in skipped) and confirms before deleting a custom card', async () => {
    const custom = (id: string, name: string) => townBotCardSchema.parse({
      id, district: 'office', readiness: 'ready', name: { zh: name, en: name }, oneLiner: { zh: name, en: name },
      avatarColor: 'indigo', avatarVariant: 'classic', suggestedBotId: 'helper', template: 'standard',
      persona: { zh: 'Help.', en: 'Help.' }, promptLanguage: 'bilingual', verify: { zh: 'Hi', en: 'Hi' },
      params: [], related: [], source: { origin: 'custom' },
    });
    const existing = custom('custom-bot-helper', 'Helper');
    const app = await mount([bot({ id: 'assistant', name: 'Chief' })], 'en', (remote) => {
      remote.data.townCustom = { bots: [existing], groups: [] };
    });
    await click(button(app.container, en.ui['navigation.town']));
    await vi.waitFor(() => expect(app.container.querySelector('[data-town-card="custom-bot-helper"]')).not.toBeNull());

    const bundle = { format: 'dsh-bot-town', version: 1, bots: [findBuiltInTownBot('M01'), custom('custom-bot-helper', 'Helper v2'), custom('custom-bot-new', 'Newcomer')] };
    const input = app.container.querySelector('[data-town-import-input]') as HTMLInputElement;
    Object.defineProperty(input, 'files', { configurable: true, value: [new File([JSON.stringify(bundle)], 'town.json', { type: 'application/json' })] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    const preview = await vi.waitFor(() => {
      const node = document.querySelector('[data-town-import-preview]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(preview.textContent).toContain('Newcomer');
    expect(preview.querySelector('[data-town-import-overwrite]')?.textContent).toContain('Helper v2');
    expect(preview.textContent).toContain(en.ui['town.importPreviewSkipped'].replace('{count}', '1'));
    expect(app.remote.town.importBundle).not.toHaveBeenCalled();
    await click(document.querySelector('[data-town-import-new-only]') as HTMLElement);
    await vi.waitFor(() => expect(app.remote.town.importBundle).toHaveBeenCalledTimes(1));
    expect(vi.mocked(app.remote.town.importBundle).mock.calls[0]?.[0].bots?.map((card) => card.id)).toEqual(['custom-bot-new']);

    // Invalid JSON is reported as such, not as a generic failure.
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['{not json'], 'bad.json')] });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
    await vi.waitFor(() => expect(document.body.textContent).toContain(en.ui['town.importInvalidFile']));

    // Delete asks first; cancelling keeps the card.
    await click(app.container.querySelector('[data-town-remove="custom-bot-new"]') as HTMLElement);
    expect(document.querySelector('[data-town-remove-confirm="custom-bot-new"]')).not.toBeNull();
    expect(app.remote.town.removeCustom).not.toHaveBeenCalled();
    await click(document.querySelector('[data-town-remove-submit]') as HTMLElement);
    await vi.waitFor(() => expect(app.remote.town.removeCustom).toHaveBeenCalledWith('custom-bot-new'));
  });
});
