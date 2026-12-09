// The find bar's DOM through a stand-in document: what it opens with, its keys in the fields (Enter
// and Shift+Enter, Enter in the replacement, Escape), the count it records as seen, a replace all
// refused after an outside write said in the bar in both languages, the replace part toggled, a
// read-only file, and go to line.
import { assert, test } from 'orca/testing'
import { format } from '../../../core/i18n'
import { messages } from '../i18n'
import type { SurfaceView } from '../surface/view'
import { FindBar, type Word } from './bar'
import { FindSession } from './session'
import { FakeView, installDom, type FakeElement } from './testing'

const words = (locale: 'en' | 'es'): Word => (key, vars) => format(messages[locale][key], vars)

function setup(text: string, options: { locale?: 'en' | 'es'; readOnly?: boolean } = {}) {
  const dom = installDom()
  const view = new FakeView(dom.document, text, 'javascript', { readOnly: options.readOnly })
  const session = new FindSession(view.model)
  const bar = new FindBar(view as unknown as SurfaceView, session, words(options.locale ?? 'en'), false)
  const root = bar.element as unknown as FakeElement
  const inputs = root.findAll('ed-fb-input')
  const parts = {
    query: inputs[0],
    replacement: inputs[1],
    goto: inputs[2],
    count: root.find('ed-fb-count') as FakeElement,
    note: root.find('ed-fb-note') as FakeElement,
    gotoMessage: root.find('ed-fb-message') as FakeElement,
    expand: root.find('ed-fb-expand') as FakeElement,
    matchCase: root.find('ed-fb-option') as FakeElement,
    replaceAll: root.findAll('ed-fb-button').find((each) => each.textContent === words(options.locale ?? 'en')('replaceAll')) as FakeElement,
    rows: root.findAll('ed-fb-row')
  }
  return { dom, view, session, bar, root, parts, model: view.model }
}

test('Ctrl+F opens the bar on the word at the caret; Enter and Shift+Enter go to the next and previous match; Escape closes it', () => {
  const { dom, view, bar, root, parts, model } = setup('var total = 1;\ntotal += 2;\nreturn total;')
  try {
    model.setSelection({ line: 1, col: 2 })
    bar.open('find')
    assert.equal(root.shown, true)
    assert.equal(parts.query.value, 'total')
    assert.equal(dom.document.activeElement, parts.query, 'the query has the focus')
    assert.equal(parts.count.textContent, '3 of 3', 'the first match after the caret')
    assert.equal(parts.rows[1].hidden, true, 'no replace row in find')
    parts.query.dispatch('keydown', { key: 'Enter' })
    assert.equal(parts.count.textContent, '1 of 3', 'the next, wrapping')
    const back = parts.query.dispatch('keydown', { key: 'Enter', shiftKey: true })
    assert.equal(back.defaultPrevented, true)
    assert.deepEqual(model.selection.head, { line: 2, col: 12 })
    assert.equal(parts.count.textContent, '3 of 3')
    // Typing in the query searches from where the bar opened.
    parts.query.value = 'return'
    parts.query.dispatch('input')
    assert.equal(model.selectedText(), 'return')
    parts.matchCase.dispatch('click')
    assert.equal(parts.matchCase.getAttribute('aria-pressed'), 'true')
    const escape = parts.query.dispatch('keydown', { key: 'Escape' })
    assert.equal(escape.propagationStopped, true, 'the Escape stays in the bar')
    assert.equal(bar.isOpen, false)
    assert.equal(root.hidden, true)
    assert.equal(view.focused, 1, 'the focus goes back to the text')
  } finally {
    dom.restore()
  }
})

