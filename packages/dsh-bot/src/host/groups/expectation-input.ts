import { basename } from 'node:path';

interface AssertionInput {
  line: number;
  column: number;
  testLine: number;
  testColumn: number;
  method: 'strictEqual' | 'deepStrictEqual';
  methodColumn: number;
  callLine: number;
  callColumn: number;
  input: string;
  expected: string;
}

type Literal = string | number | boolean | null | Literal[];

function check(condition: unknown): asserts condition {
  if (!condition) throw new SyntaxError('Unsupported expectation');
}

// Consume a small, closed grammar. Neither the test nor its entry module is
// loaded. Preserve UTF-16 offsets for V8 and every code unit in string values.
class Cursor {
  at = 0;
  line = 1;
  start = 0;
  lastLine = 1;
  source: string;
  comments: boolean;

  constructor(source: string, comments: boolean) {
    this.source = source;
    this.comments = comments;
    this.skip();
  }

  get column() { return this.at - this.start + 1; }
  get next() { return this.source[this.at]; }

  skip() {
    this.lastLine = this.line;
    const trivia = this.comments ? /(?:\s+|\/\/[^\r\n\u2028\u2029]*|\/\*[\s\S]*?\*\/)/uy : /[ \t]+/uy;
    trivia.lastIndex = this.at;
    while (trivia.exec(this.source)) {
      for (const m of this.source.slice(this.at,trivia.lastIndex).matchAll(/\r\n|[\r\n\u2028\u2029]/gu)) {
        this.line++;
        this.start = this.at + m.index + m[0].length;
      }
      this.at = trivia.lastIndex;
    }
  }

  take(pattern: RegExp) {
    pattern.lastIndex = this.at;
    const match = pattern.exec(this.source);
    if (!match) return;
    this.at = pattern.lastIndex;
    this.skip();
    return match[0];
  }

  need(symbol: string) {
    check(this.source.startsWith(symbol,this.at));
    this.at += symbol.length;
    this.skip();
  }

  name() {
    const id = this.take(/[A-Za-z_$][\w$]*/y);
    check(id);
    return id;
  }

  end() {
    check(this.take(/;/y) || !this.next || this.next === '}' || this.line > this.lastLine);
  }

  arrow() {
    this.need('(');
    this.need(')');
    check(this.line === this.lastLine);
    this.need('=>');
  }

  string() {
    const quote = this.next;
    check(quote === "'" || quote === '"');
    this.at++;
    let result = '';
    while (this.next !== quote) {
      const ch = this.source[this.at++];
      check(ch && !/[\r\n\u2028\u2029]/u.test(ch));
      if (ch !== '\\') { result += ch; continue; }
      const escaped = this.source[this.at++];
      check(escaped);
      if (escaped === 'x' || escaped === 'u') {
        const size = escaped === 'x' ? 2 : 4;
        const hex = this.source.slice(this.at,this.at + size);
        check(hex.length === size && /^[a-fA-F0-9]+$/u.test(hex));
        result += String.fromCharCode(Number.parseInt(hex,16));
        this.at += size;
      } else {
        const index = "0bfnrtv\\'\"/".indexOf(escaped);
        check(index >= 0 && !(escaped === '0' && /\d/u.test(this.next ?? '')));
        result += "\0\b\f\n\r\t\v\\'\"/"[index];
      }
    }
    this.need(quote);
    return result;
  }

  literal(depth = 0): Literal {
    check(depth < 32);
    if (this.next === "'" || this.next === '"') return this.string();
    if (this.take(/\[/y)) {
      const values: Literal[] = [];
      while (!this.take(/\]/y)) {
        values.push(this.literal(depth + 1));
        if (!this.take(/,/y)) { this.need(']'); break; }
      }
      return values;
    }
    const token = this.take(/(?:true|false|null|0|-?[1-9]\d*)/y);
    check(token);
    if (token === 'null') return null;
    if (token === 'true' || token === 'false') return token === 'true';
    check(Number.isSafeInteger(Number(token)));
    return Number(token);
  }
}

