import { desktop040Versions } from './deepening/desktop-runtime.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { auditArtifact } from './p34-artifact.mjs';
import { webHost, closeWebFixture } from './deepening/b4-web-host.mjs';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

// Usage: node scripts/engine-defaults-browser.mjs --mock-only <frozen.tgz>
assert.equal(process.argv[2], '--mock-only');
assert.equal(process.argv.length, 4);
const artifact = resolve(process.argv[3]);
assert.equal(process.env.DSH_HOME, resolve('.dsh-dev'));
const version = execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8' }).trim();
assert.ok(desktop040Versions.includes(version), `Unexpected Host ${version}`);
const pkg = resolve('packages/dsh-bot');
const dir = await mkdtemp(resolve('.dsh-dev/work-review-engines-'));
console.log(version, dir);
const path = (file) => join(dir, file);
const save = (file, data = '') => writeFile(path(file), data);
const read = async (file) => JSON.parse(await readFile(path(file), 'utf8'));
const artifactAudit = await auditArtifact(process.cwd(), artifact, dir);
const installed = path('home/profiles/b4-browser/node_modules/dsh-botgroup');
await mkdir(path('node_modules/@openai/codex/bin'), { recursive: true });
await save(
  'node_modules/@openai/codex/package.json',
  JSON.stringify({
    type: 'module',
    version: '0.153.4',
    bin: { codex: 'bin/codex.js' },
  })
);
await copyFile(join(pkg, 'tests/bot-work-review-codex.mjs'), path('node_modules/@openai/codex/bin/codex.js'));
execFileSync('cc', ['-O1', join(pkg, 'tests/fixtures/offline-claude.c'), '-o', path('stub-claude')]);
const { chromium } = createRequire(join(pkg, 'package.json'))('playwright-core');
const events = async () =>
  (await readFile(path('events.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
let expected, workspace, project;
const metrics = [];
const reports = [];
for (const phase of ['setup', 'reopen', 'drift']) {
  const prior = phase !== 'setup';
  if (phase === 'drift') {
    await save('drop-model');
    const codexFile = 'node_modules/@openai/codex/bin/codex.js';
    const original = await readFile(path(codexFile), 'utf8');
    assert.ok(original.includes('fixture@example.invalid'));
    await save(codexFile, original.replace('fixture@example.invalid', 'second@example.invalid'));
  }
  const host = await webHost(
    dir,
    'engine-switch',
    artifact,
    join(pkg, 'tests/engine-defaults-profile.mjs'),
    ['- id: dsh-bot', '  config:', '    externalDispatch:', '      enabled: true'],
    { artifactAudit, preserveProfile: prior }
  );
  let browser, page;
  const errors = [];
  const locale = prior ? 'en' : 'zh';
  try {
    const dict = JSON.parse(await readFile(join(installed, 'locale', `${locale}.json`))).ui;
    const ready = await read('ready.json');
    const { sessionId, cwd } = ready;
    assert.equal(ready.prior, prior);
    assert.ok(cwd.endsWith('/home'));
    expected ??= sessionId;
    workspace ??= cwd;
    project ??= cwd;
    assert.equal(sessionId, expected);
    assert.equal(cwd, workspace);
    browser = await chromium.launch({
      executablePath: process.env.DSH_BOT_CHROMIUM,
      chromiumSandbox: true,
      headless: true,
      env: host.env,
    });
    const context = await browser.newContext({
      locale: prior ? 'en-US' : 'zh-CN',
      colorScheme: prior ? 'dark' : 'light',
      viewport: { width: 1380, height: 880 },
    });
    await context.route('**/*', (route) =>
      new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort()
    );
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(15000);
    await installOverlayHandler(page, () => {});
    await page.goto(host.url);
    await dismissFirstRunOverlays(page, () => {}, 'engine-defaults');
    await openSidebarSession(page, sessionId, 'Bots');
    const trigger = page.getByRole('button', { name: dict['engine.settings'], exact: true }).first();
    const dialog = page.getByRole('dialog', { name: dict['engine.settings'], exact: true });
    const select = async (name) => {
      await trigger.click();
      await page.getByRole('menuitem', { name, exact: true }).click();
      await dialog.waitFor();
    };
    const action = async (key) => {
      await dialog.getByRole('button', { name: dict[key], exact: true }).click();
    };
    const shot = async (name) => {
      await page.waitForTimeout(200);
      const info = await dialog.evaluate((d) => ({
        width: d.clientWidth,
        h: d.clientHeight,
        over: d.scrollWidth - d.clientWidth,
        fields: [...d.querySelectorAll('select,input[type=text],input[type=radio]')].filter((i) => i.offsetWidth > 0)
          .length,
        readOnly: [...d.querySelectorAll('input[type=checkbox]')].every((i) => !i.checked),
        bg: getComputedStyle(d).backgroundColor,
      }));
      assert.ok(info.over <= 1);
      assert.equal(info.fields, 0);
      assert.ok(info.readOnly);
      metrics.push({ name, ...info });
      assert.equal(await dialog.locator('code').innerText(), project);
      await dialog.screenshot({ path: path(`${name}.png`), animations: 'disabled' });
      return info;
    };
    const verify = async (name, reuse) => {
      const codex = name === 'Codex';
      if (reuse) {
        const compact = dialog.locator('[data-engine-reused]');
        await compact.waitFor();
        assert.equal(await compact.locator('code').innerText(), project);
        assert.match(await compact.innerText(), codex ? /fixture/ : /sonnet/);
        assert.equal(await dialog.locator('select,input[type=radio],input[id$="-directory"]').count(), 0);
      } else {
        const dirField = dialog.locator('input[id$="-directory"]');
        assert.equal(await dirField.inputValue(), project);
        if (!codex) {
          project = join(cwd, 'demo-project');
          await mkdir(project);
          await dirField.fill(project);
        }
      }
      await action(codex ? 'engine.verify' : 'engine.product.inspect');
      await dialog.getByText(dict['engine.connectionVerified'], { exact: true }).waitFor();
      if (reuse) {
        await shot(`${locale}-checked-${name.split(' ')[0]}`);
        await dialog.locator('[data-engine-checked] dl').waitFor();
        const result = await dialog.locator('[data-engine-checked] dl').evaluate((el) => ({
          r: el.getBoundingClientRect().bottom,
          view: el.closest('dialog')?.getBoundingClientRect().bottom ?? window.innerHeight,
        }));
        assert.ok(result.r < result.view - 40, 'The checked identity and model should fit above the footer');
        if (prior && !codex) {
          await page.setViewportSize({ width: 390, height: 760 });
          await shot('narrow-confirm');
          await page.setViewportSize({ width: 1380, height: 880 });
        }
        assert.equal(await dialog.locator('input[type=checkbox]:checked').count(), 0);
      }
      await action(codex ? 'engine.useCodex' : 'engine.product.confirm');
      await dialog.waitFor({ state: 'hidden' });
      await trigger.filter({ hasText: name }).waitFor();
      const last = (await events()).at(-1);
      assert.equal(last.kind, 'openChat');
      assert.equal(last.bound, true);
      assert.equal(last.directory, project);
      assert.equal(last.access, 'read-only');
      if (codex) {
        assert.equal(last.source, 'bundled');
        assert.equal(last.model, 'fixture');
        if (reuse) assert.equal(last.useSavedModel, true);
      } else {
        assert.equal(last.option, 'api-sonnet');
        assert.equal(last.model, 'sonnet');
      }
      if (reuse) {
        assert.deepEqual(last.choice.history, []);
        assert.deepEqual(last.choice.memories, []);
        assert.equal(last.includeRole, false);
        assert.equal(last.includeInstructions, false);
      }
    };
    const back = async () => {
      await select('DSH');
      await action('engine.useDsh');
      await dialog.waitFor({ state: 'hidden' });
      await trigger.filter({ hasText: 'DSH' }).waitFor();
      const last = (await events()).at(-1);
      assert.equal(last.kind, 'closeChat');
      assert.equal(last.bound, false);
      assert.equal(last.defaults.choices.length, 2);
      assert.equal(last.defaults.directory, project);
    };
    if (!prior) {
      await select('Codex');
      await dialog.locator('details summary').first().click();
      await dialog.locator('input[type=radio]').nth(1).check();
      await verify('Codex', false);
      await select('Claude Code');
      await dialog.locator('select').nth(0).selectOption('api');
      await dialog.locator('select').nth(1).selectOption('api-sonnet');
      await verify('Claude Code', false);
      await select('Codex');
      await shot('light-return');
      await verify('Codex', true);
      await back();
      await select('Claude Code');
      await shot('light-claude');
      await action('engine.editDefaults');
      assert.equal(await dialog.locator('select').nth(1).inputValue(), 'api-sonnet');
      await dialog.locator('select').nth(1).selectOption('api-haiku');
      await dialog.locator('input[id$="-directory"]').fill(dir);
      await action('actions.cancel');
    } else if (phase === 'reopen') {
      await select('Claude Code');
      await shot('dark-claude');
      await page.setViewportSize({ width: 390, height: 760 });
      await shot('narrow-claude');
      await page.setViewportSize({ width: 1380, height: 880 });
      await verify('Claude Code', true);
      await select('Codex');
      await shot('dark-return');
      await verify('Codex', true);
      await back();
    } else {
      await select('Claude Code');
      const auth = dialog.locator('select').nth(0),
        models = dialog.locator('select').nth(1);
      await dialog.getByText(dict['engine.savedModelMissing'], { exact: true }).waitFor();
      assert.equal(await auth.inputValue(), 'api');
      assert.equal(await models.inputValue(), '');
      assert.equal(await dialog.locator('input[id$="-directory"]').inputValue(), project);
      assert.ok(await dialog.getByRole('button', { name: dict['engine.product.inspect'], exact: true }).isDisabled());
      await models.selectOption('api-haiku');
      await action('engine.product.inspect');
      await dialog.getByText(dict['engine.connectionVerified'], { exact: true }).waitFor();
      assert.match(await dialog.locator('[data-engine-checked]').innerText(), /haiku/i);
      await action('actions.cancel');
      await select('Codex');
      await dialog.locator('[data-engine-reused]').waitFor();
      await action('engine.verify');
      await dialog.getByText(dict['engine.accountChanged'], { exact: true }).waitFor();
      assert.match(await dialog.locator('[data-engine-checked]').innerText(), /second@example\.invalid/);
      assert.equal(await dialog.locator('[data-engine-checked] code').innerText(), project);
      await action('actions.cancel');
      const seen = await events();
      assert.equal(seen.at(-1).bound, false);
      assert.equal(seen.at(-1).defaults.choices.find((c) => c.engine === 'claude-code').model, 'sonnet');
      await openSidebarSession(page, ready.sibling.sessionId, 'Bots');
      assert.ok(ready.sibling.cwd.endsWith('/other/home'));
      await select('Codex');
      const field = dialog.locator('input[id$="-directory"]');
      await field.waitFor();
      assert.equal(await field.inputValue(), ready.sibling.cwd);
      assert.equal(await dialog.locator('[data-engine-reused]').count(), 0);
      assert.equal(await dialog.locator('input[type=radio]').first().isChecked(), true);
      await action('actions.cancel');
      await select('Claude Code');
      await field.waitFor();
      assert.equal(await field.inputValue(), ready.sibling.cwd);
      assert.equal(await auth.inputValue(), 'cli');
      assert.equal(await models.inputValue(), 'cli-sonnet');
      await action('actions.cancel');
      console.log('PASS: missing model kept API source, account rotation shown, both canceled, second Bot isolated.');
    }
    const all = await events();
    assert.ok(!all.some((r) => ['sendChat', 'prepare', 'confirm'].includes(r.kind)));
    assert.equal(host.requests(), ready.requests);
    assert.deepEqual(errors, []);
    assert.ok(!existsSync(path('network-denials.jsonl')), 'An unexpected network request was blocked');
    const count = (kind) => all.filter((e) => e.kind === kind).length;
    const report = {
      phase,
      locale,
      initialModelCalls: ready.requests,
      extraModelCalls: host.requests() - ready.requests,
      inspections: count('inspectChat'),
      bindings: count('openChat'),
      unbindings: count('closeChat'),
      errors,
    };
    assert.equal(report.inspections, phase === 'setup' ? 3 : phase === 'reopen' ? 5 : 7);
    assert.equal(report.bindings, phase === 'setup' ? 3 : 5);
    assert.equal(report.unbindings, phase === 'setup' ? 1 : 2);
    reports.push(report);
    console.log('PASS', phase);
  } catch (e) {
    console.error('Failed engine defaults phase', phase, errors.slice(-2));
    if (page) {
      await page.screenshot({ path: path('failure.png') }).catch(() => {});
    }
    throw e;
  } finally {
    await closeWebFixture(browser, host);
  }
}
assert.equal(metrics.length, 9);
await save('verified.json', JSON.stringify({ version, sha256: artifactAudit.sha256, reports, metrics }, null, 2));
console.log(
  'PASS: repeated selection and cold recovery, cancellation, changed account and unavailable model, separate Bot'
);
