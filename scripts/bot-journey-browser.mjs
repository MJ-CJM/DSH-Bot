// Exercise the shipped Bot creation and profile forms with keyboard and narrow layouts.
// Uses the offline group fixture. Never connect a user profile or a real model.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel, selectBotDirectoryAction } from './deepening/sidebar-session.mjs';
import { auditArtifact } from './p34-artifact.mjs';
import { scratch } from './proactive/worker.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const [mode, archive, snapshot = '.'] = process.argv.slice(2);
assert.equal(mode, '--mock-only');
const artifact = resolve(archive);
const dir = await scratch('bot-journey');
const built = resolve(snapshot);
assert.ok(built === process.cwd() || built.startsWith(`${resolve('.dsh-dev')}/`));
console.log(dir);
const audit = await auditArtifact(built, artifact, dir);
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const cli = process.env.DSH_BOT_CHROMIUM ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const faults = [];
const requests = [];
let host, browser;
try {
  // Register the fixture outside the source package. A plugin entry below
  // packages/dsh-bot can cause DSH to load a second, local client bundle.
  const entry = resolve(dir, 'group-fixture.mjs');
  await writeFile(
    entry,
    'export { inject, apply } from ' +
      JSON.stringify(resolve('packages/dsh-bot/tests/group-reply-fold-profile.mjs')) +
      ';',
  );
  host = await webHost(
    dir,
    'native-bots-workspace',
    artifact,
    entry,
    [
      '- id: cua-runtime',
      '  disabled: true',
      '- id: agent-default-model',
      '  config:',
      '    provider: fold-offline',
      '    model: fixture',
    ],
    { artifactAudit: audit, mockModel: false },
  );
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = host.env.TMPDIR;
  try {
    browser = await chromium.launch({ executablePath: cli, env: host.env, headless: true, chromiumSandbox: true });
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
  for (const [language, colorScheme] of [['en', 'dark'], ['zh', 'light'], ['en', 'light'], ['zh', 'dark']]) {
    const t = JSON.parse(await readFile(resolve(built, `packages/dsh-bot/locale/${language}.json`), 'utf8')).ui;
    const context = await browser.newContext({
      locale: language === 'zh' ? 'zh-CN' : 'en-US',
      viewport: { width: 1240, height: 820 },
      colorScheme,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(18000);
    page.on('pageerror', (error) => faults.push(error.name));
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (/dshBot.*\/(?:createForChat|send|update)$/.test(path)) requests.push(path.split('/').pop());
    });
    await page.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
    );
    await installOverlayHandler(page, () => {});
    await page.goto(host.url, { waitUntil: 'domcontentloaded' });
    await dismissFirstRunOverlays(page, () => {}, 'native-bots-workspace');
    await page.getByRole('navigation').getByRole('button', { name: t['bots.title'], exact: true }).waitFor();
    await openBotsPanel(page, t['bots.title']);
    const bots = page.locator('[data-bots-page]:visible');
    const button = (root, key) => root.getByRole('button', { name: t[key], exact: true });
    await button(bots, 'navigation.myBots').click();
    await bots.locator('[data-bots-create-cta]').click();
    const form = page.locator('form[data-create-bot]');
    const name = form.getByRole('textbox', { name: t['editor.name'], exact: true });
    await name.waitFor();
    assert.ok(await isFocused(name), 'Creation should focus the Bot name');
    await name.fill('Release reviewer');
    await page.setViewportSize({ width: 390, height: 720 });
    await assertFits(form);
    await assertFits(form.locator('footer'));
    await page.screenshot({ animations: 'disabled', path: resolve(dir, `create-${language}-${colorScheme}.png`) });
    const shortcuts = form.getByRole('group', { name: t['editor.defaults'], exact: true }).getByRole('button');
    const tops = await shortcuts.evaluateAll((items) => items.map((element) => element.getBoundingClientRect().top));
    assert.equal(tops.length, 3);
    assert.equal(new Set(tops).size, 1, 'The three defaults should share a row');
    const folder = form.locator('[data-config-field="cwd"]');
    await button(form, 'editor.privateFolder').press('Enter');
    await folder.waitFor();
    assert.ok(await isFocused(folder));
    assert.equal(await form.locator('details[open]').count(), 1);
    await folder.fill('relative/path');
    await button(form, 'editor.advanced').press('Enter');
    await folder.waitFor({ state: 'hidden' });
    await button(form, 'chat.createOnly').press('Enter');
    await folder.waitFor();
    assert.ok(await isFocused(folder));
    assert.equal(await folder.getAttribute('aria-invalid'), 'true');
    await page.keyboard.press('Escape');
    await button(page, 'navigation.keepEditing').click();
    assert.equal(await name.inputValue(), 'Release reviewer');
    assert.equal(await folder.inputValue(), 'relative/path');
    await button(form, 'actions.cancel').click();
    await button(page, 'navigation.discardLeave').click();
    await form.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1240, height: 820 });
    await selectBotDirectoryAction(bots, 'reader-short', t['chat.profile']);
    const card = bots.locator('[data-bot-detail="reader-short"]');
    await button(card, 'card.edit').click();
    const profile = card.locator('[data-bot-profile-editor] form[data-edit-bot]');
    await profile.waitFor();
    assert.equal(await profile.locator('details[open]').count(), 0);
    const summary = profile.locator('[data-compatibility-settings] summary');
    await summary.press('Enter');
    await profile.locator('[data-config-field="model"]').waitFor();
    assert.equal(await profile.locator('details[open]').count(), 1);
    await assertFits(profile);
    await page.screenshot({ animations: 'disabled', path: resolve(dir, `edit-${language}-${colorScheme}.png`) });
    assert.deepEqual(faults, []);
    assert.deepEqual(requests, []);
    assert.equal(await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'), colorScheme);
    console.log('PASS', language, colorScheme,
      '390px creation, keyboard, validation, keep/discard, desktop profile');
    await context.close();
  }
} catch (error) {
  console.error(
    String(error)
      .replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]')
      .slice(0, 420),
    { requests, faults },
  );
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } finally {
    await host?.stop();
  }
}

function isFocused(control) {
  return control.evaluate((element) => element === document.activeElement);
}

async function assertFits(locator) {
  const box = await locator.evaluate((el) => {
    const { left, right } = el.getBoundingClientRect();
    return { left, right, viewport: window.innerWidth, overflow: el.scrollWidth - el.clientWidth };
  });
  assert.ok(box.left >= -1 && box.right <= box.viewport + 1 && box.overflow <= 1, JSON.stringify(box));
}
