// The baseline manifest is the audit saved with the previously released package.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { webHost } from './deepening/b4-web-host.mjs';
import { auditArtifact, command, sha256 } from './p34-artifact.mjs';
import { scratch } from './proactive/worker.mjs';

const [oldPath, oldManifest, newPath]=process.argv.slice(2).map(path=>resolve(path));
const prior=JSON.parse(await readFile(oldManifest));
assert.equal(sha256(await readFile(oldPath)),prior.sha256);
const dir=await scratch('default-team-upgrade');
console.log(dir);
const fixture=resolve('packages/dsh-bot/tests/default-team-upgrade-profile.mjs');
const config=['- id: dsh-bot','  config:','    seedExamples: true'];
let host;
try {
  host=await webHost(dir,'upgrade',oldPath,fixture,config,{artifactAudit:prior});
  const env=host.env;
  await host.stop();host=undefined;
  const audit=await auditArtifact(process.cwd(),newPath,dir);
  const install=await command(resolve('scripts/dsh'),['plugin','--profile','b4-browser','add',newPath],{env});
  assert.equal(install.code,0,install.output);
  host=await webHost(dir,'upgrade',newPath,fixture,config,{preserveProfile:true,artifactAudit:audit});
  assert.equal(host.requests(),0);
  console.log(await readFile(join(dir,'upgrade.json'),'utf8'));
} finally {await host?.stop();}
