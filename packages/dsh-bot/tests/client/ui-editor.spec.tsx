import { requireValue } from './test-required.js';
import { openEditor, openProfile, refreshBots } from './bot-ui-helpers.js';
// @vitest-environment jsdom
import { act } from 'react';
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { bot, button, click, field, fill, loadBuiltClient, mountClient, submit } from './helpers.js';

const t = en.ui;
const mounted: Awaited<ReturnType<typeof mountClient>>[] = [];
async function mount(...args: Parameters<typeof mountClient>) {
  const app = await mountClient(...args);
  mounted.push(app);
  return app;
}
afterEach(async () => {
  for (const app of mounted.splice(0).reverse()) await app.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});


describe('Bots editor, explicit launch and lifecycle', () => {
  it('renders Bot details and opens the server-selected preset, without constructing a Client prefix', async () => {
    const record = bot({ id: 'alpha-bot', name: 'Alpha Bot', avatar: '🦊', description: 'A careful helper' });
    const app = await mount([record]);
    await openProfile(app);
    expect(app.sidebarLabel()).toBe(t['bots.title']);
    expect(app.main.options.key).toBe('dsh-bot');
    expect(app.core.entries('sidebar.panellist')[0]?.options.id).toBe('dsh-bot');
    expect(app.container.textContent).toContain('Alpha Bot');
    expect(app.container.querySelector('article')?.textContent).toContain('A careful helper');
    expect(app.container.querySelector('article')?.textContent).toContain('🦊');
    await click(button(app.container, t['chat.openChat']));
    expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: record.id, botCreatedAt: record.createdAt });
    expect(app.createSession).not.toHaveBeenCalled();
    expect(app.openSession).toHaveBeenCalledExactlyOnceWith('test-created-session');
    expect(app.openWorkspace).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'] as const)('shows the localized empty page in %s', async (language) => {
    const app = await mount([], language);
    const dictionary = language === 'en' ? en.ui : zh.ui;
    expect(app.sidebarLabel()).toBe(dictionary['bots.title']);
    expect(app.container.textContent).toContain(dictionary['bots.empty']);
    expect(app.container.querySelectorAll('article')).toHaveLength(0);
    expect(button(app.container, dictionary['bots.create']).disabled).toBe(false);
  });

  it.each(['broken', 'missing'] as const)('disables %s presets and explains the Host reason', async (state) => {
    const app = await mount([bot()], 'en', (remote) => {
      remote.data.statuses = [{ id: 'alpha-bot', presetId: 'private-server-preset', preset: { state, reason: 'Host activation failed' } }];
    });
    await openProfile(app);
    const start = button(app.container, t['bots.newSession']);
    expect(start.disabled).toBe(true);
    expect(app.container.textContent).toContain('Host activation failed');
    await click(start);
    expect(app.openWorkspace).not.toHaveBeenCalled();
  });

  it('disables a Bot without a matching status instead of guessing its preset id', async () => {
    const app = await mount([bot()], 'en', (remote) => { remote.data.statuses = []; });
    await openProfile(app);
    expect(button(app.container, t['bots.newSession']).disabled).toBe(true);
    expect(app.container.textContent).toContain(t['card.statusUnknown']);
    expect(app.openWorkspace).not.toHaveBeenCalled();
  });

  it('validates the create form before Remote and saves editable fields, then refetches the list', async () => {
    const app = await mount();
    await click(button(app.container, t['bots.create']));
    await submit(app.container);
    expect(app.remote.methods.create).not.toHaveBeenCalled();
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain(t['validation.name']);
    expect(document.activeElement).toBe(field(app.container, t['editor.name']));
    expect(app.container.querySelector('[data-creation-config]')?.hasAttribute('hidden')).toBe(true);
    await click(button(app.container, t['editor.advanced']));
    await fill(field(app.container, t['editor.name']), 'New Bot');
    await fill(field(app.container, t['editor.description']), 'New description');
    await fill(field(app.container, t['editor.persona']), 'Be precise.\nAsk when needed.');
    await fill(field(app.container, t['editor.template']), 'minimal');
    await fill(field(app.container, t['editor.hiddenTools']), 'read, write\nread');
    await fill(field(app.container, t['editor.injectLimit']), '-1');
    await submit(app.container);
    expect(app.remote.methods.create).not.toHaveBeenCalled();
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain(t['validation.memory']);
    expect(document.activeElement).toBe(field(app.container, t['editor.injectLimit']));
    expect(document.activeElement?.closest('details')?.open).toBe(true);
    await fill(field(app.container, t['editor.injectLimit']), '7');
    await click(button(app.container, t['editor.avatar']));
    await click(button(app.container, '🧠'));
    await submit(app.container);
    expect(app.remote.methods.createForChat).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operationId: expect.any(String), language: 'en', bot: expect.objectContaining({
      id: expect.stringMatching(/^bot-/u), name: 'New Bot', avatar: '🧠', description: 'New description',
      persona: { prefix: 'Be precise.\nAsk when needed.' }, template: 'minimal',
      tools: { deny: ['read', 'write'] }, memory: { enabled: true, injectLimit: 7 },
    }) }));
    expect(app.remote.methods.list.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(app.container.querySelector('dialog,[role="dialog"]')).toBeNull();
    expect(app.container.textContent).toContain('New Bot');
    const created = requireValue(app.remote.data.records.at(-1));
    expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: created.id, botCreatedAt: created.createdAt });
    expect(app.remote.methods.startOnboarding).not.toHaveBeenCalled();
    expect(app.remote.methods.retryOnboarding).not.toHaveBeenCalled();
  });

  it('opens the exact new Bot before scanning older conversations and refreshes after a failed open', async () => {
    const app = await mount();
    await click(button(app.container, t['bots.create']));
    await fill(field(app.container, t['editor.name']), 'Launch quickly');
    const { status, openConversationExact, createForChat } = app.remote.methods;
    status.mockClear();
    openConversationExact.mockRejectedValueOnce(new Error('temporarily offline'));
    await submit(app.container);
    expect(openConversationExact).toHaveBeenCalledBefore(status);
    expect(status).toHaveBeenCalled();
    expect(app.container.textContent).toContain(t['chat.savedOpenFailed']);
    await submit(app.container);
    expect(createForChat).toHaveBeenCalledOnce();
    expect(openConversationExact).toHaveBeenCalledTimes(2);
    expect(app.openSession).toHaveBeenCalledOnce();
  });

  it.each(['zh', 'en'] as const)('creates without opening a session or spending model credits (%s)', async language => {
    const app = await mount([], language);
    const ui = language === 'zh' ? zh.ui : t;
    await click(button(app.container, ui['bots.create']));
    await fill(field(app.container, ui['editor.name']), 'Release Reviewer');
    await fill(field(app.container, ui['editor.persona']), 'Check the version');
    await click(button(app.container, ui['chat.createOnly']));
    expect(app.remote.methods.createForChat).toHaveBeenCalledOnce();
    expect(app.container.textContent).toContain('Release Reviewer');
    expect(app.remote.data.records[0]).toMatchObject({ name: 'Release Reviewer', persona: { prefix: 'Check the version' } });
    expect(app.remote.methods.openConversation).not.toHaveBeenCalled();
    expect(app.remote.methods.openConversationExact).not.toHaveBeenCalled();
    expect(app.remote.methods.startOnboarding).not.toHaveBeenCalled();
    expect(app.remote.methods.retryOnboarding).not.toHaveBeenCalled();
    expect(app.container.querySelector('dialog')).toBeNull();
  });

  it('links compact settings to the exact control and reveals invalid model fields', async () => {
    const app = await mount();
    await click(button(app.container, t['bots.create']));
    await fill(field(app.container, t['editor.name']), 'Reviewer');
    await click(button(app.container, t['editor.privateFolder']));
    expect(document.activeElement).toBe(field(app.container, t['editor.defaultCwd']));
    await click(button(app.container, t['editor.memoryOn']));
    expect(document.activeElement).toBe(field(app.container, t['editor.memory']));
    await click(button(app.container, t['profile.inheritModel']));
    expect(document.activeElement).toBe(field(app.container, t['manage.modelOverride']));
    await click(field(app.container, t['manage.modelOverride']));
    await click(button(app.container, t['editor.advanced']));
    await submit(app.container);
    expect(app.remote.methods.createForChat).not.toHaveBeenCalled();
    expect(document.activeElement?.getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement?.closest('[hidden]')).toBeNull();
    expect(app.container.textContent).toContain(t['validation.model']);
  });

  it.each(['actions.cancel', 'actions.close'] as const)('protects a new Bot draft on %s and discards only on confirmation', async action => {
    const app = await mount();
    await click(button(app.container, t['bots.create']));
    const dialog = requireValue(app.container.querySelector('[data-create-bot]')?.closest('dialog'));
    await fill(field(dialog, t['editor.name']), 'Release Reviewer');
    await click(button(dialog, t[action]));
    await click(button(app.container, t['navigation.keepEditing']));
    expect(field(dialog, t['editor.name']).value).toBe('Release Reviewer');
    await click(button(dialog, t[action]));
    await click(button(app.container, t['navigation.discardLeave']));
    expect(app.container.querySelector('[data-create-bot]')).toBeNull();
    expect(app.remote.methods.createForChat).not.toHaveBeenCalled();
    await click(button(app.container, t['bots.create']));
    await click(button(requireValue(app.container.querySelector('[data-create-bot]')), t['actions.cancel']));
    expect(app.container.querySelector('dialog')).toBeNull();
  });

  it.each(['zh', 'en'] as const)('opens only the requested setting and takes a hidden folder error back to its field (%s)', async language => {
    const ui = language === 'zh' ? zh.ui : t;
    const app = await mount([], language);
    await click(button(app.container, ui['bots.create']));
    const form = requireValue(app.container.querySelector('[data-create-bot]'));
    await fill(field(form, ui['editor.name']), 'Release Reviewer');
    const shortcut = button(form, ui['editor.privateFolder']);
    const folder = requireValue(form.querySelector<HTMLDetailsElement>('[data-bot-directory-settings]'));
    expect(shortcut.getAttribute('aria-controls')).toBe(folder.id);
    await click(shortcut);
    expect([...form.querySelectorAll('details[open]')]).toEqual([folder]);
    expect(folder.querySelector('[data-config-field="model"]')).toBeNull();
    await fill(field(folder, ui['editor.defaultCwd']), 'relative/folder');
    await click(button(form, ui['editor.advanced']));
    await submit(form.parentElement ?? app.container);
    expect(document.activeElement).toBe(field(folder, ui['editor.defaultCwd']));
    expect(folder.closest('[hidden]')).toBeNull();
    expect(folder.open).toBe(true);
    expect(app.remote.methods.createForChat).not.toHaveBeenCalled();
  });

  it('keeps inline editing compact, shows the configured model, and preserves untouched defaults', async () => {
    const original = bot({ id: 'alpha-bot', name: 'Alpha', model: { provider: 'local', model: 'custom-example' }, defaultCwd: '/work/example' });
    const app = await mount([original]);
    await openEditor(app);
    const form = requireValue(app.container.querySelector('[data-edit-bot]'));
    expect(form.querySelector('details[open]')).toBeNull();
    expect(form.querySelector('[data-compatibility-settings] summary')?.textContent).toContain('local / custom-example');
    expect(form.querySelector('[data-bot-directory-settings] summary')?.textContent).toContain(t['editor.projectFolder']);
    expect(form.querySelector('[data-bot-tools-settings]')?.contains(field(form, t['manage.skillDirs']))).toBe(true);
    await fill(field(form, t['editor.description']), 'Review releases');
    await submit(app.container);
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith(original.id, {
      description: 'Review releases', expectedCreatedAt: original.createdAt, expectedUpdatedAt: original.updatedAt,
    });
  });

  it('keeps a new Bot draft when cancelling the jump to Town templates', async () => {
    const app = await mount();
    await click(button(app.container, t['bots.create']));
    await fill(field(app.container, t['editor.name']), 'My draft');
    await click(button(app.container, t['editor.fromTown']));
    await click(button(app.container, t['navigation.keepEditing']));
    expect(field(app.container, t['editor.name']).value).toBe('My draft');
    await click(button(app.container, t['editor.fromTown']));
    await click(button(app.container, t['navigation.discardLeave']));
    expect(app.container.querySelector('[data-create-bot]')).toBeNull();
    expect(app.remote.methods.createForChat).not.toHaveBeenCalled();
    expect(app.container.textContent).toContain(t['town.title']);
  });

  it('keeps history in Overview and files, memory and skills in Resources', async () => {
    const app = await mount([bot()]);
    await openProfile(app);
    const detail = requireValue(app.container.querySelector('[data-bot-detail]'));
    const labels = [...detail.querySelectorAll('[data-detail-navigation] [role="tab"]')].map(row => row.textContent);
    expect(labels).toEqual([t['detail.overview'], t['detail.resources'], t['detail.settings']]);
    await click(button(detail, t['detail.history']));
    expect(detail.querySelector('[data-detail-section="history"]')).not.toBeNull();
    await click(button(detail, t['capabilities.freshConversation']));
    expect(detail.querySelector('dialog')?.textContent).toContain(t['capabilities.freshConfirm']);
    await click(button(requireValue(detail.querySelector('dialog')), t['actions.cancel']));
    expect(app.openSession).not.toHaveBeenCalled();
    await click(button(detail, t['detail.resources']));
    expect(detail.querySelector('[data-detail-section="materials"]')).not.toBeNull();
    await click(button(detail, t['detail.memory']));
    expect(detail.querySelector('[data-detail-section="memory"]')).not.toBeNull();
    await click(button(detail, t['detail.skills']));
    expect(detail.querySelector('[data-bot-skills="alpha-bot"]')).not.toBeNull();
    await click(button(detail, t['detail.manageTools']));
    expect(button(detail, t['detail.capabilities']).getAttribute('aria-pressed')).toBe('true');
    expect(app.remote.methods.update).not.toHaveBeenCalled();
  });

  it('keeps the id immutable and sends null when an avatar is cleared, retaining advanced persona options', async () => {
    const original = bot({
      id: 'alpha-bot', name: 'Alpha Bot', avatar: '🦊',
      persona: { prefix: 'Original', suffix: 'Keep this suffix', complete: false },
      model: { provider: 'provider', model: 'model' },
    });
    const app = await mount([original]);
    await openEditor(app);
    expect(app.container.querySelector('label')?.textContent).not.toBe(t['editor.id']);
    await click(button(app.container, t['editor.avatar']));
    await click(button(app.container, t['avatar.clear']));
    await fill(field(app.container, t['editor.persona']), 'Updated');
    await submit(app.container);
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith('alpha-bot', expect.objectContaining({
      avatar: null, persona: { prefix: 'Updated', suffix: 'Keep this suffix', complete: false },
    }));
    const patch = app.remote.methods.update.mock.calls[0]?.[1];
    expect(patch).not.toHaveProperty('id');
    expect(patch).not.toHaveProperty('model');
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);
    expect(app.remote.data.records[0]).not.toHaveProperty('avatar');
    expect(app.remote.data.records[0]?.model).toEqual(original.model);
  });

  it.each(['en', 'zh'] as const)('labels the role the same way as the Bot panel and shows it before advanced settings (%s)', async language => {
    const ui = language === 'zh' ? zh.ui : en.ui;
    const app = await mount([bot({ id: 'alpha-bot', name: 'Alpha Bot', description: 'Weekly reports', persona: { prefix: 'Original role' } })], language);
    await openEditor(app, language);
    expect(ui['editor.persona']).toBe(ui['botPanel.role']);
    const role = field(app.container, ui['editor.persona']);
    expect(role.value).toBe('Original role');
    // Visible without opening any collapsed section, and explained next to its sibling field.
    expect(role.closest('details')).toBeNull();
    expect(role.getAttribute('aria-describedby')?.split(' ').map(id => document.getElementById(id)?.textContent))
      .toContain(ui['editor.personaHint']);
    const intro = field(app.container, ui['editor.description']);
    expect(intro.value).toBe('Weekly reports');
    expect(document.getElementById(intro.getAttribute('aria-describedby') ?? '')?.textContent).toBe(ui['editor.descriptionHint']);
    expect(intro.compareDocumentPosition(role) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const advanced = app.container.querySelector('[data-bot-persona-settings]');
    expect(advanced?.querySelector('summary')?.textContent).toBe(ui['detail.personaSettings']);
    expect(advanced?.closest('[data-compatibility-settings]')).toBeNull();
  });

  it('shows Remote failures as alerts, preserves the edit form, and can recover by retrying', async () => {
    const app = await mount([bot()]);
    await openEditor(app);
    await fill(field(app.container, t['editor.name']), 'Changed locally');
    app.remote.methods.update.mockResolvedValueOnce({
      ok: false, error: new RemoteError('bot/conflict', 'Host rejected this change', {}),
    });
    await submit(app.container);
    expect(app.container.querySelector('[data-bot-detail] form')).not.toBeNull();
    expect(app.container.querySelectorAll('[role="alert"]').length).toBeGreaterThan(0);
    expect((field(app.container, t['editor.name']) as HTMLInputElement).value).toBe('Changed locally');
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);
    expect(app.container.textContent).toContain(t['editor.versionConflict']);
    await submit(app.container);
    expect(app.remote.methods.update).toHaveBeenCalledTimes(2);
    expect(app.container.querySelector('dialog,[role="dialog"]')).toBeNull();
    expect(app.container.textContent).toContain('Changed locally');
  });

  it('merges unrelated role and memory edits against the observed instance and revision', async () => {
    const original = bot();
    const app = await mount([original]);
    await openEditor(app);
    await fill(field(app.container, t['editor.persona']), 'Local role');
    await fill(field(app.container, t['editor.injectLimit']), '7');
    app.remote.data.records = [{ ...original, updatedAt: 6, name: 'Other window',
      persona: { prefix: '', suffix: 'Saved remotely', complete: true }, memory: { enabled: false, injectLimit: 20 } }];
    await refreshBots(app);
    await submit(app.container);
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith(original.id, {
      expectedCreatedAt: 1, expectedUpdatedAt: 6,
      persona: { prefix: 'Local role', suffix: 'Saved remotely', complete: true },
      memory: { enabled: false, injectLimit: 7 },
    });
    expect(app.remote.data.records[0]?.name).toBe('Other window');
  });

  it.each(['editor.useDraft', 'editor.useSaved'] as const)('reviews concurrent changes without discarding the rest of the draft (%s)', async choice => {
    const original = bot();
    const app = await mount([original]);
    await openEditor(app);
    await fill(field(app.container, t['editor.name']), 'My name');
    await fill(field(app.container, t['editor.persona']), 'Keep this role');
    app.remote.data.records = [{ ...original, updatedAt: 2, name: 'Other name' }];
    app.remote.methods.update.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/conflict', 'Changed', {}) });
    await submit(app.container);
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith(original.id, {
      expectedCreatedAt: 1, expectedUpdatedAt: 1, name: 'My name', persona: { prefix: 'Keep this role' },
    });
    const review = requireValue(app.container.querySelector('[data-bot-draft-conflict]'));
    expect(review.textContent).toContain('My name');
    expect(review.textContent).toContain('Other name');
    await submit(app.container);
    expect(app.remote.methods.update).toHaveBeenCalledOnce();
    await click(button(review, t[choice]));
    expect(app.remote.methods.update).toHaveBeenCalledOnce();
    await submit(app.container);
    expect(app.remote.methods.update).toHaveBeenLastCalledWith(original.id, {
      expectedCreatedAt: 1, expectedUpdatedAt: 2, ...(choice === 'editor.useDraft' ? { name: 'My name' } : {}),
      persona: { prefix: 'Keep this role' },
    });
  });

  it('shows an initial read failure and a manual refresh recovers the list', async () => {
    const app = await mount([bot()], 'en', (remote) => {
      remote.methods.list.mockRejectedValueOnce(new Error('Transport is offline'));
    });
    expect(app.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(app.container.querySelectorAll('article')).toHaveLength(0);
    await refreshBots(app);
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);
    expect(app.container.textContent).toContain('Alpha Bot');
  });

  it('awaits an asynchronous Host refusal and displays the reason on the page', async () => {
    const app = await mount([bot()]);
    app.remote.methods.openConversationExact.mockRejectedValueOnce(new Error('Host refused the selected preset'));
    const chatBtn = () => requireValue(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]'));
    await click(chatBtn());
    expect(app.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain('Host refused the selected preset');
    expect(chatBtn().disabled).toBe(false);
    await click(chatBtn());
    expect(app.remote.methods.openConversationExact).toHaveBeenCalledTimes(2);
    expect(app.container.querySelector('[role="alert"]')).toBeNull();
  });

  it('starts immediately with no workspace and no workspace chooser', async () => {
    const app = await mount([bot()]);
    await app.setWorkspaces({ items: [] });
    await click(requireValue(app.container.querySelector<HTMLButtonElement>('[data-directory-chat]')));
    expect(app.remote.methods.ensureHome).not.toHaveBeenCalled();
    expect(app.remote.methods.openConversationExact).toHaveBeenCalledExactlyOnceWith({ botId: 'alpha-bot', botCreatedAt: 1 });
    expect(app.createSession).not.toHaveBeenCalled();
    expect(app.openSession).toHaveBeenCalledExactlyOnceWith('test-created-session');
    expect(app.openWorkspace).not.toHaveBeenCalled();
    expect(app.container.querySelector('dialog')).toBeNull();
  });

  it('validates a duplicate id and calls the dedicated Remote operation before refreshing', async () => {
    const app = await mount([bot()]);
    await openProfile(app);
    await click(button(requireValue(app.container.querySelector('[data-bot-detail]')), t['card.more']));
    await click(button(app.container, t['card.duplicate']));
    const dialog = app.container.querySelector('dialog');
    expect(dialog?.textContent).toContain('Alpha Bot');
    expect(dialog?.textContent).not.toContain('{name}');
    await fill(field(app.container, t['duplicate.id']), 'INVALID');
    await submit(app.container);
    expect(app.remote.methods.duplicate).not.toHaveBeenCalled();
    expect(app.container.querySelector('[role="alert"]')?.textContent).toContain(t['validation.id']);
    await fill(field(app.container, t['duplicate.id']), 'copied-bot');
    await submit(app.container);
    expect(app.remote.methods.duplicate).toHaveBeenCalledExactlyOnceWith('alpha-bot', 'copied-bot');
    expect(app.remote.methods.create).not.toHaveBeenCalled();
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);
    expect(app.container.querySelectorAll('li > button[data-bot-id]')).toHaveLength(2);
    expect(app.container.querySelectorAll('[data-bot-detail]')).toHaveLength(1);
  });

  it('requires deletion confirmation with memory and history consequences; cancellation does not delete', async () => {
    const app = await mount([bot()]);
    const openDelete = async () => {
      if (!app.container.querySelector('article')) await openProfile(app);
    await click(button(requireValue(app.container.querySelector('[data-bot-detail]')), t['card.more']));
      await click(button(app.container, t['actions.delete']));
      const dialog = app.container.querySelector('dialog');
      if (!dialog) throw new Error('Delete dialog was not mounted');
      return dialog;
    };
    let dialog = await openDelete();
    expect((field(dialog, t['delete.memories']) as HTMLInputElement).checked).toBe(false);
    expect(dialog.textContent).toContain(t['delete.description'].replace('{name}', 'Alpha Bot'));
    expect((field(dialog, t['delete.session']) as HTMLInputElement).checked).toBe(false);
    await click(field(dialog, t['delete.session']));
    expect(dialog.textContent).toContain(t['delete.sessionWarning']);
    await click(field(dialog, t['delete.session']));
    expect(dialog.textContent).toContain(t['delete.history']);
    expect(app.remote.methods.delete).not.toHaveBeenCalled();
    await click(button(dialog, t['actions.cancel']));
    expect(app.remote.methods.delete).not.toHaveBeenCalled();
    dialog = await openDelete();
    expect((field(dialog, t['delete.session']) as HTMLInputElement).checked).toBe(false);
    await click(field(dialog, t['delete.session']));
    await click(field(dialog, t['delete.memories']));
    await click(button(dialog, t['actions.delete']));
    expect(app.remote.methods.delete).toHaveBeenCalledOnce();
    const call = app.remote.methods.delete.mock.calls[0];
    expect(call).toHaveLength(2);
    expect(call?.[0]).toBe('alpha-bot');
    expect(call?.[1]).toEqual({ deleteSession: true, deleteMemories: true, reviewedMemories: 'b'.repeat(64), deleteHome: false, expectedCreatedAt: 1, expectedUpdatedAt: 1 });
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);
    expect(app.container.querySelectorAll('article')).toHaveLength(0);
    expect(app.container.textContent).toContain(t['delete.success']);
  });

  it('lets the user preserve memories, sends false, and resets the choice when reopening confirmation', async () => {
    const app = await mount([bot()]);
    const openDelete = async () => {
      if (!app.container.querySelector('article')) await openProfile(app);
    await click(button(requireValue(app.container.querySelector('[data-bot-detail]')), t['card.more']));
      await click(button(app.container, t['actions.delete']));
      return app.container.querySelector('dialog') as HTMLDialogElement;
    };
    let dialog = await openDelete();
    expect(dialog.textContent).toContain(t['delete.keepMemories']);
    await click(field(dialog, t['delete.memories']));
    await click(field(dialog, t['delete.memories']));
    expect(dialog.textContent).not.toContain(t['delete.memoriesWarning']);
    await click(button(dialog, t['actions.cancel']));
    dialog = await openDelete();
    expect((field(dialog, t['delete.memories']) as HTMLInputElement).checked).toBe(false);
    await click(field(dialog, t['delete.session']));
    await click(button(dialog, t['actions.delete']));
    expect(app.remote.methods.delete).toHaveBeenCalledExactlyOnceWith('alpha-bot', { deleteSession: true, deleteMemories: false, deleteHome: false, expectedCreatedAt: 1, expectedUpdatedAt: 1 });
    expect(app.container.textContent).toContain(t['delete.keptSuccess']);
    expect(app.container.textContent).not.toContain(t['delete.success']);
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);
  });

  // Evaluate the release bundle five times. Under x64 emulation the complete
  // lifecycle can take over five seconds, even with no application timers.
  it('owns the built CSS through React across redraw, page exit, plugin unload and repeated hot reload', { timeout: 15_000 }, async () => {
    const selector = 'style[data-dsh-bot-style="bots"]';
    const styleCount = () => document.head.querySelectorAll(selector).length;
    const plugin = loadBuiltClient();
    // Factory evaluation itself creates no style elements.
    expect(styleCount()).toBe(0);
    const app = await mount([bot()], 'en', undefined, {}, plugin);
    expect(styleCount()).toBe(1);
    expect(app.container.querySelector('style')).toBeNull();
    const style = document.head.querySelector(selector);
    const css = style?.textContent;
    expect(css).toContain('.bots_page');
    expect(app.container.querySelector('section')?.className).toContain('bots_page');
    await refreshBots(app);
    expect(styleCount()).toBe(1);
    expect(style?.isConnected).toBe(true);
    await app.unmountPage();
    expect(styleCount()).toBe(0);
    expect(style?.isConnected).toBe(false);
    await app.remountPage();
    expect(styleCount()).toBe(1);
    for (let i = 0; i < 3; i++) {
      const previous = document.head.querySelector(selector);
      await app.reloadPlugin(loadBuiltClient());
      expect(previous?.isConnected).toBe(false);
      expect(styleCount()).toBe(1);
      expect(document.head.querySelector(selector)?.textContent).toBe(css);
    }
    // Do not manually unmount React first: disappearance of the public slot must remove its view and style.
    await app.unloadPlugin();
    expect(styleCount()).toBe(0);
    expect(app.container.textContent).toBe('');
    await app.reloadPlugin(loadBuiltClient());
    expect(styleCount()).toBe(1);
    expect(document.head.querySelector(selector)?.textContent).toBe(css);
    await app.dispose();
    expect(styleCount()).toBe(0);
  });

  it('releases public registrations and dictionaries when the Cordis plugin unloads', async () => {
    const app = await mount([bot()]);
    await app.unloadPlugin();
    expect(app.container.textContent).toBe('');
    expect(app.core.entries('main')).toHaveLength(0);
    expect(app.core.entries('sidebar.panellist')).toHaveLength(0);
    expect(app.dictionaries.size).toBe(0);
    expect(app.remoteMounted()).toBe(false);
    expect(app.ctx.get('remote.dshBot')).toBeUndefined();
    const reads = app.remote.methods.list.mock.calls.length;
    await act(async () => { app.ctx.emit('connection/reset'); });
    expect(app.remote.methods.list).toHaveBeenCalledTimes(reads);
  });
});
