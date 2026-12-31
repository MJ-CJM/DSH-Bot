// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { bot, button, click, field, fill, loadBuiltClient, mountClient } from './helpers.js';
import { feishuAdapter } from '../../lib/host/im/feishu.js';
import { requireValue } from './test-required.js';
import { openProfile, openSettings } from './bot-ui-helpers.js';
import en from '../../locale/en.json';
import zh from '../../locale/zh.json';
import { computerDefaults, liveComputerView, type ComputerView } from '../../src/shared/computer.js';

it.each(['en', 'zh'] as const)('%s distinguishes tool installation from verification on a live task', async language => {
  const t = (language === 'en' ? en : zh).ui;
  const app = await mountClient([bot({ id: 'alpha', name: 'Alpha' })], language, undefined, {}, loadBuiltClient());
  const { container, remote } = app;
  const id = 'a'.repeat(32);
  const view = liveComputerView.parse({
    revision: 1, state: 'online', settings: { ...computerDefaults, model: 'fixture' }, tools: [],
    jobs: [{
      id, source: 'owner', prompt: 'compute', state: 'installing', calls: 1, result: '', attempts: [],
      created: 1, updated: 2, expires: 3, image: 'current', platform: 'linux/arm64', inputHash: 'c'.repeat(64),
      installing: [{ kind: 'python', name: 'pytest' }],
    }],
  });
  const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    await openSettings(app, language);
    remote.computer.request.mockImplementation(async () => ({ ok: true, value: structuredClone(view) }));
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await click(button(container, t['pc.tab']));
    const panel = requireValue(container.querySelector('[data-bot-computer]'));
    const advance = () => act(async () => { await vi.advanceTimersByTimeAsync(400); });
    const current = () => [...panel.querySelectorAll('[role="status"]')].map(e => e.textContent);
    // A legacy manager, or a progress event for another job, must not claim a download.
    expect(current()).toContain(t['pc.preparingTools']);
    expect(current()).not.toContain(t['pc.installing']);
    view.toolProgress = { jobId: 'f'.repeat(32), kind: 'verify' };
    await advance();
    expect(current()).toContain(t['pc.preparingTools']);
    view.toolProgress = { jobId: id, kind: 'install' };
    await advance();
    expect(current()).toContain(t['pc.installing']);
    expect(current()).not.toContain(t['pc.verifyingTools']);
    view.toolProgress = { jobId: id, kind: 'verify' };
    await advance();
    expect(current()).toContain(t['pc.verifyingTools']);
    expect(current()).not.toContain(t['pc.installing']);
    expect(panel.textContent).toContain('pytest');
    expect(button(panel, t['opt.stop']).disabled).toBe(false);
    requireValue(view.jobs[0]).state = 'stopped';
    await advance();
    expect(current()).toContain(t['pc.stopped']);
    expect(panel.textContent).not.toContain('pytest');
    expect(current()).not.toContain(t['pc.verifyingTools']);
    const count = remote.computer.request.mock.calls.length;
    await advance();
    expect(remote.computer.request).toHaveBeenCalledTimes(count);
    await act(async () => { await vi.advanceTimersByTimeAsync(2200); });
    expect(remote.computer.request).toHaveBeenCalledTimes(count + 1);
  } finally {
    await app.dispose();
    vi.useRealTimers();
    visible.mockRestore();
  }
});

it.each(['en', 'zh'] as const)(
  '%s the built client is dormant until selected and reads only the selected Bot',
  async (language) => {
    const t = (language === 'en' ? en : zh).ui;
    const app = await mountClient(
      [bot({ id: 'alpha', name: 'Alpha' }), { ...bot({ id: 'beta', name: 'Beta' }), createdAt: 42, updatedAt: 42 }],
      language,
      undefined,
      {},
      loadBuiltClient()
    );
    const { container, remote } = app;
    try {
      await openSettings(app, language);
      expect(remote.computer.request).not.toHaveBeenCalled();
      expect(remote.channels.request).not.toHaveBeenCalled();
      let finish!: (v: { ok: true; value: ComputerView }) => void;
      const late = new Promise<{ ok: true; value: ComputerView }>((resolve) => {
        finish = resolve;
      });
      remote.computer.request.mockImplementationOnce(() => late);
      await click(button(container, t['pc.tab']));
      expect(remote.computer.request).toHaveBeenCalledWith({
        bot: { botId: 'alpha', botCreatedAt: 1 },
        revision: 0,
        action: { kind: 'status' },
      });
      await fill(field(container, t['integrations.bot']), 'beta');
      await vi.waitFor(() => expect(container.textContent).toContain(t['pc.title'].replace('{name}', 'Beta')));
      await act(async () => {
        finish({ ok: true, value: { state: 'unlinked', revision: 1, jobs: [], tools: [] } });
      });
      expect(container.textContent).not.toContain(t['pc.kept']);
      expect(button(container, t['pc.create']).disabled).toBe(false);
      await click(button(container, t['pc.check']));
      expect(remote.computer.request).toHaveBeenLastCalledWith({
        bot: { botId: 'beta', botCreatedAt: 42 },
        revision: 0,
        action: { kind: 'check' },
      });
      await click(button(container, t['channels.tab']));
      expect(remote.channels.request).toHaveBeenCalledTimes(1);
      expect(remote.channels.request).toHaveBeenCalledWith({
        bot: { botId: 'beta', botCreatedAt: 42 },
        revision: 0,
        action: { kind: 'status' },
      });
      expect(container.textContent).toContain(t['channels.missing']);
      expect(container.textContent).not.toContain(t['channels.discover']);
    } finally {
      await app.dispose();
    }
  }
);

