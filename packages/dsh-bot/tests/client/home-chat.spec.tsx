import { requireValue } from './test-required.js';
import { openBotChats, openEditor, openProfile } from './bot-ui-helpers.js';
// @vitest-environment jsdom
import { act } from 'react';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { afterEach, describe, expect, it } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { bot, button, click, doubleClick, field, fill, mountClient, submit, workspace } from './helpers.js';
function required<T>(value: T | null): T { if (value === null) throw new Error('Missing fixture node'); return value; }
const apps: Awaited<ReturnType<typeof mountClient>>[] = [];
async function mount(language: 'en' | 'zh') {
  const app = await mountClient([bot({ id: 'alpha-bot', name: 'Alpha Bot', defaultCwd: '/old/custom' })], language, undefined, {}, undefined, true);
  apps.push(app); return app;
}
afterEach(async () => { for (const app of apps.splice(0).reverse()) await app.dispose(); });
describe('single main conversation launch', () => {
  for (const language of ['en', 'zh'] as const) for (const surface of ['page', 'footer', 'right'] as const) {
    it(`opens the Host main from ${surface} in ${language}, regardless of cwd/workspaces`, async () => {
      const app = await mount(language); const t = language === 'en' ? en.ui : zh.ui;
      await app.setWorkspaces({ items: [workspace(), workspace('two')] });
      let container = app.container;
      if (surface !== 'page') { await app.unmountPage(); container = surface === 'footer' ? await app.mountSidebar() : await app.mountRightTab(); }
      if (surface === 'footer') await openBotChats(container, language);
      const start = surface === 'right' ? required(container.querySelector<HTMLElement>('[role="option"]'))
        : surface === 'page' ? required(container.querySelector<HTMLButtonElement>('[data-directory-chat]'))
        : button(container, t['sidebar.newSession'].replace('{name}', 'Alpha Bot'));
      if (surface === 'right') await doubleClick(start);
      else await click(start);
      if (surface === 'page') {
        expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: 'alpha-bot', botCreatedAt: 1 });
        expect(app.remote.methods.openConversation).not.toHaveBeenCalled();
      } else expect(app.remote.methods.openConversation).toHaveBeenCalledExactlyOnceWith('alpha-bot');
      expect(app.openSession).toHaveBeenCalledExactlyOnceWith('test-created-session');
      expect(app.createSession).not.toHaveBeenCalled(); expect(app.createWorkspace).not.toHaveBeenCalled(); expect(app.openWorkspace).not.toHaveBeenCalled();
      // Opening a main conversation must not prompt for a workspace. The collapsed
      // built-in Bot installer has its own unrelated role and language selectors.
      const openSelectors = Array.from(container.querySelectorAll('select')).filter(select => !select.closest('details:not([open])'));
      expect(openSelectors).toHaveLength(0);
    });
  }
  it('reports Host refusal and retries the same main endpoint', async () => {
    const app = await mount('en');
    app.remote.methods.openConversationExact.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/unavailable', 'Main unavailable', {}) });
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    expect(app.openSession).not.toHaveBeenCalled(); expect(app.container.querySelector('[role="alert"]')).not.toBeNull();
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    expect(app.openSession).toHaveBeenCalledExactlyOnceWith('test-created-session');
  });
  it('ignores late open completion after the page unmounts', async () => {
    const app = await mount('en'); let finish!: () => void;
    app.remote.methods.openConversationExact.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ok: true, value: { sessionId: 'late' } });
    }));
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    await app.unmountPage(); await act(async () => finish());
    expect(app.openSession).not.toHaveBeenCalled();
  });
  it('keeps an explicitly opened profile when a prior main-session request completes late', async () => {
    const app = await mount('en'); let finish!: () => void;
    app.remote.methods.openConversationExact.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ ok: true, value: { sessionId: 'late-main' } });
    }));
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    await openProfile(app);
    await act(async () => finish());
    expect(app.openSession).not.toHaveBeenCalled();
    expect(app.container.querySelector('[data-bot-detail="alpha-bot"]')).not.toBeNull();
  });
  it.each(['success', 'failure'] as const)('allows editing during main-session loading and ignores late %s', async (outcome) => {
    const app = await mount('en');
    let finish!: () => void;
    app.remote.methods.openConversationExact.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finish = () => outcome === 'success'
        ? resolve({ ok: true, value: { sessionId: 'late-main' } })
        : reject(new Error('Late migration failure'));
    }));
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    expect(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')).disabled).toBe(true);
    await openProfile(app);
    const edit = button(app.container, en.ui['card.edit']);
    expect(edit.disabled).toBe(false);
    await click(edit);
    const dialog = required(app.container.querySelector('[data-bot-detail]'));
    const name = field(dialog, en.ui['editor.name']) as HTMLInputElement;
    expect(name.disabled).toBe(false);
    await fill(name, 'Edited while loading');
    await act(async () => finish());
    expect(app.openSession).not.toHaveBeenCalled();
    expect(app.container.querySelector('[data-bot-detail]')).toBe(dialog);
    expect(name.value).toBe('Edited while loading');
    expect(app.container.textContent).not.toContain('Late migration failure');
    await submit(dialog);
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith('alpha-bot', expect.objectContaining({ name: 'Edited while loading' }));
    await click(button(app.container, en.ui['chat.openChat']));
    expect(app.openSession).toHaveBeenCalledExactlyOnceWith('test-created-session');
  });
  it('does not let cancelled navigation completion unlock an in-flight save', async () => {
    const app = await mount('en');
    let finishOpen!: () => void;
    app.remote.methods.openConversationExact.mockImplementationOnce(() => new Promise(resolve => {
      finishOpen = () => resolve({ ok: true, value: { sessionId: 'late-main' } });
    }));
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    await openEditor(app);
    const update = app.remote.methods.update.getMockImplementation();
    let finishSave!: () => void;
    app.remote.methods.update.mockImplementationOnce(async (...args) => {
      await new Promise<void>(resolve => { finishSave = resolve; });
      if (!update) throw new Error('Missing update fixture');
      return update(...args);
    });
    const dialog = required(app.container.querySelector('[data-bot-detail]'));
    await submit(dialog);
    await act(async () => finishOpen());
    expect((field(dialog, en.ui['editor.name']) as HTMLInputElement).disabled).toBe(true);
    expect(app.openSession).not.toHaveBeenCalled();
    await submit(dialog);
    expect(app.remote.methods.update).toHaveBeenCalledTimes(1);
    await act(async () => finishSave());
    expect(app.container.querySelector('dialog')).toBeNull();
  });
  it('keeps edit available while the catalog, preset status and session list load', async () => {
    const app = await mount('en');
    await app.setSessions({ phase: 'pending' });
    let finish!: () => void;
    const list = app.remote.methods.list.getMockImplementation();
    app.remote.methods.list.mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      if (!list) throw new Error('Missing list fixture');
      return list();
    });
    app.remote.data.statuses = [];
    const reads = app.remote.methods.list.mock.calls.length;
    await act(async () => { void (requireValue(app.main.inject)() as unknown as { onRefresh(): Promise<void> }).onRefresh(); });
    expect(app.remote.methods.list).toHaveBeenCalledTimes(reads + 1);
    await openProfile(app);
    expect(button(app.container, en.ui['card.edit']).disabled).toBe(false);
    await openEditor(app);
    const dialog = required(app.container.querySelector('[data-bot-detail]'));
    await fill(field(dialog, en.ui['editor.name']), 'Preserved draft');
    await act(async () => finish());
    expect(app.container.querySelector('[data-bot-detail]')).toBe(dialog);
    expect((field(dialog, en.ui['editor.name']) as HTMLInputElement).value).toBe('Preserved draft');
    expect((field(dialog, en.ui['editor.name']) as HTMLInputElement).disabled).toBe(false);
  });
  it('opens profile management without opening a main conversation', async () => {
    const app = await mount('zh');
    await openProfile(app, 'zh');
    expect(app.container.querySelector('[data-bot-detail="alpha-bot"]')).not.toBeNull();
    expect(app.remote.methods.openConversation).not.toHaveBeenCalled();
    expect(app.remote.methods.openConversationExact).not.toHaveBeenCalled();
    await click(button(app.container, zh.ui['card.edit']));
    expect(app.container.querySelector('[data-bot-detail] form')).not.toBeNull();
    expect(app.openSession).not.toHaveBeenCalled();
  });
  it('clicking a Bot row opens detail while the per-row Chat button opens main conversation', async () => {
    const app = await mount('en');
    await click(button(app.container, 'Alpha Bot'));
    expect(app.remote.methods.openConversationExact).not.toHaveBeenCalled();
    expect(app.container.querySelector('[data-bot-detail="alpha-bot"]')).not.toBeNull();
    await click(button(app.container, 'Back to My Bots'));
    await click(required(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: 'alpha-bot', botCreatedAt: 1 });
    expect(app.container.querySelector('[data-bot-detail="alpha-bot"]')).toBeNull();
  });
});
