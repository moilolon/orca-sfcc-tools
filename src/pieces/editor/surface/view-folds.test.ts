// Folding in the real surface, drawn into a stand-in document (testing.ts): every place that turns a
// line into a row on screen knows the folded ranges (the gutter's numbers, fold marks and breakpoint
// marks, the lines kept in the DOM, the underlines, the range layer, the halted line, the caret and
// the selection, `boxAt()`, `posAtPoint()`, scrolling), a range unfolds by itself when the caret
// lands in it or the text changes in it, and the gutter's mark and the folded line's sign fold and
// unfold it.
import { assert, test } from 'orca/testing'
import { format } from '../../../core/i18n'
import { messages } from '../i18n'
import type { RangeMark } from './ranges'
import { MAX_FOLDING_CHARACTERS } from './folding'
import { CHAR, drawnTarget, gutterRows, installSurfaceDom, LINE, placed, surfaceOf, TEXT_LEFT } from './testing'
import { FOLD_DELAY_MS } from './view'

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const TEXT = [
  'function f() {', // 0: opens 0-3
  '    var a = 1;',
  '    var b = 2;',
  '    return a + b;',
  '}', // 4
  'f();', // 5
  'var o = {', // 6: opens 6-8
  '    k: 1,',
  '    j: 2',
  '};', // 9
  'o.k;' // 10
].join('\n')

/** A surface of TEXT, its lines 2 to 4 (1-based) folded; `run` gets it, and the stand-in document is taken away after. */
function withFolded(run: (surface: ReturnType<typeof surfaceOf> & { flush(): void; frames: { queued: unknown[] } }) => void, text = TEXT, fold = true): void {
  const dom = installSurfaceDom()
  const surface = surfaceOf(text)
  try {
    if (fold) assert.equal(surface.view.fold(0), true)
    const flush = () => {
      dom.frames.flush()
      surface.view.render()
    }
    flush()
    run({ ...surface, flush, frames: dom.frames })
  } finally {
    // Reading the ranges now calls off the read a change scheduled.
    surface.view.readFolds()
    dom.restore()
  }
}

/** The lines the text layer holds, in order, as their text. */
const drawnLines = (part: (name: string) => { childNodes: { innerHTML: string }[] }) => part('ed-lines').childNodes.map((node) => node.innerHTML.replace(/<[^>]+>/g, ''))

test('the ranges are read from the text, and a folded range’s lines take no row: the text, the gutter and its marks', () => {
  withFolded(({ view, part, flush }) => {
    assert.deepEqual(view.folds.ranges, [
      { start: 0, end: 3 },
      { start: 6, end: 8 }
    ])
    view.setLineMarks(
      new Map([
        [2, { kinds: ['bp'], title: 'Breakpoint' }],
        [5, { kinds: ['bp'], title: 'Breakpoint' }]
      ])
    )
    view.setFoldWords((key, vars) => format(messages.es[key], vars))
    flush()
    const rows = gutterRows(part('ed-gutter-lines').innerHTML)
    assert.deepEqual(
      rows.map((row) => row.number),
      [1, 5, 6, 7, 8, 9, 10, 11]
    )
    assert.deepEqual(
      rows.map((row) => row.fold),
      ['ed-fold-closed', null, null, 'ed-fold-open', null, null, null, null]
    )
    assert.deepEqual(
      rows.map((row) => row.title),
      ['Desplegar', null, null, 'Plegar', null, null, null, null]
    )
    // The breakpoint of a folded line has no row; the one after the fold is on its own line's row.
    assert.deepEqual(
      rows.map((row) => row.mark),
      ['', '', 'ed-mark-bp', '', '', '', '', '']
    )
    assert.deepEqual(drawnLines(part), ['function f() {', '}', 'f();', 'var o = {', '    k: 1,', '    j: 2', '};', 'o.k;'])
    // The sign after the folded line: past its end, on its row, saying how many lines it hides.
    const [sign] = placed(part('ed-folds').innerHTML)
    assert.equal(sign.x, Math.round(14 * CHAR + CHAR * 0.6))
    assert.equal(sign.y, 0)
    assert.match(sign.html, /title="3 líneas plegadas: haz clic para desplegar"/)
    assert.match(sign.html, /data-line="0"/)
  })
})

test('the sign says one line in the singular, in both languages', () => {
  withFolded(
    ({ view, part, flush }) => {
      assert.equal(view.fold(0), true)
      for (const [locale, words] of [
        ['en', '1 line folded: click to unfold'],
        ['es', '1 línea plegada: haz clic para desplegar']
      ] as const) {
        view.setFoldWords((key, vars) => format(messages[locale][key], vars))
        flush()
        assert.match(placed(part('ed-folds').innerHTML)[0].html, new RegExp(`title="${words}"`))
      }
    },
    'var o = {\n    k: 1\n};',
    false
  )
})

