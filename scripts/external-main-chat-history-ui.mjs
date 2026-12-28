import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { webHost } from './deepening/b4-web-host.mjs';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.equal(process.env.DSH_HOME,resolve('.dsh-dev'));
const dir=await mkdtemp(resolve('.dsh-dev/dispatch-2a/main-chat-history-'));
const host=await webHost(dir,'main-chat-history',process.env.DSH_BOT_ARTIFACT,resolve('packages/dsh-bot/tests/main-chat-history-profile.mjs'),[],{
  seedProfile:process.env.DSH_BINDING_PROFILE_TEMPLATE,
});
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
let browser;
try {
  const {sessionId,id}=JSON.parse(await readFile(join(dir,'ready.json'),'utf8'));
  browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.DSH_CHROME_BIN ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
  const page=await browser.newPage();
  await installOverlayHandler(page,()=>{});await page.goto(host.url);await dismissFirstRunOverlays(page,()=>{},'unified');
  const open=async()=>{
    await openSidebarSession(page,sessionId);
    await page.getByRole('button',{name:/^Earlier external conversations$|^此前的外部引擎对话$/}).click();
    const dialog=page.getByRole('dialog');
    await dialog.getByText('Historical answer',{exact:true}).waitFor();
    assert.equal(await dialog.locator('[data-bot-main-legacy]').count(),1);
    assert.ok(await dialog.locator('[data-bot-main-legacy="'+id+'"]').isVisible());
    assert.ok(await dialog.getByText('Approved role + legacy question',{exact:true}).isVisible());
    assert.ok(!await dialog.getByText('SCOPE MISMATCH',{exact:true}).count());
  };
  await open();await page.reload();await open();
  await writeFile(join(dir,'forget-now'),'');
  await page.getByText('Historical answer',{exact:true}).waitFor({state:'hidden',timeout:30000});
  assert.equal(await page.getByText('Approved role + legacy question',{exact:true}).count(),0);
  let forgotten;
  for(let tries=0;tries<120;tries++) {
    forgotten=await readFile(join(dir,'forgotten.json'),'utf8').catch(()=>undefined);
    if (forgotten)break;
    const failure=await readFile(join(dir,'failure.json'),'utf8').catch(()=>undefined);
    assert.ok(!failure,failure);await delay(250);
  }
  assert.ok(forgotten);
  await writeFile(join(dir,'ui.json'),JSON.stringify({scopeAndReload:true,visibilityAfterForget:false,...JSON.parse(forgotten)}));
  console.log(dir,'PASS: scoped earlier conversation, reload, actual forget and visible text removal');
} finally { await browser?.close();await host.stop(); }
