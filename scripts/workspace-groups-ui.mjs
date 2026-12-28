import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { homedir } from 'node:os';
import { webHost } from './deepening/b4-web-host.mjs';
import { openSidebarSession, openBotsPanel } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';
const brandOnly = process.argv.includes('--brand-only');
assert.deepEqual(process.argv.slice(2), brandOnly ? ['--mock-only', '--brand-only'] : ['--mock-only']);
const root = process.cwd(); assert.equal(process.env.DSH_HOME, resolve(root, '.dsh-dev'));
const artifactPath = process.env.DSH_BOT_ARTIFACT ? resolve(root, process.env.DSH_BOT_ARTIFACT) : undefined;
const dir = resolve(root, '.dsh-dev/workspace-groups-ui', `${Date.now()}-${process.pid}`); await mkdir(dir, { recursive: true });
const require = createRequire(resolve(root, 'packages/dsh-bot/package.json')), { chromium } = require('playwright-core');
const allMatrix = ['en', 'zh'].flatMap(language => ['light', 'dark'].flatMap(theme => [1360, 390].map(width => ({ language, theme, width }))));
// FILTER=en-light-1360,zh-dark-390 runs only explicitly named debug cases; default remains all eight.
const filter = process.env.FILTER?.trim();
const selectedIds = filter ? [...new Set(filter.split(',').map(value => value.trim()).filter(Boolean))] : undefined;
if (selectedIds) assert.ok(selectedIds.length && selectedIds.every(id => allMatrix.some(item => `${item.language}-${item.theme}-${item.width}` === id)), 'FILTER must be a comma-separated list of exact matrix IDs');
const matrix = selectedIds ? allMatrix.filter(item => selectedIds.includes(`${item.language}-${item.theme}-${item.width}`)) : allMatrix;
const coverage = { mode: selectedIds ? 'filtered-debug' : 'full', scope: brandOnly ? 'group-brand' : 'workspace-flow', totalCases: allMatrix.length, selectedCases: matrix.length, selectedIds, hostBudgetMs: 300000 };

