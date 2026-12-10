// The matching bracket and tag read with the engine's lexer and ISML parser (never a bracket in a
// string, a regular expression or a comment), the occurrences of the word at the caret, and what go
// to line reads. No DOM.
import { assert, test } from 'orca/testing'
import { LEXERS, type Language } from '../highlight/language'
import { EditorModel } from '../surface/model'
import { parseGoto } from './goto'
import { MAX_OCCURRENCES, occurrencesIn, wordUnderCaret } from './occurrences'
import { MAX_SYNTAX_CHARACTERS, SyntaxReader } from './syntax'
import { Highlighter } from '../highlight/highlighter'
import { highlightContext, PairAid } from './pairs'

function reader(text: string, language: Language) {
  const model = new EditorModel(text)
  return { model, syntax: new SyntaxReader(model, () => language) }
}

/** The text of each span a match gives, with where it starts. */
const spans = (model: EditorModel, found: ReturnType<SyntaxReader['matchBracket']>) =>
  found?.map((span) => `${span.from.line}:${span.from.col}:${model.buffer.slice(span.from, span.to)}`) ?? null

test('a script’s brackets match across lines, skipping those in strings, comments and regular expressions', () => {
  const text = "function f(a) {\n  var s = '(' + \"}\"; // )\n  /* { */ var r = /[(]/g;\n  return [a, `${s}`];\n}"
  const { model, syntax } = reader(text, 'javascript')
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 0, col: 15 })), ['0:14:{', '4:0:}'], 'after the brace')
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 4, col: 0 })), ['4:0:}', '0:14:{'], 'before the closing one')
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 0, col: 10 })), ['0:10:(', '0:12:)'])
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 3, col: 9 })), ['3:9:[', '3:19:]'])
  assert.equal(syntax.matchBracket({ line: 1, col: 12 }), null, 'a bracket in a string is none')
  assert.equal(syntax.matchBracket({ line: 2, col: 6 }), null, 'nor one in a comment')
  assert.equal(syntax.matchBracket({ line: 2, col: 20 }), null, 'nor one in a regular expression')
  assert.equal(syntax.matchBracket({ line: 1, col: 4 }), null, 'no bracket at the caret')
  const broken = reader('f(a, [b)', 'javascript')
  assert.equal(broken.syntax.matchBracket({ line: 0, col: 6 }), null, 'a bracket closed by the wrong one matches nothing')
  // The text changed: read again.
  model.setSelection({ line: 0, col: 0 })
  model.type('(')
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 0, col: 1 })), null, 'an unclosed bracket matches nothing')
})

test('a regular expression that starts a statement holds no bracket, and the brackets after it still match', () => {
  for (const head of ['if (x)', 'while (x)', 'for (;;)', 'with (o)', 'if (x) {}', 'if (x) {} else', 'do']) {
    const text = `function f(y) {\n  ${head} /a{/.test(y);\n  return [y];\n}`
    const { model, syntax } = reader(text, 'javascript')
    const brace = text.split('\n')[1].indexOf('/a{/') + 2
    assert.equal(syntax.matchBracket({ line: 1, col: brace }), null, `${head}: the brace in the regex is none`)
    assert.deepEqual(spans(model, syntax.matchBracket({ line: 0, col: 15 })), ['0:14:{', '3:0:}'], `${head}: the function's braces`)
  }
  // Across lines.
  const across = reader('if (x)\n  /a{/.test(y);\n{ z(); }', 'javascript')
  assert.equal(across.syntax.matchBracket({ line: 1, col: 4 }), null)
  assert.deepEqual(spans(across.model, across.syntax.matchBracket({ line: 2, col: 0 })), ['2:0:{', '2:7:}'])
  // A division keeps its brackets: `(a) / {` and `{} / (`.
  const division = reader('x = (a) / {b: (1)}.b / (2);', 'javascript')
  assert.deepEqual(spans(division.model, division.syntax.matchBracket({ line: 0, col: 10 })), ['0:10:{', '0:17:}'])
  assert.deepEqual(spans(division.model, division.syntax.matchBracket({ line: 0, col: 23 })), ['0:23:(', '0:25:)'])
  // In a template's ${…}, a brace at its start opens an object: a `/` after it divides.
  const expression = reader('<p>${ {a: (1)} / 2 }</p>', 'isml')
  assert.deepEqual(spans(expression.model, expression.syntax.matchBracket({ line: 0, col: 6 })), ['0:6:{', '0:13:}'])
})

