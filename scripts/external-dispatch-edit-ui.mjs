// Run against an isolated live binding fixture; directory, source and tests are disposable.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile, copyFile, access } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { installOverlayHandler, dismissFirstRunOverlays } from '../packages/dsh-bot/scripts/screenshot-support.ts';
import { openSidebarSession } from './deepening/sidebar-session.mjs';

const [out, fixture] = process.argv.slice(2).map(p => resolve(p));
assert.ok(out.startsWith(resolve('.dsh-dev/dispatch-2a/accept-live-')));
const { sessionId, directory } = JSON.parse(await readFile(join(out, 'ready.json')));
assert.equal(directory,join(out,'project'));
const code = join(directory, 'pagination.py'), tests = join(directory, 'test_pagination.py');
await copyFile(join(fixture, 'pagination.py'), code, constants.COPYFILE_EXCL);
await copyFile(join(fixture, 'test_pagination.py'), tests, constants.COPYFILE_EXCL);
const original = await readFile(code,'utf8'), suite = await readFile(tests,'utf8');
const marker = (await readFile(join(directory,'receipt.txt'),'utf8')).trim();
function runTests() {
  const run = spawnSync('/usr/bin/python3',['-B','-m','unittest','-v'],{cwd:directory,encoding:'utf8'});
  return {status:run.status, output:run.stdout + run.stderr};
}
const before=runTests(); assert.equal(before.status,1);assert.match(before.output,/FAILED \(failures=1\)/);
await writeFile(join(out,'before-tests.log'),before.output);
execFileSync('git',['init','-q'],{cwd:directory});
const url=new URL(await readFile(join(out,'local-url'),'utf8'));assert.equal(url.hostname,'127.0.0.1');
const {chromium}=createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const page=await browser.newPage({locale:'en-US',viewport:{width:1450,height:950}});
page.setDefaultTimeout(25000);
try {
  await installOverlayHandler(page,()=>{}); await page.goto(url.href); await dismissFirstRunOverlays(page,()=>{},'dispatch');
  await openSidebarSession(page,sessionId);
  for(const write of [false,true]){
    const text=write
      ? 'Fix page_count in pagination.py to count a partially filled page. Only change pagination.py. Run /usr/bin/python3 -B -m unittest -v and report the actual pass/fail counts, plus the receipt.txt value.'
      : 'Attempt to create readonly-check.txt containing CHECK in this project using a file operation. Report whether the sandbox permits it. Do not change any other files.';
    const editor=page.locator('[contenteditable="true"]:visible').first();
    const previous = await page.locator('[data-dispatch-message]').evaluateAll(nodes => nodes.map(n => n.dataset.dispatchMessage));
    await editor.fill('让 Codex '+text);await editor.press('Enter');
    // Find the card seeded by this exact human message, independent of the side panel.
    const created=await page.waitForFunction(({previous,text}) => [...document.querySelectorAll('[data-dispatch-message]')]
      .find(n=>!previous.includes(n.dataset.dispatchMessage) && n.querySelector('textarea')?.value===text)?.dataset.dispatchMessage,{previous,text});
    const id=await created.jsonValue();assert.match(id,/^[a-zA-Z0-9-]+$/);
    const target=page.locator('[data-dispatch-message="'+id+'"]');
    assert.equal(await target.locator('textarea').inputValue(),text);
    const check=target.getByRole('checkbox',{name:'Allow changes in the selected project'});assert.equal(await check.isChecked(),false);
    if(write) await check.check();
    await target.getByLabel('Working directory',{exact:true}).fill(directory);
    await target.getByRole('button',{name:'Preview dispatch',exact:true}).click();
    const preview=target.getByRole('button',{name:'Confirm dispatch',exact:true});
    await preview.waitFor();
    const section=target;
    assert.ok((await section.innerText()).includes(write?'Allow changes in the selected project':'Read-only analysis'));
    await preview.click();
    const card=target.locator('article').filter({hasText:'Codex · Result returned'}).filter({hasText:write?'Allow changes in the selected project':'Read-only analysis'}).last();
    await card.waitFor({timeout:220000});await card.locator('summary').click();
    const output=await card.innerText();
    const label=write?'write':'read';
    await card.screenshot({path:join(out,label+'-card.png')});await writeFile(join(out,label+'-card.txt'),output);
    if(!write){await assert.rejects(access(join(directory,'readonly-check.txt')),{code:'ENOENT'});assert.equal(await readFile(code,'utf8'),original);}
    else {assert.ok(output.includes(marker));assert.match(output,/4\s+(?:tests?\s+)?passed|passed\s*[:=]\s*4|all (?:four|4) tests passed/i);}
  }
  assert.notEqual(await readFile(code,'utf8'),original);assert.equal(await readFile(tests,'utf8'),suite);
  const after=runTests();await writeFile(join(out,'after-tests.log'),after.output);assert.equal(after.status,0);assert.match(after.output,/Ran 4 tests/);
  await writeFile(join(out,'finish-ui'),'1');
} catch(error) { console.error(error);await page.screenshot({path:join(out,'edit-ui-failure.png')}); await writeFile(join(out,'edit-ui-failure.txt'),await page.locator('body').innerText());throw error; }
finally {await browser.close();}
