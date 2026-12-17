import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { openBotsPanel } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

// A fresh DSH_HOME and synthetic credentials. No model requests or access to the desktop profile.
assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
assert.ok(process.argv[2], 'Supply the packed plugin under .dsh-dev');
const artifact = resolve(process.argv[2]);
assert.ok(artifact.startsWith(process.env.DSH_HOME + '/'));
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const root = resolve('.dsh-dev/engine-settings');
await mkdir(root, { recursive: true });
const out = await mkdtemp(root + '/web-');
console.log(out);
const fixture = resolve(out, 'ready.mjs');
await writeFile(fixture, `
export const inject = ['loader', 'dshBots', 'configEditor'];
export function apply(ctx) {
  ctx.effect(() => {
    const ready = (async () => {
      await ctx.loader.await();
      await ctx.dshBots.waitUntilReady();
      console.log('B4_WEB_READY');
    })();
    return async () => { await ready; };
  });
}
`);
const seeded = process.argv.includes('--existing');
const config = () => readFile(resolve(out, 'home/profiles/b4-browser/cordis.patch.yml'), 'utf8');
const patches = seeded ? ['- id: dsh-bot', '  config:', '    externalDispatch:', '      maxTaskChars: 5067'] : [];
for (const round of [0, 1, 2]) {
  const host = await webHost(out, 'engine-settings', artifact, fixture, patches,
    { preserveProfile: round > 0, offline: true, mockModel: false });
  let browser;
  try {
    browser = await chromium.launch({ env: host.env, headless: true, chromiumSandbox: true,
      executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    const lang = round === 1 ? 'en' : 'zh';
    const t = JSON.parse(await readFile(resolve('packages/dsh-bot/locale/' + lang + '.json'))).ui;
    const page = await browser.newPage({ locale: lang === 'en' ? 'en-US' : 'zh-CN',
      colorScheme: round === 1 ? 'light' : 'dark', viewport: { width: 1280, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(18000);
    await page.route('**/*', r => new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort());
    await installOverlayHandler(page, () => {});
    await page.goto(host.url);
    await dismissFirstRunOverlays(page, () => {}, 'engine-settings');
    await openBotsPanel(page, t['bots.title']);
    const panel = page.locator('[data-bots-page]:visible');
    await panel.locator('[data-settings-navigation]').click();
    await panel.getByRole('tab', { name: t['engine.settings'], exact: true }).click();
    const button = k => panel.getByRole('button', { name: t[k], exact: true });
    const settled = () => panel.locator('section[aria-busy=false]').filter({ hasText: t['engines.title'] }).first().waitFor();
    const shot = name => page.screenshot({ path: resolve(out, name + round + '.png') });
    await button(round === 1 ? 'engines.off' : 'engines.on').waitFor();
    await settled();
    await shot('initial');
    if (round !== 1) assert.equal(await button('acp.add').count(), 0);
    if (round < 2) {
      await button(round === 1 ? 'engines.off' : 'engines.on').click();
      await button(round === 1 ? 'engines.on' : 'engines.off').waitFor();
      await button('engines.scan').click();
      await settled();
      await shot('changed');
      const raw = await config();
      assert.ok(raw.includes('enabled: ' + (round === 0)));
      if (seeded) assert.match(raw, /maxTaskChars: 5067/);
      assert.match(raw, /seedExamples: false/);
      if (!round) {
        if (process.argv.includes('--unsupported')) {
          await panel.getByText(t['engines.host'], { exact: true }).waitFor();
          assert.equal(await button('acp.add').count(), 0);
        } else {
          await button('acp.add').waitFor();
          if (process.argv.includes('--check-codex')) {
            await button('engines.checkCodex').click();
            await panel.getByText(t['engines.loginHelp'], { exact: true }).waitFor();
            const lastCheck = panel.getByText(t['engines.lastCheck'], { exact: false });
            await lastCheck.waitFor();
            const checked = await lastCheck.innerText();
            await button('engines.scan').click();
            await settled();
            await panel.getByText(t['engines.loginHelp'], { exact: true }).waitFor();
            assert.equal(await lastCheck.innerText(), checked);
            await shot('signed-out');
          }
        }
      }
    }
    assert.deepEqual(errors, []);
    assert.equal(host.requests(), 0);
    console.log('PASS', ['enable + detect', 'persist + disable', 'disabled after restart'][round]);
  } finally {
    await browser?.close();
    await host.stop();
  }
}
