// The commands' wiring (dom.ts) through a stand-in document and surface: the keys through the
// surface's handlers, the ranges each source draws, the matching bracket looked for only once the
// caret rests and the frame is idle (a key meanwhile calls it off, so typing never waits for a
// parse), and what dispose takes away. And the order app.ts starts them in: the features' key
// handler first, which the Escape test below shows is the order that works.
import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { format } from '../../../core/i18n'
import type { Language } from '../highlight/language'
import { messages } from '../i18n'
import type { SurfaceView } from '../surface/view'
import { FakeEngine, harness, located, READY, settle } from '../features/testing'
import type { Completion } from '../../engine/protocol'
import type { Word } from './bar'
import { commandKeyHandler, MATCH_DELAY_MS, startCommands, type CommandKeyEvent } from './dom'
import { FakeView, installDom } from './testing'

const word: Word = (key, vars) => format(messages.en[key], vars)
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function setup(text: string, language: Language = 'javascript') {
  const dom = installDom()
  const view = new FakeView(dom.document, text, language)
  const handle = startCommands({ view: view as unknown as SurfaceView, model: view.model, language: () => language, word })
  return { dom, view, handle, model: view.model }
}

test('the keys reach the commands through the surface’s handlers; Escape closes the bar and stays in the editor', () => {
  const { dom, view, handle, model } = setup('let x = 1;\nlet y = x;')
  try {
    assert.equal(dom.document.head.children.length, 1, 'the commands’ style')
    assert.equal(view.keyHandlers.length, 1)
    model.setSelection({ line: 1, col: 8 })
    assert.equal(view.key('f', { ctrlKey: true }).taken, true)
    assert.equal(handle.bar.isOpen, true)
    assert.deepEqual(view.rangeTexts('find'), ['0:4:x'])
    assert.deepEqual(view.rangeTexts('find-current'), ['1:8:x'], 'the match selected apart')
    const escape = view.key('Escape')
    assert.equal(escape.taken, true)
    assert.equal(escape.propagationStopped, true)
    assert.equal(handle.bar.isOpen, false)
    assert.deepEqual(view.rangeTexts('find'), [], 'no matches drawn once closed')
    assert.equal(view.key('Escape').taken, false, 'with the bar closed, Escape goes on')
    // The line commands.
    model.setSelection({ line: 1, col: 0 })
    view.key('/', { ctrlKey: true, shiftKey: true, code: 'Digit7' })
    assert.equal(model.buffer.line(1), '// let y = x;')
    view.key('ArrowUp', { altKey: true })
    assert.equal(model.text(), '// let y = x;\nlet x = 1;')
    view.key('ArrowDown', { altKey: true, shiftKey: true })
    assert.equal(model.text(), '// let y = x;\n// let y = x;\nlet x = 1;')
    view.key('g', { ctrlKey: true })
    assert.equal(handle.session.mode, 'goto')
  } finally {
    handle.dispose()
    dom.restore()
  }
})

test('the occurrences of the word at the caret are drawn where it stands; one alone is not', () => {
  const { dom, view, handle, model } = setup('total = total + 1;\nother = 2;')
  try {
    model.setSelection({ line: 0, col: 2 })
    assert.deepEqual(view.rangeTexts('occurrence'), ['0:0:total', '0:8:total'])
    model.setSelection({ line: 1, col: 2 })
    assert.deepEqual(view.rangeTexts('occurrence'), [])
  } finally {
    handle.dispose()
    dom.restore()
  }
})

test('while the find bar shows matches no occurrence is drawn, so no tint is laid over a match’s', () => {
  const { dom, view, handle, model } = setup('total = total + 1;\nother = total;')
  try {
    model.setSelection({ line: 0, col: 2 })
    assert.equal(view.rangeTexts('occurrence').length, 3, 'the word at the caret, everywhere')
    view.key('f', { ctrlKey: true })
    handle.session.search('total', { caseSensitive: false, wholeWord: true })
    const matches = [...view.rangeTexts('find'), ...view.rangeTexts('find-current')]
    assert.equal(matches.length, 3, 'a whole-word search finds every occurrence')
    assert.deepEqual(view.rangeTexts('occurrence'), [], 'no occurrence over the matches')
    handle.session.search('nowhere')
    assert.equal(view.rangeTexts('occurrence').length, 3, 'with no match, the occurrences come back')
    handle.session.search('total')
    view.key('Escape')
    assert.equal(handle.bar.isOpen, false)
    assert.equal(view.rangeTexts('occurrence').length, 3, 'with the bar closed, they come back')
    view.key('g', { ctrlKey: true })
    assert.equal(handle.session.mode, 'goto')
    assert.ok(handle.session.finder.matches().length > 0, 'the last search still has its matches')
    assert.equal(view.rangeTexts('occurrence').length, 3, 'go to line shows no matches: the occurrences are drawn')
  } finally {
    handle.dispose()
    dom.restore()
  }
})

