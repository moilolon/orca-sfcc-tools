// Which ranges are folded and where each line is drawn: lines and rows both ways with nested and
// neighbouring folds, the ranges following the text by its changes (one changed in unfolds), a new
// read keeping only the folded ranges read again, and a caret landing in a fold opening it.
import { assert, test } from 'orca/testing'
import { FoldState, type FoldRange } from './folds'

/** A state of `count` lines with `ranges` that can fold. */
function stateOf(count: number, ranges: FoldRange[]): FoldState {
  const state = new FoldState(count)
  state.setRanges(ranges, count)
  return state
}

/** Every line's row, and every row's line, checked against each other. */
function rows(state: FoldState, count: number): number[] {
  const shown: number[] = []
  for (let line = 0; line < count; line++) {
    const row = state.rowOf(line)
    if (state.isHidden(line)) continue
    assert.equal(row, shown.length, `line ${line}'s row`)
    assert.equal(state.lineOfRow(row), line, `row ${row}'s line`)
    shown.push(line)
  }
  assert.equal(state.rowCount, shown.length)
  return shown
}

test('a folded range hides its lines under its first one, which keeps its row', () => {
  const state = stateOf(10, [{ start: 2, end: 5 }])
  assert.deepEqual(rows(state, 10), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  assert.equal(state.fold(2), true)
  assert.deepEqual(rows(state, 10), [0, 1, 2, 6, 7, 8, 9])
  assert.equal(state.rowOf(4), 2, 'a hidden line is drawn at its fold’s row')
  assert.equal(state.isFolded(2), true)
  assert.equal(state.hiddenBy(2), 3)
  assert.equal(state.lineOfRow(99), 9, 'a row past the end is the last line')
  assert.equal(state.nextShown(2), 6)
  assert.equal(state.previousShown(6), 2)
  assert.equal(state.fold(3), false, 'a line that opens no range folds nothing')
  assert.equal(state.toggle(2), true)
  assert.deepEqual(rows(state, 10), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
})

test('nested and neighbouring folds hide the union of their lines; the outer unfolded leaves the inner folded', () => {
  const state = stateOf(20, [
    { start: 1, end: 10 },
    { start: 3, end: 5 },
    { start: 11, end: 12 },
    { start: 14, end: 18 }
  ])
  state.fold(3)
  state.fold(1)
  state.fold(11)
  state.fold(14)
  assert.deepEqual(rows(state, 20), [0, 1, 11, 13, 14, 19])
  assert.deepEqual(state.shownRuns(0, 5), [
    { first: 0, last: 1 },
    { first: 11, last: 11 },
    { first: 13, last: 14 },
    { first: 19, last: 19 }
  ])
  const visited: [number, number][] = []
  state.forEachShown(1, 3, (line, row) => visited.push([line, row]))
  assert.deepEqual(visited, [
    [1, 1],
    [11, 2],
    [13, 3]
  ])
  state.unfold(1)
  assert.deepEqual(rows(state, 20), [0, 1, 2, 3, 6, 7, 8, 9, 10, 11, 13, 14, 19], 'the inner range stays folded')
})

test('a caret landing in a fold opens every fold that hides its line', () => {
  const state = stateOf(12, [
    { start: 1, end: 9 },
    { start: 3, end: 6 }
  ])
  state.fold(3)
  state.fold(1)
  assert.equal(state.reveal(0), false, 'a line shown opens nothing')
  assert.equal(state.reveal(1), false, 'nor does the fold’s own first line')
  assert.equal(state.reveal(5), true)
  assert.equal(state.any, false)
  state.fold(3)
  state.fold(1)
  assert.equal(state.reveal(2), true, 'a line only the outer one hides')
  assert.equal(state.isFolded(1), false)
  assert.equal(state.isFolded(3), true, 'the inner one, which does not hide it, stays')
})

test('ranges follow the text: moved by a change before them, dropped and unfolded by one in them', () => {
  const state = stateOf(20, [
    { start: 5, end: 8 },
    { start: 12, end: 15 }
  ])
  state.fold(5)
  state.fold(12)
  // Two lines added before both.
  assert.equal(state.applyChange(1, 1, 3), false)
  assert.deepEqual(state.ranges, [
    { start: 7, end: 10 },
    { start: 14, end: 17 }
  ])
  assert.equal(state.isFolded(7) && state.isFolded(14), true)
  // Typing on a folded range's first line, which is shown, with no line break: it stays.
  assert.equal(state.applyChange(7, 7, 7), false)
  assert.equal(state.isFolded(7), true)
  // A change after a range leaves it alone, and moving nothing changes nothing to draw again.
  const version = state.version
  assert.equal(state.applyChange(19, 19, 19), false)
  assert.equal(state.version, version)
  // A change in a line it hides (an outside write, an undo) unfolds it and drops it until the next read.
  assert.equal(state.applyChange(9, 9, 9), true)
  assert.equal(state.isFolded(7), false)
  assert.equal(state.rangeAt(7), null)
  assert.equal(state.isFolded(14), true, 'the other one stays')
  // A line break on its first line, or a change across its edge, unfolds it too.
  assert.equal(state.applyChange(14, 14, 15), true)
  assert.equal(state.any, false)
  state.setRanges([{ start: 2, end: 6 }], 22)
  state.fold(2)
  assert.equal(state.applyChange(0, 2, 0), true, 'lines removed up to its first line')
})

test('a new read keeps a folded range only where the same range is read again', () => {
  const state = stateOf(30, [
    { start: 2, end: 6 },
    { start: 10, end: 14 },
    { start: 20, end: 25 }
  ])
  state.fold(2)
  state.fold(10)
  state.fold(20)
  const unfolded = state.setRanges(
    [
      { start: 2, end: 6 },
      { start: 10, end: 16 }
    ],
    30
  )
  assert.equal(unfolded, true)
  assert.equal(state.isFolded(2), true)
  assert.equal(state.isFolded(10), false, 'read with another end: unfolded, never widened by itself')
  assert.equal(state.isFolded(20), false, 'no longer read')
  // A range past the text's end, or of no line, is none.
  state.setRanges([{ start: 28, end: 30 }, { start: 4, end: 4 }], 30)
  assert.deepEqual(state.ranges, [])
})

test('lines and rows agree both ways on random folds', () => {
  let seed = 7
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed % n
  }
  for (let round = 0; round < 50; round++) {
    const count = 30 + random(70)
    const ranges: FoldRange[] = []
    for (let i = 0; i < 12; i++) {
      const start = random(count - 2)
      ranges.push({ start, end: start + 1 + random(Math.min(15, count - start - 1)) })
    }
    const state = stateOf(count, ranges)
    for (const range of state.ranges) if (random(2) === 0) state.fold(range.start)
    const shown = rows(state, count)
    // Every hidden line is under a folded range whose first line is shown or hidden by another.
    for (let line = 0; line < count; line++) {
      if (!state.isHidden(line)) continue
      assert.ok(
        state.ranges.some((range) => state.isFolded(range.start) && range.start < line && line <= range.end),
        `line ${line} hidden by a folded range`
      )
      assert.equal(state.lineOfRow(state.rowOf(line)), shown.filter((each) => each < line).at(-1))
    }
  }
})
