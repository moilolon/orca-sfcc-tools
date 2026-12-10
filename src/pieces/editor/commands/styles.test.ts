// The tints and frames drawn behind the text, held where they are really drawn together: the text
// is read over the background, the halted line's tint, the selection's and a range's, the layers
// the surface stacks (../surface/view.ts), and every syntax colour of both schemes keeps 3:1 over
// each stack that can occur; each frame keeps 3:1 against what can lie behind it.
//
// The colours measured are the editor's own and its fallbacks: Monaco's backgrounds the syntax
// colours were taken with (spike S12) and `--orca-primary`'s fallback for the selection. Orca's
// own `--orca-background`, `--orca-foreground` and `--orca-primary` follow its theme and cannot be
// measured from the frame: how the fills look with them is left to the live check, in both schemes.
import { assert, test } from 'orca/testing'
import { STYLES, SYNTAX_COLOURS } from '../styles'
import { COMMAND_STYLES } from './styles'
import { installSurfaceDom, surfaceOf } from '../surface/testing'

/** The editor backgrounds the syntax colours were taken with (Monaco's `vs` and `vs-dark`). */
const BACKGROUNDS = { light: '#ffffff', dark: '#1e1e1e' } as const
/** The selection's colour when Orca gives none: `--orca-primary`'s fallback in ../styles.ts. */
const PRIMARY_FALLBACK = '#0969da'
/** The least contrast a syntax colour keeps over a stack, and a frame against what is behind it (WCAG's for large text and UI parts). */
const MIN_CONTRAST = 3

type Scheme = 'light' | 'dark'
type Rgb = [number, number, number]
const SCHEMES: readonly Scheme[] = ['light', 'dark']

