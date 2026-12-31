// From repository root: DSH_HOME="$PWD/.dsh-dev" node scripts/bot-work-review-ui.mjs [--baseline | --no-group | --forget-only]
import { desktop040Versions } from './deepening/desktop-runtime.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, cp, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel, openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const version = execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8' }).trim();
const cli = desktop040Versions.includes(version) ? 'desktop040' : { '0.2.1-rc.2': 'rc2', '0.2.2-rc.5': 'rc5' }[version];
assert.ok(cli, `Unexpected Host ${version}`);
const baseline = process.argv.includes('--baseline');
const pkg = resolve('packages/dsh-bot');
const locale = process.env.DISPATCH_TEST_LANG ?? (cli === 'rc2' ? 'en' : 'zh');
const dict = JSON.parse(await readFile(join(pkg, 'locale', locale + '.json'))).ui;
const dir = await mkdtemp(resolve('.dsh-dev/work-review-' + cli + '-'));
console.log(version, baseline ? 'M0' : 'M1', locale, dir);
const path = file => join(dir, file);
const save = (file, data = '') => writeFile(path(file), data);
const read = async file => JSON.parse(await readFile(path(file), 'utf8'));
const wait = async file => {
  for (let i = 0; i < 120; i++) {
    const error = await read('failure.json').catch(() => undefined);
    assert.ok(!error, error?.error);
    const value = await read(file).catch(() => undefined);
    if (value) return value;
    await delay(100);
  }
  throw Error('No fixture response: ' + file);
};
// Keep the host profile, mock CLI, public transport and subprocess cwd inside the isolated tree.
const seedProfile = path('seed');
await mkdir(path('seed/node_modules'), { recursive: true });
await symlink(pkg, path('seed/node_modules/dsh-botgroup'));
await save('seed/package.json', JSON.stringify({ name: 'dsh-profile-b4-browser', private: true,
  dependencies: { 'dsh-botgroup': 'link:' + pkg },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-botgroup'] } } }));
const sdk = resolve('.dsh-dev/dispatch-2a', cli, 'profiles/web/node_modules/@deepseek-ai/dsh-sdk-protocol');
assert.equal(JSON.parse(await readFile(join(sdk, 'package.json'))).version, version);
await mkdir(path('node_modules/@deepseek-ai'), { recursive: true });
await symlink(sdk, path('node_modules/@deepseek-ai/dsh-sdk-protocol'));
await mkdir(path('node_modules/@openai/codex/bin'), { recursive: true });
await save('node_modules/@openai/codex/package.json', JSON.stringify({
  type: 'module', version: '0.153.4', bin: { codex: 'bin/codex.js' },
}));
await copyFile(join(pkg, 'tests/bot-work-review-codex.mjs'), path('node_modules/@openai/codex/bin/codex.js'));
const probe = process.argv.includes('--forget-only');
const suite = probe ? 'bot-work-forget' : process.argv.includes('--no-group') ? 'bot-work-private' : 'bot-work-review';
const host = await webHost(dir, suite, undefined, join(pkg, 'tests/bot-work-review-profile.mjs'),
  ['- id: dsh-bot', '  config:', '    externalDispatch:', '      enabled: true'], { seedProfile });
if (probe) {
  await host.stop();
  console.log(await read('clean.json'));
  process.exit(0);
}
let browser, page;
try {
  const { sessionId, messageId, id, groupId, unknown, failed } = await wait('ready.json');
  const { chromium } = createRequire(join(pkg, 'package.json'))('playwright-core');
  browser = await chromium.launch({ executablePath: process.env.DSH_CHROME_BIN ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', chromiumSandbox: true, headless: true, env: host.env });
  const context = await browser.newContext({ locale: locale === 'zh' ? 'zh-CN' : 'en-US', colorScheme: locale === 'zh' ? 'dark' : 'light',
    viewport: { width: 1440, height: 980 } });
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  async function open() {
    const tab = await context.newPage();
    tab.setDefaultTimeout(12000);
    await installOverlayHandler(tab, () => {});
    await tab.goto(host.url);
    await dismissFirstRunOverlays(tab, () => {}, 'work-review');
    await openSidebarSession(tab, sessionId);
    return tab;
  }
  page = await open();
  const card = page.locator('[data-dispatch-message="' + messageId + '"]:visible');
  await page.locator('[data-dispatch-message]:visible').first().waitFor();
  assert.equal(await page.locator('[data-dispatch-message]:visible').first().getAttribute('data-dispatch-message'), messageId);
  const panel = page.locator('[data-bot-panel="work-review"]:visible').first();
  const overview = panel.locator('[data-bot-work-list="overview"]:visible');
  const tasks = panel.locator('[data-bot-work-list="tasks"]:visible');
  const item = (list, key) => list.locator('[data-bot-work-row="' + key + '"]');
  const detail = key => panel.locator('[data-bot-work-detail="' + key + '"]:visible');
  const count = (list, n) => list.locator('[data-work-pending-count="' + n + '"]').waitFor();
  const refresh = list => list.getByRole('button', { name: dict['workReview.refresh'], exact: true }).click();
  const assertMetadata = async list => assert.doesNotMatch(await list.innerText(),
    /PRIVATE_REVIEW_REPLY|PRIVATE_NOTE|DISPATCH_RECEIPT|TURN_RECEIPT|inspect pagination|unreachable-project|failed-project|fixture@example|TULIP|\.dsh-dev/);
  const screenshot = file => page.screenshot({ path: path(file + '.png') });
  const select = async tab => {
    if (!await panel.isVisible()) await page.getByRole('button', { name: dict['badge.open'].replace('{name}', 'Researcher'), exact: true }).click();
    await panel.getByRole('tab', { name: dict['botPanel.' + tab], exact: true }).click();
  };
  await select('overview');
  if (!baseline) {
    await count(overview, 2);
    await item(overview, id).waitFor();
    assert.equal(await item(overview, unknown).getAttribute('data-work-state'), 'unknown');
    assert.equal(await item(overview, unknown).getAttribute('data-work-source'), 'chat');
    await assertMetadata(overview);
    await screenshot('overview');
    if (groupId) {
      const second = await open();
      await openBotsPanel(second, 'Bots');
      await second.getByRole('button', { name:dict['navigation.inbox'], exact:true }).click();
      const global = second.locator('[data-bot-work-list="global"]:visible');
      const group = global.locator('[data-directory-pending-group="' + groupId + '"]');
      // The current inbox counts pending Bot tasks and group posts separately.
      await count(global, 2);
      assert.equal((await global.locator('[data-work-pending-count]').innerText()).trim(),
        dict['workReview.summaryCounts'].replace('{count}','2').replace('{groups}','1').replace('{reports}','2'));
      assert.equal(await global.locator('[data-bot-work-row]').count(), 2);
      assert.equal(await global.locator('[data-directory-pending-group]').count(), 1);
      assert.ok((await group.innerText()).includes(dict['groups.export.queueCount'].replace('{count}', '2')));
      await assertMetadata(global);
      await second.screenshot({ path: path('global.png') });
      await group.click();
      const queue = second.locator('[data-group-export-queue="' + groupId + '"]:visible');
      await queue.waitFor();
      const queueToggle = queue.locator('button[aria-expanded="false"]').first();
      if (await queueToggle.isVisible()) await queueToggle.click();
      await queue.locator('[data-group-export-review]').nth(1).waitFor();
      assert.equal(await queue.locator('[data-group-export-review]').count(), 2);
      assert.equal(await queue.locator('[data-export-receipt]').count(), 0);
      await second.screenshot({ path: path('queue.png') });
      await second.close();
    }
    await refresh(overview);
    await count(overview, 2);
    await item(overview, unknown).click();
    await detail(unknown).getByText(dict['workReview.noAnchor']).waitFor();
    await assertMetadata(detail(unknown));
    await page.keyboard.press('Escape');
    await item(overview, unknown).and(page.locator(':focus')).waitFor();
    console.log(groupId ? 'PASS two tasks and two private replies in one group, no approval or summary disclosure' : 'PASS Researcher 2, no group');
  }
  await page.reload();
  await openSidebarSession(page, sessionId);
  await card.waitFor();
  await select('tasks');
  if (!baseline) {
    await tasks.locator('[data-work-source="dispatch"][data-work-state="review"]').waitFor();
    assert.equal(await item(tasks, failed).getAttribute('data-work-state'), 'failed');
    await count(tasks, 2);
    await refresh(tasks);
    await refresh(tasks);
    await count(tasks, 2);
    await assertMetadata(tasks);
  }
  await save('confirm');
  const { manualId } = await wait('opened.json');
  await page.reload();
  await openSidebarSession(page, sessionId);
  await card.getByText(/DISPATCH_RECEIPT/).first().waitFor();
  console.log('PASS live preview survived reload, duplicate confirmation rejected, dispatch delivered');
  const composer = page.locator('[data-main-chat-composer]:visible');
  const input = composer.locator('textarea');
  const turns = page.locator('[data-bot-main-chat-turn]:visible');
  await input.fill('输入法候选');
  for (const flags of [{ isComposing: true }, { keyCode: 229 }]) {
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, ...flags });
    assert.equal(await input.inputValue(), '输入法候选');
    assert.equal(await turns.count(), 0);
  }
  for (const text of ['remember TULIP', 'repeat', 'HOLD']) {
    await input.fill(text);
    await input.press('Enter');
    const turn = turns.filter({ has: page.locator('[data-bot-main-chat-input]').filter({ hasText: text }) });
    if (text !== 'HOLD') {
      await turn.locator('[data-bot-main-chat-reply][data-state="completed"]').getByText('TURN_RECEIPT TULIP', { exact: true }).waitFor();
    } else {
      await turn.locator('[data-bot-main-chat-reply][data-state="running"]').waitFor();
      await composer.getByRole('button', { name: dict['engine.stop'], exact: true }).click();
      await turn.locator('[data-bot-main-chat-reply][data-state="stopped"]').waitFor();
    }
  }
  assert.equal(await turns.count(), 3);
  await save('back');
  const { stopped } = await wait('status.json');
  await page.reload();
  await openSidebarSession(page, sessionId);
  await page.getByText(/以上仅依据本地回执/).first().waitFor();
  await turns.nth(2).locator('[data-state="stopped"]').waitFor();
  console.log('PASS one thread, two turns, stop, native status after switching back');
  if (!baseline) {
    await select('tasks');
    await count(tasks, 0);
    await item(tasks, stopped).waitFor();
    assert.equal(await item(tasks, stopped).getAttribute('data-work-state'), 'stopped');
    assert.equal(await item(tasks, unknown).getAttribute('data-work-state'), 'unknown');
    assert.ok((await item(tasks, unknown).innerText()).includes(dict['timeline.reconciled']));
    assert.equal(await tasks.locator('[data-bot-work-row]').count(), 5);
    assert.equal(await tasks.locator('[data-work-source="chat"][data-work-state="completed"]').count(), 0);
    assert.equal(await panel.locator('[data-bot-work-form][open]').count(), 0);
    await assertMetadata(tasks);
    await screenshot('tasks');
    const bySource = tasks.getByLabel(dict['workReview.source'], { exact: true });
    await bySource.selectOption('chat');
    assert.equal(await tasks.locator('[data-bot-work-row]').count(), 2);
    await count(tasks, 0);
    await item(tasks, stopped).focus();
    await page.keyboard.press('Enter');
    await detail(stopped).getByText(dict['receipt.interrupted']).waitFor();
    await page.keyboard.press('Escape');
    await item(tasks, stopped).and(page.locator(':focus')).waitFor();
    assert.equal(await bySource.inputValue(), 'chat');
    await bySource.selectOption('all');
    const locate = async (key, target) => {
      await item(tasks, key).click();
      await assertMetadata(detail(key));
      if (key !== stopped) await detail(key).getByText(dict['receipt.noEvidence']).waitFor();
      await detail(key).locator('[data-bot-work-locate]').click();
      await target.and(page.locator(':focus')).waitFor();
      if (await detail(key).isVisible()) await detail(key).getByRole('button', { name: dict['workReview.back'] }).click();
      await tasks.waitFor();
    };
    await locate(id, card.locator('[data-bot-receipt-anchor="conversation"]'));
    await locate(stopped, turns.nth(2).locator('[data-bot-receipt-anchor="conversation"]'));
    await locate(manualId, panel.locator('[data-bot-work-form][open] [data-bot-receipt-anchor="panel"]'));
    console.log('PASS stopped turn, message card, manual form exact focus, keyboard and filters');
  }
  await turns.nth(1).getByRole('button', { name: dict['timeline.quote'], exact: true }).click();
  const modal = page.getByRole('dialog').last();
  await modal.locator('textarea').fill('TULIP');
  await modal.getByRole('button', { name: dict['timeline.toDraft'], exact: true }).click();
  const draft = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]:visible [contenteditable="true"]:visible');
  await draft.filter({ hasText: 'TULIP' }).first().waitFor();
  assert.ok(!(await draft.first().innerText()).includes('TURN_RECEIPT'));
  await save('verify');
  const result = await wait('verified.json');
  if (!baseline) {
    // Freeze this synthetic pre-forget checkpoint for the separate restart test.
    for (const key of ['storage', 'sessions', 'home/dsh-bot']) {
      await cp(path(key), path('checkpoint/' + key), { recursive: true, verbatimSymlinks: true });
    }
    await select('overview');
    const recent = overview.locator('[data-work-section="recent"]');
    const recentRows = recent.locator('[data-bot-work-row]');
    await recent.locator('button[aria-expanded="false"]').click();
    await recentRows.nth(4).waitFor();
    assert.equal(await recentRows.count(), 5);
    const append = async n => {
      await save('add-' + n);
      const { last } = await wait('history-' + n + '.json');
      await refresh(overview);
      return last;
    };
    await item(overview, await append(6)).waitFor();
    assert.equal(await recentRows.count(), 6);
    const seventh = await append(7);
    const more = overview.getByRole('button', { name: dict['workReview.more'], exact: true });
    await more.waitFor();
    assert.equal(await recentRows.count(), 5);
    await more.click();
    await item(overview, seventh).waitFor();
    assert.equal(await recentRows.count(), 7);
    const last = await append(32);
    await select('tasks');
    const all = tasks.locator('[data-bot-work-row]');
    const load = tasks.getByRole('button', { name: dict['workReview.moreHistory'], exact: true });
    await load.waitFor();
    assert.equal(await all.count(), 30);
    await load.click();
    await item(tasks, last).waitFor();
    assert.equal(await all.count(), 32);
    assert.equal(new Set(await all.evaluateAll(nodes => nodes.map(node => node.dataset.botWorkRow))).size, 32);
    await page.setViewportSize({ width: 1024, height: 800 });
    await refresh(tasks);
    await item(tasks, last).waitFor();
    assert.ok(await tasks.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await screenshot('narrow');
    await page.setViewportSize({ width: 1440, height: 980 });
    assert.ok((await draft.first().innerText()).includes('TULIP'), 'Draft should survive navigation and refresh');
    Object.assign(result, { fold: [5, 6, 7], history: await all.count() });
    console.log('PASS folding, pagination, narrow viewport, draft retention');
    const other = await open();
    const otherPanel = other.locator('[data-bot-panel="work-review"]:visible').first();
    if (!await otherPanel.isVisible()) await other.getByRole('button', { name: dict['badge.open'].replace('{name}', 'Researcher'), exact: true }).click();
    await otherPanel.getByRole('tab', { name: dict['botPanel.tasks'], exact: true }).click();
    const otherTasks = otherPanel.locator('[data-bot-work-list="tasks"]:visible');
    await item(otherTasks, id).waitFor();
    const scope = async (hidden, cleanupBlocked = false) => {
      for (const list of [tasks, otherTasks]) {
        await list.waitFor();
        if (hidden) {
          if (cleanupBlocked) {
            // A committed stop with unverified history blocks the summary.
            // Both tabs must remove the rows without presenting a known zero.
            const notice = list.getByRole('status').filter({ hasText: dict['workReview.partial'] });
            await notice.getByText(dict['workReview.dispatch'], { exact: true }).waitFor({ timeout: 30000 });
            assert.equal(await list.locator('[data-work-pending-count]').count(), 0);
            assert.equal(await list.getByText(dict['workReview.emptyTasks'], { exact: true }).count(), 0);
          } else await list.getByText(dict['workReview.emptyTasks'], { exact: true }).waitFor({ timeout: 30000 });
          assert.equal(await list.locator('[data-bot-work-row]').count(), 0);
        } else await item(list, id).waitFor({ timeout: 30000 });
      }
      for (const tab of [page, other]) {
        const turn = tab.locator('[data-bot-main-chat-reply]').filter({ hasText: 'TURN_RECEIPT' });
        await turn.first().waitFor({ state: hidden ? 'hidden' : 'visible', timeout: 30000 });
        if (hidden) assert.equal(await turn.count(), 0);
      }
    };
    await scope(false);
    await save('revoke');
    Object.assign(result, await wait('revoked.json'));
    // Task executor access is independent of the main chat. A revoked
    // task loses its body in both windows, while chat receipts remain.
    for (const [tab, list] of [[page, tasks], [other, otherTasks]]) {
      await list.locator('[data-work-source="dispatch"]').first().waitFor({ state: 'detached', timeout: 30000 });
      await item(list, stopped).waitFor();
      assert.equal(await item(list, stopped).getAttribute('data-work-source'), 'chat');
      await assertMetadata(list);
      const message = tab.locator('[data-dispatch-message="' + messageId + '"]');
      await message.getByText(/DISPATCH_RECEIPT/).first().waitFor({ state: 'detached', timeout: 30000 });
      assert.equal(await item(list, id).count(), 0);
      await tab.locator('[data-bot-main-chat-reply]').filter({ hasText: 'TURN_RECEIPT' }).first().waitFor();
    }
    await save('restore');
    await wait('restored.json');
    await scope(false);
    await card.getByText(/DISPATCH_RECEIPT/).first().waitFor();
    await save('forget');
    Object.assign(result, await wait('forget-result.json'));
    const blocked = result.forget.committed && !result.forget.strong;
    if (blocked) {
      assert.ok(groupId, 'Private cleanup must finish verification');
      assert.equal(result.forget.phase, 'blocked');
      assert.ok(result.forget.reasons.includes('history'));
    }
    await scope(result.forget.committed, blocked);
    await other.getByText(locale === 'zh' ? '新会话' : 'New Session', { exact: true }).first().click();
    const ordinary = other.locator('[data-conversation-content]:visible:not([data-conversation-session="' + sessionId + '"]) [contenteditable="true"]:visible');
    await ordinary.first().waitFor({ timeout: 12000 });
    assert.equal(await other.locator('[data-main-chat-composer]:visible').count(), 0);
    assert.equal(await other.locator('[data-bot-main-chat-turn]:visible').count(), 0);
    Object.assign(result, { compositionEnterIgnored: true, ordinaryComposer: true });
    await other.close();
    console.log('PASS refused stale previews, both windows hid task results but retained independent chat, verified cleanup state', result.forget);
  }
  await save('result.json', JSON.stringify({ version, baseline, locale, ...result }, null, 2));
  console.log('PASS', result);
} catch (error) {
  if (page && !page.isClosed()) {
    for (const [i, tab] of page.context().pages().entries()) {
      await save(i ? 'ui-' + i + '.txt' : 'ui.txt', await tab.locator('body').innerText());
      await tab.screenshot({ path: path('failure-' + i + '.png') });
    }
  }
  throw error;
} finally {
  await browser?.close();
  await host.stop();
}
