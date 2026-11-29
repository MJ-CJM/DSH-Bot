import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { scratch } from './proactive/worker.mjs';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel, openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

const [proofDirectory, archive] = process.argv.slice(2);
assert.ok(proofDirectory && archive, 'Supply --first-chat or a default-team Host proof directory, followed by the .tgz');
const firstChat = proofDirectory === '--first-chat';
const dir = firstChat ? await scratch('default-team-first-chat') : resolve(proofDirectory);
console.log(dir);
const proof = firstChat ? undefined : JSON.parse(await readFile(join(dir, 'verified.json')));
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const cache = join(homedir(), 'Library/Caches/ms-playwright');
const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || (existsSync(cache) && (await readdir(cache))
  .filter(name => /^chromium_headless_shell-\d+$/.test(name)).sort().reverse()
  .flatMap(name => ['arm64', 'x64'].map(arch => join(cache, name, 'chrome-headless-shell-mac-' + arch, 'chrome-headless-shell')))
  .find(existsSync)) || undefined;
const checks = [];
const host = firstChat
  ? await webHost(dir, 'default-team-first-chat', resolve(archive), resolve('packages/dsh-bot/tests/default-team-profile.mjs'),
    ['- id: dsh-bot', '  config:', '    seedExamples: true'])
  : await webHost(dir, 'default-team', resolve(archive), join(dir, 'entry.mjs'), [], {
    preserveProfile: true, artifactAudit: JSON.parse(await readFile(join(dir, 'artifact-manifest.json'))),
  });
const inputFixture = firstChat ? JSON.parse(await readFile(join(dir, 'browser-input.json'))) : undefined;
let browser;
try {
  browser = await chromium.launch({ executablePath, env: host.env, chromiumSandbox: true });
  for (const [locale, theme, names, action] of [
    ['zh-CN', 'light', ['总管 Bot', '杂活哥', '额度管家'], '查看本次用量'],
    ['en-US', 'dark', ['Chief', 'Sidekick', 'Tally'], 'View usage for this task'],
  ]) {
    const page = await browser.newPage({ locale, colorScheme: theme, viewport: { width: 1360, height: 900 } });
    page.setDefaultTimeout(15000);
    try {
      await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
      await installOverlayHandler(page, () => {});
      await page.goto(host.url, { waitUntil: 'domcontentloaded' });
      await dismissFirstRunOverlays(page, () => {}, 'default-team');
      await openBotsPanel(page, 'Bots');
      const rows = page.locator('[data-bots-list="bots"]:visible [data-directory-kind="bot"]');
      await rows.first().waitFor();
      assert.equal(await rows.count(), 3);
      for (const [i, id] of ['assistant', 'sidekick', 'tally'].entries()) {
        assert.ok((await rows.and(page.locator('[data-directory-id="' + id + '"]')).innerText()).includes(names[i]));
      }
      await page.screenshot({ path: join(dir, locale + '-bots.png') });
      if (firstChat) {
        const index = checks.length;
        const openChat = async (id, session) => {
          await openBotsPanel(page, 'Bots');
          await page.locator('[data-bots-list="bots"]:visible [data-directory-id="' + id + '"] [data-directory-open]').click();
          const content = page.locator('[data-conversation-content][data-conversation-session="' + session + '"]:visible');
          await content.waitFor();
          return content;
        };
        const send = async message => {
          const editor = page.locator('[contenteditable="true"]:visible').first();
          await editor.fill(message);
          await editor.press('Enter');
        };
        const chief = await openChat('assistant', inputFixture.chief);
        await send(inputFixture.instructions[index]);
        await chief.getByText('Join the 2 p.m. Book Club', { exact: true }).nth(index).waitFor();
        const button = chief.getByRole('button', { name: action, exact: true }).nth(index);
        await button.click();
        // A new browser context starts with all earlier receipt disclosures closed.
        const text = await chief.locator('pre[aria-live="polite"]').innerText();
        assert.match(text, /60 tokens/);
        const id = text.match(/scoped:[a-f0-9]{64}/)?.[0];
        assert.ok(id);
        const tally = await openChat('tally', inputFixture.tally);
        await send(index ? '@Tally How many tokens did this task use? ' + id : '@额度管家 刚才这单用了多少 token？');
        const answer = tally.getByText(index ? /^Known total 60 tokens/ : /^已知总量 60 tokens/).filter({ hasText: id });
        await answer.waitFor();
        const reply = await answer.innerText();
        assert.ok(reply.includes(id) && reply.includes('4/4'));
        await page.screenshot({ path: join(dir, locale + '-tally.png') });
        checks.push({ locale, names, instruction: inputFixture.instructions[index], id, text });
        continue;
      }
      await openSidebarSession(page, proof.chiefSession);
      const receipts = page.locator('[data-conversation-content]:visible article[data-message-mode="reply"][data-message-direction="received"]');
      const complete = receipts.getByRole('button', { name: action, exact: true }).first();
      await complete.click();
      const report = receipts.locator('pre[aria-live="polite"]').first();
      await report.waitFor();
      const text = await report.innerText();
      assert.match(text, /60 tokens/);
      assert.match(text, /4\/4/);
      assert.ok(proof.cases.some(task => text.includes(task.requestId)));
      await report.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(dir, locale + '-receipt.png') });
      const groupRow = page.getByRole('treeitem').filter({ hasText: 'Team mentions' });
      await groupRow.click();
      const composer = page.locator('[data-workspace-group-composer]:visible');
      const input = composer.getByRole('combobox');
      const foreignAliases = locale === 'zh-CN' ? ['CHIEF', 'Sidekick', 'Tally'] : ['总管', '杂活哥', '额度管家'];
      for (const [i, alias] of foreignAliases.entries()) {
        await input.fill('@' + alias);
        const option = composer.getByRole('option').filter({ has: page.getByText(names[i], { exact: true }) });
        await option.click();
        assert.equal((await input.inputValue()).trim(), '@' + names[i]);
        await input.fill('');
      }
      checks.push({ locale, theme, names, foreignAliases, action, text });
    } catch (error) {
      await writeFile(join(dir, 'browser-debug.txt'), (await page.locator('body').innerText()).slice(-16000));
      throw error;
    } finally { await page.close(); }
  }
  assert.equal(host.requests(), 0);
  await writeFile(join(dir, 'browser.json'), JSON.stringify({ status: 'PASS', checks }, null, 2));
  console.log(JSON.stringify({ status: 'PASS', checks }, null, 2));
} finally { await browser?.close(); await host.stop(); }
