// The JavaScript lexer: tokens with their positions, regex or division, templates, comments, and
// what it does with what it cannot read.
import { assert, test } from 'orca/testing'
import { walk } from './ast'
import { Lexer, tokenize, type Token } from './lexer'
import { parseScript } from './parser'

const kinds = (tokens: Token[]) => tokens.map((t) => `${t.type}:${t.value}`)

test('tokens carry their text and their range', () => {
  const text = "var total = price * 2.5; // done\nlet name = 'a\\'b';"
  const { tokens, problems } = tokenize(text)
  assert.deepEqual(problems, [])
  assert.deepEqual(kinds(tokens), [
    'keyword:var', 'identifier:total', 'punctuator:=', 'identifier:price', 'punctuator:*', 'number:2.5', 'punctuator:;',
    'comment:// done', 'identifier:let', 'identifier:name', 'punctuator:=', "string:a'b", 'punctuator:;'
  ])
  for (const token of tokens) {
    if (token.type === 'string') assert.equal(text.slice(token.start, token.end), "'a\\'b'")
    else assert.equal(text.slice(token.start, token.end), token.value)
  }
  const letToken = tokens.find((t) => t.value === 'let') as Token
  assert.equal(letToken.newlineBefore, true)
  assert.equal(tokens[1].newlineBefore, false)
})

test('a slash is a regex where an operand may start, a division elsewhere', () => {
  const division = tokenize('a = b / c / d; x = (y) / 2; z = arr[0] / 3; n = this / 1')
  assert.ok(division.tokens.every((t) => t.type !== 'regex'))
  const regex = tokenize("a = /ab+c/gi.test(s); return /[/]x\\//; f(/=+/); x = !/y/")
  const found = regex.tokens.filter((t) => t.type === 'regex')
  assert.deepEqual(
    found.map((t) => t.regex),
    [{ pattern: 'ab+c', flags: 'gi' }, { pattern: '[/]x\\/', flags: '' }, { pattern: '=+', flags: '' }, { pattern: 'y', flags: '' }]
  )
  // The parser's own way: a `/` scanned as a punctuator, read again as a regex.
  const lexer = new Lexer('/a\\/b/m.x')
  const slash = lexer.next()
  assert.equal(slash.value, '/')
  const literal = lexer.rescanRegex(slash)
  assert.deepEqual([literal.type, literal.start, literal.end, literal.regex], ['regex', 0, 7, { pattern: 'a\\/b', flags: 'm' }])
  assert.equal(lexer.next().value, '.')
})

test('template literals come as chunks, nested ones included', () => {
  const text = 'x = `a${b + `c${d}`}e${ {f: 1}.f }g`'
  const { tokens, problems } = tokenize(text)
  assert.deepEqual(problems, [])
  const chunks = tokens.filter((t) => t.type === 'template')
  assert.deepEqual(
    chunks.map((t) => [text.slice(t.start, t.end), t.cooked, t.templateHead, t.templateTail]),
    [
      ['`a${', 'a', true, false],
      ['`c${', 'c', true, false],
      ['}`', '', false, true],
      ['}e${', 'e', false, false],
      ['}g`', 'g', false, true]
    ]
  )
})

test('comments are kept with their kind and range, and a JSDoc rides on the next token', () => {
  const text = '/* plain */\n/**\n * Doc.\n * @param {string} a\n */\n// line\nfunction f(a) {}'
  const comments: import('./ast').Comment[] = []
  const lexer = new Lexer(text, 0, text.length, comments)
  const first = lexer.next()
  assert.equal(first.value, 'function')
  const docStart = text.indexOf('/**')
  const docEnd = text.indexOf('*/', docStart) + 2
  const lineStart = text.indexOf('// line')
  assert.deepEqual(comments.map((c) => [c.kind, c.start, c.end]), [
    ['block', 0, 11],
    ['doc', docStart, docEnd],
    ['line', lineStart, lineStart + '// line'.length]
  ])
  assert.ok(first.doc)
  assert.equal(first.doc?.start, docStart)
  assert.match(first.doc?.text ?? '', /@param \{string\} a/)
  assert.equal(first.newlineBefore, true)
})

