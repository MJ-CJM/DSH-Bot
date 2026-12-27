import { constants, lstatSync, realpathSync } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { digest } from '../common/operations.js';
import { assertPath } from '../owned-skills/paths.js';
import { suiteHash, type AcceptanceSuite } from './acceptance-suite.js';
import { ambiguousEscapes, assertionInputs, exampleVerdict } from './expectation-input.js';
import { artifactVersion } from './task-plan.js';

// Read only the versioned entry or its companion. Do not load either
// module, follow a link, or read past the size checked before opening it.
async function readSource(path: string, version: string) {
  assertPath(path);
  if (await realpath(path) !== path) return;
  const before = await lstat(path);
  if (!before.isFile() || before.nlink !== 1 || !before.size || before.size > 256 * 1024) return;
  const same = (s: typeof before) => s.isFile() && s.nlink === 1 && s.dev === before.dev &&
    s.ino === before.ino && s.size === before.size && s.ctimeMs === before.ctimeMs;
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!same(await fd.stat())) return;
    const data = Buffer.alloc(before.size);
    if ((await fd.read(data,0,data.length,0)).bytesRead !== data.length ||
        !same(await fd.stat()) || !same(await lstat(path)) || await realpath(path) !== path ||
        suiteHash(data) !== version) return;
    return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
  } finally { await fd.close(); }
}

