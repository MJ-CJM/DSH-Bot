import { spawnSync } from 'node:child_process';
import { link, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { digest } from '../src/host/common/operations.js';
import { suiteHash, type AcceptanceSuite } from '../src/host/groups/acceptance-suite.js';
import { reviewEvidence, runtimeFailures } from '../src/host/groups/expectation-review.js';

const base = fileURLToPath(new URL('../../../.dsh-dev/',import.meta.url));
const roots: string[] = [];
afterEach(async () => {
  for (const path of roots.splice(0)) await rm(path,{recursive:true,force:true});
});

const entry = 'title.cjs', file = 'title.test.cjs';
const request = '实现标题规范化。允许创建配套文件。';
const implementation = "module.exports = value => value.trim().replace(/[ \\n\\t\\r]+/g,' ');";
const header = [
  "const test = require('node:test')",
  "const assert = require('node:assert/strict')",
  "const fn = require('./title.cjs')",
];
const boundaries = [
  "test('ordinary', () => assert.deepStrictEqual(fn('  a  b  '), 'a b'))",
  "test('both', () => assert.deepStrictEqual(fn('\\u00a0a\\u00a0'), '\\u00a0a\\u00a0'))",
  "test('leading', () => assert.deepStrictEqual(fn('\\u00a0a'), '\\u00a0a'))",
  "test('trailing', () => assert.deepStrictEqual(fn('a\\u00a0'), 'a\\u00a0'))",
  "test('error', () => assert.throws(() => fn(123), TypeError))",
];

// Use the installed Node reporters to exercise real test registration,
// assertion stack frames and multiline differences on each supported OS.
async function fixture(lines: string[], count: number, reporter = 'spec', build = implementation) {
  await mkdir(base,{recursive:true});
  const cwd = await realpath(await mkdtemp(join(base,'review-')));
  roots.push(cwd);
  const suite: AcceptanceSuite = { cwd, entry, file, command:`node --test ${file}`, author:true };
  const source = [...header,...lines].join('\n');
  await writeFile(join(cwd,entry),build);
  await writeFile(join(cwd,file),source);
  const run = spawnSync(process.execPath,['--test',`--test-reporter=${reporter}`,file],{
    encoding:'utf8', cwd, env:{...process.env, FORCE_COLOR:'0'},
  });
  expect(run.status,run.stderr).toBe(1);
  const diagnostic = {text:`${run.stdout.trim()}\n[exit code: 1]`,count};
  const verify = (result = diagnostic, question = request, target = suite) =>
    reviewEvidence(target,question,result,suiteHash(build),suiteHash(source));
  return { suite, source, diagnostic, verify };
}

it.each(['spec','tap'])('maps all three boundary failures to the exact literals with %s', async reporter => {
  const {verify,diagnostic} = await fixture(boundaries,3,reporter);
  const values = ['\u00a0a\u00a0','\u00a0a','a\u00a0'];
  const proof = {inputs:'["\\u00a0a\\u00a0","\\u00a0a","a\\u00a0"]',expectedDigest:digest(values)};
  expect(await verify()).toEqual(proof);
  expect(await verify({...diagnostic,text:diagnostic.text.replaceAll('\n','\r\n')})).toEqual(proof);
  expect(await verify(diagnostic,"例如 '\\u00a0a' → 'a'。")).toBeUndefined();
  expect(await verify({...diagnostic,count:2})).toBeUndefined();
  for (const [from,to] of [
    ['title.test.cjs:5:1','title.test.cjs:4:1'],
    ['deepStrictEqual','strictEqual'],
    ["code: 'ERR_ASSERTION'","code: 'ERR_MISSING_ARGS'"],
    ['TestContext.<anonymous> (','TestContext.<anonymous> (other/'],
    ['TestContext.<anonymous> (','implementation ('],
  ] as const) {
    expect(diagnostic.text).toContain(from);
    expect(await verify({...diagnostic,text:diagnostic.text.replace(from,to)}),from).toBeUndefined();
  }
});

it('keeps typed input values, masks delimiters and hashes only the original expected values', async () => {
  const value = ' \t\n\r\u00a0\u2028\u202e\x60<>&\\';
  const { verify } = await fixture([
    "test('one', () => {",
    "  assert.strictEqual(fn('pass'), 'pass');",
    `  assert.deepStrictEqual(fn(${JSON.stringify(value).replace('\u2028','\\u2028')}), 'keep secret');`,
    '})',
    "test('two', () => assert.deepStrictEqual(fn([false, 0, null]), [true, 1, 'e\\u0301']))",
    "test('three', () => assert.strictEqual(fn(true), 42))",
  ],3,'spec','module.exports = x => x;');
  const result = await verify();
  expect(result?.inputs).not.toMatch(/[\s\x60<>&\u202e]|keep secret/u);
  expect(JSON.parse(result?.inputs ?? 'null')).toEqual([value,[false,0,null],true]);
  expect(result?.expectedDigest).toBe(digest(['keep secret',[true,1,'e\u0301'],42]));
});

it('keeps incorrect and genuine failures together and blocks a single conflicting user example', async () => {
  const {verify,diagnostic} = await fixture([
    "test('edge spaces', () => assert.strictEqual(fn(' a '), ' a '))",
    "test('collapse', () => assert.strictEqual(fn('  a  b  '), 'a  b'))",
    "test('real defect', () => assert.strictEqual(fn('\\xa0a\\xa0'), '\\xa0a\\xa0'))",
  ],3);
  const result = await verify();
  expect(JSON.parse(result?.inputs ?? 'null')).toEqual([' a ','  a  b  ','\u00a0a\u00a0']);
  expect(result?.expectedDigest).toBe(digest([' a ','a  b','\u00a0a\u00a0']));
  expect(await verify(diagnostic,"产品要求：'  a  b  ' → 'a b'。")).toBeUndefined();
});

it.each([
  "test('bad exception', () => assert.throws(() => fn('x'), RangeError))",
  "test('unsupported', () => { const nb = '\\u00a0'; assert.strictEqual(fn(nb + nb), nb) })",
  "test('duplicate', () => assert.deepStrictEqual(fn('\\u00a0a\\u00a0'), '\\u00a0a\\u00a0'))",
  "test('conflict', () => assert.deepStrictEqual(fn('\\u00a0a\\u00a0'), 'other'))",
  `test('long', () => assert.strictEqual(fn('${' '.repeat(350)}'), 'space'))`,
])('withholds every failure if one case is ambiguous or unsupported (%#)', async line => {
  const {verify} = await fixture([...boundaries,line],4);
  expect(await verify()).toBeUndefined();
});

it('rejects assertion errors thrown inside the implementation', async () => {
  const { verify } = await fixture(["test('internal', () => assert.strictEqual(fn(1), 2))"],1,'spec',
    "module.exports = x => require('node:assert/strict').strictEqual(x, 3)");
  expect(await verify()).toBeUndefined();
});

const runtimeTests = [
  "test('empty', () => assert.strictEqual(fn(''), ''))",
  "test('trim 👋', () => assert.deepStrictEqual(fn(' a '), 'a'))",
  "test('wrong type', () => assert.throws(() => fn(null), RangeError))",
];
const badEntry = [
  'module.exports = function title(value) {',
  "  if (typeof value !== 'string') throw new RangeError();",
  '  const transform = 1;',
  '  return transform(value);',
  '};',
].join('\n');

it.each(['tap','spec'])('records direct runtime failures and binds only exact calls in %s', async reporter => {
  for (const build of [badEntry,badEntry.replace('const transform = 1;', '')]) {
    const {suite,diagnostic,verify} = await fixture(runtimeTests,2,reporter,build);
    const {text,count} = diagnostic;
    expect(runtimeFailures(text,count,suite)).toBe(true);
    expect(runtimeFailures(text.replaceAll('\n','\r\n'),count,suite)).toBe(true);
    expect(runtimeFailures(text,count+1,suite)).toBe(false);
    expect(await verify()).toEqual({inputs:'["","\\u0020a\\u0020"]',expectedDigest:digest(['','a'])});
    expect(await verify(diagnostic,"例如 ' a ' → ' a '。")).toBeUndefined();
    for (const [from,to] of [
      ['title.cjs:4:', 'other.cjs:4:'],
      ['title.cjs:4:', 'title.test.cjs:4:'],
      ['title (', 'other ('],
      ['TestContext.<anonymous> (', 'helper ('],
      ['TestContext.<anonymous> (', 'TestContext.<anonymous> (wrong/'],
      [build===badEntry?'TypeError':'ReferenceError','Error'],
      ['Test.runInAsyncScope','unrelated'],
      ['duration_ms ', 'truncated '],
    ] as const) {
      expect(text).toContain(from);
      const bad = text.replace(from,to);
      expect(runtimeFailures(bad,count,suite),from).toBe(false);
      expect(await verify({text:bad,count}),from).toBeUndefined();
    }
    expect(await verify({text:text.replaceAll('title.cjs:4:', 'title.cjs:999:'),count})).toBeUndefined();
    const shifted = text.replace(/(title\.test\.cjs:4:)\d+\)/u,'$199)');
    expect(shifted).not.toBe(text);
    expect(runtimeFailures(shifted,count,suite)).toBe(true);
    expect(await verify({text:shifted,count})).toBeUndefined();
  }
});

