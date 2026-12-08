// @vitest-environment jsdom
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { BOT_PANEL_ID } from '../../src/client/components/BotRightPanel.js';
import type { BotStatus } from '../../src/shared/remote-contract.js';
import type { BotRecord } from '../../src/shared/schema.js';
import { bot, button, click, fill, mountClient } from './helpers.js';
import { requireValue } from './test-required.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.restoreAllMocks();
});
const botCreatedAt = bot().createdAt;
const navigation = (revision = 1) => () => ({ tab: { visible: true, navigation: { address: '', params: { botId: 'alpha-bot', botCreatedAt }, revision } } });
const ROLE = 'Research assistant. Check sources before answering.';

async function mountPanel(language: 'en' | 'zh', options: {
  persona?: string; description?: string; unsaved?: BotStatus['unsavedRole']; suffix?: string; builtinRole?: BotRecord['builtinRole'];
} = {}) {
  const status: BotStatus = { id: 'alpha-bot', presetId: 'host-selected/alpha-bot', mainSessionId: 'alpha-main', preset: { state: 'ok' },
    ...(options.unsaved ? { unsavedRole: options.unsaved } : {}) };
  const record = bot({ id: 'alpha-bot', name: 'Alpha Bot', description: options.description ?? '', persona: { prefix: options.persona ?? '', ...(options.suffix ? { suffix: options.suffix } : {}) } });
  const app = await mountClient([options.builtinRole ? { ...record, builtinRole: options.builtinRole } : record],
    language, remote => { remote.data.statuses = [status]; }, {}, undefined, true);
  cleanups.push(app.dispose);
  await app.unmountPage();
  const mount = async () => {
    const mounted = await app.mountEntry('sidebar.right.pane.tab', entry => entry.key === BOT_PANEL_ID, { sessionId: 'alpha-main', useTabInfo: navigation() });
    cleanups.push(mounted.unmount);
    return mounted;
  };
  const sectionIn = (container: HTMLElement) => {
    const section = container.querySelector<HTMLElement>('[data-bot-role]');
    if (!section) throw new Error('Role section missing');
    return section;
  };
  let panel = await mount();
  const role = () => sectionIn(panel.container);
  /** Another window changes the Bot; this client's catalog then refreshes. */
  const changeElsewhere = async (patch: Partial<BotRecord>, unsavedRole?: BotStatus['unsavedRole']) => {
    app.remote.data.records = app.remote.data.records.map(row => row.id === 'alpha-bot' ? { ...row, ...patch, updatedAt: row.updatedAt + 1 } : row);
    if (unsavedRole) app.remote.data.statuses = app.remote.data.statuses?.map(row => ({ ...row, unsavedRole }));
    await app.setSessions({});
  };
  const close = () => panel.unmount();
  const reopen = async () => { panel = await mount(); };
  /** The panel closes and opens again, as when a preview hands over to a new side panel. */
  const remount = async () => { await close(); await reopen(); };
  /** A second panel of the same Bot that stays open, as a side panel DSH reuses. */
  const openAnother = async () => { const other = await mount(); return () => sectionIn(other.container); };
  return { app, role, changeElsewhere, close, reopen, remount, openAnother, panel: () => panel };
}