const results = [], pageErrors = []; let host, browser, phase = 'host';
let artifact;
const redact = value => String(value).replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]');
try {
  artifact = { version: JSON.parse(await readFile(resolve(root, 'packages/dsh-bot/package.json'), 'utf8')).version,
    clientSha256: createHash('sha256').update(await readFile(resolve(root, 'packages/dsh-bot/lib/client.js'))).digest('hex') };
  host = await webHost(dir, 'workspace-groups-ui', artifactPath, resolve(root, 'packages/dsh-bot/tests/deepening/b4-web-profile.mjs'));
  if (artifactPath) {
    // webHost audits source→tarball→installed bytes before starting the Web profile.
    const manifest = JSON.parse(await readFile(resolve(dir, 'artifact-manifest.json'), 'utf8'));
    artifact = { ...artifact, tarball: manifest.artifact, tarballSha256: manifest.sha256,
      installedBytesVerified: true, packedClientSha256: manifest.files.find(file => file.file === 'lib/client.js')?.sha256 };
  }
  const fixture = JSON.parse(await readFile(resolve(dir, 'web-fixture.json'), 'utf8'));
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
  const matrixStartedAt = Date.now();
  for (const item of matrix) {
    const caseStartedAt = Date.now();
    const { language, theme, width } = item, id = `${language}-${theme}-${width}`;
    const t = JSON.parse(await readFile(resolve(root, `packages/dsh-bot/locale/${language}.json`), 'utf8')).ui;
    const context = await browser.newContext({ colorScheme: theme, locale: language === 'en' ? 'en-US' : 'zh-CN', viewport: { width: 1360, height: 1000 }, reducedMotion: 'reduce' });
    const page = await context.newPage(); page.setDefaultTimeout(20000);
    page.on('pageerror', error => pageErrors.push(redact(error)));
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    const checks = [], screenshots = [];
    const check = (name, value = true) => { assert.ok(value, `${id}: ${name}`); checks.push(name); };
    const shot = async state => {
      check(`${state}: no viewport overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const colors = await page.evaluate(() => {
        const probe = document.createElement('div'); probe.style.backgroundColor = 'var(--dsw-alias-bg-base)'; probe.style.color = 'var(--dsw-alias-label-primary)';
        document.body.append(probe); const style = getComputedStyle(probe), result = { background: style.backgroundColor, color: style.color }; probe.remove(); return result;
      });
      const rgb = colors.background.match(/[\d.]+/g)?.slice(0, 3).map(Number);
      check(`${state}: actual theme tokens`, rgb?.length === 3 && (theme === 'dark' ? rgb.reduce((a,b) => a+b,0) < 384 : rgb.reduce((a,b) => a+b,0) > 384));
      const file = `${id}-${state}.png`; await page.screenshot({ path: resolve(dir, file), fullPage: true }); screenshots.push({ state, file, colors });
    };
    // Native sidebar navigation is exercised at desktop width, then actual composition is checked at the requested matrix width.
    const openNative = async sessionId => {
      await page.setViewportSize({ width: 1360, height: 1000 });
      await openSidebarSession(page, sessionId, sessionId === fixture.sessions[id] ? id : `Workspace ${id}`);
      await page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]:visible`).waitFor();
      await page.setViewportSize({ width, height: 1000 });
    };
    const openManagement = async () => {
      await page.setViewportSize({ width: 1360, height: 1000 }); await openBotsPanel(page, t['bots.title']);
      const bots = page.locator('[data-bots-page]:visible');
      await bots.getByRole('navigation', { name: t['navigation.sections'], exact: true }).getByRole('button', { name: t['groups.title'], exact: true }).click();
      return bots;
    };
    try {
      await installOverlayHandler(page, () => {}); await page.goto(host.url, { waitUntil: 'domcontentloaded' });
      await dismissFirstRunOverlays(page, () => {}, 'workspace-groups-ui');
      await openNative(fixture.sessions[id]);
      check('ordinary Bot keeps native conversation and is not claimed by group composer', await page.locator('[data-workspace-group-composer]:visible').count() === 0);
      const bots = await openManagement();
      await bots.getByRole('button', { name: t['groups.create'], exact: true }).click();
      const form = bots.getByRole('form', { name: t['groups.create'], exact: true });
      const groupName = `Workspace ${id}`;
      await form.getByRole('textbox', { name: t['groups.name'], exact: true }).fill(groupName);
      check('new group defaults to natural', await form.locator('[data-group-settings-mode]').inputValue() === 'natural');
      const teammate = id === 'en-light-1360' ? 'zh-dark-390' : 'en-light-1360';
      await form.getByRole('checkbox', { name: new RegExp(id) }).check(); await form.getByRole('checkbox', { name: new RegExp(teammate) }).check();
      check('fresh group has no history to share', await form.locator('[data-group-history-consent]').count() === 0);
      await form.getByRole('button', { name: t['groups.createSubmit'], exact: true }).click();
      const groupComposer = page.locator('[data-workspace-group-composer]:visible'); await groupComposer.waitFor();
      const groupRoot = await groupComposer.getAttribute('data-workspace-group-composer'); check('creation opens native workspace root directly', /^group-root-/.test(groupRoot ?? ''));
      const native = page.locator(`[data-conversation-content][data-conversation-session="${groupRoot}"]:visible`); await native.waitFor();
      check('plugin management page no longer owns conversation surface', await page.locator('[data-bots-page]:visible').count() === 0);
      await page.locator(`[data-row-key="session:${groupRoot}"]`).filter({ hasText: groupName }).waitFor({ state: 'attached' });
      await openNative(fixture.sessions[id]); await openNative(groupRoot);
      check('empty group keeps its name and reopens from the native sidebar before any user message');
      await page.setViewportSize({ width, height: 1000 });
      let composer = groupComposer.getByRole('combobox', { name: t['groups.message'], exact: true });
      const question = `Workspace question ${id}`; await composer.fill(`**${question}**`);
      check('plain natural message is sendable', await groupComposer.getByRole('button', { name: t['groups.send'], exact: true }).isEnabled());
      await groupComposer.getByRole('button', { name: t['groups.send'], exact: true }).click();
      const botCards = native.locator('[data-workspace-group-message] [data-group-message]').filter({ hasText: 'DP_LOOPBACK_OK' });
      await botCards.filter({ hasText: 'DP_LOOPBACK_OK' }).first().waitFor();
      // Assert the existing native row after admission; never navigate or issue a new query to repair its title.
      await page.setViewportSize({ width: 1360, height: 1000 });
      await page.locator(`[data-row-key="session:${groupRoot}"]`).filter({ hasText: groupName }).waitFor({ state: 'attached' });
      check('native sidebar session row retains group name after sending');
      const groupMark = page.locator(`[data-row-key="session:${groupRoot}"] [data-group-session-leading] [data-group-avatar="members"]`);
      await groupMark.waitFor();
      check('group sidebar displays the two real member avatars', await groupMark.getAttribute('data-group-avatar-count') === '2' &&
        await groupMark.locator(`[data-bot-avatar][data-bot-id="${id}"]`).count() === 1 &&
        await groupMark.locator(`[data-bot-avatar][data-bot-id="${teammate}"]`).count() === 1);
      const groupHeader = page.locator('[data-group-details-opener]').and(page.getByRole('button', {
        name: `${t['botMode.detailsAndMaterials']} · ${groupName}`, exact: true,
      }));
      check('group header retains the shared three-whale group mark', await groupHeader.locator('[data-bot-brand-part]').count() === 3);
      await page.setViewportSize({ width, height: 1000 });
      const identities = await botCards.evaluateAll(cards => cards.map(card => card.getAttribute('data-group-message')));
      check('every Bot message has one exclusive native card', identities.length > 0 && new Set(identities).size === identities.length);
      for (const messageId of identities) check(`no duplicate renderer for ${messageId}`, await native.locator(`[data-group-message="${messageId}"]`).count() === 1);
      await page.waitForFunction(rootId => {
        const root = document.querySelector(`[data-conversation-content][data-conversation-session="${rootId}"]`);
        if (!root) return false;
        const cards = [...root.querySelectorAll('[data-workspace-group-message] [data-group-message]')].filter(card => card.textContent?.includes('DP_LOOPBACK_OK'));
        const leaves = [...root.querySelectorAll('*')].filter(el => el.textContent?.trim() === 'DP_LOOPBACK_OK' && ![...el.children].some(child => child.textContent?.trim() === 'DP_LOOPBACK_OK'));
        return cards.length > 0 && leaves.length === cards.length;
      }, groupRoot);
      check('native fallback does not render an extra copy of Bot response text');
      check('group composer has no second timeline', await groupComposer.locator('[role="log"]').count() === 0);
      await composer.scrollIntoViewIfNeeded(); await shot('native-group');

      if (brandOnly) {
        await page.setViewportSize({ width: 1360, height: 1000 });
        await groupHeader.click();
        const overview = page.locator('[data-group-details]:visible');
        await overview.waitFor();
        check('group management retains actual member avatars', await overview.locator('[data-group-avatar="members"]').count() > 0);
        await page.setViewportSize({ width, height: 1000 });
        await shot('group-brand-members');
        results.push({ ...item, status: 'PASS', durationMs: Date.now() - caseStartedAt, checks, screenshots });
        await writeFile(resolve(dir, 'progress.json'), JSON.stringify(results, null, 2));
        continue;
      }

      await botCards.first().getByRole('button', { name: t['groups.reply'], exact: true }).click();
      await groupComposer.getByRole('button', { name: t['groups.clearReply'], exact: true }).waitFor();
      const draft = `Preserved group draft ${id}`; await composer.fill(draft);
      await openNative(fixture.sessions[id]);
      check('switching to ordinary Bot releases custom group composer', await page.locator('[data-workspace-group-composer]:visible').count() === 0);
      await openNative(groupRoot);
      composer = page.locator(`[data-workspace-group-composer="${groupRoot}"]:visible`).getByRole('combobox', { name: t['groups.message'], exact: true });
      check('draft survives native session switching', await composer.inputValue() === draft);
      check('reply target survives native session switching', await groupComposer.getByRole('button', { name: t['groups.clearReply'], exact: true }).isVisible());
      await shot('retained-draft');
      await groupComposer.getByRole('button', { name: t['groups.clearReply'], exact: true }).click();
      await openNative(fixture.sessions[id]); await openNative(groupRoot);
      composer = groupComposer.getByRole('combobox', { name: t['groups.message'], exact: true });
      check('explicitly cleared reply does not reappear after session switching', await groupComposer.getByRole('button', { name: t['groups.clearReply'], exact: true }).count() === 0);
      await composer.fill(`@${teammate} A directed follow-up ${id}`);
      check('confirmed group @ is accepted by composer', await groupComposer.getByRole('button', { name: t['groups.send'], exact: true }).isEnabled());
      const beforeMention = await botCards.count(); await groupComposer.getByRole('button', { name: t['groups.send'], exact: true }).click();
      await botCards.nth(beforeMention).waitFor();
      await composer.fill('');
      await groupComposer.locator('input[type="file"]').setInputFiles({ name: `workspace-${id}.txt`, mimeType: 'text/plain', buffer: Buffer.from(`Synthetic workspace attachment ${id}`) });
      await groupComposer.getByText(t['groups.uploaded'], { exact: false }).waitFor();
      await openNative(fixture.sessions[id]); await openNative(groupRoot);
      composer = groupComposer.getByRole('combobox', { name: t['groups.message'], exact: true });
      await groupComposer.getByRole('list', { name: t['groups.attachments'], exact: true }).locator('li > span')
        .filter({ hasText: `workspace-${id}.txt` }).waitFor();
      await groupComposer.getByText(t['groups.uploaded'], { exact: false }).waitFor();
      check('accepted upload receipt survives switching away and back', await groupComposer.getByRole('button', { name: t['groups.send'], exact: true }).isEnabled());
      const filename = `workspace-${id}.txt`;
      const openAttachment = t['groups.openAttachment'].replace('{name}', filename);
      const attachmentButtons = native.locator('[data-group-author="user"]').getByRole('list', { name: t['groups.attachments'], exact: true })
        .getByRole('button', { name: openAttachment, exact: true });
      await groupComposer.getByRole('button', { name: t['groups.send'], exact: true }).click();
      await attachmentButtons.first().waitFor();
      check('attachment-only input has one filename and open action in the sent user card', await attachmentButtons.count() === 1);
      const attachmentMessageId = await attachmentButtons.first().evaluate(button => button.closest('[data-group-message]')?.getAttribute('data-group-message'));
      check('attachment-only input has a native group message identity', attachmentMessageId);
      await groupComposer.getByRole('list', { name: t['groups.attachments'], exact: true }).waitFor({ state: 'hidden' });
      check('accepted receipt is cleared from the draft'); await shot('native-attachment');

      await page.setViewportSize({ width: 1360, height: 1000 });
      await page.getByRole('tab', { name: t['groups.manage'], exact: true }).click();
      const management = page.locator('[data-group-view="dsh-bot-group-management"]:visible'); await management.waitFor();
      check('native group management view does not add a conversation surface', await management.locator('textarea,[role="log"],[data-group-message]').count() === 0);
      await page.getByRole('tab', { name: language === 'zh' ? '对话' : 'Chat', exact: true }).click();
      await page.locator(`[data-workspace-group-composer="${groupRoot}"]:visible`).waitFor();
      await openNative(fixture.sessions[id]); await openNative(groupRoot); check('native sidebar opens the registered group session');
      await attachmentButtons.first().waitFor();
      check('native history reopens the same attachment input exactly once', await attachmentButtons.count() === 1 &&
        attachmentMessageId === await attachmentButtons.first().evaluate(button => button.closest('[data-group-message]')?.getAttribute('data-group-message')));
      await shot('sidebar-reopened');

      // Create an unshared synthetic Bot just for deletion; never remove the shared matrix participants.
      await page.setViewportSize({ width: 1360, height: 1000 }); await openBotsPanel(page, t['bots.title']);
      const panel = page.locator('[data-bots-page]:visible');
      await panel.getByRole('navigation', { name: t['navigation.sections'], exact: true }).getByRole('button', { name: t['navigation.myBots'], exact: true }).click();
      await panel.getByRole('button', { name: t['bots.create'], exact: true }).click();
      const create = page.getByRole('dialog', { name: t['bots.create'], exact: true });
      const deleteName = `Synthetic delete-${id}`;
      await create.getByRole('textbox', { name: t['editor.name'], exact: true }).fill(deleteName);
      await create.getByRole('button', { name: t['chat.createAndChat'], exact: true }).click(); await create.waitFor({ state: 'hidden' });
      await openBotsPanel(page, t['bots.title']);
      const botRow = panel.locator('[data-directory-kind="bot"]').filter({ has: page.getByRole('button', { name: deleteName, exact: true }) });
      await botRow.waitFor();
      const deleteBot = async () => {
        await botRow.getByRole('button', { name: `${t['card.more']} ${deleteName}`, exact: true }).click();
        await page.getByRole('menuitem', { name: t['actions.delete'], exact: true }).click();
      };
      await page.setViewportSize({ width, height: 1000 }); await deleteBot();
      const dialog = page.getByRole('dialog', { name: t['delete.title'], exact: true });
      const session = dialog.getByRole('checkbox', { name: t['delete.session'], exact: true });
      const memories = dialog.getByRole('checkbox', { name: t['delete.memories'], exact: true });
      const home = dialog.getByRole('checkbox', { name: t['delete.home'], exact: true });
      check('deletion keeps the native session, memories and private folder by default',
        !await session.isChecked() && !await memories.isChecked() && !await home.isChecked());
      await memories.check();
      check('memory selection is independent', !await session.isChecked() && await memories.isChecked() && !await home.isChecked());
      await dialog.getByRole('button', { name: t['actions.cancel'], exact: true }).click(); check('cancelled Bot remains', await botRow.isVisible());
      await deleteBot(); await dialog.waitFor();
      check('cancelled deletion choices are reset', !await memories.isChecked());
      await shot('delete-confirmation');
      await dialog.getByRole('button', { name: t['actions.delete'], exact: true }).click(); await dialog.waitFor({ state: 'hidden' });
      await botRow.waitFor({ state: 'detached' }); check('confirmed synthetic Bot removed');
      results.push({ ...item, status: 'PASS', durationMs: Date.now() - caseStartedAt, checks, screenshots }); await writeFile(resolve(dir, 'progress.json'), JSON.stringify(results, null, 2));
    } catch (error) {
      const file = `${id}-failure.png`; await page.screenshot({ path: resolve(dir, file), fullPage: true }).catch(() => {});
      await writeFile(resolve(dir, `${id}-failure-aria.txt`), redact(await page.locator('body').ariaSnapshot()));
      results.push({ ...item, status: 'FAIL', durationMs: Date.now() - caseStartedAt, checks, screenshots, error: redact(error), failureScreenshot: file }); throw error;
    } finally { await context.close(); }
  }
  assert.deepEqual(pageErrors, []);
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'PASS', results, pageErrors, realModelRequests: 0, loopbackRequests: host.requests(), isolatedHost: true, chromiumSandbox: true, artifact, coverage: { ...coverage, matrixElapsedMs: Date.now() - matrixStartedAt }, sidebarNavigationWidth: 1360 }, null, 2));
  console.log(JSON.stringify({ status: 'PASS', dir, matrixMode: coverage.mode, cases: results.length, screenshots: results.flatMap(result => result.screenshots).length }));
} catch (error) {
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'FAIL', phase, coverage, results, pageErrors, error: redact(error), stack: redact(error.stack), realModelRequests: 0, artifact }, null, 2));
  console.error(JSON.stringify({ status: 'FAIL', phase, dir, error: redact(error) })); process.exitCode = 1;
} finally { await browser?.close(); await host?.stop(); }
