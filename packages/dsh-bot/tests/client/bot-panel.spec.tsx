// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { BOT_PANEL_ID, BOT_PANEL_KIND, BotRightPanel, panelEntry, type BotRightPanelProps } from '../../src/client/components/BotRightPanel.js';
import type { SessionBotBadgeProps } from '../../src/client/components/SessionBotBadge.js';
import { BotMaterialsWorkspace, type MaterialsWorkspaceActions, ChatEngineProfile } from '../../src/client/components/BotMaterialsWorkspace.js';
import { mainChatState } from '../../src/client/main-chat-state.js';
import type { DispatchActions } from '../../src/client/components/ExternalDispatch.js';
import type { DispatchPage } from '../../src/shared/external-dispatch.js';
import type { BotCatalogEntry } from '../../src/client/state.js';
import type { BotDetailSource } from '../../src/client/detail-state.js';
import { capabilityRequest } from '../../src/shared/capabilities-contract.js';
import { botKeySchema } from '../../src/shared/identity.js';
import { capabilities, type ProactiveStatus, type Suggestion } from '../../src/shared/proactive/protocol.js';
import { workSchema, type ProactiveWork } from '../../src/shared/proactive/work.js';
import { bot, button, click, field, fill, mountClient } from './helpers.js';

const cleanups: Array<() => Promise<void>> = [];
const statuses = [
  { id: 'alpha-bot', presetId: 'host-selected/alpha-bot', mainSessionId: 'alpha-main', preset: { state: 'ok' as const } },
  { id: 'beta-bot', presetId: 'host-selected/beta-bot', mainSessionId: 'beta-main', preset: { state: 'ok' as const } },
];
async function mount(language: 'en' | 'zh' = 'en', rightSidebar = true) {
  const app = await mountClient([bot(), bot({ id: 'beta-bot', name: 'Beta', description: 'Reviews notes' })], language,
    (remote) => { remote.data.statuses = statuses; }, {}, undefined, rightSidebar);
  cleanups.push(app.dispose);
  await app.unmountPage();
  return app;
}
const navigation = (params: unknown, revision = 1, visible = true) => () => ({ tab: { visible, navigation: { address: '', params, revision } } });
const botCreatedAt = bot().createdAt;
const isPanel = (options: Record<string, unknown>) => options.key === BOT_PANEL_ID;
const isPreview = (options: Record<string, unknown>) => options.id === 'dsh-bot-preview';
const selectedTab = (container: HTMLElement) => container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
type App = Awaited<ReturnType<typeof mountClient>>;
async function mountPreview(app: App) {
  const preview = await app.mountEntry('shell.overlay', isPreview);
  cleanups.push(preview.unmount);
  return preview.container;
}
async function mountIdentity(app: App, sessionId: string, blank = false) {
  const useSessions: SessionBotBadgeProps['useSessions'] = select => select({ byId: { [sessionId]: { blank, retainedBy: { mainView: 1 } } } } as never);
  const usePanelInfo: SessionBotBadgeProps['usePanelInfo'] = select => select({ activePanelId: null });
  const surface = await app.mountEntry(blank ? 'conversation.input.dock' : 'conversation.session.header.utilities',
    options => options.id === (blank ? 'dsh-bot-empty-identity' : 'dsh-bot'), { sessionId, useSessions, usePanelInfo });
  cleanups.push(surface.unmount);
  return surface.container;
}
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Compact Bot details preview', () => {
  it('waits for the new file and catalog revision before reviewing Codex, without sending', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div'), root = createRoot(container);
    document.body.append(container);
    cleanups.push(async () => { await act(async () => root.unmount()); container.remove(); });
    const record = bot({ id: 'alpha-bot', name: 'Alpha Bot', workInstructions: 'Original instructions' });
    const page: DispatchPage = { kind: 'dispatch', enabled: true, online: true, previewChars: 50, connections: [], rows: [],
      sessionId: 'alpha-main', chatAvailable: true, preference: { id: 'codex-1', directory: '/approved',
        bot: { botId: record.id, botCreatedAt: record.createdAt } } };
    const operations: string[] = [];
    let revision = record.updatedAt;
    let text = record.workInstructions ?? '';
    const actions: MaterialsWorkspaceActions = {
      dispatch: { request: async (_, op) => { operations.push(op.op); return page; }, watch: () => () => {}, allow: async () => {} },
      work: {} as MaterialsWorkspaceActions['work'], read: vi.fn(), onSaveRole: vi.fn(), onDismissUnsavedRole: vi.fn(),
      files: async (_, op) => {
        if (op.op === 'write') { revision++; text = op.content; }
        return { kind: 'files', root: '/private', paths: ['AGENTS.md'], file: op.op === 'list' ? undefined :
          { path: 'AGENTS.md', generated: true, revision, content: text, workInstructions: text, hash: `version-${revision}` } };
      },
    };
    const render = () => act(async () => root.render(<BotMaterialsWorkspace actions={actions}
      entry={{ bot: { ...record, updatedAt: revision, workInstructions: text }, status: statuses[0] }}
      t={key => (en.ui as Record<string,string>)[key] ?? key} />));
    await render();
    await click(button(container, 'AGENTS.md'));
    await fill(field(container, en.ui['files.workInstructions']), 'Reviewed change');
    expect(container.textContent).toContain('Original instructions');
    await click(button(container, en.ui['materials.saveReview']));
    expect(text).toBe('Reviewed change');
    expect(document.querySelector('dialog')).toBeNull();
    await render();
    expect(document.querySelector('dialog')?.textContent).toContain(en.ui['engine.settings']);
    expect(new Set(operations)).toEqual(new Set(['list']));
  });

  it.each(['en', 'zh'] as const)('checks the selected ACP revision and live chat in the overview (%s)', async language => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const labels = language === 'zh' ? zh.ui : en.ui;
    const record = bot({ id: 'researcher', name: 'Researcher' });
    const container = document.createElement('div'), root = createRoot(container);
    cleanups.push(async () => { await act(async () => root.unmount()); });
    const connection = { id: 'acp:one', name: 'Offline', option: 'generation1', state: 'ready' as const };
    const preference = { id: 'chat', bot: { botId: record.id, botCreatedAt: record.createdAt }, directory: '/private',
      engine: 'acp' as const, connectionId: connection.id, runtimeFingerprint: connection.option, engineName: connection.name };
    const runtime = { source: 'local' as const, engine: 'acp' as const, version: 'v1', location: '/private', connectionId: connection.id };
    const chat = { id: preference.id, runtime, account: 'anonymous', directory: '/private', model: 'local',
      sources: [], access: 'read-only' as const, includeRole: false, includeInstructions: false };
    let page: DispatchPage = { kind: 'dispatch', enabled: true, online: true, previewChars: 50, connections: [], rows: [],
      sessionId: 'main', chatAvailable: false, products: [], preference, chat, acp: [connection] };
    const actions: DispatchActions = { request: async () => page, watch: () => () => {}, allow: async () => {} };
    const store = mainChatState(actions, record, 'main');
    await act(async () => { root.render(<ChatEngineProfile bot={record} sessionId="main" actions={actions}
      t={key => (labels as Record<string, string>)[key] ?? key} />); });
    expect(container.textContent).toContain(labels['acp.ready']);
    expect(container.textContent).toContain(labels['acp.limit']);
    expect(container.textContent).not.toContain(labels['engine.changed']);
    expect(container.textContent).not.toContain('/private');
    expect(container.textContent).not.toContain(labels['profile.codexContext']);
    const live = { endpoint:'local', provider:'provider', variable:'TEST', models:[
      { id:'default', option: connection.option }, {id:'alternate',option:'second'}] };
    for(const {id:model,option} of live.models) {
      page = { ...page, preference:{...preference,runtimeFingerprint:option}, acp:[{...connection,live}],
        chat:{...chat,live:true,model,includeRole:true} };
      await act(async () => { await store.refresh(); });
      expect(container.textContent).toContain(model);
      expect(container.textContent).not.toContain(labels['acp.limit']);
      expect(container.textContent).not.toContain(labels['engine.changed']);
    }
    page = { ...page, preference, acp:[connection] };
    for (const inactive of [undefined, { ...chat, id: 'other' },
      { ...chat, runtime: { ...runtime, connectionId: 'acp:other' } }]) {
      page = { ...page, chat: inactive };
      await act(async () => { await store.refresh(); });
      expect(container.textContent).toContain(labels['acp.idle']);
      expect(container.textContent).not.toContain(labels['acp.ready']);
    }
    for (const unavailable of [[], [{ ...connection, option: 'replaced' }], [{ ...connection, state: 'disabled' as const }]]) {
      page = { ...page, chat, acp: unavailable };
      await act(async () => { await store.refresh(); });
      expect(container.textContent).toContain(labels['engine.changed']);
      expect(container.textContent).not.toContain(labels['acp.ready']);
    }
  });

  it.each(['en', 'zh'] as const)('distinguishes the current Codex grants, stale preference and DSH defaults (%s)', async language => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const labels = language === 'zh' ? zh.ui : en.ui;
    const record = bot({ id: 'researcher', name: 'Researcher', allowedExecutors: ['codex'],
      persona: { prefix: 'role details' }, workInstructions: 'work details' });
    const container = document.createElement('div'), root = createRoot(container);
    cleanups.push(async () => { await act(async () => root.unmount()); });
    const chat = { id: 'codex-1', account: 'owner@example.invalid', model: 'connected-model', directory: '/chosen-project',
      sources: [], access: 'workspace-write' as const, includeRole: true, includeInstructions: false, contextSent: false };
    let page: DispatchPage = { kind: 'dispatch', enabled: true, online: true, previewChars: 50, connections: [], rows: [], sessionId: 'main',
      chatAvailable: true, chat, preference: { id: chat.id, directory: chat.directory, bot: { botId: record.id, botCreatedAt: record.createdAt } } };
    const actions: DispatchActions = { request: async () => page, watch: () => () => {}, allow: async () => {} };
    const store = mainChatState(actions, record, 'main');
    await act(async () => { root.render(<ChatEngineProfile bot={record} sessionId="main" actions={actions}
      t={key => (labels as Record<string, string>)[key] ?? key} />); });
    expect(container.textContent).toContain(chat.model);
    expect(container.textContent).toContain(chat.directory);
    expect(container.textContent).toContain(labels['dispatch.workspace-write']);
    expect(container.textContent).toContain(labels['profile.shareOnFirstTurn']);
    expect(container.textContent).toContain(labels['profile.notShared']);
    expect(container.textContent).not.toContain(chat.account);
    page = { ...page, chat: { ...chat, contextSent: true } };
    await act(async () => { await store.refresh(); });
    expect(container.textContent).toContain(labels['profile.sharedOnFirstTurn']);
    page = { ...page, chat: undefined };
    await act(async () => { await store.refresh(); });
    expect(container.textContent).toContain(labels['engine.reconnect']);
    expect(container.textContent).not.toContain(chat.directory);
    expect(container.textContent).not.toContain(labels['dispatch.workspace-write']);
    page = { ...page, chatAvailable: false };
    await act(async () => { await store.refresh(); });
    expect(container.textContent).toContain(labels['engine.codexUnavailable']);
    expect(container.querySelector('button')).not.toBeNull();
    page = { ...page, preference: undefined };
    await act(async () => { await store.refresh(); });
    expect(container.textContent).toContain('DSH');
    expect(container.textContent).not.toContain('Codex');
  });
  it.each(['en', 'zh'] as const)('opens native details for its own Bot from history and the blank composer (%s)', async language => {
    const dictionary = language === 'zh' ? zh.ui : en.ui;
    const app = await mount(language);
    const preview = await mountPreview(app);
    await app.setRightSession('alpha-main');
    const header = await mountIdentity(app, 'alpha-main');
    await click(button(header, dictionary['badge.open'].replace('{name}', 'Alpha Bot')));
    expect(app.openRightTab).toHaveBeenLastCalledWith(BOT_PANEL_KIND, { params: { botId: 'alpha-bot', botCreatedAt, section: undefined } });
    expect(preview.querySelector('dialog')).toBeNull();
    await app.setRightSession('beta-main');
    const dock = await mountIdentity(app, 'beta-main', true);
    await click(button(dock, dictionary['badge.open'].replace('{name}', 'Beta')));
    expect(app.openRightTab).toHaveBeenLastCalledWith(BOT_PANEL_KIND, { params: { botId: 'beta-bot', botCreatedAt, section: undefined } });
    expect(app.openRightTab).toHaveBeenCalledTimes(2);
    expect(preview.querySelector('dialog')).toBeNull();
    expect(app.selectPanel).not.toHaveBeenCalled();
    expect(app.openSession).not.toHaveBeenCalled();
  });

  it('transfers the selected Bot and section only on explicit sidebar open', async () => {
    const app = await mount();
    const preview = await mountPreview(app);
    await app.setRightSession('other-main');
    const header = await mountIdentity(app, 'beta-main');
    await click(button(header, en.ui['badge.open'].replace('{name}', 'Beta')));
    await click(button(preview, en.ui['botPanel.messages']));
    expect(selectedTab(preview)).toBe(en.ui['botPanel.messages']);
    expect(app.openRightTab).not.toHaveBeenCalled();
    await click(button(preview, en.ui['botPanel.openSidebar']));
    expect(app.openRightTab).toHaveBeenCalledExactlyOnceWith(BOT_PANEL_KIND, { params: { botId: 'beta-bot', botCreatedAt, section: 'messages' } });
    expect(preview.querySelector('dialog')).toBeNull();
    expect(app.rightSession()).toBe('other-main');
    expect(app.selectPanel).not.toHaveBeenCalled();
  });

  it('closes on conversation change, opens settings for the selected Bot, and releases the overlay on unload', async () => {
    const app = await mount();
    const preview = await mountPreview(app);
    const header = await mountIdentity(app, 'beta-main');
    const badge = button(header, en.ui['badge.open'].replace('{name}', 'Beta'));
    await app.setRightSession('other-main');
    await click(badge);
    await click(button(preview, en.ui['botPanel.messages']));
    await app.setRightSession('alpha-main');
    expect(preview.querySelector('dialog')).toBeNull();
    await app.setRightSession('other-main');
    expect(preview.querySelector('dialog')).toBeNull();
    await click(badge);
    expect(selectedTab(preview)).toBe(en.ui['botPanel.overview']);
    await click(button(preview, en.ui['botPanel.settings']));
    expect(preview.querySelector('dialog')).toBeNull();
    expect(app.selectPanel).toHaveBeenCalledExactlyOnceWith('dsh-bot');
    await app.remountPage();
    expect(app.container.querySelector('[data-bot-detail]')?.getAttribute('data-bot-detail')).toBe('beta-bot');
    const settings = app.container.querySelector('[data-bot-detail] [role="tab"][aria-selected="true"]');
    expect(settings?.textContent).toBe(en.ui['detail.settings']);
    expect(document.activeElement).toBe(settings);
    expect(app.container.querySelector('[data-bot-profile-editor]')).not.toBeNull();

    await app.setRightSession('other-main');
    await click(badge);
    expect(preview.querySelector('dialog')).not.toBeNull();
    await app.unloadPlugin();
    expect(app.core.entries('shell.overlay').some(entry => isPreview(entry.options))).toBe(false);
    expect(preview.querySelector('dialog')).toBeNull();
    expect(app.rightSessionListeners.size).toBe(0);
    expect(app.openRightTab).not.toHaveBeenCalled();
  });

  it('keeps a newer preview open when a superseded chat request finishes', async () => {
    const app = await mount();
    const preview = await mountPreview(app);
    const header = await mountIdentity(app, 'alpha-main');
    const badge = button(header, en.ui['badge.open'].replace('{name}', 'Alpha Bot'));
    const actions = app.core.entries('conversation.session.header.utilities').find(entry => entry.options.id === 'dsh-bot')?.inject?.() as
      { onOpenBot(id: string): void } | undefined;
    type Result = Awaited<ReturnType<typeof app.remote.methods.openConversationExact>>;
    let finishChat!: (result: Result) => void;
    const pending = new Promise<Result>(resolve => { finishChat = resolve; });
    app.remote.methods.openConversationExact.mockReturnValueOnce(pending);
    await app.setRightSession('alpha-main');

    await act(async () => { actions?.onOpenBot('beta-bot'); });
    await click(button(preview, en.ui['chat.openChat']));
    expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: 'beta-bot', botCreatedAt });
    // A subsequent navigation supersedes the pending request before a new preview opens.
    app.ctx.layout.beginNavigation();
    await click(badge);
    await act(async () => { finishChat({ ok: true, value: { sessionId: 'beta-main' } }); });
    expect(preview.querySelector('dialog')).toBeNull();
    expect(app.openSession).not.toHaveBeenCalled();
    expect(app.openRightTab).toHaveBeenCalledWith(BOT_PANEL_KIND, { params: { botId: 'alpha-bot', botCreatedAt, section: undefined } });
  });

  it.each([true, false])('falls back to the Bots page without a mounted conversation (sidebar installed: %s)', async (rightSidebar) => {
    const app = await mount('en', rightSidebar);
    const preview = await mountPreview(app);
    const header = await mountIdentity(app, 'beta-main');
    await click(button(header, en.ui['badge.open'].replace('{name}', 'Beta')));
    expect(app.selectPanel).toHaveBeenCalledExactlyOnceWith('dsh-bot');
    expect(app.openRightTab).not.toHaveBeenCalled();
    expect(preview.querySelector('dialog')).toBeNull();
    await app.remountPage();
    expect(app.container.querySelector('[data-bot-detail]')?.getAttribute('data-bot-detail')).toBe('beta-bot');
  });
});

