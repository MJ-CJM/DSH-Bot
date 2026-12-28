// Browser E2E acceptance for Bot & Group Town in zh-CN light & en-US dark modes.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel } from './deepening/sidebar-session.mjs';
import { scratch } from './proactive/worker.mjs';

// Indeterminate Host indicators may animate forever. Wait only for
// finite transitions, keeping Playwright's timeout on the wait.
async function settleTransitions(page) {
  await page.evaluate(async () => {
    const transitions = document.getAnimations().filter((animation) =>
      animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime));
    await Promise.all(transitions.map(animation => animation.finished.catch(() => {})));
  });
}

const [archive] = process.argv.slice(2);
assert.ok(archive, 'Supply the candidate .tgz archive path');

const dir = await scratch('bot-town-browser');
console.log(dir);

const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const cache = join(homedir(), 'Library/Caches/ms-playwright');
const executablePath =
  process.env.CHROMIUM_EXECUTABLE_PATH ||
  (existsSync(cache) &&
    (await readdir(cache))
      .filter((name) => /^chromium_headless_shell-\d+$/.test(name))
      .sort()
      .reverse()
      .flatMap((name) => ['arm64', 'x64'].map((arch) => join(cache, name, `chrome-headless-shell-mac-${arch}`, 'chrome-headless-shell')))
      .find(existsSync)) ||
  undefined;

let host = await webHost(
  dir,
  'bot-town-browser',
  resolve(archive),
  resolve('packages/dsh-bot/tests/bot-town-profile.mjs'),
  ['- id: cua-runtime', '  disabled: true', '- id: dsh-bot', '  config:', '    seedExamples: true'],
);

