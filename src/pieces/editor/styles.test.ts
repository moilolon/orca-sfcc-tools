// The palette: every class of the highlighter has a colour in both schemes, those of Orca's own
// editor with its default colours (spike S12), and the stylesheet colours each class by it.
import { assert, test } from 'orca/testing'
import { CLASSES } from './highlight/tokens'
import { STYLES, SYNTAX_COLOURS } from './styles'

const COLOUR = /^(#[0-9a-f]{6}|var\(--orca-foreground, #[0-9a-f]{6}\))$/

test('every class has a colour in the light and the dark scheme, and only the classes do', () => {
  for (const scheme of ['light', 'dark'] as const) {
    const colours = SYNTAX_COLOURS[scheme]
    assert.deepEqual(Object.keys(colours).sort(), [...CLASSES].sort(), scheme)
    for (const cls of CLASSES) assert.match(colours[cls], COLOUR, `${scheme} ${cls}`)
  }
})

test('the colours are Monaco’s defaults: vs for the light scheme, vs-dark for the dark one', () => {
  const expected: Record<string, [string, string]> = {
    keyword: ['#0000ff', '#569cd6'],
    literal: ['#0000ff', '#569cd6'],
    type: ['#008080', '#3dc9b0'],
    string: ['#a31515', '#ce9178'],
    number: ['#098658', '#b5cea8'],
    regex: ['#800000', '#b46695'],
    comment: ['#008000', '#608b4e'],
    punct: ['#000000', '#dcdcdc'],
    tag: ['#800000', '#569cd6'],
    attr: ['#ff0000', '#9cdcfe'],
    value: ['#0000ff', '#ce9178'],
    'xml-delim': ['#0000ff', '#808080'],
    'html-delim': ['#383838', '#808080'],
    meta: ['#808080', '#569cd6'],
    key: ['#863b00', '#9cdcfe']
  }
  for (const [cls, [light, dark]] of Object.entries(expected)) {
    assert.equal(SYNTAX_COLOURS.light[cls as keyof typeof SYNTAX_COLOURS.light], light, `light ${cls}`)
    assert.equal(SYNTAX_COLOURS.dark[cls as keyof typeof SYNTAX_COLOURS.dark], dark, `dark ${cls}`)
  }
  // Classes Monaco has no counterpart for take the nearest one's.
  for (const scheme of ['light', 'dark'] as const) {
    const colours = SYNTAX_COLOURS[scheme]
    assert.equal(colours.istag, colours.tag)
    assert.equal(colours.expr, colours.punct)
    assert.equal(colours.escape, colours.string)
    assert.ok(colours.plain.startsWith('var(--orca-foreground'), 'plain text follows Orca’s theme')
  }
})

test('the stylesheet colours each class by its scheme’s variable; an ISML tag bold, nothing italic', () => {
  for (const cls of CLASSES) {
    assert.ok(STYLES.includes(`.t-${cls} { color: var(--t-${cls});`), cls)
    assert.ok(STYLES.includes(`--t-${cls}: ${SYNTAX_COLOURS.light[cls]};`), `light ${cls}`)
    assert.ok(STYLES.includes(`--t-${cls}: ${SYNTAX_COLOURS.dark[cls]};`), `dark ${cls}`)
  }
  assert.ok(STYLES.indexOf(`--t-keyword: ${SYNTAX_COLOURS.dark.keyword}`) > STYLES.indexOf('html.dark {'), 'the dark colours are under html.dark')
  assert.ok(STYLES.includes('.t-istag { color: var(--t-istag); font-weight: 600; }'))
  assert.ok(!STYLES.includes('italic'), 'comments are not italic, as in Orca')
})
