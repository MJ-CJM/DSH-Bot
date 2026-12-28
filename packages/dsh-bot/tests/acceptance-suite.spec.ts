import { link, mkdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { ToolCallId } from '@deepseek-ai/dsh-llm';
import { defineTool, type ToolExecution } from '@deepseek-ai/dsh-tools';
import { expect, it } from 'vitest';
import { directFunctionExport } from '../src/host/groups/development.js';
import { companionFile, isolateSuiteExecution, restrictSuiteAuthor, prepareSuite, suiteEditDenial, suiteHash, suiteWriteCheck, testSource } from '../src/host/groups/acceptance-suite.js';
import { developmentCheckPermits, firstBuildPermits, protectWorkerCapabilities, registerWorkerExternalCapabilities, restrictDevelopmentTools } from '../src/host/groups/worker-capabilities.js';
import { need } from '../src/host/common/operations.js';
import { artifactVersion } from '../src/host/groups/task-plan.js';
import { withIntegrations } from './integration-support.js';

const request = '允许创建配套文件。';
const content = "const test=require('node:test'),assert=require('node:assert/strict'),fn=require('./app.cjs');test('empty',()=>assert.deepStrictEqual(fn([]),0));";
const args = { file_path:'app.test.cjs',content };

it('keeps the list wrapper on singleton interval boundary checks without prescribing test values', () => {
  const zh = '输入为乱序的整数分钟区间列表，每项是左闭右开的 [开始, 结束)。起止相同或倒置时抛出 RangeError。';
  const en = 'Input is a list of minute intervals. Reversed or equal endpoints must throw RangeError.';
  const suite = {cwd:'.',author:true,entry:'app.cjs',file:args.file_path,command:'node --test app.test.cjs',startedEmpty:true};
  const header = ["const test=require('node:test')","const assert=require('node:assert/strict')","const merge=require('./app.cjs')"];
  const inspect = (request:string, ...inputs:string[])=>suiteWriteCheck({...suite,request},{...args,content:[
    ...header,"test('single',()=>assert.deepStrictEqual(merge([[0,1]]),[[0,1]]))",
    ...inputs.map(input=>"test('private', () => assert.throws(() => merge("+input+"), RangeError))"),
  ].join('\n')});
  for (const contract of [zh,en]) {
    const denied = inspect(contract,'[38,38]','[-4, -9]','[[1,1]]');
    expect(denied?.kind).toBe('format');
    expect(denied?.denial?.reason).toContain('5, 6');
    expect(denied?.denial?.reason).not.toMatch(/38|-9|private/u);
    expect(inspect(contract,'[[38,38]]','[[-4, -9]]','[[1,2],[7,7]]')?.kind).toBe('valid');
  }
  for (const other of [request,'输入是整数数组，起止相同或倒置时抛出 RangeError。',zh+'扁平数组也应报错。',en+' Invalid inputs include flat pairs.'])
    expect(inspect(other,'[38,38]')?.kind).toBe('valid');
});

it('identifies a truncated Unicode escape without exposing code or spending a write', () => {
  const suite = { cwd:'.',author:true,entry:'app.cjs',file:args.file_path,command:'node --test app.test.cjs' };
  const bad = content.replace('fn([])',"fn('private\\u301')");
  const check = suiteWriteCheck(suite,{...args,content:bad});
  expect(check?.kind).toBe('format');
  expect(check?.denial?.reason).toContain('\\u301 is incomplete');
  expect(check?.denial?.reason).not.toContain('private');
  expect(suiteWriteCheck(suite,{...args,content:bad.replace('301','0301')})?.kind).toBe('valid');
  expect(suiteWriteCheck(suite,{...args,content:bad.replace('\\u','\\\\u')})?.kind).toBe('valid');
});

it('identifies missing values, duplicates and conflicting examples without echoing source or supplying an answer', () => {
  const suite = { cwd:'.',author:true,entry:'app.cjs',file:args.file_path,command:'node --test app.test.cjs',
    startedEmpty:true,request:'产品要求：0 → 7，1 → 23。' };
  const header = ["const test=require('node:test')","const assert=require('node:assert/strict')","const fn=require('./app.cjs')"];
  const pair = ([value,expected]:number[]) => `test('private',()=>assert.deepStrictEqual(fn(${value})${expected === undefined ? '' : `,${expected}`}))`;
  const inspect = (...values:number[][]) => suiteWriteCheck(suite,{...args,content:[...header,...values.map(pair)].join('\n')});
  expect(inspect([0,7],[1])?.denial?.reason).toContain('第 5 行缺少预期值');
  expect(inspect([0,7],[1,23],[1,23])?.denial?.reason).toContain('第 5 和 6 行输入重复');
  expect(inspect([0,7])?.denial?.reason).toContain('第 2 个产品示例缺失');
  const mismatch = inspect([0,7],[1,999])?.denial?.reason;
  expect(mismatch).toContain('第 5 行与产品示例冲突');
  expect(mismatch).not.toMatch(/private|999|23/u);
  expect(inspect([0,7],[1,23])?.kind).toBe('valid');
  suite.request = '产品要求：0 → 7，1 → 23，2 → 42。';
  expect(inspect([0,7],[1,23],[2,42],[3,50],[4,60],[5,70],[0,99])?.denial?.reason).toContain('共 4 条即结束');
  expect(inspect([0,7],[1,23],[2,42],[3,50],[4,60],[5,70])?.kind).toBe('valid');
});

it('points to the omitted input even when extra error tests fill the planned count', () => {
  const source = [
    "const test=require('node:test')","const assert=require('node:assert/strict')","const fn=require('./app.cjs')",
    "test('first',()=>assert.deepStrictEqual(fn(0),0))",
    "test('last',()=>assert.deepStrictEqual(fn(1440),3000))",
    "test('below',()=>assert.throws(()=>fn(-1),RangeError))",
    "test('above',()=>assert.throws(()=>fn(1441),RangeError))",
  ].join('\n');
  const missing = (request:string) => suiteWriteCheck({ cwd:'.',author:true,entry:'app.cjs',file:args.file_path,
    command:'node --test app.test.cjs',startedEmpty:true,request },{...args,content:source})?.denial?.reason;
  const zh = missing('产品要求：0 → 0，181 → 2200，1440 → 3000。');
  const en = missing('Required examples: 0 -> 0, 181 -> 2200, 1440 -> 3000.');
  expect(zh).toContain('输入是数字 181');
  expect(en).toContain('numeric input 181');
  for (const text of [zh,en]) expect(text).not.toMatch(/2200|1441|RangeError/u);
  const spaces = missing("产品要求：0 → 0，'  private ' → 'secret'，1440 → 3000。");
  expect(spaces).toContain('首尾普通空格数分别为 2 和 1');
  expect(spaces).not.toMatch(/private|secret/u);
  expect(missing("Required examples: 0 -> 0, '   ' -> '', 1440 -> 3000.")).toContain('exactly 3 ordinary spaces');
});

it('requires coverage for a fresh project with an explicit finite product list', () => {
  const suite = { cwd:'.',author:true,entry:'app.cjs',file:args.file_path,command:'node --test app.test.cjs',
    startedEmpty:true,request:'计费。产品要求：0 → 0，1 → 300。' };
  const check = (row:string) => testSource(suite,{...args,content:[
    "const test=require('node:test')","const assert=require('node:assert/strict')","const fn=require('./app.cjs')",
    "test('first',()=>assert.deepStrictEqual(fn(1),300))",row,
  ].join('\n')});
  expect(check('')).toBeUndefined();
  expect(check("test('invalid',()=>assert.throws(()=>fn(0),RangeError))")).toBeUndefined();
  expect(check("test('minimum',()=>assert.strictEqual(fn(0),0))")).toBeTruthy();
  expect(check("test('minimum',()=>assert.strictEqual(fn(0),0))\ntest('repeat',()=>assert.strictEqual(fn(1),300))")).toBeUndefined();
  expect(check("test('minimum',()=>assert.strictEqual(fn(0),0))\ntest('extra',()=>assert.strictEqual(fn(5),600))\ntest('repeat',()=>assert.strictEqual(fn(5),600))")).toBeUndefined();
  suite.startedEmpty = false;
  expect(check('')).toBeTruthy();
});

it('points the tester at combined assertions without choosing expected values',()=>{
  const suite = { cwd:'.',author:true,entry:'app.cjs',file:args.file_path,command:'node --test app.test.cjs',
    startedEmpty:true,request:'产品要求：0 → 0，1 → 300。' };
  const source = [
    "const test=require('node:test')","const assert=require('node:assert/strict')","const fn=require('./app.cjs')",
    "test('first',()=>assert.deepStrictEqual(fn(1),300))","test('second',()=>assert.strictEqual(fn(0),0))",
  ];
  const check = (...rows:string[])=>suiteWriteCheck(suite,{...args,content:[...source,...rows].join('\n')});
  const a='assert.throws(()=>fn(-1),RangeError)', b='assert.throws(()=>fn(9),RangeError)';
  for (const body of [a+', '+b,'{ '+a+'; '+b+' }'])
    expect(check("test('invalid',()=>"+body+")")).toMatchObject({kind:'format',denial:{reason:expect.stringContaining('第 6 行合并了多个断言')}});
  expect(check("test('low',()=>"+a+")","test('high',()=>"+b+")")?.kind).toBe('valid');
});

it('preserves exact user examples before a write and leaves other inputs to independent review', () => {
  const suite = { cwd:'.',author:true,entry:'app.cjs',file:args.file_path,command:'node --test app.test.cjs',
    request:"产品要求：'  A  ' → 'A'。" };
  const source = (input:string,output:string)=>testSource(suite,{...args,content:content.replaceAll(',assert=', ';const assert=')
    .replace(',fn=', ';const fn=').replace('fn([]),0',`fn('${input}'),'${output}'`)});
  expect(source('  A  ',' A ')).toBeUndefined();
  expect(source('  A  ','A')).toBeTruthy();
  expect(source(' A ',' A ')).toBeTruthy();
  suite.request = '保留 Unicode 字符，连续空白处理为一个空格。';
  expect(source('a\\\\tb\\\\nc','a b c')).toBeUndefined();
  expect(source('\\\\u00a0','\\\\u00a0')).toBeUndefined();
  expect(source('abc','a\\\\nbc')).toBeUndefined();
  expect(source('a\\tb\\nc','a b c')).toBeTruthy();
  expect(source('\\u00a0','\\u00a0')).toBeTruthy();
  suite.request = '对路径中的空白做处理，保留反斜杠。';
  expect(source('a\\\\tb','a\\\\tb')).toBeTruthy();
});

it('catches a missing expected value before spending the tester write', () => {
  const suite = {cwd:'.',author:true,entry:'app.cjs',file:args.file_path,command:'node --test app.test.cjs'};
  const source = (expression:string)=>testSource(suite,{...args,content:content.replace('assert.deepStrictEqual(fn([]),0)',expression)});
  // An embedded comma and inner parentheses are part of a single argument.
  expect(source("assert.strictEqual(fn('()[]()),%29%5B%5D'))")).toBeUndefined();
  expect(source('assert.equal(fn("a,b"))')).toBeUndefined();
  expect(source("assert.deepStrictEqual(fn('x'),)")).toBeUndefined();
  expect(source("assert.strictEqual(fn('()'), '%28%29')")).toBeTruthy();
  expect(source("assert.strictEqual(fn('x'), undefined)")).toBeTruthy();
  expect(source("assert.equal(fn('x', 2), 0)")).toBeTruthy();
  expect(source("assert.ok(fn('x'))")).toBeTruthy();
  expect(source("assert.throws(() => fn('x'))")).toBeTruthy();
});

it('only allows a new companion in the user-authorized directory', () => withIntegrations(async f => {
  const cwd = join(f.root,'fresh');
  await mkdir(cwd);
  expect(companionFile(request,'lib/app.cjs')).toBe('lib/app.test.cjs');
  expect(companionFile(request,'app.js')).toBeUndefined();
  expect(companionFile('不允许创建配套文件','app.cjs')).toBeUndefined();
  expect(companionFile('未允许创建配套文件','app.cjs')).toBeUndefined();
  expect(companionFile('并非允许创建配套文件','app.cjs')).toBeUndefined();
  expect(companionFile('实现模块','app.cjs')).toBeUndefined();
  expect(await prepareSuite(cwd,request,'app.cjs')).toBeUndefined();
  await writeFile(join(cwd,'app.cjs'),'module.exports=x=>x.length');
  expect(await prepareSuite(cwd,request,'app.cjs',true)).toBeUndefined();
  expect(await prepareSuite(cwd,request,'app.cjs')).toMatchObject({author:true,file:args.file_path});
  await writeFile(join(cwd,'test_app.cjs'),'console.log("PASS")');
  expect(await prepareSuite(cwd,request,'app.cjs')).toBeUndefined();
  expect(await prepareSuite(cwd,request,'app.cjs',false,undefined,true)).toMatchObject({author:true,file:args.file_path});
  await writeFile(join(cwd,args.file_path),content);
  await expect(prepareSuite(cwd,request,'app.cjs',false,undefined,true)).rejects.toThrow();
  expect(await prepareSuite(cwd,request,'app.cjs')).toBeUndefined();
  await expect(prepareSuite(cwd,request,'app.cjs',true,suiteHash('changed'))).rejects.toThrow();
  expect(await prepareSuite(cwd,request,'app.cjs',true,suiteHash(content))).toMatchObject({author:false,version:suiteHash(content)});
}));

it('confines fresh implementations and repairs to a single regular entry under the bound directory', () => withIntegrations(async f => {
  const cwd = join(f.root,'build');
  await mkdir(cwd);
  let current = cwd;
  const agent = {session:{header:{cwd}},ctx:{get:()=>({get:()=>current})}} as unknown as Agent;
  const allowed = (entry:string,name:string,file_path=entry,extra:object={})=>
    firstBuildPermits(agent,entry,name,{agent,name,arguments:{file_path,...(name==='write' && {content:'module.exports=x=>x'}),...extra}} as ToolExecution,cwd);
  expect(firstBuildPermits(agent,'app.cjs','bash')).toBe(false);
  expect(allowed('app.cjs','write')).toBe(true);
  expect(allowed('app.cjs','write','app.cjs',{content:'module.exports = (x) => {'})).toBe(false);
  expect(allowed('app.cjs','write','app.cjs',{content:'const module = 42;'})).toBe(false);
  expect(allowed('app.cjs','write','app.cjs',{content:"require('./missing.cjs'); throw new Error('must never run');"})).toBe(true);
  expect(allowed('app.cjs','write','app.cjs',{content:'if (require.main !== module) return;'})).toBe(true);
  expect(allowed('other.py','write','other.py',{content:'def main(): pass'})).toBe(true);
  expect(allowed('app.cjs','read')).toBe(false);
  expect(allowed('app.cjs','edit')).toBe(false);
  for (const wrong of ['../app.cjs','lib/../app.cjs','/app.cjs','other.cjs','app.test.cjs',join(f.root,'app.cjs')])
    expect(allowed('app.cjs','write',wrong)).toBe(false);
  for (const wrong of ['../app.cjs','lib/../app.cjs','/app.cjs','./app.cjs'])
    expect(allowed(wrong,'write')).toBe(false);
  for (const extra of [{cwd:f.root},{workdir:f.root},{sandbox_permissions:'workspace-write'}])
    expect(allowed('app.cjs','write','app.cjs',extra)).toBe(false);
  current=f.root;
  expect(allowed('app.cjs','write')).toBe(false);
  current=cwd;
  const target=join(cwd,'app.cjs');
  await writeFile(target,'module.exports=x=>x');
  expect(allowed('app.cjs','write',target,{content:'module.exports = ;'})).toBe(false);
  expect(allowed('app.cjs','edit',target)).toBe(true);
  await link(target,join(cwd,'alias.cjs'));
  if (process.platform!=='win32') {
    await symlink(target,join(cwd,'link.cjs'));
    await symlink('missing.cjs',join(cwd,'dangling.cjs'));
    await symlink(f.root,join(cwd,'outside'));
  }
  const paths = process.platform==='win32'?['app.cjs']:['app.cjs','link.cjs','dangling.cjs','outside/new.cjs'];
  for (const path of paths) for (const name of ['read','write','edit']) expect(allowed(path,name)).toBe(false);
}));

it('will not overwrite a new file or issue competing first submissions', () => withIntegrations(async f => {
  const child=f.createAgent('developer'), {agent}=child;
  const firstBuildEntry='app.cjs',proof={firstBuildEntry,buildDirectory:f.root};
  f.ctx.provide('workingDirectory',{get:()=>f.root} as never);
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  let executions=0;
  f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name:'write',description:'inert write',parameters:{file_path:{type:'string'},content:{type:'string'}},
    execute:async()=>{executions++;return 'written';},output:{schema:{type:'string'},render:()=>[]},
  })));
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,()=>true));
  protectWorkerCapabilities(agent,()=>'member','member',()=>true,
    (name,exec)=>firstBuildPermits(agent,firstBuildEntry,name,exec,f.root,true),undefined,()=>proof);
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,true));
  const create=()=>f.ctx.tools.execute({agent,name:'write',arguments:{file_path:firstBuildEntry,content:'module.exports=x=>x'},
    callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal});
  await writeFile(join(f.root,firstBuildEntry),'local change');
  expect((await create()).isError).toBe(true);
  expect(executions).toBe(0);
  await unlink(join(f.root,firstBuildEntry));
  expect((await Promise.all([create(),create()])).filter(result=>!result.isError)).toHaveLength(1);
  expect(executions).toBe(1);
}));

