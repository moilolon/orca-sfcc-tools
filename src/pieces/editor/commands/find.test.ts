// Find and replace through the model, with no DOM: plain-text matches in either letter case or as
// whole words, next and previous wrapping, replace one only on the match selected, replace all as
// one undo step, line breaks and a byte order mark kept, an outside write with the bar open, and
// the time each key typed in the bar takes on a 3,000-line file.
import { assert, test } from 'orca/testing'
import { EditorModel } from '../surface/model'
import { findMatches, MAX_MATCHES, type FindOptions } from './find'
import { countText, FindSession } from './session'
import { messages } from '../i18n'
import { format } from '../../../core/i18n'
import { threadTime, timedRounds } from '../../../core/test-support'

const ANY: FindOptions = { caseSensitive: false, wholeWord: false }
const word = (key: keyof (typeof messages)['en'], vars?: Record<string, number>) => format(messages.en[key], vars)

test('matches are plain text: case and whole word as options, symbols literal, never overlapping', () => {
  const lines = ['var basket = Basket.get(); // basket', 'basketItems.push(a.b*c)', 'a.b*c and ab*c']
  assert.equal(findMatches(lines, 'basket', ANY).matches.length, 4)
  assert.equal(findMatches(lines, 'basket', { caseSensitive: true, wholeWord: false }).matches.length, 3)
  assert.deepEqual(findMatches(lines, 'basket', { caseSensitive: false, wholeWord: true }).matches, [
    { line: 0, col: 4, end: 10 },
    { line: 0, col: 13, end: 19 },
    { line: 0, col: 30, end: 36 }
  ])
  // Symbols are characters, never a pattern.
  assert.deepEqual(findMatches(lines, 'a.b*c', ANY).matches, [
    { line: 1, col: 17, end: 22 },
    { line: 2, col: 0, end: 5 }
  ])
  assert.equal(findMatches(['aaaa'], 'aa', ANY).matches.length, 2)
  assert.equal(findMatches(lines, '', ANY).matches.length, 0)
  // A whole word next to another letter of any script is not whole.
  assert.equal(findMatches(['préstamo stamo'], 'stamo', { caseSensitive: false, wholeWord: true }).matches.length, 1)
  // Past the cap the count says so.
  const many = findMatches(Array.from({ length: 30 }, () => 'x '.repeat(1_000)), 'x', ANY)
  assert.equal(many.matches.length, MAX_MATCHES)
  assert.equal(many.capped, true)
})

test('next and previous go round; the count says which of how many', () => {
  const model = new EditorModel('one two\ntwo one\none')
  const session = new FindSession(model)
  session.start('find')
  session.search('one')
  assert.deepEqual(model.selection, { anchor: { line: 0, col: 0 }, head: { line: 0, col: 3 } })
  assert.equal(countText(session.summary(), word), '1 of 3')
  session.next()
  assert.deepEqual(model.selection.anchor, { line: 1, col: 4 })
  session.next()
  session.next()
  assert.deepEqual(model.selection.anchor, { line: 0, col: 0 }, 'after the last, the first')
  session.previous()
  assert.deepEqual(model.selection.anchor, { line: 2, col: 0 }, 'before the first, the last')
  model.setSelection({ line: 0, col: 5 })
  assert.equal(countText(session.summary(), word), '3 matches', 'no match selected')
  session.search('nothing')
  assert.equal(countText(session.summary(), word), 'No results')
  assert.deepEqual(model.selection.head, { line: 2, col: 0 }, 'no match: the caret goes back where the search started (the last match moved to)')
  session.search('two')
  assert.equal(model.selectedText(), 'two')
})

