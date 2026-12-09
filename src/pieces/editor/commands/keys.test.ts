// The commands' keys as spike S13 found them on a Spanish layout: what each matches, what it leaves
// alone (AltGr text, Orca's own Ctrl+P and Ctrl+K), and the key handler's order with the language
// features': an open pop-up takes Escape first, the next Escape closes the find bar.
import { assert, test } from 'orca/testing'
import { FakeEngine, harness, located, READY, settle } from '../features/testing'
import type { Completion, CompletionItem } from '../../engine/protocol'
import { commandKeyHandler, type CommandKeyEvent } from './dom'
import { commandKey, type CommandPress, type EditorCommand } from './keys'

const press = (key: string, mods: Partial<Omit<CommandPress, 'key'>> = {}): CommandPress => ({ key, code: '', ctrl: false, meta: false, alt: false, shift: false, ...mods })

test('each command has its key, Ctrl on Windows and Cmd on a Mac', () => {
  const cases: [CommandPress, EditorCommand][] = [
    [press('f', { ctrl: true }), 'find'],
    [press('F', { ctrl: true }), 'find'],
    [press('h', { ctrl: true }), 'replace'],
    [press('g', { ctrl: true }), 'gotoLine'],
    [press('/', { ctrl: true, code: 'Slash' }), 'toggleComment'],
    // A Spanish layout: `/` is Shift+7, so it arrives with Ctrl+Shift and code Digit7.
    [press('/', { ctrl: true, shift: true, code: 'Digit7' }), 'toggleComment'],
    [press('/', { ctrl: true, code: 'NumpadDivide' }), 'toggleComment'],
    [press('ArrowUp', { alt: true }), 'moveUp'],
    [press('ArrowDown', { alt: true }), 'moveDown'],
    [press('ArrowDown', { alt: true, shift: true }), 'duplicateDown']
  ]
  for (const [key, command] of cases) assert.equal(commandKey(key, false), command, JSON.stringify(key))
  assert.equal(commandKey(press('f', { meta: true }), true), 'find')
  assert.equal(commandKey(press('/', { meta: true }), true), 'toggleComment')
  assert.equal(commandKey(press('f', { ctrl: true }), true), null, 'Ctrl on a Mac is not the command key')
})

test('AltGr text, Orca’s own shortcuts and other keys are left alone', () => {
  // AltGr is Ctrl+Alt on Windows: Ctrl+Alt+F or Ctrl+Alt+7 types text on some layouts.
  assert.equal(commandKey(press('f', { ctrl: true, alt: true }), false), null)
  assert.equal(commandKey(press('/', { ctrl: true, alt: true, code: 'Digit7' }), false), null)
  assert.equal(commandKey(press('ArrowUp', { ctrl: true, alt: true }), false), null)
  assert.equal(commandKey(press('p', { ctrl: true }), false), null, 'Ctrl+P is Orca’s')
  assert.equal(commandKey(press('k', { ctrl: true }), false), null, 'Ctrl+K is Orca’s')
  assert.equal(commandKey(press('f', { ctrl: true, shift: true }), false), null, 'Ctrl+Shift+F is Orca’s')
  assert.equal(commandKey(press('g', { ctrl: true, shift: true }), false), null, 'Ctrl+Shift+G is Orca’s')
  assert.equal(commandKey(press('ArrowUp', { alt: true, shift: true }), false), null)
  assert.equal(commandKey(press('ArrowUp'), false), null)
  assert.equal(commandKey(press('/'), false), null, 'a plain slash is typed')
  assert.equal(commandKey(press('7', { ctrl: true, shift: true, code: 'Digit7' }), false), null)
})

const item = (label: string): CompletionItem => ({ label, kind: 'method', detail: null, id: `dw:${label}` })
const completion = (items: CompletionItem[], start: number, end: number): { index: 'ready'; error: null; completion: Completion } => ({
  ...READY,
  completion: { context: 'member', range: { start, end }, items, truncated: false, guessed: false }
})

test('Escape with a pop-up and the find bar both open: the pop-up closes first, the bar on the next press', async () => {
  const engine = new FakeEngine()
  const h = harness('basket‸', { requests: engine.requests, identity: located('cartridges/app/cartridge/scripts/a.js'), language: 'javascript' })
  const bar = { isOpen: true, closed: 0, close() { this.isOpen = false; this.closed++ } }
  const ran: EditorCommand[] = []
  // The surface's dispatch: its key handlers in the order app.ts adds them, the features' first.
  const handlers: ((event: CommandKeyEvent) => boolean)[] = [
    (event) => h.features.keyDown({ key: event.key, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey, shift: event.shiftKey }),
    commandKeyHandler({ bar, run: (command) => ran.push(command), isMac: false })
  ]
  let stopped = 0
  const key = (name: string, mods: Partial<CommandKeyEvent> = {}) =>
    handlers.some((handler) => handler({ key: name, code: '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, stopPropagation: () => stopped++, ...mods }))
  h.type('.')
  const at = h.offset()
  engine.last('complete').resolve(completion([item('getTotal'), item('getName')], at, at))
  await settle()
  assert.ok(h.ui.now().list, 'the completion list is open')
  assert.equal(key('Escape'), true)
  assert.equal(h.ui.now().list, null, 'the first Escape closes the pop-up')
  assert.equal(bar.isOpen, true, 'and leaves the bar open')
  assert.equal(key('Escape'), true)
  assert.equal(bar.isOpen, false, 'the second closes the bar')
  assert.equal(stopped, 1, 'it stays in the editor')
  assert.equal(key('Escape'), false, 'with nothing open, Escape goes on as before')
  // A list's arrows are the list's; Alt+arrows are the commands'.
  h.type('g')
  engine.last('complete').resolve(completion([item('getTotal'), item('getName')], at, h.offset()))
  await settle()
  assert.equal(key('ArrowDown'), true)
  assert.deepEqual(ran, [])
  assert.equal(key('ArrowDown', { altKey: true }), true)
  assert.deepEqual(ran, ['moveDown'])
})