const reserved = /^(?:require|module|exports|arguments|eval|undefined|NaN|Infinity|Symbol|true|false|null|this|super|new|const|var|let|class|function|return|throw|delete|typeof|void|instanceof|in|if|else|for|while|do|try|catch|finally|switch|case|default|break|continue|debugger|with|import|export|extends|enum|await|yield|(?:Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error)$/u;

// Throws can coexist with ordinary examples, but cannot authorize a repair.
// Keep even these expectations in the conflict check, outside the JSON domain.
function argument(cursor: Cursor, throws: boolean) {
  if (throws) {
    const special = cursor.take(/(?:undefined|NaN|-?Infinity)/y);
    if (special) return special;
    const decimal = cursor.take(/-?(?:0|[1-9]\d*)\.\d+/y);
    if (decimal) {
      const value = Number(decimal);
      check(Number.isFinite(value) && !Number.isInteger(value));
      return JSON.stringify(value);
    }
    if (cursor.take(/\{/y)) { cursor.need('}'); return '{}'; }
    if (cursor.take(/Symbol/y)) { cursor.need('('); cursor.need(')'); return 'Symbol()'; }
  }
  return JSON.stringify(cursor.literal());
}

export function assertionInputs(source: string, entry: string, singleAssertion = false): AssertionInput[] | undefined {
  if (!entry || source.length > 256 * 1024) return;
  try {
    const cursor = new Cursor(source,true);
    const modules = new Map<string,string>();
    const names = new Set<string>();
    for (let i = 0; i < 3; i++) {
      check(cursor.name() === 'const');
      const name = cursor.name();
      check(!reserved.test(name) && !names.has(name));
      names.add(name);
      cursor.need('=');
      check(cursor.name() === 'require');
      cursor.need('(');
      modules.set(cursor.string(),name);
      cursor.need(')');
      cursor.end();
    }
    const test = modules.get('node:test'), assert = modules.get('node:assert/strict');
    const fn = modules.get(`./${basename(entry)}`);
    check(test && assert && fn);
    const results: AssertionInput[] = [];
    const seen = new Map<string,string>();
    let lastLine = 0;
    while (cursor.next) {
      const { line:testLine, column:testColumn } = cursor;
      check(cursor.name() === test);
      cursor.need('(');
      cursor.string();
      cursor.need(',');
      cursor.arrow();
      const block = cursor.take(/\{/y);
      let assertions = 0;
      do {
        assertions++;
        check(!singleAssertion || assertions === 1);
        const { line, column } = cursor;
        check(line > lastLine && cursor.name() === assert);
        cursor.need('.');
        const methodColumn = cursor.column;
        const method = cursor.name();
        const throws = method === 'throws';
        check(cursor.lastLine === line && (throws || method === 'strictEqual' || method === 'deepStrictEqual'));
        cursor.need('(');
        if (throws) cursor.arrow();
        const {line:callLine,column:callColumn} = cursor;
        check(cursor.name() === fn);
        cursor.need('(');
        const input = argument(cursor,throws);
        cursor.need(')');
        cursor.need(',');
        let expected: string;
        if (throws) {
          const error = cursor.name();
          check(/^(?:Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error$/u.test(error));
          expected = `throws ${error}`;
        } else {
          const value = cursor.literal();
          check(method !== 'strictEqual' || !Array.isArray(value));
          expected = JSON.stringify(value);
          results.push({ testLine, testColumn, line, column, method, methodColumn, callLine, callColumn, input, expected });
        }
        check(!seen.has(input) || seen.get(input) === expected);
        seen.set(input,expected);
        cursor.need(')');
        lastLine = cursor.lastLine;
        if (block) cursor.end();
      } while (block && !cursor.take(/\}/y));
      cursor.need(')');
      cursor.end();
    }
    if (lastLine) return results;
  } catch { /* A partial parse is never evidence. */ }
}

// After parsing JavaScript, a backslash followed by t is two characters,
// never a tab. Reject a likely double-escape before consuming the single
// write. Do not reinterpret the data or change the tester's expected value.
export function ambiguousEscapes(request: string, input: string, expected: string) {
  if (!/(?:空白|制表|换行|回车|码点|字符规范化|\b(?:unicode|whitespace|tab|newline|line break|code points?)\b|U\+[0-9a-f]{4,6})/iu.test(request) ||
      /\\\\|反斜[杠线]|转义序列|原始字符串|路径|\b(?:backslash(?:es)?|escapes?|escaped|literal|raw|paths?)\b/iu.test(request)) return false;
  // A code point label is also literal text. Preserve explicit requests
  // about notation itself, including quoted labels in examples.
  const namesCodePoint = /\bU\+[\da-f]{4,6}\b/iu.test(request) &&
    !/['"\x60]([^'"\x60\n]*\bU\+[\da-f]{4,6}[^'"\x60\n]*)['"\x60]|字面|标签|记法|表示法|\b(?:notation|labels?)\b/iu.test(request);
  const suspicious = (value: unknown): boolean => typeof value === 'string'
    ? /\\(?:[trn]|u[\da-fA-F]{4}|x[\da-fA-F]{2})/u.test(value) ||
      namesCodePoint && /\bU\+[\da-f]{4,6}\b/iu.test(value)
    : Array.isArray(value) && value.some(suspicious);
  return suspicious(JSON.parse(input)) || suspicious(JSON.parse(expected));
}

// Only standalone, literal input/output pairs are evidence. In particular,
// no trimming, Unicode normalization, or inference from a similar example.
export function exampleVerdict(request: string, input: string, expected: string): 'matches' | 'conflicts' | 'ambiguous' | undefined {
  if (request.length > 64 * 1024) return;
  try {
    const cursor = new Cursor(request,false);
    let answer: string | undefined;
    const separator = /[。，；、,;\r\n]|[.](?=\s|$)/uy;
    let inList = false;
    while (cursor.next) {
      cursor.take(/(?:(?:产品要求|必选示例|required examples|示例|例子|例如|样例|输入|examples?)\s*[:：]?\s*)/iuy);
      if (/['"[\d-]/u.test(cursor.next) || /^(?:true|false|null)\b/u.test(request.slice(cursor.at,cursor.at+6))) {
        const value = JSON.stringify(cursor.literal());
        if (cursor.take(/(?:→|->|=>|的结果(?:为|是|仍是))/uy)) {
          const output = JSON.stringify(cursor.literal());
          const end = cursor.take(separator);
          check(!cursor.next || end);
          inList = end === '，' || end === ',' || end === '、';
          if (value === input) {
            if (answer !== undefined && answer !== output) return 'ambiguous';
            answer = output;
          }
          continue;
        }
        check(value !== input);
      }
      check(!inList);
      // Skip ordinary prose without treating text inside quotes as examples.
      while (cursor.next && !cursor.take(separator)) {
        if (cursor.next === '"' || cursor.next === "'") cursor.string();
        else {
          check(!cursor.take(/(?:→|->|=>|的结果(?:为|是|仍是))/uy));
          cursor.at++;
        }
      }
    }
    if (answer !== undefined) return answer === expected ? 'matches' : 'conflicts';
  } catch { /* Ambiguous prose does not establish an expected value. */ }
}

// Only a short, explicitly required list can make missing coverage a
// preflight error. Recheck each literal against the entire request, so a
// conflicting example elsewhere cannot become guidance for the reviewer.
export function requiredCases(request: string) {
  if (request.length > 64 * 1024) return;
  const headers = [...request.matchAll(/(?:^|[。；\n]|\. )\s*(?:产品要求|必选示例|required examples)\s*[:：]\s*/giu)];
  const header = headers[0];
  if (headers.length !== 1 || !header) return;
  try {
    const cursor = new Cursor(request.slice(header.index + header[0].length),false);
    const pairs = new Map<string,string>();
    do {
      const input = JSON.stringify(cursor.literal());
      check(cursor.take(/(?:→|->|=>)/uy));
      const expected = JSON.stringify(cursor.literal());
      check(pairs.size < 16 && !pairs.has(input) && cursor.at <= 2048);
      check(exampleVerdict(request,input,expected) === 'matches');
      pairs.set(input,expected);
    } while (cursor.take(/[，,、]/uy));
    if (!cursor.next || cursor.take(/(?:[。\r\n]|\.(?=\s|$))/uy)) return pairs;
  } catch { /* Prose or ambiguous syntax does not specify a closed list. */ }
}

// A passing case can regress on the next edit. Derive this hint from the
// complete owner contract on every attempt, never from test code or history.
export function preservedWhitespace(request: string): string[] {
  const kept = new Set<string>();
  for (const [input, output] of requiredCases(request) ?? []) {
    if (input !== output) continue;
    const value: unknown = JSON.parse(input);
    if (typeof value !== 'string') continue;
    for (const char of value) {
      if (!char.trim()) kept.add('U+' + char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
    }
  }
  return [...kept];
}

// A planning hint, never a coverage ceiling. Explicit testing requirements
// take priority and a valid larger suite remains admissible.
export function compactExampleCount(request: string, examples = requiredCases(request)) {
  if (examples && examples.size >= 3 && !/(?:用例|测试|tests?|cases?)/iu.test(request)) return examples.size;
}

// Quote only the owner's matching examples. Do not take any answer from
// either worker. Keep an explicit escaped spelling for invisible characters.
export function reviewExamples(request: string, inputs: unknown[]) {
  const pairs = requiredCases(request);
  if (!pairs) return;
  const matches = inputs.flatMap((value,index) => {
    const output = pairs.get(JSON.stringify(value));
    return output === undefined ? [] : [{position:index+1, returnJson:output.replace(/[\s\p{Cf}]/gu,
      c=>c.split('').map(unit=>`\\u${unit.charCodeAt(0).toString(16).padStart(4,'0')}`).join(''))}];
  });
  if (matches.length && JSON.stringify(matches).length <= 2048) return matches;
}
