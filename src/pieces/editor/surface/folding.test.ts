// The ranges a text can fold, read with the engine's parsers: a script's brackets and comments, a
// template's elements, comments and scripts, an XML file's elements, none in a `.properties`; what
// a broken file still folds; a text past the bound, not read; a template the matching tag parsed,
// not parsed again; and the bounds on a 3,000-line file and on a text at the bound, each read by
// the wall clock at high priority (`atHighPriority`) and held by the best of up to three rounds (a
// round runs only while the bound is missed, after a pause), so a loaded machine fails nothing.
import { assert, test } from 'orca/testing'
import type { Language } from '../highlight/language'
import { foldRanges as read, MAX_FOLDING_CHARACTERS, type FoldRange } from './folding'
import { lexedScript, MAX_READ_CHARACTERS, parsedTemplate, templateParses } from './parsed'
import { MAX_SYNTAX_CHARACTERS } from '../commands/syntax'
import { atHighPriority, timedRounds } from '../../../core/test-support'

const lines = (text: string) => text.split('\n')

/** The ranges of a text within the bound. */
function foldRanges(lines: readonly string[], language: Language): FoldRange[] {
  const ranges = read(lines, language)
  if (!ranges) throw new Error('a text within the bound is read')
  return ranges
}
/** The ranges as `first-last` of 1-based lines: the first line shown, the last one hidden. */
const shown = (ranges: readonly FoldRange[]) => ranges.map((range) => `${range.start + 1}-${range.end + 1}`)

const SCRIPT = `'use strict';
/**
 * Totals of a basket, invented.
 */
var helper = require('*/cartridge/scripts/helper');

function total(basket) {
    var sum = 0;
    basket.items.forEach(function (item) {
        sum += item.price;
    });
    return sum;
}

var config = {
    currency: 'EUR',
    steps: [
        1,
        2
    ]
};
/* one line */
switch (config.currency) {
    case 'EUR':
        break;
}
module.exports = { total: total };`

test('a script folds its blocks, objects, arrays, switch and comments of several lines, the closer left in view', () => {
  assert.deepEqual(shown(foldRanges(lines(SCRIPT), 'javascript')), [
    // The JSDoc through its last line.
    '2-4',
    // The function's body up to the line before its `}`; the callback's body inside it.
    '7-12',
    '9-10',
    // The object, and the array inside it.
    '15-20',
    '17-19',
    // The switch's cases.
    '23-25'
  ])
})

test('a range written on one or two lines folds nothing; one line opens one range, the widest', () => {
  assert.deepEqual(foldRanges(lines('function f() {\n}\nvar a = { b: 1 };'), 'javascript'), [])
  // A block and the object it opens on the same line: the wider one.
  assert.deepEqual(shown(foldRanges(lines('foo(function () { return {\n  a: 1,\n  b: 2\n}; });\nbar();'), 'javascript')), ['1-3'])
  // A comment followed by code on its last line leaves that line in view.
  assert.deepEqual(shown(foldRanges(lines('/* a\n b\n c */ var x = 1;\nx++;'), 'javascript')), ['1-2'])
})

const TEMPLATE = `<isdecorate template="common/layout/page">
    <isscript>
        var assets = require('*/cartridge/scripts/assets');
        if (pdict.items) {
            assets.addJs('/js/cart.js');
        }
    </isscript>
    <iscomment>
        An invented comment
        of several lines.
    </iscomment>
    <div class="cart">
        <isloop items="\${pdict.items}" var="item">
            <span>\${item.name}</span>
        </isloop>
        <!-- one line -->
    </div>
</isdecorate>`

test('a template folds its elements, ISML tags, <isscript> and the script in it, and comments of several lines', () => {
  assert.deepEqual(shown(foldRanges(lines(TEMPLATE), 'isml')), [
    '1-17',
    // <isscript> to the line before its end tag, and the block of the script in it.
    '2-6',
    '4-5',
    // <iscomment> through its last line.
    '8-11',
    '12-16',
    '13-14'
  ])
})

