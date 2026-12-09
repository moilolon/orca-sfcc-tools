// The description reader on invented pages in the shapes `b2c docs read` gives: links by their
// words (with an anchor too), lists and their indented continuation lines, inline and fenced code,
// the signature a member's section repeats over its description, admonitions, tables, escapes, a
// text cut short in a link or in code, and the cut to a pop-up's maximum. Nothing here is
// Salesforce's text: the words are invented.
import { assert, test } from 'orca/testing'
import { blocksText, cutAtBlock, cutBlocks, firstBlock, readInline, readMarkdown, type Block } from './markdown'

/** Blocks as `[kind, text]`, code runs in backticks. */
const shape = (blocks: Block[]) => blocks.map((block) => [block.kind, block.runs.map((run) => (run.code ? `\`${run.text}\`` : run.text)).join('')])

test('a link is kept by its words: a page, a page with an anchor, an image, a link holding code', () => {
  const blocks = readMarkdown(
    'Gives the [Leaf](/docs/script-api/dw.garden.Leaf.md) of a [Plant](/script-api/dw.garden.Plant.md#getleaves), ' +
      'or ![a sprout](/img/sprout.png). See [`water()`](/script-api/dw.garden.Plant.md#waternumber-boolean).'
  )
  assert.deepEqual(shape(blocks), [['paragraph', 'Gives the Leaf of a Plant, or a sprout. See `water()`.']])
  assert.ok(!blocksText(blocks).includes('/'), 'no address is kept')
})

test('list items start with -, take their indented lines, and a blank line ends them', () => {
  const blocks = readMarkdown(
    ['The pot holds:', '', '- the [Soil](/script-api/dw.garden.Soil.md) it was', '  filled with,', '- its `drainage` holes.', '', '1. first', '2) second', '', 'After the list.'].join('\n')
  )
  assert.deepEqual(shape(blocks), [
    ['paragraph', 'The pot holds:'],
    ['item', 'the Soil it was filled with,'],
    ['item', 'its `drainage` holes.'],
    ['item', 'first'],
    ['item', 'second'],
    ['paragraph', 'After the list.']
  ])
})

test('a member’s section: its signature is not repeated, its description, parameters and returns are', () => {
  const section = [
    '- water(litres: [Number](/script-api/TopLevel.Number.md), warm: [Boolean](/script-api/TopLevel.Boolean.md)): [Boolean](/script-api/TopLevel.Boolean.md)',
    '  - : Pours water on the plant, a',
    '    little at a time.',
    '',
    '    **Parameters:**',
    '',
    '    - litres - how much to pour.',
    '    - warm - whether it is `warm`.',
    '',
    '    **Returns:**',
    '',
    '    - true when the plant drank it.'
  ].join('\n')
  assert.deepEqual(shape(readMarkdown(section)), [
    ['paragraph', 'Pours water on the plant, a little at a time.'],
    ['paragraph', 'Parameters:'],
    ['item', 'litres - how much to pour.'],
    ['item', 'warm - whether it is `warm`.'],
    ['paragraph', 'Returns:'],
    ['item', 'true when the plant drank it.']
  ])
  // A property's section, deprecated: the strike-through and the admonition's fences go.
  const deprecated = ['- ~~oldName: [String](/script-api/TopLevel.String.md)~~ `(read-only)`', '  - : The name it had.', '', '    **Deprecated:**', ':::warning', 'Use [name](/script-api/dw.garden.Plant.md#name) instead.', ':::'].join('\n')
  assert.deepEqual(shape(readMarkdown(deprecated)), [
    ['paragraph', 'The name it had.'],
    ['paragraph', 'Deprecated:'],
    ['paragraph', 'Use name instead.']
  ])
  // A list item that is not the section's first is kept.
  assert.deepEqual(shape(readMarkdown('Waters it.\n\n- a term\n  - : what it means')), [
    ['paragraph', 'Waters it.'],
    ['item', 'a term'],
    ['paragraph', 'what it means']
  ])
})

test('code: inline, fenced (kept as written), and escapes, emphasis and entities in words', () => {
  const blocks = readMarkdown(
    [
      'Call `Plant.getCount()` with **care**, _once_ a day; COLOUR\\_GREEN stays, snake_case too, 2 * 3 too.',
      '',
      '```js',
      "var plant = new Plant('fern');",
      '  plant.water(2, true);',
      '```',
      'Escaped \\<isprint> &amp; \\[not a link\\].'
    ].join('\n')
  )
  assert.deepEqual(shape(blocks), [
    ['paragraph', 'Call `Plant.getCount()` with care, once a day; COLOUR_GREEN stays, snake_case too, 2 * 3 too.'],
    ['code', "`var plant = new Plant('fern');\n  plant.water(2, true);`"],
    ['paragraph', 'Escaped <isprint> & [not a link].']
  ])
})

