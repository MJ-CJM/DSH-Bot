import { mkdtemp, mkdir, readFile, symlink, writeFile, rm, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { bindings } from '../lib/host/data-flow/agent-binding.js';
import { isolated, vault, vaultName } from '../lib/host/owned-skills/vault.js';
import { assertPath, privateArgv } from '../lib/host/owned-skills/paths.js';

describe('self-authored skills', () => {
  const a = { botId: 'alpha', botCreatedAt: 1 };
  const b = { botId: 'beta', botCreatedAt: 2 };
  const agent = { session: { id: 's1' } } as unknown as Agent;
  const other = { session: { id: 's2' } } as unknown as Agent;
  const config = { dataDir: '', selfSkillBotIds: ['alpha', 'beta'] };
  const skill = { name: 'layout', description: 'Layout', content: 'unique' };
  beforeEach(async () => {
    config.dataDir = await mkdtemp(join(tmpdir(), 'dsh-private-'));
    bindings.set(agent,a);bindings.set(other,b);
  });
  afterEach(async () => {
    bindings.delete(agent);bindings.delete(other);
    await rm(config.dataDir,{recursive:true,force:true});
  });
  it('does not opt in arbitrary Bots', () => {
    expect(isolated(config,'other')).toBe(false);
    expect(isolated({dataDir: config.dataDir},a.botId)).toBe(false);
  });
  it('only admits a verified draft made by the exact bound generation',async () => {
    const v=vault(config,a);
    const id=await v.draft(agent,skill,'c1');
    expect(await v.list()).toEqual([]);
    await expect(v.draft(other,skill,'c2')).rejects.toThrow();
    await expect(v.activate('another',id,'proof')).rejects.toThrow();
    await expect(v.activate('layout',id,'')).rejects.toThrow();
    await v.activate('layout',id,'proof');
    expect((await vault(config,a).get('layout'))?.content).toBe('unique');
    expect(await vault(config,{...a,botCreatedAt:3}).list()).toEqual([]);
    expect(await vault(config,b).list()).toEqual([]);
    expect(await v.get('../layout')).toBeUndefined();
  });
  it('isolates same-name skills even after copying another activation record', async () => {
    const va=vault(config,a),vb=vault(config,b);
    await va.activate('layout',await va.draft(agent,skill,'a'),'verified');
    await vb.activate('layout',await vb.draft(other,{...skill,content:'other'},'b'),'verified');
    expect((await va.get('layout'))?.content).toBe('unique');
    expect((await vb.get('layout'))?.content).toBe('other');
    const file=(id:string,n:number)=>join(config.dataDir,vaultName,id,String(n),'layout.active');
    await copyFile(file('alpha',1),file('beta',2));
    expect(await vb.get('layout')).toBeUndefined();
  });
  it('rejects altered bytes and unmanaged Markdown',async()=>{
    const v=vault(config,a);
    const id=await v.draft(agent,skill,'c');
    await v.activate('layout',id,'verified');
    const dir=join(config.dataDir,vaultName,'alpha','1');
    await writeFile(join(dir,'SKILL.md'),'unmanaged');
    await writeFile(join(dir,`${id}.draft`),'substitution');
    expect(await v.list()).toEqual([]);
  });
  it('rejects direct paths, aliases, and unprotected process launches',async()=>{
    const dir=join(config.dataDir,'sKiLLs');
    await mkdir(dir);
    await writeFile(join(dir,'SKILL.md'),'external');
    await symlink(dir,join(config.dataDir,'normal'));
    expect(()=>assertPath('normal/data.txt',config.dataDir)).toThrow();
    expect(()=>assertPath('sKiLLs/other',config.dataDir)).toThrow();
    expect(()=>privateArgv(['bash'],'linux')).toThrow();
    expect(()=>privateArgv(['sandbox-exec','-f','opaque'],'darwin')).toThrow();
    expect(()=>assertPath('ordinary.txt',config.dataDir)).not.toThrow();
  });
  it.skipIf(process.platform!=='darwin')('preserves native read-only policy and blocks skill reads',async()=>{
    const dir=join(config.dataDir,'skills');await mkdir(dir);
    await writeFile(join(dir,'bundle.md'),'external');
    await writeFile(join(config.dataDir,'file'),'allowed');
    const argv=privateArgv(['/usr/bin/sandbox-exec','-p','(version 1)(allow default)(deny file-write*)',
      '/bin/bash','-c','cat file; cat skills/bundle.md; echo bad > file']);
    const child=spawnSync('/usr/bin/sandbox-exec',argv.slice(1),{cwd:config.dataDir,encoding:'utf8'});
    expect(child.stdout).toBe('allowed');
    expect(child.status).not.toBe(0);
    expect(await readFile(join(config.dataDir,'file'),'utf8')).toBe('allowed');
  });
});
