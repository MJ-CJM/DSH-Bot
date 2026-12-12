// Run against a fresh isolated binding-live Host using its local-url. The fixture directory supplies the failing source and four tests.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { installOverlayHandler, dismissFirstRunOverlays } from '../packages/dsh-bot/scripts/screenshot-support.ts';
import { openSidebarSession } from './deepening/sidebar-session.mjs';

const [out, fixture] = process.argv.slice(2).map(arg => resolve(arg));
assert.ok(out.startsWith(resolve('.dsh-dev/dispatch-2a/accept-live-')));
const { sessionId, directory } = JSON.parse(await readFile(join(out, 'ready.json')));
assert.equal(directory, join(out, 'project'));
for (const name of ['pagination.py', 'test_pagination.py']) {
  await copyFile(join(fixture, name), join(directory, name), constants.COPYFILE_EXCL);
}
const source = await readFile(join(directory, 'pagination.py'), 'utf8');
const tests = await readFile(join(directory, 'test_pagination.py'), 'utf8');
const receipt = await readFile(join(directory, 'receipt.txt'), 'utf8');
async function runTests(label, expectedStatus) {
  const run = spawnSync('/usr/bin/python3', ['-B','-m','unittest','-v'], {cwd:directory, encoding:'utf8'});
  const output = run.stdout + run.stderr;
  await writeFile(join(out, label + '-tests.log'), output);
  assert.equal(run.status, expectedStatus);
  assert.match(output, /Ran 4 tests/);
  if (expectedStatus === 1) assert.match(output, /failures=1/);
}
await runTests('before', 1);
const url = new URL((await readFile(join(out, 'local-url'), 'utf8')).trim());
assert.equal(url.hostname, '127.0.0.1');
const {chromium} = createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const browser = await chromium.launch({executablePath: process.env.DSH_CHROME_BIN ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, chromiumSandbox: true});
const page = await browser.newPage({locale:'en-US', viewport:{width:1280,height:850}});
page.setDefaultTimeout(18000);
try {
  await installOverlayHandler(page, () => {});
  await page.goto(url.href);
  await dismissFirstRunOverlays(page, () => {}, 'codex-main-chat');
  await openSidebarSession(page, sessionId);
  const content = page.locator('[data-conversation-content][data-conversation-session="' + sessionId + '"]:visible');
  await content.getByRole('button', {name:'Chat engine',exact:true}).click();
  const codexMenu = page.getByRole('menuitem', {name:'Codex',exact:true});
  if (await codexMenu.isVisible().catch(() => false)) await codexMenu.click();
  const dialog = page.getByRole('dialog', {name:'Chat engine',exact:true});
  const codexTab = dialog.getByRole('tab', {name:'Codex',exact:true});
  if ((await codexTab.getAttribute('aria-selected')) !== 'true') await codexTab.click();
  await dialog.getByLabel('Working directory',{exact:true}).fill(directory);
  await dialog.getByRole('checkbox',{name:'Allow changes in this project'}).check();
  await dialog.getByRole('button',{name:'Check Codex connection'}).click();
  await dialog.getByRole('button',{name:'Use Codex'}).click();
  await dialog.waitFor({state:'hidden'});
  const composer = content.locator('[data-main-chat-composer]');
  const editor = composer.getByRole('textbox');
  await composer.getByText(/Can edit/).waitFor();
  assert.equal(await content.locator('textarea:visible,[contenteditable=true]:visible').count(),1);
  async function send(text) {
    await editor.fill(text);
    await composer.getByRole('button',{name:'Send',exact:true}).click();
    const turn = content.locator('[data-bot-main-chat-turn]').filter({has:page.getByText(text,{exact:true})});
    await turn.waitFor();
    assert.equal(await turn.count(),1);
    return turn;
  }
  async function expectState(turn, expected, timeout=170000) {
    const reply = turn.locator('[data-bot-main-chat-reply]:is([data-state="completed"],[data-state="stopped"],[data-state="failed"])');
    await reply.waitFor({timeout});
    assert.equal(await reply.getAttribute('data-state'), expected, 'See the isolated Bot reply for the terminal outcome');
    return reply;
  }
  const pause = () => delay(20000);
  const marker = 'DSH-' + randomUUID().slice(0,8);
  const first = await send('Retain this marker and reply only with it: ' + marker);
  await (await expectState(first,'completed')).getByText(marker,{exact:true}).waitFor();
  await pause();
  const second = await send('Which marker did I give you in my previous turn? Reply only with the marker.');
  await (await expectState(second,'completed')).getByText(marker,{exact:true}).waitFor();
  await pause();
  const interrupted = await send('Review the pagination source, wait twelve seconds, then write a detailed code review.');
  await composer.getByRole('button',{name:/^(Stop|Cancel task)$/}).click();
  await expectState(interrupted,'stopped',60000);
  await pause();
  const task = 'Fix the pagination bug in the selected project so partially filled last pages count. Modify only pagination.py, leave the original tests and receipt.txt intact, run /usr/bin/python3 -B -m unittest -v, and report “4 passed, 0 failed” only if true. Include the value stored in receipt.txt.';
  const edit = await send(task);
  const reply = await expectState(edit,'completed',240000);
  const output = await reply.innerText();
  assert.ok(output.includes(receipt.trim()));
  assert.match(output,/4\s+(?:tests?\s+)?passed|passed\s*[:=]\s*4|all (?:four|4) tests passed/i);
  assert.match(output,/Binding Check/);
  await runTests('after', 0);
  assert.notEqual(await readFile(join(directory,'pagination.py'),'utf8'), source);
  assert.equal(await readFile(join(directory,'test_pagination.py'),'utf8'), tests);
  assert.equal(await readFile(join(directory,'receipt.txt'),'utf8'), receipt);
  assert.deepEqual((await readdir(directory)).sort(), ['pagination.py','receipt.txt','test_pagination.py']);
  const ids = await content.locator('[data-bot-main-chat-turn]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-bot-main-chat-turn')));
  assert.equal(ids.length,4);assert.equal(new Set(ids).size,4);
  assert.equal(await content.locator('[data-dispatch-message]').count(),0);
  const ledger=join(out,'storage/dsh_bot_memory/external_dispatches');
  const names=(await readdir(ledger)).filter(name=>name.endsWith('.json'));
  const rows=await Promise.all(names.map(async name=>JSON.parse(await readFile(join(ledger,name),'utf8')).record));
  assert.equal(rows.length,4);
  assert.deepEqual(rows.map(row=>row.operationId).sort(),ids.slice().sort());
  assert.equal(new Set(rows.map(row=>row.turnId)).size,4);
  assert.equal(new Set(rows.map(row=>row.chatId)).size,1);
  assert.ok(rows.every(row=>row.chatId && row.turnId && row.sessionId===sessionId && row.access==='workspace-write'));
  await edit.screenshot({path:join(out,'binding-reply.png')});
  await page.screenshot({path:join(out,'binding-ui.png')});
  await writeFile(join(out,'binding-ui.json'),JSON.stringify({sessionId,turns:ids,chatId:rows[0].chatId,stopped:1,modelReplies:3,dispatches:0,receipt:receipt.trim(),output,changedFiles:['pagination.py'],tests:4},null,2));
  await writeFile(join(out,'finish-ui'),'verified');
  console.log('PASS direct Codex follow-up, stop and pagination reply, one native timeline and four distinct turns.');
} catch (error) {
  await page.screenshot({path:join(out,'binding-ui-failure.png')}).catch(()=>{});
  await writeFile(join(out,'binding-ui-failure.txt'),await page.locator('body').innerText().catch(()=>''));
  throw error;
} finally {await browser.close();}
