// Desktop 2026-12-02: group tabs must all fit (Materials was hidden past an invisible scroll edge),
// management offers Materials, and the details panel lists it. Isolated Host, loopback model only.
// Usage: DSH_HOME="$PWD/.dsh-dev" DSH_BOT_ARTIFACT=<tgz> node scripts/group-tabs-browser.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

const root = process.cwd(); assert.equal(process.env.DSH_HOME, resolve(root, '.dsh-dev'));
assert.ok(process.env.DSH_BOT_ARTIFACT, 'Set DSH_BOT_ARTIFACT to the candidate .tgz');
const artifactPath = resolve(root, process.env.DSH_BOT_ARTIFACT);
const dir = resolve(root, '.dsh-dev/group-tabs-browser', `${Date.now()}-${process.pid}`); await mkdir(dir, { recursive: true });
const require = createRequire(resolve(root, 'packages/dsh-bot/package.json')), { chromium } = require('playwright-core');
// The web fixture creates Bots named after these four cases.
const matrix = ['zh-light-1360', 'zh-dark-1360', 'en-light-1360', 'en-dark-1360'];
const results = [], pageErrors = []; let host, browser, phase = 'host';
const redact = value => String(value).replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]');
try {
  host = await webHost(dir, 'group-tabs-browser', artifactPath, resolve(root, 'packages/dsh-bot/tests/deepening/b4-web-profile.mjs'),
    ['- id: cua-runtime', '  disabled: true']);
  phase = 'browser';
  const cache = resolve(homedir(), 'Library/Caches/ms-playwright'), releases = await readdir(cache).catch(() => []);
  const candidates = releases.filter(name => /^chromium_headless_shell-\d+$/.test(name)).sort().reverse()
    .flatMap(name => ['arm64', 'x64'].map(arch => resolve(cache, name, `chrome-headless-shell-mac-${arch}`, 'chrome-headless-shell')));
  const executablePath = process.env.DSH_BOT_CHROMIUM ?? candidates.find(existsSync) ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  await access(executablePath);
  const previousTmp = process.env.TMPDIR; process.env.TMPDIR = host.env.TMPDIR;
  try { browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true, env: host.env, timeout: 30000 }); }
  finally { if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp; }
  phase = 'matrix';
  for (const id of matrix) {
    const [language, theme] = id.split('-');
    const t = JSON.parse(await readFile(resolve(root, `packages/dsh-bot/locale/${language}.json`), 'utf8')).ui;
    const context = await browser.newContext({ colorScheme: theme, locale: language === 'en' ? 'en-US' : 'zh-CN', viewport: { width: 1360, height: 1000 }, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.setDefaultTimeout(20000);
    page.on('pageerror', error => pageErrors.push(redact(error)));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const checks = [], screenshots = [];
    const check = (name, value = true) => { assert.ok(value, `${id}: ${name}`); checks.push(name); };
    const shot = async state => { const file = `${id}-${state}.png`; await page.screenshot({ path: resolve(dir, file) }); screenshots.push(file); };
    // All tabs inside the list's own box, nothing scrolled out of sight.
    const tabsFit = async scope => {
      const list = scope.getByRole('tablist').first();
      const expected = ['groups.view.members', 'botMode.materials', 'groups.view.settings'].map(key => t[key]);
      for (const name of expected) {
        const tab = list.getByRole('tab', { name, exact: true });
        await tab.waitFor({ state: 'visible' });
        assert.equal(await tab.count(), 1, name);
        assert.ok(await tab.isVisible(), name);
      }
      return list.evaluate(list => {
      const box = list.getBoundingClientRect(), tabs = [...list.querySelectorAll('[role="tab"]')];
      return { count: tabs.length, overflow: list.scrollWidth - list.clientWidth, width: Math.round(box.width),
        inside: tabs.every(tab => { const r = tab.getBoundingClientRect(); return r.width > 0 && r.left >= box.left - 1 && r.right <= box.right + 1; }) };
      });
    };
    try {
      await installOverlayHandler(page, () => {}); await page.goto(host.url, { waitUntil: 'domcontentloaded' });
      await dismissFirstRunOverlays(page, () => {}, 'group-tabs-browser');
      await openBotsPanel(page, t['bots.title']);
      const bots = page.locator('[data-bots-page]:visible');
      await bots.getByRole('navigation', { name: t['navigation.sections'], exact: true }).getByRole('button', { name: t['groups.title'], exact: true }).click();
      await bots.getByRole('button', { name: t['groups.create'], exact: true }).first().click();
      const form = bots.getByRole('form', { name: t['groups.create'], exact: true });
      const groupName = `Tabs ${id}`;
      await form.getByRole('textbox', { name: t['groups.name'], exact: true }).fill(groupName);
      const teammate = id === 'en-light-1360' ? 'zh-dark-1360' : 'en-light-1360';
      await form.getByRole('checkbox', { name: new RegExp(id) }).check(); await form.getByRole('checkbox', { name: new RegExp(teammate) }).check();
      const consent = form.getByRole('checkbox', { name: t['groups.historyConsent'], exact: true });
      if (await consent.count()) await consent.check();
      await form.getByRole('button', { name: t['groups.createSubmit'], exact: true }).click();
      const native = page.locator('[data-conversation-content]:visible'); await native.first().waitFor();
      await page.locator('[data-row-key^="session:group-root-"]').filter({ hasText: groupName }).waitFor({ state: 'attached' });
      // Group management: five equal tabs, Materials among them.
      await page.getByRole('tab', { name: t['groups.manage'], exact: true }).click();
      const management = page.locator('[data-group-view="dsh-bot-group-management"]:visible'); await management.waitFor();
      const managed = await tabsFit(management);
      check(`management shows all three tabs inside the view ${JSON.stringify(managed)}`, managed.count === 3 && managed.inside && managed.overflow <= 1);
      await management.getByRole('tab', { name: t['botMode.materials'], exact: true }).click();
      await management.locator('[data-group-materials]').waitFor();
      check('management Materials opens the materials list');
      await shot('management-materials');
      // Details panel next to the chat, with the left sidebar open (the narrow case seen on the desktop).
      await page.getByRole('tab', { name: language === 'zh' ? '对话' : 'Chat', exact: true }).click();
      const opener = page.locator('[data-group-details-opener]').first(); await opener.click();
      const details = page.locator('[data-group-details]:visible'); await details.waitFor();
      const panel = await tabsFit(details);
      let narrow;
      check(`details panel shows all three tabs inside the panel ${JSON.stringify(panel)}`, panel.count === 3 && panel.inside && panel.overflow <= 1);
      await details.getByRole('tab', { name: t['botMode.materials'], exact: true }).click();
      await details.locator('[data-group-materials]').waitFor();
      check('details Materials opens the materials list');
      await shot('details-materials');
      // The desktop panel was far narrower; pin the panel to 300px and measure again.
      await details.evaluate(element => { element.style.width = '300px'; element.style.maxWidth = '300px'; });
      narrow = await tabsFit(details);
      check(`a 300px details panel still shows all three tabs ${JSON.stringify(narrow)}`, narrow.count === 3 && narrow.inside && narrow.overflow <= 1);
      await details.screenshot({ path: resolve(dir, `${id}-details-300px.png`) }); screenshots.push(`${id}-details-300px.png`);
      // The group's own header label follows the language of a built-in team; this fixture has none, so it may follow the Host locale.
      check('no page overflow', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      results.push({ id, status: 'PASS', checks, screenshots, managed, panel, narrow });
    } catch (error) {
      const file = `${id}-failure.png`; await page.screenshot({ path: resolve(dir, file), fullPage: true }).catch(() => {});
      await writeFile(resolve(dir, `${id}-failure-aria.txt`), redact(await page.locator('body').ariaSnapshot()));
      results.push({ id, status: 'FAIL', checks, screenshots, error: redact(error), failureScreenshot: file }); throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(pageErrors, []);
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'PASS', results, pageErrors, realModelRequests: 0 }, null, 2));
  console.log(JSON.stringify({ status: 'PASS', dir, cases: results.length }));
} catch (error) {
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'FAIL', phase, results, pageErrors, error: redact(error) }, null, 2));
  console.error(JSON.stringify({ status: 'FAIL', phase, dir, error: redact(error) })); process.exitCode = 1;
} finally { await browser?.close(); await host?.stop(); }