it('rechecks both reviewed files when dispatching a repair and admits one change only', () => withIntegrations(async f => {
  const child = f.createAgent('developer'), {agent} = child;
  const entry = 'app.cjs', suite = 'app.test.cjs', original = 'module.exports = () => 1;';
  await writeFile(join(f.root,entry),original);
  await writeFile(join(f.root,suite),content);
  const proof = {cwd:f.root,entry,suite,wholeFile:true,version:await artifactVersion(f.root,entry),
    suiteVersion:await artifactVersion(f.root,suite)};
  f.ctx.provide('workingDirectory',{get:()=>f.root} as never);
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  let executions = 0;
  f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name:'write',description:'inert write',parameters:{file_path:{type:'string'},content:{type:'string'}},
    execute:async()=>{executions++;return 'written';}, output:{schema:{type:'string'},render:()=>[]},
  })));
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,()=>true));
  protectWorkerCapabilities(agent,()=>'member','member',()=>true,
    (name,exec)=>firstBuildPermits(agent,entry,name,exec,f.root,true),undefined,()=>proof);
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,true));
  const change = () => f.ctx.tools.execute({
    agent,name:'write',arguments:{file_path:entry,content:'module.exports = () => 2;'},
    callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal,
  });
  for (const [file,body] of [[entry,original],[suite,content]] as const) {
    await writeFile(join(f.root,file),`${body}// changed`);
    expect((await change()).isError).toBe(true);
    expect(executions).toBe(0);
    await writeFile(join(f.root,file),body);
  }
  const results = await Promise.all([change(),change()]);
  expect(results.filter(result=>!result.isError)).toHaveLength(1);
  expect(executions).toBe(1);
}));

