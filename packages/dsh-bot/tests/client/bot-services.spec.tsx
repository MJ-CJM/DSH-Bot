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

it.each(['en', 'zh'] as const)('%s keeps the last Docker check through polling until rechecked or the Bot changes', async language => {
  const { ui: t } = language === 'en' ? en : zh;
  const app = await mountClient([bot({ id: 'alpha', name: 'Alpha' }), bot({ id: 'beta', name: 'Beta' })],
    language, undefined, {}, loadBuiltClient());
  const { container, remote } = app;
  const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  try {
    await openSettings(app, language);
    const absent: ComputerView = { state: 'absent', revision: 0, jobs: [], tools: [] };
    remote.computer.request.mockResolvedValue({ ok: true, value: absent });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    await click(button(container, t['pc.tab']));
    const poll = async () => {
      const count = remote.computer.request.mock.calls.length;
      await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
      expect(remote.computer.request).toHaveBeenCalledTimes(count + 2);
      expect(remote.computer.request).toHaveBeenLastCalledWith(expect.objectContaining({ action: { kind: 'status' } }));
    };
    remote.computer.request.mockResolvedValueOnce({ ok: true, value: { ...absent, platform: 'linux/arm64' } });
    await click(button(container, t['pc.check']));
    expect(container.textContent).toContain(t['pc.available']);
    await poll();
    expect(container.textContent).toContain('linux/arm64');
    remote.computer.request.mockResolvedValueOnce({ ok: true, value: { ...absent, issue: 'computer-docker' } });
    await click(button(container, t['pc.check']));
    expect(container.textContent).not.toContain('linux/arm64');
    await poll();
    expect(container.textContent).toContain(t['pc.dockerUnavailable']);
    remote.computer.request.mockResolvedValueOnce({ ok: true, value: { ...absent, platform: 'linux/amd64' } });
    await click(button(container, t['pc.check']));
    expect(container.textContent).not.toContain(t['pc.dockerUnavailable']);
    expect(container.textContent).toContain('linux/amd64');
    await fill(field(container, t['integrations.bot']), 'beta');
    await vi.waitFor(() => expect(container.textContent).toContain(t['pc.title'].replace('{name}', 'Beta')));
    expect(container.textContent).not.toContain(t['pc.available']);
    expect(container.textContent).not.toContain('linux/amd64');
  } finally {
    await app.dispose();
    vi.useRealTimers();
    visible.mockRestore();
  }
});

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

