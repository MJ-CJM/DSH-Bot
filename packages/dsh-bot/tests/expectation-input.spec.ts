import { describe, expect, it } from 'vitest';
import { ambiguousEscapes, assertionInputs, exampleVerdict, preservedWhitespace, requiredCases, reviewExamples } from '../src/host/groups/expectation-input.js';

it('keeps all explicitly preserved spaces in the implementation contract, without inferring them from prose', () => {
  const request = "产品要求：'\\u2003A\\u2003' → '\\u2003A\\u2003'，' a ' → 'a'，'\\t' → '\\t'。";
  expect(preservedWhitespace(request)).toEqual(['U+2003','U+0009']);
  expect(preservedWhitespace(request.replace('产品要求','提示'))).toEqual([]);
  expect(preservedWhitespace("产品要求：' x ' → ' x '，' x ' → 'x'。")).toEqual([]);
  expect(preservedWhitespace("Required examples: 0 -> 0, ' a ' -> 'a', [' x '] -> [' x '].")).toEqual([]);
});

const declarations = [
  "const test = require('node:test');",
  "const assert = require('node:assert/strict');",
  "const count = require('./desk.cjs');",
];

const parse = (...lines: string[]) => assertionInputs([...declarations,...lines].join('\r\n'),'lib/desk.cjs');

describe('literal product requirements', () => {
  it('quotes only matching user examples by position and preserves invisible characters', () => {
    const text = "标题。产品要求：' x ' → 'x'，'\\u00a0' → '\\u00a0'，'a\\tb' → 'a b'。";
    expect(requiredCases(text)?.size).toBe(3);
    expect(reviewExamples(text,['unknown','\u00a0','a\tb'])).toEqual([
      {position:2,returnJson:'"\\u00a0"'},{position:3,returnJson:'"a\\u0020b"'},
    ]);
    expect(reviewExamples(text,['x'])).toBeUndefined();
    expect(reviewExamples('Required examples: 0 -> 0, 1 -> 5.',[1])).toEqual([{position:1,returnJson:'5'}]);
  });
  it('rejects partial lists, free-form prose, conflicts, and unbounded contracts', () => {
    for (const text of ['产品要求：1 → 3，也许。','产品要求：1 → 2。示例：1 → 4。','产品要求：1 → 3 或 4。',
      '示例：1 → 3。','产品要求：1 → 2。产品要求：3 → 4。','产品要求：1 → 3，1 → 3。',
      `产品要求：${Array.from({length:17},(_,i)=>`${i} → 1`).join('，')}`]) expect(requiredCases(text)).toBeUndefined();
  });
});

describe('assertionInputs', () => {
  it('maps block assertions by V8 line and UTF-16 column, including aliases and comments', () => {
    expect(parse(
      "test('counts nonempty and empty arrays', () => {",
      '  assert.deepStrictEqual(count([2, 3]), 2);',
      '  assert.deepStrictEqual(count([]), 0);',
      '});',
    )).toEqual([
      { testLine:4, testColumn:1, method:'deepStrictEqual', line:5, column:3, methodColumn:10, callLine:5, callColumn:26, input:'[2,3]', expected:'2' },
      { testLine:4, testColumn:1, method:'deepStrictEqual', line:6, column:3, methodColumn:10, callLine:6, callColumn:26, input:'[]', expected:'0' },
    ]);
    const line = "  t('a 👋', () => ok /*a*/ . strictEqual(f(null), true))";
    expect(assertionInputs([
      "const ok = require('node:assert/strict')",
      "const f = require('./desk.cjs') // fn()",
      "const t = require('node:test')",
      "/* inline comment\r\n t('fake', () => ok.strictEqual(f(null),false)) */",
      line,
    ].join('\n'),'desk.cjs')).toEqual([{
      testLine:6, testColumn:3, method:'strictEqual',
      callLine:6, callColumn:line.indexOf('f(null)')+1,
      line:6, column:line.indexOf('ok')+1, methodColumn:line.indexOf('strictEqual')+1, input:'null', expected:'true',
    }]);
  });

  it('binds the direct invocation independently of the assertion and rejects compound runtime tests', () => {
    const lines = [...declarations,
      "test('👋', () => {",
      '  assert.strictEqual(',
      '    count(1), 2);',
      '})'];
    expect(assertionInputs(lines.join('\r\n'),'desk.cjs',true)?.[0]).toMatchObject({
      testLine:4, line:5, callLine:6, callColumn:5,
    });
    lines.splice(-1,0,'  assert.throws(() => count(null), RangeError);');
    expect(assertionInputs(lines.join('\n'),'desk.cjs')).toHaveLength(1);
    expect(assertionInputs(lines.join('\n'),'desk.cjs',true)).toBeUndefined();
  });

  it('preserves literal content and handles semicolon-free mixed suites without authorizing throws', () => {
    const actual = parse(
      ...['undefined','{}','[]','Symbol()','123','NaN','Infinity','-Infinity','0.25'].map(x => `test('error', () => assert.throws(() => count(${x}), RangeError))`),
      "test('original', () => assert.deepStrictEqual(count('\\u00A0a\\xA0'), '\\xa0a\\u00a0'))",
      "test('nested', () => assert.deepStrictEqual(count([['\\t\\n', true], -2, null]), [false, 'e\\u0301']))",
      "test('escapes', () => assert.strictEqual(count(\"  \\\\ // \\\" \"), '\\'a\\''))",
    );
    expect(actual?.map(row => [row.input,row.expected])).toEqual([
      [JSON.stringify('\u00a0a\u00a0'),JSON.stringify('\u00a0a\u00a0')],
      [JSON.stringify([['\t\n',true],-2,null]),JSON.stringify([false,'e\u0301'])],
      [JSON.stringify('  \\ // " '),JSON.stringify("'a'")],
    ]);
    expect(parse("test('throws only', () => assert.throws(() => count(false), Error))")).toEqual([]);
  });

  it.each([
    "test('other', () => assert.strictEqual(count('\\x61'), 'wrong'))",
    "test('error', () => assert.throws(() => count('a'), RangeError))",
    "test('shadow', (count) => assert.strictEqual(count('x'), true))",
    "test('local', () => { const x = 'v'; assert.strictEqual(count(x), true) })",
    "test('call', () => assert.strictEqual(count('x'), count('y')))",
    "test('empty', () => {})",
    "test('ambiguous', () => { assert.strictEqual(count(1), 0); assert.strictEqual(count(2), 1) })",
    "test('unsafe', () => assert.strictEqual(count(9007199254740992), 0))",
    "test('sign', () => assert.strictEqual(count(-0), 0))",
    "test('array identity', () => assert.strictEqual(count(1), []))",
    "test('holes', () => assert.deepStrictEqual(count([,]), []))",
    "test('other entry', () => assert.strictEqual(other(1), 0))",
    "test('dynamic', () => assert.throws(() => count(process.exit()), Error))",
    "test('malformed', () => assert.strictEqual(count('\\x1'), true))",
    "test('object', () => assert.strictEqual(count({}), true))",
    "test('different', () => assert.equal(count(2), 1))",
    'count = () => 1;',
    '/* unfinished',
  ])('discards the entire suite for unsupported or conflicting source %s', line => {
    expect(parse("test('known', () => assert.strictEqual(count('a'), 'a'))",line)).toBeUndefined();
  });

  it('rejects aliases that shadow imports or builtins and wrong modules', () => {
    const source = [...declarations,"test('known', () => assert.strictEqual(count('a'), 'b'))"].join('\n');
    for (const name of ['assert','test','require','undefined','Symbol','RangeError']) {
      expect(assertionInputs(source.replaceAll('count',name),'desk.cjs')).toBeUndefined();
    }
    expect(assertionInputs(source,'another.cjs')).toBeUndefined();
    expect(assertionInputs(source.replace('./desk','../desk'),'desk.cjs')).toBeUndefined();
  });
});