it('requires an account choice and the organization declaration before takeover', async () => {
  const { ui: t } = en;
  const app = await mountClient(
    [bot({ id: 'alpha', name: 'Alpha' })],
    'en',
    (remote) => {
      remote.channels.request.mockImplementation(async (input) => ({
        ok: true,
        value: {
          state: 'off',
          platforms: [{ ...feishuAdapter.info, availability: 'ready' }],
          rules: [],
          records: [],
          revision: 3,
          ...(input.action.kind === 'discover'
            ? { choices: [{ botId: 'one', name: 'Only', fingerprint: 'a'.repeat(64), ready: true, connected: true }] }
            : {}),
        },
      }));
    },
    {},
    loadBuiltClient()
  );
  const { container, remote } = app;
  try {
    await openSettings(app);
    await click(button(container, t['channels.tab']));
    await click(button(container, t['channels.discover']));
    expect(field(container, t['channels.account']).value).toBe('one');
    const bind = button(container, t['channels.bind'].replace('{name}', 'Alpha'));
    expect(bind.disabled).toBe(true);
    await click(field(container, t['providers.feishu.trust']));
    await click(bind);
    expect(remote.channels.request).toHaveBeenLastCalledWith({
      bot: { botId: 'alpha', botCreatedAt: 1 },
      revision: 3,
      action: {
        kind: 'bind',
        platform: 'feishu',
        account: 'one',
        fingerprint: 'a'.repeat(64),
        internalOnly: true,
      },
    });
  } finally {
    await app.dispose();
  }
});

it.each(['zh', 'en'] as const)(
  '%s opens both services for this Bot and switches accounts and platforms independently',
  async (language) => {
    const t = (language === 'en' ? en : zh).ui;
    const info = feishuAdapter.info;
    const channels = ['a', 'b'].map((id) => ({
      id: id.repeat(32),
      shortId: id.repeat(6),
      platform: info.id,
      name: info.name,
      account: 'Same name',
      state: 'connected' as const,
    }));
    const profile = { botId: 'beta', botCreatedAt: 42 };
    const sample = {
      ...info,
      id: 'test-chat',
      name: { en: 'Test messaging', zh: '测试消息' },
      availability: 'ready' as const,
    };
    const app = await mountClient(
      [bot({ id: 'alpha', name: 'Alpha' }), { ...bot({ id: 'beta', name: 'Beta' }), createdAt: 42, updatedAt: 42 }],
      language,
      (remote) => {
        remote.channels.request.mockImplementation(async (input) => ({
          ok: true,
          value: {
            state: 'connected',
            revision: 2,
            defaultVersion: 5,
            account: { botId: 'sample', name: 'Same name', ready: true, connected: true },
            channelId: input.channelId ?? channels[0]?.id,
            channels,
            platforms: [{ ...info, availability: 'ready' }, sample],
            rules: [],
            records: [],
          },
        }));
      },
      {},
      loadBuiltClient()
    );
    const { container, remote } = app;
    const select = (selector: string) => requireValue(container.querySelector<HTMLSelectElement>(selector));
    try {
      await openProfile(app, language, 'beta');
      const card = requireValue(container.querySelector('article'));
      const links = card.querySelectorAll<HTMLButtonElement>('[data-bot-services] button');
      expect(links).toHaveLength(2);
      expect(remote.computer.request).not.toHaveBeenCalled();
      await click(requireValue([...links].find((x) => x.textContent?.includes(t['detail.computer']))));
      expect(card.querySelector('[data-bot-computer="beta"]')).toBeTruthy();
      await click(button(card, t['pc.create']));
      expect(remote.computer.request).toHaveBeenLastCalledWith(
        expect.objectContaining({
          bot: profile,
          action: { kind: 'create', settings: expect.objectContaining({ useDesktop: true, install: true }) },
        })
      );
      await click(button(requireValue(card.querySelector('[data-bot-settings]')), t['detail.channels']));
      expect(card.querySelector('[data-bot-channels="beta"]')).toBeTruthy();
      const chooser = select('[data-channel-chooser]');
      expect(new Set([...chooser.options].map((o) => o.text)).size).toBe(2);
      const second = 'b'.repeat(32);
      await fill(chooser, second);
      expect(remote.channels.request).toHaveBeenLastCalledWith({
        bot: profile,
        channelId: second,
        revision: 0,
        action: { kind: 'status' },
      });
      await click(requireValue(card.querySelector<HTMLButtonElement>('[data-channel-add]')));
      const platforms = select('[data-channel-platform]');
      expect(platforms.textContent).toContain(sample.name[language]);
      await fill(platforms, sample.id);
      await click(button(card, t['channels.discover']));
      expect(remote.channels.request).toHaveBeenLastCalledWith({
        bot: profile,
        channelId: second,
        revision: 2,
        defaultVersion: 5,
        action: { kind: 'discover', platform: sample.id },
      });
    } finally {
      await app.dispose();
    }
  }
);