it('requires explicit wording before treating a module as a directly callable export', () => {
  expect(directFunctionExport("调用方 const cost = require('./cost.cjs')，直接导出函数 module.exports = cost。")).toBe(true);
  expect(directFunctionExport("Directly export the function: module.exports = cost.")).toBe(true);
  for (const request of ["const { cost } = require('./cost.cjs')", 'module.exports = {cost}',
    '不要直接导出函数 module.exports = cost。', '直接导出函数 module.exports = cost。或 module.exports = {cost}'])
    expect(directFunctionExport(request)).toBe(false);
});

it.each([false,true])('rejects a CommonJS syntax error before dispatch and admits a fresh corrected write (repair=%s)', repair => withIntegrations(async f => {
  const child = f.createAgent('developer');
  const {agent} = child;
  const entry = 'app.cjs';
  if (repair) await writeFile(join(f.root,entry),'module.exports = () => 1;');
  f.ctx.provide('workingDirectory',{get:()=>f.root} as never);
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  let executions=0;
  f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name:'write',description:'inert write',parameters:{file_path:{type:'string'},content:{type:'string'}},
    execute:async()=>{executions++;return 'written';}, output:{schema:{type:'string'},render:()=>[]},
  })));
  let live=true;
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,()=>live));
  protectWorkerCapabilities(agent,()=>'member','member',()=>true,
    (name,exec)=>firstBuildPermits(agent,entry,name,exec,f.root,!repair,true));
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,true));
  const write = (content:string,file_path=entry)=>f.ctx.tools.execute({
    agent,name:'write',arguments:{file_path,content},callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal,
  });
  if (!repair) {
    for (const missing of ["'use strict';\nconst { normalize: nfc } = require('node:util').language;",
      "const { x } = require('path').missingNamespace",
      "const { x } = require('node:util').TextEncoder.prototype.normalize\n// next\nmodule.exports=x",
      "const { y } = require('node:util').types.missing.more;",
      "const { join } = require('node:path').posix; const { x } = require('node:path').win32.unknown;"]) {
      expect((await write(missing)).content).toEqual([{type:'text',text:expect.stringContaining('namespace missing')}]);
    }
    for (const candidate of [
      "const Unicode = require('unicode').default;",
      "/* head */ 'use strict';\nconst {readFile} = require('node:fs');\nconst helper = require('absent');",
    ]) {
      const missing = await write(candidate);
      expect(missing.isError).toBe(true);
      expect(missing.content).toEqual([{type:'text',text:expect.stringContaining('no installed dependencies')}]);
    }
  }
  const objectExport = 'function cost() { return 800; }\nmodule.exports = {\n  cost\n};\n';
  if (!repair) {
    expect((await write(objectExport)).content).toEqual([{type:'text',text:expect.stringContaining('directly callable')}]);
    const exec = {name:'write',arguments:{file_path:entry,content:objectExport}} as ToolExecution;
    expect(firstBuildPermits(agent,entry,'write',exec,f.root,true)).toBe(true);
  }
  const broken = 'const secret_marker = 42;\nmodule.exports = (x) => {';
  const denied = await write(broken);
  expect(denied.isError).toBe(true);
  expect(denied.content).toEqual([{type:'text',text:expect.stringMatching(/No file was written\. CommonJS syntax error near line 2.*Retry write/u)}]);
  expect(JSON.stringify(denied)).not.toContain('secret_marker');
  expect((await write(broken,'other.cjs')).content).toEqual([{type:'text',text:'Error: This task may only use its authorized Bot tools'}]);
  live=false;
  expect((await write(broken)).content).toEqual([{type:'text',text:'Error: This task may only use its authorized Bot tools'}]);
  live=true;
  expect(executions).toBe(0);
  const allowed = repair ? ["const existing = require('existing');",objectExport] : [
    'function cost() { return 800; }\nmodule.exports = cost;',
    '// module.exports = {cost}\nmodule.exports = () => ({cost:1})',
    'module.exports = {cost};\nmodule.exports = cost;',
    'module.exports = {cost}.cost;',
    "const { join } = require('node:path').posix; // require('absent')",
    "const { encode } = require('node:util').TextEncoder.prototype;",
    "const { readFile } = require('node:fs').promises;",
    "const { unused } = require('node:util').unknown\n ?? {};",
    "const { index } = require('node:util').unknown || {};",
  ];
  for (const source of allowed) expect((await write(source)).isError).toBe(false);
  expect(executions).toBe(allowed.length);
}));