it('distinguishes a code point from its textual label in a character contract', () => {
  const request = '保留其他字符，包括 U+3000 全角空格。';
  const wrong = JSON.stringify(' U+3000'), expected = JSON.stringify('U+3000');
  expect(ambiguousEscapes(request,wrong,expected)).toBe(true);
  expect(ambiguousEscapes(request,JSON.stringify(' \u3000'),JSON.stringify('\u3000'))).toBe(false);
  expect(ambiguousEscapes("例如 ' U+3000' → 'U+3000'。",wrong,expected)).toBe(false);
  expect(ambiguousEscapes('Parse literal Unicode labels like U+3000.',wrong,expected)).toBe(false);
});

describe('exampleVerdict', () => {
  const pairs = "产品要求：'  a  b  ' → 'a b'，'a\\tb' → 'a b'，'   ' → ''，'' → ''，'e\\u0301' → 'é'，'\\u00a0A\\u00a0' → '\\u00a0A\\u00a0'。";
  it('uses actual literals including escaped characters, array elements and types', () => {
    expect(exampleVerdict("调用 require('./desk.cjs') 返回函数，空数组返回 0。例如 [2,3] 的结果是 2。允许创建配套文件。",'[2,3]','2')).toBe('matches');
    expect(exampleVerdict("'  a   b  ' 的结果为 'a b'。",'"  a   b  "','"a  b"')).toBe('conflicts');
    expect(exampleVerdict("例如 [true, null, -1] -> false。",'[true,null,-1]','"false"')).toBe('conflicts');
    expect(exampleVerdict(pairs,JSON.stringify('a\tb'),'"a b"')).toBe('matches');
    expect(exampleVerdict(pairs,JSON.stringify('\u00a0A\u00a0'),'"A"')).toBe('conflicts');
    expect(exampleVerdict(pairs,JSON.stringify('e\u0301'),'"é"')).toBe('matches');
    expect(exampleVerdict(pairs,'"é"','"é"')).toBeUndefined();
    expect(exampleVerdict(pairs,'"  a   b  "','"a b"')).toBeUndefined();
    expect(exampleVerdict(pairs,'""','""')).toBe('matches');
    expect(exampleVerdict("'x' → 'a'。'\\x78' 的结果为 'b'。",'"x"','"a"')).toBe('ambiguous');
  });

  it.each([
    "错误示例：'x' → 'a'。",
    "'x' → 'a' 或 'b'。",
    "'x' → 'a' + 'b'",
    "['x'] → 'a'",
    "f('x') → 'a'",
    "'x' → variable",
    "'x' → 'a'?",
    "'x'通常返回'a'。",
    "'x' → 'a'，或 'b'。",
    "'x' → 'a'。'x' 抛 RangeError。",
  ])('does not infer an expectation from %s', request => {
    expect(exampleVerdict(request,'"x"','"a"')).toBeUndefined();
  });
});