test('numbers in every form, strings with escapes', () => {
  const { tokens, problems } = tokenize("0x1F 1e3 .5 1_000 0o17 0b101 10n 012 'tab\\there' \"\\u0041\\x42\\u{43}\" 'line\\\ncontinued'")
  assert.deepEqual(problems, [])
  assert.deepEqual(
    tokens.map((t) => t.value),
    ['0x1F', '1e3', '.5', '1_000', '0o17', '0b101', '10n', '012', 'tab\there', 'ABC', 'linecontinued']
  )
})

test('what cannot be read is reported, with its range, and lexing goes on', () => {
  const text = "a § b 'open\nc = 3in; /* never closed"
  const { tokens, problems } = tokenize(text)
  assert.deepEqual(
    problems.map((p) => [p.code, text.slice(p.start, p.end)]),
    [
      ['invalid_character', '§'],
      ['unterminated_string', "'open"],
      ['invalid_number', '3in'],
      ['unterminated_comment', '/* never closed']
    ]
  )
  assert.ok(tokens.some((t) => t.value === 'c'), 'the line after an unterminated string is read')
  assert.equal(tokenize('x = `never ${a} closed').problems[0].code, 'unterminated_template')
  assert.equal(tokenize('x = /open\ny').problems[0].code, 'unterminated_regex')
})

test('lexing a slice of a text keeps the positions of the whole text', () => {
  const text = '<div>${ pdict.name }</div>'
  const { tokens } = tokenize(text, 7, 19)
  assert.deepEqual(tokens.map((t) => [t.value, t.start]), [['pdict', 8], ['.', 13], ['name', 14]])
})

/** What each `/` of `text` is to `tokenize`: `re(…)` a regular expression, `div` a division. */
const slashes = (text: string, expression = false) =>
  tokenize(text, 0, text.length, expression)
    .tokens.filter((t) => t.type === 'regex' || t.value === '/' || t.value === '/=')
    .map((t) => (t.type === 'regex' ? `re(${t.value})` : 'div'))

/** The regular expression literals the parser reads in `text`. */
function parsedRegexes(text: string): string[] {
  const found: { start: number; value: string }[] = []
  walk(parseScript(text).program, (node) => {
    if (node.type === 'Literal' && node.kind === 'regex') found.push({ start: node.start, value: String(node.value) })
  })
  return found.sort((a, b) => a.start - b.start).map((f) => `re(${f.value})`)
}

// A statement follows each of these, so its `/` starts a regular expression.
const STATEMENT_THEN_REGEX: [string, string[]][] = [
  ['if (x) /a{/.test(y)', ['re(/a{/)']],
  ['while (x) /a{/.test(y)', ['re(/a{/)']],
  ['for (;;) /a{/.test(y)', ['re(/a{/)']],
  ['for (var k in o) /a{/.test(k)', ['re(/a{/)']],
  ['for each (var v in o) /a{/.test(v)', ['re(/a{/)']],
  ['with (o) /a{/.test(y)', ['re(/a{/)']],
  ['if (x) {} /a{/.test(y);', ['re(/a{/)']],
  ['if (x) { f(); }\n/a{/.test(y);', ['re(/a{/)']],
  ['function f() {} /a{/.test(y);', ['re(/a{/)']],
  ['try {} catch (e) {} /a{/.test(y);', ['re(/a{/)']],
  ['if (x) {} else /a{/.test(y)', ['re(/a{/)']],
  ['do /a{/.test(y); while (x)', ['re(/a{/)']],
  ['if (f(g(x))) /a{/.test(y)', ['re(/a{/)']],
  ['if (x)\n/a{/.test(y)', ['re(/a{/)']],
  ['if (a &&\n    b)\n  /a{/.test(y)', ['re(/a{/)']],
  ['function f() {\n  if (a) {\n    b();\n  }\n  /a{/.test(y);\n}', ['re(/a{/)']],
  ['var o = { m: function () { if (a) {} /x/.test(b) } } / 2', ['re(/x/)', 'div']]
]

