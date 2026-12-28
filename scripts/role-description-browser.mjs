// Isolated real Host + shipped Client: the Bot panel's role description (角色说明) has one name and one place.
// A role proposed in chat whose save was not approved shows as "not saved" with the same edit entry; saving it from
// the panel shows it in place and the next turn's model request carries it; Dismiss reaches the Host.
// Scripted in-process model only (see packages/dsh-bot/tests/role-description-profile.mjs); no network, no credentials.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { webHost } from './deepening/b4-web-host.mjs';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.deepEqual(process.argv.slice(2), ['--mock-only']);
const root = process.cwd();
assert.equal(process.env.DSH_HOME, resolve(root, '.dsh-dev'));
const dir = resolve(root, '.dsh-dev/role-description', `${Date.now()}-${process.pid}`);
await mkdir(resolve(dir, 'screens'), { recursive: true });
const { chromium } = createRequire(resolve(root, 'packages/dsh-bot/package.json'))('playwright-core');
// Same text as packages/dsh-bot/tests/role-description-profile.mjs (not imported: it installs a network guard).
const INTRO = '帮你整理周报', PROPOSED = '你是 REA，研究助理。回答前先核对来源，并注明出处。', ADDED = '每周五整理一次本周进展。';
const DISMISSED = 'A proposal the user dismisses.';
const SOON_MS = 3000;
const redact = value => String(value).replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]');
const fill = (template, params) => template.replace(/\{(\w+)\}/g, (match, name) => name in params ? String(params[name]) : match);
const signal = name => writeFile(resolve(dir, `${name}.json`), JSON.stringify({ at: Date.now() }));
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
const checks = [], errors = [], consoleErrors = [], screenshots = [], appearance = [];
const check = (name, value) => { assert.ok(value, name); checks.push(name); };
let host, browser, page, phase = 'host';
try {
  const artifact = process.env.DSH_BOT_ARTIFACT && resolve(process.env.DSH_BOT_ARTIFACT);
  host = await webHost(dir, 'role-description', artifact, resolve(root, 'packages/dsh-bot/tests/role-description-profile.mjs'));
  const cache = resolve(homedir(), 'Library/Caches/ms-playwright');
  const candidates = (await readdir(cache).catch(() => [])).filter(name => /^chromium_headless_shell-\d+$/.test(name)).sort().reverse()
    .flatMap(name => ['arm64', 'x64'].map(arch => resolve(cache, name, `chrome-headless-shell-mac-${arch}`, 'chrome-headless-shell')));
  // Same browser discovery as the other isolated Web checks; a fresh context, never a user profile.
  const executablePath = process.env.DSH_BOT_CHROMIUM ?? candidates.find(existsSync) ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  await access(executablePath);
  const previousTmp = process.env.TMPDIR; process.env.TMPDIR = host.env.TMPDIR;
  try { browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true, env: host.env }); }
  finally { if (previousTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previousTmp; }
  const ready = await read('ready', 120000);

  /** REA's main chat → its details badge → the compact preview, optionally moved into the right sidebar. */
  async function openPanel(language, theme, width, sidebar) {
    const t = JSON.parse(await readFile(resolve(root, `packages/dsh-bot/locale/${language}.json`), 'utf8')).ui;
    const context = await browser.newContext({ colorScheme: theme, locale: language === 'zh' ? 'zh-CN' : 'en-US',
      viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    page = await context.newPage(); page.setDefaultTimeout(20000);
    page.on('pageerror', error => errors.push(redact(error)));
    page.on('console', message => { if (message.type() === 'error') consoleErrors.push(redact(message.text())); });
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await installOverlayHandler(page, () => {});
    await page.goto(host.url, { waitUntil: 'domcontentloaded' });
    await dismissFirstRunOverlays(page, () => {}, 'role-description');
    await openSidebarSession(page, ready.sessionId);
    await page.getByRole('button', { name: fill(t['badge.open'], { name: 'REA' }), exact: true }).click();
    // A Bot's own chat opens its details in the right sidebar; other surfaces use the compact preview first.
    const dialog = page.getByRole('dialog', { name: t['botPanel.title'], exact: true });
    let panel = page.locator('[data-bot-panel="rea"]:visible').first();
    await panel.waitFor();
    if (sidebar && await dialog.isVisible()) {
      await panel.getByRole('button', { name: t['botPanel.openSidebar'], exact: true }).click();
      await dialog.waitFor({ state: 'hidden' });
      panel = page.locator('[data-bot-panel="rea"]:visible').first();
      await panel.waitFor();
    }
    if (width !== 1280) await page.setViewportSize({ width, height: 900 });
    const profileTab = panel.getByRole('tab', { name: t['detail.materials'], exact: true });
    await profileTab.focus();
    await profileTab.press('Enter');
    const workspace = panel.locator('[data-bot-materials="rea"]');
    await workspace.getByRole('treeitem', { name: 'SOUL.md', exact: true }).waitFor();
    check(`${language}/${theme}/${width}: folder and five files belong to REA`,
      await workspace.getByRole('treeitem').count() === 6
      && await workspace.getByRole('treeitem', { name: 'memory', exact: true }).getAttribute('aria-expanded') === 'false');
    check(`${language}/${theme}/${width}: tree fits its panel`,
      await workspace.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await workspace.screenshot({ animations: 'disabled', path: resolve(dir, 'screens', `files-${language}-${theme}-${width}.png`) });
    await workspace.getByRole('treeitem', { name: 'CLAUDE.md', exact: true }).click();
    const editor = workspace.locator('[data-bot-file="CLAUDE.md"]');
    await editor.getByText('@AGENTS.md', { exact: true }).waitFor();
    if (language === 'zh' && theme === 'light') await page.screenshot({ animations: 'disabled',
      path: resolve(dir, 'screens', `file-editor-zh-${width}.png`) });
    await editor.getByRole('button', { name: 'AGENTS.md', exact: true }).click();
    const agentsFile = workspace.locator('[data-bot-file="AGENTS.md"]');
    await agentsFile.locator('pre').filter({ hasText: 'REA' }).waitFor();
    await agentsFile.getByRole('textbox', { name: t['files.workInstructions'], exact: true }).waitFor();
    await panel.getByRole('tab', { name: t['botPanel.overview'], exact: true }).click();
    const role = panel.locator('[data-bot-role]:visible').first();
    return { t, context, panel, role, notice: role.locator('[data-bot-role-unsaved]'), text: role.locator('[data-bot-role-text]') };
  }

  phase = 'save';
  let view = await openPanel('zh', 'light', 1280, true);
  let { t } = view;
  check('one name: the panel, the Bots page and the editor all call it 角色说明',
    t['botPanel.role'] === '角色说明' && t['persona.title'] === t['botPanel.role'] && t['editor.persona'] === t['botPanel.role']);
  check('the sidebar header shows the one-line intro', (await view.panel.locator('header').first().innerText()).includes(INTRO));
  check('the role description is visible, not folded, with Edit beside it',
    await view.role.getByRole('heading', { name: t['botPanel.role'], exact: true }).isVisible()
    && await view.role.locator('xpath=ancestor::details').count() === 0
    && await view.role.getByRole('button', { name: t['botPanel.roleEdit'], exact: true }).isVisible());
  await view.notice.waitFor({ timeout: SOON_MS });
  check('a chat proposal that was not approved says the role is not saved and shows the text',
    (await view.notice.innerText()).includes(t['botPanel.roleUnsaved']) && (await view.notice.innerText()).includes(PROPOSED));
  check('the role itself still reads as unset', (await view.text.innerText()).trim() === t['botPanel.roleEmpty']);
  await view.panel.getByRole('tab', { name: t['detail.materials'], exact: true }).click();
  const files = view.panel.locator('[data-bot-materials="rea"]');
  await files.getByRole('treeitem', { name: 'SOUL.md', exact: true }).click();
  const soul = files.locator('[data-bot-file="SOUL.md"]');
  await soul.getByRole('button', { name: t['botPanel.roleUnsavedEdit'], exact: true }).click();
  const textarea = soul.getByRole('textbox', { name: 'SOUL.md' });
  check('SOUL.md accepts the role proposed in chat', await textarea.inputValue() === PROPOSED);
  await textarea.fill(`${PROPOSED}\n${ADDED}`);
  await soul.getByRole('button', { name: t['files.save'], exact: true }).click();
  await files.locator('[data-bot-file="SOUL.md"][aria-busy="false"]').waitFor();
  await read('saved');
  await view.panel.getByRole('tab', { name: t['botPanel.overview'], exact: true }).click();
  await view.text.filter({ hasText: ADDED }).waitFor({ timeout: SOON_MS });
  check('file save updates the overview and clears the accepted proposal', await view.notice.count() === 0);
  await read('saved');
  await page.screenshot({ animations: 'disabled', path: resolve(dir, 'screens', 'zh-light-1280-sidebar-saved.png') });

  phase = 'dismiss';
  await signal('propose');
  await read('proposed');
  await view.notice.filter({ hasText: DISMISSED }).waitFor({ timeout: SOON_MS });
  check('a new not-saved proposal arrives by Host push without a reload', (await view.notice.innerText()).includes(DISMISSED));
  await view.notice.getByRole('button', { name: t['botPanel.roleUnsavedDismiss'], exact: true }).click();
  await view.notice.waitFor({ state: 'detached', timeout: SOON_MS });
  await read('dismissed');
  check('Dismiss removes the notice and keeps the saved role', (await view.text.innerText()).includes(ADDED));

  phase = 'sidebar-navigation';
  const tab = key => view.panel.getByRole('tab', { name: t[key], exact: true });
  await tab('botPanel.messages').click();
  // Simulate history arriving after the click without creating extra Bot messages.
  await view.panel.locator('[data-message-overview]').evaluate(el => { el.style.minHeight = '200vh'; });
  const scrolled = await view.panel.getByRole('tabpanel').evaluate(el => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
  });
  check('long message history scrolls inside the selected section', scrolled);
  // Check hit testing before Playwright can scroll a clipped tab back into view.
  check('Overview stays clickable at the end of message history', await tab('botPanel.overview').evaluate(el => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  }));
  await tab('botPanel.overview').click();
  check('returning from Messages shows the saved role', await view.text.isVisible() && (await view.text.innerText()).includes(ADDED));

  phase = 'full-settings';
  await view.panel.getByRole('button', { name: t['botPanel.settings'], exact: true }).click();
  const detail = page.locator('[data-bot-detail="rea"]:visible');
  await detail.getByRole('tab', { name:t['detail.overview'], exact:true }).click();
  const persona = detail.locator('[data-bot-persona="rea"]');
  await persona.waitFor();
  check('Full settings shows the same text under the same name',
    (await persona.locator('h2').innerText()).trim() === t['botPanel.role'] && (await persona.innerText()).includes(ADDED));
  await detail.getByRole('tab', { name:t['detail.resources'], exact:true }).click();
  await detail.getByRole('button', { name:t['detail.materials'], exact:true }).click();
  const detailsFiles = detail.locator('[data-bot-materials]');
  await detailsFiles.getByRole('treeitem', { name: 'SOUL.md', exact: true }).click();
  check('Bot details opens the same saved file', (await detailsFiles.getByRole('textbox', { name: 'SOUL.md' }).inputValue()).includes(ADDED));
  const inFiles = text => detailsFiles.getByRole('button', { name: text, exact: true });
  await inFiles(t['files.back']).click();

  phase = 'custom-instructions';
  await detailsFiles.getByRole('treeitem', { name: 'AGENTS.md', exact: true }).click();
  const instructions = detailsFiles.locator('[data-bot-file="AGENTS.md"]');
  const custom = instructions.getByRole('textbox', { name: t['files.workInstructions'], exact: true });
  const commitWork = async (text) => {
    await custom.fill(text);
    await instructions.getByRole('button', { name: t['files.save'], exact: true }).click();
    await detailsFiles.locator('[data-bot-file="AGENTS.md"][aria-busy="false"]').waitFor();
    assert.equal(await custom.inputValue(), text);
  };
  check('AGENTS.md shows generated Bot information beside an initially empty custom instructions field',
    await custom.inputValue() === '' && (await instructions.locator('pre').innerText()).includes('REA'));
  await commitWork(ready.workRule);
  await signal('work-saved');
  await read('work-active');
  await inFiles(t['files.back']).click();
  await detailsFiles.getByRole('treeitem', { name: 'AGENTS.md', exact: true }).click();
  check('reopening AGENTS.md restores the owner instructions in their own editable field', await custom.inputValue() === ready.workRule);
  await instructions.screenshot({ animations: 'disabled', path: resolve(dir, 'screens', 'agents-custom-zh.png') });
  await commitWork('');
  await signal('work-cleared');
  await read('work-inactive');
  await commitWork(ready.retainedRule);
  await inFiles(t['files.back']).click();
  phase = 'file-notes';
  await detailsFiles.getByRole('treeitem', { name: 'memory', exact: true }).click();
  check('memory exposes notes and archive before the first topic is created',
    await detailsFiles.getByRole('treeitem', { name: 'notes', exact: true }).isVisible()
    && await detailsFiles.getByRole('treeitem', { name: 'archive', exact: true }).isVisible());

  // Simulate Finder adding files to this test Bot while its file page is open.
  const notesDir = resolve(host.env.DSH_HOME, 'dsh-bot/bot-files/rea', String(ready.createdAt), 'memory/notes');
  const finderName = '会议纪要（12月），v1.2.md', finderPath = 'memory/notes/' + finderName;
  const finderBody = 'Finder fixture with a searchable decision 7035';
  await Promise.all([
    writeFile(resolve(notesDir, finderName), finderBody),
    writeFile(resolve(notesDir, 'Quarterly.csv'), 'a,b'),
    writeFile(resolve(notesDir, 'Bytes.md'), Buffer.from([0xff])),
    mkdir(resolve(notesDir, '附件')),
  ]);
  await inFiles(t['bots.refresh']).click();
  await detailsFiles.getByRole('treeitem', { name: 'notes', exact: true }).click();
  const csv = detailsFiles.locator('[data-unavailable="Quarterly.csv"]');
  await csv.getByText(t['files.finder.format'], { exact: true }).waitFor();
  check('Finder additions show a reason and a file manager action without opening their contents',
    await csv.getByRole('button', { name: t['files.finder.reveal'], exact: true }).isVisible()
    && await detailsFiles.locator('[data-unavailable="附件"]').getByText(t['files.finder.directory'], { exact: true }).isVisible());
  await detailsFiles.getByRole('treeitem', { name: 'Bytes.md', exact: true }).click();
  await detailsFiles.locator('[data-unavailable="Bytes.md"]').getByText(t['files.finder.encoding'], { exact: true }).waitFor();
  await detailsFiles.screenshot({ path: resolve(dir, 'screens', 'finder-notes-zh.png'), animations: 'disabled' });
  await inFiles(t['files.search']).click();
  await detailsFiles.getByRole('textbox', { name: t['files.search'], exact: true }).fill('searchable decision 7035');
  await inFiles(t['files.searchContent']).click();
  await detailsFiles.getByRole('treeitem', { name: finderName, exact: true }).waitFor();
  check('content search finds a valid note alongside a non-UTF-8 file', await detailsFiles.getByRole('treeitem', { name: finderName, exact: true }).isVisible());
  await inFiles(t['files.search']).click();
  await detailsFiles.getByRole('treeitem', { name: 'MEMORY.md', exact: true }).click();
  await detailsFiles.locator('[data-bot-file="MEMORY.md"]').getByRole('button', { name: finderPath, exact: true }).click();
  const finderEditor = detailsFiles.getByRole('textbox', { name: finderPath, exact: true });
  check('index opens the exact Chinese punctuation and dotted filename from disk', await finderEditor.inputValue() === finderBody);
  await finderEditor.fill(finderBody + ' (revised)');
  await inFiles(t['files.save']).click();
  await detailsFiles.locator('[data-bot-file][aria-busy="false"]').waitFor();
  assert.equal(await readFile(resolve(notesDir, finderName), 'utf8'), finderBody + ' (revised)');
  await inFiles(t['files.back']).click();

  await inFiles(t['files.create']).click();
  await detailsFiles.getByLabel(t['files.create'], { exact: true }).fill('Review');
  await inFiles(t['files.confirm']).click();
  const note = detailsFiles.getByRole('textbox', { name: 'memory/notes/Review.md', exact: true });
  await note.fill('Weekly smoke check');
  await note.press('Control+s');
  await detailsFiles.locator('[data-bot-file="memory/notes/Review.md"][aria-busy="false"]').waitFor();
  await inFiles(t['files.rename']).click();
  await detailsFiles.getByLabel(t['files.rename'], { exact: true }).fill('Weekly');
  await inFiles(t['files.confirm']).click();
  await detailsFiles.locator('[data-bot-file="memory/notes/Weekly.md"]').waitFor();
  await inFiles(t['files.archive']).click();
  await detailsFiles.locator('[data-bot-file="memory/archive/Weekly.md"]').waitFor();
  await inFiles(t['files.unarchive']).click();
  await detailsFiles.locator('[data-bot-file="memory/notes/Weekly.md"]').waitFor();
  await inFiles(t['files.back']).click();
  check('restoring a topic reveals it in the expanded notes directory',
    await detailsFiles.getByRole('treeitem', { name: 'notes', exact: true }).getAttribute('aria-expanded') === 'true'
    && await detailsFiles.locator('[data-path="memory/notes/Weekly.md"]').isVisible());
  await detailsFiles.locator('[data-path="memory/notes/Weekly.md"]').click();
  await inFiles(t['files.archive']).click();
  await detailsFiles.locator('[data-bot-file="memory/archive/Weekly.md"]').waitFor();
  await inFiles(t['files.back']).click();
  await detailsFiles.getByRole('treeitem', { name: 'MEMORY.md', exact: true }).click();
  const indexEditor = detailsFiles.locator('[data-bot-file="MEMORY.md"]');
  await indexEditor.getByText(t['files.indexGuide'], { exact: true }).waitFor();
  check('note index explains the scope and provides the memory management action',
    await indexEditor.getByRole('button', { name: t['files.manageFacts'], exact: true }).isVisible());
  await indexEditor.getByRole('button', { name: 'memory/archive/Weekly.md', exact: true }).click();
  check('create, save shortcut, rename, archive and open via memory index', await detailsFiles.getByRole('textbox', { name: 'memory/archive/Weekly.md' }).inputValue() === 'Weekly smoke check');
  await inFiles(t['files.promote']).click();
  check('promotion explains the change to the on-disk file before confirmation',
    await detailsFiles.getByText(t['files.promotionHelp'], { exact: true }).isVisible());
  await inFiles(t['files.cancel']).click();
  const firstPage = page;
  const firstNote = detailsFiles.getByRole('textbox', { name: 'memory/archive/Weekly.md' });
  await firstNote.fill('First window draft');
  const otherView = await openPanel('zh', 'light', 1280, true);
  await otherView.panel.getByRole('tab', { name: t['detail.materials'], exact: true }).click();
  const otherFiles = otherView.panel.locator('[data-bot-materials="rea"]');
  await otherFiles.getByRole('treeitem', { name: 'memory', exact: true }).click();
  await otherFiles.getByRole('treeitem', { name: 'archive', exact: true }).click();
  await otherFiles.getByRole('treeitem', { name: 'Weekly.md', exact: true }).click();
  await otherFiles.getByRole('textbox', { name: 'memory/archive/Weekly.md' }).fill('Second window version');
  await otherFiles.getByRole('button', { name: t['files.save'], exact: true }).click();
  const topicDisk = resolve(host.env.DSH_HOME, 'dsh-bot/bot-files/rea', String(ready.createdAt), 'memory/archive/Weekly.md');
  await otherFiles.locator('[data-bot-file][aria-busy="false"]').waitFor();
  assert.equal(await readFile(topicDisk, 'utf8'), 'Second window version');
  await otherView.context.close(); page = firstPage;
  // A focused window may already show the newer base; a background window discovers it on save.
  const firstSave = inFiles(t['files.save']);
  if (await firstSave.isEnabled()) {
    await firstSave.click();
    await detailsFiles.getByRole('alert').waitFor();
    await detailsFiles.getByRole('alert').getByRole('button', { name: t['bots.refresh'] }).click();
  }
  await detailsFiles.locator('pre').filter({ hasText: 'Second window version' }).waitFor();
  check('two open editors keep both versions on conflict', await firstNote.inputValue() === 'First window draft');
  await inFiles(t['files.rebase']).click();
  await firstSave.click();
  await detailsFiles.locator('[data-bot-file][aria-busy="false"]').waitFor();
  assert.equal(await readFile(topicDisk, 'utf8'), 'First window draft');
  await detail.getByRole('tab', { name: t['detail.overview'], exact: true }).click();
  await persona.getByRole('button', { name: t['card.edit'], exact: true }).click();
  const roleField = page.locator('label[data-bot-role-field]:visible');
  const editorRole = roleField.locator('textarea');
  await editorRole.waitFor();
  check('the editor field is called 角色说明, holds the saved text and is not inside a collapsed section',
    (await roleField.innerText()).trim().startsWith(t['editor.persona']) && await editorRole.inputValue() === `${PROPOSED}\n${ADDED}`
    && await editorRole.locator('xpath=ancestor::details').count() === 0);
  const introField = page.locator('label:visible').filter({ hasText: t['editor.description'] }).locator('textarea');
  check('the intro field is labelled as a one-line intro and sits above the role',
    t['editor.description'] === '一句话介绍' && await introField.inputValue() === INTRO
    && (await introField.boundingBox()).y < (await editorRole.boundingBox()).y);
  await page.screenshot({ animations: 'disabled', path: resolve(dir, 'screens', 'zh-light-1280-editor.png') });
  const reopen = detail.getByRole('button', { name: t['chat.openChat'], exact: true });
  await reopen.focus();
  await reopen.press('Enter');
  await page.getByRole('button', { name: fill(t['badge.open'], { name: 'REA' }), exact: true }).waitFor();
  check('keyboard activation returns to the Bot conversation', !await detail.isVisible());
  await view.context.close();

  phase = 'screenshots';
  await signal('propose-shots');
  await read('proposed-shots');
  for (const language of ['en', 'zh']) for (const theme of ['light', 'dark']) for (const width of [1280, 390]) {
    const label = `${language}/${theme}/${width}`;
    view = await openPanel(language, theme, width, false);
    ({ t } = view);
    await view.notice.waitFor({ timeout: SOON_MS });
    const colors = await view.panel.evaluate(el => {
      let node = el; while (node && getComputedStyle(node).backgroundColor === 'rgba(0, 0, 0, 0)') node = node.parentElement;
      const luminance = value => { const [r, g, b] = value.match(/\d+(\.\d+)?/g).map(Number); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      return { background: luminance(getComputedStyle(node ?? document.body).backgroundColor), text: luminance(getComputedStyle(el).color) };
    });
    appearance.push({ label, ...colors });
    check(`${label}: text contrasts with the panel background in this theme`,
      theme === 'dark' ? colors.background < colors.text : colors.background > colors.text);
    check(`${label}: the role section fits without horizontal overflow`,
      await view.role.evaluate(el => el.scrollWidth <= el.clientWidth + 1) && await page.evaluate(w => document.scrollingElement.scrollWidth <= w + 1, width));
    const shot = resolve(dir, 'screens', `${language}-${theme}-${width}-notice.png`);
    await view.role.scrollIntoViewIfNeeded(); await view.role.screenshot({ animations: 'disabled', path: shot }); screenshots.push(shot);
    await view.role.getByRole('button', { name: t['botPanel.roleEdit'], exact: true }).click();
    const field = view.role.locator('textarea');
    check(`${label}: Edit opens the field in place, sized to the section`, await field.isVisible()
      && await field.evaluate(el => el.getBoundingClientRect().width <= el.closest('[data-bot-role]').getBoundingClientRect().width + 1));
    const editShot = resolve(dir, 'screens', `${language}-${theme}-${width}-edit.png`);
    await view.role.screenshot({ animations: 'disabled', path: editShot }); screenshots.push(editShot);
    await view.role.getByRole('button', { name: t['actions.cancel'], exact: true }).click();
    await view.context.close();
  }
  for (const language of ['en', 'zh']) for (const width of [1280, 390]) {
    const light = appearance.find(row => row.label === `${language}/light/${width}`), dark = appearance.find(row => row.label === `${language}/dark/${width}`);
    check(`${language}/${width}: dark theme renders darker than light`, dark.background < light.background);
  }

  phase = 'result';
  await signal('done');
  const result = await read('result', 30000);
  assert.equal(result.status, 'PASS', JSON.stringify(result));
  check('no page errors', errors.length === 0);
  phase = 'cold-restart';
  const legacyFolder = resolve(host.env.DSH_HOME, 'dsh-bot/bot-files/legacy-files', String(ready.legacyCreatedAt));
  await host.stop(); host = undefined;
  await rename(legacyFolder, resolve(dir, 'legacy-folder-before-backfill'));
  await signal('cold-start');
  host = await webHost(dir, 'role-description', undefined, resolve(root, 'packages/dsh-bot/tests/role-description-profile.mjs'), [], { preserveProfile: true });
  const cold = await read('cold-result');
  check('cold Host restores the same chat, saved files and role, omits forgotten facts, and backfills a legacy Bot', cold.status === 'PASS' && cold.sessionId === ready.sessionId);
  check('the restored chat receives saved work instructions after a cold restart and Bot rename', cold.status === 'PASS' && cold.sessionId === ready.sessionId);
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'PASS', checks, hostChecks: result.checks, appearance, screenshots, consoleErrors }, null, 2));
  console.log(JSON.stringify({ status: 'PASS', dir, checks: checks.length, hostChecks: result.checks.length }, null, 2));
} catch (error) {
  await writeFile(resolve(dir, 'summary.json'), JSON.stringify({ status: 'FAIL', phase, error: redact(error?.stack ?? error), checks, errors, consoleErrors }, null, 2)).catch(() => {});
  if (page) await page.screenshot({ path: resolve(dir, 'screens', `failure-${phase}.png`) }).catch(() => {});
  console.error(JSON.stringify({ status: 'FAIL', dir, phase, error: redact(error?.message ?? error) }, null, 2));
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await host?.stop?.().catch(() => {});
}
