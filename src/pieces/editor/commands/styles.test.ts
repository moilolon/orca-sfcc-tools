// The ranges find draws: under the text, light enough that every syntax colour of both schemes
// stays readable over them, and the current match told apart by a border rather than a fill.
import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SYNTAX_COLOURS } from '../styles'
import { COMMAND_STYLES } from './styles'

/** The editor backgrounds the syntax colours were taken with (Monaco's `vs` and `vs-dark`). */
const BACKGROUNDS = { light: '#ffffff', dark: '#1e1e1e' } as const
/** The least contrast a syntax colour keeps over a match (WCAG's for large text and UI parts). */
const MIN_CONTRAST = 3

type Rgb = [number, number, number]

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

/** A variable's value in the scheme's block of the stylesheet (`:root` light, `html.dark` dark). */
function variable(scheme: 'light' | 'dark', name: string): string {
  const block = new RegExp(`${scheme === 'light' ? ':root' : 'html\\.dark'} \\{([^}]*)\\}`).exec(COMMAND_STYLES)
  assert.ok(block, `the ${scheme} block`)
  const value = new RegExp(`${name}:\\s*([^;]+);`).exec(block[1])
  assert.ok(value, `${name} in the ${scheme} block`)
  return value[1].trim()
}

/** An rgba() fill laid over a background. */
function over(fill: string, background: Rgb): Rgb {
  const match = /rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(fill)
  assert.ok(match, `an rgba fill: ${fill}`)
  const alpha = Number(match[4])
  return [1, 2, 3].map((i, k) => Number(match[i]) * alpha + background[k] * (1 - alpha)) as Rgb
}

test('every syntax colour of both schemes keeps 3:1 over a find match', () => {
  for (const scheme of ['light', 'dark'] as const) {
    const behind = over(variable(scheme, '--ed-find'), hex(BACKGROUNDS[scheme]))
    for (const [cls, colour] of Object.entries(SYNTAX_COLOURS[scheme])) {
      const ratio = contrast(hex(colour), behind)
      assert.ok(ratio >= MIN_CONTRAST, `${scheme} ${cls} ${colour}: ${ratio.toFixed(2)}`)
    }
  }
})

test('the current match is the one seen first: no fill over the selection it is, a 2px frame that stands out', () => {
  const rule = /\.ed-range-find-current \{([^}]*)\}/.exec(COMMAND_STYLES)
  assert.ok(rule, 'the current match’s rule')
  assert.match(rule[1], /background:\s*none/)
  assert.match(rule[1], /border:\s*2px solid var\(--ed-find-border\)/)
  for (const scheme of ['light', 'dark'] as const) {
    const background = hex(BACKGROUNDS[scheme])
    const frame = hex(variable(scheme, '--ed-find-border'))
    const others = over(variable(scheme, '--ed-find'), background)
    const onBackground = contrast(frame, background)
    const onOthers = contrast(frame, others)
    assert.ok(onBackground >= MIN_CONTRAST, `${scheme} frame on the background: ${onBackground.toFixed(2)}`)
    assert.ok(onOthers >= MIN_CONTRAST, `${scheme} frame against the other matches’ tint: ${onOthers.toFixed(2)}`)
    // With no fill of its own, the current match's text lies on the background (and the selection's fill).
    for (const [cls, colour] of Object.entries(SYNTAX_COLOURS[scheme])) {
      const ratio = contrast(hex(colour), background)
      assert.ok(ratio >= MIN_CONTRAST, `${scheme} ${cls} ${colour} in the current match: ${ratio.toFixed(2)}`)
    }
  }
})

test('the ranges are drawn over the selection and under the text, on whole pixels', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(join(here, '..', 'surface', 'view.ts'), 'utf8')
  const selection = source.indexOf("element('div', 'ed-selection', this.textLayer)")
  const ranges = source.indexOf("element('div', 'ed-ranges', this.textLayer)")
  const lines = source.indexOf("element('div', 'ed-lines', this.textLayer)")
  assert.ok(selection > 0 && ranges > 0 && lines > 0, 'the three layers are made')
  assert.ok(selection < ranges, 'the range layer is made after the selection’s, so the frame paints over its fill')
  assert.ok(ranges < lines, 'the range layer is made before the line layer, so it paints under the text')
  assert.ok(!/\.ed-ranges \{[^}]*z-index/.test(COMMAND_STYLES), 'no z-index lifts the ranges over the text')
  assert.match(source, /const left = Math\.round\(box\.x\)/, 'a range box starts on a whole pixel')
})
