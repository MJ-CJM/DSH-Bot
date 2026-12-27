// Verify a shipped client against an isolated local DSH Host, 10,000 turns and 20,000 messages.
// Uses the offline group fixture. Never connect a user profile or a real model.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel } from './deepening/sidebar-session.mjs';
import { auditArtifact } from './p34-artifact.mjs';
import { scratch } from './proactive/worker.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const [mode, archive, snapshot = '.'] = process.argv.slice(2);
assert.equal(mode, '--mock-only');
const artifact = resolve(archive);
const dir = await scratch('group-history');
const built = resolve(snapshot);
assert.ok(built === process.cwd() || built.startsWith(`${resolve('.dsh-dev')}/`));
console.log(dir);
const audit = await auditArtifact(built, artifact, dir);
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const cli = process.env.DSH_BOT_CHROMIUM ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let host;
try {
  // Register the fixture outside the source package. A plugin entry below
  // packages/dsh-bot can cause DSH to load a second, local client bundle.
  const entry = resolve(dir, 'group-fixture.mjs');
  await writeFile(
    entry,
    'export { inject, apply } from ' +
      JSON.stringify(fileURLToPath(new URL('./group-history-browser-fixture.mjs', import.meta.url))) +
      ';',
  );
  const launch = (preserveProfile) =>
    webHost(
      dir,
      'native-bots-workspace',
      artifact,
      entry,
      [
        '- id: cua-runtime',
        '  disabled: true',
        '- id: agent-default-model',
        '  config:',
        '    provider: fold-offline',
        '    model: fixture',
      ],
      { artifactAudit: audit, mockModel: false, preserveProfile, hostTimeoutMs: 125000 },
    );
  host = await launch(false);
  const { rootSession } = JSON.parse(await readFile(resolve(dir, 'fixture.json'), 'utf8'));

  console.log('Seeded', rootSession, host.startupMs);
  await host.stop();
  host = undefined;
  const path = resolve(dir, 'storage/dsh_bot_groups.json');
  const file = JSON.parse(await readFile(path, 'utf8'));
  const seed = JSON.parse(await readFile(resolve(dir, 'seed.json'), 'utf8'));
  assert.equal(Object.keys(file.tables.turns ?? {}).length, 0);
  assert.equal(Object.keys(file.tables.deliveries ?? {}).length, 0);
  assert.equal(Object.keys(seed.turns).length, 10000);
  assert.equal(Object.keys(seed.deliveries).length, 10000);
  assert.equal(Object.values(file.tables.groups)[0]?.rootSessionId, rootSession);
  Object.assign(file.tables, seed);
  await writeFile(path, JSON.stringify(file));
  console.log('Opening real Host with', Object.keys(seed.turns).length, 'turns');
  host = await launch(true);
  console.log('Host restored', host.startupMs);
  await runPage(host, rootSession);
} catch (error) {
  console.error(
    String(error)
      .replace(/([?&]token=)[^\s&"'<>]+/g, '$1[redacted]')
      .slice(0, 420),
  );
  process.exitCode = 1;
} finally {
  await host?.stop();
}

async function runPage(host, rootSession) {
  const faults = [],
    sent = [];
  let browser, page;
  const counts = {};
  try {
    const previous = process.env.TMPDIR;
    process.env.TMPDIR = host.env.TMPDIR;
    try {
      browser = await chromium.launch({ executablePath: cli, env: host.env, headless: true, chromiumSandbox: true });
    } finally {
      if (previous === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = previous;
    }
    for (const language of ['zh', 'en']) {
      for (const key of Object.keys(counts)) delete counts[key];
      console.log('Checking history in', language);
      const t = JSON.parse(await readFile(resolve(built, `packages/dsh-bot/locale/${language}.json`), 'utf8')).ui;
      const context = await browser.newContext({
        locale: language === 'zh' ? 'zh-CN' : 'en-US',
        viewport: { width: language === 'zh' ? 1350 : 970, height: 820 },
        colorScheme: language === 'zh' ? 'light' : 'dark',
      });
      page = await context.newPage();
      page.setDefaultTimeout(38000);
      page.on('pageerror', (error) => faults.push(error.name));
      page.on('request', (req) => {
        const path = new URL(req.url()).pathname;
        if (path.includes('dshBot.groups/')) counts[path.split('/').at(-1)] = (counts[path.split('/').at(-1)] ?? 0) + 1;
        if (path.endsWith('/historyPage')) {
          const scope = req.postDataJSON()?.payload?.args?.query?.scope ?? 'unknown';
          counts[scope] = (counts[scope] ?? 0) + 1;
        }
        if (/dshBot\.groups\/(?:previewSend|send)$/.test(path)) sent.push(path.split('/').pop());
      });
      await page.route('**/*', (route) =>
        new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort(),
      );
      await installOverlayHandler(page, () => {});
      await page.goto(host.url, { waitUntil: 'domcontentloaded' });
      await dismissFirstRunOverlays(page, () => {}, 'native-bots-workspace');
      await page.getByRole('navigation').getByRole('button', { name: t['bots.title'], exact: true }).waitFor();
      await openBotsPanel(page, t['bots.title']);
      const bots = page.locator('[data-bots-page]:visible');
      await bots.getByRole('button', { name: t['groups.title'], exact: true }).click();
      const start = performance.now();
      console.log('Group click', counts);
      await bots.locator('[data-group-directory-chat]:visible').first().click();
      const composer = page.locator(`[data-workspace-group-composer="${rootSession}"]:visible`);
      const input = composer.locator('textarea:visible');
      await input.waitFor();

      const ms = () => Math.round(performance.now() - start);
      console.log('input visible ms', ms(), counts);
      await input.click();
      await input.fill('Draft only');
      assert.equal(await input.inputValue(), 'Draft only');
      console.log('draft ready ms', ms());
      const latest = page.locator('[data-group-author=bot]').filter({ hasText: 'Review 10000' }).first();
      await latest.waitFor();
      console.log('latest ms', ms(), counts);
      const stats = () =>
        page.evaluate(() => {
          const all = [...document.querySelectorAll('[data-group-message]')];
          return {
            dom: document.querySelectorAll('*').length,
            mounted: all.length,
            visible: all
              .filter((e) => {
                const r = e.getBoundingClientRect();
                return r.width && r.bottom > 0 && r.top < innerHeight;
              })
              .slice(0, 9)
              .map((e) => e.innerText.match(/(?:Question|Review) [0-9]+/)?.[0]),
            heap: performance.memory?.usedJSHeapSize,
          };
        });
      const first = await stats();
      console.log('first', first);
      assert.ok(first.visible.includes('Review 10000'));
      // The fixed fixture has 250 adjacent pairs. A boundary pair may need a
      // direct lookup, but a cold row mount must never fan out per reply.
      assert.ok(counts.historyPage > 0 && counts.historyPage < 20, 'Too many initial history requests');
      assert.ok((counts.message ?? 0) <= 3, 'Expected shared page reads for adjacent quotes');
      await latest.hover();
      await page.mouse.wheel(0, -1800);
      await page.waitForTimeout(800);
      const scrolled = await stats();
      console.log('scroll', scrolled);
      assert.notDeepEqual(scrolled.visible, first.visible);
      console.log('nav', await page.locator('[data-group-task-nav]').count(), counts);
      const initialDirectoryReads = counts.directory ?? 0;
      const nav = page.locator('[data-group-task-nav]:visible').first();
      await nav.locator('button').first().click();
      const search = nav.locator('input[type=search]');
      await nav.locator('[data-group-earlier-tasks]').waitFor();
      assert.equal(counts.directory - initialDirectoryReads, 1, 'Opening should read one page of task roots');
      await nav.locator('[data-task-start="10000"]').waitFor();
      await nav.locator('[data-group-earlier-tasks]').click();
      await nav.locator('[data-task-start="9800"]').waitFor();
      assert.equal(counts.directory - initialDirectoryReads, 2, 'Earlier tasks should load only on demand');
      console.log('PASS one directory read on open, one on demand');
      await search.fill('Question 9988');
      const selected = nav.locator('[data-task-start="9988"]').first();
      await selected.waitFor({ timeout: 22000 });
      console.log('menu ms', ms(), (await selected.innerText()).slice(0, 155), counts);

      // An early result must be searchable beyond the two pages already loaded.
      // Retain the original fixture numbering across all pages of the same snapshot.
      const scanStart = ms();
      await search.fill('Question 199');
      const early = nav.locator('[data-task-start="199"]');
      await early.waitFor({ timeout: 125000 });
      assert.match(await early.innerText(), /Question 199\b/);
      assert.equal(counts.directory - initialDirectoryReads, 50);
      console.log('PASS task 199 in earliest page, search ms', ms() - scanStart);
      await search.fill('Question 9988');
      await selected.click();
      await page.waitForTimeout(2100);
      console.log('jump', await stats(), counts, faults, sent);
      const dest = page.locator('[data-group-author=user]').filter({ hasText: 'Question 9988' }).first();
      const rect = await dest.boundingBox({ timeout: 2200 });
      console.log('jump rect', rect);
      assert.ok(rect && rect.y >= 0 && rect.y < page.viewportSize().height);
      assert.equal(sent.length, 0);
      assert.equal(faults.length, 0);
      assert.equal(await input.inputValue(), 'Draft only');
      console.log('PASS bounded reads, retained draft, scroll, task 9988, no sends');
      await context.close();
    }
  } catch (e) {
    console.log('request counts', counts, faults);
    throw e;
  } finally {
    await browser?.close();
  }
}
