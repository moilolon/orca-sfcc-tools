// Moving, duplicating and commenting lines through the model, with no DOM: one undo step each, the
// selection after, several selected lines, CRLF, LF and mixed breaks, the last line
// with no break, a byte order mark, and the breakpoints' marks.
import { assert, test } from 'orca/testing'
import { BreakpointMarks } from '../debug/marks'
import { EditorModel } from '../surface/model'
import { commentStyle, toggleComment } from './comment'
import { duplicateLines, moveLines, selectedLines } from './lines'
import { SyntaxReader } from './syntax'

const at = (line: number, col: number) => ({ line, col })

test('a selection ending at a line’s start leaves that line out', () => {
  const model = new EditorModel('a\nb\nc\n')
  model.setSelection(at(0, 0), at(2, 0))
  assert.deepEqual(selectedLines(model), { first: 0, last: 1 })
  model.setSelection(at(1, 1))
  assert.deepEqual(selectedLines(model), { first: 1, last: 1 })
})

test('Alt+Up and Alt+Down move the caret’s line, the selection with it; one undo step each; nothing at the edges', () => {
  const model = new EditorModel('one\ntwo\nthree')
  model.setSelection(at(1, 2))
  assert.ok(moveLines(model, -1))
  assert.equal(model.text(), 'two\none\nthree')
  assert.deepEqual(model.selection.head, at(0, 2))
  assert.equal(moveLines(model, -1), false, 'the first line goes no higher')
  assert.ok(moveLines(model, 1))
  assert.ok(moveLines(model, 1))
  assert.equal(model.text(), 'one\nthree\ntwo', 'the last line has no break, and still has none')
  assert.deepEqual(model.selection.head, at(2, 2))
  assert.equal(moveLines(model, 1), false, 'the last line goes no lower')
  assert.equal(model.history.done.length, 3)
  model.undo()
  assert.equal(model.text(), 'one\ntwo\nthree')
  assert.deepEqual(model.selection.head, at(1, 2))
  model.undo()
  model.undo()
  assert.equal(model.text(), 'one\ntwo\nthree')
  model.redo()
  assert.equal(model.text(), 'two\none\nthree')
})

test('several selected lines move together, the selection kept on them', () => {
  const model = new EditorModel('a\nb\nc\nd\ne\n')
  model.setSelection(at(1, 0), at(3, 0))
  assert.ok(moveLines(model, 1))
  assert.equal(model.text(), 'a\nd\nb\nc\ne\n')
  assert.deepEqual(model.selection, { anchor: at(2, 0), head: at(4, 0) })
  model.setSelection(at(3, 1), at(2, 0))
  assert.ok(moveLines(model, -1))
  assert.equal(model.text(), 'a\nb\nc\nd\ne\n')
  assert.deepEqual(model.selection, { anchor: at(2, 1), head: at(1, 0) })
})

test('a move keeps a CRLF file’s breaks and the last line’s none; mixed breaks swap at the edge, a byte order mark kept', () => {
  const crlf = new EditorModel('﻿a\r\nb\r\nc')
  crlf.setSelection(at(0, 0))
  moveLines(crlf, 1)
  assert.equal(crlf.text(), '﻿b\r\na\r\nc')
  moveLines(crlf, 1)
  assert.equal(crlf.text(), '﻿b\r\nc\r\na')
  const mixed = new EditorModel('a\r\nb\nc\rd')
  mixed.setSelection(at(1, 0), at(2, 1))
  moveLines(mixed, -1)
  // The line passed over and the block's last line exchange their breaks; b keeps its own.
  assert.equal(mixed.text(), 'b\nc\r\na\rd')
  mixed.undo()
  assert.equal(mixed.text(), 'a\r\nb\nc\rd')
})