it.each(['zh', 'en'] as const)('%s guides setup from occupied to offline to explicit binding in the IM panel', async language => {
  const t = (language === 'zh' ? zh : en).ui;
  const app = await mountClient([bot({ id: 'beta', name: 'Beta' })], language, undefined, {}, loadBuiltClient());
  const { ctx, container, remote } = app;
  const platform = t['providers.feishu.name'];
  const render = vi.fn(() => <div data-im-panel="">Native IM settings</div>);
  const release = ctx.provide('dshImClient', { version: 1, render });
  let step = 0;
  const account = { botId: 'second', name: 'Private', fingerprint: 'a'.repeat(64), ready: true, connected: false };
  remote.channels.request.mockImplementation(async ({ action }) => ({
    ok: true,
    value: {
      revision: 0, state: 'off', rules: [], records: [],
      platforms: [{ ...feishuAdapter.info, availability: 'ready' }],
      ...(action.kind !== 'discover' ? {} : {
        hasBoundAccounts: true,
        choices: step === 0 ? [] : [{ ...account, connected: step === 2 }],
      }),
    },
  }));
  try {
    await openSettings(app, language);
    expect(remote.channels.request).not.toHaveBeenCalled();
    await click(button(container, t['channels.tab']));
    expect(remote.channels.request.mock.calls.map(([arg]) => arg.action.kind)).toEqual(['status', 'discover']);
    const setup = requireValue(container.querySelector('[data-channel-setup]'));
    expect(setup.textContent).toContain(t['channels.occupied'].replace('{platform}', platform).replace('{name}', 'Beta'));
    expect(setup.querySelector('[aria-current="step"]')?.textContent).toContain(t['channels.prepare']);
    expect(setup.querySelector('a')?.href).toBe('https://open.feishu.cn/app');
    expect(setup.textContent).toContain('im.message.receive_v1');
    expect(render).not.toHaveBeenCalled();
    await click(button(container, t['channels.configure'].replace('{platform}', platform)));
    expect(render).toHaveBeenCalledExactlyOnceWith({ preferredSectionId: 'feishu' });
    expect(container.querySelector('[data-im-panel]')).toBeTruthy();
    step = 1;
    await click(button(container, t['channels.backCheck']));
    expect(container.querySelector('[data-im-panel]')).toBeNull();
    expect(setup.textContent).toContain(t['channels.offlineHint'].replace('{platform}', platform));
    expect(setup.querySelector('select')?.disabled).toBe(true);
    expect(setup.querySelector('input[type=checkbox]')).toBeNull();
    step = 2;
    await click(button(container, t['channels.discover']));
    expect(setup.querySelector('[aria-current="step"]')?.textContent).toContain(t['channels.connect']);
    expect(field(container, t['channels.account']).value).toBe('second');
    const bind = () => button(container, t['channels.bind'].replace('{name}', 'Beta'));
    expect(bind().disabled).toBe(true);
    await click(field(container, t['providers.feishu.trust']));
    expect(bind().disabled).toBe(false);
    await click(button(container, t['channels.discover']));
    expect(bind().disabled).toBe(true);
    expect(remote.channels.request.mock.calls.every(([arg]) => ['status', 'discover'].includes(arg.action.kind))).toBe(true);
  } finally {
    release();
    await app.dispose();
  }
});

it.each(['zh', 'en'] as const)('%s keeps the computer install policy separate from plugin setup', async language => {
  const t = (language === 'zh' ? zh : en).ui;
  const app = await mountClient([bot({ id: 'alpha', name: 'Alpha' })], language, undefined, {}, loadBuiltClient());
  const { container, remote } = app;
  const candidate = { id: 'c'.repeat(32), kind: 'dm' as const, actor: 'fixture', conversation: 'direct' };
  remote.channels.request.mockImplementation(async () => ({
    ok: true,
    value: {
      revision: 1, state: 'connected', rules: [], records: [], candidate,
      platforms: [{ ...feishuAdapter.info, availability: 'ready' }],
      account: { botId: 'test', connected: true, ready: true },
    },
  }));
  try {
    await openSettings(app, language);
    await click(button(container, t['channels.tab']));
    const pairing = requireValue(container.querySelector('[data-channel-pair]'));
    await click(button(pairing, t['channels.withComputer']));
    await click(requireValue(pairing.querySelector<HTMLElement>('[data-channel-advanced] summary')));
    const setting = field(pairing, t['channels.install']);
    expect(setting).toMatchObject({ type: 'checkbox', checked: true });
    expect(setting.closest('label')?.textContent).not.toContain('{platform}');
    await click(setting);
    await click(button(pairing, t['channels.enable']));
    expect(remote.channels.request).toHaveBeenLastCalledWith(expect.objectContaining({
      action: { kind: 'save', subjectId: candidate.id, policy: expect.objectContaining({ install: false }) },
    }));
  } finally {
    await app.dispose();
  }
});

