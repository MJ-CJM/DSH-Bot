// Two independent shipped web clients sharing an isolated local DSH Host.
// Uses the offline group fixture. Never connect a user profile or a real model.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel, selectBotDirectoryAction } from './deepening/sidebar-session.mjs';
import { auditArtifact } from './p34-artifact.mjs';
import { scratch } from './proactive/worker.mjs';
import { openGroupFromDirectory, prepareGroupPage } from './deepening/group-browser-ready.mjs';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const [mode, archive, snapshot = '.'] = process.argv.slice(2);
assert.equal(mode, '--mock-only');
const artifact = resolve(archive);
const dir = await scratch('group-preflight');
const built = resolve(snapshot);
assert.ok(built === process.cwd() || built.startsWith(`${resolve('.dsh-dev')}/`));
console.log(dir);
const audit = await auditArtifact(built, artifact, dir);
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const cli = process.env.DSH_BOT_CHROMIUM ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const pages = [];
const faults = [];
const sent = [];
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
  const { rootSession } = JSON.parse(await readFile(resolve(dir, 'fixture.json'), 'utf8'));
  const runtime = execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8', env: host.env }).trim();
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = host.env.TMPDIR;
  try {
    browser = await chromium.launch({ executablePath: cli, env: host.env, headless: true, chromiumSandbox: true });
  } finally {
    if (previous === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = previous;
  }
  for (const language of ['en', 'zh']) {
    const t = JSON.parse(await readFile(resolve(built, `packages/dsh-bot/locale/${language}.json`), 'utf8')).ui;
    const context = await browser.newContext({
      locale: language === 'zh' ? 'zh-CN' : 'en-US',
      viewport: { width: language === 'zh' ? 1350 : 970, height: 820 },
      colorScheme: language === 'zh' ? 'light' : 'dark',
    });
    const page = await context.newPage();
    page.setDefaultTimeout(18000);
    page.on('pageerror', (error) => faults.push(error.name));
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (/dshBot\.groups\/(?:previewSend|send)$/.test(path)) sent.push(path.split('/').pop());
    });
    await page.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
    );
    await page.goto(host.url, { waitUntil: 'domcontentloaded' });
    if (await prepareGroupPage(page, { runtime, firstEnglishClient: language === 'en', checkpoint: 'native-bots-workspace' })) {
      console.log('GROUP_PREFLIGHT_ONBOARDING_COMPLETE');
    }
    await page.getByRole('navigation').getByRole('button', { name: t['bots.title'], exact: true }).waitFor();
    await openBotsPanel(page, t['bots.title']);
    const bots = page.locator('[data-bots-page]:visible');
    await bots.getByRole('button', { name: t['groups.title'], exact: true }).click();
    const group = bots.locator('[data-directory-kind="group"]:visible').first();
    const launch = group.locator('[data-group-directory-chat]:visible');
    const composer = page.locator(`[data-workspace-group-composer="${rootSession}"]:visible`);
    const input = composer.locator('textarea:visible');
    await openGroupFromDirectory(page, launch, null, input, opened =>
      console.log('GROUP_PREFLIGHT_OPEN', language, JSON.stringify(opened)));
    pages.push({ page, composer, input });
    console.log('PASS', language, 'client connected');
  }
  const [a, b] = pages;
  const text = 'Synthetic preflight message';
  await a.page.bringToFront();
  await a.input.click();
  await a.input.pressSequentially(text);
  assert.equal(await a.input.inputValue(), text);
  await b.page.bringToFront();
  await b.page.locator('[data-group-details-opener]').first().click();
  const details = b.page.locator('[data-group-details]:visible');
  const zh = JSON.parse(await readFile(resolve(built, 'packages/dsh-bot/locale/zh.json'), 'utf8')).ui;
  await details.getByRole('tab', { name: zh['groups.view.settings'], exact: true }).click();
  await details.locator('[data-group-default-reply]').waitFor();
  await b.page.screenshot({ path: resolve(dir, 'settings-zh.png'), animations: 'disabled' });
  await details.locator('[data-group-default-reply]').selectOption('member');
  await details.locator('[data-group-default-member]').selectOption({ label: 'reader-short' });
  await details.locator('[data-group-default-save]').click();
  const alert = a.composer.locator('[data-group-preview-change]');
  await a.page.bringToFront();
  await a.composer.getByText('reader-short', { exact: true }).first().waitFor();
  assert.equal(await a.input.inputValue(), text);
  await alert.waitFor();
  assert.match(await alert.innerText(), /reader-short/);
  assert.match(await alert.innerText(), /reader-alpha/);
  assert.equal(await a.composer.getByRole('button', { name: 'Send', exact: true }).isDisabled(), true);
  assert.equal(await a.input.inputValue(), text);
  await a.input.press('Enter');
  assert.equal(await a.input.inputValue(), text);
  assert.deepEqual(sent, []);
  // A narrow English session must retain both the decision and draft while
  // the user tabs to confirmation. Enter there must not submit the form.
  await a.page.setViewportSize({ width: 390, height: 720 });
  const confirm = alert.getByRole('button');
  await confirm.waitFor();
  const bounds = await confirm.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 391, 'Confirmation extends outside viewport');
  assert.ok(await alert.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'Preview text overflows');
  await a.input.focus();
  for (let n = 0; n < 12 && !(await confirm.evaluate((el) => el === document.activeElement)); n++) {
    await a.page.keyboard.press('Tab');
  }
  assert.ok(await confirm.evaluate((el) => el === document.activeElement), 'Confirmation unreachable by keyboard');
  await a.page.keyboard.press('Enter');
  await alert.waitFor({ state: 'hidden' });
  assert.equal(await a.input.inputValue(), text);
  assert.deepEqual(sent, []);
  console.log('PASS changed audience blocked, draft preserved, confirmation alone does not send');
  let release;
  const ready = new Promise((resolve) => {
    release = resolve;
  });
  await a.page.route(
    (url) => url.pathname.endsWith('/dshBot.groups/previewSend'),
    async (route) => {
      await ready;
      await route.fallback();
    },
  );
  try {
    await a.input.press('Enter');
    const status = a.composer.locator('[data-group-submitting][role=status]');
    await status.waitFor();
    assert.match(await status.innerText(), /Submitting/);
    assert.ok(await a.composer.getByRole('button', { name: 'Send', exact: true }).isDisabled());
  } finally {
    release();
  }
  await a.page.locator('[data-group-author=bot]').filter({ hasText: '已就绪。' }).first().waitFor();
  assert.equal(await a.input.inputValue(), '');
  assert.equal(await a.page.locator('[data-group-author=bot]').count(), 1);
  assert.deepEqual(sent, ['previewSend', 'send']);
  assert.deepEqual(faults, []);
  await a.composer.locator('[data-group-submitting]').waitFor({ state: 'hidden' });
  await a.page.screenshot({ path: resolve(dir, 'message-en.png'), animations: 'disabled' });
  console.log('PASS narrow keyboard confirmation and pending submission status');
  console.log('PASS one preflight, one send, one fixed member reply');
  // Change only member roles, keeping the membership and draft fixed.
  await b.page.bringToFront();
  const rule = details.locator('[data-group-default-reply]');
  await rule.selectOption('automatic');
  await details.locator('[data-group-default-save]').click();
  await details.getByText(zh['groups.replyPicker.savedNotice'], { exact: true }).waitFor();
  await details.getByRole('tab', { name: zh['groups.view.members'], exact: true }).click();
  const updateRoles = async (first, second) => {
    await details.locator('[data-group-edit-members]').click();
    const form = b.page.locator('[data-roster-management]:visible');
    await form.locator('[data-roster-member-role="reader-alpha"]').fill(first);
    await form.locator('[data-roster-member-role="reader-beta"]').fill(second);
    await form.locator('[data-roster-save]').click();
    await form.waitFor({ state: 'hidden' });
  };
  await updateRoles('forecast', 'accounting');
  await a.page.bringToFront();
  await a.input.fill('forecast');
  const picker = a.composer.locator('[data-group-reply-picker]');
  await picker.filter({ hasText: 'reader-alpha' }).waitFor();
  // A background refresh can finish between the programmatic fill and the
  // first paint. Start with a fresh draft after the default has converged.
  await a.input.fill('');
  await a.input.fill('forecast');
  await alert.waitFor({ state: 'hidden' });
  await b.page.bringToFront();
  await updateRoles('accounting', 'forecast');
  await a.page.bringToFront();
  await alert.waitFor();
  assert.match(await alert.innerText(), /reader-alpha/);
  assert.match(await alert.innerText(), /reader-beta/);
  await a.input.press('Enter');
  assert.equal(await a.input.inputValue(), 'forecast');
  assert.ok(await a.composer.getByRole('button', { name: 'Send', exact: true }).isDisabled());
  await alert.getByRole('button').click();
  await alert.waitFor({ state: 'hidden' });
  assert.equal(await a.input.inputValue(), 'forecast');
  assert.deepEqual(sent, ['previewSend', 'send']);
  assert.deepEqual(faults, []);
  console.log('PASS role reassignment changes automatic recipient without sending');
  // Editing a Bot's public profile can redirect automatic selection even
  // though the group's own revision and the text have not changed.
  await a.input.fill('warehouse');
  await picker.filter({ hasText: 'reader-alpha' }).waitFor();
  await alert.waitFor({ state: 'hidden' });
  await b.page.bringToFront();
  await openBotsPanel(b.page, zh['bots.title']);
  const panel = b.page.locator('[data-bots-page]:visible');
  await panel.getByRole('button', { name: zh['navigation.myBots'], exact: true }).click();
  await selectBotDirectoryAction(panel, 'reader-short', zh['chat.profile']);
  await panel
    .locator('[data-bot-detail="reader-short"]')
    .getByRole('button', { name: zh['card.edit'], exact: true })
    .click();
  const description = b.page.getByRole('textbox', { name: zh['editor.description'], exact: true });
  await description.fill('warehouse');
  await b.page.getByRole('button', { name: zh['editor.save'], exact: true }).click();
  // The embedded profile editor stays open after a successful save.
  // Verify the change at the other end, not by assuming a dialog closes.
  await a.page.bringToFront();
  await alert.waitFor();
  assert.match(await alert.innerText(), /reader-alpha/);
  assert.match(await alert.innerText(), /reader-short/);
  await a.input.press('Enter');
  assert.equal(await a.input.inputValue(), 'warehouse');
  assert.ok(await a.composer.getByRole('button', { name: 'Send', exact: true }).isDisabled());
  assert.deepEqual(sent, ['previewSend', 'send']);
  assert.deepEqual(faults, []);
  console.log('PASS profile description redirects automatic choice without sending');
} catch (error) {
  console.error(
    String(error)
      .replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]')
      .slice(0, 420),
    { sent, faults },
  );
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
  } finally {
    await host?.stop();
  }
}