it('removes bash from the developer catalog and refuses even a directly requested native shell', () => withIntegrations(async f => {
  const child = f.createAgent('developer');
  const {agent} = child;
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  let executions=0;
  for (const name of ['read','write','edit','bash']) f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name,description:'inert tool',parameters:{},execute:async()=>{executions++;return 'done';},
    output:{schema:{type:'string'},render:()=>[]},
  })));
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,()=>true));
  protectWorkerCapabilities(agent,()=>'member','member',()=>true,
    (name,exec)=>firstBuildPermits(agent,'app.cjs',name,exec,f.root));
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,true));
  for (const name of ['read','write','edit']) expect(agent.ctx.tools.get(name,agent)).toBeDefined();
  expect(agent.ctx.tools.get('bash',agent)).toBeUndefined();
  expect((await f.ctx.tools.execute({agent,name:'bash',arguments:{command:'node check.cjs'},
    callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal})).isError).toBe(true);
  expect(executions).toBe(0);
}));

it('allows one native write, downgrades the session and binds the exact read-only invocation', () => withIntegrations(async f => {
  const cwd = join(f.root,'suite');
  await mkdir(cwd);
  await writeFile(join(cwd,'app.cjs'),'module.exports=x=>x.length');
  const suite = need(await prepareSuite(cwd,request,'app.cjs'));
  let mode = 'workspace-write', directory = cwd;
  type Run = (exec:ToolExecution,next:()=>Promise<void>)=>Promise<void>;
  let visible: string[] | undefined;
  const masks: string[][] = [];
  const tools = {get:()=>true,restrict:({allow}:{allow:string[]})=>{
    expect(visible).toBeUndefined();
    visible=allow;
    masks.push(allow);
    return ()=>{expect(mode).toBe('read-only');expect(visible).toBe(allow);visible=undefined;};
  }};
  let dispatch: Run = async () => {throw new Error('Missing guard');};
  const services = {
    sandboxPolicy:{resolve:()=>({mode,workspaceRoot:cwd})}, shell:{sandboxMode:'workspace-write'}, workingDirectory:{get:()=>directory},
  };
  const agent = {
    ctx:{ tools, get:(k:keyof typeof services)=>services[k], effect:(fn:()=>void)=>fn(), on:(name:string,fn:Run)=>{
      expect(name).toBe('tools/execute'); dispatch=fn;
    }},
    session:{ header:{cwd}, append:(type:string,data:{mode:string})=>{expect(type).toBe('sandbox/mode');mode=data.mode;} },
  } as unknown as Agent;
  const call = (name:string,values:object)=>({agent,name,arguments:values} as ToolExecution);
  const build = (exec:ToolExecution)=>firstBuildPermits(agent,'app.cjs',exec.name,exec);
  expect(build(call('write',{...args,file_path:'app.cjs'}))).toBe(true);
  expect(build(call('edit',{file_path:join(cwd,'app.cjs')}))).toBe(true);
  expect(build(call('read',{file_path:'./app.cjs'}))).toBe(true);
  expect(build(call('write',args))).toBe(false);
  expect(build(call('edit',{file_path:'test_app.cjs'}))).toBe(false);
  expect(build(call('write',{file_path:'../app.cjs'}))).toBe(false);
  expect(build(call('bash',{command:'ls -la'}))).toBe(false);
  expect(build(call('bash',{command:'ls',run_in_background:true}))).toBe(false);
  expect(build(call('apply_patch',{}))).toBe(false);
  const permitted = (exec:ToolExecution)=>developmentCheckPermits(agent,exec.name,exec,suite);
  const write = call('write',args), bash = call('bash',{command:suite.command});
  const merge = call('bash',{command:`cd "${cwd}" && ${suite.command} 2>&1`});
  const edit = call('edit',{file_path:join(cwd,'app.cjs'),old_string:'length',new_string:'size'});
  expect(permitted(edit)).toBe(false);
  expect(permitted(merge)).toBe(false);
  expect(permitted(call('read',{file_path:join(cwd,'app.cjs')}))).toBe(true);
  expect(permitted(call('read',{file_path:'other.cjs'}))).toBe(false);
  const malformed = {...args,content:content.replace("test('empty'", "test('input' => 'output'")};
  expect(suiteWriteCheck(suite,malformed)).toMatchObject({kind:'format',denial:{reason:expect.stringContaining('one quoted name')}});
  const blind = {...suite,startedEmpty:true};
  expect(developmentCheckPermits(agent,'read',undefined,blind)).toBe(false);
  expect(developmentCheckPermits(agent,'read',call('read',{file_path:'./app.cjs'}),blind)).toBe(false);
  expect(developmentCheckPermits(agent,'write',write,blind)).toBe(true);
  expect(permitted(call('write',{...args,file_path:join(cwd,args.file_path)}))).toBe(true);
  expect(permitted(write)).toBe(true);
  expect(permitted(bash)).toBe(false);
  expect(permitted(call('write',{...args,file_path:'app.cjs'}))).toBe(false);
  expect(permitted(call('write',{...args,content:'console.log("PASS")'}))).toBe(false);
  // A missing closing parenthesis must be correctable before any write.
  expect(permitted(call('write',{...args,content:content.slice(0,-2)}))).toBe(false);
  expect(permitted(call('write',{...args,content:content.replace('()=>assert','()=>{assert').replace('0));','0);}')}))).toBe(false);
  expect(permitted(call('write',{...args,content:content.replace('()=>assert','()=>{assert').replace('0));','0);})')}))).toBe(true);
  for (const alias of ['fn','serialize']) {
    const renamed = content.replaceAll('fn',alias);
    const source = (value:string)=>renamed.replace(`${alias}([])`,value);
    expect(permitted(call('write',{...args,content:source(`${alias}([[1,2]])`)}))).toBe(true);
    expect(permitted(call('write',{...args,content:source(`${alias}[[1,2]]`)}))).toBe(false);
  }
  expect(permitted(call('write',{...args,file_path:'../app.test.cjs'}))).toBe(false);
  expect(permitted(call('write',{...args,content:content.replace("test('empty'","test.group('empty'")}))).toBe(false);
  expect(permitted(call('write',{...args,content:`import x from 'other'\n${content}`}))).toBe(false);
  mode='read-only';
  expect(permitted(write)).toBe(false);
  mode='workspace-write';
  suite.startedEmpty=true;
  const release = restrictSuiteAuthor(agent,suite);
  isolateSuiteExecution(agent,suite);
  await dispatch(write,async ()=>{
    expect(visible).toEqual(['write']);
    expect(permitted(write)).toBe(true);
    expect(permitted(call('write',args))).toBe(false);
    expect(permitted(bash)).toBe(false);
    await writeFile(join(cwd,args.file_path),content,{flag:'wx'});
  });
  expect(mode).toBe('read-only');
  expect(visible).toEqual(['bash']);
  expect(masks).toEqual([['write'],['bash']]);
  release();
  release();
  expect(visible).toBeUndefined();
  expect(suite.version).toBe(suiteHash(content));
  expect(permitted(edit)).toBe(false);
  expect(permitted(merge)).toBe(true);
  for (const extra of [' 2> output',' 2>&1 2>&1',' 2>&1 | cat',' 2>&1 && true',' 2>&1\n',' 2>&1 > output'])
    expect(permitted(call('bash',{command:suite.command+extra}))).toBe(false);
  expect(permitted(bash)).toBe(true);
  expect(permitted(write)).toBe(false);
  expect(permitted(call('bash',{command:suite.command,workdir:cwd}))).toBe(true);
  const absolute = `node --test "${join(cwd,suite.file)}"`;
  expect(permitted(call('bash',{command:absolute}))).toBe(true);
  expect(permitted(call('bash',{command:`${absolute} && true`}))).toBe(false);
  expect(permitted(call('bash',{command:`cd '${cwd}' && ${suite.command}`}))).toBe(true);
  expect(permitted(call('bash',{command:`cd '${cwd}' && ${suite.command} && true`}))).toBe(false);
  for (const extra of [{command:'node app.cjs'},{workdir:'..'},{run_in_background:true},{sandbox_permissions:'workspace-write'}])
    expect(permitted(call('bash',{command:suite.command,...extra}))).toBe(false);
  directory=f.root;
  expect(permitted(bash)).toBe(false);
  directory=cwd;
  await writeFile(join(cwd,args.file_path),`${content} `);
  expect(permitted(bash)).toBe(false);
  expect(permitted(merge)).toBe(false);
  await writeFile(join(cwd,args.file_path),content);
  await dispatch(bash,async ()=>{
    expect(permitted(bash)).toBe(true);
    expect(permitted(call('bash',{command:suite.command}))).toBe(false);
  });
  expect(permitted(bash)).toBe(false);
  expect(permitted(merge)).toBe(false);
  expect(suite.finished).toBe(true);
}));