it.each(['missing', 'incompatible'] as const)('%s adapters guide users to the right plugin without account queries', async availability => {
  const t = en.ui;
  const app = await mountClient([bot({ id: 'alpha', name: 'Alpha' })], 'en', undefined, {}, loadBuiltClient());
  const { container, remote } = app;
  const sample = {
    ...feishuAdapter.info, availability, id: 'sample', name: { en: 'Sample', zh: '示例' },
    setup: { en: 'Use sample settings.', zh: '请打开示例设置。' },
  };
  remote.channels.request.mockImplementation(async () => ({
    ok: true,
    value: {
      revision: 0, state: availability, records: [], rules: [],
      platforms: [{ ...feishuAdapter.info, availability }, sample],
    },
  }));
  try {
    await openSettings(app);
    await click(button(container, t['channels.tab']));
    const panel = requireValue(container.querySelector('[data-bot-channels]'));
    expect(panel.textContent).toContain(t[availability === 'missing' ? 'providers.feishu.install' : 'providers.feishu.upgrade']);
    await fill(requireValue(panel.querySelector<HTMLSelectElement>('[data-channel-platform]')), 'sample');
    const hint = t[availability === 'missing' ? 'channels.installPlugin' : 'channels.upgradePlugin'];
    expect(panel.textContent).toContain(hint.replace('{platform}', 'Sample'));
    expect(panel.textContent).toContain(sample.setup.en);
    expect(panel.textContent).not.toContain('@xmanrui/dsh-im');
    expect(remote.channels.request.mock.calls.map(([input]) => input.action.kind)).toEqual(['status']);
  } finally {
    await app.dispose();
  }
});

it('shows the exact setup path if the IM panel is unavailable, without guessing a channel', async () => {
  const t = zh.ui;
  const app = await mountClient([bot({ id: 'alpha', name: 'Alpha' })], 'zh', undefined, {}, loadBuiltClient());
  const { container, remote } = app;
  const render = vi.fn(() => null);
  const release = app.ctx.provide('dshImClient', { version: 2, render });
  remote.channels.request.mockImplementation(async () => ({
    ok: true,
    value: { revision: 0, state: 'off', rules: [], records: [], choices: [],
      platforms: [{ ...feishuAdapter.info, availability: 'ready' }] },
  }));
  try {
    await openSettings(app, 'zh');
    await click(button(container, t['channels.tab']));
    expect(container.textContent).toContain(t['providers.feishu.setup']);
    expect(container.textContent).toContain(t['channels.empty'].replaceAll('{platform}', t['providers.feishu.name']).replace('{name}', 'Alpha'));
    expect(container.querySelector('[data-channel-configure]')).toBeNull();
    expect(render).not.toHaveBeenCalled();
  } finally {
    release();
    await app.dispose();
  }
});

it('reports failed discovery separately from an empty account list and rechecks duplicate names', async () => {
  const t = en.ui;
  const app = await mountClient([bot({ id: 'alpha', name: 'Alpha' })], 'en', undefined, {}, loadBuiltClient());
  const { container, remote } = app;
  let retry = false;
  remote.channels.request.mockImplementation(async ({ action }) => {
    if (action.kind === 'discover' && !retry) throw Error('No account catalog');
    return { ok: true, value: {
      revision: 0, state: 'off', rules: [], records: [],
      platforms: [{ ...feishuAdapter.info, availability: 'ready' }],
      choices: ['one', 'two'].map((botId, i) => ({
        botId, name: 'Same title', ready: true, connected: true, fingerprint: (i ? 'a' : 'b').repeat(64),
      })),
    } };
  });
  try {
    await openSettings(app);
    await click(button(container, t['channels.tab']));
    const setup = requireValue(container.querySelector('[data-channel-setup]'));
    expect(setup.querySelector('[role="alert"]')?.textContent)
      .toBe(t['channels.lookupFailed'].replace('{platform}', t['providers.feishu.name']));
    expect(container.textContent).not.toContain(t['channels.errorHint']);
    retry = true;
    await click(button(container, t['channels.discover']));
    const select = requireValue(setup.querySelector('select'));
    expect(select.value).toBe('');
    expect(new Set([...select.options].map(option => option.text)).size).toBe(3);
    await fill(select, 'one');
    await click(field(container, t['providers.feishu.trust']));
    expect(button(container, t['channels.bind'].replace('{name}', 'Alpha')).disabled).toBe(false);
    await fill(select, 'two');
    expect(button(container, t['channels.bind'].replace('{name}', 'Alpha')).disabled).toBe(true);
    expect(setup.querySelector('details code')?.textContent).toBe('two');
    expect(remote.channels.request.mock.calls.map(([arg]) => arg.action.kind)).toEqual(['status', 'discover', 'discover']);
  } finally {
    await app.dispose();
  }
});