describe('Bot details in the native right sidebar', () => {
  it('preserves direct destinations for messages, files, skills and settings without the optional right sidebar', async () => {
    const app = await mount('en', false);
    if (!app.main.inject) throw new Error('Expected page injection');
    const { hooks } = app.main.inject() as unknown as { hooks: { botDetail: BotDetailSource } };
    await act(async () => hooks.botDetail.open('alpha-bot', { botCreatedAt, section: 'work', target: { kind: 'messages' } }));
    await app.remountPage();
    expect(document.activeElement?.hasAttribute('data-bot-messages')).toBe(true);
    expect(document.activeElement?.querySelector('[data-message-overview="alpha-bot"]')).not.toBeNull();
    for (const section of ['materials', 'skills', 'memory', 'capabilities', 'settings'] as const) {
      await act(async () => hooks.botDetail.open('alpha-bot', { botCreatedAt, section }));
      if (section === 'capabilities' || section === 'settings') {
        const label = section === 'capabilities' ? en.ui['detail.capabilities'] : en.ui['detail.profile'];
        expect(button(app.container, label).getAttribute('aria-pressed')).toBe('true');
        expect(document.activeElement?.textContent).toBe(en.ui['detail.settings']);
      } else {
        expect(app.container.querySelector('[data-detail-navigation]')?.getAttribute('data-detail-navigation')).toBe('resources');
        expect(document.activeElement?.textContent).toBe(en.ui[`detail.${section}`]);
      }
    }
    await act(async () => hooks.botDetail.open('alpha-bot', { botCreatedAt: botCreatedAt + 1, section: 'history' }));
    expect(app.container.querySelector('[data-bot-profile-editor]')?.closest('[hidden]')).toBeNull();
    expect(app.container.textContent).toContain(en.ui['errors.detailMissing']);
  });

  it('protects unsaved details while another Bot requests settings, then rechecks the requested identity', async () => {
    const app = await mount();
    const panel = await app.mountEntry('sidebar.right.pane.tab', isPanel, { sessionId: 'alpha-main', useTabInfo: navigation({ botId: 'alpha-bot' }) });
    cleanups.push(panel.unmount);
    await click(button(panel.container, en.ui['botPanel.settings']));
    await app.remountPage();
    await fill(field(app.container, en.ui['editor.name']), 'Unsaved');
    await panel.rerender({ sessionId: 'alpha-main', useTabInfo: navigation({ botId: 'beta-bot', botCreatedAt }, 2) });
    await click(button(panel.container, en.ui['botPanel.settings']));
    await click(button(app.container, en.ui['navigation.keepEditing']));
    expect(app.container.querySelector('[data-bot-detail]')?.getAttribute('data-bot-detail')).toBe('alpha-bot');
    expect(field(app.container, en.ui['editor.name']).value).toBe('Unsaved');
    await click(button(panel.container, en.ui['botPanel.settings']));
    await click(button(app.container, en.ui['navigation.discardLeave']));
    expect(app.container.querySelector('[data-bot-detail]')?.getAttribute('data-bot-detail')).toBe('beta-bot');
    expect(field(app.container, en.ui['editor.name']).value).toBe('Beta');
    expect(document.activeElement?.textContent).toBe(en.ui['detail.settings']);
  });

  it.each(['en', 'zh'] as const)('registers one page type with a live title and releases it on unload (%s)', async (language) => {
    const dictionary = language === 'zh' ? zh.ui : en.ui;
    const app = await mount(language);
    const definition = app.rightDefinitions.get(BOT_PANEL_ID);
    expect(definition).toMatchObject({ id: BOT_PANEL_ID, kind: BOT_PANEL_KIND });
    expect(definition?.title('')).toBe(dictionary['botPanel.title']);
    // A page about one Bot needs a Bot; it offers no guide capsule and keeps one page per pane.
    expect(definition?.guide).toBeUndefined();
    expect(definition?.multiple).toBeUndefined();
    const title = await app.mountEntry('sidebar.right.pane.tab.title', isPanel, { sessionId: 'elsewhere', useTabInfo: navigation({ botId: 'beta-bot', botCreatedAt }) });
    expect(title.container.textContent).toBe('Beta');
    await title.rerender({ sessionId: 'elsewhere', useTabInfo: navigation({ botId: 'gone-bot' }) });
    expect(title.container.textContent).toBe(dictionary['botPanel.title']);
    await title.unmount();
    await app.unloadPlugin();
    expect(app.rightDefinitions.has(BOT_PANEL_ID)).toBe(false);
    expect(app.core.entries('sidebar.right.pane.tab').some(entry => entry.options.key === BOT_PANEL_ID)).toBe(false);
  });

  it.each(['en', 'zh'] as const)('shows another Bot with chat and settings actions, and the current Bot without a redundant open (%s)', async (language) => {
    const dictionary = language === 'zh' ? zh.ui : en.ui;
    const app = await mount(language);
    const panel = await app.mountEntry('sidebar.right.pane.tab', isPanel, { sessionId: 'alpha-main', useTabInfo: navigation({ botId: 'beta-bot', botCreatedAt }) });
    const root = panel.container;
    expect(root.querySelector('[data-bot-panel="beta-bot"]')).not.toBeNull();
    expect(root.querySelector('h2')?.textContent).toBe('Beta');
    expect(root.textContent).toContain('Reviews notes');
    expect(selectedTab(root)).toBe(dictionary['botPanel.overview']);
    await click(button(root, dictionary['chat.openChat']));
    expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: 'beta-bot', botCreatedAt });
    expect(app.openSession).toHaveBeenCalledWith('test-created-session');
    await click(button(root, dictionary['botPanel.settings']));
    expect(app.selectPanel).toHaveBeenCalledWith('dsh-bot');
    await panel.rerender({ sessionId: 'alpha-main', useTabInfo: navigation({ botId: 'alpha-bot' }, 2) });
    expect(root.querySelector('[data-bot-panel-current]')?.textContent).toBe(dictionary['botPanel.current']);
    expect(() => button(root, dictionary['chat.openChat'])).toThrow();
    await panel.unmount();
  });

  it('discards a late file tree after changing Bot and defers private memory until opened', async () => {
    const app = await mount();
    const service = app.ctx.get('remote.dshBot.capabilities');
    if (!service) throw new Error('Missing capabilities remote');
    let release!: () => void;
    const read = vi.spyOn(service, 'request').mockImplementation(async raw => {
      const input = capabilityRequest.parse(raw);
      if (input.action !== 'files') return { ok: true, value: { kind: 'models', providers: [] } };
      if (input.bot.botId === 'alpha-bot') await new Promise<void>(resolve => { release = resolve; });
      const filename = `${input.bot.botId}.md`;
      return { ok: true, value: { kind: 'files', root: `/private/${input.bot.botId}`,
        paths: ['MEMORY.md', `memory/notes/${filename}`, `memory/archive/${filename}`],
        unavailable: [{ folder: 'memory', name: filename, reason: 'location' }],
        ...(input.operation.op === 'read' ? { file: { path: 'MEMORY.md', content: 'Index', hash: 'one', revision: 1, generated: false } } : {}) } };
    });
    const runtime = (botId: string, revision: number) => ({ sessionId: botId === 'alpha-bot' ? 'alpha-main' : 'beta-main',
      useTabInfo: navigation({ botId, botCreatedAt, section: 'materials' }, revision) });
    const pane = await app.mountEntry('sidebar.right.pane.tab', isPanel, runtime('alpha-bot', 1));
    cleanups.push(pane.unmount);
    await pane.rerender(runtime('beta-bot', 2));
    await act(async () => release());
    await click(button(pane.container, 'memory'));
    const topic = (path: string) => pane.container.querySelector(`[data-path="${path}"]`);
    expect(topic('memory/beta-bot.md')).toBeNull();
    expect(pane.container.querySelector('[data-unavailable="beta-bot.md"]')?.textContent).toContain(en.ui['files.finder.location']);
    expect(topic('memory/notes/beta-bot.md')).toBeNull();
    expect(topic('memory/archive/beta-bot.md')).toBeNull();
    await click(button(pane.container, 'notes'));
    expect(topic('memory/notes/beta-bot.md')?.getAttribute('aria-level')).toBe('3');
    await click(button(pane.container, 'archive'));
    expect(topic('memory/archive/beta-bot.md')?.getAttribute('aria-level')).toBe('3');
    expect(button(pane.container, en.ui['profile.memory'])).toBeDefined();
    expect(pane.container.textContent).not.toContain('alpha-bot.md');
    expect(read.mock.calls.map(([input]) => capabilityRequest.parse(input)).some(input => input.action === 'files' && input.operation.op === 'read')).toBe(false);
    await click(button(pane.container, 'MEMORY.md'));
    await click(button(pane.container, en.ui['files.manageFacts']));
    await app.remountPage();
    expect(app.remote.methods.memory.list).toHaveBeenCalledWith('beta-bot', expect.any(Object));
  });

  it('edits only the custom AGENTS.md section, protects stale drafts, and reads legacy hosts', async () => {
    const app = await mount();
    const service = app.ctx.get('remote.dshBot.capabilities');
    if (!service) throw new Error('Missing capabilities remote');
    const instructionsOverview = '# Alpha Bot\nGenerated from the Bot configuration.';
    let workInstructions = 'Use primary sources.';
    let revision = 1;
    let legacy = false;
    let drifted = false;
    const writes: string[] = [];
    vi.spyOn(service, 'request').mockImplementation(async raw => {
      const input = capabilityRequest.parse(raw);
      if (input.action !== 'files') return { ok: true, value: { kind: 'models', providers: [] } };
      const op = input.operation;
      if (op.op === 'restore') drifted = false;
      if (op.op === 'write') {
        expect(op.revision).toBe(revision);
        writes.push(op.content);
        workInstructions = op.content;
        revision++;
      }
      const content = `${instructionsOverview}\n\n${workInstructions}`;
      return { ok: true, value: { kind: 'files', root: '/private/alpha-bot', paths: ['AGENTS.md'],
        ...(op.op === 'list' ? {} : { file: { path: 'AGENTS.md', generated: true, revision,
          content: drifted ? 'Finder edit' : content, hash: drifted ? 'external' : content,
          ...(drifted ? { canonical: content } : {}), ...(legacy ? {} : { workInstructions, instructionsOverview }) } }) } };
    });
    const pane = await app.mountEntry('sidebar.right.pane.tab', isPanel,
      { sessionId: 'alpha-main', useTabInfo: navigation({ botId: 'alpha-bot', botCreatedAt, section: 'materials' }) });
    cleanups.push(pane.unmount);
    const root = pane.container;
    await click(button(root, 'AGENTS.md'));
    const input = () => field(root, en.ui['files.workInstructions']);
    const save = () => button(root, en.ui['files.save']);
    const refresh = () => act(async () => { window.dispatchEvent(new Event('focus')); });
    const shortcut = () => act(async () => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 's', metaKey: true, bubbles: true })); });
    expect(root.querySelector('pre')?.textContent).toBe(instructionsOverview);
    expect(input().value).toBe(workInstructions);
    expect(root.textContent).toContain(en.ui['files.workInstructionsHelp']);
    await fill(input(), '研'.repeat(6000));
    expect(save().disabled).toBe(true);
    await shortcut();
    expect(writes).toEqual([]);

    await fill(input(), 'List references.');
    revision++;
    await refresh();
    expect(save().disabled).toBe(true);
    expect(input().value).toBe('List references.');
    await click(button(root, en.ui['files.rebase']));
    drifted = true;
    await refresh();
    expect(root.textContent).toContain('Finder edit');
    expect(save().disabled).toBe(true);
    await click(button(root, en.ui['files.restore']));
    expect(input().value).toBe('List references.');
    await shortcut();
    expect(writes).toEqual(['List references.']);
    expect(save().disabled).toBe(true);
    await fill(input(), '');
    await click(save());
    expect(writes).toEqual(['List references.', '']);

    legacy = true;
    await refresh();
    expect(root.querySelector('textarea')).toBeNull();
    expect(root.textContent).toContain(en.ui['files.generated']);
    expect(root.querySelector('pre')?.textContent).toContain(instructionsOverview);
  });

  it.each([1360, 390])('shares live work, focuses the exact item, and releases hidden views at %s px', async width => {
    vi.useFakeTimers();
    vi.stubGlobal('innerWidth', width);
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const app = await mount();
    const proactive = app.ctx.get('remote.dshBot.proactive');
    if (!proactive) throw new Error('Proactive Remote missing');
    const alpha = { botId: 'alpha-bot', botCreatedAt: bot().createdAt };
    const beta = { ...alpha, botId: 'beta-bot' };
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const suggestion: Suggestion = {
      id: 'alpha-decision', sourceId: 'synthetic-source', triggerId: 'synthetic-trigger',
      title: 'Investigate a new CI failure', state: 'open', attempt: 1, policyVersion: 'v1',
      observedAt: new Date().toISOString(), expiresAt, revision: 0, scope: 'inspect-ci-result',
    };
    let suggestions: Suggestion[] = [];
    let works: ProactiveWork[] = [];
    let unavailable = false;
    let localFeed: ProactiveStatus['localFeed'] = 'ready';
    const status = vi.spyOn(proactive, 'status').mockImplementation(async () => ({
      ok: true, value: { state: unavailable ? 'unavailable' : 'ready', capabilities, localFeed,
        localFeedScope: { id: 'synthetic-source', generation: 0, repository: 'fixture/repo', branch: 'main' } },
    }));
    const suggestionsRead = vi.spyOn(proactive, 'botSuggestions').mockImplementation(async owner => ({
      ok: true, value: botKeySchema.parse(owner).botId === alpha.botId ? suggestions : [],
    }));
    const workRead = vi.spyOn(proactive, 'botWork').mockImplementation(async () => ({ ok: true, value: works }));
    const runtime = (botId: string, revision: number, visible = true) => ({
      sessionId: 'alpha-main', useTabInfo: navigation({ botId, botCreatedAt, section: 'tasks' }, revision, visible),
    });
    const panel = await app.mountEntry('sidebar.right.pane.tab', isPanel, runtime(alpha.botId, 1));
    cleanups.push(panel.unmount);
    expect(status).toHaveBeenCalledTimes(1);
    expect(panel.container.textContent).toContain(en.ui['botPanel.taskEmpty']);
    const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    suggestions = [suggestion];
    await tick();
    expect(panel.container.textContent).toContain(suggestion.title);
    expect(panel.container.textContent).toContain(en.ui['workReview.pending']);
    await click(button(panel.container, en.ui['botPanel.overview']));
    const overview = panel.container.querySelector('[data-bot-panel-overview]');
    expect(overview?.textContent).toContain(en.ui['workReview.pending']);
    expect(overview?.querySelector('details')?.open).toBe(false);
    await click(button(panel.container, `${en.ui['workReview.focus']} ›`));
    expect(selectedTab(panel.container)).toBe(en.ui['botPanel.tasks']);
    expect(status).toHaveBeenCalledTimes(2);

    const decisionRow = panel.container.querySelector<HTMLButtonElement>('[data-bot-work-row="alpha-decision"]');
    if (!decisionRow) throw new Error('Missing alpha-decision');
    await click(decisionRow);
    await app.remountPage();
    expect(app.container.querySelector('[data-bot-detail]')?.getAttribute('data-bot-detail')).toBe(alpha.botId);
    expect(selectedTab(app.container)).toBe(en.ui['detail.overview']);
    expect(button(app.container, en.ui['detail.work']).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement?.getAttribute('data-proactive-decision')).toBe(suggestion.id);
    const dutyPanel = app.container.querySelector(`[aria-label="${en.ui['responsibility.title']}"]`);
    expect((dutyPanel?.compareDocumentPosition(document.activeElement as Node) ?? 0) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(status).toHaveBeenCalledTimes(2);

    const delivery = workSchema.parse({
      ticketId: 'alpha-ticket', assignmentId: 'alpha-assignment', decisionId: suggestion.id,
      triggerId: suggestion.triggerId, sourceId: suggestion.sourceId, title: 'Review the CI analysis',
      target: { bot: alpha, botUpdatedAt: 1, provider: 'fixture', model: 'synthetic' },
      expiresAt, policyVersion: 'v1', revision: 1, generation: 1, state: 'delivered',
    });
    works = [delivery, { ...delivery, ticketId: 'beta-ticket', title: 'Other Bot private work',
      target: { ...delivery.target, bot: beta }, state: 'unknown' }];
    suggestions = [];
    localFeed = 'revoked';
    await tick();
    expect(status).toHaveBeenCalledTimes(3);
    expect(workRead).toHaveBeenLastCalledWith(alpha);
    expect(app.container.querySelector('[data-proactive-ticket]')?.getAttribute('data-proactive-ticket')).toBe(delivery.ticketId);
    expect(app.container.querySelector('[data-proactive-ci-feed]')?.textContent).toContain(en.ui['proactive.feed.revoked']);
    expect(panel.container.textContent).toContain(delivery.title);
    expect(panel.container.textContent).not.toContain('Other Bot private work');
    const deliveryRow = panel.container.querySelector<HTMLButtonElement>('[data-bot-work-row="alpha-assignment"]');
    if (!deliveryRow) throw new Error('Missing alpha-assignment');
    await click(deliveryRow);
    await click(button(panel.container, en.ui['workReview.origin']));
    expect(document.activeElement?.getAttribute('data-proactive-ticket')).toBe(delivery.ticketId);
    await click(button(panel.container, `‹ ${en.ui['workReview.back']}`));

    unavailable = true;
    await tick();
    expect(panel.container.textContent).not.toContain(delivery.title);
    expect(panel.container.textContent).toContain(en.ui['workReview.partial']);
    expect(panel.container.querySelector('[data-work-pending-count]')).toBeNull();
    const reads = status.mock.calls.length;
    await panel.rerender(runtime(alpha.botId, 1, false));
    await click(button(app.container, en.ui['detail.overview']));
    await tick();
    expect(status).toHaveBeenCalledTimes(reads);
    expect(panel.container.querySelector('[data-bot-work-list]')).toBeNull(); // release hidden summary

    unavailable = false;
    let complete!: (value: Awaited<ReturnType<typeof proactive.status>>) => void;
    status.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    await panel.rerender(runtime(alpha.botId, 1));
    await panel.rerender(runtime(beta.botId, 2));
    expect(panel.container.textContent).toContain('Other Bot private work');
    expect(panel.container.textContent).toContain(en.ui['workReview.unknown']);
    expect(panel.container.textContent).not.toContain(delivery.title);
    const suggestionsReads = suggestionsRead.mock.calls.length;
    await act(async () => complete({ ok: true, value: { state: 'ready', capabilities } }));
    expect(suggestionsRead).toHaveBeenCalledTimes(suggestionsReads);
    expect(panel.container.textContent).not.toContain(delivery.title);
    await click(button(panel.container, en.ui['botPanel.otherWork']));
    expect(selectedTab(app.container)).toBe(en.ui['detail.overview']);
    expect(button(app.container, en.ui['detail.work']).getAttribute('aria-pressed')).toBe('true');
    expect(document.activeElement?.hasAttribute('data-bot-other-work')).toBe(true);
    const activeDutyPanel = app.container.querySelector(`[aria-label="${en.ui['responsibility.title']}"]`);
    expect((activeDutyPanel?.compareDocumentPosition(document.activeElement as Node) ?? 0) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });
});