test('a template’s brackets match only within their own ${…} or <isscript>, the ${ with its }', () => {
  const text = '<div class="${pdict.a(1)}">${ (b) }</div>\n<isscript>\n  var x = [1, (2)];\n</isscript>'
  const { model, syntax } = reader(text, 'isml')
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 0, col: 14 })), ['0:13:{', '0:24:}'], 'the ${ and its }')
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 0, col: 22 })), ['0:21:(', '0:23:)'])
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 0, col: 31 })), ['0:30:(', '0:32:)'])
  assert.deepEqual(spans(model, syntax.matchBracket({ line: 2, col: 11 })), ['2:10:[', '2:17:]'])
  assert.equal(syntax.matchBracket({ line: 0, col: 4 }), null, 'markup has no brackets')
})

test('the matching tag: the names of the start and end tag, from either', () => {
  const text = '<isif condition="${a}">\n  <div><span>x</span></div>\n</isif>\n<br>'
  const { model, syntax } = reader(text, 'isml')
  assert.deepEqual(spans(model, syntax.matchTag({ line: 0, col: 3 })), ['0:1:isif', '2:2:isif'])
  assert.deepEqual(spans(model, syntax.matchTag({ line: 2, col: 4 })), ['0:1:isif', '2:2:isif'])
  assert.deepEqual(spans(model, syntax.matchTag({ line: 1, col: 9 })), ['1:8:span', '1:16:span'])
  assert.equal(syntax.matchTag({ line: 1, col: 13 }), null, 'text is no tag')
  assert.equal(syntax.matchTag({ line: 3, col: 2 }), null, 'a tag with no end tag matches none')
  assert.equal(reader('<a></a>', 'javascript').syntax.matchTag({ line: 0, col: 1 }), null, 'only templates')
})

test('the occurrences of the word at the caret, as whole words in its case, on the lines asked for', () => {
  const model = new EditorModel('var total = 0;\ntotal += totals(total);\n// Total 42')
  model.setSelection({ line: 1, col: 2 })
  const word = wordUnderCaret(model)
  assert.equal(word?.text, 'total')
  assert.deepEqual(occurrencesIn(model.buffer, 'total', 0, 2), [
    { line: 0, col: 4, end: 9 },
    { line: 1, col: 0, end: 5 },
    { line: 1, col: 16, end: 21 }
  ])
  assert.deepEqual(occurrencesIn(model.buffer, 'total', 1, 1).length, 2, 'only the lines asked for')
  model.setSelection({ line: 2, col: 10 })
  assert.equal(wordUnderCaret(model), null, 'a number is no name')
  model.setSelection({ line: 0, col: 4 }, { line: 0, col: 9 })
  assert.equal(wordUnderCaret(model)?.text, 'total', 'a selection of one word')
  model.setSelection({ line: 0, col: 4 }, { line: 0, col: 8 })
  assert.equal(wordUnderCaret(model), null, 'part of a word is not one')
  const crowded = new EditorModel(Array.from({ length: 300 }, () => 'a a').join('\n'))
  assert.equal(occurrencesIn(crowded.buffer, 'a', 0, 299).length, 0, `past ${MAX_OCCURRENCES}, none`)
})

test('go to line reads a line or a line and a column, counted from 1', () => {
  assert.deepEqual(parseGoto('12', 100), { line: 12, column: 1 })
  assert.deepEqual(parseGoto(' 12:5 ', 100), { line: 12, column: 5 })
  assert.deepEqual(parseGoto('12,5', 100), { line: 12, column: 5 })
  assert.deepEqual(parseGoto('500', 100), { line: 100, column: 1 }, 'past the end, the last line')
  assert.equal(parseGoto('0', 100), null)
  assert.equal(parseGoto('-3', 100), null)
  assert.equal(parseGoto('abc', 100), null)
  assert.equal(parseGoto('', 100), null)
})

/** How many rounds the bound may take: the best counts, so one loaded moment of a busy machine fails nothing. */
const ROUNDS = 3
/** Versions read in one round; the round's time is the fastest of them, as this test always took. */
const PER_ROUND = 3
const BOUND_MS = 60
/** The pause before another round, so a loaded moment can pass. */
const PAUSE_MS = 500

