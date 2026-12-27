import { conversationKey, recentPreferences } from '../../src/client/pages/recent-conversations.js';
import { refreshBots } from './bot-ui-helpers.js';
// @vitest-environment jsdom
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ISessions, SessionSummary } from '@deepseek-ai/dsh-api-session-controller/client';
import { capabilityRequest } from '../../src/shared/capabilities-contract.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { bot, button, click, field, mountClient } from './helpers.js';
const mounted: Awaited<ReturnType<typeof mountClient>>[] = [];
async function mount(...args: Parameters<typeof mountClient>) { const app = await mountClient(...args); mounted.push(app); return app; }
afterEach(async () => { for (const app of mounted.splice(0)) await app.dispose(); recentPreferences.clear(); });
function summary(running: boolean): SessionSummary {
  return { id: 'active-main' as SessionSummary['id'], title: 'Alpha Bot', displayTitle: 'Alpha Bot', updatedAt: 1, running, blank: false,
    retainedBy: {}, projectionValues: { agentPreset: 'host-selected/alpha-bot' } };
}
describe('discoverable Bot deletion with the existing confirmation and Host method', () => {
  it('refreshes a nonempty startup list once after the Host catalog is available without opening a session', async () => {
    const old = summary(false);
    const app = await mount([], 'en', undefined, {}, undefined, false, { ids: [old.id], byId: { [old.id]: old } });
    const sessions = app.ctx.sessions as unknown as ISessions;
    await refreshBots(app);
    await refreshBots(app);
    expect(sessions.refresh).toHaveBeenCalledTimes(1);
    expect(app.createSession).not.toHaveBeenCalled();
  });
  it('waits for the native list and releases its startup listener before refreshing', async () => {
    const old = summary(false);
    const app = await mount([], 'en', undefined, {}, undefined, false, { phase: 'pending' });
    const sessions = app.ctx.sessions as unknown as ISessions;
    await refreshBots(app);
    // Detach the page's own session subscription, leaving only the startup listener.
    await app.unmountPage();
    expect(app.sessionListeners.size).toBe(1);
    expect(sessions.refresh).not.toHaveBeenCalled();
    await app.setSessions({ ids: [old.id], byId: { [old.id]: old }, phase: 'ready' });
    expect(sessions.refresh).toHaveBeenCalledTimes(1);
    expect(app.sessionListeners.size).toBe(0);
  });
  it.each([
    ['bots', 'en'], ['bots', 'zh'], ['recent', 'en'], ['recent', 'zh'],
  ] as const)('%s opens deletion from More, preserves by cancel, deletes selected and retains the next Bot (%s)', async (section, language) => {
    const t = language === 'en' ? en.ui : zh.ui;
    const app = await mount([{ ...bot(), createdAt: 13, updatedAt: 29 }, bot({ id: 'beta-bot', name: 'Beta Bot' })], language);
    if (section === 'recent') {
      recentPreferences.set(conversationKey('bot', 'alpha-bot', 13), { openedAt: 29 });
      recentPreferences.set(conversationKey('bot', 'beta-bot', 1), { openedAt: 30 });
      await click(button(app.container, t['chat.recent']));
    }
    const detail = app.container.querySelector(`[data-bots-list="${section}"] [data-directory-id="alpha-bot"]`) as HTMLElement;
    await click(button(detail, `${t['card.more']} Alpha Bot`));
    await click(button(detail, t['actions.delete']));
    let dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.textContent).toContain(t['delete.workspaceRetained']);
    expect(dialog.textContent).toContain(t['manage.deleteImpact']);
    expect((field(dialog, t['delete.session']) as HTMLInputElement).checked).toBe(false);
    expect((field(dialog, t['delete.memories']) as HTMLInputElement).checked).toBe(false);
    await click(field(dialog, t['delete.session']));
    expect(dialog.textContent).toContain(t['delete.sessionWarning']);
    expect(dialog.textContent).not.toContain(t['delete.history']);
    expect(app.remote.methods.delete).not.toHaveBeenCalled();
    await click(button(dialog, t['actions.cancel']));
    expect(app.container.querySelector('dialog')).toBeNull();
    expect(detail.isConnected).toBe(true);
    expect(app.remote.methods.delete).not.toHaveBeenCalled();
    expect(app.openSession).not.toHaveBeenCalled();
    await click(button(detail, `${t['card.more']} Alpha Bot`)); await click(button(detail, t['actions.delete'])); dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    await click(field(dialog, t['delete.session'])); await click(field(dialog, t['delete.home']));
    await click(button(dialog, t['actions.delete']));
    expect(app.remote.methods.delete).toHaveBeenCalledExactlyOnceWith('alpha-bot', { deleteSession: true, deleteMemories: false, deleteHome: true, expectedCreatedAt: 13, expectedUpdatedAt: 29 });
    expect((app.ctx.sessions as unknown as ISessions).refresh).toHaveBeenCalledTimes(1);
    expect(app.container.textContent).toContain(t['delete.sessionRelease']);
    expect(app.container.querySelector('li > [data-bot-id="beta-bot"]')).not.toBeNull();
    expect(app.createSession).not.toHaveBeenCalled();
  });
  it.each(['en', 'zh'] as const)('shows the two verified locations and the selected cleanup scope (%s)', async language => {
    const t = language === 'en' ? en.ui : zh.ui;
    const app = await mount([{ ...bot(), createdAt: 13, updatedAt: 29, defaultCwd: '/custom/workspace' }], language);
    const service = app.ctx.get('remote.dshBot.capabilities');
    if (!service) throw new Error('Missing capabilities remote');
    const home = '/host/storage/dsh-bot/bots/alpha-bot/home';
    const files = '/host/storage/dsh-bot/bot-files/alpha-bot/13-1';
    const read = vi.spyOn(service, 'request').mockImplementation(async raw => {
      const input = capabilityRequest.parse(raw);
      return input.action === 'fileLocations' ? { ok: true, value: { kind: 'fileLocations', home, files } }
        : { ok: true, value: { kind: 'models', providers: [] } };
    });
    await click(button(app.container, `${t['card.more']} Alpha Bot`));
    await click(button(app.container, t['actions.delete']));
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    expect(read).toHaveBeenCalledWith({ action: 'fileLocations', bot: { botId: 'alpha-bot', botCreatedAt: 13 } });
    const locations = Array.from(dialog.querySelectorAll('dl dt'), node => [node.textContent, node.nextElementSibling?.textContent]);
    expect(locations).toEqual([[t['delete.workLocation'], home], [t['delete.filesLocation'], files]]);
    expect(dialog.textContent).not.toContain('/custom/workspace');
    expect(dialog.textContent).toContain(t['delete.keepHome']);
    expect(dialog.textContent).not.toContain(t['delete.homeWarning']);
    await click(field(dialog, t['delete.home']));
    expect(dialog.textContent).toContain(t['delete.homeWarning']);
    expect(dialog.textContent).not.toContain(t['delete.keepHome']);
    expect((field(dialog, t['delete.memories']) as HTMLInputElement).checked).toBe(false);
    await click(button(dialog, t['actions.cancel']));
    expect(app.remote.methods.delete).not.toHaveBeenCalled();
  });
  it.each(['en', 'zh'] as const)('allows keeping a blocked main session without changing memory or file choices (%s)', async language => {
    const t = language === 'en' ? en.ui : zh.ui;
    const record = { ...bot(), createdAt: 13, updatedAt: 29 };
    const app = await mount([record], language);
    await click(button(app.container, `${t['card.more']} Alpha Bot`));
    await click(button(app.container, t['actions.delete']));
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    await click(field(dialog, t['delete.session']));
    await click(field(dialog, t['delete.home']));
    app.remote.methods.delete.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/session-removal-blocked', 'Raw refusal', {}) });
    await click(button(dialog, t['actions.delete']));
    const expected = { deleteMemories: false, deleteHome: true, expectedCreatedAt: 13, expectedUpdatedAt: 29 };
    expect(app.remote.methods.delete).toHaveBeenCalledExactlyOnceWith(record.id, { ...expected, deleteSession: true });
    expect(dialog.isConnected).toBe(true);
    expect(dialog.querySelector('[role=alert]')?.textContent).toBe(t['delete.sessionRemovalBlocked']);
    expect(Array.from(app.container.querySelectorAll('[role=alert]')).filter(el => el.textContent?.includes(t['delete.sessionRemovalBlocked']))).toHaveLength(1);
    expect(app.container.textContent).not.toContain('Raw refusal');
    expect((field(dialog, t['delete.session']) as HTMLInputElement).checked).toBe(true);
    await click(field(dialog, t['delete.session']));
    expect(dialog.textContent).not.toContain(t['delete.sessionRemovalBlocked']);
    expect(dialog.textContent).not.toContain(t['delete.sessionWarning']);
    expect(dialog.textContent).toContain(t['delete.history']);
    await click(button(dialog, t['actions.delete']));
    expect(app.remote.methods.delete).toHaveBeenCalledTimes(2);
    expect(app.remote.methods.delete).toHaveBeenLastCalledWith(record.id, { ...expected, deleteSession: false });
    expect((app.ctx.sessions as unknown as ISessions).refresh).not.toHaveBeenCalled();
    expect(app.container.textContent).not.toContain(t['delete.sessionRelease']);
    expect(app.container.querySelector('dialog')).toBeNull();
    expect(app.container.textContent).toContain(t['delete.keptSuccess']);
  });
  it.each(['en', 'zh'] as const)('refreshes the catalog and reports incomplete native cleanup after the Bot is gone (%s)', async language => {
    const t = language === 'en' ? en.ui : zh.ui;
    const app = await mount([bot()], language);
    await click(button(app.container, `${t['card.more']} Alpha Bot`));
    await click(button(app.container, t['actions.delete']));
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    await click(field(dialog, t['delete.session']));
    app.remote.methods.delete.mockImplementationOnce(async id => {
      app.remote.data.records = app.remote.data.records.filter(record => record.id !== id);
      return { ok: false, error: new RemoteError('bot/session-cleanup-failed', 'Raw cleanup failure', {}) };
    });
    await click(button(dialog, t['actions.delete']));
    expect(app.remote.methods.delete).toHaveBeenCalledOnce();
    expect(app.remote.methods.list).toHaveBeenCalledTimes(2);
    expect(app.container.querySelector('dialog')).toBeNull();
    expect(app.container.querySelector('[data-directory-id="alpha-bot"]')).toBeNull();
    expect(app.container.querySelector('[role=alert]')?.textContent).toContain(t['delete.sessionCleanupFailed']);
    expect(app.container.textContent).not.toContain('Raw cleanup failure');
    expect(app.container.textContent).not.toContain(t['delete.success']);
    expect(app.container.textContent).not.toContain(t['errors.delete']);
  });
  it('refreshes the scope on conflict and requires a new choice before deleting any memories', async () => {
    const app = await mount([bot()]); await click(button(app.container, `${en.ui['card.more']} Alpha Bot`)); await click(button(app.container, en.ui['actions.delete']));
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    await click(field(dialog, en.ui['delete.memories']));
    app.remote.methods.delete.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/conflict', 'Synthetic conflict', {}) });
    await click(button(dialog, en.ui['actions.delete']));
    expect(dialog.isConnected).toBe(true); expect(dialog.querySelector('[role=alert]')?.textContent).toContain('Synthetic conflict');
    expect((field(dialog, en.ui['delete.memories']) as HTMLInputElement).checked).toBe(false);
    expect(app.remote.methods.memory.removalScope).toHaveBeenCalledTimes(2);
    await click(button(dialog, en.ui['actions.delete']));
    expect(app.remote.methods.delete.mock.calls[1]?.[1]?.deleteMemories).toBe(false);
    expect(app.remote.methods.delete).toHaveBeenCalledTimes(2); expect(app.container.querySelector('dialog')).toBeNull();
  });
  it.each([
    ['en', true, new RemoteError('bot/home-removal-blocked', 'Synthetic ownership mismatch', {})],
    ['zh', false, new RemoteError('bot/home-removal-blocked', 'Synthetic ownership mismatch', {})],
    ['zh', true, new RemoteError('bot/home-removal-review', 'Malformed review', { path: '/fixture/alpha/home', token: 'invalid' })],
  ] as const)('can explicitly keep an unverified directory with the selected memory option (%s, %s)', async (language, deleteMemories, error) => {
    const t = language === 'en' ? en.ui : zh.ui;
    const record = bot();
    const app = await mount([record], language);
    await click(button(app.container, `${t['card.more']} Alpha Bot`));
    await click(button(app.container, t['actions.delete']));
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    if (deleteMemories) await click(field(dialog, t['delete.memories']));
    await click(field(dialog, t['delete.session']));
    await click(field(dialog, t['delete.home']));
    app.remote.methods.delete.mockResolvedValueOnce({ ok: false, error });
    await click(button(dialog, t['actions.delete']));
    const expected = { deleteSession: true, deleteMemories, ...(deleteMemories && { reviewedMemories: 'b'.repeat(64) }), expectedCreatedAt: record.createdAt, expectedUpdatedAt: record.updatedAt };
    expect(app.remote.methods.delete).toHaveBeenCalledExactlyOnceWith(record.id, { ...expected, deleteHome: true });
    expect(dialog.querySelector('[role=alert]')?.textContent).toBe(t['delete.homeRemovalBlocked']);
    expect(dialog.textContent).not.toContain(t['delete.confirmHomeAndDelete']);
    expect((field(dialog, t['delete.home']) as HTMLInputElement).checked).toBe(true);
    await click(button(dialog, t['delete.keepHomeAndDelete']));
    expect(app.remote.methods.delete).toHaveBeenCalledTimes(2);
    expect(app.remote.methods.delete).toHaveBeenLastCalledWith(record.id, { ...expected, deleteHome: false });
    expect(app.container.querySelector('dialog')).toBeNull();
  });
  it.each([['en', true], ['zh', false]] as const)('reviews the changed device path before submitting the explicit cleanup choice (%s)', async (language, approve) => {
    const t = language === 'en' ? en.ui : zh.ui;
    const record = bot();
    const app = await mount([record], language);
    await click(button(app.container, `${t['card.more']} Alpha Bot`));
    await click(button(app.container, t['actions.delete']));
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    const details = { path: '/fixture/dsh-bot/bots/alpha-bot/home', token: 'a'.repeat(64) };
    app.remote.methods.delete.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/home-removal-review', 'Device changed', details) });
    await click(field(dialog, t['delete.session']));
    await click(field(dialog, t['delete.home']));
    await click(button(dialog, t['actions.delete']));
    const expected = { deleteSession: true, deleteMemories: false, expectedCreatedAt: record.createdAt, expectedUpdatedAt: record.updatedAt };
    expect(app.remote.methods.delete).toHaveBeenCalledExactlyOnceWith(record.id, { ...expected, deleteHome: true });
    const notice = dialog.querySelector('[role=alert]');
    expect(notice?.textContent).toContain(t['delete.reviewHome']);
    expect(notice?.querySelector('code')?.textContent).toBe(details.path);
    expect(notice?.textContent).toContain(t['delete.reviewHomeWarning']);
    expect(app.container.textContent).not.toContain(details.token);
    await click(button(dialog, t[approve ? 'delete.confirmHomeAndDelete' : 'delete.keepHomeAndDelete']));
    expect(app.remote.methods.delete).toHaveBeenCalledTimes(2);
    expect(app.remote.methods.delete).toHaveBeenLastCalledWith(record.id, approve ? { ...expected, deleteHome: true, reviewedHome: details.token }
      : { ...expected, deleteHome: false });
    expect(app.container.querySelector('dialog')).toBeNull();
  });
  it('drops the reviewed path and token when the user cancels and opens a different Bot', async () => {
    const t = en.ui, alpha = bot(), beta = bot({ id: 'beta-bot', name: 'Beta Bot' });
    const app = await mount([alpha, beta]);
    await click(button(app.container, `${t['card.more']} Alpha Bot`));
    await click(button(app.container, t['actions.delete']));
    let dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    const path = '/fixture/alpha-bot/home';
    app.remote.methods.delete.mockResolvedValueOnce({ ok: false, error: new RemoteError('bot/home-removal-review', 'Device changed', { path, token: 'b'.repeat(64) }) });
    await click(field(dialog, t['delete.home']));
    await click(button(dialog, t['actions.delete']));
    expect(dialog.textContent).toContain(path);
    await click(button(dialog, t['actions.cancel']));
    expect(app.container.textContent).not.toContain(path);
    await click(button(app.container, `${t['card.more']} Beta Bot`));
    await click(button(app.container, t['actions.delete']));
    dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    await click(field(dialog, t['delete.home']));
    expect(dialog.textContent).not.toContain(t['delete.confirmHomeAndDelete']);
    await click(button(dialog, t['actions.delete']));
    expect(app.remote.methods.delete).toHaveBeenLastCalledWith(beta.id, { deleteSession: false, deleteHome: true, deleteMemories: false,
      expectedCreatedAt: beta.createdAt, expectedUpdatedAt: beta.updatedAt });
  });
  it.each([
    ['en', undefined], ['en', 'relative-path'], ['en', '/profile/with spaces/.recover-alpha-1'],
    ['zh', '/profile/中文目录/.recover-alpha-2'],
  ] as const)('clears the removed selection on a committed cleanup failure and shows any recovery directory (%s, %s)', async (locale, recoveryPath) => {
    const t = locale === 'en' ? en.ui : zh.ui;
    const app = await mount([bot()], locale); await click(button(app.container, `${t['card.more']} Alpha Bot`)); await click(button(app.container, t['actions.delete']));
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    await click(field(dialog, t['delete.home']));
    await click(field(dialog, t['delete.session']));
    app.remote.methods.delete.mockImplementationOnce(async id => {
      app.remote.data.records = app.remote.data.records.filter(record => record.id !== id);
      return { ok: false, error: new RemoteError('bot/home-cleanup-failed', 'Synthetic owned-home failure',
        { recoveryPath, ...(locale === 'zh' && { sessionCleanupFailed: true }) }) };
    });
    await click(button(dialog, t['actions.delete']));
    expect(app.container.querySelector('dialog')).toBeNull(); expect(app.container.querySelector('[data-bot-detail]')).toBeNull();
    const alert = app.container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(t['delete.homeCleanupFailed']);
    expect(alert?.textContent?.includes(t['delete.sessionCleanupFailed'])).toEqual(locale === 'zh');
    expect(app.container.textContent).not.toContain(t['errors.delete']);
    if (recoveryPath?.startsWith('/')) {
      expect(alert?.textContent).toContain(t['delete.homeRecoveryPath']);
      expect(alert?.querySelector('code')?.textContent).toEqual(recoveryPath);
    } else {
      expect(alert?.textContent).not.toContain(t['delete.homeRecoveryPath']);
      expect(alert?.querySelector('code')).toBeNull();
    }
  });
  it('invalidates a confirmation when a different Bot incarnation arrives under the same ID', async () => {
    const app = await mount([bot()]); await click(button(app.container, `${en.ui['card.more']} Alpha Bot`)); await click(button(app.container, en.ui['actions.delete']));
    app.remote.data.records = app.remote.data.records.map(record => ({ ...record, createdAt: record.createdAt + 1 }));
    await refreshBots(app);
    const dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    expect(button(dialog, en.ui['actions.delete']).disabled).toBe(true);
    expect(dialog.textContent).toContain(en.ui['delete.changed']); expect(app.remote.methods.delete).not.toHaveBeenCalled();
  });
  it('blocks deletion of a known running main until it stops and honors an explicit choice to keep the session', async () => {
    const running = summary(true);
    const app = await mount([bot()], 'en', remote => { remote.data.sessionRows = [running]; }, {}, undefined, false, { ids: [running.id], byId: { [running.id]: running } });
    await click(button(app.container, `${en.ui['card.more']} Alpha Bot`)); await click(button(app.container, en.ui['actions.delete'])); let dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    await click(field(dialog, en.ui['delete.memories']));
    expect(button(dialog, en.ui['actions.delete']).disabled).toBe(true); expect(dialog.textContent).toContain(en.ui['delete.running']);
    await app.setSessions({ ids: [running.id], byId: { [running.id]: summary(false) } });
    dialog = app.container.querySelector('dialog') as HTMLDialogElement;
    expect(button(dialog, en.ui['actions.delete']).disabled).toBe(false);
    await click(button(dialog, en.ui['actions.delete']));
    expect(app.remote.methods.delete).toHaveBeenCalledExactlyOnceWith('alpha-bot', {
      deleteSession: false, deleteHome: false, deleteMemories: true, reviewedMemories: 'b'.repeat(64), expectedCreatedAt: 1, expectedUpdatedAt: 1,
    });
    expect(app.openSession).not.toHaveBeenCalled();
  });
});