describe('Bot panel navigation', () => {
  const t = (key: string, params?: Record<string, unknown>) => ((en.ui as Record<string, string>)[key] ?? key).replace(/\{(\w+)\}/g, (_m, name: string) => String(params?.[name]));
  const entries: BotCatalogEntry[] = [{ bot: bot(), status: statuses[0] }, { bot: bot({ id: 'beta-bot', name: 'Beta' }), status: statuses[1] }];
  const snapshot = { entries, loaded: true, loading: false, pollIntervalMs: 1000 };
  function render(params: unknown, revision: number, sessionId = 'alpha-main', catalogEntries = entries) {
    const props = { sessionId, useTabInfo: navigation(params, revision), useCatalog: (select: (value: typeof snapshot) => unknown) => select({ ...snapshot, entries: catalogEntries }),
      onOpenSession: vi.fn(), onStart: vi.fn(async () => {}), onOpenSettings: vi.fn(), t } as unknown as BotRightPanelProps;
    return <BotRightPanel {...props} />;
  }
  it('resolves the named Bot, the Session\'s own Bot for a restored tab, and nothing for an unknown Bot', () => {
    expect(panelEntry(entries, 'alpha-main', { botId: 'beta-bot', botCreatedAt })?.bot.id).toBe('beta-bot');
    expect(panelEntry(entries, 'alpha-main', { botId: 'beta-bot' })).toBeUndefined();
    expect(panelEntry(entries, 'beta-main', { botId: 'beta-bot' })?.bot.id).toBe('beta-bot');
    expect(panelEntry(entries, 'beta-main', undefined)?.bot.id).toBe('beta-bot');
    expect(panelEntry(entries, 'alpha-main', { botId: 'gone' })).toBeUndefined();
    expect(panelEntry(entries, 'unrelated', undefined)).toBeUndefined();
  });
  it('opens a requested section and resets the view on every navigation, even to the same Bot', async () => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const selected = () => selectedTab(container);
    try {
      await act(async () => root.render(render({ botId: 'beta-bot', botCreatedAt, section: 'messages' }, 1)));
      expect(selected()).toBe(t('botPanel.messages'));
      await click(button(container, t('botPanel.tasks')));
      expect(selected()).toBe(t('botPanel.tasks'));
      // A refresh without navigation keeps the reader's place.
      await act(async () => root.render(render({ botId: 'beta-bot', botCreatedAt, section: 'messages' }, 1)));
      expect(selected()).toBe(t('botPanel.tasks'));
      await act(async () => root.render(render({ botId: 'beta-bot', botCreatedAt, section: 'messages' }, 2)));
      expect(selected()).toBe(t('botPanel.messages'));
      await act(async () => root.render(render({ botId: 'alpha-bot' }, 3)));
      expect(selected()).toBe(t('botPanel.overview'));
      await act(async () => root.render(render({ botId: 'gone-bot' }, 4)));
      expect(container.textContent).toContain(t('botPanel.missing'));
      await act(async () => root.render(render(undefined, 0, 'unrelated')));
      expect(container.textContent).toContain(t('botPanel.empty'));
    } finally { await act(async () => root.unmount()); container.remove(); }
  });

  it('keeps a previously opened panel bound to the original Bot generation', async () => {
    const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
    const params = { botId: 'beta-bot', botCreatedAt, section: 'tasks' };
    const replacement = { ...bot({ id: 'beta-bot', name: 'New generation' }), createdAt: botCreatedAt + 1, updatedAt: botCreatedAt + 1 };
    try {
      await act(async () => root.render(render(params, 1)));
      expect(container.querySelector('[data-bot-panel="beta-bot"]')).not.toBeNull();
      await act(async () => root.render(render(params, 1, 'alpha-main', [{ bot: replacement }])));
      expect(container.textContent).toContain(t('botPanel.missing'));
      expect(container.textContent).not.toContain(replacement.name);
      await act(async () => root.render(render({ ...params, botCreatedAt: replacement.createdAt }, 2, 'alpha-main', [{ bot: replacement }])));
      expect(container.textContent).toContain(replacement.name);
    } finally { await act(async () => root.unmount()); container.remove(); }
  });
});