it.each([false,true])('keeps the test source unchanged across a guessed path denial and stops at three writes (exhausted=%s)', exhausted => withIntegrations(async f => {
  const cwd = join(f.root,'blank-projects');
  await mkdir(cwd);
  await writeFile(join(cwd,'app.cjs'),'module.exports=x=>x.length');
  const suite = need(await prepareSuite(cwd,request,'app.cjs'));
  const child = f.createAgent('author');
  const {agent} = child;
  f.ctx.provide('workingDirectory',{get:()=>cwd} as never);
  f.ctx.provide('sandboxPolicy',{resolve:()=>({mode:'workspace-write',workspaceRoot:cwd})} as never);
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  const dispatched:unknown[] = [];
  for (const name of ['read','write']) f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name,description:'inert tool',parameters:{file_path:{type:'string'},content:{type:'string'}},
    execute:async value=>{dispatched.push(value);return 'done';},output:{schema:{type:'string'},render:()=>[]},
  })));
  let approved=true;
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,()=>true));
  protectWorkerCapabilities(agent,()=>'member','member',()=>approved,
    (name,exec)=>developmentCheckPermits(agent,name,exec,suite),()=>suite);
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,false,true));
  const invoke = (name:string,values:object)=>f.ctx.tools.execute({
    agent,name,arguments:values,callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal,
  });
  const submitted = {file_path:'/workspace/blank_projects/app.test.cjs',content};
  const corrected = {...submitted,file_path:'./app.test.cjs'};
  approved=false;
  expect((await invoke('write',submitted)).content).toEqual([{type:'text',text:'Error: This task may only use its authorized Bot tools'}]);
  approved=true;
  const read = await invoke('read',{file_path:'/workspace/blank_projects/app.cjs'});
  expect(read).toMatchObject({isError:true,error:{info:{code:'DSH_BOT_SUITE_READ_NOT_DISPATCHED'}}});
  expect(JSON.stringify(read.content)).toContain('./app.test.cjs');
  const missing = await invoke('write',{file_path:'./app.test.cjs'});
  expect(missing).toMatchObject({isError:true,error:{info:{code:'DSH_BOT_SUITE_WRITE_SHAPE_NOT_DISPATCHED'}}});
  expect(JSON.stringify(missing.content)).toContain('Both file_path and complete content are required');
  const path = await invoke('write',submitted);
  expect(path).toMatchObject({isError:true,error:{info:{code:'DSH_BOT_SUITE_WRITE_PATH_NOT_DISPATCHED'}}});
  expect(JSON.stringify(path.content)).toContain('./app.test.cjs');
  expect(JSON.stringify(path.content)).toContain('Change only file_path');
  expect(JSON.stringify(path.content)).not.toMatch(/blank_projects|double escaping|node:test/u);
  expect(dispatched).toEqual([]);
  if (exhausted) {
    const stopped = await invoke('write',{...corrected,content:`${content} `});
    expect(JSON.stringify(stopped.content)).toContain('report the blocker');
    expect(suite.finished).toBe(true);
    expect((await invoke('write',corrected)).isError).toBe(true);
    expect(dispatched).toEqual([]);
  } else {
    expect((await invoke('write',corrected)).isError).toBe(false);
    expect(dispatched).toEqual([corrected]);
  }
}));

