// Without a prior package, verify cold + hot reload. For a 0.4 round trip,
// supply a 0.2.1-rc.2 snapshot and its DSH_BOT_BASELINE_DSH_BIN.
// node scripts/bot-work-review-restart.mjs .dsh-dev/work-review-rcX-... .dsh-dev/.../unpacked/package
import { desktop040Versions } from './deepening/desktop-runtime.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { webHost } from './deepening/b4-web-host.mjs';
import { openStoredSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

const home = resolve('.dsh-dev');
assert.equal(process.env.DSH_HOME, home);
const pkg = resolve('packages/dsh-bot');
const version = execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8' }).trim();
const [source, prior] = await Promise.all(process.argv.slice(2).map(file => realpath(file)));
const cli = desktop040Versions.includes(version) ? 'desktop040' : { '0.2.1-rc.2': 'rc2', '0.2.2-rc.5': 'rc5' }[version];
// With no prior package, only verify cold/hot reload. For a cross-Host
// round trip restore the original snapshot: 0.4 workspace storage is v3
// and cannot be opened by a Host expecting v2.
const migrating = cli === 'desktop040' && !!prior;
const origin = migrating ? 'rc2' : cli;
assert.ok(cli && source?.startsWith(join(home, 'work-review-' + origin + '-')));
assert.ok(!prior || prior.startsWith(home + sep));
const checkpoint = await access(join(source, 'checkpoint')).then(() => join(source, 'checkpoint'), () => source);
const ready = JSON.parse(await readFile(join(source, 'ready.json')));
assert.equal(JSON.parse(await readFile(join(source, 'verified.json'))).repliesStillHeld, 2);
const root = await mkdtemp(join(home, 'work-restart-'));
console.log(version, root);
const hash = async path => createHash('sha256').update(await readFile(path)).digest('hex');
const old = join(root, 'prior');
if (prior) {
  await cp(prior, old, { recursive: true, verbatimSymlinks: true });
  await symlink(join(pkg, 'node_modules'), join(old, 'node_modules'));
}
// A fixture inside packages/dsh-bot resolves the current package's browser
// bundle as an additional copy even while the Host loads the prior artifact.
const fixture = join(root, 'fixture/pkg/tests/bot-work-review-restart-profile.mjs');
await mkdir(join(root, 'fixture/pkg/tests'), { recursive: true });
await symlink(resolve('scripts'), join(root, 'scripts'));
await symlink(join(pkg, 'tests/deepening'), join(root, 'fixture/pkg/tests/deepening'));
await cp(join(pkg, 'tests/bot-work-review-restart-profile.mjs'), fixture);
const { chromium } = createRequire(join(pkg, 'package.json'))('playwright-core');
let input = checkpoint, original;
const currentCli = process.env.DSH_BOT_DSH_BIN;
const baselineCli = process.env.DSH_BOT_BASELINE_DSH_BIN;
if (migrating) assert.ok(currentCli && baselineCli, 'Provide both the current and snapshot CLIs');
for (const suite of prior ? ['reload', 'rollback', 'restore'] : ['reload']) {
  const rollback = migrating && suite === 'rollback';
  if (migrating) process.env.DSH_BOT_DSH_BIN = rollback ? baselineCli : currentCli;
  const hostVersion = execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8' }).trim();
  assert.equal(hostVersion, rollback ? '0.2.1-rc.2' : version);
  const dir = join(root, suite);
  const path = file => join(dir, file);
  const read = async file => JSON.parse(await readFile(path(file), 'utf8'));
  const wait = async file => {
    for (let i = 0; i < 250; i++) {
      const problem = await read('failure.json').catch(() => undefined);
      assert.ok(!problem, problem?.error);
      const result = await read(file).catch(() => undefined);
      if (result) return result;
      await delay(100);
    }
    throw Error('Missing ' + file);
  };
  const bundle = suite === 'rollback' ? old : pkg;
  await mkdir(path('seed/node_modules'), { recursive: true });
  await symlink(bundle, path('seed/node_modules/dsh-botgroup'));
  const manifest = JSON.parse(await readFile(join(source, 'seed/package.json')));
  manifest.dependencies['dsh-botgroup'] = 'link:' + bundle;
  await writeFile(path('seed/package.json'), JSON.stringify(manifest));
  await writeFile(path('ready.json'), JSON.stringify(ready));
  for (const key of ['sessions', 'storage', 'home/dsh-bot']) {
    await cp(join(rollback ? checkpoint : input, key), path(key), { recursive: true, verbatimSymlinks: true });
  }
  const host = await webHost(dir, suite, undefined, fixture,
    ['- id: dsh-bot', '  config:', '    externalDispatch:', '      enabled: true'], { seedProfile: path('seed') });
  let browser, page;
  try {
    browser = await chromium.launch({ executablePath: process.env.DSH_CHROME_BIN ??
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', env: host.env, chromiumSandbox: true, headless: true });
    page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 980 } });
    page.setDefaultTimeout(14000);
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
    await installOverlayHandler(page, () => {});
    await page.goto(host.url);
    await dismissFirstRunOverlays(page, () => {}, 'work-restart');
    // The same main may belong to Bots or to its private workspace on a
    // legacy host. Read the fixture's current owner before expanding it.
    const { workspaces } = (await read('storage/workspace.json')).tables;
    await openStoredSidebarSession(page, ready.sessionId, workspaces);
    const history = async label => {
      const card = page.locator('[data-dispatch-message="' + ready.messageId + '"]:visible');
      await card.getByText(/DISPATCH_RECEIPT/).first().waitFor();
      assert.equal(await card.count(), 1);
      const replies = page.locator('[data-bot-main-chat-reply]:visible');
      await replies.filter({ hasText: 'TURN_RECEIPT TULIP' }).nth(1).waitFor();
      assert.equal(await replies.count(), 3);
      assert.equal(await replies.nth(2).getAttribute('data-state'), 'stopped');
      const panel = page.locator('[data-bot-panel="work-review"]:visible').first();
      const dict = JSON.parse(await readFile(join(bundle, 'locale/en.json'))).ui;
      if (!await panel.isVisible()) await page.getByRole('button', { name: dict['badge.open'].replace('{name}', 'Researcher'), exact: true }).click();
      await panel.getByRole('tab', { name: dict['botPanel.tasks'], exact: true }).click();
      // Versions that predate the Tasks list only show the dispatch history.
      if (suite === 'rollback' && !dict['workReview.work']) {
        await panel.locator('summary').filter({ hasText: dict['engine.newTask'] }).click();
        const history = panel.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'DISPATCH_RECEIPT' }) });
        const result = panel.locator('summary').filter({ hasText: 'DISPATCH_RECEIPT' });
        await history.first().waitFor({ state: 'attached' });
        if (!await result.first().isVisible()) await history.nth(1).locator(':scope > summary').click();
        await result.nth(1).waitFor();
        assert.equal(await result.count(), 2);
        assert.equal(await panel.locator('[data-bot-work-list]').count(), 0);
      } else {
        await panel.locator('[data-bot-work-row][data-work-state="stopped"]').waitFor();
        assert.equal(await panel.locator('[data-bot-work-list="tasks"]:visible').count(), 1);
      }
      await page.screenshot({ path: path(label + '.png') });
    };
    await history('cold');
    if (suite === 'reload') {
      await writeFile(path('reload'), '');
      await wait('reloaded.json');
      await history('hot');
    }
    const workspace = page.locator('[role="treeitem"][data-row-key^="workspace:"]').filter({ hasText: 'Reviewers' });
    await workspace.waitFor();
    if (await workspace.getAttribute('aria-expanded') !== 'true') await workspace.click();
    await page.locator('[role="treeitem"][data-row-key^="session:group-root-"]').filter({ hasText: 'Reviewers' }).click();
    const queue = page.locator('[data-group-export-queue="' + ready.groupId + '"]:visible');
    await queue.waitFor();
    assert.match(await queue.locator('[data-export-queue-toggle]').innerText(), /2/);
    await page.screenshot({ path: path('approvals.png') });
    await writeFile(path('finish'), '');
    const receipt = await wait('verified.json');
    if (original) assert.deepEqual(receipt, original);
    original = receipt;
    assert.equal(host.requests(), 0);
    await writeFile(path('result.json'), JSON.stringify({ version: hostVersion, suite, ...receipt,
      client: await hash(join(bundle, 'lib/client.js')), host: await hash(join(bundle, 'lib/index.js')) }, null, 2));
    console.log('PASS', suite, receipt.receipts.length, 'receipts, two pending approvals, no model calls');
    if (!rollback) input = dir;
  } catch (error) {
    if (page && !page.isClosed()) {
      await writeFile(path('ui.txt'), await page.locator('body').innerText());
      await page.screenshot({ path: path('failure.png') });
    }
    throw error;
  } finally {
    await browser?.close();
    await host.stop();
  }
}