test('Shift+Alt+Down copies the lines below and selects the copy; one undo step', () => {
  const model = new EditorModel('first\r\nsecond\r\nlast')
  model.setSelection(at(0, 2))
  assert.ok(duplicateLines(model))
  assert.equal(model.text(), 'first\r\nfirst\r\nsecond\r\nlast')
  assert.deepEqual(model.selection.head, at(1, 2))
  // Several lines, the last of the file with no break: the copy takes the file's break.
  model.setSelection(at(2, 1), at(3, 4))
  assert.ok(duplicateLines(model))
  assert.equal(model.text(), 'first\r\nfirst\r\nsecond\r\nlast\r\nsecond\r\nlast')
  assert.deepEqual(model.selection, { anchor: at(4, 1), head: at(5, 4) })
  model.undo()
  assert.equal(model.text(), 'first\r\nfirst\r\nsecond\r\nlast')
  assert.deepEqual(model.selection, { anchor: at(2, 1), head: at(3, 4) })
  model.redo()
  assert.equal(model.text(), 'first\r\nfirst\r\nsecond\r\nlast\r\nsecond\r\nlast')
  const bom = new EditorModel('﻿only')
  duplicateLines(bom)
  assert.equal(bom.text(), '﻿only\nonly')
})

test('read only: no line command changes anything', () => {
  const model = new EditorModel('a\nb', { readOnly: true })
  model.setSelection(at(0, 0))
  assert.equal(moveLines(model, 1), false)
  assert.equal(duplicateLines(model), false)
  assert.equal(toggleComment(model, commentStyle('javascript', false)), false)
  assert.equal(model.text(), 'a\nb')
})

test('Ctrl+/ in a script comments the lines at their common indentation, and uncomments them', () => {
  const text = 'function a() {\n    var x = 1;\n\n        x++;\n}'
  const model = new EditorModel(text)
  model.setSelection(at(1, 0), at(4, 0))
  assert.ok(toggleComment(model, commentStyle('javascript', false)))
  assert.equal(model.text(), 'function a() {\n    // var x = 1;\n\n    //     x++;\n}', 'a blank line is left alone')
  assert.deepEqual(model.selection, { anchor: at(1, 0), head: at(4, 0) })
  assert.ok(toggleComment(model, commentStyle('javascript', false)))
  assert.equal(model.text(), text)
  // A caret: its line, the caret after the comment.
  model.setSelection(at(1, 8))
  toggleComment(model, commentStyle('javascript', false))
  assert.equal(model.buffer.line(1), '    // var x = 1;')
  assert.deepEqual(model.selection.head, at(1, 11))
  toggleComment(model, commentStyle('javascript', false))
  assert.deepEqual(model.selection.head, at(1, 8))
  // A line with text not commented: the whole block is commented again.
  const partly = new EditorModel('// a\nb')
  partly.setSelection(at(0, 0), at(1, 1))
  toggleComment(partly, commentStyle('javascript', false))
  assert.equal(partly.text(), '// // a\n// b')
  assert.equal(model.history.done.length, 4)
  while (model.undo()) {
    // all of it
  }
  assert.equal(model.text(), text)
})

test('Ctrl+/ in a template wraps the lines in <iscomment>, and unwraps them; <isscript> lines take //', () => {
  const text = '<div>\r\n    <isprint value="${a}"/>\r\n    <span>${b}</span>\r\n</div>'
  const model = new EditorModel(text)
  const syntax = new SyntaxReader(model, () => 'isml')
  model.setSelection(at(1, 4), at(2, 21))
  toggleComment(model, commentStyle('isml', syntax.inScript(1, 2)))
  assert.equal(model.text(), '<div>\r\n    <iscomment><isprint value="${a}"/>\r\n    <span>${b}</span></iscomment>\r\n</div>', 'CRLF kept')
  assert.deepEqual(model.selection, { anchor: at(1, 4), head: at(2, 33) }, 'the selection keeps its text, the tags inside it')
  toggleComment(model, commentStyle('isml', syntax.inScript(1, 2)))
  assert.equal(model.text(), text)
  model.undo()
  model.undo()
  assert.equal(model.text(), text)
  model.redo()
  assert.ok(model.text().includes('<iscomment>'))

  const script = new EditorModel('<isscript>\n    var total = 0;\n    total++;\n</isscript>\n<p>x</p>')
  const reader = new SyntaxReader(script, () => 'isml')
  script.setSelection(at(1, 0), at(2, 3))
  assert.equal(reader.inScript(1, 2), true)
  toggleComment(script, commentStyle('isml', reader.inScript(1, 2)))
  assert.equal(script.text(), '<isscript>\n    // var total = 0;\n    // total++;\n</isscript>\n<p>x</p>')
  assert.equal(reader.inScript(4, 4), false)
  assert.equal(reader.inScript(0, 1), false, 'the <isscript> line itself is markup')
})