it.each(['verified','denied','changed'])('switches the native test catalog without restoring denied tools (%s)', condition => withIntegrations(async f => {
  const cwd = join(f.root,'catalog');
  await mkdir(cwd);
  await writeFile(join(cwd,'app.cjs'),'module.exports=x=>x.length');
  const suite = need(await prepareSuite(cwd,request,'app.cjs',false,undefined,true));
  const child = f.createAgent('author-catalog');
  const {agent} = child;
  const mode = () => agent.session.snapshotEvents().some(e=>e.type==='sandbox/mode' && e.data.mode==='read-only')
    ? 'read-only' : 'workspace-write';
  f.ctx.provide('workingDirectory',{get:()=>cwd} as never);
  f.ctx.provide('sandboxPolicy',{resolve:()=>({mode:mode(),workspaceRoot:cwd})} as never);
  f.ctx.provide('shell',{sandboxMode:'workspace-write'} as never);
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  const tools = ['bash','read','write'], dispatched:string[] = [];
  for (const name of tools) f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name,description:'fixture tool',parameters:{},output:{schema:{type:'string'},render:()=>[]},
    execute:async ()=>{
      dispatched.push(name);
      if (name==='write') await writeFile(join(cwd,suite.file),condition==='changed' ? content+' ' : content,{flag:'wx'});
      return 'ok';
    },
  })));
  if (condition==='denied') agent.ctx.effect(()=>agent.ctx.tools.restrict({allow:['read','write']}));
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,()=>true));
  protectWorkerCapabilities(agent,()=>'member','member',()=>true,
    (name,exec)=>developmentCheckPermits(agent,name,exec,suite),()=>suite);
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,false,true));
  agent.ctx.effect(()=>restrictSuiteAuthor(agent,suite));
  isolateSuiteExecution(agent,suite);
  const offered = () => tools.filter(name=>agent.ctx.tools.get(name,agent));
  const invoke = (name:string,values:object)=>f.ctx.tools.execute({
    agent,name,arguments:values,callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal,
  });
  expect(offered()).toEqual(['write']);
  expect((await invoke('write',args)).isError).toBe(false);
  expect(mode()).toBe('read-only');
  expect(offered()).toEqual(condition==='verified' ? ['bash'] : []);
  if (condition==='verified') {
    expect((await invoke('bash',{command:suite.command})).isError).toBe(false);
    expect(dispatched).toEqual(['write','bash']);
  } else {
    expect((await invoke('bash',{command:suite.command})).isError).toBe(true);
    expect(dispatched).toEqual(['write']);
  }
}));

