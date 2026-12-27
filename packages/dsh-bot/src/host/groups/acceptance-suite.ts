import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { OperationError } from '../common/operations.js';
import { directoryAccess } from '../common/workspace-write-root.js';
import { ambiguousEscapes, assertionInputs, exampleVerdict, requiredCases } from './expectation-input.js';
import { artifactVersion } from './task-plan.js';

export interface AcceptanceSuite {
  cwd: string;
  entry: string;
  file: string;
  command: string;
  author: boolean;
  startedEmpty?: boolean;
  request?: string;
  finished?: boolean;
  version?: string;
}

export function companionFile(request: string, entry?: string) {
  if (!entry?.endsWith('.cjs') || entry.length > 230 || /(?:禁止|不要|不允许|不可|不得|无需|不必|未允许|并非|不建议|仅|只限|只允许|只能创建|只能写|\b(?:no|without|only|avoid|never|do not|don't)\b).{0,24}(?:创建|文件|写入|新增|配套|files?|write|create|tests?)/iu.test(request)) return;
  if (!/(?:^|[，。！？；、,;\n])\s*(?:允许|可以|可)(?:在当前目录)?(?:创建|新增|编写)(?:模块及)?配套文件|\b(?:may|can) (?:create|add) (?:supporting|companion) files\b/iu.test(request)) return;
  return `${entry.slice(0,-4)}.test.cjs`;
}

function fresh(suite: AcceptanceSuite) {
  const parent = dirname(join(suite.cwd,suite.entry));
  if (realpathSync(parent) !== parent) return false;
  const contents = readdirSync(parent);
  // An initial empty workspace may now contain a developer's own probes.
  // Never reuse or replace a pre-existing suite, including case aliases.
  const entry = lstatSync(join(suite.cwd,suite.entry));
  return (contents.length === 1 || suite.startedEmpty === true) && contents.includes(basename(suite.entry)) &&
    entry.isFile() && entry.nlink === 1 && !lstatSync(join(suite.cwd,suite.file),{throwIfNoEntry:false});
}

// The caller binds entry to the sole user-named artifact. An existing project
// or suite stays on the ordinary read-only path, including legacy retries.
export async function prepareSuite(cwd: string, request: string, entry?: string, retest = false, version?: string, startedEmpty = false) {
  const file = companionFile(request,entry);
  if (file && entry && (!retest || version)) {
    const suite: AcceptanceSuite = { cwd, entry, file, request, command:`node --test ${file}`, author:!retest, version, startedEmpty };
    try {
      await artifactVersion(cwd,entry);
      if (retest ? version === await artifactVersion(cwd,file) : fresh(suite)) return suite;
    } catch { /* Unavailable input cannot authorize a write or a changed retest. */ }
  }
  if (version || startedEmpty) throw new OperationError('group-data-blocked');
}

export const suiteHash = (content: string | Buffer) => createHash('sha256').update(content).digest('hex');

// A schema rejection is not a write. Let the tester correct only the
// format before the native tool is ever called. Other errors stay terminal.
export const suiteFormatError = "No file created. Both file_path and complete content are required. Include every required example exactly once, with its original input and result. Use the actual character for U+ notation, not the label. Check for double escaping. In the JavaScript source, use ONE backslash per control or Unicode escape. A doubled backslash makes literal text. Preserve the original input, output, type and spaces. Check syntax, especially the closing }) of every test. Use CommonJS require('node:test'), require('node:assert/strict') and require('./<entry>'). Use top-level test('name', () => ...) calls. Every equality assertion needs two arguments: assert.strictEqual(fn(input), expected). Call the imported function with parentheses, even for an array: fn(input). Do not index it as fn[[...]]. No import, test.group or helpers.";

export function testSource(suite: AcceptanceSuite, args: Record<string,unknown>) {
  const source = args.content;
  if (typeof source !== 'string' || typeof args.file_path !== 'string' ||
      ![suite.file,`./${suite.file}`,join(suite.cwd,suite.file)].includes(args.file_path) ||
      Object.keys(args).some(k=>k!=='file_path' && k!=='content')) return;
  if (/^\s*(?:import\s|export\s)|\btest\.group\s*\(/mu.test(source) ||
      !/\btest\s*\(\s*['"\x60]/u.test(source)) return;
  const imports = [...source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/gu)].map(m=>m[1]);
  const entry = `./${basename(suite.entry)}`;
  // A nested array directly after the required binding is JS property
  // access. It cannot exercise a callable API, even if assertions fail.
  const bindings = new Set([...source.matchAll(/([\w$]+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/gu)]
    .filter(m=>m[2]===entry).map(m=>m[1]));
  if ([...source.matchAll(/([\w$]+)\s*\[\s*\[/gu)].some(m=>bindings.has(m[1]))) return;
  if (!imports.includes(entry) || !imports.includes('node:test') ||
      !imports.some(i=>i && /^(?:node:)?assert(?:\/strict)?$/u.test(i)) ||
      !/\.(?:deepStrictEqual|deepEqual|strictEqual|equal|throws|ok)\s*\(/u.test(source)) return;
  // Catch a direct one-argument equality check (ERR_MISSING_ARGS).
  // Ignore punctuation inside string literals. Leave complex expressions
  // to Node, and never infer or fill in the author's expected value.
  const shape = source.replace(/'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"/gu,"''");
  if (/\.(?:deepStrictEqual|deepEqual|strictEqual|equal)\s*\(\s*[\w$]+\s*\(\s*(?:''|[\w$.-]+)?\s*\)\s*,?\s*\)/u.test(shape)) return;
  // Compile only. No entry is resolved or executed on the Host. The tester
  // can correct a syntax error before spending its single native write.
  try { void new Script(source); }
  catch { return; }
  // Catch an exact counterexample before consuming the one write. Do not
  // guess the intended answer for an unseen input or evaluate the script.
  const request = suite.request;
  const rows = request ? assertionInputs(source,suite.entry) : undefined;
  const required = request && suite.startedEmpty ? requiredCases(request) : undefined;
  if (required && [...required].some(([input,expected]) =>
    !rows?.some(row => row.input === input && row.expected === expected))) return;
  if (request && rows?.some(row =>
    ambiguousEscapes(request,row.input,row.expected) ||
    exampleVerdict(request,row.input,row.expected) === 'conflicts')) return;
  return source;
}

function current(suite: AcceptanceSuite) {
  const path = join(suite.cwd,suite.file);
  const stat = lstatSync(path);
  return !!suite.version && stat.isFile() && stat.nlink === 1 && stat.size <= 128*1024*1024 &&
    realpathSync(path) === path && suiteHash(readFileSync(path)) === suite.version;
}

// Only literal paths with no shell substitutions. Quote spaces, and never
// use path normalization on model-supplied input to manufacture a match.
function literalPaths(path:string) {
  if (!/^[\p{L}\p{N}_./ -]+$/u.test(path)) return [];
  const quoted = [`'${path}'`,`"${path}"`];
  return path.includes(' ') ? quoted : [path,...quoted];
}

// A native bash call may repeat its current directory. Compare a finite
// list of literal spellings. Never parse shell expressions or run a report.
export function suiteCommand(suite: AcceptanceSuite, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const args = value as Record<string,unknown>;
  if (typeof args.command !== 'string' || ![undefined,'.','./',suite.cwd].some(s=>s===args.workdir) ||
      'sandbox_permissions' in args || 'run_in_background' in args && args.run_in_background !== false) return;
  const commands = [suite.file, `./${suite.file}`, join(suite.cwd,suite.file)]
    .flatMap(literalPaths).map(file=>`node --test ${file}`);
  // Permit one literal stderr merge. No file target or second expression.
  const command = args.command.replace(/ 2>&1$/u,'');
  if (commands.includes(command)) return suite.command;
  const roots = ['.',...literalPaths(suite.cwd)];
  if (roots.some(root=>commands.some(cmd=>command === `cd ${root} && ${cmd}`))) return suite.command;
}

const writing = new WeakMap<AcceptanceSuite, ToolExecution>();
const running = new WeakMap<AcceptanceSuite, ToolExecution>();

// Only the pre-execute guard emits this identity. An approval refusal, a
// generic tool error or an edit result can never stand in for this denial.
export function suiteEditDenial(suite: AcceptanceSuite, args: unknown) {
  if (!suite.author || !args || typeof args !== 'object' || !('file_path' in args) ||
      typeof args.file_path !== 'string' || ![suite.entry,`./${suite.entry}`,join(suite.cwd,suite.entry)].includes(args.file_path) ||
      'sandbox_permissions' in args || 'run_in_background' in args) return;
  return {
    kind:'deny' as const,
    reason:`No edit performed. Both files are read-only. Use bash to run exactly: ${suite.command}`,
    info:{ name:'SuiteEditDenied', code:'DSH_BOT_SUITE_EDIT_NOT_DISPATCHED' },
  };
}

// The worker may repeat the project name before the requested relative
// entry. Give a precise refusal, never resolve or read the guessed path.
export function suiteReadDenial(suite: AcceptanceSuite, args: unknown) {
  if (!suite.author || !args || typeof args !== 'object' || !('file_path' in args) ||
      typeof args.file_path !== 'string' || Object.keys(args).some(k=>!['file_path','offset','limit'].includes(k))) return;
  const path = args.file_path;
  if ([suite.entry,`./${suite.entry}`,join(suite.cwd,suite.entry)].includes(path) ||
      !path.endsWith(`/${suite.entry}`) || !/^(?:\.\/|\/)?[\p{L}\p{N}_-][\p{L}\p{N}_./ -]*$/u.test(path) ||
      path.split('/').includes('..')) return;
  return {kind:'deny' as const,reason:`No read performed. Use the approved task description. Call write with file_path './${suite.file}' and the complete test content.`,
    info:{name:'SuiteReadDenied', code:'DSH_BOT_SUITE_READ_NOT_DISPATCHED'}};
}

export const maxSuiteWriteErrors = 3;
const corrections = new WeakMap<AcceptanceSuite,{count:number;expected?:string}>();

// Reproduce the same bounded diagnostic during receipt validation. Never
// reflect arbitrary source lines, exception messages or a suggested answer.
function formatHint(source: string) {
  try { void new Script(source); }
  catch {
    const short = /(?:^|[^\\])(?:\\\\)*(\\u[\da-f]{0,3})(?=['"])/iu.exec(source);
    if (short) return `No file created. Syntax error: ${short[1]} is incomplete. Use exactly four hexadecimal digits after \\u, including leading zeros. Copy the original escape from the request and resubmit the complete test file.`;
  }
  return suiteFormatError;
}

// A guessed path is never opened or normalized. Bind the next submission
// to the same content until the author corrects the path itself.
export function suiteWriteCheck(suite: AcceptanceSuite, value: unknown, expected?:string) {
  if (!suite.author || !value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k=>k!=='file_path' && k!=='content')) return;
  const args = value as Record<string,unknown>;
  const path = args.file_path, source = args.content;
  if (typeof path !== 'string' || !path || typeof source !== 'string' || !source.trim())
    return { kind:'shape' as const, expected, denial:{
      reason:`No file created. Both file_path and complete content are required. Retry write with file_path './${suite.file}' and the complete test content.`,
      info:{name:'SuiteWriteShapeDenied',code:'DSH_BOT_SUITE_WRITE_SHAPE_NOT_DISPATCHED'},
    }};
  // A mistaken implementation proposal is neither a write nor a test.
  // Pin the bytes on a path correction only for an otherwise valid suite.
  // Never carry a proposed implementation forward as required test content.
  if (!expected && ![suite.file,`./${suite.file}`,join(suite.cwd,suite.file)].includes(path) &&
      !testSource(suite,{...args,file_path:suite.file}))
    return { kind:'target' as const, expected:undefined, denial:{
      reason:`Nothing was written. The implementation is read-only for you. Create independent node:test cases with write, file_path './${suite.file}'. Only submit test code.`,
      info:{name:'SuiteWriteTargetDenied',code:'DSH_BOT_SUITE_WRITE_TARGET_NOT_DISPATCHED'},
    }};
  const version = suiteHash(source);
  if (![suite.file,`./${suite.file}`,join(suite.cwd,suite.file)].includes(path) || expected && expected !== version)
    return { kind:'path' as const, expected:expected ?? version, denial:{
      reason:`No file created. Retry write with file_path './${suite.file}'. Change only file_path. Keep the original content exactly unchanged.`,
      info:{name:'SuiteWritePathDenied',code:'DSH_BOT_SUITE_WRITE_PATH_NOT_DISPATCHED'},
    }};
  if (!testSource(suite,args)) return { kind:'format' as const, expected:undefined, denial:{
    reason:formatHint(source), info:{name:'SuiteWriteFormatDenied',code:'DSH_BOT_SUITE_WRITE_FORMAT_NOT_DISPATCHED'},
  }};
  return { kind:'valid' as const, version };
}

function mayAuthor(agent: Agent, suite: AcceptanceSuite, exec: ToolExecution) {
  return suite.author && !suite.version && !suite.finished && !running.has(suite) &&
    (!writing.has(suite) || writing.get(suite) === exec) && directoryAccess(agent,suite.cwd) === 'writable' && fresh(suite);
}

export function blockedSuiteWrite(agent: Agent, suite: AcceptanceSuite, exec: ToolExecution) {
  if (exec.name !== 'write' || exec.agent !== agent || exec.parent !== undefined || writing.has(suite)) return;
  try {
    if (agent.ctx.get('workingDirectory')?.get(agent.session) !== suite.cwd ||
        agent.ctx.get('sandboxPolicy')?.resolve({session:agent.session}).mode !== 'workspace-write' ||
        !mayAuthor(agent,suite,exec)) return;
    const prior = corrections.get(suite);
    const check = suiteWriteCheck(suite,exec.arguments,prior?.expected);
    if (!check || check.kind === 'valid') return;
    const count = (prior?.count ?? 0)+1;
    if (count >= maxSuiteWriteErrors) {
      suite.finished = true;
      return {kind:'deny' as const,reason:'No file created. Three test writes were rejected. Stop using tools and report the blocker.'};
    }
    corrections.set(suite,{count,expected:check.expected});
    return {kind:'deny' as const,...check.denial};
  } catch { /* A changed workspace keeps the ordinary denial. */ }
}

export function blockedSuiteEdit(agent: Agent, suite: AcceptanceSuite, exec: ToolExecution) {
  if (exec.name !== 'edit' || exec.agent !== agent || exec.parent !== undefined ||
      !suite.version || suite.finished || writing.has(suite) || running.has(suite)) return;
  try {
    if (agent.ctx.get('workingDirectory')?.get(agent.session) === suite.cwd &&
        agent.ctx.get('sandboxPolicy')?.resolve({session:agent.session}).mode === 'read-only' && current(suite))
      return suiteEditDenial(suite,exec.arguments);
  } catch { /* A stale suite keeps the generic denial. */ }
}

export function suitePermits(agent: Agent, suite: AcceptanceSuite, name: string, exec?: ToolExecution) {
  if (suite.finished || running.has(suite) && running.get(suite) !== exec) return false;
  if (!exec) return name === 'bash' || (name === 'write' || name === 'read' && !suite.startedEmpty) && suite.author && !suite.version;
  const args = exec.arguments as Record<string,unknown>;
  if (!args || typeof args !== 'object' || Array.isArray(args) ||
      agent.ctx.get('workingDirectory')?.get(agent.session) !== suite.cwd) return false;
  const mode = agent.ctx.get('sandboxPolicy')?.resolve({ session:agent.session }).mode;
  if (name === 'read') {
    const path = join(suite.cwd,suite.entry);
    return suite.author && !suite.startedEmpty && !suite.version && !writing.has(suite) && mode === 'workspace-write' &&
      typeof args.file_path === 'string' && [suite.entry,`./${suite.entry}`,path].includes(args.file_path) &&
      Object.keys(args).every(key=>['file_path','offset','limit'].includes(key)) &&
      realpathSync(path) === path && lstatSync(path).isFile() && lstatSync(path).nlink === 1;
  }
  if (name === 'write') return mode === 'workspace-write' && mayAuthor(agent,suite,exec) &&
    suiteWriteCheck(suite,args,corrections.get(suite)?.expected)?.kind === 'valid';
  return name === 'bash' && mode === 'read-only' && !writing.has(suite) &&
    suiteCommand(suite,args) === suite.command && current(suite);
}

// Keep the native write, approval and persistence chain. No shell can run in
// the inherited writable session, including parallel calls in the same batch.
export function isolateSuiteExecution(agent: Agent, suite: AcceptanceSuite) {
  agent.ctx.effect(() => agent.ctx.on('tools/execute',async (exec,next) => {
    if (exec.agent !== agent) return next();
    if (exec.name === 'bash') {
      if (running.has(suite) || !suitePermits(agent,suite,'bash',exec)) throw new OperationError('approval-denied');
      running.set(suite,exec);
      try { return await next(); }
      finally { suite.finished = true; running.delete(suite); }
    }
    if (exec.name !== 'write') return next();
    if (writing.has(suite) || !suitePermits(agent,suite,'write',exec)) throw new OperationError('approval-denied');
    const version = suiteHash((exec.arguments as {content:string}).content);
    writing.set(suite,exec);
    try {
      const result = await next();
      if (await artifactVersion(suite.cwd,suite.file) === version) suite.version = version;
      return result;
    } finally {
      setSandboxMode(agent.session,'read-only');
      writing.delete(suite);
    }
  },{prepend:true}), 'dsh-bot: isolate acceptance suite authoring');
}
