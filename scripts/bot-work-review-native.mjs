// From the repo root run DSH_HOME="$PWD/.dsh-dev" node scripts/bot-work-review-native.mjs
// Select a previously installed CLI via DSH_BOT_DSH_BIN. No install, build, or daily profile access.
import { desktop040Versions } from './deepening/desktop-runtime.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const version = execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8' }).trim();
const cli = desktop040Versions.includes(version) ? 'desktop040' : { '0.2.1-rc.2': 'rc2', '0.2.2-rc.5': 'rc5', '0.3.0-rc.1': 'rc1-03' }[version];
assert.ok(cli, `Unexpected Host ${version}`);
const language = cli === 'rc2' ? 'en' : 'zh';
const labels = JSON.parse(await readFile(resolve('packages/dsh-bot/locale',language+'.json'),'utf8')).ui;
const dir = await mkdtemp(resolve(`.dsh-dev/work-native-${cli}-`));
console.log(version, dir);
const path = file => join(dir, file);
const pkg = resolve('packages/dsh-bot');
const seedProfile = path('seed');
await mkdir(path('seed/node_modules'), { recursive: true });
await symlink(pkg, path('seed/node_modules/dsh-botgroup'));
await writeFile(path('seed/package.json'), JSON.stringify({ name: 'dsh-profile-b4-browser', private: true,
  dependencies: { 'dsh-botgroup': `link:${pkg}` },
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-botgroup'] } } }));
async function receipt(file) {
  for (let i = 0; i < 200; i++) {
    const error = await readFile(path('failure.json'), 'utf8').catch(() => undefined);
    assert.ok(!error, error);
    const data = await readFile(path(file), 'utf8').then(JSON.parse).catch(() => undefined);
    if (data) return data;
    await delay(50);
  }
  throw new Error(`Missing fixture response ${file}`);
}
const host = await webHost(dir, 'work-native', undefined, join(pkg, 'tests/bot-work-review-native.mjs'), [], { seedProfile });
const checks = [], errors = [];
let browser, page;
try {
  const { botName, botId, sessionId, approvalId } = await receipt('ready.json');
  const { chromium } = createRequire(join(pkg, 'package.json'))('playwright-core');
  process.env.TMPDIR = host.env.TMPDIR;
  browser = await chromium.launch({ headless: true, chromiumSandbox: true, env: host.env,
    ...(process.env.DSH_CHROME_BIN ? { executablePath: process.env.DSH_CHROME_BIN } : { channel: 'chrome' }) });
  const context = await browser.newContext({ locale: language === 'zh' ? 'zh-CN' : 'en-US',
    colorScheme: language === 'zh' ? 'dark' : 'light', viewport: { width: 1440, height: 980 } });
  await context.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => errors.push(String(error)));
  await installOverlayHandler(page, () => {});
  page.on('console', message => {
    if (/dsh-botgroup: failed:/.test(message.text())) {
      const failure = message.text().replace(/([?&]token=)[^& ]+/g, '$1[redacted]');
      errors.push(failure);
      console.error(failure);
    }
  });
  await page.goto(host.url);
  await dismissFirstRunOverlays(page, () => {}, 'work-native');
  const global = page.locator('[data-bot-work-list="global"]:visible');
  const row = global.locator(`[data-pending-kind="native"][data-pending-id="${sessionId}"][data-pending-bot="${botId}"]`);
  const chat = page.locator(`[data-conversation-content][data-conversation-session="${sessionId}"]:visible`);
  const approval = page.locator('[data-approval-key]:visible');
  const reject = approval.getByRole('button', { name: /^(拒绝|Reject)$/ });
  const shot = async name => {
    await page.screenshot({ path: path(`${name}.png`) });
    checks.push(name);
    console.log('PASS', name);
  };
  const list = async (name, count) => {
    await openBotsPanel(page, 'Bots');
    await page.getByRole('button', {name:labels['navigation.inbox'],exact:true}).click();
    await global.locator(`[data-work-pending-count="${count}"]`).waitFor();
    assert.equal(await row.count(), count);
    if (count) assert.ok((await row.innerText()).includes(botName));
    assert.doesNotMatch(await global.innerText(), /Synthetic review|Choose a sample format|Sample Alpha/);
    await shot(name);
  };
  const open = async () => {
    await row.getByRole('button').click();
    await chat.waitFor();
  };
  const review = async (name, i) => {
    await open();
    await reject.waitFor();
    assert.equal(await approval.count(), 1);
    assert.ok(await reject.isEnabled());
    assert.ok((await approval.innerText()).includes(`Synthetic review ${i}`));
    const key = await approval.getAttribute('data-approval-key');
    assert.ok(key);
    await shot(name);
    return key;
  };
  await list('global-one', 1);
  const original = await review('origin-active', 1);
  await list('still-pending', 1);
  assert.equal(await review('same-approval', 1), original);
  await reject.click();
  await approval.getByText(/Synthetic review 2/).first().waitFor();
  await list('replacement-one', 1);
  const replacement = await review('replacement-active', 2);
  assert.notEqual(replacement, original);
  await reject.click();

  const question = page.getByText('Choose a sample format', { exact: true });
  await question.waitFor();
  await list('question-one', 1);
  await open();
  await question.waitFor();
  await page.getByText('Sample Alpha', { exact: true }).click();
  await shot('question-active');
  await page.getByRole('button', { name: /^(提交|Submit)$/ }).click();
  const final = await receipt('receipt.json');
  assert.equal(final.audit[0].id, approvalId);
  assert.equal(final.sessionId, sessionId);
  await list('cleared', 0);
  assert.equal(host.requests(), 0);
  assert.deepEqual(errors, []);
  await writeFile(path('native-result.json'), JSON.stringify({ status: 'PASS', version, language, checks, original, replacement, final }, null, 2));
} catch (error) {
  await page?.screenshot({ path: path('failure.png') }).catch(() => {});
  throw error;
} finally {
  await browser?.close();
  await host.stop();
}
