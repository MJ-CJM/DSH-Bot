import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { chmod, copyFile, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { webHost } from './deepening/b4-web-host.mjs';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const source = resolve(process.argv[2]);
assert.ok(source.startsWith(process.env.DSH_HOME + '/'));
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const base = resolve('.dsh-dev/dispatch-2a');
await mkdir(base, { recursive: true });
const out = await mkdtemp(join(base, 'acp-ui-'));
console.log(out);
const program = join(out, 'pine');
await copyFile(source, program);
await chmod(program, 0o700);
await mkdir(join(out, 'project'));
// Put a deterministic offline fixture in this disposable host's search path only.
const sample = join(out, 'environment-home', '.local', 'bin', 'goose');
await mkdir(join(out, 'environment-home', '.local', 'bin'), { recursive: true });
const host = await webHost(
  out,
  'binding-direct-ui',
  process.argv[3] ? resolve(process.argv[3]) : undefined,
  resolve('packages/dsh-bot/tests/external-dispatch-binding-profile.mjs'),
  ['- id: dsh-bot', '  config:', '    externalDispatch:', '      enabled: true'],
  { offline: true },
);
let browser, page;
try {
  const { sessionId } = JSON.parse(await readFile(join(out, 'receipt.json')));
  browser = await chromium.launch({
    env: host.env,
    headless: true,
    chromiumSandbox: true,
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  page = await browser.newPage({ locale: 'zh-CN', colorScheme: 'dark', viewport: { width: 1240, height: 840 } });
  page.setDefaultTimeout(12000);
  await installOverlayHandler(page, () => {});
  await page.goto(host.url);
  await dismissFirstRunOverlays(page, () => {}, 'dispatch');
  await openSidebarSession(page, sessionId);
  await page.getByRole('button', { name: '执行引擎', exact: true }).last().click();
  await page.getByRole('menuitem', { name: '用量统计…', exact: true }).click();
  await page.locator('[data-usage-dialog]').getByText('概览').waitFor();
  await page.keyboard.press('Escape');
  const openPicker = async () => {
    await page.getByRole('button', { name: '执行引擎', exact: true }).last().click();
    await page.getByRole('menuitem', { name: '管理执行引擎…', exact: true }).click();
  };
  await openPicker();
  const manager = page.getByRole('dialog').last();
  const pick = (name) => manager.getByRole('button', { name, exact: true });
  await pick('添加引擎').waitFor();
  await manager.screenshot({ animations: 'disabled', path: join(out, 'manager-zh.png') });
  const current = manager.locator('button[aria-current="true"]');
  assert.match(await current.innerText(), /DSH/);
  // Unsupported builds have a single details row instead of a selectable engine.
  const claudeDetails = pick('查看 Claude Code 详情');
  if (await claudeDetails.count()) await claudeDetails.click();
  else await manager.getByRole('button', { name: /^Claude Code .*详情$/ }).click();
  await manager.getByRole('heading', { name: 'Claude Code', exact: true }).waitFor();
  await pick('重新核对').waitFor();
  await pick('返回').click();
  await pick('查看 Codex 详情').press('Enter');
  await manager.getByRole('heading', { name: 'Codex', exact: true }).waitFor();
  await pick('返回').click();
  assert.ok(await pick('查看 Codex 详情').evaluate(el => document.activeElement === el));
  await manager.getByRole('button', { name: /^Codex/ }).click();
  await pick('核对 Codex 连接').waitFor();
  await pick('取消').click();
  await openPicker();
  await manager.getByRole('button', { name: /^OpenCode/ }).click();
  await pick('检测账号和模型').waitFor();
  await manager.getByRole('group', { name: 'OpenCode' }).waitFor();
  await pick('取消').click();
  await openPicker();
  await current.waitFor();
  assert.match(await current.innerText(), /DSH/);
  console.log('PASS DSH Web: direct Codex and OpenCode review, cancel, Claude details and keyboard return');
  await pick('添加引擎').click();
  await manager.getByText('未找到', { exact: true }).first().waitFor();
  await manager.screenshot({ animations: 'disabled', path: join(out, 'catalog-zh.png') });
  await pick('DevEco Code').click();
  await manager.getByText('deveco acp', { exact: true }).waitFor();
  assert.equal(await manager.getByLabel('显示名称').inputValue(), 'DevEco Code · ACP');
  await pick('返回').click();
  await copyFile(source, sample);
  await chmod(sample, 0o700);
  await pick('刷新').click();
  await manager.getByText('已找到 · 待检测', { exact: true }).first().waitFor();
  await pick('Goose').click();
  await manager.getByText(sample, { exact: true }).waitFor();
  assert.equal(await manager.getByRole('textbox').count(), 0);
  await manager.screenshot({ animations: 'disabled', path: join(out, 'found-zh.png') });
  await page.close();
  console.log('PASS DSH Web: Chinese dark catalog, DevEco command and refresh after local installation');
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1240, height: 840 } });
  page.setDefaultTimeout(9800);
  page.on('pageerror', (err) => console.log('pageerror', err.message.slice(0, 160)));
  await installOverlayHandler(page, () => {});
  await page.goto(host.url);
  await dismissFirstRunOverlays(page, () => {}, 'dispatch');
  await openSidebarSession(page, sessionId);
  const button = (name) => page.getByRole('button', { name, exact: true }).last();
  const menu = async (name) => {
    await button('Execution engine').click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await menu('Usage…');
  const usage = page.locator('[data-usage-dialog]');
  await usage.getByRole('button', { name: 'DSH', exact: true }).click();
  await usage.getByText('Native DSH statistics', { exact: true }).waitFor();
  assert.equal(await usage.getByText('Codex', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  console.log('PASS Chinese dark and English light: usage opens for DSH without a Codex history');
  // Exercise the real host menu repeatedly without giving permission to start anything.
  for (let index = 0; index < 50; index++) {
    await button('Execution engine').click();
    const manage = page.getByRole('menuitem', { name: 'Manage engines…', exact: true });
    await manage.waitFor();
    await page.keyboard.press('Escape');
    await manage.waitFor({ state: 'hidden' });
  }
  console.log('PASS DSH Web: 50 menu opens and dismissals');
  await menu('Manage engines…');
  const modal = page.getByRole('dialog').last();
  await button('Add engine').waitFor();
  assert.equal(await modal.getByRole('button', { name: /Qwen Code|Custom local ACP/ }).count(), 0);
  await button('Add engine').click();
  await modal.getByText('Found · Check required').first().waitFor();
  await page.screenshot({ animations: 'disabled', path: join(out, 'catalog.png') });
  await button('Goose').click();
  await modal.getByText(sample, { exact: true }).waitFor();
  await modal.getByRole('heading', { name: 'Goose' }).waitFor();
  assert.equal(await modal.getByRole('textbox').count(), 0);
  assert.equal(await modal.locator('textarea').count(), 0);
  assert.ok(await button('Check connection').isDisabled());
  await modal.getByRole('checkbox').check();
  await button('Check connection').click();
  await button('Test two turns').click();
  await button('Use for 研究员').waitFor();
  await button('Back').click();
  await button('Add engine').click();
  await modal.getByText('Added · View settings').waitFor();
  await button('Goose').click();
  await button('Remove').click();
  await button('Remove').click();
  await modal.getByRole('button', { name: /Goose/ }).waitFor({ state: 'detached' });
  await button('Add engine').click();
  await button('Qwen Code').click();
  await modal.getByText('qwen --acp', { exact: true }).waitFor();
  assert.ok(!(await modal.getByRole('checkbox').isChecked()));
  await button('Back').click();
  await modal.getByRole('textbox', { name: 'Search engines' }).fill('not-in-the-list');
  await modal.getByText('No matching engines.').waitFor();
  console.log(
    'PASS DSH Web: catalog, prefilled offline fixture, consent, trial, existing connection and manual fallback',
  );
  await button('Custom local ACP').click();
  await modal.getByLabel('Display name').fill('Pine ACP');
  await modal.getByLabel('Absolute path on this host').fill(program);
  await modal.getByRole('checkbox').check();
  await button('Check connection').press('Enter');
  await modal.getByText('Connected · Trial needed').last().waitFor();
  assert.equal(await button('Use for 研究员').count(), 0);
  await button('Test two turns').click();
  await button('Use for 研究员').waitFor();
  await button('Back').click();
  await page.screenshot({ animations: 'disabled', path: join(out, 'directory.png') });
  const search = modal.getByRole('textbox', { name: 'Search engines' });
  await search.fill('not-in-the-list');
  await modal.getByText('No matching engines.').waitFor();
  await search.fill('pine');
  await button('Details for Pine ACP').click();
  await button('Use for 研究员').waitFor();
  await button('Test role and instruction support').click();
  await modal.getByText(/Offline text test passed/).waitFor();
  await button('Back').click();
  assert.equal(await search.inputValue(), 'pine');
  await modal.getByRole('button', { name: /^Pine ACP/ }).press('Enter');
  const profile = modal.getByRole('checkbox');
  await profile.first().waitFor();
  assert.equal(await profile.count(), 2);
  for (const box of await profile.all()) {
    assert.equal(await box.isChecked(), false);
    await box.check();
  }
  assert.equal(await modal.locator('pre').count(), 2);
  assert.equal(await modal.locator('details').count(), 0);
  console.log('PASS offline role/instructions default off, no history or memory grants');
  await button('Confirm switch').click();
  const composer = page.locator('[data-main-chat-composer]:visible');
  const text = composer.locator('textarea');
  const send = async (value) => {
    await text.fill(value);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
  };
  const reply = page.locator('[data-bot-main-chat-reply]');
  const token = randomUUID();
  await send('Code: ' + token);
  await reply.nth(0).getByText('OK', { exact: true }).waitFor();
  await send('previous?');
  await reply.nth(1).getByText(token, { exact: true }).waitFor();
  await send('wait-for-stop');
  await composer.getByRole('button', { name: 'Stop', exact: true }).click();
  await reply.nth(2).and(page.locator('[data-state=stopped]')).waitFor();
  assert.equal(await reply.count(), 3);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ animations: 'disabled', path: join(out, 'replies.png') });
  await menu('Manage engines…');
  const active = modal.locator('button[aria-current=true]');
  await active.waitFor();
  assert.match(await active.innerText(), /Pine ACP/);
  await modal.getByRole('button', { name: /^DSH/ }).click();
  await button('Use DSH').click();
  await composer.waitFor({ state: 'hidden' });
  assert.equal(await reply.count(), 3);
  console.log('PASS DSH Web: add ACP, test twice, switch, two rounds, stop, switch back, three timeline replies');
  // Simulate a new installation at the same path after ending the active conversation.
  await chmod(program, 0o500);
  await page.setViewportSize({ width: 535, height: 760 });
  await menu('Manage engines…');
  await button('Add engine').click();
  await button('Goose').waitFor();
  await button('Goose').focus();
  await page.screenshot({ animations: 'disabled', path: join(out, 'narrow.png') });
  assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await button('Back').click();
  const entry = modal.getByRole('button', { name: /^Pine ACP/ });
  await entry.waitFor();
  await modal.screenshot({ animations: 'disabled', path: join(out, 'picker-narrow.png') });
  assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await entry.press('Enter');
  await modal.getByText('Program changed', { exact: true }).last().waitFor();
  await page.screenshot({ animations: 'disabled', path: join(out, 'upgrade.png') });
  await button('Review again').click();
  await modal.getByRole('checkbox').check();
  await button('Check connection').click();
  await button('Test two turns').click();
  await button('Use for 研究员').waitFor();
  for (const action of ['Disable', 'Remove']) {
    await button(action).click();
    await modal.getByText('Bots using this connection', { exact: false }).waitFor();
    await button(action).click();
    if (action === 'Disable') {
      await modal.getByText('Disabled', { exact: true }).last().waitFor();
      await button('Back').click();
      await entry.click();
      await button('Review again').waitFor();
      assert.equal(await button('Use for 研究员').count(), 0);
    }
  }
  await button('Add engine').waitFor();
  assert.equal(await entry.count(), 0);
  assert.ok(await button('Add engine').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Escape');
  await modal.waitFor({ state: 'hidden' });
  assert.equal(await reply.count(), 3);
  console.log('PASS DSH Web: keyboard, narrow view, change, re-check, disable, remove and preserve history');
} catch (error) {
  if (page) {
    await page.screenshot({ animations: 'disabled', path: join(out, 'failed.png') });
    console.log((await page.locator('body').innerText()).slice(-1100));
  }
  throw error;
} finally {
  await browser?.close();
  await host.stop();
}
