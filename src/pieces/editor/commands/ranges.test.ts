// A draw of the ranges on a long line (a minified script) costs what is in view: on a 600 KB line
// with thousands of matches, find's matches and the occurrences of the word at the caret are asked
// only for the columns in view, cut to them, and each box's place costs at most a checkpoint's
// characters, at the line's start as at its end. Held by the work the geometry counts and the
// boxes laid out, and by the best of several timed runs against a line ten times shorter, in up to
// three rounds.
import { assert, test } from 'orca/testing'
import { ROUND_PAUSE_MS, TIMED_ROUNDS } from '../../../core/test-support'
import { LineGeometry, STEP } from '../surface/geometry'
import { EditorModel } from '../surface/model'
import { MAX_RANGE_BOXES, rangeBoxes, type ColumnWindow, type RangeSource } from '../surface/ranges'
import { FindSession } from './session'
import { findRanges, occurrenceRanges } from './ranges'

const SEGMENT = 'function f(a) { return a + 1 } var b = [1, 2]; '
const CHAR = 8
/** About 120 characters in view, as a narrow editor shows. */
const VIEW = 120

function setup(length: number) {
  const text = SEGMENT.repeat(Math.ceil(length / SEGMENT.length)).slice(0, length)
  const model = new EditorModel(text)
  const session = new FindSession(model)
  session.search('return', { caseSensitive: false, wholeWord: false })
  const geometry = new LineGeometry(
    () => CHAR,
    () => null
  )
  const line = model.buffer.line(0)
  // Built once per text (the checkpoints and the matches), not per draw.
  geometry.x(0, line, line.length)
  session.finder.matches()
  const sources: RangeSource[] = [(first, last, columns) => findRanges(session.finder, first, last, columns), (first, last, columns) => occurrenceRanges(model, first, last, columns)]
  /** One draw with the view's left edge at column `left`. */
  const draw = (left: number) => {
    const columns = (): ColumnWindow => ({ from: geometry.colAt(0, line, left * CHAR), to: Math.min(line.length, geometry.colAt(0, line, (left + VIEW) * CHAR) + 1) })
    return rangeBoxes(sources, { first: 0, last: 0, lineLength: () => line.length, columns, x: (l, col) => geometry.x(l, line, col) })
  }
  return { model, session, geometry, line, draw }
}

test('ranges on a 600 KB line: only those in view are laid out, each at a bounded cost', () => {
  const { model, session, geometry, line, draw } = setup(600_000)
  assert.ok(session.finder.matches().length > 12_000, 'thousands of matches on the line')
  // The caret on a word that stands everywhere: `return`.
  const at = line.indexOf('return', line.length - 400)
  model.setSelection({ line: 0, col: at + 2 })
  for (const left of [0, 300_000, line.length - VIEW]) {
    geometry.work = 0
    const boxes = draw(left)
    const finds = boxes.filter((b) => b.kind === 'find' || b.kind === 'find-current').length
    const occurrences = boxes.filter((b) => b.kind === 'occurrence').length
    assert.ok(finds >= 2 && finds <= 4, `the matches in view only (${finds} at column ${left})`)
    assert.ok(occurrences >= 2 && occurrences <= 4, `the occurrences in view only (${occurrences} at column ${left})`)
    // Two x's per box and the window's two edges (a halving each), from checkpoints: never the line.
    const bound = (boxes.length * 2 + 40) * STEP
    assert.ok(geometry.work <= bound, `work ${geometry.work} within ${bound} at column ${left}`)
    for (const box of boxes) assert.ok(box.x >= (left - 50) * CHAR && box.x <= (left + VIEW + 50) * CHAR, 'each box in view')
  }
})

test('a draw costs the same on a line ten times longer (best of several runs, up to three rounds)', async () => {
  const time = ({ draw, line }: ReturnType<typeof setup>) => {
    let best = Infinity
    for (let run = 0; run < 7; run++) {
      const started = performance.now()
      for (let k = 0; k < 200; k++) draw(line.length - VIEW - (k % 7) * 10)
      best = Math.min(best, performance.now() - started)
    }
    return best
  }
  const shorter = setup(60_000)
  const longer = setup(600_000)
  // The two lines compared within one round, as `timedRounds` holds a bound: a further round, after
  // a pause, only while the round before missed it, so one loaded moment of a busy machine fails
  // nothing. By the wall clock: the bound of 30 ms is two ticks of the thread's time on Windows.
  const holds = (short: number, long: number) => long < Math.max(short * 3, 30) && long < 150
  const report: string[] = []
  let held = false
  for (let round = 0; round < TIMED_ROUNDS && !held; round++) {
    if (round > 0) await new Promise((resolve) => setTimeout(resolve, ROUND_PAUSE_MS))
    const short = time(shorter)
    const long = time(longer)
    held = holds(short, long)
    report.push(`${long.toFixed(1)} ms at 600 KB, ${short.toFixed(1)} ms at 60 KB`)
  }
  assert.ok(held, `200 draws, each round: ${report.join('; ')}`)
})

test('the boxes laid out per draw are capped', () => {
  const many: RangeSource = () => Array.from({ length: MAX_RANGE_BOXES + 50 }, (_, k) => ({ from: { line: 0, col: k }, to: { line: 0, col: k + 1 }, kind: 'find' }))
  const boxes = rangeBoxes([many], { first: 0, last: 0, lineLength: () => 10_000, columns: () => ({ from: 0, to: 10_000 }), x: (_, col) => col * CHAR })
  assert.equal(boxes.length, MAX_RANGE_BOXES)
})

test('a range is cut to the columns in view, and one outside them draws nothing', () => {
  const source: RangeSource = () => [
    { from: { line: 0, col: 10 }, to: { line: 0, col: 30 }, kind: 'a' },
    { from: { line: 0, col: 40 }, to: { line: 0, col: 45 }, kind: 'b' },
    { from: { line: 0, col: 2 }, to: { line: 0, col: 5 }, kind: 'c' }
  ]
  const boxes = rangeBoxes([source], { first: 0, last: 0, lineLength: () => 100, columns: () => ({ from: 20, to: 35 }), x: (_, col) => col * CHAR })
  assert.deepEqual(boxes, [{ kind: 'a', line: 0, x: 20 * CHAR, width: 10 * CHAR }])
})