// A value comes before each of these, so its `/` divides.
const VALUE_THEN_DIVISION: [string, string[]][] = [
  ['x = (a + b) / c / d', ['div', 'div']],
  ['x = {}/1', ['div']],
  ['x = { a: 1 } / 2', ['div']],
  ['x = a[i] / 2', ['div']],
  ['x = f() / g()', ['div']],
  ['x = f(a)\n/ g', ['div']],
  ['if (x) y = (a) / b', ['div']],
  ['if ((x) / 2) y()', ['div']],
  ['while (f(x) / 2) y()', ['div']],
  ['x = function () {} / 2', ['div']],
  ['f(function () {} / 2)', ['div']],
  ['x = `a${ {b: 1} }c` / 2', ['div']],
  ['x = i++ / 2', ['div']],
  // A keyword after `.` is a property's name, never a statement's head.
  ['x = o.for(1) / 2 / 3', ['div', 'div']],
  ['x = o.if(x) / 2 / 3', ['div', 'div']],
  ['x = o.while(x) / 2 / 3', ['div', 'div']],
  ['x = o?.with(x) / 2 / 3', ['div', 'div']],
  ['x = o.catch(e) / 2 / 3', ['div', 'div']]
]

test('a slash after the ) of a statement’s head or the } of a block starts a regex; after a value it divides', () => {
  for (const [text, expected] of [...STATEMENT_THEN_REGEX, ...VALUE_THEN_DIVISION]) {
    assert.deepEqual(slashes(text), expected, JSON.stringify(text))
  }
  // The parser tells them by its own context and agrees.
  for (const [text, expected] of STATEMENT_THEN_REGEX) assert.deepEqual(parsedRegexes(text), expected.filter((e) => e !== 'div'), `parser: ${JSON.stringify(text)}`)
  for (const [text] of VALUE_THEN_DIVISION) assert.deepEqual(parsedRegexes(text), [], `parser: ${JSON.stringify(text)}`)
})

test('where the tokens before cannot tell, a slash after a } divides, as before', () => {
  // After a `:` a brace may be a label's block or a property's object; after a name, a method's body.
  assert.deepEqual(slashes('a: {} /re/'), ['div', 'div'])
  assert.deepEqual(slashes('case 1: {} /re/'), ['div', 'div'])
  assert.deepEqual(slashes('x = { m() {} / 2 }'), ['div'])
  // A keyword named as an object literal's method is a name too: its `(…)` is no head, its body's `}` no block's.
  assert.deepEqual(slashes('x = { for(a) {} / 2 }'), ['div'])
  assert.deepEqual(slashes('x = { if(a) { return (b) / 2 } }'), ['div'])
  assert.deepEqual(slashes('if (o.if(x)) /a{/.test(y)'), ['re(/a{/)'], 'a head still opens after a method so named')
  // An arrow's body cannot be divided (a syntax error, which the parser reads as a regex): a division, as before.
  assert.deepEqual(slashes('x = y => {} / 2'), ['div'])
  // An ISML `${…}` is an expression: a brace at its start opens an object.
  assert.deepEqual(slashes('{a: 1} / 2', true), ['div'])
  assert.deepEqual(slashes('{} /a{/.test(y)'), ['re(/a{/)'], 'at the start of statements, a block')
})

test('telling regex from division is linear and keeps no recursion, however deep the brackets', () => {
  for (const depth of [1_000, 100_000]) {
    const text = 'if ('.repeat(depth) + 'x' + ')'.repeat(depth) + ' /a{/.test(y);' + '{'.repeat(depth) + '}'.repeat(depth) + ' /b/'
    const { tokens } = tokenize(text)
    assert.deepEqual(tokens.filter((t) => t.type === 'regex').map((t) => t.value), ['/a{/', '/b/'], `depth ${depth}`)
  }
})