test('a refresh records the version counted: a replace all after an outside write is refused and said in the bar', () => {
  for (const locale of ['en', 'es'] as const) {
    const { dom, bar, parts, model } = setup('price\nprice\n', { locale })
    try {
      bar.open('replace')
      assert.equal(parts.rows[1].hidden, false, 'the replace row')
      parts.replacement.value = 'cost'
      parts.replacement.dispatch('input')
      // An agent rewrites the file before the next frame: the count shown is of the old text.
      model.replaceAll('price\nprice\nprice\n')
      parts.replaceAll.dispatch('click')
      assert.equal(model.text(), 'price\nprice\nprice\n', 'nothing replaced')
      assert.equal(parts.note.shown, true)
      assert.equal(parts.note.textContent, messages[locale].replaceAllRefused)
      assert.equal(parts.count.textContent, format(messages[locale].matchOf, { current: 1, total: 3 }), 'the count is of the text now')
      // The count now shown is of this text: the next press replaces, and the line goes.
      parts.replaceAll.dispatch('click')
      assert.equal(model.text(), 'cost\ncost\ncost\n')
      assert.equal(parts.note.shown, false)
    } finally {
      dom.restore()
    }
  }
})

test('the count is taken once per frame when the text changes, and Enter in the replacement replaces the match selected', () => {
  const { dom, bar, parts, model } = setup('a b a b a')
  try {
    model.setSelection({ line: 0, col: 0 })
    bar.open('replace')
    parts.query.value = 'a'
    parts.query.dispatch('input')
    parts.replacement.value = 'x'
    parts.replacement.dispatch('input')
    assert.equal(parts.count.textContent, '1 of 3')
    parts.replacement.dispatch('keydown', { key: 'Enter' })
    assert.equal(model.text(), 'x b a b a')
    assert.equal(parts.count.textContent, '1 of 2')
    model.setSelection({ line: 0, col: 9 })
    model.type(' a')
    bar.changed()
    bar.changed()
    assert.equal(dom.queue.frames.length, 1, 'one frame for any number of changes')
    dom.queue.flushFrames()
    assert.equal(parts.count.textContent, '3 matches')
  } finally {
    dom.restore()
  }
})

test('the replace part toggles; a read-only file opens find only, with replace disabled', () => {
  const editable = setup('one two one')
  try {
    editable.bar.open('find')
    editable.parts.expand.dispatch('click')
    assert.equal(editable.parts.rows[1].hidden, false)
    assert.equal(editable.parts.expand.getAttribute('aria-expanded'), 'true')
    assert.equal(editable.dom.document.activeElement, editable.parts.replacement, 'toggled open, the replacement has the focus')
    editable.parts.expand.dispatch('click')
    assert.equal(editable.parts.rows[1].hidden, true)
  } finally {
    editable.dom.restore()
  }
  const locked = setup('one two one', { readOnly: true })
  try {
    locked.bar.open('find')
    assert.equal(locked.parts.expand.disabled, true)
    assert.equal(locked.parts.replacement.disabled, true)
    const key = locked.parts.query.dispatch('keydown', { key: 'h', ctrlKey: true })
    assert.equal(key.defaultPrevented, false, 'Ctrl+H does nothing in a read-only file')
    assert.equal(locked.session.mode, 'find')
    assert.equal(locked.parts.replaceAll.disabled, true)
  } finally {
    locked.dom.restore()
  }
})

test('go to line: a place goes there and closes the bar; anything else says why', () => {
  const { dom, view, bar, parts } = setup('a\nb\nc\nd')
  try {
    bar.open('goto')
    assert.equal(parts.rows[0].hidden, true, 'no find row')
    assert.equal(parts.goto.placeholder, 'Line, or line:column (1 to 4)')
    parts.goto.value = 'x'
    parts.goto.dispatch('keydown', { key: 'Enter' })
    assert.equal(parts.gotoMessage.textContent, 'Not a line of this file')
    assert.equal(parts.goto.getAttribute('aria-invalid'), 'true')
    parts.goto.value = '3:1'
    parts.goto.dispatch('input')
    assert.equal(parts.gotoMessage.textContent, '')
    parts.goto.dispatch('keydown', { key: 'Enter' })
    assert.deepEqual(view.revealed, [{ line: 3, column: 1 }])
    assert.equal(bar.isOpen, false)
  } finally {
    dom.restore()
  }
})