test('the underlines, the ranges, the halted line, the caret and the selection are drawn on their line’s row', () => {
  withFolded(({ view, model, part, flush }) => {
    // Line 6 (1-based) is on the third row.
    const row5 = 2 * LINE
    view.setUnderlines([
      { from: { line: 2, col: 4 }, to: { line: 2, col: 7 }, tone: 'warning' },
      { from: { line: 5, col: 0 }, to: { line: 5, col: 1 }, tone: 'error' }
    ])
    const asked: [number, number][] = []
    const source = (first: number, last: number): RangeMark[] => {
      asked.push([first, last])
      return [
        { from: { line: 2, col: 4 }, to: { line: 2, col: 7 }, kind: 'find' },
        { from: { line: 7, col: 4 }, to: { line: 7, col: 5 }, kind: 'find' }
      ].filter((range) => range.from.line >= first && range.from.line <= last)
    }
    view.setRangeSource('find', source)
    view.setLineHighlight({ line: 5, kind: 'stopped', label: 'f' })
    model.setSelection({ line: 0, col: 3 }, { line: 5, col: 2 })
    flush()
    assert.deepEqual(
      placed(part('ed-underlines').innerHTML).map((each) => each.y),
      [row5],
      'the underline of a folded line is not drawn; the other is on its row'
    )
    assert.deepEqual(
      placed(part('ed-ranges').innerHTML).map((each) => each.y),
      [4 * LINE],
      'line 8 (1-based) is on the fifth row'
    )
    assert.ok(
      asked.every(([first, last]) => last < 1 || first > 3),
      `a source is never asked for the folded lines: ${JSON.stringify(asked)}`
    )
    assert.deepEqual(
      placed(part('ed-highlight').innerHTML).map((each) => each.y),
      [row5]
    )
    assert.deepEqual(
      placed(part('ed-selection').innerHTML).map((each) => each.y),
      [0, LINE, row5],
      'the selection on the fold’s line, the line after it and its last line; none on the folded ones'
    )
    assert.equal(part('ed-caret').style.transform, `translate(${2 * CHAR}px,${row5}px)`)
    assert.equal(model.selectedText().split('\n').length, 6, 'the folded lines are still selected')
  })
})

test('boxAt() and posAtPoint() go through rows: a pop-up sits on its line, the pointer reads the line drawn', () => {
  withFolded(({ view }) => {
    assert.deepEqual(view.boxAt({ line: 5, col: 2 }), { x: TEXT_LEFT + 2 * CHAR, y: 2 * LINE, height: LINE })
    assert.deepEqual(view.boxAt({ line: 9, col: 0 }), { x: TEXT_LEFT, y: 6 * LINE, height: LINE })
    assert.deepEqual(view.posAtPoint(TEXT_LEFT + 2 * CHAR + 1, 2 * LINE + 5), { line: 5, col: 2 })
    assert.deepEqual(view.posAtPoint(TEXT_LEFT + 1, LINE + 5), { line: 4, col: 0 }, 'the row after the fold is its closing line')
    assert.equal(view.posAtPoint(TEXT_LEFT + 1, 8 * LINE + 5), null, 'past the last row')
  })
})

test('a caret landing in a folded range unfolds it: a find’s match, a go to line, a definition, an undo', () => {
  withFolded(({ view, model, flush }) => {
    // A find's next match, or a definition in the file: the selection set inside.
    model.setSelection({ line: 2, col: 4 }, { line: 2, col: 7 })
    assert.equal(view.folds.isFolded(0), false)
    // A go to line, or a halt revealed: the line comes back and is scrolled to by its row.
    view.fold(0)
    assert.deepEqual(model.selection.head, { line: 0, col: 14 }, 'folding a range the caret was in puts it on the range’s first line')
    view.revealLine(3)
    assert.equal(view.folds.isFolded(0), false)
    assert.deepEqual(model.selection.head, { line: 2, col: 0 })
    // An undo that lands in a folded range.
    model.setSelection({ line: 2, col: 14 })
    model.type('!')
    model.setSelection({ line: 10, col: 0 })
    view.readFolds()
    view.fold(0)
    flush()
    assert.equal(model.undo(), true)
    assert.equal(view.folds.isFolded(0), false)
  })
})