it('never dispatches a premature test command and explains one exact attempt after a refused write', () => withIntegrations(async f => {
  const cwd = join(f.root,'early-test');
  await mkdir(cwd);
  await writeFile(join(cwd,'app.cjs'),'module.exports=x=>x.length');
  const suite = need(await prepareSuite(cwd,request,'app.cjs',false,undefined,true));
  const child = f.createAgent('testing');
  const {agent} = child;
  f.ctx.provide('workingDirectory',{get:()=>cwd} as never);
  f.ctx.provide('sandboxPolicy',{resolve:()=>({mode:'workspace-write',workspaceRoot:cwd})} as never);
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  const dispatched:unknown[] = [];
  for (const name of ['bash','write']) f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name,description:'inert tool',parameters:{},
    execute:async value=>{dispatched.push(value);return 'done';},output:{schema:{type:'string'},render:()=>[]},
  })));
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,()=>true));
  protectWorkerCapabilities(agent,()=>'member','member',()=>true,
    (name,exec)=>developmentCheckPermits(agent,name,exec,suite),()=>suite);
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,false,true));
  agent.ctx.effect(()=>restrictSuiteAuthor(agent,suite));
  const invoke = (name:string,values:object)=>f.ctx.tools.execute({
    agent,name,arguments:values,callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal,
  });
  const bash = () => invoke('bash',{command:suite.command});
  const generic = [{type:'text',text:'Error: This task may only use its authorized Bot tools'}];
  expect((await bash()).content).toEqual(generic);
  expect((await invoke('write',{...args,content:'invalid'})).isError).toBe(true);
  expect((await invoke('bash',{command:suite.command,workdir:'.'})).content).toEqual(generic);
  expect(await bash()).toMatchObject({isError:true,error:{info:{code:'DSH_BOT_SUITE_NOT_WRITTEN_NOT_DISPATCHED'}}});
  expect((await bash()).content).toEqual(generic);
  expect(dispatched).toEqual([]);
  expect((await invoke('write',args)).isError).toBe(false);
  expect(dispatched).toEqual([args]);
}));

