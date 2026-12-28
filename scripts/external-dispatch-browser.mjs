// Real isolated DSH Host and browser; only the model and attested executor are fixtures.
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { webHost } from './deepening/b4-web-host.mjs';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

const root = process.cwd();
assert.equal(process.env.DSH_HOME, resolve(root, '.dsh-dev'));
const interactive = process.argv.includes('--computer-use');
const dir = resolve(root, '.dsh-dev/dispatch-2a', 'browser-' + process.pid + '-' + Date.now());
await mkdir(dir, { recursive: true }); console.log(dir);
const host = await webHost(dir, 'external-dispatch-fixture', process.env.DSH_BOT_ARTIFACT, resolve(root, 'packages/dsh-bot/tests/external-dispatch-profile.mjs'),
  ['- id: dsh-bot', '  config:', '    memoryGrantTtlMs: ' + (interactive ? 300000 : 7000), '    externalDispatch:', '      enabled: true'], { offline: false });
let browser, page;
try {
  const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
  const cache = join(homedir(), 'Library/Caches/ms-playwright');
  const executablePath = (await readdir(cache).catch(() => [])).sort().reverse().map(name => join(cache, name, 'chrome-headless-shell-mac-arm64/chrome-headless-shell')).find(existsSync)
    ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ executablePath: interactive ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : executablePath, headless: true, env: host.env, chromiumSandbox: true });
  const locale = process.env.DISPATCH_TEST_LANG === 'zh' ? 'zh' : 'en';
  const dict = JSON.parse(await readFile(resolve('packages/dsh-bot/locale/' + locale + '.json'))).ui;
  page = await browser.newPage({ locale: locale === 'zh' ? 'zh-CN' : 'en-US', colorScheme: locale === 'zh' ? 'dark' : 'light' });
  page.setDefaultTimeout(20000);
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await installOverlayHandler(page, () => {});
  await page.goto(host.url); await dismissFirstRunOverlays(page, () => {}, 'dispatch');
  const { sessionId } = JSON.parse(await readFile(join(dir, 'ready.json')));
  const panel = page.locator('[data-bot-panel="dispatch-check"]:visible').first();
  async function openPanel() {
    await openSidebarSession(page, sessionId);
    if (!await panel.isVisible()) await page.getByRole('button', { name: dict['badge.open'].replace('{name}', 'Dispatch Check'), exact: true }).click();
    await panel.waitFor();
  }
  await openPanel(); await panel.getByRole('button', { name: dict['botPanel.settings'] }).click();
  const detail = page.locator('[data-bot-detail="dispatch-check"]:visible');
  if (!await detail.getByRole('checkbox', {name:/Codex/}).isVisible()) await detail.getByRole('tab', {name:dict['detail.settings'],exact:true}).click();
  const checkbox = detail.getByRole('checkbox', {name:/Codex/});
  await checkbox.click();
  await detail.getByRole('checkbox', {name:/Codex/,checked:true,disabled:false}).waitFor();
  await detail.getByRole('button', {name:dict['chat.openChat'],exact:true}).click();
  await openPanel(); await panel.getByRole('tab', {name:dict['botPanel.tasks'],exact:true}).click();
  await panel.locator('[data-bot-work-form] > summary').filter({hasText:dict['engine.newTask']}).click();
  await panel.getByLabel(dict['dispatch.directory'], {exact:true}).fill(dir);
  await panel.getByLabel(dict['dispatch.task'], {exact:true}).fill('Check the fixture');
  const previewButton = panel.getByRole('button',{name:dict['dispatch.preview'],exact:true});
  await previewButton.focus(); await previewButton.press('Enter');
  const readOnlyPreview = panel.getByText(dict['dispatch.read-only'], {exact:true}).and(panel.locator('p'));
  await readOnlyPreview.waitFor();
  await panel.getByRole('button',{name:dict['dispatch.edit'],exact:true}).click();
  await panel.getByRole('button',{name:dict['dispatch.preview'],exact:true}).click();
  await readOnlyPreview.waitFor();
  if (locale === 'zh') await page.setViewportSize({width:950,height:800});
  await panel.screenshot({path:join(dir,'preview.png')});
  if (interactive) {
    await writeFile(join(dir, 'local-url'), host.url, { mode: 0o600 });
    console.log('READY_FOR_UI_CONFIRMATION');
  } else {
    const confirm = panel.getByRole('button',{name:dict['dispatch.confirm'],exact:true});
    await confirm.focus(); await confirm.press('Enter');
  }
  // The first preview was cancelled by editing. Both it and the single
  // confirmed task are grouped under the collapsed history.
  const history = panel.getByText(dict['dispatch.history'].replace('{count}', '2'), {exact:true});
  await history.waitFor({timeout:interactive ? 180000 : 30000});
  await history.click();
  await panel.getByText('EXTERNAL_RECEIPT_29275',{exact:false}).first().waitFor();
  await panel.locator('summary').filter({hasText:'EXTERNAL_RECEIPT_29275'}).click();
  await panel.screenshot({path:join(dir,'result.png')});
  await writeFile(join(dir,'check-next'),'1');
  for(let i=0;i<200 && !existsSync(join(dir,'receipt.json'));i++) {
    if (existsSync(join(dir,'failure.json'))) throw new Error(await readFile(join(dir,'failure.json'),'utf8'));
    await delay(100);
  }
  console.log(await readFile(join(dir,'receipt.json'),'utf8'));
} catch(error) {
  if (page) { await page.screenshot({path:join(dir,'failure.png')}); await writeFile(join(dir,'ui.txt'),await page.locator('body').innerText()); }
  throw error;
} finally { await browser?.close(); await host.stop(); if (interactive) await rm(join(dir, 'local-url'), {force:true}); }