const checks = [];
let browser;
let firstRoleBotId;
let customGroupId;
try {
  browser = await chromium.launch({ executablePath, env: host.env, chromiumSandbox: true });
  for (const [locale, theme] of [
    ['zh-CN', 'light'],
    ['en-US', 'dark'],
  ]) {
    const page = await browser.newPage({ locale, colorScheme: theme, viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(20000);
    try {
      await page.route('**/*', (route) => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
      await installOverlayHandler(page, () => {});
      await page.goto(host.url, { waitUntil: 'domcontentloaded' });
      await dismissFirstRunOverlays(page, () => {}, 'bot-town');

      await openBotsPanel(page, 'Bots');
      const botsNavBtn = page.getByRole('navigation').getByRole('button', { name: 'Bots', exact: true });
      assert.equal(await botsNavBtn.locator('svg[data-bot-brand-color] [data-bot-brand-part]').count(), 3);
      const ui = JSON.parse(await readFile(resolve('packages/dsh-bot/locale', `${locale.slice(0, 2)}.json`), 'utf8')).ui;
      await page.getByRole('button', { name: ui['navigation.town'], exact: true }).click();

      await page.locator('[data-town-page]').waitFor();
      await page.locator('[data-town-whale-strip]').waitFor();
      assert.ok((await page.locator('[data-town-page]').innerText()).includes(locale === 'zh-CN' ? 'Bot & Group 小镇' : 'Bot & Group Town'));
      assert.equal(await page.locator('[data-town-district]').count(), 10);
      assert.equal(await page.locator('[data-town-page] h2').locator('..').locator('svg[data-bot-brand-color] [data-bot-brand-part]').count(), 3);
      assert.equal(await page.locator('[data-town-district="team"] svg[data-bot-brand-color] [data-bot-brand-part]').count(), 3);
      if (locale === 'zh-CN') {
        await page.locator('[data-town-kind="mine"]').filter({ hasText: '我的小镇 (3)' }).waitFor();
        await page.locator('[data-town-kind="mine"]').click();
        assert.equal(await page.locator('[data-town-card]').count(), 3);
        await page.locator('[data-town-kind="all"]').click();
      } else {
        await page.locator('[data-town-kind="mine"]').filter({ hasText: 'My Town (6)' }).waitFor();
        await page.locator('[data-town-kind="mine"]').click();
        assert.equal(await page.locator('[data-town-card], [data-town-local-group], [data-town-local-bot]').count(), 6);
        assert.equal(await page.locator('[data-town-local-group]').count(), 1);
        await page.screenshot({ path: join(dir, `${locale}-my-town.png`) });
        await page.locator('[data-town-kind="all"]').click();
      }
      const litText = await page.locator('[data-town-lit-count]').innerText();
      await page.screenshot({ path: join(dir, `${locale}-town.png`) });

      // Verify Plugins page renders the colorful DSH-Bot package icon.svg cleanly in both light and dark themes.
      const pluginsLabel = locale === 'zh-CN' ? '插件' : 'Plugins';
      await page.getByRole('navigation').getByRole('button', { name: pluginsLabel, exact: true }).click();
      const pluginImg = page.locator('[data-plugin-package="dsh-botgroup"] img');
      await pluginImg.waitFor({ state: 'visible' });
      const pluginImgReady = await pluginImg.evaluate((node) => node.complete && node.naturalWidth > 0);
      assert.equal(pluginImgReady, true);
      await page.screenshot({ path: join(dir, `${locale}-plugins-icon.png`) });
      await openBotsPanel(page, 'Bots');
      await page.getByRole('button', { name: ui['navigation.town'], exact: true }).click();
      await page.locator('[data-town-page]').waitFor();

      if (locale === 'zh-CN') {
        const search = page.locator('[data-town-search]');
        await search.fill('L02');
        await page.locator('[data-town-action="L02"]').click();
        await page.locator('[data-town-install-modal="L02"]').waitFor();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-install-modal.png`) });
        // Review 2026-12-02 B2: fields read as meanings, examples are only hints, and empty fields
        // never leak `{{…}}` or example facts (such as an allergy) into the persona.
        const persona = page.locator('[data-town-persona-input]');
        assert.doesNotMatch(await persona.inputValue(), /\{\{|海鲜过敏|偏辣/u);
        await page.locator('[data-town-unfilled]').waitFor();
        await page.locator('[data-town-param="2 人"]').fill('3 人');
        assert.match(await persona.inputValue(), /几个人吃：3 人/u);
        await page.screenshot({ path: join(dir, `${locale}-install-modal-filled.png`) });
        await page.locator('[data-town-install-submit]').click();

        // Landing in Bot chat shows FirstChatHint with starterPrompt.
        await page.locator('[data-bot-first-chat="fridge-recipes"]').waitFor();
        const hint = await page.locator('[data-bot-first-chat="fridge-recipes"]').innerText();
        assert.ok(hint.length > 0);
        await page.screenshot({ path: join(dir, `${locale}-first-chat.png`) });

        // Return to Town, open T05 Daily Budget Trio group assembly modal and assemble group.
        await openBotsPanel(page, 'Bots');
        await page.getByRole('button', { name: ui['navigation.town'], exact: true }).click();
        await page.locator('[data-town-search]').fill('T05');
        await page.locator('[data-town-action="T05"]').click();
        await page.locator('[data-town-group-modal="T05"] [data-town-slot="role-1"]').waitFor();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-group-modal.png`) });
        await page.locator('[data-town-group-submit]').click();

        // Opened group shows starter prompt fill button and fills the draft composer.
        await page.locator('[data-group-fill-starter]').waitFor();
        await page.locator('[data-group-fill-starter]').click();
        const draftValue = await page.locator('[data-workspace-group-composer] textarea, [data-workspace-group-composer] [contenteditable="true"]').first().inputValue().catch(async () =>
          await page.locator('[data-workspace-group-composer] [contenteditable="true"]').first().innerText(),
        );
        assert.ok(draftValue.includes('Chief') || draftValue.includes('总管'));
        assert.equal(await page.getByRole('button', { name: ui['groups.round'] }).count(), 0);
        await page.screenshot({ path: join(dir, `${locale}-group-ready.png`) });

        // Open manual GroupEditor and confirm automatic routing, member roles and collaboration fields.
        await openBotsPanel(page, 'Bots');
        await page.getByRole('button', { name: ui['groups.title'], exact: true }).click();
        await page.getByRole('button', { name: ui['groups.create'], exact: true }).first().click();
        const editorForm = page.locator(`form[aria-label="${ui['groups.create']}"]`);
        // Review 2026-12-02 U1/U2: no history consent for a new group; advanced choices sit under More settings.
        assert.equal(await editorForm.locator('input[required]').count(), 0);
        await page.screenshot({ path: join(dir, `${locale}-group-editor-compact.png`) });
        await editorForm.locator('[data-group-create-more] > summary').click();
        await editorForm.locator('[data-group-create-defaults]').waitFor();
        assert.equal(await editorForm.locator('[data-group-routing-section] select').count(), 0);
        await editorForm.locator('input').first().fill('手工分工测试群');
        const memberChecks = editorForm.locator('fieldset').first().locator('input[type="checkbox"]');
        await memberChecks.nth(0).check();
        await memberChecks.nth(1).check();
        const roleInputs = editorForm.locator('[data-editor-member-role]');
        firstRoleBotId = await roleInputs.nth(0).getAttribute('data-editor-member-role');
        assert.ok(firstRoleBotId, 'Expected first checked member to expose data-editor-member-role');
        await roleInputs.nth(0).fill('调研统筹');
        await roleInputs.nth(1).fill('反例核验');
        await editorForm.locator('[data-group-collaboration-details] summary').click();
        await editorForm.locator('[data-group-editor-playbook]').fill('先拆题再核验，直接群内回复。');
        await editorForm.locator('[data-group-editor-starter]').fill('请配合完成这份方案核验。');
        await page.screenshot({ path: join(dir, `${locale}-group-editor.png`) });
        assert.equal(await editorForm.locator('[data-group-auto-allow-export] input[type="checkbox"]').isChecked(), true);
        assert.equal((await editorForm.locator('button[type="submit"]').innerText()).trim(), ui['groups.createSubmit']);
        await editorForm.locator('button[type="submit"]').click();
        await page.locator('[data-group-fill-starter]').waitFor();

        // Verify new IA in zh-CN light mode: row click opens Group detail with three tabs, inline member role editing, single-save rules, clean settings, and Bot detail group list.
        await openBotsPanel(page, 'Bots');
        await page.getByRole('button', { name: ui['groups.title'], exact: true }).click();
        const customRow = page.locator('[data-group-directory-row]').filter({ hasText: '手工分工测试群' }).first();
        await customRow.waitFor();
        customGroupId = await customRow.getAttribute('data-group-directory-row');
        assert.ok(customGroupId, 'Expected custom group row id');
        await customRow.click();

        const overview = page.locator(`[data-group-overview="${customGroupId}"]`);
        await overview.waitFor();
        const tabLabels = (await overview.locator('[role="tab"]').allTextContents()).map((s) => s.trim());
        assert.deepEqual(tabLabels, [
          ui['groups.view.members'],
          ui['botMode.materials'],
          ui['groups.view.settings'],
        ]);
        await overview.getByRole('button', { name: ui['groups.open'], exact: true }).waitFor();
        assert.equal(await overview.locator('header button[aria-haspopup="menu"]').count(), 0);
        assert.equal(await overview.locator('header').getByRole('button', { name: ui['groups.roster.manage'], exact: true }).count(), 0);
        assert.equal(await overview.locator('header').getByRole('button', { name: ui['town.saveGroupToTown'], exact: true }).count(), 0);

        await overview.locator('[data-group-export-settings]').waitFor();
        await overview.locator('[data-group-member-role]').first().waitFor();
        await overview.locator('[data-group-edit-members]').click();
        await overview.locator('[data-roster-inline]').waitFor();
        assert.equal(await page.locator('dialog, [role="dialog"]').count(), 0);
        await overview.locator(`[data-roster-member-role="${firstRoleBotId}"]`).fill('首席统筹');
        await overview.locator('[data-roster-save]').click();
        await overview.locator('[data-roster-inline]').waitFor({ state: 'hidden' });
        await overview.locator('[data-group-member-role]').filter({ hasText: '首席统筹' }).waitFor();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-group-detail-members.png`) });

        await overview.getByRole('tab', { name: ui['groups.view.settings'], exact: true }).click();
        if (await overview.locator('[data-group-advanced-rules]:not([open])').count()) await overview.locator('[data-group-advanced-rules] > summary').click();
        await overview.locator('[data-group-mode-hint]').waitFor();
        assert.equal((await overview.locator('[data-group-mode-hint]').innerText()).trim(), ui['groups.rules.routingHint']);
        await overview.locator('[data-group-collaboration-settings]').waitFor();
        await overview.locator('[data-group-settings-playbook]').fill('先由首席统筹拆题，再交叉核验。');
        await overview.locator('[data-group-collaboration-save]').click();
        await overview.locator('[data-group-collaboration-saved]').waitFor();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-group-detail-rules.png`) });

        await overview.getByRole('tab', { name: ui['groups.view.settings'], exact: true }).click();
        await overview.locator('[data-group-settings-info]').waitFor();
        await overview.locator('[data-group-settings-team]').waitFor();
        await overview.locator('[data-group-settings-danger]').waitFor();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-group-detail-settings.png`) });

        await page.getByRole('navigation', { name: ui['navigation.sections'], exact: true }).getByRole('button', { name: ui['navigation.myBots'], exact: true }).click();
        await page.locator(`[data-bots-list="bots"]:visible [data-directory-kind="bot"][data-directory-id="${firstRoleBotId}"] [data-directory-detail]`).click();
        const botDetail = page.locator(`[data-bot-detail="${firstRoleBotId}"]`);
        await botDetail.waitFor();
        const botGroups = botDetail.locator(`[data-bot-groups="${firstRoleBotId}"]`);
        await botGroups.waitFor();
        assert.ok((await botGroups.innerText()).includes('手工分工测试群'));
        assert.equal((await botGroups.locator(`[data-bot-group-role="${customGroupId}"]`).innerText()).trim(), '首席统筹');
        await botGroups.scrollIntoViewIfNeeded();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-bot-detail-groups.png`) });
        await botGroups.locator(`[data-bot-group="${customGroupId}"]`).click();
        await page.locator(`[data-group-overview="${customGroupId}"]`).waitFor();
      } else {
        // Verify GroupDirectory More menu exposes Save Team to My Town (and omits redundant Profile),
        // row click opens Group detail with three tabs, inline roster cancel works, single-save rules, clean settings, and Bot detail group list in dark mode.
        await page.getByRole('button', { name: ui['groups.title'], exact: true }).click();
        const moreBtn = page.getByRole('button', { name: `${ui['card.more']} · 手工分工测试群`, exact: true });
        await moreBtn.click();
        const saveTownMenuItem = page.getByRole('menuitem', { name: ui['town.saveGroupToTown'], exact: true });
        await saveTownMenuItem.waitFor({ state: 'visible' });
        assert.equal(await page.getByRole('menuitem', { name: ui['chat.profile'], exact: true }).count(), 0);
        await page.screenshot({ path: join(dir, `${locale}-group-menu-save-town.png`) });
        await saveTownMenuItem.click();
        await page.getByText(ui['town.savedNotice']).waitFor({ state: 'visible' });

        await page.locator(`[data-group-directory-row="${customGroupId}"]`).click();
        const overview = page.locator(`[data-group-overview="${customGroupId}"]`);
        await overview.waitFor();
        const tabLabels = (await overview.locator('[role="tab"]').allTextContents()).map((s) => s.trim());
        assert.deepEqual(tabLabels, [
          ui['groups.view.members'],
          ui['botMode.materials'],
          ui['groups.view.settings'],
        ]);
        await overview.locator('[data-group-member-role]').filter({ hasText: '首席统筹' }).waitFor();
        await overview.locator('[data-group-export-settings]').waitFor();
        await overview.getByText(ui['groups.export.enabled']).first().waitFor({ state: 'visible' });
        await overview.locator('[data-group-edit-members]').click();
        await overview.locator('[data-roster-inline]').waitFor();
        assert.equal(await page.locator('dialog, [role="dialog"]').count(), 0);
        await overview.locator('[data-roster-inline]').getByRole('button', { name: ui['actions.cancel'], exact: true }).click();
        await overview.locator('[data-roster-inline]').waitFor({ state: 'hidden' });

        await overview.getByRole('tab', { name: ui['groups.view.settings'], exact: true }).click();
        if (await overview.locator('[data-group-advanced-rules]:not([open])').count()) await overview.locator('[data-group-advanced-rules] > summary').click();
        await overview.locator('[data-group-mode-hint]').waitFor();
        await overview.locator('[data-group-collaboration-settings]').waitFor();
        await overview.locator('[data-group-settings-playbook]').fill('Updated dark-mode group playbook.');
        await overview.locator('[data-group-collaboration-save]').click();
        await overview.locator('[data-group-collaboration-saved]').waitFor();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-group-rules.png`) });

        await overview.getByRole('tab', { name: ui['groups.view.settings'], exact: true }).click();
        await overview.locator('[data-group-settings-info]').waitFor();
        await overview.locator('[data-group-settings-team]').waitFor();
        await overview.locator('[data-group-settings-danger]').waitFor();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-group-settings.png`) });

        await page.getByRole('navigation', { name: ui['navigation.sections'], exact: true }).getByRole('button', { name: ui['navigation.myBots'], exact: true }).click();
        await page.locator(`[data-bots-list="bots"]:visible [data-directory-kind="bot"][data-directory-id="${firstRoleBotId}"] [data-directory-detail]`).click();
        const botDetail = page.locator(`[data-bot-detail="${firstRoleBotId}"]`);
        await botDetail.waitFor();
        const botGroups = botDetail.locator(`[data-bot-groups="${firstRoleBotId}"]`);
        await botGroups.waitFor();
        assert.ok((await botGroups.innerText()).includes('手工分工测试群'));
        assert.equal((await botGroups.locator(`[data-bot-group-role="${customGroupId}"]`).innerText()).trim(), '首席统筹');
        await botGroups.scrollIntoViewIfNeeded();
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-bot-detail-groups.png`) });
      }

      checks.push({ locale, theme, litText });
    } catch (error) {
      await writeFile(join(dir, `${locale}-debug.txt`), (await page.locator('body').innerText()).slice(-12000));
      throw error;
    } finally {
      await page.close();
    }
  }
  assert.equal(host.requests(), 0);
  await host.stop();
  host = undefined;

  const exportUiDir = join(dir, 'export-ui');
  await mkdir(exportUiDir, { recursive: true });
  const exportUiHost = await webHost(
    exportUiDir,
    'bot-town-export-ui',
    resolve(archive),
    resolve('packages/dsh-bot/tests/bot-town-profile.mjs'),
    ['- id: cua-runtime', '  disabled: true', '- id: dsh-bot', '  config:', '    seedExamples: true'],
  );
  try {
    const exportUi = JSON.parse(await readFile(join(exportUiDir, 'export-ui.json'), 'utf8'));
    assert.equal(exportUi.status, 'PASS');
    for (const [locale, theme] of [
      ['zh-CN', 'light'],
      ['en-US', 'dark'],
    ]) {
      const page = await browser.newPage({ locale, colorScheme: theme, viewport: { width: 1360, height: 900 } });
      page.setDefaultTimeout(20000);
      try {
        await page.route('**/*', (route) => (new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()));
        await installOverlayHandler(page, () => {});
        await page.goto(exportUiHost.url, { waitUntil: 'domcontentloaded' });
        await page.getByRole('treeitem', { name:'Queue Layout Check', exact:true }).waitFor();
        await dismissFirstRunOverlays(page, () => {}, 'bot-town');

        const ui = JSON.parse(await readFile(resolve('packages/dsh-bot/locale', `${locale.slice(0, 2)}.json`), 'utf8')).ui;
        await openBotsPanel(page, 'Bots');
        await page.getByRole('button', { name: ui['groups.title'], exact: true }).click();
        await page.locator(`[data-group-directory-chat="${exportUi.groupId}"]`).click();
        await page.locator(`[data-workspace-group-composer="${exportUi.rootSessionId}"]:visible`).waitFor();

        const queue = page.locator(`[data-group-export-queue="${exportUi.groupId}"]:visible`);
        await page.waitForFunction((groupId) => {
          const q = document.querySelector(`[data-group-export-queue="${groupId}"]`);
          if (!q || q.getClientRects().length === 0) return false;
          const toggle = q.querySelector('[data-export-queue-toggle]');
          return toggle?.getAttribute('aria-expanded') === 'true' && q.querySelectorAll('pre').length === 2;
        }, exportUi.groupId);
        await queue.locator('[data-send-selection="2"]').waitFor({ state: 'visible' });
        await queue.locator('[data-send-selection-always="2"]').waitFor({ state: 'visible' });
        await queue.locator('[data-reject-selection="2"]').waitFor({ state: 'visible' });
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-export-queue-expanded.png`) });

        const toggle = queue.locator('[data-export-queue-toggle]');
        await toggle.click();
        await page.waitForFunction((groupId) => {
          const q = document.querySelector(`[data-group-export-queue="${groupId}"]`);
          if (!q) return false;
          const btn = q.querySelector('[data-export-queue-toggle]');
          return btn?.getAttribute('aria-expanded') === 'false' && q.querySelectorAll('pre').length === 0;
        }, exportUi.groupId);
        const header = queue.locator('[data-export-queue-header]');
        const roundPill = queue.locator('[data-review-round]');
        await roundPill.waitFor({ state: 'visible' });
        const clear = header.locator('[data-clear-pending]');
        await clear.waitFor();
        assert.equal(await header.evaluate((el) => el.children.length), 3);
        const [headerBox, toggleBox, pillBox, clearBox] = await Promise.all([header.boundingBox(), toggle.boundingBox(), roundPill.boundingBox(), clear.boundingBox()]);
        assert.ok(headerBox && toggleBox && pillBox && clearBox);
        assert.ok(pillBox.x >= toggleBox.x + toggleBox.width - 1 && clearBox.x >= pillBox.x + pillBox.width - 1,
          'Preview and clear buttons must not overlap the queue toggle');
        assert.ok(toggleBox.x - headerBox.x < 16, `Expected toggle flush-left, got ${toggleBox.x - headerBox.x}`);
        assert.ok(
          headerBox.x + headerBox.width - (clearBox.x + clearBox.width) < 16,
          `Expected clear action flush-right, got ${headerBox.x + headerBox.width - (clearBox.x + clearBox.width)}`,
        );
        await settleTransitions(page);
        await page.screenshot({ path: join(dir, `${locale}-export-queue-collapsed.png`) });

        await toggle.click();
        await queue.locator('pre').nth(1).waitFor({ state: 'visible' });

        await page.setViewportSize({ width: 1360, height: 520 });
        await page.locator(`[data-group-details-opener="${exportUi.groupId}"]`).first().click();
        const details = page.locator(`[data-group-details="${exportUi.groupId}"]:visible`);
        await details.waitFor();
        const detailTabLabels = (await details.locator('[role="tab"]').allTextContents()).map((s) => s.trim());
        assert.deepEqual(detailTabLabels, [
          ui['groups.view.members'],
          ui['botMode.materials'],
          ui['groups.view.settings'],
        ]);
        await details.locator('[data-group-export-settings]').waitFor();
        await settleTransitions(page);
        const tabsBox = await details.locator('[role="tablist"]').boundingBox();
        assert.ok(tabsBox && tabsBox.height >= 34, `Expected visible right-pane tablist, got ${JSON.stringify(tabsBox)}`);
        await page.screenshot({ path: join(dir, `${locale}-group-details-top.png`) });
        await details.getByRole('tab', { name: ui['groups.view.settings'], exact: true }).click();
        if (await details.locator('[data-group-advanced-rules]:not([open])').count()) await details.locator('[data-group-advanced-rules] > summary').click();
        await details.locator('[data-group-collaboration-settings]').waitFor();
        let scroll = await details.evaluate((el) => {
          const before = { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
          el.scrollTop = el.scrollHeight;
          return { ...before, scrollTop: el.scrollTop, overflowY: getComputedStyle(el).overflowY };
        });
        if (scroll.scrollHeight <= scroll.clientHeight) {
          await page.setViewportSize({ width: 1360, height: 440 });
          scroll = await details.evaluate((el) => {
            const before = { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
            el.scrollTop = el.scrollHeight;
            return { ...before, scrollTop: el.scrollTop, overflowY: getComputedStyle(el).overflowY };
          });
        }
        assert.ok(scroll.scrollHeight > scroll.clientHeight, `Expected overflowing group rules pane, got ${JSON.stringify(scroll)}`);
        assert.ok(scroll.scrollTop > 0, `Expected group details to scroll, got ${JSON.stringify(scroll)}`);
        const lastControl = details.locator('[data-group-collaboration-save]');
        await lastControl.waitFor();
        assert.ok(await lastControl.isVisible());
        await page.screenshot({ path: join(dir, `${locale}-group-details-scrolled.png`) });
        await page.setViewportSize({ width: 1360, height: 900 });

        checks.push({
          locale,
          theme,
          exportQueueAutoExpanded: true,
          collapsedHeaderFlush: true,
          reExpandedWithPreviews: true,
          groupDetailsScrollable: true,
        });
      } catch (error) {
        await writeFile(join(dir, `${locale}-export-ui-debug.txt`), (await page.locator('body').innerText()).slice(-12000));
        throw error;
      } finally {
        await page.close();
      }
    }
    assert.equal(exportUiHost.requests(), 0);
  } finally {
    await exportUiHost.stop();
  }

  await writeFile(join(dir, 'browser.json'), JSON.stringify({ status: 'PASS', checks }, null, 2));
  console.log(JSON.stringify({ dir, status: 'PASS', checks }, null, 2));
} finally {
  await browser?.close();
  await host?.stop();
}