test('headings, tables, rules and lines of HTML tags read as words or go', () => {
  const blocks = readMarkdown(
    ['# Class Plant', '', '| Constant | Meaning |', '| --- | --- |', '| [KIND](#kind) | The kind. |', '', '***', '</td></tr><tr><td>', 'Grows.<br>Slowly.'].join('\n')
  )
  assert.deepEqual(shape(blocks), [
    ['paragraph', 'Class Plant'],
    ['paragraph', 'Constant · Meaning'],
    ['paragraph', 'KIND · The kind.'],
    ['paragraph', 'Grows. Slowly.']
  ])
})

test('a text cut short keeps what it has: in a link’s address, in its words, in code', () => {
  assert.deepEqual(readInline('Returns the [String](/script-api/TopLe'), [{ text: 'Returns the String', code: false }])
  assert.deepEqual(readInline('Returns the [Stri'), [{ text: 'Returns the Stri', code: false }])
  assert.deepEqual(readInline('Call `getNa'), [
    { text: 'Call ', code: false },
    { text: 'getNa', code: true }
  ])
  assert.deepEqual(shape(readMarkdown('- getName(): [String](/script-api/TopLevel.String.md)\n  - : Returns the na')), [['paragraph', 'Returns the na']])
  assert.deepEqual(readMarkdown(''), [])
  assert.deepEqual(readMarkdown('\n\n***\n:::\n'), [])
})

test('the whole text is read before it is cut to the maximum, the cut ended with …', () => {
  const blocks = readMarkdown(['A first line of words.', '', '- an item with `code` in it', '- another item'].join('\n'))
  assert.equal(blocksText(cutBlocks(blocks, 1000)), blocksText(blocks))
  const cut = cutBlocks(blocks, 30)
  assert.deepEqual(shape(cut), [
    ['paragraph', 'A first line of words.'],
    ['item', 'an item…']
  ])
  assert.ok(blocksText(cut).replace(/\n/g, '').length <= 30)
  // A cut inside code ends after it.
  assert.deepEqual(shape(cutBlocks(readMarkdown('`abcdefghij` rest'), 6)), [['paragraph', '`abcde`…']])
  // A link's address never counts: the words are cut, not the Markdown.
  const linked = readMarkdown(`${'[Word](/script-api/dw.garden.Word.md) '.repeat(40)}`)
  assert.equal(blocksText(cutBlocks(linked, 900)), blocksText(linked))
})

test('a cut at a block’s end keeps whole blocks while they fit, then …; a first block too long is cut inside', () => {
  const blocks = readMarkdown(['A first line of words.', '', '- an item', '- another item', '', '```', 'var a = 1;', '```', '', 'A last line.'].join('\n'))
  assert.deepEqual(cutAtBlock(blocks, 1000), blocks, 'everything fits: nothing changes')
  // 22 + 7 + 12 = 41 characters of words: the code block (10) does not fit in 45.
  assert.deepEqual(shape(cutAtBlock(blocks, 45)), [
    ['paragraph', 'A first line of words.'],
    ['item', 'an item'],
    ['item', 'another item…']
  ])
  // After a code block, the … is a paragraph of its own: code is never written into.
  assert.deepEqual(shape(cutAtBlock(blocks, 52)).slice(-2), [
    ['code', '`var a = 1;`'],
    ['paragraph', '…']
  ])
  // A first block that alone is too long is cut inside, so something shows.
  assert.deepEqual(shape(cutAtBlock(blocks, 10)), [['paragraph', 'A first l…']])
  // The blocks are bounded too, however few characters each holds: three of them, then ….
  assert.deepEqual(shape(cutAtBlock(blocks, 1000, 3)), [
    ['paragraph', 'A first line of words.'],
    ['item', 'an item'],
    ['item', 'another item…']
  ])
  const letters = readMarkdown(Array.from({ length: 1000 }, () => '- a').join('\n'))
  assert.equal(cutAtBlock(letters, 16_000, 400).length, 400)
  assert.equal(cutAtBlock(letters, 16_000, 1000).length, 1000, 'within both bounds: whole')
})

test('a short description is the first block only, whole, or cut inside when it alone is too long', () => {
  const blocks = readMarkdown(['Finds a plant by its `id`.', '', 'More words the list does not need.'].join('\n'))
  assert.deepEqual(shape(firstBlock(blocks, 900)), [['paragraph', 'Finds a plant by its `id`.']])
  assert.deepEqual(shape(firstBlock(readMarkdown('A very long first paragraph.'), 10)), [['paragraph', 'A very lo…']])
})