test('an edit in a folded range unfolds it, an outside write included; one on its first line or elsewhere does not', () => {
  withFolded(({ view, model }) => {
    // Typing at the end of the fold's line, which is shown.
    model.setSelection({ line: 0, col: 14 })
    model.type(' ')
    assert.equal(view.folds.isFolded(0), true)
    // An outside write elsewhere moves nothing folded; one in the folded lines unfolds them.
    model.replaceAll(model.text().replace('o.k;', 'o.j;'))
    assert.equal(view.folds.isFolded(0), true)
    model.replaceAll(model.text().replace('var b = 2;', 'var b = 3;'))
    assert.equal(view.folds.isFolded(0), false)
    // Lines added before a folded range move it with them.
    view.readFolds()
    view.fold(6)
    model.setSelection({ line: 5, col: 4 })
    model.paste('\ng();')
    assert.equal(view.folds.isFolded(7), true)
    assert.equal(view.folds.rowOf(8), view.folds.rowOf(7))
  })
})

test('the gutter’s mark folds and unfolds; the sign unfolds; a breakpoint click after a fold names its own line', () => {
  withFolded(
    ({ view, part, flush }) => {
      const gutter = part('ed-gutter')
      // A click on the mark of the first row.
      gutter.dispatch('mousedown', { target: drawnTarget('ed-fold ed-fold-open'), clientY: 5 })
      assert.equal(view.folds.isFolded(0), true)
      flush()
      // The mark of line 7 (1-based), now on the fourth row.
      gutter.dispatch('mousedown', { target: drawnTarget('ed-fold ed-fold-open'), clientY: 3 * LINE + 5 })
      assert.equal(view.folds.isFolded(6), true)
      flush()
      // A breakpoint's click on the row after both folds: line 10 (1-based), the fifth row.
      const clicked: number[] = []
      view.onMarkClick = (line) => clicked.push(line)
      gutter.dispatch('mousedown', { target: drawnTarget('ed-mark'), clientY: 4 * LINE + 5 })
      assert.deepEqual(clicked, [9])
      // The sign after the first folded line unfolds it.
      part('ed-text').dispatch('mousedown', { target: drawnTarget('ed-fold-sign', { 'data-line': '0' }), clientX: TEXT_LEFT + 120, clientY: 5 })
      assert.equal(view.folds.isFolded(0), false)
      assert.equal(view.folds.isFolded(6), true)
      gutter.dispatch('mousedown', { target: drawnTarget('ed-fold ed-fold-closed'), clientY: 6 * LINE + 5 })
      assert.equal(view.folds.isFolded(6), false)
    },
    TEXT,
    false
  )
})