test('the bar starts from a one-line selection, else the last query, else the word at the caret', () => {
  const model = new EditorModel('alpha beta\nbeta gamma')
  const session = new FindSession(model)
  model.setSelection({ line: 0, col: 1 })
  assert.equal(session.start('find'), 'alpha')
  model.setSelection({ line: 1, col: 5 }, { line: 1, col: 10 })
  assert.equal(session.start('find'), 'gamma')
  assert.equal(countText(session.summary(), word), '1 of 1')
  model.setSelection({ line: 0, col: 0 })
  assert.equal(countText(session.summary(), word), '1 match')
  model.setSelection({ line: 0, col: 7 })
  assert.equal(session.start('replace'), 'gamma', 'with no selection, the last query')
  model.setSelection({ line: 0, col: 0 }, { line: 1, col: 2 })
  assert.equal(session.start('find'), 'gamma', 'a selection of several lines is not a query')
})

test('replace one replaces only the match selected, then selects the next; one undo step each', () => {
  const model = new EditorModel('a cat, a cat, a dog')
  const session = new FindSession(model)
  session.start('replace')
  session.search('cat')
  session.finder.replacement = 'bird'
  assert.equal(session.replaceOne(), true)
  assert.equal(model.text(), 'a bird, a cat, a dog')
  assert.equal(model.selectedText(), 'cat', 'the next match is selected')
  // The caret moved away: the next replace only shows the match first.
  model.setSelection({ line: 0, col: 0 })
  assert.equal(session.replaceOne(), false)
  assert.equal(model.text(), 'a bird, a cat, a dog')
  assert.equal(model.selectedText(), 'cat')
  assert.equal(session.replaceOne(), true)
  assert.equal(model.text(), 'a bird, a bird, a dog')
  model.undo()
  assert.equal(model.text(), 'a bird, a cat, a dog')
  assert.equal(model.selectedText(), 'cat', 'undo selects what it put back')
  model.undo()
  assert.equal(model.text(), 'a cat, a cat, a dog')
  model.redo()
  model.redo()
  assert.equal(model.text(), 'a bird, a bird, a dog')
})

test('replace all is one undo step, keeps every line break and the byte order mark, and moves the selection with the text', () => {
  const text = '﻿var a = 1;\r\nvar b = a + a;\nvar c = a;\rend a'
  const model = new EditorModel(text)
  const session = new FindSession(model)
  session.start('replace')
  session.search('a', { caseSensitive: true, wholeWord: true })
  session.finder.replacement = 'total'
  model.setSelection({ line: 1, col: 13 })
  session.summary()
  assert.deepEqual(session.replaceAll(), { replaced: 5, refused: false })
  assert.equal(model.text(), '﻿var total = 1;\r\nvar b = total + total;\nvar c = total;\rend total')
  assert.deepEqual(model.selection.head, { line: 1, col: 21 }, 'the caret keeps its place after the replacements before it')
  assert.equal(model.history.done.length, 1)
  model.undo()
  assert.equal(model.text(), text)
  assert.deepEqual(model.selection.head, { line: 1, col: 13 })
  model.redo()
  assert.equal(model.text(), '﻿var total = 1;\r\nvar b = total + total;\nvar c = total;\rend total')
  // The last line has no break, and still has none.
  assert.ok(!/[\r\n]$/.test(model.text()))
})

test('an outside write with the bar open: the matches are found again, and nothing unseen is replaced', () => {
  const model = new EditorModel('price\nprice\n')
  const session = new FindSession(model)
  session.start('replace')
  session.search('price')
  session.finder.replacement = 'cost'
  assert.equal(countText(session.summary(), word), '1 of 2')
  // An agent rewrites the file: a match more, and the selected one changed.
  model.replaceAll('prize\nprice\nprice\n')
  assert.equal(countText(session.summary(), word), '2 matches', 'found again in the new text')
  assert.equal(session.replaceOne(), false, 'the selected text is no longer a match: nothing replaced')
  assert.equal(model.text(), 'prize\nprice\nprice\n')
  assert.equal(model.selectedText(), 'price', 'the next match is shown first')
  // Replace all of a count the bar has not shown yet: nothing; once shown, all of it.
  model.replaceAll('price\nprice\nprice\nprice\n')
  assert.deepEqual(session.replaceAll(), { replaced: 0, refused: true }, 'refused: the bar says so')
  assert.equal(model.text(), 'price\nprice\nprice\nprice\n')
  session.summary()
  assert.deepEqual(session.replaceAll(), { replaced: 4, refused: false })
  assert.equal(model.text(), 'cost\ncost\ncost\ncost\n')
})

