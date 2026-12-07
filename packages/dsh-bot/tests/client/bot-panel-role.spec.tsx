// @vitest-environment jsdom
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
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

async function mountPanel(language: 'en' | 'zh', options: { persona?: string; description?: string; unsaved?: BotStatus['unsavedRole']; suffix?: string } = {}) {
  const status: BotStatus = { id: 'alpha-bot', presetId: 'host-selected/alpha-bot', mainSessionId: 'alpha-main', preset: { state: 'ok' },
    ...(options.unsaved ? { unsavedRole: options.unsaved } : {}) };
  const app = await mountClient([bot({ id: 'alpha-bot', name: 'Alpha Bot', description: options.description ?? '', persona: { prefix: options.persona ?? '', ...(options.suffix ? { suffix: options.suffix } : {}) } })],
    language, remote => { remote.data.statuses = [status]; }, {}, undefined, true);
  cleanups.push(app.dispose);
  await app.unmountPage();
  const mount = async () => {
    const mounted = await app.mountEntry('sidebar.right.pane.tab', entry => entry.key === BOT_PANEL_ID, { sessionId: 'alpha-main', useTabInfo: navigation() });
    cleanups.push(mounted.unmount);
    return mounted;
  };
  let panel = await mount();
  const role = () => {
    const section = panel.container.querySelector<HTMLElement>('[data-bot-role]');
    if (!section) throw new Error('Role section missing');
    return section;
  };
  /** Another window changes the Bot; this client's catalog then refreshes. */
  const changeElsewhere = async (patch: Partial<BotRecord>, unsavedRole?: BotStatus['unsavedRole']) => {
    app.remote.data.records = app.remote.data.records.map(row => row.id === 'alpha-bot' ? { ...row, ...patch, updatedAt: row.updatedAt + 1 } : row);
    if (unsavedRole) app.remote.data.statuses = app.remote.data.statuses?.map(row => ({ ...row, unsavedRole }));
    await app.setSessions({});
  };
  /** The panel closes and opens again, as when a preview hands over to the side panel. */
  const remount = async () => { await panel.unmount(); panel = await mount(); };
  return { app, role, changeElsewhere, remount, panel: () => panel };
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
});
