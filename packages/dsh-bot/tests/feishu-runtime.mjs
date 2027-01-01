// Launch the compiled plugin and an independently installed dsh-im in an
// isolated web profile. No desktop data, tenant, API key or external channel.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { glob } from 'node:fs/promises';
import { zstdDecompressSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, realpath, symlink, writeFile, rename } from 'node:fs/promises';
import { resolve, join, dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { mockProfilePatch } from '../../../scripts/deepening/mock-profile.mjs';
import { openBotsPanel, openStoredSidebarSession } from '../../../scripts/deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../scripts/screenshot-support.ts';
import { computers, prepareLocalDocker } from './fixtures/desktop-computer.mjs';
import { platform } from './fixtures/feishu-platform.mjs';
import { checkChannelTotals, checkCorrection } from './fixtures/channel-computer-audit.mjs';
const root = process.cwd(),
  dev = resolve(root, '.dsh-dev'),
  pkg = resolve(root, 'packages/dsh-bot');
assert.equal(process.env.DSH_HOME, dev);
assert.equal(await realpath(dev), dev);
assert.equal(process.platform, 'darwin', 'This test uses macOS sandbox-exec');
const packageSource = process.env.DSH_BOT_FIXTURE_PACKAGE
  ? await realpath(process.env.DSH_BOT_FIXTURE_PACKAGE)
  : pkg;
assert.ok(packageSource === pkg || packageSource.startsWith(`${dev}/`));
const desktop = process.argv.includes('--desktop');
const journey = process.argv.includes('--journey');
const resume = process.env.DSH_BOT_JOURNEY_RESTORE;
const onboarding = process.argv.includes('--onboarding');
if (onboarding) assert.ok(journey && !desktop && !resume, 'Use --onboarding with a fresh isolated web journey');
const capacity = process.argv.includes('--capacity');
if (capacity) assert.ok(journey && resume, 'Use --capacity when restarting a completed --journey');
const linkedMembers = process.argv.includes('--linked-members');
if (linkedMembers) assert.ok(capacity, 'Use --linked-members with --journey --capacity after restart');
// Older reports marked the UI steps successful before checking the child exit.
// Never use a forcibly closed profile to prove an ordinary restart.
const cleanExit = exit => exit?.code === 0 && exit.signal === null;
if (resume) {
  assert.ok(journey);
  assert.equal(await realpath(resume), resume);
  assert.equal(dirname(resume), dev);
  assert.match(resume.slice(dev.length + 1), /^work-review-journey-[a-zA-Z0-9]+$/);
  const prior = JSON.parse(await readFile(join(resume, 'report.json'), 'utf8'));
  assert.ok(prior.success && prior.checks.includes('journey-ready-for-restart'));
  assert.ok(cleanExit(prior.hostExit), 'Restart requires a cleanly stopped fixture host');
  assert.equal(prior.host, desktop ? 'desktop' : 'web');
}
const legacy = process.argv.includes('--legacy');
const multi = process.argv.includes('--multi');
const englishFlow = process.argv.includes('--english');
if (englishFlow) assert.ok(!desktop && (multi || journey));
if (multi) assert.ok(!legacy && !process.env.DSH_BOT_REOPEN_FIXTURE);
const reopen = process.env.DSH_BOT_REOPEN_FIXTURE;
if (legacy || reopen) {
  assert.ok(!desktop && !(legacy && reopen));
  if (legacy) assert.notEqual(packageSource, pkg);
  if (reopen) {
    assert.equal(await realpath(reopen), reopen);
    assert.equal(dirname(reopen), dev);
    assert.match(reopen.slice(dev.length + 1), /^fs-[a-zA-Z0-9]+$/);
    const seed = JSON.parse(await readFile(join(reopen, 'report.json'), 'utf8'));
    assert.ok(seed.success && seed.checks.includes('prior-read-only-sessions'));
    assert.ok(cleanExit(seed.hostExit), 'Upgrade requires a cleanly stopped fixture host');
  }
}
const exitAfterReceipt = desktop && process.argv.includes('--exit');
const exerciseDocker = desktop && (process.argv.includes('--computer') || exitAfterReceipt);
const relay = exerciseDocker && !exitAfterReceipt && process.argv.includes('--relay');
const localTurn = process.argv.includes('--local-turn');
if (localTurn) assert.ok(!legacy && !reopen && !multi && (!exerciseDocker || relay));
const computerQuestions = localTurn && exerciseDocker;
let pcResult;
if (journey) assert.ok(!legacy && !reopen && !multi && !localTurn && !exerciseDocker);
const dir = resume || reopen || (await mkdtemp(join(dev, journey ? 'work-review-journey-' : desktop ? 'client-' : 'fs-'))),
  name = desktop ? 'desktop' : `fs-${randomUUID().slice(0, 8)}`;
// A profile name alone does not isolate the memory owner or the Bots workspace.
// Reuse a home only when we explicitly restart this exact scenario.
const sandboxHome = join(dir, 'home');
if (resume || reopen) assert.equal(await realpath(sandboxHome), sandboxHome);
const profile = join(sandboxHome, 'profiles', name),
  modules = join(profile, 'node_modules'),
  installed = join(modules, 'dsh-botgroup');
const imVersion = process.env.DSH_BOT_TEST_IM_VERSION ?? '5.16.1';
assert.ok(['5.16.1', '5.16.2'].includes(imVersion));
const im = exitAfterReceipt
  ? undefined
  : await realpath(join(dev, imVersion === '5.16.1' ? 'im' : 'im-new', 'fixture/node_modules/@xmanrui/dsh-im'));
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
if (im) {
  assert.ok(im.startsWith(`${dev}/`));
  assert.equal((await json(join(im, 'package.json'))).version, imVersion);
}
console.log(dir);
await mkdir(dirname(profile), { recursive: true });
await mkdir(profile);
for (const part of [
  'private',
  'tmp',
  'agents',
  'state',
  'sessions',
  'storage',
  'bots',
  installed,
  join(modules, '@xmanrui'),
])
  await mkdir(resolve(dir, part), { recursive: true });
for (const asset of ['lib', 'package.json', 'icon.svg', 'locale', 'cordis.patch.yml', 'assets'])
  await cp(join(packageSource, asset), join(installed, asset), { recursive: true });
for (const dep of Object.keys((await json(join(pkg, 'package.json'))).dependencies)) {
  const dest = join(modules, dep);
  await mkdir(dirname(dest), { recursive: true });
  await symlink(await realpath(join(pkg, 'node_modules', dep)), dest);
}
if (im) await symlink(im, join(modules, '@xmanrui/dsh-im'));
const profileMeta = {
  name: `dsh-profile-${name}`,
  private: true,
  dependencies: { 'dsh-botgroup': `file:${installed}`, ...(im ? { '@xmanrui/dsh-im': `file:${im}` } : {}) },
  dsh: {
    profile: {
      bundles: [
        '@deepseek-ai/dsh-base',
        '@deepseek-ai/dsh-web-app',
        ...(desktop ? ['@deepseek-ai/dsh-desktop-host'] : []),
        ...(im ? ['@xmanrui/dsh-im'] : []),
        'dsh-botgroup',
      ],
    },
  },
};
await writeFile(join(profile, 'package.json'), JSON.stringify(profileMeta));
await writeFile(join(profile, 'cordis.yml'), '[]\n');
// Resolve this probe outside the development package. Otherwise DSH can
// discover a second copy of its renderer via the probe's parent manifest.
const probe = join(profile, 'fixture');
await mkdir(join(probe, 'node_modules/@deepseek-ai'), { recursive: true });
await writeFile(
  join(probe, 'package.json'),
  JSON.stringify({ name: 'dsh-local-fixture', type: 'module', private: true })
);
for (const dep of ['@deepseek-ai/dsh-llm', '@deepseek-ai/dsh-client-connection']) {
  await symlink(await realpath(join(pkg, 'node_modules', dep)), join(probe, 'node_modules', dep));
}
await cp(join(pkg, 'tests/feishu-local-profile.mjs'), join(probe, 'probe.mjs'));
if (journey) {
  await cp(join(pkg, 'tests/fixtures/channel-group-profile.mjs'), join(probe, 'channel-group-profile.mjs'));
  const cli = join(dir, 'node_modules/@openai/codex');
  if (!resume) {
    await mkdir(join(cli, 'bin'), { recursive: true });
    await writeFile(join(cli, 'package.json'), JSON.stringify({
      type: 'module', version: '0.153.4', bin: { codex: 'bin/codex.js' },
    }), { flag: 'wx' });
    await cp(join(pkg, 'tests/bot-work-review-codex.mjs'), join(cli, 'bin/codex.js'));
  }
}
const patch = mockProfilePatch(dir, join(probe, 'probe.mjs'), { outputDir: dir }, [
  '- id: ui-cua',
  '  disabled: true',
  ...(im
    ? ['- id: xmanrui-dsh-im', '  config:', `    dshHome: ${JSON.stringify(join(dir, 'mock-home'))}`]
    : []),
]);
await writeFile(
  join(profile, 'cordis.patch.yml'),
  journey
    ? patch.replace('    seedExamples: false', '    seedExamples: false\n    externalDispatch:\n      enabled: true')
    : exitAfterReceipt
    ? patch.replace(
        '    seedExamples: false',
        '    seedExamples: false\n    botComputer:\n      startDelayMs: 5000'
      )
    : patch
);
const compareReactions = process.argv.includes('--compare-reactions');
if (compareReactions) assert.ok(!legacy && !reopen && !desktop && !multi);
const helpId = compareReactions ? `om_${randomUUID().replaceAll('-', '')}` : undefined;
let reactionComparison;
const local = await platform({ helpId }),
  env = {
    PATH: process.env.PATH,
    HOME: join(dir, 'private'),
    CFFIXED_USER_HOME: join(dir, 'private'),
    TMPDIR: join(dir, 'tmp'),
    DSH_AGENTS_HOME: join(dir, 'agents'),
    USER: 'synthetic',
    SHELL: '/bin/zsh',
    DSH_HOME: sandboxHome,
    XDG_STATE_HOME: join(dir, 'state'),
    DSH_TELEMETRY_DISABLED: '1',
    LANG: 'en_US.UTF-8',
    FS_DATA: join(dir, 'bots'),
    DP_MOCK_PORT: String(local.port),
    DP_NETWORK_RECEIPT: join(dir, 'denials.jsonl'),
    DSH_IM_FAKE_ONLY: '1',
    FS_JOURNEY: journey ? (resume ? 'resume' : 'create') : '',
    FS_ONBOARDING: onboarding ? '1' : '',
    FS_MIGRATION: legacy ? 'legacy' : reopen ? 'reopen' : '',
    FS_LOCAL_TURN: computerQuestions ? 'computer' : localTurn ? '1' : '',
    ...(process.env.DSH_BOT_DSH_BIN ? { DSH_BOT_DSH_BIN: process.env.DSH_BOT_DSH_BIN } : {}),
  };
if (exerciseDocker) await prepareLocalDocker(env);
const binary = '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness';
const userData = join(dir, 'userData');
await mkdir(userData, { recursive: true });
const permissions =
  '(version 1)(allow default)(deny network-outbound (remote ip "*:*"))(allow network-outbound (remote ip "localhost:*"))' +
  '(deny file-write* (subpath ' +
  JSON.stringify(join(process.env.HOME, '.dsh')) +
  '))';
const args = desktop
  ? [
      binary,
      `--user-data-dir=${userData}`,
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--disable-background-networking',
      '--disable-component-update',
      '--no-first-run',
      '--disable-sync',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ]
  : [resolve(root, 'scripts/dsh'), '--profile', name, '--no-open', '--host', '127.0.0.1', '--port', '0'];
// Desktop has a native renderer sandbox, which cannot be nested inside
// sandbox-exec. Keep that sandbox and restrict transport in the fixture Host.
const child = spawn(
  desktop ? binary : '/usr/bin/sandbox-exec',
  desktop ? args.slice(1) : ['-p', permissions, ...args],
  { env, stdio: ['ignore', 'pipe', 'pipe'] }
);
let logs = '',
  running = true;
for (const stream of [child.stdout, child.stderr]) stream.on('data', (b) => (logs += b));
const exited = new Promise((resolve) =>
  child.once('close', (code, signal) => {
    running = false;
    resolve({ code, signal });
  })
);
const coldBuild = exerciseDocker ? 1_200_000 : 0;
const timeout = setTimeout(() => child.kill('SIGKILL'), 270000 + coldBuild);
const wait = async (what, condition, ms = 13500) => {
  const t = Date.now() + ms;
  while (running && Date.now() < t && !logs.includes('FS_FIXTURE_FAILED')) {
    const result = await condition();
    if (result) return result;
    await delay(50);
  }
  throw Error(`Waiting for ${what}`);
};
const checks = [],
  issues = [],
  screens = [];
const snapshot = async (key, page, clip) => {
  const name = `${englishFlow ? key.replace(/^zh-/, 'en-') : key}.png`;
  await page.screenshot({ path: join(dir, name), animations: 'disabled', scale: 'css', clip });
  screens.push(name);
};
let browser,
  page,
  success = false;
const url = () => logs.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\?token=[^\s]+)/)?.[1];
async function showBots(page) {
  const nav = page.getByRole('navigation');
  const pinned = nav.getByRole('button', { name: 'Bots', exact: true });
  // A clean desktop profile can put an unpinned plugin under More.
  // The workspace of the same name is not the management page.
  if (desktop && !(await pinned.isVisible())) {
    const more = nav.getByRole('button', { name: /^(更多|More)$/ }).first();
    await pinned.or(more).first().waitFor({ timeout: 20000 });
    if (!(await pinned.isVisible())) {
      await more.click();
      const choice = page
        .getByRole('menuitem', { name: /^Bots(?:\s|$)/ })
        .or(page.getByRole('menu').getByText('Bots', { exact: true }))
        .or(page.getByRole('dialog').getByText('Bots', { exact: true }));
      await pinned.or(choice).first().waitFor({ timeout: 12500 });
      if (await choice.first().isVisible()) {
        await choice.first().click();
        await page.locator('[data-bots-page]:visible').waitFor({ timeout: 12000 });
        return;
      }
      await page.keyboard.press('Escape');
    }
  }
  await openBotsPanel(page, 'Bots', () => {});
}