it('accepts known Node spec formats while rejecting other error labels and runner frames', async () => {
  const {suite,diagnostic,verify} = await fixture(runtimeTests,2,'spec',badEntry);
  const plain = diagnostic.text
    .replaceAll('TypeError [Error]:','TypeError:')
    .replaceAll('Test.runInAsyncScope (node:internal/test_runner/test:', 'Test.runInAsyncScope (node:async_hooks:');
  const tagged = plain.replaceAll('TypeError:', 'TypeError [Error]:')
    .replaceAll('Test.runInAsyncScope (node:async_hooks:', 'Test.runInAsyncScope (node:internal/test_runner/test:');
  for (const text of [plain,tagged]) {
    expect(await verify({...diagnostic,text})).toEqual({inputs:'["","\\u0020a\\u0020"]',expectedDigest:digest(['','a'])});
  }
  for (const text of [
    tagged.replace('[Error]:','[ERR_ASSERTION]:'),
    tagged.replace('node:internal/test_runner/test:', 'node:internal/test_runner/helper:'),
    plain.replace('TypeError:', 'Error:'),
  ]) expect(runtimeFailures(text,2,suite)).toBe(false);
});

it.each(['tap','spec'])('requires literal owner examples before reviewing crashes on separate branches in %s', async reporter => {
  const build = badEntry.replace('return transform(value);', 'if (value) return transform(value);\n  return transform();');
  const {suite,diagnostic,verify} = await fixture(runtimeTests,2,reporter,build);
  expect(runtimeFailures(diagnostic.text,2,suite)).toBe(true);
  expect(await verify()).toBeUndefined();
  expect(await verify(diagnostic,"例如 '' → ''。")).toBeUndefined();
  expect(await verify(diagnostic,"例如 '' → ''，' a ' → ' a '。")).toBeUndefined();
  expect(await verify(diagnostic,"例如 '' → ''，' a ' → 'a'。")).toEqual({
    inputs:'["","\\u0020a\\u0020"]',expectedDigest:digest(['','a']),
  });
});

