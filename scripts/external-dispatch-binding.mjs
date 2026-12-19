import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { execFileSync } from 'node:child_process';
import { webHost } from './deepening/b4-web-host.mjs';

const [version,mode='races']=process.argv.slice(2);
assert.ok(['0.2.1-rc.2','0.2.2-rc.5','0.3.0-rc.1','0.3.0-rc.2'].includes(version));
assert.ok(['direct-opencode','direct-ui','direct-group','bundled-probe','direct-probe','direct-chat','direct-note','races','materials','live-note','live','chat','unified','unified-blank','unified-settings','unified-restart'].includes(mode));
assert.equal(process.env.DSH_HOME,resolve('.dsh-dev'));
const base=resolve('.dsh-dev/dispatch-2a');await mkdir(base,{recursive:true});
const out=await mkdtemp(join(base,'accept-'+mode+'-'+version+'-'));console.log(out);
await mkdir(join(out,'project'));await writeFile(join(out,'project/receipt.txt'),randomUUID()+'\n');
assert.equal(execFileSync(resolve('scripts/dsh'), ['--version'], { encoding: 'utf8' }).trim(), version);
const executors=version.startsWith('0.3.0-rc.') ? ['codex'] : ['claude-code','codex'];
const packages=mode.startsWith('direct-') ? [] : executors.map(id=>'@deepseek-ai/dsh-subagent-'+id+'@'+version);
if(mode==='direct-opencode'){
  const model=process.env.DISPATCH_OPENCODE_MODEL;
  assert.match(model??'',/^[a-z0-9_-]+\/[a-zA-Z0-9._+-]+$/);
  await mkdir(join(out,'state/opencode'),{recursive:true});
  const [providerID,modelID]=model.split('/');
  await writeFile(join(out,'state/opencode/model.json'),JSON.stringify({recent:[{providerID,modelID}]}));
}
const patch=['- id: dsh-bot','  config:','    externalDispatch:','      enabled: true',
  ...(process.env.DISPATCH_CODEX_MODEL?['      codexModel: '+JSON.stringify(process.env.DISPATCH_CODEX_MODEL)]:[]),
  ...executors.flatMap(id=>['- id: subagent-'+id,'  disabled: true','- id: tool-subagent-'+id,'  disabled: true'])];
const live=!['races','materials'].includes(mode);
const start=(preserveProfile=false)=>webHost(out,'binding-'+mode,undefined,resolve('packages/dsh-bot/tests/external-dispatch-binding-profile.mjs'),patch,{
  offline:false,preserveProfile,seedProfile:preserveProfile?undefined:process.env.DSH_BINDING_PROFILE_TEMPLATE,additionalBundles:packages,hostTimeoutMs:live?1200000:180000,
  nativeAccountHomes:live?{codex:process.env.CODEX_HOME??join(homedir(),'.codex'),claude:process.env.CLAUDE_CONFIG_DIR,home:homedir()}:undefined,
});
let host=await start();
try {
  if(mode==='unified-restart') {
    assert.ok(await readFile(join(out,'restart-checkpoint.json'),'utf8'));
    await host.stop();
    host=await start(true);
  }
  if(mode==='live' || (mode==='direct-ui' || mode.startsWith('unified') && process.env.UNIFIED_BROWSER==='1')) { await writeFile(join(out,'local-url'),host.url,{mode:0o600}); console.log('READY_FOR_COMPUTER_USE'); }
  for(let i=0;i<(live?2200:100);i++){
    const error=await readFile(join(out,'failure.json'),'utf8').catch(()=>undefined);if(error)throw Error(error);
    const receipt=await readFile(join(out,'receipt.json'),'utf8').catch(()=>undefined);if(receipt){
      console.log(receipt);
      if ((mode==='direct-ui' || mode.startsWith('unified') && process.env.UNIFIED_BROWSER==='1')) {
        for(let n=0;n<1800;n++){
          if(await readFile(join(out,'finish-ui')).then(()=>true,()=>false))break;
          await delay(500);
        }
      }
      break;
    }
    if(i===(live?2199:99))throw Error('Acceptance did not finish');
    await delay(500);
  }
} finally {await host.stop();await rm(join(out,'local-url'),{force:true});}