async function open(language = 'en', theme = 'light', width = 1260) {
  const ctx = desktop
    ? browser.contexts()[0]
    : await browser.newContext({
        viewport: { width, height: 930 },
        colorScheme: theme,
        locale: language === 'zh' ? 'zh-CN' : 'en-US',
      });
  page = desktop
    ? await wait('native window', () =>
        ctx
          .pages()
          .find((p) => p.url().startsWith('dsh-app://app/') || p.url().startsWith('http://127.0.0.1:'))
      )
    : await ctx.newPage();
  page.setDefaultTimeout(8500);
  page.on('pageerror', (err) => issues.push(err.message.slice(0, 160)));
  if (!desktop)
    await page.route('**/*', (r) =>
      new URL(r.request().url()).origin === new URL(url()).origin ? r.continue() : r.abort()
    );
  await installOverlayHandler(page, () => {});
  if (!desktop) await page.goto(url());
  else await page.getByRole('navigation').first().waitFor({ timeout: 20000 });
  await dismissFirstRunOverlays(page, () => {}, 'bot-feishu');
  await showBots(page);
  if (desktop) {
    language = (await page.getByRole('button', { name: '高级设置', exact: true }).count()) ? 'zh' : 'en';
    theme = await page.evaluate(() => (matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light'));
    width = await page.evaluate(() => innerWidth);
  }
  const main = page.locator('[data-bots-page]'),
    t = (await json(join(installed, 'locale', `${language}.json`))).ui;
  if (legacy)
    for (const [k, v] of Object.entries(t)) if (k.startsWith('fs.')) t[`channels.${k.slice(3)}`] = v;
  const button = (key) => main.getByRole('button', { name: t[key], exact: true });
  const click = (key) => button(key).click(),
    tab = (key) =>
      legacy
        ? main.getByRole('tab', { name: t[key], exact: true }).click()
        : main
            .locator('[data-bot-settings]')
            .getByRole('button', {
              name: t[key === 'pc.tab' ? 'detail.computer' : 'detail.channels'],
              exact: true,
            })
            .click();
  const text = (key) => main.getByText(t[key], { exact: true });
  const settings = async () => {
    if (await main.locator('[data-bot-settings]:visible').isVisible()) return;
    await click('navigation.myBots');
    await main.locator('[data-directory-id="alpha"] [data-directory-settings]').click();
    await main.locator('[data-bot-settings="profile"]').waitFor();
  };
  if (journey) return { ctx, main, t, click, tab, button, text, language, theme };
  if (legacy) {
    await click('chat.settings');
    await main.getByRole('combobox', { name: t['integrations.bot'], exact: true }).selectOption('alpha');
  } else await settings();
  if (reopen) {
    await tab('channels.tab');
    await button('channels.openTranscript').waitFor();
    return { ctx, main, t, click, tab, button, text, settings };
  }
  await tab('pc.tab');
  await text('pc.absent').waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await snapshot(`${language}-${theme}-computer`, page);
  await tab('channels.tab');
  await text(im ? 'channels.off' : 'channels.missing').waitFor();
  await snapshot(`${language}-${theme}-feishu`, page);
  checks.push(`${(desktop ? 'desktop-' : 'web-') + language}-${theme}-${width}`);
  return { ctx, main, t, click, tab, button, text, settings };
}
async function reopenFromWorkspace() {
  const bindings = Object.values(
    (await json(join(dir, 'storage/dsh_bot_main_session.json'))).tables.bindings
  );
  assert.equal(bindings.length, 1);
  const mainId = bindings[0].sessionId;
  const rows = page.getByRole('treeitem');
  const sidebar = page
    .getByRole('button', {
      name: /^(展开侧边栏|显示侧边栏|打开侧边栏|Expand sidebar|Show sidebar|Open sidebar)$/i,
    })
    .first();
  if (!(await rows.first().isVisible()) && (await sidebar.isVisible())) await sidebar.click();
  if (!(await rows.first().isVisible())) {
    console.log(
      'sidebar controls',
      await page
        .locator('button:visible')
        .evaluateAll((ns) => ns.slice(0, 9).map((n) => [n.getAttribute('aria-label'), n.title]))
    );
  }
  const { workspaces, environments } = (await json(join(dir, 'storage/workspace.json'))).tables;
  // Expand the actual owner even if DSH restored a collapsed workspace.
  const owner = await openStoredSidebarSession(page, mainId, workspaces);
  const active = page.locator(`[data-row-key="session:${mainId}"][aria-selected="true"]`);
  await wait('native main has Bot title', async () => (await active.innerText()).includes('小测'));
  assert.doesNotMatch(await active.innerText(), /新会话|New session/i);
  if (!legacy && environments) {
    assert.equal(owner.title, 'Bots');
    const parent = environments[owner.defaultEnvironmentId].resources[0].path;
    assert.equal(parent, await realpath(join(sandboxHome, 'dsh-bot', 'bots')));
    assert.ok(!Object.values(workspaces).some((row) =>
      environments[row.defaultEnvironmentId].resources[0].path === join(parent, 'alpha', 'home')
    ));
    const folders = page.locator('[data-row-key^="workspace:"]');
    assert.equal(await folders.filter({ has: page.getByText('小测', { exact: true }) }).count(), 0);
    checks.push('feishu-main-directly-under-bots-without-private-folder');
  }
  const restored = page.locator('[data-channel-exchange]');
  await restored.first().waitFor();
  await snapshot('zh-channel-workspace', page);
  checks.push('switch-away-and-open-titled-nonblank-native-main-by-id');
}
async function admin(method, payload) {
  const res = await page.evaluate(
    async (body) => {
      const response = await fetch('/api/dsh-im/feishu', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) return { http: response.status };
      const reply = await response.json();
      return { ok: reply.result?.ok, code: reply.result?.error?.code };
    },
    { type: 'client-request', method: 'dsh-im/feishu', rpcId: randomUUID(), payload: { method, payload } }
  );
  assert.ok(res.ok, JSON.stringify(res));
}
try {
  await wait(
    'real host, both owner RPCs and guest rejections',
    () => logs.includes('FS_FIXTURE_READY') && (desktop || url()),
    30000
  );
  checks.push('Host-ready');
  process.env.TMPDIR = env.TMPDIR;
  if (desktop) {
    const port = await wait('test instance port', async () =>
      Number((await readFile(join(userData, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n')[0])
    );
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 12000 });
  } else
    browser = await chromium.launch({
      executablePath:
        process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true,
      chromiumSandbox: true,
      env,
      args: [
        '--disable-background-networking',
        '--disable-component-update',
        '--no-first-run',
        '--disable-sync',
      ],
    });
  if (!desktop && !reopen && !englishFlow && !journey) {
    const english = await open();
    await english.ctx.close();
  }
  const view = englishFlow ? await open() : await open('zh', 'dark', journey ? 1360 : 980);
  const { main, t, click, button, text, tab, settings } = view;
  if (journey) {
    const { runChannelGroupJourney } = await import('./fixtures/channel-group-browser.mjs');
    await runChannelGroupJourney({
      ...view, dir, page, wait, checks, showBots, admin, local, resume, desktop, snapshot, capacity, linkedMembers, onboarding,
    });
    assert.deepEqual(issues, []);
    assert.deepEqual(local.errors, []);
    success = true;
  } else if (reopen) {
    await button('channels.openTranscript').click();
    const rows = page.locator('[data-channel-exchange]');
    await wait('retained turns restored to the original main', async () => (await rows.count()) === 4);
    assert.equal(await page.locator('[data-channel-scope="dm"]').count(), 3);
    assert.equal(await page.locator('[data-channel-scope="topic"]').count(), 1);
    await rows
      .nth(1)
      .getByText(/T1 已完成.*登录成功/s)
      .waitFor();
    await snapshot('zh-feishu-restored', page);
    await showBots(page);
    await reopenFromWorkspace();
    assert.equal(local.replies.length, 0);
    assert.equal(local.errors.length, 0);
    checks.push('reopen-four-exchanges-no-sends');
    success = true;
  } else {
    assert.equal(local.routes.length, 0);
    if (exerciseDocker) {
      await tab('pc.tab');
      await click('pc.check');
      await main.getByText(t['pc.available'], { exact: false }).waitFor({ timeout: 18000 });
      await main.getByText(t['pc.settings'], { exact: true }).click();
      assert.ok(await main.getByLabel(t['pc.desktop'], { exact: true }).isChecked());
      if (!relay) {
        await main.getByLabel(t['pc.desktop'], { exact: true }).uncheck();
        await main
          .getByRole('textbox', { name: t['pc.endpoint'], exact: true })
          .fill(`http://127.0.0.1:${local.port}/v1/chat/completions`);
        await main.getByRole('textbox', { name: t['pc.model'], exact: true }).fill('computer-fixture');
      }
      await click('pc.create');
      await text('pc.online').waitFor({ timeout: 40000 + coldBuild });
      const base = main.locator('[data-computer-base-tools]');
      await base.locator('summary').click();
      for (const name of ['git', 'rg', 'jq', 'sqlite3', 'python3', 'node', 'g++', 'cmake', 'shellcheck']) {
        assert.ok((await base.innerText()).includes(name));
      }
      await base.scrollIntoViewIfNeeded();
      await snapshot('desktop-base-commands', page);
      await base.locator('summary').click();
      checks.push('base-tools-visible-before-first-job');
      await snapshot('desktop-computer-online', page);
      await tab('channels.tab');
      checks.push('desktop-computer-online');
      const [manager] = await computers(dir);
      await manager.verifyManagerDirectory();
      checks.push('manager-cwd-owned-by-computer-outside-plugin-installation');
    }
    if (exitAfterReceipt) {
      const { hostPid, owner } = JSON.parse(
        (await readFile(join(dir, 'local.jsonl'), 'utf8')).split('\n')[0]
      );
      assert.equal(owner[1].state, 'missing');
      await tab('pc.tab');
      const [pc] = await computers(dir);
      const prompt = '桌面退出后检查 CSV 空行';
      await main.getByRole('textbox', { name: t['pc.goal'], exact: true }).fill(prompt);
      await click('pc.submit');
      await main.getByText(prompt, { exact: true }).first().waitFor();
      const [job] = (await pc.snapshot()).jobs;
      assert.equal(job.prompt, prompt);
      assert.equal(job.state, 'queued');
      assert.equal(pc.runners(), '');
      const acceptedAt = Date.now();
      assert.equal(local.modelCalls.length, 0);
      child.kill('SIGTERM');
      await exited;
      const desktopExitedAt = Date.now();
      const isAlive = () => {
        try {
          process.kill(hostPid, 0);
          return true;
        } catch (error) {
          if (error.code === 'ESRCH') return false;
          throw error;
        }
      };
      for (let i = 0; i < 100 && isAlive(); i++) await delay(30);
      assert.equal(isAlive(), false);
      const hostExitedAt = Date.now();
      assert.equal(local.modelCalls.length, 0);
      let view;
      while (Date.now() - acceptedAt < 150000) {
        view = await pc.snapshot();
        if (['completed', 'failed', 'stopped', 'uncertain'].includes(view.jobs[0].state)) break;
        await delay(250);
      }
      const first = view.jobs[0];
      assert.equal(first.state, 'completed', JSON.stringify(first));
      assert.equal(first.source, 'owner');
      assert.equal(local.modelCalls.length, 2);
      assert.ok(local.modelCalls[0].time > hostExitedAt);
      assert.deepEqual(
        first.attempts.map((a) => [a.code, a.stdout.trim()]),
        [
          [1, '3'],
          [0, '2'],
        ]
      );
      assert.notEqual(first.attempts[0].container, first.attempts[1].container);
      assert.ok(view.tools[0].installed > hostExitedAt);
      assert.match(view.tools[0].versions, /pytest==8.3.5/);
      const proof = (await pc.request({ kind: 'file', id: first.id, attempt: 2, name: 'tests.txt' })).file;
      assert.match(Buffer.from(proof.base64, 'base64').toString(), /3 passed/);
      pcResult = {
        acceptedAt,
        desktopExitedAt,
        hostExitedAt,
        graceMs: 5000,
        image: view.image,
        platform: view.platform,
        first,
        tools: view.tools,
        testHash: proof.hash,
      };
      checks.push(
        'desktop-without-im',
        'accepted-before-host-exit',
        'first-model-after-desktop-and-host-exit',
        'independent-install-fail-retry'
      );
      success = true;
    } else {
      await admin('bot.bind-credentials', {
        domain: 'feishu',
        appId: local.appId,
        appSecret: 'local-fixture-only',
      });
      await wait('SDK websocket', () => local.connected);
      await delay(400);
      if (helpId) {
        // Standalone /help never needs a model. Finish it before switching
        // the same loopback account to the application's exclusive consumer.
        local.send('/help', { messageId: helpId });
        await wait('standalone reaction lifecycle', () =>
          local.helpReplies.length === 1 && local.reactions.some((entry) => entry.action === 'DONE')
        );
        assert.deepEqual(local.reactions.map((entry) => entry.action), ['OnIt', 'DELETE', 'DONE']);
        assert.ok(local.reactions.every((entry) => entry.messageId === helpId));
      }
      const routesBeforeBinding = local.routes.length;
      await click('channels.discover');
      const choice = main.getByRole('combobox', { name: t['channels.account'], exact: true });
      await choice.waitFor();
      if (legacy) await choice.selectOption({ index: 1 });
      else assert.notEqual(await choice.inputValue(), '');
      await main.getByLabel(t[legacy ? 'channels.trust' : 'providers.feishu.trust']).check();
      await main.getByRole('button', { name: t['channels.bind'].replace('{name}', '小测') }).click();
      await text('channels.connected').waitFor();
      checks.push('exclusive-consumer');
      async function pair(group, other = false) {
        if (group && !legacy) await main.locator('[data-channel-pair] > summary').click();
        await click('channels.pair');
        const code = main.locator('code:visible').filter({ hasText: 'DSH-' });
        await code.waitFor();
        local.send(await code.innerText(), { group, other });
        await click(exerciseDocker && group ? 'channels.withComputer' : 'channels.delegate');
        await click('channels.enable');
        await button('channels.enable').waitFor({ state: 'hidden' });
        if (legacy) await button('channels.pair').waitFor();
        else await main.locator('[data-channel-sync]').waitFor();
        await delay(240);
      }
      await pair(false);
      const sync = main.locator('[data-channel-sync]');
      if (!legacy) {
        assert.equal(await sync.inputValue(), '');
        await sync.selectOption({ index: 1 });
        await wait('persist automatic DM', async () => !!(await sync.inputValue()));
        checks.push('Bot-settings-auto-select-only-account-pair-sync');
      }
      assert.equal(local.replies.length, 0);
      const ask = local.send('你好');
      await wait('direct answer', () => local.replies.length === 1);
      assert.equal(local.replies[0].id, ask);
      const assignment = local.send('请整理回归清单');
      await wait('ack and task', () => local.replies.length === 3);
      assert.ok(local.replies.slice(1).every((r) => r.id === assignment));
      assert.match(local.replies[1].text, /已接下 T1/);
      assert.match(local.replies[2].text, /退出后不可访问/);
      local.send('请整理回归清单', { messageId: assignment });
      local.send('进度呢');
      await wait('status', () => local.replies.length === 4);
      assert.match(local.replies[3].text, /T1 已完成/);
      checks.push('DM-chat-automatic-task-dedup-progress');
      await pair(true);
      local.send('未点名', { group: true, mention: false });
      const group = local.send('请整理回归清单', { group: true, thread: 'omt_topic' });
      await wait('group task', () => local.replies.length === 6);
      assert.ok(local.replies.slice(4).every((r) => r.id === group && r.thread));
      assert.match(local.replies[5].text, /已生成/);
      assert.doesNotMatch(local.replies[5].text, /退出后不可访问/);
      checks.push('group-mention-topic-summary');
      if (helpId) {
        const routes = local.routes.slice(routesBeforeBinding);
        reactionComparison = {
          standalone: local.reactions.filter((entry) => entry.messageId === helpId).map((entry) => entry.action),
          standaloneSent: local.helpReplies.length,
          exclusiveReactions: local.reactions.filter((entry) => entry.messageId !== helpId).map((entry) => entry.action),
          exclusiveReactionEndpoints: routes.filter((route) => route.includes('/reactions')).length,
          exclusiveReplyCount: local.replies.length,
          checkedRoutes: routes.filter((route) => route.startsWith('GET /open-apis/im/v1/messages/')).length,
        };
        // Report actual behavior. A future checked-reaction interface is
        // allowed to improve on today's text-only consumer.
        assert.equal(reactionComparison.checkedRoutes, reactionComparison.exclusiveReplyCount);
        checks.push('standalone-and-exclusive-reaction-comparison');
      }
      if (exerciseDocker) {
        const [pc] = await computers(dir);
        const room = { group: true, thread: 'omt_topic' };
        const task = '用你的电脑验证 CSV 的两行非空样本';
        const id = local.send(task, room);
        await wait('computer acknowledgment', () => local.replies.length === 7);
        await wait('verified result', () => local.replies.length === 8, 155000);
        assert.ok(local.replies.slice(-2).every((r) => r.id === id && r.thread));
        assert.match(local.replies[7].text, /T3 已完成，电脑验证通过/);
        const view = await pc.snapshot(),
          first = view.jobs[0];
        checkCorrection(first, local.modelCalls, task, relay);
        checks.push(relay ? 'truncated-draft-discarded-one-billed-regeneration' : 'direct-model-two-calls-with-failure-feedback');
        const negative = (await pc.request({ kind: 'file', id: first.id, attempt: 1, name: 'tests.txt' }))
          .file;
        assert.match(Buffer.from(negative.base64, 'base64').toString(), /1 failed, 2 passed/);
        assert.match(view.tools[0].versions, /pytest==8.3.5/);
        const file = (await pc.request({ kind: 'file', id: first.id, attempt: 2, name: 'tests.txt' })).file;
        assert.match(Buffer.from(file.base64, 'base64').toString(), /3 passed/);
        pcResult = {
          image: view.image,
          platform: view.platform,
          first,
          tools: view.tools,
          testHash: file.hash,
        };
        checks.push('feishu-real-docker-install-fail-retry');
        local.send('用你的电脑做停止演练', room);
        await wait('T4 starts', () => local.replies.length === 9 && pc.runners());
        local.send('停止 T4', room);
        await wait('T4 stopped', () => local.replies.length === 10);
        assert.match(local.replies[9].text, /T4 已停止/);
        assert.equal(pc.runners(), '');
        assert.equal((await pc.snapshot()).jobs[0].state, 'stopped');
        pcResult.stopped = true;
        checks.push('feishu-cancel-running-container');
        await tab('pc.tab');
        await main.getByText(t['pc.completed'], { exact: true }).waitFor();
        await main.getByText(t['pc.work'], { exact: true }).scrollIntoViewIfNeeded();
        await snapshot('desktop-computer-jobs', page);
        if (!computerQuestions) {
          await main.getByText(t['pc.manage'], { exact: true }).click();
          await click('pc.shutdown');
          await text('pc.offline').waitFor();
        }
        await tab('channels.tab');
      }
      if (exerciseDocker) {
        await main.locator('[data-channel-inbox] > summary').click();
        const stopped = main
          .locator('div')
          .filter({ has: page.locator('strong').filter({ hasText: /^T4 / }) })
          .filter({ has: page.locator('summary').filter({ hasText: '用你的电脑做停止演练' }) })
          .last();
        await stopped.getByText(/2 次调用.*使用 Bot 的电脑/).waitFor();
        checks.push('cancel-reconciled-billed-calls');
      }
      if (legacy) {
        await wait(
          'all markers in prior version',
          async () => (await main.getByRole('button', { name: t['channels.openTranscript'] }).count()) === 4
        );
        checks.push('prior-read-only-sessions');
        success = true;
      } else {
        await main.locator('[data-channel-sync]').scrollIntoViewIfNeeded();
        await snapshot('zh-feishu-bound', page);
        const navigateSettings = async (hasDefault = true) => {
          await showBots(page);
          await settings();
          await tab('channels.tab');
          await text('channels.connected').waitFor();
          await wait('restored DM', async () => !!(await sync.inputValue()) === hasDefault);
        };
        await button('channels.openTranscript').waitFor();
        await main.locator('[data-bot-back]').click();
        await click('chat.recent');
        const recent = main.locator('[data-directory-kind="bot"][data-directory-id="alpha"]');
        await recent.waitFor();
        assert.equal(await recent.count(), 1);
        assert.equal(await main.locator('[data-directory-kind="feishu"]').count(), 0);
        await snapshot('zh-feishu-recent', page);
        await recent.locator('[data-directory-open]').first().click();
        checks.push('one-entry-in-recent');
        const exchanges = page.locator('[data-channel-exchange]');
        const composer = page.locator('[data-channel-composer]');
        const currentOption = page.locator('[data-channel-destination]');
        const choices = page.locator('[data-channel-choice]');
        const menu = page.getByRole('menu').filter({ has: choices });
        const choose = (kind) => page.locator(`[data-channel-choice="${kind}"]`);
        const destinations = async () => {
          assert.equal(await currentOption.count(), 1);
          await currentOption.click();
          await menu.waitFor();
          await wait('menu inside viewport', () =>
            menu.evaluate((e) => {
              const rect = e.getBoundingClientRect();
              return (
                rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight
              );
            })
          );
          assert.equal(await menu.evaluate((e) => e.scrollWidth > e.clientWidth + 1), false);
        };
        const direct = page.locator('[data-channel-scope="dm"]');
        const topics = page.locator('[data-channel-scope="topic"]');
        const expected = exerciseDocker ? 7 : 4;
        await wait('main contains all exchanges', async () => (await exchanges.count()) === expected);
        assert.equal(await direct.count(), 3);
        assert.equal(await topics.count(), expected - 3);
        assert.equal(await page.locator('[data-channel-transcript]').count(), 0);
        await direct.first().getByText('你好，已收到。', { exact: true }).waitFor();
        await direct
          .nth(1)
          .getByText(/已接下 T1/)
          .waitFor();
        await direct
          .nth(1)
          .getByText(/退出后不可访问/)
          .waitFor();
        await direct
          .nth(2)
          .getByText(/T1 已完成.*登录成功/s)
          .waitFor();
        await topics
          .first()
          .getByText(/T2 已完成.*已生成/s)
          .waitFor();
        assert.doesNotMatch((await topics.allInnerTexts()).join(' '), /你好，已收到|退出后不可访问|未点名/);
        await page.locator('[data-channel-composer="dm"]').waitFor();
        await snapshot('zh-feishu-main', page);
        assert.ok((await currentOption.innerText()).includes(t['channels.destination']));
        assert.equal(await composer.locator('[data-channel-send]').innerText(), t['channels.sendTo.dm']);
        await destinations();
        assert.equal(await choices.count(), 3);
        assert.equal(await choose('dm').getAttribute('aria-current'), 'true');
        assert.ok((await choose('dm').innerText()).includes(t['channels.primary']));
        assert.ok((await choose('topic').innerText()).includes(t['channels.shareGroup']));
        assert.doesNotMatch(await menu.innerText(), /[a-f0-9]{6}/);
        await snapshot('zh-destination-dm', page);
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'hidden' });
        assert.equal(await currentOption.getAttribute('aria-expanded'), 'false');
        checks.push('destination-primary-group-visibility-escape');
        checks.push('Bot-main-DM-and-group-topic-only-permitted-replies');
        const initial = local.replies.length;
        const input = composer.locator('textarea');
        await input.fill('来自客户端的接话');
        await input.press('Enter');
        await wait('DM question and answer', () => local.replies.length === initial + 2);
        const fromDesktop = local.replies.slice(initial);
        assert.equal(fromDesktop[0].text, '【来自 DSH】\n来自客户端的接话');
        assert.equal(fromDesktop[1].text, '继续讨论回归测试。');
        assert.ok(fromDesktop.every((r) => !r.thread && r.id === local.replies[3].id));
        await direct
          .last()
          .getByText(/继续讨论回归测试。/)
          .waitFor();
        local.send('来自飞书的接话');
        await wait('Feishu question', () => local.replies.length === initial + 3);
        await direct.last().getByText('来自飞书的接话', { exact: true }).waitFor();
        await direct.last().getByText('继续讨论回归测试。', { exact: true }).waitFor();
        await snapshot('zh-feishu-continuation', page);
        checks.push('DSH-to-DM-to-DSH-context-and-replies');
        await input.fill('私聊专属草稿');
        await topics.first().getByRole('button', { name: t['channels.continue'] }).click();
        await page.locator('[data-channel-composer="topic"]').waitFor();
        assert.equal(await input.inputValue(), '');
        await input.fill('群话题接话');
        await composer.locator('[data-channel-send]').click();
        await wait('group topic question and answer', () => local.replies.length === initial + 5);
        assert.equal(local.replies.at(-2).text, '【来自 DSH】\n群话题接话');
        assert.ok(local.replies.slice(-2).every((r) => r.thread));
        await topics.last().getByText('群话题接话', { exact: true }).waitFor();
        await topics.last().getByText('继续讨论回归测试。', { exact: true }).waitFor();
        await snapshot('zh-feishu-topic', page);
        await direct.last().getByRole('button', { name: t['channels.continue'] }).click();
        await page.locator('[data-channel-composer="dm"]').waitFor();
        assert.equal(await input.inputValue(), '私聊专属草稿');
        await input.fill('');
        await destinations();
        await choose('local').click();
        await composer.waitFor({ state: 'hidden' });
        await page.locator('[data-channel-target="local"]').waitFor();
        await destinations();
        assert.equal(await choose('local').getAttribute('aria-current'), 'true');
        assert.ok((await choose('local').innerText()).includes(t['channels.localHint']));
        assert.ok((await choose('dm').innerText()).includes(t['channels.primary']));
        await snapshot('zh-destination-local', page);
        await choose('topic').click();
        await page.locator('[data-channel-composer="topic"]').waitFor();
        assert.equal(await composer.locator('[data-channel-send]').innerText(), t['channels.sendTo.topic']);
        assert.equal(await input.inputValue(), '');
        await destinations();
        await choose('local').click();
        await composer.waitFor({ state: 'hidden' });
        await destinations();
        await menu.getByText(t['channels.manageDestinations'], { exact: true }).click();
        await main.locator('[data-bot-settings="channels"]').waitFor();
        await wait('shortcut preserves default DM', async () => !!(await sync.inputValue()));
        assert.equal(local.replies.length, initial + 5);
        checks.push(
          'explicit-group-topic-identity-draft-isolation-and-DSH-only',
          'dock-switch-does-not-send-or-change-default',
          'open-this-Bot-channel-settings'
        );
        await button('channels.openTranscript').click();
        await wait('same main from settings', async () => (await exchanges.count()) === expected + 3);
        await navigateSettings();
        await reopenFromWorkspace();
        await wait('workspace preserves timeline', async () => (await exchanges.count()) === expected + 3);
        if (localTurn) {
          // Keep a real native draft in DSH while switching to and from the default DM.
          await currentOption.waitFor();
          await destinations();
          await choose('local').click();
          const editor = page
            .locator('[data-conversation-content]:visible [contenteditable="true"]:visible')
            .first();
          await editor.fill('DSH 内部备忘 482');
          await destinations();
          await choose('dm').click();
          await input.waitFor();
          assert.equal(await input.inputValue(), '');
          await destinations();
          await choose('local').click();
          await editor.waitFor();
          assert.equal((await editor.innerText()).trim(), 'DSH 内部备忘 482');
          await editor.press('Enter');
          await page.getByText('已记下本地备忘 482', { exact: true }).waitFor();
          assert.equal(local.replies.length, initial + 5);
          const inbound = local.send('仅本地模式收信测试');
          await wait('still accepting inbound messages', () => local.replies.length === initial + 6);
          assert.equal(local.replies.at(-1).id, inbound);
          assert.equal(local.replies.at(-1).text, '继续讨论回归测试。');
          assert.doesNotMatch(JSON.stringify(local.replies), /DSH 内部备忘 482|已记下本地备忘 482/);
          await direct.last().getByText('仅本地模式收信测试', { exact: true }).waitFor();
          await direct.last().getByText('继续讨论回归测试。', { exact: true }).waitFor();
          await page.locator('[data-channel-target="local"]').waitFor();
          await snapshot('zh-destination-inbound', page);
          checks.push(
            'native-draft-survives-switch-no-copy-to-DM',
            'native-send-no-platform-echo-still-accepts-inbound'
          );
          if (computerQuestions) {
            const [pc] = await computers(dir);
            const before = (await pc.snapshot()).jobs.map(({ id }) => id);
            assert.equal(before.length, 2);
            const { baseTools, ...brief } = await pc.request({ kind: 'status', brief: true });
            assert.deepEqual(baseTools, (await pc.snapshot()).baseTools);
            assert.ok(baseTools.includes('git') && baseTools.includes('gcc'));
            assert.deepEqual(brief, {
              state: 'online',
              revision: 0,
              jobs: [],
              tools: [],
            });
            const sendOwner = async (question) => {
              await page.locator('[data-channel-target="local"]').waitFor();
              await editor.fill(question);
              await editor.press('Enter');
            };
            const askOwner = async (question, answer) => {
              await sendOwner(question);
              await page.getByText(answer, { exact: true }).waitFor();
            };
            await askOwner('你的电脑有吗？', '有，我的专属电脑在线，可以独立处理和验证任务。');
            await snapshot('desktop-computer-owner-online', page);
            assert.deepEqual(
              (await pc.snapshot()).jobs.map(({ id }) => id),
              before
            );
            const prompt = '用你的电脑算一下 17 加 25，保存到 result.txt。';
            // Docker runs asynchronously. Start the normal UI visibility check
            // only once the model has received this task's verified tool result.
            const receipts = async () =>
              (await readFile(join(dir, 'local.jsonl'), 'utf8'))
                .split('\n')
                .slice(0, -1)
                .map((line) => JSON.parse(line))
                .filter((entry) => entry.receipt);
            assert.equal((await receipts()).length, 0);
            await sendOwner(prompt);
            const receipt = await wait('owner computer receipt', async () => {
              const rows = await receipts();
              assert.ok(rows.length <= 1);
              return rows[0];
            }, 40000);
            assert.equal(receipt.verified, true);
            await page.getByText('在我的电脑上运行通过，结果是 42，已保存到 result.txt。', { exact: true }).waitFor();
            assert.equal(local.replies.length, initial + 6);
            const [job, ...older] = (await pc.snapshot()).jobs;
            assert.deepEqual(
              older.map(({ id }) => id),
              before
            );
            assert.equal(job.prompt, prompt);
            assert.equal(job.source, 'owner');
            assert.equal(job.state, 'completed');
            assert.equal(job.attempts.length, 1);
            assert.equal(job.attempts[0].passed, true);
            assert.equal(job.attempts[0].code, 0);
            assert.equal(job.result.trim(), '42');
            const file = (await pc.request({ kind: 'file', id: job.id, attempt: 1, name: 'result.txt' }))
              .file;
            assert.equal(Buffer.from(file.base64, 'base64').toString(), '42');
            assert.equal(file.hash, job.attempts[0].artifacts[0].hash);
            pcResult.chat = {
              state: job.state,
              calls: job.calls,
              attempts: job.attempts.length,
              source: job.source,
              code: job.attempts[0].code,
              verified: job.attempts[0].passed,
              file: file.name,
              hash: file.hash,
              output: job.result.trim(),
            };
            before.unshift(job.id);
            await snapshot('desktop-computer-owner-executed', page);
            checks.push(
              'native-owner-explicit-tool-real-docker-file',
              'native-owner-local-result-no-outbound'
            );
            const topicQuestion = local.send('你有自己的电脑吗？', { group: true, thread: 'omt_topic' });
            await wait('authorized channel read-only question', () => local.replies.length === initial + 7);
            assert.equal(local.replies.at(-1).id, topicQuestion);
            assert.equal(local.replies.at(-1).text, '有，当前在线。');
            await topics.last().getByText('有，当前在线。', { exact: true }).waitFor();
            await navigateSettings();
            await tab('pc.tab');
            await main.locator('[data-bot-computer] strong').filter({ hasText: prompt }).waitFor();
            checks.push('native-owner-job-visible-in-same-settings');
            await main.getByText(t['pc.manage'], { exact: true }).click();
            await click('pc.pause');
            await text('pc.paused').waitFor();
            assert.equal((await pc.request({ kind: 'status', brief: true })).state, 'paused');
            await tab('channels.tab');
            await button('channels.openTranscript').click();
            await askOwner('现在还能接单吗？', '我的专属电脑还在，当前已暂停接单。');
            await snapshot('desktop-computer-owner-paused', page);
            assert.equal(local.replies.length, initial + 7);
            assert.deepEqual(
              (await pc.snapshot()).jobs.map(({ id }) => id),
              before
            );
            assert.equal(pc.runners(), '');
            await navigateSettings();
            await tab('pc.tab');
            await main.getByText(t['pc.manage'], { exact: true }).click();
            await click('pc.shutdown');
            await text('pc.offline').waitFor();
            await tab('channels.tab');
            await button('channels.openTranscript').click();
            await askOwner('我关机以后呢？', '电脑仍归我使用，当前已关机。');
            await snapshot('desktop-computer-owner-offline', page);
            checks.push(
              'owner-aware-online-paused-offline',
              'brief-status-no-jobs-tools-or-settings',
              'channel-aware-no-extra-task'
            );
          }
        }
        await navigateSettings();
        if (multi) {
          await admin('bot.bind-credentials', {
            domain: 'feishu',
            appId: local.otherId,
            appSecret: 'second-fixture-only',
          });
          await wait('two independent SDK websockets', () => local.connected === 2);
          await delay(400);
          const add = main.locator('[data-channel-add]');
          await add.click();
          await click('channels.discover');
          await choice.waitFor();
          assert.equal(await choice.locator('option:enabled').count(), 2);
          assert.notEqual(await choice.inputValue(), '');
          await main.getByLabel(t['providers.feishu.trust']).check();
          await main.getByRole('button', { name: t['channels.bind'].replace('{name}', '小测') }).click();
          const chooser = main.locator('[data-channel-chooser]');
          await chooser.waitFor();
          const next = await chooser.inputValue();
          const labels = await chooser.locator('option').allTextContents();
          assert.equal(labels.length, 2);
          assert.ok(labels.every((label) => label.includes('Local QA')));
          assert.notEqual(labels[0], labels[1]);
          const prior = await chooser.locator('option:not(:checked)').getAttribute('value');
          assert.ok(prior && prior !== next);
          await pair(false, true);
          assert.equal(await sync.inputValue(), '');
          await wait('still default on the first account', async () =>
            (await chooser.locator('option:not(:checked)').textContent()).includes(t['channels.primary'])
          );
          const details = main.getByText(t['channels.accountDetails'], { exact: true });
          await details.click();
          const note = main.locator('[data-channel-alias]');
          await note.fill('研发验证');
          await click('channels.saveAlias');
          await wait('nickname on second account', async () =>
            (await chooser.locator('option:checked').textContent()).includes('研发验证')
          );
          await details.click();
          await snapshot('zh-two-accounts', page);
          // A second binding has no genuine incoming route yet. Only the
          // first one is eligible and it must still be identifiable.
          await chooser.selectOption(prior);
          await wait(
            'first account ready',
            async () => (await chooser.inputValue()) === prior && !!(await sync.inputValue())
          );
          await button('channels.openTranscript').click();
          await direct.last().getByRole('button', { name: t['channels.continue'] }).click();
          await wait('only eligible binding has a code', async () =>
            (await currentOption.textContent()).includes(prior.slice(-6))
          );
          await destinations();
          assert.equal(await choose('dm').count(), 1);
          assert.ok(!(await menu.innerText()).includes(next.slice(-6)));
          await menu.getByText(t['channels.manageDestinations'], { exact: true }).click();
          await chooser.waitFor();
          assert.equal(await chooser.inputValue(), prior);
          await chooser.selectOption(next);
          await wait(
            'second account before first DM',
            async () => (await chooser.inputValue()) === next && (await sync.inputValue()) === ''
          );
          assert.equal(local.replies.length, initial + 5);
          checks.push('only-eligible-binding-identified-no-synthetic-target');
          local.send('第二个应用的独立问题', { other: true, messageId: ask });
          await wait('second account DM with same ids', () => local.replies.length === initial + 6);
          assert.equal(local.replies.at(-1).other, true);
          assert.equal(local.replies.at(-1).id, ask);
          assert.equal(local.replies.at(-1).text, '你好，已收到。');
          await sync.selectOption({ index: 1 });
          await wait('move only primary', async () =>
            (await chooser.locator('option:checked').textContent()).includes(t['channels.primary'])
          );
          await chooser.selectOption(prior);
          await wait(
            'switch back to the other settings',
            async () => (await chooser.inputValue()) === prior && (await sync.inputValue()) === ''
          );
          await chooser.selectOption(next);
          await wait(
            'selected second settings again',
            async () => (await chooser.inputValue()) === next && !!(await sync.inputValue())
          );
          checks.push('two-same-name-apps-pair-independently-move-default-and-switch');
          await button('channels.openTranscript').click();
          await wait('one main after second binding', async () => (await exchanges.count()) === expected + 4);
          const viaSecond = direct.filter({ hasText: '第二个应用的独立问题' });
          await viaSecond.getByRole('button', { name: t['channels.continue'] }).click();
          await page.locator('[data-channel-composer="dm"]').waitFor();
          assert.ok((await currentOption.textContent()).includes('研发验证'));
          assert.ok((await currentOption.textContent()).includes(next.slice(-6)));
          assert.ok((await viaSecond.innerText()).includes(next.slice(-6)));
          assert.ok((await viaSecond.innerText()).includes('研发验证'));
          checks.push('same-nickname-and-binding-code-in-settings-picker-and-main');
          await destinations();
          assert.equal(await choices.count(), 4);
          assert.equal(new Set(await choices.allTextContents()).size, 4);
          assert.equal(await choose('dm').count(), 2);
          const identities = await menu.innerText();
          for (const account of [next, prior]) assert.ok(identities.includes(account.slice(-6)));
          assert.ok(identities.includes('研发验证') && identities.includes('Local QA'));
          await snapshot('zh-destination-two-accounts', page);
          await page.keyboard.press('Escape');
          await menu.waitFor({ state: 'hidden' });
          if (!desktop) {
            const original = page.viewportSize();
            await page.setViewportSize({ width: 480, height: 640 });
            await destinations();
            await snapshot('zh-destination-narrow', page);
            const visibleLabel = await currentOption.evaluate((button) => {
              const label = button.querySelector('bdi');
              return {
                width: label.clientWidth,
                textWidth: label.scrollWidth,
                height: label.clientHeight,
                textHeight: label.scrollHeight,
                buttonWidth: button.clientWidth,
                contents: button.scrollWidth,
              };
            });
            assert.ok(
              visibleLabel.width > 0 &&
                visibleLabel.textWidth <= visibleLabel.width + 1 &&
                visibleLabel.textHeight <= visibleLabel.height + 1 &&
                visibleLabel.contents <= visibleLabel.buttonWidth + 1,
              JSON.stringify(visibleLabel)
            );
            checks.push('narrow-current-chat-and-account-visible');
            await page.keyboard.press('Escape');
            await menu.waitFor({ state: 'hidden' });
            await page.setViewportSize(original);
            await currentOption.waitFor();
            checks.push('multi-channel-menu-fits-480');
          }
          await input.fill('只发送给第二个应用');
          await input.press('Enter');
          await wait('second account desktop echo and answer', () => local.replies.length === initial + 8);
          assert.ok(local.replies.slice(-2).every((r) => r.other && r.id === ask));
          await direct.last().getByText('继续讨论回归测试。', { exact: true }).waitFor();
          await direct
            .filter({ hasText: '来自飞书的接话' })
            .getByRole('button', { name: t['channels.continue'] })
            .click();
          assert.ok((await currentOption.textContent()).includes(prior.slice(-6)));
          await input.fill('只发送给第一个应用');
          await input.press('Enter');
          await wait('first account desktop echo and answer', () => local.replies.length === initial + 10);
          assert.ok(local.replies.slice(-2).every((r) => !r.other && r.id === local.replies[initial + 2].id));
          await direct.last().getByText('继续讨论回归测试。', { exact: true }).waitFor();
          await wait(
            'last two desktop turns on the same timeline',
            async () => (await exchanges.count()) === expected + 6
          );
          await direct.last().getByText('只发送给第一个应用', { exact: true }).scrollIntoViewIfNeeded();
          await snapshot('zh-two-accounts-main', page);
          checks.push('two-SDK-sockets-identical-sender-chat-message-ids-independent-reply-and-context');
          await destinations();
          await menu.getByText(t['channels.manageDestinations'], { exact: true }).click();
          await chooser.waitFor();
          assert.equal(await chooser.inputValue(), prior);
          assert.equal(await sync.inputValue(), '');
          assert.ok(
            (await chooser.locator('option:not(:checked)').textContent()).includes(t['channels.primary'])
          );
          checks.push('manage-current-binding-without-moving-default');
          await chooser.selectOption(next);
          await wait('second account selected', async () => (await chooser.inputValue()) === next);
          await main.getByText(t['channels.accountDetails'], { exact: true }).click();
          await click('channels.unbind');
          await button('channels.unbind').last().click();
          await chooser.waitFor({ state: 'hidden' });
          await sync.waitFor();
          assert.equal(await sync.inputValue(), '');
          local.send('解绑第二个应用', { other: true });
          await delay(300);
          local.send('保留第一个应用');
          await wait('original account still usable', () => local.replies.length === initial + 11);
          assert.equal(local.replies.at(-1).other, false);
          assert.equal(local.replies.at(-1).text, '继续讨论回归测试。');
          checks.push('unlink-default-clears-it-and-keeps-other-live');
          local.send('普通群聊选择测试', { group: true });
          await wait('group without a topic', () => local.replies.length === initial + 12);
          await button('channels.openTranscript').click();
          await page
            .locator('[data-channel-scope="group"]')
            .getByText('普通群聊选择测试', { exact: true })
            .waitFor();
          await destinations();
          assert.equal(await choose('group').count(), 1);
          assert.equal(await choose('topic').count(), 1);
          assert.ok((await choose('group').innerText()).includes(t['channels.shareGroup']));
          await choose('group').click();
          await page.locator('[data-channel-composer="group"]').waitFor();
          assert.equal(await composer.locator('[data-channel-send]').innerText(), t['channels.sendTo.group']);
          await snapshot('zh-destination-group', page);
          await navigateSettings(false);
          checks.push('group-versus-topic-no-automatic-group-delivery');
        }
        await main.getByText(t['channels.accountDetails'], { exact: true }).click();
        await click('channels.unbind');
        await button('channels.unbind').last().click();
        await text('channels.off').waitFor();
        local.send('解绑后不得回复');
        await delay(900);
        assert.equal(
          local.replies.length,
          initial + (multi ? 12 : 5) + Number(localTurn) + Number(computerQuestions)
        );
        assert.deepEqual(local.errors, []);
        assert.deepEqual(issues, []);
        checks.push('unbind-no-fallback');
        success = true;
      }
    }
  }
} finally {
  if (!success && (reopen || legacy || !page)) {
    const messages = logs
      .split('\n')
      .filter((s) =>
        /FS_FIXTURE_FAILED|transcript projection|storage unavailable|failed|table|migrat/i.test(s)
      );
    console.warn(messages.slice(-8).map((s) => s.replace(/token=[^ &]+/g, '[omitted]').slice(0, 215)));
  }
  if (!success && page && !page.isClosed()) {
    await snapshot('failed', page).catch(() => {});
    const diagnostic = logs
      .split('\n')
      .filter((s) =>
        /Message channel projection deferred|command.*is already registered|Feishu storage unavailable/.test(
          s
        )
      );
    if (diagnostic.length) console.warn(diagnostic.slice(-3).map((s) => s.slice(-120)));
    const content = await page
      .locator('body')
      .innerText()
      .catch(() => '');
    await writeFile(join(dir, 'body.txt'), content.replace(/DSH-[A-F0-9]{12}/g, '[redacted]'));
  }
  if (browser?.isConnected()) await browser.close().catch(() => {});
  const terminatingAt = running ? performance.now() : undefined;
  if (running) child.kill('SIGTERM');
  const kill = setTimeout(() => child.kill('SIGKILL'), 30000);
  const hostExit = await exited;
  const shutdownMs = terminatingAt === undefined ? undefined : Math.round(performance.now() - terminatingAt);
  clearTimeout(timeout);
  clearTimeout(kill);
  await local.close();
  await rename(profile, join(dir, resume ? 'second-profile' : reopen ? name : 'profile'));
  if (exerciseDocker)
    for (const pc of await computers(dir)) {
      if (!pcResult) pcResult = await pc.snapshot().catch(() => undefined);
      await pc.shutdown();
    }
  const cleaned = logs
    .replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]')
    .replace(/DSH-[A-F0-9]{12}/g, '[redacted]');
  await writeFile(join(dir, 'host.log'), cleaned);
  const journal = (await readFile(join(dir, 'local.jsonl'), 'utf8').catch(() => ''))
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((s) => JSON.parse(s));
  let redactedSessions = 0;
  let journeySummary;
  const checkNativeTitle = (events) => {
    assert.equal(events.filter((e) => e.type === 'turn/start').length, 1);
    assert.equal(events.filter((e) => e.type === 'turn/end' && e.data.reason.kind === 'completed').length, 1);
    assert.ok(events.some((e) => e.type === 'session/title' && e.data.title === '小测'));
    assert.ok(
      !events.some((e) =>
        ['request/header', 'assistant/message', 'step/start', 'user/message', 'tool/result'].includes(e.type)
      )
    );
    checks.push('nonblank-native-main-one-empty-turn-no-inference');
  };
  if (success && (legacy || reopen)) {
    const tables = (await json(join(dir, 'storage/dsh_bot_feishu.json'))).tables;
    const bindings = Object.values(
      (await json(join(dir, 'storage/dsh_bot_main_session.json'))).tables.bindings
    );
    assert.equal(bindings.length, 1);
    assert.equal(Object.keys(tables.messages).length, 4);
    const seed = join(dir, 'prior-main.txt');
    if (legacy) await writeFile(seed, bindings[0].sessionId, { flag: 'wx' });
    assert.equal(await readFile(seed, 'utf8'), bindings[0].sessionId);
    const archived = (await json(join(dir, 'storage/workspace.json'))).global.archivedSessionIds ?? [];
    let old = 0,
      current = 0;
    for await (const path of glob(join(dir, 'sessions', '*', '*', 'session*.zstd'))) {
      const data = zstdDecompressSync(await readFile(path)).toString();
      const events = data
        .trim()
        .split('\n')
        .map((x) => JSON.parse(x));
      if (events[0].id.startsWith('fs-chat-')) {
        assert.equal(archived.includes(events[0].id), Boolean(reopen));
        old++;
      }
      if (events[0].id === bindings[0].sessionId) {
        const markers = events
          .filter((e) => e.type === 'command/done' && e.data.text?.startsWith('dsh-bot-channel-turn:'))
          .map((e) => e.data.text.split(':')[1]);
        assert.deepEqual(markers.sort(), legacy ? [] : Object.keys(tables.messages).sort());
        if (reopen) checkNativeTitle(events);
        assert.doesNotMatch(data, /你好|清单|登录成功|退出后不可访问|ou_owner|oc_dm/);
        current++;
      }
    }
    assert.equal(old, 2);
    assert.equal(current, 1);
    assert.equal(journal.filter((e) => e.plan !== undefined).length, 5);
    if (reopen) {
      assert.equal(Object.keys(tables.timeline).length, 4);
      checks.push('same-main-all-keys-once-archive-prior-no-repeat-inference');
    }
  }
  if (success && onboarding) {
    assert.equal(journal.filter((e) => e.native).length, 2);
    assert.ok(journal.some((e) => e.returnedSelection));
    assert.ok(checks.includes('onboarding-complete'));
  } else if (success && journey) {
    const { verifyChannelGroupLogs } = await import('./fixtures/channel-group-audit.mjs');
    journeySummary = await verifyChannelGroupLogs({ dir, journal, checks, resume, capacity, linkedMembers });
    redactedSessions = journeySummary.redactedSessions;
  }
  if (success && exerciseDocker && !exitAfterReceipt) {
    const { messages } = (await json(join(dir, 'storage/dsh_bot_feishu.json'))).tables;
    checkChannelTotals(messages, relay);
    assert.ok(journal.some((e) => e.plan));
    if (!relay) assert.equal(journal.filter((e) => e.bridge).length, 0);
    checks.push('channel-and-computer-call-totals-after-shutdown');
  }
  if (success && !journey && !legacy && !reopen && journal.some((e) => e.plan)) {
    // Only inspect the closed session archives in this disposable profile.
    for await (const file of glob(join(dir, 'sessions', '*', 'msg-*', 'session*.zstd'))) {
      const persisted = zstdDecompressSync(await readFile(file)).toString();
      assert.match(persisted, /External request\. Content is kept in the Messaging channel/);
      assert.match(persisted, /Response processed within the authorized Messaging channel/);
      assert.doesNotMatch(persisted, /DSH 内部备忘 482|已记下本地备忘 482/);
      assert.doesNotMatch(
        persisted,
        /你好|清单|登录成功|退出后不可访问|用你的电脑|Classify only|untrustedFile/
      );
      redactedSessions++;
    }
    assert.equal(redactedSessions, journal.filter((e) => e.plan !== undefined).length);
    let timelines = 0,
      inputs = 0;
    for await (const path of glob(join(dir, 'sessions', '*', '*', 'session*.zstd'))) {
      assert.doesNotMatch(path, /\/fs-chat-/);
      const persisted = zstdDecompressSync(await readFile(path)).toString();
      if (!persisted.includes('dsh-bot-channel-turn:')) continue;
      assert.doesNotMatch(
        persisted,
        /来自客户端的接话|来自飞书的接话|群话题接话|私聊专属草稿|继续讨论回归测试|应用的独立问题|只发送给|保留第一个应用|研发验证|普通群聊选择测试|仅本地模式收信测试/
      );
      assert.doesNotMatch(
        persisted,
        /你好|清单|登录成功|退出后不可访问|用你的电脑(?:验证 CSV|做停止演练)|Classify only|untrustedFile|DSH-[A-F0-9]{12}|om_message|om_mock|ou_owner|oc_dm/
      );
      const events = persisted
        .trim()
        .split('\n')
        .map((s) => JSON.parse(s));
      const markers = events
        .filter((e) => e.type === 'command/done' && e.data.text?.startsWith('dsh-bot-channel-turn:'))
        .map((e) => e.data.text);
      assert.equal(
        events.filter((e) => e.type === 'command/run' && e.data.name === 'dsh-bot-channel-turn').length,
        markers.length
      );
      assert.ok(markers.length && markers.length === new Set(markers).size);
      if (localTurn) {
        const turns = events.filter((e) => e.type === 'turn/start');
        const sent = computerQuestions
          ? [
              'DSH 内部备忘 482',
              '你的电脑有吗？',
              '用你的电脑算一下 17 加 25，保存到 result.txt。',
              '现在还能接单吗？',
              '我关机以后呢？',
            ]
          : ['DSH 内部备忘 482'];
        assert.equal(turns.length, sent.length + 1);
        checkNativeTitle(events.slice(0, events.indexOf(turns[1])));
        assert.deepEqual(
          journal.filter((e) => e.localTurn).map((e) => e.state),
          computerQuestions ? ['online', 'online', 'online', 'paused', 'offline'] : ['absent']
        );
        if (computerQuestions) {
          assert.equal(
            events.filter((e) => e.type === 'tool/call' && e.data.name === 'bot_computer').length,
            1
          );
          assert.equal(journal.filter((e) => e.receipt && e.verified).length, 1);
        }
        // DSH also records runtime context as a user/message. Count operator input separately.
        const userMessages = events.filter(
          (e) => e.type === 'user/message' && e.data.source?.kind !== 'runtime-context'
        );
        assert.deepEqual(
          userMessages.map((e) => e.data.content),
          sent.map((text) => [{ type: 'text', text }])
        );
        assert.equal(
          events.filter((e) => e.type === 'assistant/message').length,
          sent.length + Number(computerQuestions)
        );
        assert.doesNotMatch(persisted, /你有自己的电脑吗？|有，当前在线。/);
        assert.match(persisted, /DSH 内部备忘 482/);
        assert.match(persisted, /已记下本地备忘 482/);
        checks.push(
          computerQuestions
            ? 'computer-questions-remain-in-native-main'
            : 'single-user-turn-only-in-native-main'
        );
      } else {
        assert.ok(!events.some((e) => e.type === 'request/header' || e.type === 'assistant/message'));
        checkNativeTitle(events);
      }
      inputs += markers.length;
      timelines++;
    }
    assert.equal(timelines, 1);
    assert.equal(
      inputs,
      (exerciseDocker ? 10 : 7) + (multi ? 5 : 0) + Number(localTurn) + Number(computerQuestions)
    );
    checks.push('one-Bot-main-no-replay-no-raw-text');
    if (relay) {
      let count = 0;
      for await (const file of glob(join(dir, 'sessions', '*', 'computer-*', 'session*.zstd'))) {
        const persisted = zstdDecompressSync(await readFile(file)).toString();
        assert.match(persisted, /External request\. Content is kept in the Computer channel/);
        assert.doesNotMatch(persisted, /用你的电脑|CSV|pytest|scriptHash|test_local|discard-this-draft/);
        count++;
      }
      assert.equal(count, journal.filter((e) => e.bridge).length);
      assert.equal(count, 4 + Number(computerQuestions));
      assert.deepEqual(
        journal.filter((e) => e.bridge).map((e) => e.maxTokens),
        [4096, 8192, 4096, 4096, ...(computerQuestions ? [4096] : [])]
      );
      checks.push('desktop-model-bridge-no-tools-or-raw-session-content');
    }
    checks.push('redacted-native-sessions');
  }
  const exitOK = cleanExit(hostExit) || (exitAfterReceipt && hostExit.signal === 'SIGTERM');
  const report = {
    testedInstalledBundle: packageSource !== pkg,
    imVersion: im ? imVersion : undefined,
    shutdownMs,
    ...(journeySummary && { journey: journeySummary }),
    reactionComparison,
    redactedSessions,
    pcResult,
    modelCalls: local.modelCalls,
    host: desktop ? 'desktop' : 'web',
    success: success && exitOK,
    checks,
    issues,
    screens,
    errors: local.errors,
    requests: local.routes.length,
    hostExit,
    connections: local.connections,
    heartbeats: local.heartbeats,
    framesReceived: local.received,
    routeReads: local.routes.filter((s) => s.startsWith('GET /open-apis/im/v1/messages/')).length,
    replies: local.replies.map((r) => ({ text: r.text, thread: r.thread })),
    journal,
  };
  await writeFile(
    join(dir, reopen || resume ? 'restored.json' : 'report.json'),
    `${JSON.stringify(report, null, 2)}\n`
  );
  console.log(
    JSON.stringify({
      success: report.success,
      shutdownMs,
      checks,
      issues,
      errors: local.errors,
      requests: local.routes.length,
      received: local.received,
      replies: local.replies.length,
      hostExit,
    })
  );
  if (success) {
    assert.notEqual(hostExit.signal, 'SIGKILL', 'fixture host failed to stop cleanly');
    assert.ok(exitOK, 'unexpected host exit status');
  }
}