it('denies an implementation edit before dispatch and only guides an authorized tester back to bash', () => withIntegrations(async f => {
  const cwd = join(f.root,'edit');
  await mkdir(cwd);
  await writeFile(join(cwd,'app.cjs'),'module.exports=x=>x.length');
  const suite = need(await prepareSuite(cwd,request,'app.cjs'));
  const target = {file_path:'./app.cjs',old_string:'length',new_string:'size'};
  let approved = true, mode = 'read-only';
  const child = f.createAgent('author');
  const {agent} = child;
  f.ctx.provide('workingDirectory',{get:()=>cwd} as never);
  f.ctx.provide('sandboxPolicy',{resolve:()=>({mode})} as never);
  await child.scope.ctx.plugin({inject:['tools','systemPrompt','approval'],apply(ctx){child.value.ctx=ctx;}}).await();
  let edits = 0;
  for (const name of ['edit','bash']) f.ctx.effect(()=>f.ctx.tools.register(defineTool({
    name, description:'inert tool', parameters:{}, execute:async()=>{ if (name==='edit') edits++; return 'done'; },
    output:{schema:{type:'string'},render:()=>[]},
  })));
  agent.ctx.effect(()=>registerWorkerExternalCapabilities(agent,name=>name==='bash'));
  protectWorkerCapabilities(agent,()=>'member','member',()=>approved,
    (name,exec)=>developmentCheckPermits(agent,name,exec,suite),()=>suite);
  agent.ctx.effect(()=>restrictDevelopmentTools(agent,false,true));
  expect(agent.ctx.tools.get('edit',agent)).toBeUndefined();
  expect(agent.ctx.tools.get('bash',agent)).toBeDefined();
  const prepare = (args:object=target)=>f.ctx.tools.execute({
    agent,name:'edit',arguments:args,callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal,
  });
  const generic = {isError:true,error:{message:'This task may only use its authorized Bot tools'}};
  expect(await prepare()).toMatchObject(generic);
  await writeFile(join(cwd,suite.file),content);
  suite.version = suiteHash(content);
  const denial = need(suiteEditDenial(suite,target));
  expect(await prepare()).toMatchObject({isError:true,error:{message:denial.reason,info:denial.info},
    content:[{type:'text',text:`Error: ${denial.reason}`}]});
  for (const other of [{file_path:suite.file},{file_path:'elsewhere.cjs'},{...target,sandbox_permissions:'workspace-write'}])
    expect(await prepare(other)).toMatchObject(generic);
  mode = 'workspace-write';
  expect(await prepare()).toMatchObject(generic);
  mode = 'read-only';
  approved = false;
  expect(await prepare()).toMatchObject(generic);
  approved = true;
  await writeFile(join(cwd,suite.file),`${content} `);
  expect(await prepare()).toMatchObject(generic);
  expect(edits).toBe(0);
  suite.startedEmpty = true;
  const blocked = await f.ctx.tools.execute({
    agent,name:'bash',arguments:{command:suite.command},callId:ToolCallId(crypto.randomUUID()),signal:new AbortController().signal,
  });
  expect(blocked.isError).toBe(true);
  expect(suite.finished).toBe(true);
}));
