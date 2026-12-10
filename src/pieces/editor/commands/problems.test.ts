// A replace all, a comment toggle, a move and an opener wrapping a selection hand the surface one
// change per match, line or tag (`EditorModel.commandEdits`), so the problems' underlines (7.2's
// controller, which follows the text by its changes) stay on the text they were on until the next
// answer, instead of being dropped for the whole span the command covered; one on a line passed
// over by a move is dropped at once, never left on other text. Against the features' fake engine.
import { assert, test } from 'orca/testing'
import type { Problem } from '../../engine/protocol'
import { FakeEngine, harness, located, READY, settle } from '../features/testing'
import { toggleComment } from './comment'
import { moveLines } from './lines'
import { PairAid } from './pairs'
import { FindSession } from './session'

const SCRIPT = 'cartridges/app_garden_base/cartridge/scripts/checks/commands.js'
const NAMES = ['gardenOne', 'gardenTwo', 'gardenThree']
const TEXT = NAMES.map((name, k) => `var v${k} = product.custom.${name};`).join('\n')

async function withProblems() {
  const engine = new FakeEngine()
  const h = harness(TEXT, { requests: engine.requests, identity: located(SCRIPT), language: 'javascript' })
  h.features.identityChanged()
  const problems: Problem[] = NAMES.map((name) => {
    const start = TEXT.indexOf(name)
    return { code: 'unknown_attribute', severity: 'warning', start, end: start + name.length, line: 1, column: start + 1, args: { name, type: 'Product' } }
  })
  engine.last('problems').resolve({ ...READY, problems })
  await settle()
  /** The text under each underline drawn now. */
  const under = () => h.ui.underlinesNow().map((each) => h.model.buffer.slice(each.from, each.to))
  assert.deepEqual(under(), NAMES)
  return { h, under }
}

test('a replace all keeps every underline on its text', async () => {
  const { h, under } = await withProblems()
  const session = new FindSession(h.model)
  session.start('replace')
  session.search('product', { caseSensitive: true, wholeWord: false })
  session.finder.replacement = 'basketProduct'
  session.summary()
  assert.equal(session.replaceAll().replaced, 3)
  assert.deepEqual(under(), NAMES, 'each underline moved with its line')
  h.model.undo()
  assert.deepEqual(under(), NAMES, 'and back with the undo')
})

test('commenting and uncommenting lines keeps every underline on its text', async () => {
  const { h, under } = await withProblems()
  h.model.setSelection({ line: 0, col: 0 }, { line: 2, col: 3 })
  toggleComment(h.model, { kind: 'line', token: '//' })
  assert.ok(h.model.buffer.line(1).startsWith('// var'))
  assert.deepEqual(under(), NAMES)
  toggleComment(h.model, { kind: 'line', token: '//' })
  assert.deepEqual(under(), NAMES)
  toggleComment(h.model, { kind: 'block', open: '<!--', close: '-->', pad: ' ' })
  assert.deepEqual(under(), NAMES, 'two tags around the lines, the text between untouched')
})

test('a move keeps the moved lines’ underlines and drops the passed-over line’s at once', async () => {
  const { h, under } = await withProblems()
  h.model.setSelection({ line: 1, col: 4 })
  moveLines(h.model, -1)
  assert.equal(h.model.buffer.line(0), 'var v1 = product.custom.gardenTwo;')
  assert.deepEqual(under().sort(), ['gardenThree', 'gardenTwo'], 'the line passed over had its underline taken off, never left on other text')
  moveLines(h.model, 1)
  assert.deepEqual(under().sort(), ['gardenThree', 'gardenTwo'])
})

test('an opener wrapping a selection keeps the underline inside it', async () => {
  const { h, under } = await withProblems()
  h.model.typingAid = new PairAid(h.model, { contextAt: () => 'code', language: () => 'javascript' })
  const start = h.model.buffer.line(0).indexOf('product')
  h.model.setSelection({ line: 0, col: start }, { line: 0, col: h.model.buffer.line(0).length - 1 })
  h.model.type('(')
  assert.equal(h.model.buffer.line(0), 'var v0 = (product.custom.gardenOne);')
  assert.deepEqual(under(), NAMES)
})