test('a 3,000-line template is read once per version, within a pause', async () => {
  const block = ['<isif condition="${pdict.items.length > 0}">', '  <div class="${a(1)}"><span>${b[2]}</span></div>', '  <isscript>', '    var t = [1, (2 + 3)];', '  </isscript>', '</isif>']
  const lines: string[] = []
  while (lines.length < 3_000) lines.push(...block)
  const model = new EditorModel(lines.join('\n'))
  assert.ok(model.buffer.length <= MAX_SYNTAX_CHARACTERS, 'within the bound')
  const syntax = new SyntaxReader(model, () => 'isml')
  // The same bound as ever, held by the best of up to `ROUNDS` rounds: the code is measured, not
  // the machine's load at one moment. A round runs only while the bound is missed, after a pause.
  let best = Infinity
  let rounds = 0
  while (rounds < ROUNDS && best >= BOUND_MS) {
    if (rounds > 0) await new Promise((resolve) => setTimeout(resolve, PAUSE_MS))
    rounds++
    const times: number[] = []
    for (let i = 0; i < PER_ROUND; i++) {
      model.buffer.version++
      const started = performance.now()
      assert.ok(syntax.matchBracket({ line: 1_501, col: 21 }), 'the bracket found')
      assert.ok(syntax.matchTag({ line: 1_501, col: 25 }), 'the tag found')
      assert.equal(syntax.inScript(1_503, 1_503), true)
      times.push(performance.now() - started)
    }
    best = Math.min(best, ...times)
  }
  assert.equal(syntax.parses, rounds * PER_ROUND, 'one parse per version, whatever is asked of it')
  syntax.matchBracket({ line: 10, col: 3 })
  syntax.matchTag({ line: 10, col: 3 })
  assert.equal(syntax.parses, rounds * PER_ROUND, 'the caret moved, the text did not: no parse')
  console.log(`brackets and tags of a 3,000-line template: ${best.toFixed(1)} ms (best round of ${rounds})`)
  assert.ok(best < BOUND_MS, `${best.toFixed(1)} ms`)
})

test('a 50,000-line script is never joined or parsed: no bracket, tag or script, the rest goes on', () => {
  // 900 KB: under the bound the reader had before (1,000,000), over the one it has.
  const model = new EditorModel(Array.from({ length: 50_000 }, () => 'var t = [1, (2)];').join('\n'))
  assert.ok(model.buffer.length > MAX_SYNTAX_CHARACTERS)
  for (const language of ['javascript', 'isml'] as const) {
    const syntax = new SyntaxReader(model, () => language)
    const times: number[] = []
    for (let round = 0; round < 3; round++) {
      model.buffer.version++
      const started = performance.now()
      assert.equal(syntax.matchBracket({ line: 25_000, col: 9 }), null, 'no matching bracket')
      assert.equal(syntax.matchTag({ line: 25_000, col: 9 }), null, 'no matching tag')
      assert.equal(syntax.inScript(25_000, 25_000), false, 'no script')
      times.push(performance.now() - started)
    }
    assert.equal(syntax.parses, 0, `${language}: nothing parsed`)
    const best = Math.min(...times)
    assert.ok(best < 5, `${language}: ${best.toFixed(2)} ms for a text past the bound`)
  }
  // The occurrences read the lines drawn only.
  model.setSelection({ line: 25_000, col: 5 })
  assert.equal(wordUnderCaret(model)?.text, 't')
  assert.equal(occurrencesIn(model.buffer, 't', 24_990, 25_010).length, 21)
  // Auto-close reads the highlighter's tokens of the line typed in, never the reader.
  const highlighter = new Highlighter(model.buffer, LEXERS.javascript)
  model.typingAid = new PairAid(model, { contextAt: highlightContext(highlighter, model.buffer), language: () => 'javascript' })
  model.setSelection({ line: 49_999, col: 17 })
  model.type(' ')
  model.type('(')
  assert.equal(model.buffer.line(49_999), 'var t = [1, (2)]; ()', 'closed as it opened')
  model.type("'")
  assert.equal(model.buffer.line(49_999), "var t = [1, (2)]; ('')")
})