test('Ctrl+/ in an .xml file wraps in <!-- -->; in a .properties file each line takes #', () => {
  const xml = new EditorModel('<a>\n  <b/>\n</a>')
  xml.setSelection(at(1, 3))
  toggleComment(xml, commentStyle('xml', false))
  assert.equal(xml.text(), '<a>\n  <!-- <b/> -->\n</a>')
  assert.deepEqual(xml.selection.head, at(1, 8))
  toggleComment(xml, commentStyle('xml', false))
  assert.equal(xml.text(), '<a>\n  <b/>\n</a>')
  assert.deepEqual(xml.selection.head, at(1, 3))
  const bundle = new EditorModel('cart.title=Cart\ncart.empty=Empty')
  bundle.setSelection(at(0, 0), at(1, 3))
  toggleComment(bundle, commentStyle('properties', false))
  assert.equal(bundle.text(), '# cart.title=Cart\n# cart.empty=Empty')
  toggleComment(bundle, commentStyle('properties', false))
  assert.equal(bundle.text(), 'cart.title=Cart\ncart.empty=Empty')
  // A blank line alone: the comment goes in, the caret after it.
  const blank = new EditorModel('<p/>\n\n')
  blank.setSelection(at(1, 0))
  toggleComment(blank, commentStyle('isml', false))
  assert.equal(blank.text(), '<p/>\n<iscomment></iscomment>\n')
  assert.deepEqual(blank.selection.head, at(1, 11))
})

test('a line that holds two block comments is wrapped whole, its own tags kept, and unwrapped back', () => {
  const two = '<iscomment>a</iscomment> b <iscomment>c</iscomment>'
  const template = new EditorModel(two)
  template.setSelection(at(0, 3))
  toggleComment(template, commentStyle('isml', false))
  assert.equal(template.text(), `<iscomment>${two}</iscomment>`, 'never `a</iscomment> b <iscomment>c`')
  toggleComment(template, commentStyle('isml', false))
  assert.equal(template.text(), two, 'the tags it put come off, the two comments whole')
  const xml = new EditorModel('  <!-- a --> <b/> <!-- c -->')
  xml.setSelection(at(0, 5))
  toggleComment(xml, commentStyle('xml', false))
  assert.equal(xml.text(), '  <!-- <!-- a --> <b/> <!-- c --> -->')
  toggleComment(xml, commentStyle('xml', false))
  assert.equal(xml.text(), '  <!-- a --> <b/> <!-- c -->')
  // One comment around the line still comes off.
  const one = new EditorModel('<iscomment><p>x</p></iscomment>')
  one.setSelection(at(0, 12))
  toggleComment(one, commentStyle('isml', false))
  assert.equal(one.text(), '<p>x</p>')
})

test('breakpoints follow a moved or duplicated line as the debugger’s line diff has them', () => {
  const script = ['var a = 1;', 'var b = 2;', 'function show() {', '  return a + b;', '}', 'module.exports.show = show;'].join('\n')
  const model = new EditorModel(script)
  const marks = new BreakpointMarks(() => model.buffer.lines)
  marks.setStored([{ line: 4, verified: null }], 'none')
  model.buffer.onChange((fromLine, oldEnd, newEnd, change) => marks.change(fromLine, oldEnd, newEnd, change))
  const shown = () => [...marks.shown().keys()].map((line) => line + 1)
  model.setSelection(at(3, 4))
  moveLines(model, 1)
  assert.deepEqual(shown(), [5], 'the statement moved past a brace keeps its breakpoint')
  moveLines(model, -1)
  assert.deepEqual(shown(), [4])
  model.setSelection(at(3, 0))
  duplicateLines(model)
  assert.deepEqual(shown(), [4], 'a copy below does not take it')
  model.undo()
  model.setSelection(at(0, 0))
  moveLines(model, 1)
  assert.deepEqual(shown(), [4], 'lines moved above it leave it where it is')
  // Two equal lines are one to a diff: after other edits the mark may sit on either copy, never elsewhere.
  model.setSelection(at(3, 0))
  duplicateLines(model)
  assert.equal(shown().length, 1)
  assert.ok([4, 5].includes(shown()[0]), `on line ${shown()[0]}`)
  model.undo()
  model.undo()
  assert.deepEqual(shown(), [4])
})