// The caller has verified the command, named cases, totals and exit code.
// Match each *individual* failure again. An implementation throwing its own
// assertion can have the test in its stack, but never as its first frame.
function failures(output: string, count: number) {
  const text = output.replaceAll('\r\n','\n');
  const sections = text.split(/^✖ failing tests:$/mu);
  const tap = sections.length === 1;
  if (sections.length > 2 || tap !== /^TAP version 13$/mu.test(text)) return;
  const totals = [...text.matchAll(/^(?:ℹ|#) fail (\d+)$/gmu)];
  if (totals.length !== 1 || Number(totals[0]?.[1]) !== count) return;
  const cases = tap ? text.split(/^not ok \d+ - .+$/mu).slice(1)
    : (sections[1] ?? '').split(/^test at /mu).slice(1);
  if (cases.length !== count) return;
  const locations = [];
  for (const section of cases) {
    const end = tap ? section.search(/^ {2}\.\.\.$/mu) : section.length;
    if (end < 0) return;
    const block = section.slice(0,end);
    const headers = tap ? [...block.matchAll(/^ {2}location: '(.+)'$/gmu)] : [];
    const location = tap ? headers[0]?.[1] : block.split('\n',1)[0];
    if (tap && (headers.length !== 1 || block.match(/^ {2}stack: \|-$/gmu)?.length !== 1)) return;
    const operators = [...block.matchAll(/^ +operator: '(\w+)',?$/gmu)];
    const frames = [...block.matchAll(tap ? /^ {4}TestContext\.<anonymous> \((.+)\)$/gmu
      : /^ +at TestContext\.<anonymous> \((.+)\)$/gmu)];
    const first = tap ? /^ {2}stack: \|-\n {4}([^\n]+)$/mu.exec(block)?.[1]
      : /^ +at ([^\n]+)$/mu.exec(block)?.[1];
    const frame = frames[0]?.[1];
    if (!location || operators.length !== 1 || frames.length !== 1 || !frame ||
        first !== `TestContext.<anonymous> (${frame})` ||
        block.match(/^ +code: 'ERR_ASSERTION',?$/gmu)?.length !== 1 ||
        !(tap ? /^ {2}name: 'AssertionError'$/mu : /^ {2}AssertionError \[ERR_ASSERTION\]:/mu).test(block)) return;
    locations.push({location, frame, method:operators[0]?.[1],runtime:false as const});
  }
  return locations;
}

// A runtime error can prove the runner failed even if its input cannot be
// recovered. Require a complete, flat report with a common error class and entry.
// In particular, the original entry must be the top frame and the very next
// frame must be a test in this suite. A helper in either file is insufficient.
function runtimeCases(output: string, count: number, suite: AcceptanceSuite) {
  try {
    const {cwd,entry,file} = suite;
    if (!Number.isInteger(count) || count < 1 || Buffer.byteLength(output) > 256 * 1024 ||
        !isAbsolute(cwd) || !entry.endsWith('.cjs') || isAbsolute(entry) || entry.includes('\\') ||
        entry.split('/').some(s=>!s || s.startsWith('.') || s==='node_modules') ||
        file !== `${entry.slice(0,-4)}.test.cjs` || suite.command !== `node --test ${file}`) return;
    const source = join(cwd,entry), test = join(cwd,file);
    for (const path of [source,test]) {
      assertPath(path);
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || realpathSync(path) !== path) return;
    }

    const lines = output.replaceAll('\r\n','\n').trimEnd().replace(/\n+\[exit code: 1\]$/u,'').split('\n');
    const tap = lines[0] === 'TAP version 13';
    let i = tap ? 1 : 0, total = 0;
    const take = () => lines[i++] ?? '';
    const requireLine = (pattern: string | RegExp) => {
      const line = take();
      if (typeof pattern === 'string' ? pattern !== line : !pattern.test(line)) throw new Error('Incomplete Node report');
    };
    const failed: string[] = [];
    const results: {location:string;frame:string;runtime:true;line:number;column:number}[] = [];
    let cause: string | undefined;
    function stack(location: string, kind: string) {
      const prefix = tap ? '    ' : '      at ';
      const readFrame = () => {
        const row = take();
        if (!row.startsWith(prefix)) throw new Error('Missing stack frame');
        return row.slice(prefix.length);
      };
      const top = /^(?:[\p{L}_$][\p{L}\d_$.]* )?\((.+):([1-9]\d*):([1-9]\d*)\)$/u.exec(readFrame());
      const frame = /^TestContext\.<anonymous> \((.+):([1-9]\d*):([1-9]\d*)\)$/u.exec(readFrame());
      const registration = /^(.+):([1-9]\d*):([1-9]\d*)$/u.exec(location);
      if (!top || top[1] !== source || !frame || frame[1] !== test || !registration ||
          ![file,join(file),test].includes(registration[1] ?? '') ||
          results.some(r=>r.location === location)) throw new Error('Foreign stack frame');
      const current = `${kind}:${top[0].slice(0,top[0].indexOf('('))}`;
      if (cause && cause !== current) throw new Error('Multiple runtime errors');
      cause = current;
      // Reject partial stacks, intervening helpers and user-supplied causes.
      // Node may implement this frame in async_hooks or the test runner itself.
      if (!/^Test\.runInAsyncScope \(node:(?:async_hooks|internal\/test_runner\/test):\d+:\d+\)$/u.test(readFrame()) ||
          !/^Test\.run \(node:internal\/test_runner\/test:\d+:\d+\)$/u.test(readFrame()))
        throw new Error('Missing runner');
      while (lines[i]?.startsWith(prefix)) {
        if (!/^(?:async )?[\w.]+ \(node:internal\/test_runner\/(?:harness|test):\d+:\d+\)$/u.test(readFrame()))
          throw new Error('Unexpected stack frame');
      }
      results.push({location,frame:frame.slice(1).join(':'),runtime:true,line:Number(top[2]),column:Number(top[3])});
    }
    if (tap) {
      while (lines[i]?.startsWith('# Subtest: ')) {
        const name = take().slice('# Subtest: '.length);
        const error = lines[i]?.startsWith('not ok ');
        if (!name) return;
        total++;
        requireLine(`${(error ? 'not ok ' : 'ok ') + total} - ${name}`);
        requireLine('  ---');
        requireLine(/^ {2}duration_ms: [\d.]+$/u);
        requireLine("  type: 'test'");
        if (error) {
          const location = /^ {2}location: '(.+)'$/u.exec(take())?.[1];
          requireLine("  failureType: 'testCodeFailure'");
          requireLine(/^ {2}error: '.+'$/u);
          requireLine("  code: 'ERR_TEST_FAILURE'");
          const kind = /^ {2}name: '(TypeError|ReferenceError)'$/u.exec(take())?.[1];
          requireLine('  stack: |-');
          if (!location || !kind) return;
          stack(location,kind);
        }
        requireLine('  ...');
      }
      requireLine(`1..${total}`);
    } else {
      while (/^[✔✖] .+ \([\d.]+ms\)$/u.test(lines[i] ?? '')) {
        const name = take();
        if (name.startsWith('✖')) failed.push(name);
        total++;
      }
      if (failed.length !== count) return;
    }
    if (total < count) return;
    const mark = tap ? '# ' : 'ℹ ';
    for (const summary of [`tests ${total}`,'suites 0',`pass ${total-count}`,`fail ${count}`,'cancelled 0','skipped 0','todo 0'])
      requireLine(mark+summary);
    requireLine(/^(?:#|ℹ) duration_ms [\d.]+$/u);
    if (!tap) {
      requireLine('');
      requireLine('✖ failing tests:');
      for (const name of failed) {
        requireLine('');
        const location = /^test at (.+)$/u.exec(take())?.[1];
        requireLine(name);
        // Node 24.18 spec omits the [Error] suffix emitted by newer reporters.
        const kind = /^ {2}(TypeError|ReferenceError)(?: \[Error\])?: .+$/u.exec(take())?.[1];
        if (!location || !kind) return;
        stack(location,kind);
      }
    }
    if (results.length === count && i === lines.length) return results;
  } catch { /* Any unrecognized diagnostic or unsafe file invalidates the full receipt. */ }
}

export function runtimeFailures(output: string, count: number, suite: AcceptanceSuite): boolean {
  return !!runtimeCases(output,count,suite);
}

// Only the JSON input values may be published for blind review. Keep
// whitespace, invisible marks and the report's code delimiter unambiguous.
function escapedInputs(values: unknown[]) {
  return JSON.stringify(values).replace(/[\s\x60<>&\p{Cc}\p{Cf}]/gu, ch =>
    ch.split('').map(unit=>`\\u${unit.charCodeAt(0).toString(16).padStart(4,'0')}`).join(''));
}

export async function reviewEvidence(suite: AcceptanceSuite, request: string, diagnostic: {text:string;count:number},
  buildVersion: string, suiteVersion: string): Promise<{inputs:string;expectedDigest:string} | undefined> {
  try {
    const { cwd, entry, file } = suite;
    const { text, count } = diagnostic;
    if (!Number.isInteger(count) || count < 1 || count > 16 || Buffer.byteLength(text) > 256 * 1024 ||
        !request.trim() || request.length > 64 * 1024 || !entry.endsWith('.cjs') ||
        file !== `${entry.slice(0,-4)}.test.cjs` || suite.command !== `node --test ${file}` ||
        suite.version !== undefined && suite.version !== suiteVersion) return;
    const failed = failures(text,count) ?? runtimeCases(text,count,suite);
    if (!failed || await realpath(cwd) !== cwd || await artifactVersion(cwd,entry) !== buildVersion) return;
    // A broken value may be consumed by different branches of the same
    // function. Count all crashes but allow multi-site review only for
    // outputs supplied literally by the owner. Never infer a missing one.
    const sites = new Set(failed.flatMap(row=>row.runtime ? [`${row.line}:${row.column}`] : []));
    if (sites.size) {
      const entrySource = await readSource(join(cwd,entry),buildVersion);
      const lines = entrySource?.split(/\r\n|[\r\n\u2028\u2029]/u);
      if (!lines || failed.some(row=>row.runtime && !lines[row.line-1]?.[row.column-1])) return;
    }
    const path = join(cwd,file);
    const source = await readSource(path,suiteVersion);
    if (!source) return;
    const rows = assertionInputs(source,entry,failed[0]?.runtime);
    if (!rows?.length) return;
    const inputs: unknown[] = [], expected: unknown[] = [];
    const seen = new Set<string>();
    for (const failure of failed) {
      const {location,frame} = failure;
      const row = rows.find(r=>failure.runtime ? frame === `${path}:${r.callLine}:${r.callColumn}` :
        frame === `${path}:${r.line}:${r.methodColumn}` ||
        frame === `${path}:${r.line}:${r.column}`);
      const verdict = row && exampleVerdict(request,row.input,row.expected);
      if (!row || ambiguousEscapes(request,row.input,row.expected) || !failure.runtime && failure.method !== row.method || seen.has(location) ||
          rows.some(other=>other !== row && other.input === row.input) ||
          ![file,join(file),path].some(name=>location === `${name}:${row.testLine}:${row.testColumn}`) ||
          verdict === 'conflicts' || verdict === 'ambiguous' || sites.size > 1 && verdict !== 'matches') return;
      seen.add(location);
      inputs.push(JSON.parse(row.input));
      expected.push(JSON.parse(row.expected));
    }
    const json = escapedInputs(inputs);
    if (Buffer.byteLength(json) > 2048 || Buffer.byteLength(JSON.stringify(expected)) > 2048) return;
    return {inputs:json,expectedDigest:digest(expected)};
  } catch { /* Changed files or ambiguous evidence cannot authorize a repair. */ }
}
