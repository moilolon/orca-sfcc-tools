// The description reader on hostile input, in the manner of the engine's limits.test.ts: runs of
// unclosed brackets, parentheses and code spans, brackets nested thousands deep, long padding a
// regular expression could backtrack over. Each shape at two sizes: the work it counts
// (`readerSteps`) grows about as its size, and so does the thread's time (the best of several
// runs, ../../engine/fixtures/timing.ts); nothing throws, and a hover still draws.
import { assert, test } from 'orca/testing'
import { settledTime, settledTimes, timed } from '../../engine/fixtures/timing'
import { blocksText, readInline, readMarkdown, readerSteps, MAX_NESTING } from './markdown'
import { hoverSections } from './words'

/** `unit` repeated to about `size` characters, between `prefix` and `suffix`. */
const build = (size: number, unit: string, prefix = '', suffix = '') => prefix + unit.repeat(Math.max(1, Math.ceil(size / unit.length))) + suffix

const SHAPES: [string, string, string?, string?][] = [
  ['unclosed [', '['],
  ['[a ', '[a '],
  ['unclosed ![', '!['],
  ['[a]( with no )', '[a]('],
  ['unclosed (', '('],
  ['escaped brackets', '\\[\\]'],
  ['code span cut short over padding', 'a ', '` '],
  ['backtick runs of growing width', '` `` ``` ```` ', 'x'],
  ['emphasis markers', '*_~~** _a '],
  ['entities and breaks', '&amp &#3 <br <b'],
  ['a heading over padding', ' ', '# x', ' #x'],
  ['a table rule over padding', ' ', '|--|', 'x'],
  ['a line of tags over padding', '<a> ', '', 'x'],
  ['a list item over padding', ' ', '- ', 'x'],
  ['lines of signatures and definitions', '- a([b](/c.md))\n  - : d [e](/f.md#g)\n\n'],
  ['unclosed fences', '```\nx\n'],
  ['table rows', '| a | [b](c) |\n']
]

/** The work counted while `run` runs once, and the thread's time it took. */
function measured(run: () => void): { work: number; ms: number } {
  const before = readerSteps()
  const { ms } = timed(run)
  return { work: readerSteps() - before, ms }
}

/** The most work the reader may count per character: each is visited a few times, in a few passes. */
const WORK_PER_CHARACTER = 12

test('no input shape grows worse than linear, by the work counted and by the clock; none throws', () => {
  const SMALL = 32_000
  for (const [label, unit, prefix, suffix] of SHAPES) {
    const small = build(SMALL, unit, prefix, suffix)
    const large = build(SMALL * 4, unit, prefix, suffix)
    const runSmall = () => readMarkdown(small)
    const runLarge = () => readMarkdown(large)
    const a = measured(runSmall)
    const b = measured(runLarge)
    assert.ok(b.work <= WORK_PER_CHARACTER * large.length, `${label}: ${b.work} steps for ${large.length} characters`)
    assert.ok(b.work <= 5 * a.work, `${label}: ${a.work} steps, then ${b.work} at four times the size`)
    const [ta, tb] = settledTimes([a.ms, b.ms], [runSmall, runLarge], (x, y) => y <= 8 * x + 20)
    console.log(`${label}: ${ta.toFixed(1)} ms, then ${tb.toFixed(1)} ms; ${(b.work / large.length).toFixed(1)} steps a character`)
    assert.ok(tb <= 8 * ta + 20, `${label}: ${ta.toFixed(1)} ms, then ${tb.toFixed(1)} ms`)
  }
})

test('the shapes that once took seconds each read 128 KB in well under a second', () => {
  const lines: [string, string][] = [
    ['64 KB of [', '['.repeat(64_000)],
    ['[a × 40,000', '[a '.repeat(40_000)],
    ['an unclosed code span over 120 KB of padding', `\` ${'a '.repeat(60_000)}`]
  ]
  for (const [label, text] of lines) {
    const run = () => readMarkdown(text)
    const took = settledTime(timed(run).ms, run, (best) => best < 500)
    console.log(`${label}: ${took.toFixed(0)} ms`)
    assert.ok(took < 500, `${label}: ${took.toFixed(0)} ms`)
  }
})

test('brackets nested thousands deep never throw: past the bound they are text, and the words are kept', () => {
  for (const depth of [MAX_NESTING, MAX_NESTING + 1, 5_000, 100_000]) {
    const text = `${'['.repeat(depth)}word${']'.repeat(depth)}(/a.md) after`
    const blocks = readMarkdown(text)
    const words = blocksText(blocks)
    assert.ok(words.includes('word') && words.includes('after'), `${depth}: ${words.slice(0, 80)}`)
  }
  // Within the bound, a link nested in a link's words is read as words.
  assert.deepEqual(readInline('[a [b](/b.md) c](/a.md)'), [{ text: 'a b c', code: false }])
  // Nested parentheses in an address, and past the bound.
  assert.deepEqual(readInline(`[a](/x(${'('.repeat(100)}) b`), [{ text: 'a', code: false }])
})

test('whatever the reader is given, the hover still draws its description', () => {
  const hostile = ['['.repeat(100_000), `${'['.repeat(6_000)}x${']'.repeat(6_000)}`, `\` ${'a '.repeat(50_000)}`, '\u0000￿\uD800']
  for (const description of hostile) {
    const sections = hoverSections('en', { kind: 'dw-class', classId: 'dw.garden.Plant', instance: false, super: null, deprecated: false, link: '', describe: { classId: 'dw.garden.Plant' }, range: null, description, descriptionError: null })
    assert.ok(sections.length >= 2, 'the class and its description')
    assert.ok(sections.at(-1)?.blocks, 'the description is drawn from blocks')
  }
})
