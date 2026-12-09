// The matching bracket and tag read with the engine's lexer and ISML parser (never a bracket in a
// string, a regular expression or a comment), the occurrences of the word at the caret, and what go
// to line reads. No DOM.
import { assert, test } from 'orca/testing'
import type { Language } from '../highlight/language'
import { EditorModel } from '../surface/model'
import { parseGoto } from './goto'
import { MAX_OCCURRENCES, occurrencesIn, wordUnderCaret } from './occurrences'
import { SyntaxReader } from './syntax'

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

test('reading a 3,000-line script or template for its brackets and tags stays within a pause', () => {
  const block = ['<isif condition="${pdict.items.length > 0}">', '  <div class="${a(1)}"><span>${b[2]}</span></div>', '  <isscript>', '    var t = [1, (2 + 3)];', '  </isscript>', '</isif>']
  const lines: string[] = []
  while (lines.length < 3_000) lines.push(...block)
  const model = new EditorModel(lines.join('\n'))
  const syntax = new SyntaxReader(model, () => 'isml')
  const times: number[] = []
  for (let round = 0; round < 3; round++) {
    model.buffer.version++
    const started = performance.now()
    syntax.matchBracket({ line: 1_501, col: 21 })
    syntax.matchTag({ line: 1_501, col: 25 })
    times.push(performance.now() - started)
  }
  const best = Math.min(...times)
  console.log(`brackets and tags of a 3,000-line template: ${best.toFixed(1)} ms`)
  assert.ok(best < 60, `${best.toFixed(1)} ms`)
})
