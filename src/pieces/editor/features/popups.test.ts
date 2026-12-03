// The pop-ups' layout rules, read from the styles the frame installs, with no DOM: each pop-up
// takes the width of its content within a minimum and a maximum, and wraps at words. The live run
// found them shrunk to a column a few characters wide: the pop-up layer is a box of no width, so a
// pop-up with an automatic width shrinks to its longest word.
import { assert, test } from 'orca/testing'
import { STYLES as EDITOR_STYLES } from '../styles'
import { FEATURE_STYLES, POPUP_MARGIN, POPUP_WIDTHS } from './dom'

/** The declarations of every rule whose selector list holds `selector`, merged in order. */
function declarations(css: string, selector: string): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const rule of css.split('}')) {
    const open = rule.indexOf('{')
    if (open < 0) continue
    const selectors = rule
      .slice(0, open)
      .split(',')
      .map((each) => each.trim())
    if (!selectors.includes(selector)) continue
    for (const part of rule.slice(open + 1).split(';')) {
      const colon = part.indexOf(':')
      if (colon > 0) merged[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
    }
  }
  return merged
}

const POPUPS = Object.keys(POPUP_WIDTHS) as (keyof typeof POPUP_WIDTHS)[]

test('live run: the pop-up layer has no width, so every pop-up takes its content’s width instead of shrinking to a word', () => {
  assert.equal(declarations(EDITOR_STYLES, '.ed-popups').width, '0')
  const base = declarations(FEATURE_STYLES, '.ed-pop')
  assert.equal(base.position, 'absolute')
  for (const name of POPUPS) {
    const own = { ...base, ...declarations(FEATURE_STYLES, `.ed-${name}`) }
    assert.equal(own.width, 'max-content', name)
  }
})

test('each pop-up (the list, the hover with the debugger’s value, the signature, the hints) has a sensible minimum and maximum width, inside the frame', () => {
  assert.deepEqual(POPUPS, ['list', 'hover', 'signature', 'hint'])
  const frame = `calc(100vw - ${2 * POPUP_MARGIN}px)`
  for (const name of POPUPS) {
    const { min, max } = POPUP_WIDTHS[name]
    // Wide enough for a sentence such as "No suggestions here", narrow enough to read.
    assert.ok(min >= 120 && min < max && max <= 640, `${name}: ${min} to ${max}`)
    const own = declarations(FEATURE_STYLES, `.ed-${name}`)
    assert.equal(own['min-width'], `min(${min}px, ${frame})`, name)
    assert.equal(own['max-width'], `min(${max}px, ${frame})`, name)
  }
})

test('text in a pop-up wraps at words; a word breaks only when it cannot fit a line', () => {
  assert.equal(declarations(FEATURE_STYLES, '.ed-pop')['white-space'], 'normal')
  assert.equal(declarations(FEATURE_STYLES, '.ed-pop')['overflow-wrap'], 'break-word')
  for (const selector of ['.ed-pop .ed-code', '.ed-sections > div']) {
    const own = declarations(FEATURE_STYLES, selector)
    assert.equal(own['white-space'], 'pre-wrap', selector)
    assert.equal(own['overflow-wrap'], 'break-word', selector)
  }
  // `word-break` would break inside any word, and shrink a pop-up's narrowest width to a letter.
  assert.ok(!FEATURE_STYLES.includes('word-break'))
  // The list's rows stay one line each, cut with an ellipsis inside the list's width.
  assert.equal(declarations(FEATURE_STYLES, '.ed-row')['white-space'], 'nowrap')
})