describe('Bot panel role description', () => {
  it.each(['en', 'zh'] as const)('shows an unset role in the open and edits it in place (%s)', async language => {
    const ui = language === 'zh' ? zh.ui : en.ui;
    const { app, panel, role } = await mountPanel(language);
    // One name, visible without expanding anything, with the edit entry beside it.
    expect(role().querySelector('h3')?.textContent).toBe(ui['botPanel.role']);
    expect(role().closest('details')).toBeNull();
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe(ui['botPanel.roleEmpty']);
    // An empty one-line intro is not replaced by a role prompt in the header.
    expect(panel().container.querySelector('header')?.textContent).not.toContain(ui['persona.empty']);

    await click(button(role(), ui['botPanel.roleEdit']));
    const textarea = role().querySelector('textarea');
    if (!textarea) throw new Error('Role field missing');
    expect(document.activeElement).toBe(textarea);
    expect(textarea.getAttribute('aria-labelledby')).toBe(role().querySelector('h3')?.id);
    expect(button(role(), ui['botPanel.roleSave']).disabled).toBe(true);
    await fill(textarea, ROLE);
    await click(button(role(), ui['botPanel.roleSave']));

    const current = bot();
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith('alpha-bot', {
      persona: { prefix: ROLE }, expectedCreatedAt: current.createdAt, expectedUpdatedAt: current.updatedAt,
    });
    expect(role().querySelector('textarea')).toBeNull();
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe(ROLE);
    expect(role().querySelector('[data-bot-role-saved]')?.textContent).toBe(ui['botPanel.roleSaved']);
    expect(document.activeElement).toBe(button(role(), ui['botPanel.roleEdit']));
  });

  it('keeps the supplement and complete mode, and the draft after a version conflict', async () => {
    const { app, role } = await mountPanel('en', { persona: 'Old role', suffix: 'Always answer in English.' });
    expect(role().textContent).toContain('Always answer in English.');
    await click(button(role(), en.ui['botPanel.roleEdit']));
    expect(role().textContent).toContain(en.ui['botPanel.roleSuffixHint']);
    const textarea = requireValue(role().querySelector('textarea'));
    expect(textarea.value).toBe('Old role');
    await fill(textarea, ROLE);
    app.remote.methods.update.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/conflict', 'Bot changed', {}) });
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(role().querySelector('[role="alert"]')?.textContent).toBe(en.ui['botPanel.roleConflict']);
    expect(role().querySelector('textarea')?.value).toBe(ROLE);
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenLastCalledWith('alpha-bot', expect.objectContaining({
      persona: { prefix: ROLE, suffix: 'Always answer in English.' },
    }));
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe(ROLE);
  });

  it('cancels without saving and refuses a role over the size limit', async () => {
    const { app, role } = await mountPanel('en', { persona: 'Old role' });
    await click(button(role(), en.ui['botPanel.roleEdit']));
    await fill(requireValue(role().querySelector('textarea')), 'x'.repeat(16 * 1024 + 1));
    expect(role().querySelector('[role="alert"]')?.textContent).toBe(en.ui['validation.persona']);
    expect(button(role(), en.ui['botPanel.roleSave']).disabled).toBe(true);
    await click(button(role(), en.ui['actions.cancel']));
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe('Old role');
    expect(app.remote.methods.update).not.toHaveBeenCalled();
  });

  it.each(['en', 'zh'] as const)('says a role proposed in chat was not saved and offers the same edit entry (%s)', async language => {
    const ui = language === 'zh' ? zh.ui : en.ui;
    const unsaved = { prefix: ROLE, at: 1_800_000_000_000 };
    const { app, role } = await mountPanel(language, { unsaved });
    const notice = role().querySelector('[data-bot-role-unsaved]');
    expect(notice?.textContent).toContain(ui['botPanel.roleUnsaved']);
    expect(notice?.textContent).toContain(ROLE);
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe(ui['botPanel.roleEmpty']);

    await click(button(role(), ui['botPanel.roleUnsavedEdit']));
    expect(role().querySelector('[data-bot-role-unsaved]')).toBeNull();
    expect(role().querySelector('textarea')?.value).toBe(ROLE);
    await click(button(role(), ui['actions.cancel']));

    await click(button(role(), ui['botPanel.roleUnsavedDismiss']));
    expect(app.remote.methods.dismissUnsavedRole).toHaveBeenCalledExactlyOnceWith('alpha-bot', unsaved.at);
    expect(role().querySelector('[data-bot-role-unsaved]')).toBeNull();
    expect(app.remote.methods.update).not.toHaveBeenCalled();
  });

  it('collapses a long role and expands it on request', async () => {
    const long = Array.from({ length: 10 }, (_, index) => `Rule ${index + 1}.`).join('\n');
    const { role } = await mountPanel('en', { persona: long });
    const text = requireValue(role().querySelector('[data-bot-role-text]'));
    expect(text.className).toMatch(/clamped/);
    const toggle = button(role(), en.ui['persona.expand']);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await click(toggle);
    expect(requireValue(role().querySelector('[data-bot-role-text]')).className).not.toMatch(/clamped/);
    expect(button(role(), en.ui['botPanel.roleCollapse']).getAttribute('aria-expanded')).toBe('true');
  });

  it('does not overwrite a role saved elsewhere after editing began', async () => {
    const { app, role, changeElsewhere } = await mountPanel('en', { persona: 'Old role' });
    await click(button(role(), en.ui['botPanel.roleEdit']));
    await fill(requireValue(role().querySelector('textarea')), 'Mine');
    await changeElsewhere({ persona: { prefix: 'Theirs' } });
    await click(button(role(), en.ui['botPanel.roleSave']));
    // The first save shows the conflict and the role saved elsewhere, and keeps the draft.
    expect(app.remote.methods.update).not.toHaveBeenCalled();
    expect(role().querySelector('[role="alert"]')?.textContent).toBe(en.ui['botPanel.roleConflict']);
    expect(role().querySelector('[data-bot-role-current]')?.textContent).toBe('Theirs');
    expect(role().querySelector('textarea')?.value).toBe('Mine');
    // Saving again is the user's choice to replace it, against the version they have now seen.
    const seen = requireValue(app.remote.data.records.find(row => row.id === 'alpha-bot'));
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith('alpha-bot', {
      persona: { prefix: 'Mine' }, expectedCreatedAt: seen.createdAt, expectedUpdatedAt: seen.updatedAt,
    });
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe('Mine');
  });

  it('saves over changes elsewhere that left the role as it was', async () => {
    const { app, role, changeElsewhere } = await mountPanel('en', { persona: 'Old role' });
    await click(button(role(), en.ui['botPanel.roleEdit']));
    await fill(requireValue(role().querySelector('textarea')), 'Mine');
    await changeElsewhere({ description: 'Changed elsewhere' });
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith('alpha-bot', expect.objectContaining({ persona: { prefix: 'Mine' } }));
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe('Mine');
  });

  it('dismisses only the chat proposal it was opened with', async () => {
    const first = { prefix: ROLE, at: 1_800_000_000_000 };
    const { app, role, changeElsewhere } = await mountPanel('en', { unsaved: first });
    await click(button(role(), en.ui['botPanel.roleUnsavedEdit']));
    // A newer proposal arrives while the user edits the first one.
    await changeElsewhere({}, { prefix: 'A newer proposal.', at: first.at + 1 });
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith('alpha-bot', expect.objectContaining({ persona: { prefix: ROLE } }));
    expect(app.remote.methods.dismissUnsavedRole).toHaveBeenCalledExactlyOnceWith('alpha-bot', first.at);
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe(ROLE);
    expect(role().querySelector('[data-bot-role-unsaved]')?.textContent).toContain('A newer proposal.');
  });

  it('keeps an unsaved edit when the panel opens again', async () => {
    const { role, remount } = await mountPanel('en', { persona: 'Old role' });
    await click(button(role(), en.ui['botPanel.roleEdit']));
    await fill(requireValue(role().querySelector('textarea')), 'Half written');
    await remount();
    expect(role().querySelector('textarea')?.value).toBe('Half written');
    await click(button(role(), en.ui['actions.cancel']));
    await remount();
    expect(role().querySelector('textarea')).toBeNull();
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe('Old role');
  });

  it('asks again when the role changes once more after a conflict, even after the panel reopens', async () => {
    const { app, role, changeElsewhere, close, reopen } = await mountPanel('en', { persona: 'Old role' });
    await click(button(role(), en.ui['botPanel.roleEdit']));
    await fill(requireValue(role().querySelector('textarea')), 'Mine');
    // Another window saves B before this panel refreshes, so the Host refuses the save.
    app.remote.data.records = app.remote.data.records.map(row => ({ ...row, persona: { prefix: 'Role B' }, updatedAt: row.updatedAt + 1 }));
    app.remote.methods.update.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/conflict', 'Bot changed', {}) });
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(role().querySelector('[role="alert"]')?.textContent).toBe(en.ui['botPanel.roleConflict']);
    expect(role().querySelector('[data-bot-role-current]')?.textContent).toBe('Role B');
    // The panel closes, a third version C is saved elsewhere, and the panel opens again.
    await close();
    await changeElsewhere({ persona: { prefix: 'Role C' } });
    await reopen();
    expect(role().querySelector('textarea')?.value).toBe('Mine');
    expect(role().querySelector('[data-bot-role-current]')?.textContent).toBe('Role C');
    // C was not the version the user confirmed against: the next save only asks again.
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenCalledOnce();
    expect(role().querySelector('[role="alert"]')?.textContent).toBe(en.ui['botPanel.roleConflict']);
    const seen = requireValue(app.remote.data.records.find(row => row.id === 'alpha-bot'));
    await click(button(role(), en.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenCalledTimes(2);
    expect(app.remote.methods.update).toHaveBeenLastCalledWith('alpha-bot', {
      persona: { prefix: 'Mine' }, expectedCreatedAt: seen.createdAt, expectedUpdatedAt: seen.updatedAt,
    });
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe('Mine');
  });

  it('shows the same unsaved edit in a panel of the same Bot that is already open', async () => {
    const { role, openAnother } = await mountPanel('en', { persona: 'Old role' });
    const other = await openAnother();
    await click(button(role(), en.ui['botPanel.roleEdit']));
    await fill(requireValue(role().querySelector('textarea')), 'Typed in the preview');
    expect(other().querySelector('textarea')?.value).toBe('Typed in the preview');
    // The open panel shows the draft instead of an Edit button that would replace it with the old role.
    expect(other().querySelector('[data-bot-role-edit]')).toBeNull();
    // A draft typed in one panel does not pull focus into the other.
    expect(document.activeElement).toBe(role().querySelector('textarea'));
    await click(button(other(), en.ui['actions.cancel']));
    expect(role().querySelector('textarea')).toBeNull();
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe('Old role');
  });

  it.each(['saved', 'conflict', 'failed'] as const)('waits in every panel while a save from another panel is pending (%s)', async outcome => {
    const { app, role, openAnother } = await mountPanel('en', { persona: 'Old role' });
    await click(button(role(), en.ui['botPanel.roleEdit']));
    await fill(requireValue(role().querySelector('textarea')), 'Role A');
    let reply!: () => void;
    const update = app.remote.methods.update.getMockImplementation();
    app.remote.methods.update.mockImplementationOnce(async (id, patch) => {
      await new Promise<void>(resolve => { reply = resolve; });
      if (outcome === 'saved') return requireValue(update)(id, patch);
      return { ok: false, error: outcome === 'conflict' ? new RemoteError('bot/conflict', 'Bot changed', {}) : new RemoteError('bot/unavailable', 'Host unavailable', {}) };
    });
    // The preview sends A, then the user opens the side panel before the Host replies.
    await click(button(role(), en.ui['botPanel.roleSave']));
    const other = await openAnother();
    const field = requireValue(other().querySelector('textarea'));
    expect(field.value).toBe('Role A');
    // The side panel shows the same pending save, so no second text can be typed or sent meanwhile.
    expect(field.disabled).toBe(true);
    expect(button(other(), en.ui['editor.saving']).disabled).toBe(true);
    expect(button(other(), en.ui['actions.cancel']).disabled).toBe(true);
    await act(async () => { reply(); });
    expect(app.remote.methods.update).toHaveBeenCalledOnce();
    if (outcome === 'saved') {
      expect(other().querySelector('textarea')).toBeNull();
      expect(other().querySelector('[data-bot-role-text]')?.textContent).toBe('Role A');
      // Focus stays where the user is; only the panel that saved moves it.
      expect(document.activeElement).not.toBe(button(other(), en.ui['botPanel.roleEdit']));
      return;
    }
    // A refused save keeps the text in both panels, with the reason, and it can be edited and sent again.
    for (const panel of [role(), other()]) {
      expect(panel.querySelector('textarea')?.value).toBe('Role A');
      expect(panel.querySelector('textarea')?.disabled).toBe(false);
      expect(panel.querySelector('[role="alert"]')?.textContent).toBe(en.ui[outcome === 'conflict' ? 'botPanel.roleConflict' : 'errors.save']);
    }
    await fill(requireValue(other().querySelector('textarea')), 'Role B');
    expect(role().querySelector('textarea')?.value).toBe('Role B');
    await click(button(other(), en.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenLastCalledWith('alpha-bot', expect.objectContaining({ persona: { prefix: 'Role B' } }));
    expect(other().querySelector('[data-bot-role-text]')?.textContent).toBe('Role B');
  });

  it('saves a chat proposal that equals the translated text of a built-in role', async () => {
    const proposal = { prefix: zh.ui['builtin.chief.persona'], at: 1_800_000_000_000 };
    const { app, role } = await mountPanel('zh', { persona: en.ui['builtin.chief.persona'], builtinRole: 'chief', unsaved: proposal });
    // The saved English default is shown in Chinese.
    expect(role().querySelector('[data-bot-role-text]')?.textContent).toBe(zh.ui['builtin.chief.persona']);
    // Keeping the displayed translation from Edit is not a change.
    await click(button(role(), zh.ui['botPanel.roleEdit']));
    expect(button(role(), zh.ui['botPanel.roleSave']).disabled).toBe(true);
    await click(button(role(), zh.ui['actions.cancel']));
    // Saving the same text from the chat proposal is: the saved role is still English.
    await click(button(role(), zh.ui['botPanel.roleUnsavedEdit']));
    expect(button(role(), zh.ui['botPanel.roleSave']).disabled).toBe(false);
    await click(button(role(), zh.ui['botPanel.roleSave']));
    expect(app.remote.methods.update).toHaveBeenCalledExactlyOnceWith('alpha-bot', expect.objectContaining({
      persona: { prefix: zh.ui['builtin.chief.persona'] },
    }));
    expect(app.remote.methods.dismissUnsavedRole).toHaveBeenCalledExactlyOnceWith('alpha-bot', proposal.at);
  });
});
