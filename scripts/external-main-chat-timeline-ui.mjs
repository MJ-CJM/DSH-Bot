import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';

const root = resolve('.dsh-dev');
const directory = resolve(process.argv[2]);
assert.ok(directory.startsWith(root + sep), 'Isolated fixture directory required');
const url = new URL(await readFile(join(directory, 'local-url'), 'utf8'));
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
const fixture = JSON.parse(await readFile(join(directory, 'ready.json'), 'utf8'));
const { chromium } = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const browser = await chromium.launch({ executablePath: process.env.DSH_CHROME_BIN ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true });
try {
  const page = await browser.newPage({ locale:'en-US', viewport: {width: 1280,height: 860} });
  await installOverlayHandler(page, () => {});
  await page.goto(url.href);
  await dismissFirstRunOverlays(page, () => {}, 'unified');
  const observations = [];
  for (const phase of ['open', 'reload']) {
    if (phase === 'reload') await page.reload();
    await openSidebarSession(page, fixture.sessionId);
    const turn = page.locator('[data-bot-main-chat-turn]').filter({ hasText: fixture.prompt });
    const input = turn.locator('[data-bot-main-chat-input]');
    const reply = turn.locator('[data-bot-main-chat-reply]');
    try {
      await reply.getByText(fixture.answer, {exact:true}).waitFor({ timeout: 20000 });
    } catch (error) {
      await writeFile(join(directory, 'timeline-ui-observed.txt'), await page.locator('body').innerText());
      await page.screenshot({path:join(directory, 'timeline-ui-observed.png')});
      throw error;
    }
    const entries = [page.getByText(fixture.before, {exact:true}), input, reply, page.getByText(fixture.after, {exact:true})];
    const handles = [];
    for (const entry of entries) {
      assert.equal(await entry.count(), 1);
      handles.push(await entry.elementHandle());
    }
    const result = await page.evaluate(nodes => {
      function scrollport(node) {
        for (let el = node.parentElement; el; el = el.parentElement) {
          if (['auto','scroll'].includes(getComputedStyle(el).overflowY)) return el;
        }
      }
      return {
        ordered: nodes.slice(1).every((node, i) => Boolean(nodes[i].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)),
        oneScrollport: Boolean(scrollport(nodes[0])) && nodes.every(node => scrollport(node) === scrollport(nodes[0])),
        literalInput: nodes[1].textContent,
      };
    }, handles);
    assert.equal(result.ordered, true);
    assert.equal(result.oneScrollport, true);
    assert.equal(result.literalInput, fixture.prompt);
    assert.equal(await turn.count(), 1);
    observations.push({ phase, ordered: true, oneScrollport: true, turns: 1 });
    await page.screenshot({ path: join(directory, 'timeline-' + phase + '.png') });
  }
  await writeFile(join(directory, 'timeline-ui.json'), JSON.stringify({sessionId: fixture.sessionId, observations}, null, 2));
  console.log('PASS: mixed native and Codex turns in one ordered scrollport, one receipt after reload.');
} finally {
  await browser.close();
}
