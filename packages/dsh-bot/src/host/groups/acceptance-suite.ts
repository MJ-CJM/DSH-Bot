import { Script } from 'node:vm';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import { OperationError } from '../common/operations.js';
import { directoryAccess } from '../common/workspace-write-root.js';
import { ambiguousEscapes, assertionInputs, compactExampleCount, exampleVerdict, requiredCases } from './expectation-input.js';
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
export const suiteFormatError = "No file created. Use three CommonJS const declarations for node:test, node:assert/strict and the module. One test('case', () => assert.deepStrictEqual(fn(input), expected)) per line. Resubmit the complete file with write before bash.";

export function testSource(suite: AcceptanceSuite, args: Record<string,unknown>) {
  const source = args.content;
  if (typeof source !== 'string' || typeof args.file_path !== 'string' ||
      ![suite.file,`./${suite.file}`,join(suite.cwd,suite.file)].includes(args.file_path) ||
      Object.keys(args).some(k=>k!=='file_path' && k!=='content')) return;
  if (!testSourceProblem(suite,source)) return source;
}

// A reversed pair passed directly to a list API tests a different contract.
// Flag only literal singleton calls in explicit interval-list tasks. A shape
// error requested by the owner is a legitimate separate case. This check
// can refuse a draft but never supplies an expectation or authorizes repair.
function missingOuterLists(request: string, shape: string, bindings: ReadonlySet<string | undefined>) {
  if (!/(?:输入(?:为|是|参数为)[^。；\n]{0,40}区间(?:列表|数组)|\b(?:list|array) of (?:[\w-]+ ){0,4}intervals\b)/iu.test(request) ||
      !/(?:起止|端点|相同|倒置|逆序|反向|相等|reversed|inverted|equal endpoints|start\s*>=\s*end)[^。；\n.]{0,48}\bRangeError\b/iu.test(request) ||
      /(?:格式|形状|结构|嵌套|非数组|一维|非列表|扁平|类型|非法输入|无效输入|其他输入|malformed|shape|nested|flat|invalid inputs?|non-array|wrong type)/iu.test(request)) return [];
  const lines:number[] = [];
  const tests = shape.split(/\r\n?|\n/u);
  for (const [index,line] of tests.entries()) {
    const m = /^\s*test\s*\(\s*''\s*,\s*\(\s*\)\s*=>\s*\{?\s*assert\.throws\s*\(\s*\(\s*\)\s*=>\s*([\w$]+)\s*\(\s*\[\s*(-?\d+)\s*,\s*(-?\d+)\s*\]\s*\)\s*,\s*RangeError\s*\)/u.exec(line);
    if (m?.[1] && bindings.has(m[1]) && Number.isSafeInteger(Number(m[2])) && Number.isSafeInteger(Number(m[3])) && Number(m[2]) >= Number(m[3]))
      lines.push(index+1);
  }
  return lines;
}

function testSourceProblem(suite: AcceptanceSuite, source: string) {
  const zh = /\p{Script=Han}/u.test(suite.request ?? '');
  const stop = (en: string, cn: string) => zh
    ? `No file created. ${cn}用 write 重新提交完整测试，写入成功前不要调用 bash。`
    : `No file created. ${en} Resubmit the full file with write before bash.`;
  if (/^\s*(?:import\s|export\s)|\btest\.group\s*\(/mu.test(source) ||
      !/\btest\s*\(\s*['"\x60]/u.test(source)) return suiteFormatError;
  const imports = [...source.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/gu)].map(m=>m[1]);
  const entry = `./${basename(suite.entry)}`;
  // A nested array directly after the required binding is JS property
  // access. It cannot exercise a callable API, even if assertions fail.
  const bindings = new Set([...source.matchAll(/([\w$]+)\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/gu)]
    .filter(m=>m[2]===entry).map(m=>m[1]));
  if ([...source.matchAll(/([\w$]+)\s*\[\s*\[/gu)].some(m=>bindings.has(m[1]))) return stop('Call fn(input), never fn[[...]].','用 fn(输入) 调用函数，不要写成 fn[[...]]。');
  if (!imports.includes(entry) || !imports.includes('node:test') ||
      !imports.some(i=>i && /^(?:node:)?assert(?:\/strict)?$/u.test(i)) ||
      !/\.(?:deepStrictEqual|deepEqual|strictEqual|equal|throws|ok)\s*\(/u.test(source)) return suiteFormatError;
  // Catch a direct one-argument equality check (ERR_MISSING_ARGS).
  // Ignore punctuation inside string literals. Leave complex expressions
  // to Node, and never infer or fill in the author's expected value.
  const shape = source.replace(/'(?:\\.|[^'\\\r\n])*'|"(?:\\.|[^"\\\r\n])*"/gu,"''");
  const missing = /\.(?:deepStrictEqual|deepEqual|strictEqual|equal)\s*\(\s*[\w$]+\s*\(\s*(?:''|[\w$.-]+)?\s*\)\s*,?\s*\)/u.exec(shape);
  if (missing) {
    const line = shape.slice(0,missing.index).split(/\r\n?|\n/u).length;
    return stop(`Line ${line} lacks an expected value. Use assert.strictEqual(fn(input), expected). Remove speculative extras.`,
      `第 ${line} 行缺少预期值。用 assert.strictEqual(fn(输入), 预期)。删去没有把握的额外用例。`);
  }
  // Compile only. No entry is resolved or executed on the Host. The tester
  // can correct a syntax error before spending its single native write.
  try { void new Script(source); }
  catch { return syntaxHint(source); }
  // Catch an exact counterexample before consuming the one write. Do not
  // guess the intended answer for an unseen input or evaluate the script.
  const request = suite.request;
  const unwrapped = request && suite.startedEmpty ? missingOuterLists(request,shape,bindings) : [];
  if (unwrapped.length) {
    const lines = unwrapped.slice(0,8).join(', ');
    return stop(`Lines ${lines} pass endpoints instead of a list. Keep the outer list even for one invalid interval. Recheck all input shapes.`,
      `第 ${lines} 行把区间本身当成区间列表。即使只有一个非法区间，也要保留列表外层。核对所有输入层级。`);
  }
  const rows = request ? assertionInputs(source,suite.entry) : undefined;
  const required = request && suite.startedEmpty ? requiredCases(request) : undefined;
  // A repeated input cannot be matched to one unambiguous failing
  // assertion on review. Ask the author to correct it before the write.
  if (required && !rows && compactExampleCount(request ?? '',required)) {
    const count = [...source.matchAll(/^[ \t]*test\s*\(/gmu)].length;
    if (count > required.size + 2) return stop(
      `Invalid or conflicting assertions across ${count} cases. Start over with only the ${required.size} original examples and one explicit error or simple boundary. End at ${required.size + 1} tests.`,
      `${count} 条中有冲突或格式错误。请从头只写原文 ${required.size} 个示例和 1 条明确的异常或简单边界，共 ${required.size + 1} 条即结束，不要复制其余扩展用例。`);
  }
  if (required && !rows) {
    const index = shape.split(/\r\n?|\n/u).findIndex(line =>
      [...line.matchAll(/\.(?:throws|deepStrictEqual|strictEqual)\s*\(/gu)].length > 1);
    if (index !== -1) return stop(
      `Line ${index + 1} combines multiple assertions. Keep one input per test. Put each assert.throws in its own test on a separate line.`,
      `第 ${index + 1} 行合并了多个断言。一个 test 只检查一个输入。每个 assert.throws 各写一个 test，分别换行。`);
  }
  if (required && !rows) return stop(
    'Use one simple test per line with literal values. Check for conflicting results for one input. Remove speculative extras.',
    '每行一条简单测试，直接用字面量。检查同一输入是否给了不同预期，删去没有把握的额外用例。');
  const seen = new Map<string,number>();
  for (const row of rows ?? []) {
    const prior = seen.get(row.input);
    if (required && prior) return stop(
      `Duplicate input on lines ${prior} and ${row.line}. Keep each product example once. Remove duplicate extras.`,
      `第 ${prior} 和 ${row.line} 行输入重复。每个产品示例只保留一次，删除额外的重复用例。`);
    seen.set(row.input,row.line);
    if (request && ambiguousEscapes(request,row.input,row.expected)) return stop(
      `Check double escaping on line ${row.line}. Use a single backslash per control or Unicode escape in JS.`,
      `第 ${row.line} 行疑似重复转义。JS 源码中控制字符或 Unicode 转义只用一个反斜杠。`);
    if (request && exampleVerdict(request,row.input,row.expected) === 'conflicts') return stop(
      `Line ${row.line} conflicts with a product example. Recheck the original input and result, including types and spaces.`,
      `第 ${row.line} 行与产品示例冲突。核对原始输入和返回值，包括类型和空格。`);
  }
  if (required) {
    let index = 0;
    for (const [input,expected] of required) {
      index++;
      if (rows?.some(row => row.input === input && row.expected === expected)) continue;
      // Point at the owner's input without quoting arbitrary strings, test
      // source, or the answer the tester must independently establish.
      const value: unknown = JSON.parse(input);
      if (typeof value === 'number') return stop(
        `Missing or changed product example #${index}. Add a separate test for numeric input ${input}. Recheck the result in the request. Keep all originals before any extras.`,
        `第 ${index} 个产品示例缺失或有改动。输入是数字 ${input}。为该输入单独写一条测试，预期回看原需求。先写全原例，再补充用例。`);
      if (typeof value === 'string' && (value.startsWith(' ') || value.endsWith(' '))) {
        const left = value.match(/^ +/u)?.[0].length ?? 0;
        if (left === value.length) return stop(
          `Missing or changed product example #${index}. The input consists of exactly ${left} ordinary spaces. Check the original result.`,
          `第 ${index} 个产品示例缺失或有改动。输入仅含 ${left} 个普通空格。核对原始返回值。`);
        const right = value.match(/ +$/u)?.[0].length ?? 0;
        return stop(
          `Missing or changed product example #${index}. The string has ${left} leading and ${right} trailing ordinary spaces. Check the original input and result.`,
          `第 ${index} 个产品示例缺失或有改动。输入字符串首尾普通空格数分别为 ${left} 和 ${right}。逐字核对输入和返回值，保留空格和转义。`);
      }
      return stop(
        `Missing or changed product example #${index}. Copy the exact input and result, preserving spaces and escapes.`,
        `第 ${index} 个产品示例缺失或有改动。逐字核对输入和返回值，保留空格和转义。`);
    }
  }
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
function syntaxHint(source: string) {
  const short = /(?:^|[^\\])(?:\\\\)*(\\u[\da-f]{0,3})(?=['"])/iu.exec(source);
  if (/\btest\s*\(\s*['"][^\r\n]*?['"]\s*=>/u.test(source))
    return "No file created. JavaScript syntax error. Use one quoted name as the first argument of every test, e.g. test('case 1', () => assert.strictEqual(fn(input), expected)). Keep input and expected in the assertion only. Resubmit the complete file.";
  if (short) return `No file created. Syntax error: ${short[1]} is incomplete. Use exactly four hexadecimal digits after \\u, including leading zeros. Copy the original escape from the request and resubmit the complete test file.`;
  return 'No file created. Invalid JavaScript syntax. Check quotes and closing parentheses in each test, then resubmit with write before bash.';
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
  const reason = testSourceProblem(suite,source);
  if (reason) return { kind:'format' as const, expected:undefined, denial:{
    reason, info:{name:'SuiteWriteFormatDenied',code:'DSH_BOT_SUITE_WRITE_FORMAT_NOT_DISPATCHED'},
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

// A quoted JSON directory is not the authorized directory. Decline it
// before dispatch, never strip quotes or substitute another path.
export function suiteDirectoryDenial(suite: AcceptanceSuite, value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const args = value as Record<string,unknown>;
  if (args.command !== suite.command || typeof args.workdir !== 'string' ||
      ![JSON.stringify(suite.cwd), `'${suite.cwd}'`].includes(args.workdir) ||
      Object.keys(args).some(k=>!['command','description','workdir'].includes(k))) return;
  return {kind:'deny' as const,reason:'No command ran. Invalid quoted workdir. Call bash without workdir: ' +
    JSON.stringify({command:suite.command}),info:{name:'SuiteDirectoryDenied',code:'DSH_BOT_SUITE_DIRECTORY_NOT_DISPATCHED'}};
}

// A rejected write never created a file. Only an exact, unexecuted request
// for the designated test command can be followed by a corrected write.
export function suiteNotWrittenDenial(suite: AcceptanceSuite, args: unknown) {
  if (!suite.author || !suite.startedEmpty || !args || typeof args !== 'object' || Array.isArray(args) ||
      !('command' in args) || args.command !== suite.command || Object.keys(args).length !== 1) return;
  return { kind:'deny' as const, reason:/\p{Script=Han}/u.test(suite.request ?? '')
    ? '未执行命令。上一次 write 被拒绝，测试文件不存在。先按错误提示修正并用 write 提交完整文件，写入成功后再运行。'
    : 'No command ran. The last write was rejected. Correct the error and use write to submit the complete test file before bash.',
    info:{ name:'SuiteNotWritten', code:'DSH_BOT_SUITE_NOT_WRITTEN_NOT_DISPATCHED' } };
}

const warned = new WeakSet<AcceptanceSuite>();
export function blockedSuiteAction(agent: Agent, suite: AcceptanceSuite, exec: ToolExecution) {
  if (!['edit','bash'].includes(exec.name) || exec.agent !== agent || exec.parent !== undefined ||
      suite.finished || writing.has(suite) || running.has(suite)) return;
  try {
    if (agent.ctx.get('workingDirectory')?.get(agent.session) !== suite.cwd) return;
    const mode = agent.ctx.get('sandboxPolicy')?.resolve({session:agent.session}).mode;
    if (!suite.version && exec.name === 'bash' && mode === 'workspace-write' && corrections.has(suite) &&
        !warned.has(suite) && mayAuthor(agent,suite,exec)) {
      const denial = suiteNotWrittenDenial(suite,exec.arguments);
      if (denial) warned.add(suite);
      return denial;
    }
    if (suite.version && mode === 'read-only' && current(suite))
      return exec.name === 'edit' ? suiteEditDenial(suite,exec.arguments) : suiteDirectoryDenial(suite,exec.arguments);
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

// Leave the permanent worker mask in place. After a verified write, expose
// only the inherited runner, never the old writer or the implementation reader.
const authorMasks = new WeakMap<Agent,{suite:AcceptanceSuite; run:()=>void}>();
export function restrictSuiteAuthor(agent: Agent, suite: AcceptanceSuite) {
  if (!suite.author || !suite.startedEmpty || suite.version) return () => {};
  const only = (name?: string) => agent.ctx.tools.restrict({allow:name && agent.ctx.tools.get(name,agent) ? [name] : []});
  let dispose: (()=>void) | undefined = only('write');
  const mask = {suite, run() {
    if (authorMasks.get(agent) !== mask || !dispose) return;
    authorMasks.delete(agent);
    dispose();
    dispose = undefined;
    try { dispose = only(suite.version ? 'bash' : undefined); }
    catch (error) { suite.finished = true; throw error; }
  }};
  authorMasks.set(agent,mask);
  return () => {
    if (authorMasks.get(agent) === mask) authorMasks.delete(agent);
    dispose?.();
    dispose = undefined;
  };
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
      const mask = authorMasks.get(agent);
      if (mask?.suite === suite) mask.run();
    }
  },{prepend:true}), 'dsh-bot: isolate acceptance suite authoring');
}
