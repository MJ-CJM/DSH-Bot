import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { webHost } from './deepening/b4-web-host.mjs';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
await mkdir(join(process.env.DSH_HOME, 'dispatch-2a'), { recursive: true });
const out = await mkdtemp(join(process.env.DSH_HOME, 'dispatch-2a', 'acp-profile-'));
console.log(out);
await mkdir(join(out, 'project'));
const token = randomUUID();
const marker = randomUUID();
const log = [];
async function mockRoute(req, res) {
  const parts = [];
  for await (const part of req) parts.push(part);
  const { messages, model } = JSON.parse(Buffer.concat(parts));
  const text = JSON.stringify(messages);
  const last = JSON.stringify(messages.at(-1));
  log.push({
    model,
    token: text.includes(token),
    marker: text.includes(marker),
    identity: text.includes('Your Bot name is'),
  });
  if (last.includes(marker)) return;
  const code = text.match(/Code: ([\w-]+)/)?.[1];
  const answer = last.includes('exact code')
    ? code
    : last.includes('previous?') && text.includes(token)
      ? token
      : 'OK';
  res
    .writeHead(200, { 'content-type': 'application/json' })
    .end(JSON.stringify({ usage: { prompt_tokens: 30, completion_tokens: 4, total_tokens: 34 }, choices: [{ message: { content: answer }, finish_reason: 'stop' }] }));
}
const host = await webHost(
  out,
  'binding-direct-ui',
  process.argv[3] ? resolve(process.argv[3]) : undefined,
  resolve('packages/dsh-bot/tests/external-dispatch-binding-profile.mjs'),
  ['- id: dsh-bot', '  config:', '    externalDispatch:', '      enabled: true'],
  { offline: true, mockRoute, localModelFixture: true },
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
  page = await browser.newPage({ locale: 'en-US', viewport: { width: 1290, height: 924 } });
  page.setDefaultTimeout(19500);
  await installOverlayHandler(page, () => {});
  await page.goto(host.url);
  await dismissFirstRunOverlays(page, () => {}, 'dispatch');
  await openSidebarSession(page, sessionId);
  const button = (name) => page.getByRole('button', { name, exact: true }).last();
  const modal = page.getByRole('dialog').last();
  const menu = async (name) => {
    await button('Execution engine').click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  await menu('Manage engines…');
  await button('Add engine').click();
  await button('Qwen Code').click();
  await modal.getByLabel('Absolute path on this host').fill(resolve(process.argv[2]));
  await modal.getByRole('checkbox').check();
  await button('Check connection').click();
  await button('Review CLI profile').click();
  await button('Connect and test').waitFor();
  assert.equal(log.length, 0);
  await modal.screenshot({ path: join(out, 'profile.png') });
  await button('Connect and test').click();
  await button('Use for 研究员').click();
  assert.equal(log.length, 2);
  assert.ok(!log.some((l) => l.identity));
  const select = modal.locator('select');
  await button('Confirm switch').waitFor();
  await select.selectOption({ index: 1 });
  await modal.getByText('Qwen Code · second', { exact: true }).waitFor();
  await modal.screenshot({ path: join(out, 'model.png') });
  await button('Confirm switch').click();
  const composer = page.locator('[data-main-chat-composer]:visible');
  const send = async (value) => {
    await composer.locator('textarea').fill(value);
    await composer.getByRole('button', { name: 'Send', exact: true }).click();
  };
  const replies = page.locator('[data-bot-main-chat-reply]');
  await send('remember ' + token);
  await replies.nth(0).getByText('OK', { exact: true }).waitFor();
  await send('previous?');
  await replies.nth(1).getByText(token, { exact: true }).waitFor();
  const usage = page.locator('[data-engine-usage]');
  await usage.getByText(/68 tok/).waitFor();
  await usage.getByRole('button', { name: 'Statistics' }).click();
  await modal.getByText('68 tok', { exact: true }).first().waitFor();
  assert.equal(await modal.getByText('Codex', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await send('hold ' + marker);
  for (let i = 0; i < 120 && log.length < 5; i++) await page.waitForTimeout(100);
  assert.equal(log.length, 5);
  await composer.getByRole('button', { name: 'Stop', exact: true }).click();
  await replies.nth(2).and(page.locator('[data-state=stopped]')).waitFor();
  await send('previous?');
  await replies.nth(3).getByText(token, { exact: true }).waitFor();
  assert.deepEqual(
    log.map((l) => l.model),
    ['first', 'first', 'second', 'second', 'second', 'second'],
  );
  assert.ok(log[2].identity && log[5].identity && log[5].token && !log[5].marker);
  await page.screenshot({ path: join(out, 'recovery.png') });
  await menu('DSH');
  await button('Use DSH').click();
  await composer.waitFor({ state: 'hidden' });
  assert.equal(await replies.count(), 4);
  await menu('Usage…');
  await modal.getByText(/Reported 3\/4/).first().waitFor();
  await modal.getByRole('button', { name: 'Qwen Code', exact: true }).click();
  await modal.getByText('102 tok', { exact: true }).first().waitFor();
  await modal.screenshot({ animations: 'disabled', path: join(out, 'usage.png') });
  await page.keyboard.press('Escape');
  console.log('PASS usage: 3 measured, one interrupted, restored history after DSH switch');
  // Re-open the switch preview. The stopped exchange must never be part of Select all.
  await menu('Qwen Code');
  await modal.locator('summary').filter({ hasText: 'Previous messages' }).click();
  await button('Select all exchanges').click();
  const pairs = modal.getByRole('checkbox', { name: 'Include this exchange', exact: true });
  // The initial DSH exchange plus three completed ACP turns are eligible.
  assert.ok((await modal.innerText()).includes('Open acceptance chat'));
  assert.equal(await pairs.count(), 4);
  for (const pair of await pairs.all()) assert.ok(await pair.isChecked());
  await modal.getByText('4 of 4 exchanges selected', { exact: true }).waitFor();
  assert.ok(!(await modal.innerText()).includes(marker));
  await button('Deselect all').evaluate(el => el.scrollIntoView({ block: 'center' }));
  await modal.screenshot({ path: join(out, 'selected.png') });
  await pairs.nth(1).click();
  await modal.getByText('3 of 4 exchanges selected', { exact: true }).waitFor();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 640, height: 720 });
  await button('Select all exchanges').click();
  await button('Deselect all').click();
  await modal.getByText('0 of 4 exchanges selected', { exact: true }).waitFor();
  for (const pair of await pairs.all()) assert.ok(!(await pair.isChecked()));
  await modal.screenshot({ path: join(out, 'cleared.png') });
  assert.equal(log.length, 6);
  console.log('PASS select all, adjust and clear eligible history without a new model request');
  // A profile-only selection must still retire the thread, even with zero memory candidates.
  const once = modal.getByRole('checkbox', { name: 'Send all selected context for one turn, then close the thread' });
  await once.check();
  await button('Confirm switch').click();
  await send('profile only');
  await replies.nth(4).getByText('OK', { exact: true }).waitFor();
  await button('Reconnect').click();
  assert.equal(log.length, 7);
  assert.ok(log[6].identity && !log[6].token && !log[6].marker);
  await modal.locator('summary').filter({ hasText: 'Previous messages' }).click();
  await pairs.first().check();
  await once.check();
  await modal.screenshot({ animations: 'disabled', path: join(out, 'reconnected.png') });
  assert.ok(await pairs.first().isChecked());
  assert.ok(await once.isChecked());
  assert.equal(log.length, 7);
  console.log('PASS one-turn profile with no memories, closed thread, fresh review with stable selections');
  console.log('PASS private host: Qwen CLI, consent, model selection, role, recovery, DSH', log);
} catch (error) {
  console.log(log);
  if (page) {
    await page.screenshot({ path: join(out, 'failed.png') });
    console.log((await page.locator('body').innerText()).slice(-680));
  }
  throw error;
} finally {
  await browser?.close();
  await host.stop();
}