test('an XML file folds its elements; a .properties file folds nothing', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<form xmlns="http://www.example.com/xml/form">\n    <field formid="email" type="string">\n        <validation/>\n    </field>\n</form>`
  assert.deepEqual(shown(foldRanges(lines(xml), 'xml')), ['2-5', '3-4'])
  assert.deepEqual(foldRanges(lines('a.b=1\n# comment\nc.d=2\ne.f=3'), 'properties'), [])
})

test('a regular expression that starts a statement folds nothing, its brace no pair', () => {
  // After the `)` of a statement's head or the `}` of a block a `/` starts a regex: the `{` in
  // `/a{/` would otherwise open a pair that never closes, folding from there to the end.
  for (const head of ['if (x)', 'while (x)', 'for (;;)', 'with (o)', 'for each (var v in o)', 'if (x) {}', 'if (x) {} else', 'do']) {
    const script = `function f(y) {\n    ${head} /a{/.test(y);\n    var o = {\n        a: 1\n    };\n    return o;\n}`
    assert.deepEqual(shown(foldRanges(lines(script), 'javascript')), ['1-6', '3-4'], head)
  }
  // Across lines: the head at a line's end, the regex on the next.
  const across = 'if (a &&\n    b)\n    /a{/.test(y);\nvar o = {\n    a: 1\n};'
  assert.deepEqual(shown(foldRanges(lines(across), 'javascript')), ['4-5'])
  // In a template's <isscript>, too.
  const template = '<isscript>\n    if (x) /a{/.test(y);\n    var o = {\n        a: 1\n    };\n</isscript>\n<div>\n    t\n</div>'
  assert.deepEqual(shown(foldRanges(lines(template), 'isml')), ['1-5', '3-4', '7-8'])
  // A division keeps its braces: an object divided, a call divided.
  const division = 'var x = {\n    a: 1\n} / 2, y = f(\n    1\n) / {\n    b: 2\n}.b;'
  assert.deepEqual(shown(foldRanges(lines(division), 'javascript')), ['1-2', '5-6'])
})

test('a broken file folds what the parsers recovered', () => {
  // A missing `}`: the function's body runs to the end; the blocks that close still fold.
  const script = 'function f() {\n    if (a) {\n        b();\n    }\n    c();\n\nvar x = [\n    1,\n    2\n];'
  const ranges = shown(foldRanges(lines(script), 'javascript'))
  assert.ok(ranges.includes('2-3'), `the closed block: ${ranges}`)
  assert.ok(ranges.includes('7-9'), `the array after it: ${ranges}`)
  // An unclosed tag and an unclosed comment: what closes still folds, and nothing throws.
  const template = '<div class="a">\n    <span>\n        text\n    </span>\n<!-- open\nmore\n<isif condition="${x}">\n    y\n</isif>'
  const markup = shown(foldRanges(lines(template), 'isml'))
  assert.ok(markup.includes('2-3'), `the closed span: ${markup}`)
  // Garbage of every kind reads to some ranges or none, never an error.
  for (const text of ['{{{{', '}}}}', '<<<>>>', '/* never closed\n\n\n', '<isscript>\n{\n\n', '${\n\n}']) {
    for (const language of ['javascript', 'isml', 'xml'] as const) {
      for (const range of foldRanges(lines(text), language)) assert.ok(range.end > range.start, `${language} ${JSON.stringify(text)}`)
    }
  }
})

test('a text past the bound is not read, the bound of the matching bracket and tag', () => {
  assert.equal(MAX_FOLDING_CHARACTERS, MAX_SYNTAX_CHARACTERS)
  assert.equal(MAX_FOLDING_CHARACTERS, 200_000)
  const long = lines(`function f() {\n${'    var a = 1;\n'.repeat(Math.ceil(MAX_FOLDING_CHARACTERS / 15))}}`)
  let joined = 0
  assert.equal(
    read(long, 'javascript', () => {
      joined++
      return long.join('\n')
    }),
    null
  )
  assert.equal(joined, 0, 'the text is never joined')
})

test('the text as written, CRLF or CR, folds the lines LF does', () => {
  for (const text of [SCRIPT, TEMPLATE]) {
    const language = text === SCRIPT ? 'javascript' : 'isml'
    const plain = foldRanges(lines(text), language)
    for (const eol of ['\r\n', '\r']) assert.deepEqual(read(lines(text), language, () => lines(text).join(eol)), plain, JSON.stringify(eol))
  }
})

test('a template the matching tag parsed is not parsed again for folding, nor the other way round', () => {
  const text = `${TEMPLATE}\n<!-- once -->`
  const before = templateParses.count
  parsedTemplate(text)
  foldRanges(lines(text), 'isml')
  assert.equal(templateParses.count, before + 1, 'one parse for both')
  // Another text, then the first again: each parsed once more.
  foldRanges(lines(TEMPLATE), 'isml')
  parsedTemplate(text)
  assert.equal(templateParses.count, before + 3)
})

/** An invented script and template of `count` lines, with blocks, objects and elements throughout. */
function large(count: number): { script: string[]; template: string[] } {
  const script: string[] = []
  const template: string[] = []
  for (let i = 0; script.length < count; i++) {
    script.push(`function f${i}(basket) {`, '    var totals = {', `        net: basket.net${i},`, '        gross: [1, 2, 3]', '    };', '    if (totals.net) {', '        return totals;', '    }', '    /* a', '       comment */', '}')
    template.push(`<div class="row-${i}">`, '    <isif condition="${pdict.items}">', '        <isloop items="${pdict.items}" var="item">', '            <span>${item.name}</span>', '        </isloop>', '    </isif>', '    <isscript>', '        var a = { b: 1,', '            c: 2 };', '    </isscript>', '</div>')
  }
  return { script: script.slice(0, count), template: template.slice(0, count) }
}

/** The bound on reading a 3,000-line file, well inside the pause it is read after. */
const BOUND_MS = 60

test('a 3,000-line script and template are read within the bound (best of up to three rounds)', async () => {
  const { script, template } = large(3_000)
  let ranges = 0
  // At high priority, so the time other processes take does not count; a further round only while
  // the bound is missed, after a pause (`timedRounds`).
  const { best, over } = await timedRounds({ perFile: BOUND_MS }, () => {
    // The template parsed afresh each round, not taken from the round before.
    parsedTemplate('')
    lexedScript('')
    return atHighPriority(() => {
      const started = performance.now()
      ranges = foldRanges(script, 'javascript').length + foldRanges(template, 'isml').length
      return { perFile: (performance.now() - started) / 2 }
    })
  })
  assert.ok(ranges > 1_000, `${ranges} ranges`)
  assert.deepEqual(over, [])
  console.log(`folding ranges of a 3,000-line file: ${best.perFile.toFixed(1)} ms`)
})

/** The bound on reading a text at `MAX_FOLDING_CHARACTERS`, a dense script or a template: read only when the frame is idle. */
const BOUND_READ_MS = 150

/** Lines of `make(i)` up to `characters` with their breaks. */
function upTo(characters: number, make: (i: number) => string[]): string[] {
  const out: string[] = []
  let size = 0
  for (let i = 0; ; i++) {
    for (const line of make(i)) {
      if (size + line.length + 1 > characters) return out
      out.push(line)
      size += line.length + 1
    }
  }
}

test('a dense script and a template at the bound are read within the bound (best of up to three rounds)', async () => {
  // Short lines with a bracket on nearly each: the most a parse of that size costs.
  const script = upTo(MAX_READ_CHARACTERS, (i) => [`function f${i}(a) {`, `  var o = { k: [a, ${i}], j: { m: a } };`, '  if (a) {', '    o.k.push(a);', '  }', '  return o;', '}'])
  const { template } = large(Math.ceil(MAX_READ_CHARACTERS / 20))
  const markup = upTo(MAX_READ_CHARACTERS, (i) => [template[i % template.length]])
  const texts = { script: { text: script, language: 'javascript' }, template: { text: markup, language: 'isml' } } as const
  const ranges = { script: 0, template: 0 }
  // Each read at high priority, its best of up to three rounds (`timedRounds`).
  const { best, over } = await timedRounds({ script: BOUND_READ_MS, template: BOUND_READ_MS }, () => {
    const times = { script: 0, template: 0 }
    for (const name of ['script', 'template'] as const) {
      parsedTemplate('')
      lexedScript('')
      times[name] = atHighPriority(() => {
        const started = performance.now()
        ranges[name] = foldRanges(texts[name].text, texts[name].language).length
        return performance.now() - started
      })
    }
    return times
  })
  for (const name of ['script', 'template'] as const) {
    assert.ok(texts[name].text.join('\n').length <= MAX_READ_CHARACTERS)
    assert.ok(ranges[name] > 1_000, `${name}: ${ranges[name]} ranges`)
    console.log(`folding ranges of a ${name} at the bound (${texts[name].text.length} lines): ${best[name].toFixed(1)} ms`)
  }
  assert.deepEqual(over, [])
})
