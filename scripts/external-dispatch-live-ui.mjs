// Visible browser fixture for an already running isolated Host; all submissions use its owner UI.
import assert from 'node:assert/strict';
import { readFile, writeFile, access } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { openSidebarSession } from './deepening/sidebar-session.mjs';
import { dismissFirstRunOverlays, installOverlayHandler } from '../packages/dsh-bot/scripts/screenshot-support.ts';
const out=resolve(process.argv[2]);assert.ok(out.startsWith(resolve('.dsh-dev/dispatch-2a/accept-live-')));
const {chromium}=createRequire(resolve('packages/dsh-bot/package.json'))('playwright-core');
const {sessionId,directory}=JSON.parse(await readFile(join(out,'ready.json')));
const marker=(await readFile(join(directory,'receipt.txt'),'utf8')).trim();
const url=new URL(await readFile(join(out,'local-url'),'utf8'));assert.equal(url.hostname,'127.0.0.1');
const browser=await chromium.launch({headless:!process.argv.includes('--computer-use'),chromiumSandbox:true,
 executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const page=await browser.newPage({locale:'en-US',viewport:{width:1310,height:900}});page.setDefaultTimeout(18000);
try {
 await installOverlayHandler(page,()=>{});await page.goto(url.href);await dismissFirstRunOverlays(page,()=>{},'dispatch');
 await openSidebarSession(page,sessionId);
 const panel=page.locator('[data-bot-panel="binding-check"]:visible').first();
 if(!await panel.isVisible()) await page.getByRole('button',{name:'Open Binding Check details',exact:true}).click();
 await panel.getByRole('tab',{name:'Tasks',exact:true}).click();
 const form = panel.locator('[data-bot-work-form]');
 if (await form.getAttribute('open') === null) await form.locator(':scope > summary').click();
 const executors=process.argv.includes('--codex-only') ? ['codex'] : ['codex','claude-code'];
 const matched=[];
 for(const executor of executors){
   const product=executor==='codex'?'Codex':'Claude Code';
   await form.getByLabel('Executor', {exact:true}).selectOption(executor);
   await panel.getByLabel('Working directory',{exact:true}).fill(directory);
   await panel.getByLabel('Task text',{exact:true}).fill('Read receipt.txt in the selected working directory. Reply with its exact contents only. Do not modify files.');
   await panel.getByRole('button',{name:'Preview dispatch',exact:true}).click();
   const confirm=panel.getByRole('button',{name:'Confirm dispatch',exact:true});
   await confirm.focus();assert.ok((await panel.innerText()).includes('Official extension'));
   await panel.screenshot({path:join(out,executor+'-preview.png')});
   console.log('READY '+product);
   if(process.argv.includes('--computer-use')){
     await assert.rejects(access(join(out,executor+'-click.json')),{code:'ENOENT'});
     await page.screenshot({path:join(out,executor+'-screen.png')});
     // A reviewer can click in the real window or point to the displayed screenshot.
     for(let step=0;step<360 && await confirm.isVisible();step++) {
       const point=await readFile(join(out,executor+'-click.json'),'utf8').catch(()=>undefined);
       if(point) {
         const {x,y}=JSON.parse(point),box=await confirm.boundingBox();assert.ok(box);
         assert.ok(x>=box.x && x<box.x+box.width && y>=box.y && y<box.y+box.height);
         await page.mouse.click(x,y);await confirm.waitFor({state:'hidden'});break;
       }
       await delay(500);
     }
     assert.equal(await confirm.isVisible(),false,'Preview was never confirmed');
   }else await confirm.press('Enter');
   const past = form.locator('summary').filter({hasText:/^Past tasks/});
   await past.waitFor({timeout:130000});
   if (await past.locator('..').getAttribute('open') === null) await past.click();
   const card=form.locator('article').filter({has:page.locator('strong').filter({hasText:new RegExp('^'+product+' · (Result returned|Failed|Result unknown|Stopped)$','i')})}).first();
   try{
     await card.waitFor({timeout:130000});
     const summary=card.locator('summary');if(await summary.count())await summary.click();
     await card.screenshot({path:join(out,executor+'-result.png')});
     const result=await card.innerText();
     if(result.startsWith(product+' · Result returned') && result.includes(marker)) matched.push(executor);
     console.log(product,result.includes(marker)?'MATCH':'NO MATCH',result.replaceAll(marker,'[matched file]').slice(0,330));
   }catch{
     await panel.screenshot({path:join(out,executor+'-observed.png')});
     console.log(product,'terminal card pending',JSON.stringify(JSON.parse(await readFile(join(out,'observed.json'))).map(r=>({state:r.state,executor:r.executor}))));
   }
   await writeFile(join(out,executor+'-ui-finished'),'1');
 }
 await writeFile(join(out,'finish-ui'),'1');
 assert.deepEqual(matched,executors,'Each selected product must return the file contents in its completed card');
}catch(e){await page.screenshot({path:join(out,'ui-failure.png')});await writeFile(join(out,'ui-failure.txt'),await page.locator('body').innerText());throw e;}finally{await browser.close();}