test('scrolling goes by rows: the lines kept in the DOM are those of the rows in view, and the caret is revealed at its row', () => {
  const dom = installSurfaceDom()
  const lines: string[] = []
  for (let i = 0; lines.length < 3_000; i++) lines.push(`function f${i}() {`, '    var a = 1;', '    var b = 2;', '    return a + b;', '}')
  const surface = surfaceOf(lines.join('\n'))
  try {
    const { view, part, model } = surface
    // Every function folded: 600 rows of two lines each.
    for (let line = 0; line < 3_000; line += 5) view.fold(line)
    view.render()
    assert.equal(view.folds.rowCount, 1_200)
    assert.match(part('ed-inner').style.height, new RegExp(`^${(1_200 + 3) * LINE}px$`))
    const scroller = part('ed-scroller')
    scroller.scrollTop = 600 * LINE
    view.render()
    const drawn = drawnLines(part)
    // The rows in view and the overscan around them, each the fold's line or its closing line.
    assert.ok(drawn.length <= 20 + 2 * 30 + 2, `${drawn.length} lines in the DOM`)
    assert.ok(drawn.every((text) => /^function f\d+\(\) \{$/.test(text) || text === '}'))
    assert.equal(part('ed-lines').style.transform, `translateY(${(600 - 30) * LINE}px)`)
    const rows = gutterRows(part('ed-gutter-lines').innerHTML)
    assert.equal(rows[30].number, 300 * 5 + 1, 'the row in view’s line number')
    // The caret put on a line far down is scrolled to by its row.
    model.setSelection({ line: 2_995, col: 0 })
    view.revealCaret()
    assert.equal(view.folds.rowOf(2_995), 1_198, 'the last function’s line, the row before the last')
    assert.equal(scroller.scrollTop, 1_198 * LINE + LINE - 400, 'its row at the bottom of the view')
  } finally {
    surface.view.readFolds()
    dom.restore()
  }
})

test('a reveal into a folded range scrolls to the line once the scroller has grown: go to line, a find, a halt', () => {
  const dom = installSurfaceDom()
  const body: string[] = []
  for (let i = 0; i < 400; i++) body.push(`    var v${i} = ${i};`)
  // Lines 1 to 400 folded under line 0: two rows, a scroller of 400 pixels holds them all.
  const surface = surfaceOf(['function f() {', ...body, '}'].join('\n'))
  try {
    const { view, model, part } = surface
    const scroller = part('ed-scroller')
    const reveal = (go: () => void) => {
      view.fold(0)
      view.render()
      scroller.scrollTop = 0
      assert.equal(scroller.scrollTop, 0)
      go()
      dom.frames.flush()
      assert.equal(view.folds.isFolded(0), false, 'the range unfolds')
    }
    // Go to line 351 (1-based), as the bar's go to line, an open at a line and a halt do.
    reveal(() => view.revealLine(351))
    assert.equal(scroller.scrollTop, 350 * LINE - 400 / 2, 'the line in the middle of the view')
    // A find's match, a definition in the file: the caret set, then revealed in the middle.
    reveal(() => {
      model.setSelection({ line: 300, col: 4 })
      view.revealCaret(true)
    })
    assert.equal(scroller.scrollTop, 300 * LINE - 400 / 2)
    // A caret moved there and revealed at the bottom edge.
    reveal(() => {
      model.setSelection({ line: 200, col: 0 })
      view.revealCaret()
    })
    assert.equal(scroller.scrollTop, 200 * LINE + LINE - 400)
    // The halted line set in the range, then revealed as debug/attach.ts does.
    reveal(() => {
      view.setLineHighlight({ line: 120, kind: 'stopped', label: 'f' })
      view.revealLine(121)
    })
    assert.equal(scroller.scrollTop, 120 * LINE - 400 / 2)
  } finally {
    surface.view.readFolds()
    dom.restore()
  }
})

test('the ranges are read again once typing pauses and the frame is idle; a change meanwhile calls the read off', async () => {
  const dom = installSurfaceDom()
  const surface = surfaceOf(TEXT)
  try {
    const { view, model } = surface
    model.setSelection({ line: 10, col: 4 })
    model.type('\nif (o) {\n    o.j;\n    o.k;\n}')
    assert.equal(view.folds.ranges.length, 2, 'nothing read on the change')
    await wait(FOLD_DELAY_MS + 50)
    assert.equal(view.folds.ranges.length, 2, 'typing paused: the read waits for the frame to be idle')
    assert.equal(dom.idle.queued.size, 1)
    // A change before the frame is idle calls the read off and waits for the next pause.
    model.type(' ')
    assert.equal(dom.idle.queued.size, 0, 'called off')
    await wait(FOLD_DELAY_MS + 50)
    dom.idle.flush()
    assert.deepEqual(view.folds.ranges.at(-1), { start: 11, end: 13 }, 'the block typed folds')
  } finally {
    surface.view.readFolds()
    dom.restore()
  }
})

test('past the bound nothing is read: the ranges read before stay and follow the text; ranges read again unchanged draw nothing', () => {
  withFolded(({ view, model, flush, frames }) => {
    const before = view.folds.ranges
    // Ranges read again as they were: no draw is asked.
    flush()
    view.readFolds()
    assert.equal(frames.queued.length, 0, 'no draw asked')
    // A text grown past the bound below the folded function, with a block of its own in it.
    model.setSelection({ line: 10, col: 4 })
    model.type(`\nif (o) {\n${'    o.k = o.j + 1;\n'.repeat(Math.ceil(MAX_FOLDING_CHARACTERS / 19))}}`)
    view.readFolds()
    assert.deepEqual(view.folds.ranges, before, 'the ranges read before, the new block not read')
    assert.equal(view.folds.isFolded(0), true, 'the folded function stays folded')
    // A line written above the object's range moves it; the function's, above, stays as it is.
    model.setSelection({ line: 5, col: 4 })
    model.type('\n')
    view.readFolds()
    assert.deepEqual(view.folds.ranges, [
      { start: 0, end: 3 },
      { start: 7, end: 9 }
    ])
    assert.equal(view.folds.isFolded(0), true)
  })
})

test('folding moves a caret or a selection’s end out of the lines it hides, and only that: no text, no history step', () => {
  withFolded(({ view, model }) => {
    view.unfold(0)
    model.setSelection({ line: 5, col: 2 }, { line: 2, col: 3 })
    const before = { text: model.text(), steps: model.history.done.length, version: model.buffer.version }
    view.fold(0)
    assert.deepEqual(model.selection.anchor, { line: 5, col: 2 }, 'the end in view stays')
    assert.deepEqual(model.selection.head, { line: 0, col: TEXT.split('\n')[0].length }, 'the hidden end goes to the end of the fold’s line')
    assert.equal(model.text(), before.text)
    assert.equal(model.history.done.length, before.steps, 'no undo step')
    assert.equal(model.buffer.version, before.version)
    // Unfolding, and the ranges read again, leave the selection where it is.
    const selection = model.selection
    view.unfold(0)
    view.readFolds()
    assert.equal(model.selection, selection)
  })
})