test('the matching bracket is looked for once the caret rests and the frame is idle; a key meanwhile calls it off', async () => {
  const { dom, view, handle, model } = setup('f(a, [b]);')
  try {
    model.setSelection({ line: 0, col: 2 })
    assert.deepEqual(view.rangeTexts('bracket'), [], 'nothing looked for while the caret moves')
    assert.equal(handle.syntax.parses, 0, 'and nothing parsed')
    await wait(MATCH_DELAY_MS + 30)
    assert.equal(handle.syntax.parses, 0, 'the caret rested: it waits for the frame to be idle')
    assert.equal(dom.queue.idle.size, 1)
    // A key before the frame is idle calls the look off.
    model.setSelection({ line: 0, col: 7 })
    assert.equal(dom.queue.idle.size, 0, 'called off')
    await wait(MATCH_DELAY_MS + 30)
    dom.queue.flushIdle()
    assert.equal(handle.syntax.parses, 1)
    assert.deepEqual(view.rangeTexts('bracket'), ['0:7:]', '0:5:['], 'the bracket at the caret and its match')
    // A change of the text takes the match away at once.
    model.type('x')
    assert.deepEqual(view.rangeTexts('bracket'), [])
  } finally {
    handle.dispose()
    dom.restore()
  }
})

test('dispose takes the commands away: no key handled, no source, no aid, no bar', () => {
  const { dom, view, handle, model } = setup('a')
  handle.dispose()
  try {
    assert.equal(view.key('f', { ctrlKey: true }).taken, false)
    assert.equal(view.sources.size, 0)
    assert.equal(model.typingAid, null)
    assert.equal(dom.document.head.children.length, 0)
    assert.equal(view.root.children.length, 0)
  } finally {
    dom.restore()
  }
})

test('app.ts starts the language features before the commands, so their key handler runs first', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const source = readFileSync(join(here, '..', 'app.ts'), 'utf8')
  const features = source.indexOf('startFeatures({')
  const commands = source.indexOf('startCommands({')
  assert.ok(features > 0 && commands > 0, 'both are started')
  assert.ok(features < commands, 'the features first: an open pop-up takes Escape, Enter and the arrows before the commands')
})

test('in the other order, an Escape with a pop-up open would close the find bar under it', async () => {
  const engine = new FakeEngine()
  const h = harness('basket‸', { requests: engine.requests, identity: located('cartridges/app/cartridge/scripts/a.js'), language: 'javascript' })
  const bar = { isOpen: true, close() { this.isOpen = false } }
  const features = (event: CommandKeyEvent) => h.features.keyDown({ key: event.key, ctrl: false, meta: false, alt: false, shift: false })
  const commands = commandKeyHandler({ bar, run: () => {}, isMac: false })
  h.type('.')
  const at = h.offset()
  const answer: { index: 'ready'; error: null; completion: Completion } = {
    ...READY,
    completion: { context: 'member', range: { start: at, end: at }, items: [{ label: 'getTotal', kind: 'method', detail: null, id: 'dw:getTotal' }], truncated: false, guessed: false }
  }
  engine.last('complete').resolve(answer)
  await settle()
  assert.ok(h.ui.now().list)
  const escape: CommandKeyEvent = { key: 'Escape', code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, stopPropagation: () => {} }
  // The commands first: the bar closes and the pop-up stays open.
  ;[commands, features].some((handler) => handler(escape))
  assert.equal(bar.isOpen, false)
  assert.ok(h.ui.now().list, 'the pop-up the person was looking at is still open')
})