const hex = (text: string): Rgb => {
  const match = /#([0-9a-f]{6})/i.exec(text)
  if (!match) throw new Error(`no colour in ${text}`)
  return [0, 2, 4].map((i) => parseInt(match[1].slice(i, i + 2), 16)) as Rgb
}
const channel = (c: number): number => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const luminance = ([r, g, b]: Rgb): number => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
const contrast = (a: Rgb, b: Rgb): number => {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** A variable's value in a stylesheet's block for the scheme (`:root` light, `html.dark` dark). */
function variable(sheet: string, scheme: Scheme, name: string): string {
  const blocks = [...sheet.matchAll(new RegExp(`${scheme === 'light' ? ':root' : 'html\\.dark'} \\{([^}]*)\\}`, 'g'))]
  for (const block of blocks) {
    const value = new RegExp(`${name}:\\s*([^;]+);`).exec(block[1])
    if (value) return value[1].trim()
  }
  throw new Error(`${name} in the ${scheme} block`)
}

/** A rule's declarations. */
function rule(sheet: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\n|\\})\\s*${escaped} \\{([^}]*)\\}`).exec(sheet)
  assert.ok(match, `the rule ${selector}`)
  return match[1]
}

/** A tint: a colour and how much of it is laid over what is behind. */
type Tint = { colour: Rgb; alpha: number }

/** An rgba() fill. */
function rgba(fill: string): Tint {
  const match = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(fill)
  assert.ok(match, `an rgba fill: ${fill}`)
  return { colour: [Number(match[1]), Number(match[2]), Number(match[3])], alpha: Number(match[4]) }
}

/** A `color-mix(in srgb, <colour> <percentage>, transparent)` fill, its variables read from the scheme's block. */
function mixed(declarations: string, scheme: Scheme, colourOf: (name: string) => string): Tint {
  const match = /background:\s*color-mix\(in srgb, (var\((--[\w-]+)(?:, (#[0-9a-f]{6}))?\)|#[0-9a-f]{6}) (var\((--[\w-]+)\)|[\d.]+%), transparent\)/i.exec(declarations)
  assert.ok(match, `a color-mix fill in ${declarations}`)
  const colour = match[2] ? (match[3] ?? colourOf(match[2])) : match[1]
  const percentage = match[5] ? variable(STYLES, scheme, match[5]) : match[4]
  return { colour: hex(colour), alpha: parseFloat(percentage) / 100 }
}

/** A frame's colour against what lies behind it keeps `MIN_CONTRAST`. */
function checkFrame(frame: Rgb, behind: Rgb, what: string): void {
  const ratio = contrast(frame, behind)
  assert.ok(ratio >= MIN_CONTRAST, `${what}: ${ratio.toFixed(2)}`)
}

const over = (tint: Tint, behind: Rgb): Rgb => tint.colour.map((c, k) => c * tint.alpha + behind[k] * (1 - tint.alpha)) as Rgb
const stack = (background: Rgb, tints: readonly Tint[]): Rgb => tints.reduce((behind, tint) => over(tint, behind), background)

/** Every tint the surface draws behind the text, per scheme, as the stylesheets give them. */
function tints(scheme: Scheme) {
  const editor = (name: string) => variable(STYLES, scheme, name)
  return {
    stopped: mixed(rule(STYLES, '.ed-highlight-line'), scheme, editor),
    caller: mixed(rule(STYLES, '.ed-highlight-caller'), scheme, editor),
    selection: mixed(rule(STYLES, '.ed-selection > div'), scheme, () => PRIMARY_FALLBACK),
    focusedSelection: mixed(rule(STYLES, '.ed-focused .ed-selection > div'), scheme, () => PRIMARY_FALLBACK),
    find: rgba(variable(COMMAND_STYLES, scheme, '--ed-find')),
    occurrence: rgba(variable(COMMAND_STYLES, scheme, '--ed-occurrence'))
  }
}

/**
 * Every stack of tints that can lie behind a letter: a line's (none, halted, a caller's), then the
 * selection's (unfocused or focused) or one range's (a find match or an occurrence), never both,
 * as the view draws a range the selection covers as its frame alone.
 */
function stacks(scheme: Scheme): { name: string; tints: Tint[] }[] {
  const t = tints(scheme)
  const out: { name: string; tints: Tint[] }[] = []
  for (const [line, lineTint] of [['no line', null], ['halted line', t.stopped], ['caller line', t.caller]] as const) {
    for (const [top, topTint] of [
      ['nothing', null],
      ['selection', t.selection],
      ['focused selection', t.focusedSelection],
      ['find match', t.find],
      ['occurrence', t.occurrence]
    ] as const) {
      out.push({ name: `${line} + ${top}`, tints: [lineTint, topTint].filter((each): each is Tint => each !== null) })
    }
  }
  return out
}

test('every syntax colour of both schemes keeps 3:1 over every stack of tints that can be drawn together', () => {
  for (const scheme of SCHEMES) {
    const background = hex(BACKGROUNDS[scheme])
    for (const each of stacks(scheme)) {
      const behind = stack(background, each.tints)
      for (const [cls, colour] of Object.entries(SYNTAX_COLOURS[scheme])) {
        const ratio = contrast(hex(colour), behind)
        assert.ok(ratio >= MIN_CONTRAST, `${scheme} ${cls} ${colour} over ${each.name}: ${ratio.toFixed(2)}`)
      }
    }
  }
})

test('no tint is laid over another but the halted line’s: brackets and tags are frames, a range the selection covers is its frame alone', () => {
  for (const selector of ['.ed-range-bracket, .ed-range-tag', '.ed-range-selected', '.ed-range-find-current']) assert.match(rule(COMMAND_STYLES, selector), /background:\s*none/, selector)
  // The rule for a covered range comes after every kind's, so its `background: none` wins.
  const last = Math.max(...['.ed-range-find {', '.ed-range-occurrence {', '.ed-range-bracket, .ed-range-tag {'].map((each) => COMMAND_STYLES.indexOf(each)))
  assert.ok(COMMAND_STYLES.indexOf('.ed-range-selected {') > last)
  assert.ok(!/\.ed-ranges \{[^}]*z-index/.test(COMMAND_STYLES), 'no z-index lifts the ranges over the text')
  // The view: a find match half in the selection is split there, its covered part marked.
  const dom = installSurfaceDom()
  const { view, model, part } = surfaceOf('let total = total + 1;')
  try {
    view.setRangeSource('find', () => [{ from: { line: 0, col: 4 }, to: { line: 0, col: 9 }, kind: 'find' }])
    model.setSelection({ line: 0, col: 6 }, { line: 0, col: 15 })
    view.render()
    const drawn = [...part('ed-ranges').innerHTML.matchAll(/class="([^"]+)" style="transform:translate\((\d+)px,0px\);width:(\d+)px"/g)].map((m) => `${m[1]}@${m[2]}+${m[3]}`)
    assert.deepEqual(drawn, ['ed-range ed-range-find@32+16', 'ed-range ed-range-find ed-range-selected@48+24'])
  } finally {
    view.readFolds()
    dom.restore()
  }
})

test('every frame keeps 3:1 against what can lie behind it: the current match, find’s matches, brackets and tags, a covered occurrence', () => {
  assert.match(rule(COMMAND_STYLES, '.ed-range-find-current'), /border:\s*2px solid var\(--ed-find-border\)/)
  // The other matches have no frame, so the current one is told at a glance; but on the halted
  // line or a caller's, and where the selection covers them, where each has one.
  assert.ok(!/border/.test(rule(COMMAND_STYLES, '.ed-range-find')), 'no frame on the other matches')
  assert.match(rule(COMMAND_STYLES, '.ed-range-find.ed-range-highlighted, .ed-range-find.ed-range-selected'), /border:\s*1px solid var\(--ed-find-border\)/)
  assert.match(rule(COMMAND_STYLES, '.ed-range-bracket, .ed-range-tag'), /border:\s*1px solid var\(--ed-bracket-border\)/)
  assert.match(rule(COMMAND_STYLES, '.ed-range-occurrence.ed-range-selected'), /border:\s*1px solid var\(--ed-occurrence-border\)/)
  for (const scheme of SCHEMES) {
    const background = hex(BACKGROUNDS[scheme])
    const t = tints(scheme)
    const find = hex(variable(COMMAND_STYLES, scheme, '--ed-find-border'))
    const bracket = hex(variable(COMMAND_STYLES, scheme, '--ed-bracket-border'))
    const occurrence = hex(variable(COMMAND_STYLES, scheme, '--ed-occurrence-border'))
    for (const [line, lineTints] of [
      ['no line', []],
      ['halted line', [t.stopped]],
      ['caller line', [t.caller]]
    ] as const) {
      const lineBehind = stack(background, lineTints)
      const selections = [stack(lineBehind, [t.selection]), stack(lineBehind, [t.focusedSelection])]
      const check = (frame: Rgb, behind: Rgb, what: string) => checkFrame(frame, behind, `${scheme} ${what} on the ${line}`)
      // Find's frames (the current match always lies on the selection) against the background, the
      // selection (focused or not) and, for the current one, the other matches' tint beside it.
      check(find, lineBehind, 'find’s frame on the background')
      for (const selection of selections) check(find, selection, 'find’s frame on the selection')
      check(find, stack(lineBehind, [t.find]), 'the current match’s frame against the other matches’ tint')
      // A match on the halted line is seen by its frame, whatever its tint leaves.
      for (const behind of [lineBehind, ...selections]) check(bracket, behind, 'a bracket’s or tag’s frame')
      check(bracket, stack(lineBehind, [t.find]), 'a bracket’s frame on a find match')
      check(bracket, stack(lineBehind, [t.occurrence]), 'a tag’s frame on its occurrence')
      for (const selection of selections) check(occurrence, selection, 'a covered occurrence’s frame')
    }
    // The halted line is seen by its frame, its tint being faint.
    checkFrame(hex(variable(STYLES, scheme, '--ed-stopped')), stack(background, [t.stopped]), `${scheme} the halted line’s frame`)
  }
})

test('a find match on the halted line or a caller’s is marked there, and only there, for its frame', () => {
  const dom = installSurfaceDom()
  const { view, part } = surfaceOf('let a = total;\nlet b = total;')
  try {
    view.setRangeSource('find', () => [0, 1].map((line) => ({ from: { line, col: 8 }, to: { line, col: 13 }, kind: 'find' })))
    const classes = () => [...part('ed-ranges').innerHTML.matchAll(/class="([^"]+)"/g)].map((m) => m[1])
    view.render()
    assert.deepEqual(classes(), ['ed-range ed-range-find', 'ed-range ed-range-find'])
    for (const kind of ['stopped', 'caller']) {
      view.setLineHighlight({ line: 1, kind, label: 'f' })
      view.render()
      assert.deepEqual(classes(), ['ed-range ed-range-find', 'ed-range ed-range-find ed-range-highlighted'], kind)
    }
    view.setLineHighlight(null)
    view.render()
    assert.deepEqual(classes(), ['ed-range ed-range-find', 'ed-range ed-range-find'])
  } finally {
    view.readFolds()
    dom.restore()
  }
})

test('a range is drawn on whole pixels, its parts split at the selection sharing their edges', () => {
  const dom = installSurfaceDom()
  const { view, model, part, root } = surfaceOf('const amount = basket.total + basket.tax;')
  try {
    // A character 7.3 pixels wide: every column falls between two pixels.
    const probe = root.find('ed-probe')
    assert.ok(probe)
    probe.rect = { left: 0, top: 0, width: 730, height: 20, right: 730, bottom: 20 }
    view.redrawAll()
    assert.equal(view.charWidth, 7.3)
    view.setRangeSource('find', () => [
      { from: { line: 0, col: 15 }, to: { line: 0, col: 21 }, kind: 'find' },
      { from: { line: 0, col: 30 }, to: { line: 0, col: 36 }, kind: 'find-current' }
    ])
    model.setSelection({ line: 0, col: 17 }, { line: 0, col: 36 })
    view.render()
    const boxes = [...part('ed-ranges').innerHTML.matchAll(/translate\(([\d.-]+)px,[\d.-]+px\);width:([\d.-]+)px/g)].map((m) => [Number(m[1]), Number(m[2])])
    assert.equal(boxes.length, 3, 'the match split in two, and the current one')
    for (const [left, width] of boxes) assert.ok(Number.isInteger(left) && Number.isInteger(width), `${left}+${width} on whole pixels`)
    // The two parts of the split match meet with no gap and no overlap.
    assert.equal(boxes[0][0] + boxes[0][1], boxes[1][0])
    assert.equal(boxes[0][0], Math.round(15 * 7.3))
    assert.equal(boxes[1][0] + boxes[1][1], Math.round(21 * 7.3))
  } finally {
    view.readFolds()
    dom.restore()
  }
})
