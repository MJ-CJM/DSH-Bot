// Isolated real Host + shipped Client: set one group's simultaneous-member limit to 6 in its Settings tab and
// check it runs six members together while another group keeps the default 4. Synthetic model only.
// From the save on, the Host pushes a change every 2 ms (#79): saving, "Use default" and switching groups must show the
// current value on the same page within SOON_MS, not only after a reload.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.deepEqual(process.argv.slice(2), ['--mock-only']);
const root = process.cwd();
assert.equal(process.env.DSH_HOME, resolve(root, '.dsh-dev'));
const dir = resolve(root, '.dsh-dev/group-concurrency-settings', `${Date.now()}-${process.pid}`);
await mkdir(dir, { recursive: true });
const { chromium } = createRequire(resolve(root, 'packages/dsh-bot/package.json'))('playwright-core');
const redact = value => String(value).replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]');
const fill = (template, params) => template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
const read = async (name, ms = 60000) => {
  const until = Date.now() + ms;
  for (;;) {
    const text = await readFile(resolve(dir, `${name}.json`), 'utf8').catch(() => undefined);
    if (text) return JSON.parse(text);
    const result = await readFile(resolve(dir, 'result.json'), 'utf8').catch(() => undefined);
    if (result && JSON.parse(result).status === 'FAIL') throw new Error(`Fixture failed: ${result}`);
    if (Date.now() > until) throw new Error(`Timed out waiting for ${name}.json`);
    await delay(50);
  }
};
const checks = [], errors = [], screenshots = [], appearance = [];
const SOON_MS = 3000;
const check = (name, value) => { assert.ok(value, name); checks.push(name); };
let host, browser, page, phase = 'host';
try {
  host = await webHost(dir, 'group-concurrency-settings', process.env.DSH_BOT_ARTIFACT, resolve(root, 'packages/dsh-bot/tests/group-concurrency-settings-profile.mjs'));
  const cache = resolve(homedir(), 'Library/Caches/ms-playwright');
  const candidates = (await readdir(cache).catch(() => [])).filter(name => /^chromium_headless_shell-\d+$/.test(name)).sort().reverse()
    .flatMap(name => ['arm64', 'x64'].map(arch => resolve(cache, name, `chrome-headless-shell-mac-${arch}`, 'chrome-headless-shell')));
  // Same browser discovery as the other isolated Web checks; a fresh context, never a user profile.
  const executablePath = process.env.DSH_BOT_CHROMIUM ?? candidates.find(existsSync) ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  await access(executablePath);
  const previousTmp = process.env.TMPDIR; process.env.TMPDIR = host.env.TMPDIR;
  try { browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true, env: host.env }); }
  finally { if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp; }
  const groups = await read('groups', 90000);

  /** Bots → Groups → the named group's details → Settings tab. */
  async function openGroupSettings(language, theme, width, target) {
    const t = JSON.parse(await readFile(resolve(root, `packages/dsh-bot/locale/${language}.json`), 'utf8')).ui;
    // Navigate at desktop width (the sidebar entry is collapsed on phones), then resize to the target width.
    const context = await browser.newContext({ colorScheme: theme, locale: language === 'zh' ? 'zh-CN' : 'en-US',
      viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page = await context.newPage(); page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(redact(error)));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await installOverlayHandler(page, () => {});
    await page.goto(host.url, { waitUntil: 'domcontentloaded' });
    await dismissFirstRunOverlays(page, () => {}, 'group-concurrency-settings');
    await openBotsPanel(page, t['bots.title']);
    const panel = page.locator('[data-bots-page]:visible');
    await panel.getByRole('navigation', { name: t['navigation.sections'], exact: true }).getByRole('button', { name: t['groups.title'], exact: true }).click();
    await panel.locator(`button[data-group-directory-row="${target.groupId}"]`).click();
    await panel.getByRole('tab', { name: t['groups.view.settings'], exact: true }).click();
    const section = panel.locator('[data-group-settings-concurrency]');
    await section.waitFor();
    if (width !== 1280) { await page.setViewportSize({ width, height: 900 }); await section.scrollIntoViewIfNeeded(); }
    return { t, context, panel, section, input: section.locator('input'), current: section.locator('[data-group-concurrency-current]') };
  }
  /** Same page: back to the group list, open another group's Settings tab. */
  async function switchGroup(view, target) {
    await view.panel.getByRole('navigation', { name: view.t['navigation.sections'], exact: true }).getByRole('button', { name: view.t['groups.title'], exact: true }).click();
    await view.panel.locator(`button[data-group-directory-row="${target.groupId}"]`).click();
    await view.panel.getByRole('tab', { name: view.t['groups.view.settings'], exact: true }).click();
    await view.panel.locator(`[data-group-overview="${target.groupId}"] [data-group-settings-concurrency]`).waitFor({ timeout: SOON_MS });
  }
  async function inspect(name, theme, section) {
    const style = await section.evaluate(el => {
      const box = el.getBoundingClientRect(), probe = document.createElement('div');
      probe.style.backgroundColor = 'var(--dsw-alias-bg-base)'; document.body.append(probe);
      const base = getComputedStyle(probe).backgroundColor; probe.remove();
      const label = el.querySelector('label');
      return { text: label ? getComputedStyle(label).color : '', base, left: box.left, right: box.right, viewport: innerWidth,
        overflow: document.documentElement.scrollWidth > innerWidth };
    });
    const sum = value => (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number).reduce((a, b) => a + b, 0);
    check(`${name}: ${theme} theme tokens resolve`, theme === 'dark' ? sum(style.base) < 384 && sum(style.text) > 384 : sum(style.base) > 384 && sum(style.text) < 384);
    check(`${name}: no horizontal overflow`, !style.overflow && style.left >= -1 && style.right <= style.viewport + 1);
    appearance.push({ name, theme, ...style });
    const file = `${name}.png`; await page.screenshot({ path: resolve(dir, file), fullPage: true }); screenshots.push(file);
  }

  phase = 'wave-default';
  const waveDefault = await read('wave-default', 90000);
  check('before the change: four running, two pending in the first group', waveDefault.active === 4 && waveDefault.deliveryStates.filter(s => s === 'pending').length === 2);

  phase = 'ui-set';
  const zh = await openGroupSettings('zh', 'light', 1280, groups.own);
  check('label shows the default', await zh.section.locator('label').innerText() === fill(zh.t['groupConcurrency.label'], { default: 4 }));
  check('no group value yet: current shows the default', await zh.current.innerText() === fill(zh.t['groupConcurrency.currentDefault'], { value: 4 }));
  check('trade-off is explained', (await zh.section.innerText()).includes(zh.t['groupConcurrency.cost']));
  await inspect('zh-light-before', 'light', zh.section);
  await zh.input.fill('17');
  check('out-of-range input is flagged and cannot be saved', await zh.section.getByRole('alert').innerText() === fill(zh.t['groupConcurrency.invalid'], { min: 1, max: 16 })
    && await zh.section.getByRole('button', { name: zh.t['groupConcurrency.save'], exact: true }).isDisabled());
  phase = 'push-burst';
  await writeFile(resolve(dir, 'push-burst.json'), JSON.stringify({ at: Date.now() }));
  await read('push-burst-on', 30000);
  await zh.input.fill('6');
  await zh.section.getByRole('button', { name: zh.t['groupConcurrency.save'], exact: true }).click();
  await zh.section.getByRole('status').filter({ hasText: zh.t['groupConcurrency.saved'] }).waitFor();
  await zh.current.filter({ hasText: fill(zh.t['groupConcurrency.currentOwn'], { value: 6 }) }).waitFor({ timeout: SOON_MS });
  check('during the push burst: the same page shows the saved 6 right away', await zh.input.inputValue() === '6');
  await inspect('zh-light-saved', 'light', zh.section);
  await switchGroup(zh, groups.plain);
  await zh.current.filter({ hasText: fill(zh.t['groupConcurrency.currentDefault'], { value: 4 }) }).waitFor({ timeout: SOON_MS });
  await switchGroup(zh, groups.own);
  await zh.current.filter({ hasText: fill(zh.t['groupConcurrency.currentOwn'], { value: 6 }) }).waitFor({ timeout: SOON_MS });
  check('during the push burst: switching to another group and back loads each group\'s value', await zh.input.inputValue() === '6');

  phase = 'hot-admit';
  const hot = await read('hot-admit', 30000);
  check('first group: members five and six start right after the save', hot.active === 6 && hot.admittedAfterSaveMs.every(ms => ms >= 0 && ms < 5000));
  const two = await read('two-groups', 60000);
  check('group set to 6 runs six together; the other group still runs 4 with 2 pending',
    two.own.filter(s => s === 'running').length === 6 && two.plain.filter(s => s === 'running').length === 4 && two.plain.filter(s => s === 'pending').length === 2);
  const plain = await openGroupSettings('zh', 'light', 1280, groups.plain);
  check('the other group still shows the default', await plain.current.innerText() === fill(plain.t['groupConcurrency.currentDefault'], { value: 4 }));
  await plain.context.close();
  await zh.context.close();

  phase = 'dark-and-panel';
  await read('ready-to-clear', 60000);
  const en = await openGroupSettings('en', 'dark', 390, groups.own);
  check('a fresh English, dark, narrow client reads back 6', await en.input.inputValue() === '6'
    && await en.current.innerText() === fill(en.t['groupConcurrency.currentOwn'], { value: 6 }));
  await inspect('en-dark-390', 'dark', en.section);
  await en.context.close();
  const panelView = await openGroupSettings('en', 'dark', 1280, groups.own);
  await panelView.panel.getByRole('button', { name: panelView.t['groups.open'], exact: true }).click();
  await page.locator('[data-group-details-opener]').first().click();
  const details = page.locator('[data-group-details]:visible'); await details.waitFor();
  await details.getByRole('tab', { name: panelView.t['groups.view.settings'], exact: true }).click();
  const side = details.locator('[data-group-settings-concurrency]'); await side.waitFor();
  check('Details panel Settings shows the same control and value', await side.locator('[data-group-concurrency-current]').innerText() === fill(panelView.t['groupConcurrency.currentOwn'], { value: 6 }));
  await inspect('en-dark-details-panel', 'dark', side);

  phase = 'clear';
  await side.getByRole('button', { name: panelView.t['groupConcurrency.useDefault'], exact: true }).click();
  await side.locator('[data-group-concurrency-current]').filter({ hasText: fill(panelView.t['groupConcurrency.currentDefault'], { value: 4 }) }).waitFor({ timeout: SOON_MS });
  check('during the push burst: Use default shows the default on the same page right away', await side.locator('input').inputValue() === '');
  await panelView.context.close();

  const result = await read('result', 60000);
  check('Host fixture checks pass', result.status === 'PASS');
  assert.deepEqual(errors, []);
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'PASS', checks, screenshots, appearance,
    fixture: { waveDefault, hot, two, result }, modelRequests: result.modelRequests, pushes: result.pushes, realModelRequests: 0 }, null, 2));
  console.log(JSON.stringify({ status: 'PASS', dir }));
} catch (error) {
  await page?.screenshot({ path: resolve(dir, 'failure.png') }).catch(() => {});
  if (page && !page.isClosed()) await writeFile(resolve(dir, 'failure-ui.txt'), await page.locator('body').ariaSnapshot()).catch(() => {});
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'FAIL', phase, checks, errors, error: redact(error) }, null, 2));
  console.error(JSON.stringify({ status: 'FAIL', dir, phase, error: redact(error) }));
  process.exitCode = 1;
} finally {
  await browser?.close();
  await host?.stop();
}
