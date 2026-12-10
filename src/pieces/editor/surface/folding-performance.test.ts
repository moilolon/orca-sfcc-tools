// Scrolling a 3,000-line template with ranges folded, as the surface draws it on every scroll event:
// the rows in view and their lines, the gutter, the signs, the ranges and the selection, in the
// stand-in document (testing.ts). Phase 7.1's bound is a scroll that drops no frame (16.7 ms, S9
// measured inside Orca's frame): the draw itself is held to half of it at the median and to a
// whole frame for 95 draws in 100, leaving the rest to the browser's paint. Held by the best of up
// to three rounds, a further round only while a bound is missed, so a loaded machine fails nothing.
import { assert, test } from 'orca/testing'
import { installSurfaceDom, LINE, surfaceOf } from './testing'

/** An invented template of `count` lines: elements, ISML tags, expressions and a script block. */
function template(count: number): string {
  const block = [
    '<div class="row">',
    '    <isif condition="${pdict.items.length > 0}">',
    '        <isloop items="${pdict.items}" var="item">',
    '            <span class="price">${item.price.decimalValue.toFixed(2)}</span>',
    '        </isloop>',
    '    </isif>',
    '    <isscript>',
    '        var total = {',
    "            net: require('dw/util/StringUtils').formatMoney(basket.totalNetPrice),",
    '            gross: basket.totalGrossPrice',
    '        };',
    '    </isscript>',
    '</div>'
  ]
  const out: string[] = []
  while (out.length < count) out.push(...block)
  return out.slice(0, count).join('\n')
}

const MEDIAN_MS = 8
const P95_MS = 16.7
const ROUNDS = 3

type Stats = { median: number; p95: number }

function stats(samples: number[]): Stats {
  const sorted = [...samples].sort((a, b) => a - b)
  return { median: sorted[Math.floor(sorted.length / 2)], p95: sorted[Math.floor(sorted.length * 0.95)] }
}

test('scrolling a 3,000-line template with ranges folded keeps each draw inside phase 7.1’s frame (best of up to three rounds)', () => {
  const dom = installSurfaceDom()
  const surface = surfaceOf(template(3_000), 'isml')
  try {
    const { view, part } = surface
    // Two ranges in three folded, nested ones among them, and a find match on every line drawn.
    let folded = 0
    view.folds.ranges.forEach((range, index) => {
      if (index % 3 !== 1 && view.fold(range.start)) folded++
    })
    view.setRangeSource('find', (first, last) => {
      const marks = []
      for (let line = first; line <= last; line++) marks.push({ from: { line, col: 4 }, to: { line, col: 8 }, kind: 'find' })
      return marks
    })
    view.render()
    assert.ok(folded > 300, `${folded} ranges folded`)
    const rows = view.folds.rowCount
    assert.ok(rows < 2_000, `${rows} rows`)
    const scroller = part('ed-scroller')
    let best: Stats | null = null
    for (let round = 0; round < ROUNDS && (!best || best.median >= MEDIAN_MS || best.p95 >= P95_MS); round++) {
      const samples: number[] = []
      // A wheel's steps down the whole text and back up.
      for (let row = 0; row < rows; row += 3) {
        scroller.scrollTop = row * LINE
        const started = performance.now()
        view.render()
        samples.push(performance.now() - started)
      }
      for (let row = rows; row > 0; row -= 7) {
        scroller.scrollTop = row * LINE
        const started = performance.now()
        view.render()
        samples.push(performance.now() - started)
      }
      const round_ = stats(samples)
      if (!best || round_.median < best.median) best = round_
    }
    const report = JSON.stringify(best)
    assert.ok(best && best.median < MEDIAN_MS && best.p95 < P95_MS, report)
    console.log(`scrolling 3,000 lines with ${folded} ranges folded, ms per draw: ${report}`)
  } finally {
    surface.view.readFolds()
    dom.restore()
  }
})
