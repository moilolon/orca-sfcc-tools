// Typing in a 3,000-line template, as the surface does it on every key with no DOM: the model's
// edit, the history, the incremental highlighting of the lines in view, and the whole text handed
// to the document sync. A key must leave most of a frame (16.7 ms) to the drawing: after a few keys
// to warm up, the median is held to 2 ms and 95 keys in 100 to 8 ms. A key is timed by the wall
// clock, being far below the tick of the thread's time on Windows, so another process that takes
// the core while a key runs lands on it: inside the whole suite (every file in parallel) on a busy
// machine, that was one key in twenty, in every round. So each key counts by its best of up to
// three rounds (`timedRounds`, a further round only while a bound is missed, after a pause), and
// the median and the 95th of those bests are held: other work lands on one key in one round, where
// a key the code makes slow is slow in every round. Each round opens the file afresh (a new model
// and highlighter, the same warm-up) and types the same keys, so every round makes the same calls
// in the same order and a cost that comes every so many calls lands on the same keys each time. The
// slowest key is printed, not held: it is a garbage collection landing on it, as long as the
// machine is busy, and S9 measured it inside Orca's frame.
import { assert, test } from 'orca/testing'
import { timedRounds } from '../../../core/test-support'
import { Highlighter } from '../highlight/highlighter'
import { LEXERS } from '../highlight/language'
import { EditorModel } from './model'

/** An invented template of `lines` lines: tags, ISML tags, expressions, a script block, comments. */
function template(lines: number): string {
  const block = [
    '<isif condition="${pdict.items.length > 0}">',
    '    <div class="row ${loopState.odd ? \'odd\' : \'even\'}" data-pid="${item.id}">',
    '        <isprint value="${Resource.msg(\'cart.item\', \'cart\', null)}" encoding="htmlcontent"/>',
    '        <!-- the price -->',
    '        <span class="price">${item.price.decimalValue.toFixed(2)}</span>',
    '    </div>',
    '<iselse/>',
    '    <isscript>',
    "        var total = require('dw/util/StringUtils').formatMoney(basket.totalGrossPrice);",
    '    </isscript>',
    '</isif>'
  ]
  const out: string[] = []
  while (out.length < lines) out.push(...block)
  return out.slice(0, lines).join('\n')
}

function stats(samples: number[]): { median: number; p95: number } {
  const sorted = [...samples].sort((a, b) => a - b)
  return { median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.floor(sorted.length * 0.95)] }
}

/** Types `keys` at a line, as the view does: edit, colour what is in view, hand the text to the sync. */
function typeAt(model: EditorModel, highlighter: Highlighter, line: number, keys: string): number[] {
  const viewLines = 60
  model.setSelection({ line, col: model.buffer.line(line).length })
  highlighter.ensure(Math.min(model.buffer.lineCount - 1, line + viewLines))
  const samples: number[] = []
  let sent = ''
  for (const key of keys) {
    const started = performance.now()
    model.type(key)
    const head = model.selection.head.line
    highlighter.ensure(Math.min(model.buffer.lineCount - 1, head + viewLines / 2))
    highlighter.tokens(head)
    sent = model.text()
    samples.push(performance.now() - started)
  }
  assert.ok(sent.length > 0)
  return samples
}

test('typing 200 keys in the middle and at the end of a 3,000-line template stays well inside a frame (best of up to three rounds)', async () => {
  const text = template(3_000)
  const keys = 'var subtotal = basket.getAdjustedMerchandizeTotalPrice(false); ${x} '.repeat(4).slice(0, 200)
  /** The file as opening it leaves it: the lexer and the buffer warmed, a few keys typed. */
  const open = () => {
    const model = new EditorModel(text)
    const highlighter = new Highlighter(model.buffer, LEXERS.isml)
    highlighter.ensure(model.buffer.lineCount - 1)
    typeAt(model, highlighter, 100, 'warm up '.repeat(3))
    return { model, highlighter }
  }
  // Each key's best time so far, by its place in `keys`, at each place typed in.
  const bestOf = { middle: [] as number[], end: [] as number[] }
  const keep = (into: number[], samples: number[]) => samples.forEach((ms, k) => (into[k] = Math.min(into[k] ?? Infinity, ms)))
  const worst = { middle: 0, end: 0 }
  // The last round's file, for the checks after the rounds.
  let opened = open()
  const { best, rounds, over } = await timedRounds({ middleMedian: 2, endMedian: 2, middleP95: 8, endP95: 8 }, (round) => {
    if (round > 1) opened = open()
    const { model, highlighter } = opened
    const typedMiddle = typeAt(model, highlighter, 1_500, keys)
    const typedEnd = typeAt(model, highlighter, model.buffer.lineCount - 2, keys)
    worst.middle = Math.max(worst.middle, ...typedMiddle)
    worst.end = Math.max(worst.end, ...typedEnd)
    keep(bestOf.middle, typedMiddle)
    keep(bestOf.end, typedEnd)
    const middle = stats(bestOf.middle)
    const end = stats(bestOf.end)
    return { middleMedian: middle.median, endMedian: end.median, middleP95: middle.p95, endP95: end.p95 }
  })
  const { model, highlighter } = opened
  // A quote that opens a value changes the state of the lines after it: only those in view are lexed.
  highlighter.lexed = 0
  model.setSelection({ line: 1_200, col: 0 })
  model.type('"')
  highlighter.ensure(1_260)
  assert.ok(highlighter.lexed <= 61, `${highlighter.lexed} lines lexed`)
  const report = `${JSON.stringify(best)}, slowest ${JSON.stringify(worst)} (best of ${rounds} round(s))`
  assert.deepEqual(over, [], report)
  console.log(`typing in 3,000 lines, ms per key: ${report}`)
  // Undo of everything typed restores the text exactly.
  while (model.undo()) {
    // all of it
  }
  assert.equal(model.text(), text)
})