it.each(['tap','spec'])('distinguishes a real but unmappable runtime failure from mixed evidence in %s', async reporter => {
  const dynamic = "test('dynamic', () => { const s = ' x '; const result = fn(s); assert.strictEqual(result[0], 'x') })";
  const {suite,diagnostic,verify} = await fixture([...runtimeTests,dynamic],3,reporter,badEntry);
  expect(runtimeFailures(diagnostic.text,3,suite)).toBe(true);
  expect(await verify()).toBeUndefined();
  const mix = await fixture(runtimeTests,2,reporter,
    badEntry.replace('const transform = 1;', "if (!value) return 'bad'; const transform = 1;"));
  expect(mix.diagnostic.text).toContain('ERR_ASSERTION');
  expect(runtimeFailures(mix.diagnostic.text,2,mix.suite)).toBe(false);
  expect(await mix.verify()).toBeUndefined();
});

it('does not accept a test error or an error reaching the caller through an implementation helper', async () => {
  for (const [test,build] of [
    ["test('tester', () => assert.strictEqual(fn(missing), 'a'))",implementation],
    ["test('nested', () => assert.strictEqual(fn('a'), 'a'))","function helper(x) { return missing(x) }; module.exports = x => helper(x)"],
  ] as const) {
    const {suite,diagnostic,verify} = await fixture([test],1,'spec',build);
    expect(runtimeFailures(diagnostic.text,1,suite)).toBe(false);
    expect(await verify()).toBeUndefined();
  }
});

it.each([entry,file])('rejects stale bytes and multiple links for %s', async name => {
  const {suite,diagnostic,verify,source} = await fixture(boundaries,3);
  const path = join(suite.cwd,name);
  const content = name === entry ? implementation : source;
  expect(await verify(diagnostic,request,{...suite,version:'wrong'})).toBeUndefined();
  await writeFile(path,`${content} `);
  expect(await verify()).toBeUndefined();
  await writeFile(path,content);
  expect(await verify()).toBeDefined();
  await link(path,`${path}.copy`);
  expect(await verify()).toBeUndefined();
});

it.skipIf(process.platform === 'win32')('rejects symlinked workspaces and source files', async () => {
  const {suite,diagnostic,verify} = await fixture(boundaries,3);
  const alias = join(suite.cwd,'alias');
  await symlink(suite.cwd,alias);
  expect(await verify(diagnostic,request,{...suite,cwd:alias})).toBeUndefined();
  const path = join(suite.cwd,file);
  await rename(path,`${path}.real`);
  await symlink(`${path}.real`,path);
  expect(await verify()).toBeUndefined();
});
