// Brackets and quotes closed as they are typed, through the model and the real highlighter, with
// no DOM: typed over, removed in pairs, never inside a string or a comment, never after a letter for
// a quote, a selection wrapped, Enter between braces, and undo of each.
import { assert, test } from 'orca/testing'
import { Highlighter } from '../highlight/highlighter'
import { LEXERS, type Language } from '../highlight/language'
import { EditorModel } from '../surface/model'
import { highlightContext, mapPos, PairAid } from './pairs'

/** A model with the aid, its caret at `‸`. */
function typing(source: string, language: Language = 'javascript') {
  const at = source.indexOf('‸')
  const text = source.replace('‸', '')
  const model = new EditorModel(text)
  const before = text.slice(0, at).split('\n')
  model.setSelection({ line: before.length - 1, col: before[before.length - 1].length })
  const highlighter = new Highlighter(model.buffer, LEXERS[language])
  const aid = new PairAid(model, { contextAt: highlightContext(highlighter, model.buffer), language: () => language })
  model.typingAid = aid
  const shown = () => {
    const offset = model.buffer.offsetAt(model.selection.head)
    const plain = model.text()
    return plain.slice(0, offset) + '‸' + plain.slice(offset)
  }
  const type = (keys: string) => {
    for (const key of keys) model.type(key)
  }
  return { model, aid, shown, type }
}

test('an opener closes, its closer is typed over, and Backspace in an empty pair removes both', () => {
  const t = typing('var a = ‸;')
  t.type('f(')
  assert.equal(t.shown(), 'var a = f(‸);')
  t.type('[')
  assert.equal(t.shown(), 'var a = f([‸]);')
  t.type('1')
  t.type(']')
  assert.equal(t.shown(), 'var a = f([1]‸);', 'the closer it put is typed over')
  t.type(')')
  assert.equal(t.shown(), 'var a = f([1])‸;')
  t.type(')')
  assert.equal(t.shown(), 'var a = f([1]))‸;', 'a closer it did not put is typed')
  const b = typing('x = ‸')
  b.type('{')
  assert.equal(b.shown(), 'x = {‸}')
  b.model.deleteBy(-1, false)
  assert.equal(b.shown(), 'x = ‸', 'Backspace in an empty pair removes both')
  b.type("g('")
  assert.equal(b.shown(), "x = g('‸')")
  b.model.deleteBy(-1, false)
  assert.equal(b.shown(), 'x = g(‸)')
})

test('no pair inside a string or a comment, before a word, or for a quote after a letter', () => {
  const inString = typing("var s = 'a ‸ b';")
  inString.type('(')
  assert.equal(inString.shown(), "var s = 'a (‸ b';")
  const inComment = typing('// see ‸')
  inComment.type('(')
  assert.equal(inComment.shown(), '// see (‸')
  const block = typing('/* a\n  ‸\n*/')
  block.type('[')
  assert.equal(block.shown(), '/* a\n  [‸\n*/')
  const beforeWord = typing('call(‸total)')
  beforeWord.type('(')
  assert.equal(beforeWord.shown(), 'call((‸total)')
  // An apostrophe in a template's text, a quote opening an attribute's value.
  const isml = typing('<p>don‸</p>', 'isml')
  isml.type("'")
  assert.equal(isml.shown(), "<p>don'‸</p>")
  const value = typing('<div class=‸></div>', 'isml')
  value.type('"')
  assert.equal(value.shown(), '<div class="‸"></div>')
  // A `.properties` value is text: no quote ever pairs.
  const bundle = typing('cart.title=‸', 'properties')
  bundle.type("'")
  assert.equal(bundle.shown(), "cart.title='‸")
  // A backtick pairs only in a script.
  const tick = typing('<p>‸</p>', 'isml')
  tick.type('`')
  assert.equal(tick.shown(), '<p>`‸</p>')
})

test('in a template `${` pairs, even inside an attribute’s value', () => {
  const t = typing('<div class="‸"></div>', 'isml')
  t.type('${')
  assert.equal(t.shown(), '<div class="${‸}"></div>')
  t.type('pdict.x}')
  assert.equal(t.shown(), '<div class="${pdict.x}‸"></div>', 'its `}` is typed over')
})

test('a backspace before a quote that closes a string removes only that quote', () => {
  const t = typing("var s = 'abc'‸';")
  t.model.deleteBy(-1, false)
  assert.equal(t.shown(), "var s = 'abc‸';")
})

test('an opener wraps a selection, which stays selected; one undo step', () => {
  const t = typing('total')
  t.model.setSelection({ line: 0, col: 0 }, { line: 0, col: 5 })
  t.type('(')
  assert.equal(t.model.text(), '(total)')
  assert.equal(t.model.selectedText(), 'total')
  t.type('"')
  assert.equal(t.model.text(), '("total")')
  t.model.undo()
  assert.equal(t.model.text(), '(total)')
  t.model.undo()
  assert.equal(t.model.text(), 'total')
})

test('Enter between braces puts the closer on its own line, with the file’s line break', () => {
  const t = typing('if (a) {‸}\r\nnext')
  t.model.enter()
  assert.equal(t.model.text(), 'if (a) {\r\n    \r\n}\r\nnext')
  assert.deepEqual(t.model.selection.head, { line: 1, col: 4 })
  t.model.undo()
  assert.equal(t.model.text(), 'if (a) {}\r\nnext')
})

test('typing a pair and over its closer, then undo, is as typing alone; a caret leaving the line forgets the closers', () => {
  const t = typing('‸\nnext')
  t.type('a(')
  assert.equal(t.aid.waiting.length, 1)
  t.model.move('line', 1, false)
  assert.equal(t.aid.waiting.length, 0, 'the caret left the line')
  t.model.move('line', -1, false)
  t.model.setSelection({ line: 0, col: 2 })
  t.type(')')
  assert.equal(t.model.text(), 'a())\nnext', 'a closer forgotten is typed')
  while (t.model.undo()) {
    // all of it
  }
  assert.equal(t.model.text(), '\nnext')
})

test('a closer’s place moves with the edits around it', () => {
  const change = { from: { line: 0, col: 2 }, removed: '', inserted: 'xy', end: { line: 0, col: 4 } }
  assert.deepEqual(mapPos({ line: 0, col: 5 }, change), { line: 0, col: 7 })
  assert.deepEqual(mapPos({ line: 0, col: 1 }, change), { line: 0, col: 1 })
  const removal = { from: { line: 0, col: 1 }, removed: 'ab\ncd', inserted: '', end: { line: 0, col: 1 } }
  assert.equal(mapPos({ line: 0, col: 2 }, removal), null)
  assert.deepEqual(mapPos({ line: 1, col: 3 }, removal), { line: 0, col: 2 })
  assert.deepEqual(mapPos({ line: 2, col: 3 }, removal), { line: 1, col: 3 })
})
