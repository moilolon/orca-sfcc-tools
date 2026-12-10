// The caret's moves across a folded range, through the model with no DOM: arrows, words, pages and
// a selection extended step over the lines folded away; deleting, which works on the text, does
// not; and folding changes nothing of the text, the offsets or the history.
import { assert, test } from 'orca/testing'
import { FoldState } from './folds'
import { EditorModel } from './model'

const TEXT = ['function f() {', '    var a = 1;', '    var b = 2;', '    return a + b;', '}', 'f();'].join('\n')

/** A model of TEXT with lines 2 to 4 (1-based) folded under the first. */
function folded(): { model: EditorModel; folds: FoldState } {
  const model = new EditorModel(TEXT)
  const folds = new FoldState(model.buffer.lineCount)
  folds.setRanges([{ start: 0, end: 3 }], model.buffer.lineCount)
  folds.fold(0)
  model.hidden = folds
  return { model, folds }
}

test('up and down step over the folded lines, and a page counts rows, not lines', () => {
  const { model } = folded()
  model.setSelection({ line: 0, col: 3 })
  model.move('line', 1, false)
  assert.deepEqual(model.selection.head, { line: 4, col: 1 }, 'down from the fold’s line lands on the line after it')
  model.move('line', 1, false)
  assert.deepEqual(model.selection.head, { line: 5, col: 3 }, 'the column kept')
  model.move('line', -1, false)
  model.move('line', -1, false)
  assert.deepEqual(model.selection.head, { line: 0, col: 3 }, 'up lands on the fold’s line')
  model.move('page', 1, false, 2)
  assert.deepEqual(model.selection.head, { line: 5, col: 3 }, 'two rows down')
  model.move('page', 1, false, 2)
  assert.deepEqual(model.selection.head, { line: 5, col: 4 }, 'at the last row, to the end of its line')
})

test('left and right, by character and by word, go past the fold', () => {
  const { model } = folded()
  model.setSelection({ line: 0, col: 14 })
  model.move('char', 1, false)
  assert.deepEqual(model.selection.head, { line: 4, col: 0 }, 'right at the end of the fold’s line')
  model.move('char', -1, false)
  assert.deepEqual(model.selection.head, { line: 0, col: 14 }, 'left at the start of the line after it')
  model.move('word', 1, false)
  assert.deepEqual(model.selection.head, { line: 4, col: 0 })
  model.move('word', -1, false)
  assert.deepEqual(model.selection.head, { line: 0, col: 14 })
})

test('a selection extended across the fold holds the folded lines, and copying takes them', () => {
  const { model } = folded()
  model.setSelection({ line: 0, col: 9 })
  model.move('line', 1, true)
  model.move('lineEdge', 1, true)
  assert.deepEqual(model.selection, { anchor: { line: 0, col: 9 }, head: { line: 4, col: 1 } })
  assert.equal(model.selectedText(), TEXT.slice(9, TEXT.indexOf('}') + 1), 'the hidden text is part of it')
})

test('a fold reaching the last line leaves nowhere to go forward: the caret stays', () => {
  const model = new EditorModel('a {\n  b\n  c')
  const folds = new FoldState(3)
  folds.setRanges([{ start: 0, end: 2 }], 3)
  folds.fold(0)
  model.hidden = folds
  model.setSelection({ line: 0, col: 3 })
  model.move('char', 1, false)
  assert.deepEqual(model.selection.head, { line: 0, col: 3 })
  model.move('line', 1, false)
  assert.deepEqual(model.selection.head, { line: 0, col: 3 }, 'down on the last row: to its end')
})

test('deleting works on the text: Backspace after a fold joins with the hidden line, never deletes the fold', () => {
  const { model } = folded()
  model.setSelection({ line: 4, col: 0 })
  model.deleteBy(-1, false)
  assert.equal(model.buffer.line(3), '    return a + b;}', 'one break removed')
  assert.equal(model.text().length, TEXT.length - 1)
})

test('folding changes nothing of the text, the selection’s offsets or the history', () => {
  const model = new EditorModel(TEXT)
  model.setSelection({ line: 5, col: 2 })
  const before = { text: model.text(), selection: model.selection, steps: model.history.done.length, version: model.buffer.version }
  const folds = new FoldState(model.buffer.lineCount)
  folds.setRanges([{ start: 0, end: 3 }], model.buffer.lineCount)
  folds.fold(0)
  model.hidden = folds
  assert.equal(model.text(), before.text)
  assert.equal(model.selection, before.selection)
  assert.equal(model.history.done.length, before.steps)
  assert.equal(model.buffer.version, before.version)
  assert.equal(model.textOffset(model.selection.head), TEXT.length - 2)
})