test('a read-only file is searched, never replaced', () => {
  const model = new EditorModel('a a', { readOnly: true })
  const session = new FindSession(model)
  session.start('replace')
  session.search('a')
  session.finder.replacement = 'b'
  session.summary()
  assert.equal(session.replaceOne(), false)
  assert.deepEqual(session.replaceAll(), { replaced: 0, refused: false }, 'read only: not a refusal to tell')
  assert.equal(model.text(), 'a a')
  assert.equal(countText(session.summary(), word), '1 of 2')
})

/** An invented script of `lines` lines. */
function script(lines: number): string {
  const block = [
    "'use strict';",
    "var BasketMgr = require('dw/order/BasketMgr');",
    'function total(basket, options) {',
    '    var sum = basket.getAdjustedMerchandizeTotalPrice(false);',
    '    if (options && options.tax) { sum = sum.add(basket.totalTax); }',
    "    return { value: sum.value, currency: sum.currencyCode, label: 'Total' };",
    '}',
    'module.exports.total = total;'
  ]
  const out: string[] = []
  while (out.length < lines) out.push(...block)
  return out.slice(0, lines).join('\n')
}

test('each key typed in the bar finds within its bound on a 3,000-line file; replace all too (best of up to three rounds)', async () => {
  const model = new EditorModel(script(3_000))
  const session = new FindSession(model)
  session.start('find')
  // Each bound is held by its best of up to three rounds (`timedRounds`), a further round only while
  // it is missed, after a pause: one loaded moment of a busy machine fails nothing.
  // Each key: the search from where the bar opened, the count, and the matches on 100 lines drawn.
  // Timed by the wall clock, a key being about a tick of the thread's time on Windows; a round's
  // time is the lowest median of its three passes, as this test always took.
  const keys = await timedRounds({ median: 15 }, () => {
    const best: number[] = []
    for (let pass = 0; pass < 3; pass++) {
      const samples: number[] = []
      let query = ''
      for (const key of 'basket.total') {
        query += key
        const started = performance.now()
        session.search(query, pass === 1 ? { caseSensitive: false, wholeWord: false } : { caseSensitive: true, wholeWord: pass === 2 })
        session.summary()
        session.finder.inLines(1_400, 1_500)
        samples.push(performance.now() - started)
        // A new text each key, as an edit or an outside write would bring: nothing cached.
        model.buffer.version++
      }
      samples.sort((a, b) => a - b)
      best.push(samples[Math.floor(samples.length / 2)])
    }
    console.log(`find in 3,000 lines, ms per key (median of each pass): ${best.map((n) => n.toFixed(2)).join(', ')}`)
    return { median: Math.min(...best) }
  })
  assert.deepEqual(keys.over, [], `a key typed in the bar took ${keys.best.median.toFixed(2)} ms (best of ${keys.rounds} round(s))`)
  // Replace all, in the thread's own time; undone after each round, so each starts from the same text.
  const replace = await timedRounds({ replaceAll: 250 }, () => {
    session.search('sum', { caseSensitive: true, wholeWord: true })
    session.finder.replacement = 'amount'
    session.summary()
    const started = threadTime()
    const { replaced } = session.replaceAll()
    const took = threadTime() - started
    console.log(`replace all of ${replaced} in 3,000 lines: ${took.toFixed(1)} ms`)
    assert.equal(replaced, 1_875, 'five a block of eight lines')
    assert.ok(model.undo())
    assert.equal(model.text(), script(3_000))
    return { replaceAll: took }
  })
  assert.deepEqual(replace.over, [], `replace all took ${replace.best.replaceAll.toFixed(1)} ms (best of ${replace.rounds} round(s))`)
})
