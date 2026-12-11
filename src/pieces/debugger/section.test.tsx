// The debugger's view inside the plugin's panel, over a stubbed worker: each state it draws, the
// breakpoints opened in the editor or removed, *Add breakpoint here* on the call stack, and what
// its controls ask the worker.
import { messages as pieceMessages } from './i18n'
import { NOTICE_MAX_CHARS } from '../../panel/ui'
import { afterEach, assert, mockHost, mount, test, type TestPanel } from 'orca/testing'
import * as panelModule from '../../panel/panel'
import { READY_STATUS } from '../../panel/scenarios'
import type { DebuggerState, Variable } from './protocol'
import { scenarios } from './scenarios'
import { MAX_CHILDREN, resetView, shortNames, wordReason } from './section'
import { ORCA_LIMITS, treeCost } from '../../panel/panel'
import { PAGE_SIZE } from '../../panel/ui'
import { refusedAnswer } from '../../core/refusal'
import { orcaHost } from '../../core/test-support'
import { row as rowOf } from '../../panel/testing'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']
const PAGE = 'cartridges/app_example/cartridge/controllers/Page.js'

type Requests = NonNullable<Parameters<typeof mockHost>[0]>['requests']

async function open(requests: Requests, locale = 'en', plugin: Record<string, unknown> = {}): Promise<TestPanel> {
  panel = await mount(panelModule, {
    host: orcaHost({ capabilities: CAPABILITIES, requests: { 'core.status': () => READY_STATUS, ...requests } }),
    persisted: { plugin: { view: 'debugger', ...plugin } },
    locale
  })
  return panel
}

function stateOf(name: keyof typeof scenarios): DebuggerState {
  return (scenarios[name].requests?.['debugger.state'] as () => DebuggerState)()
}

function requested(target: TestPanel, name: string): unknown[] {
  return target.host.calls
    .filter((call) => call.method === 'plugin.request')
    .map((call) => call.params as { name?: string; input?: unknown })
    .filter((params) => params.name === name)
    .map((params) => params.input)
}

test('idle: the state, a start button, and an empty list of breakpoints that says where they are set', async () => {
  const target = await open(scenarios.debugger.requests)
  assert.deepEqual(target.errors, [])
  assert.ok(target.find({ type: 'Badge', text: 'Not started' }))
  assert.ok(target.find({ type: 'Button', text: 'Start' }))
  assert.equal(target.find({ type: 'EmptyState' })?.props.description, 'Set them in the editor: F9, or a click beside a line.')
  assert.equal(target.find({ type: 'Button', text: 'Continue' }), null, 'nothing to continue')
  assert.equal(target.find({ type: 'Button', text: 'Remove all breakpoints' }), null, 'nothing to remove')
  // No list of scripts and no script's lines: breakpoints are set in the editor.
  assert.equal(target.find({ type: 'Tree' }), null)
  assert.equal(target.find({ type: 'Table' }), null)
  assert.deepEqual([...requested(target, 'debugger.scripts'), ...requested(target, 'debugger.source')], [])
  await target.press({ type: 'Button', text: 'Start' })
  assert.equal(requested(target, 'debugger.start').length, 1)
})

test('attached: each breakpoint a row with whether the sandbox set it, told apart by the shortest path', async () => {
  const target = await open(scenarios.debuggerAttached.requests)
  assert.ok(target.find({ type: 'Badge', text: 'Attached' }))
  assert.ok(target.find({ type: 'Text', text: 'Waiting for a request to reach a breakpoint.' }))
  assert.ok(target.find({ type: 'Button', text: 'Stop' }))
  assert.ok(target.find({ type: 'Collapsible', label: 'Breakpoints (4)' }))
  for (const row of ['app_example/…/Page.js:11', 'app_example/…/Page.js:24', 'app_example_base/…/Page.js:30', 'pageHelpers.js:7']) assert.ok(target.find(rowOf(row)), row)
  // The path under the name, whole: the list cuts it.
  assert.equal(target.find(rowOf('pageHelpers.js:7'))?.text.endsWith('cartridges/app_example/cartridge/scripts/helpers/pageHelpers.js'), true)
  assert.ok(target.find({ type: 'Badge', text: 'Not set' }), 'a refused line says so, in words')
  assert.equal(target.findAll({ type: 'Badge', text: 'Set' }).length, 3)
  // Removing them all is with the breakpoints, in words, never a bare icon in the view's header.
  assert.equal(target.find({ type: 'IconButton', label: 'Remove all breakpoints' }), null)
  const removeAll = target.find({ type: 'Button', text: 'Remove all breakpoints' })
  const list = target.find({ type: 'Collapsible', label: 'Breakpoints (4)' })
  assert.ok(removeAll && list && removeAll.path.startsWith(`${list.path}/`), 'in the Breakpoints section')
  await target.press({ type: 'Button', text: 'Remove all breakpoints' })
  assert.equal(requested(target, 'debugger.clearBreakpoints').length, 1)
})

test('a breakpoint pressed shows its actions under the list: open it in the editor at its line, or remove it', async () => {
  const target = await open({ ...scenarios.debuggerAttached.requests, 'debugger.open': () => ({ opened: true }) })
  assert.equal(target.find({ type: 'Button', text: 'Open in editor' }), null, 'nothing pressed, no actions')
  await target.press(rowOf('app_example/…/Page.js:24'))
  assert.equal(target.persisted.plugin.debuggerBreakpoint, PAGE + ':24')
  assert.equal(target.find(rowOf('app_example/…/Page.js:24'))?.props.current, true)
  await target.press({ type: 'Button', text: 'Open in editor' })
  assert.deepEqual(requested(target, 'debugger.open').at(-1), { path: PAGE, line: 24 })
  await target.press({ type: 'Button', text: 'Remove' })
  assert.deepEqual(requested(target, 'debugger.setBreakpoints').at(-1), { path: PAGE, lines: [11] })
  assert.equal(target.persisted.plugin.debuggerBreakpoint, null)
  // Pressed again, a row lets its actions go.
  await target.press(rowOf('pageHelpers.js:7'))
  await target.press(rowOf('pageHelpers.js:7'))
  assert.equal(target.find({ type: 'Button', text: 'Open in editor' }), null)
  assert.deepEqual(target.errors, [])
})

test('the breakpoint scenario draws the actions of the one it presses', async () => {
  const target = await open(scenarios.debuggerBreakpoint.requests, 'en', scenarios.debuggerBreakpoint.persisted?.plugin)
  assert.ok(target.find({ type: 'Button', text: 'Open in editor' }))
  assert.ok(target.find({ type: 'Button', text: 'Remove' }))
})

test('review: Evaluate while halted with no frames sends the expression alone, never frameId: undefined', async () => {
  const halted = { ...stateOf('debuggerHalted'), frames: [] }
  const target = await open({ ...scenarios.debuggerHalted.requests, 'debugger.state': () => halted, 'debugger.evaluate': () => ({ result: 'GET', reference: 0 }) })
  await target.type({ type: 'Input', label: 'Expression' }, 'req.httpMethod', { submit: true })
  assert.deepEqual(requested(target, 'debugger.evaluate'), [{ expression: 'req.httpMethod' }])
  assert.ok(target.find({ text: 'GET' }), 'answered, not refused')
  assert.deepEqual(target.errors, [])
})

test('opening a scope with thousands of variables draws the first ones and says how many more', async () => {
  const many: Variable[] = Array.from({ length: MAX_CHILDREN + 300 }, (_, i) => ({ name: `[${i}]`, value: `value ${i}`, reference: 0, expensive: false }))
  const target = await open({
    ...scenarios.debuggerHalted.requests,
    'debugger.variables': (input: { frameId?: number; reference?: number }) =>
      typeof input.frameId === 'number' ? (scenarios.debuggerHalted.requests?.['debugger.variables'] as () => Variable[])() : many
  })
  await target.expand({ type: 'Tree', label: 'Variables' }, 'f70000/0')
  const tree = JSON.stringify(target.tree())
  assert.ok(tree.includes(`[${MAX_CHILDREN - 1}]`))
  assert.ok(!tree.includes(`"[${MAX_CHILDREN}]"`))
  assert.ok(tree.includes('300 more not shown'))
})

test('halted: continue and the steps, the threads, the call stack with Add breakpoint here, scopes on demand, evaluate', async () => {
  const variables: Record<number, Variable[]> = { 1: [{ name: 'req', value: '[object Object]', reference: 5, expensive: false }] }
  const target = await open({
    ...scenarios.debuggerHalted.requests,
    'debugger.variables': (input: { frameId?: number; reference?: number }) =>
      typeof input.frameId === 'number' ? (scenarios.debuggerHalted.requests?.['debugger.variables'] as () => Variable[])() : (variables[input.reference ?? 0] ?? []),
    'debugger.evaluate': () => ({ result: 'GET', reference: 0 }),
    'debugger.step': () => ({ ...stateOf('debuggerHalted'), status: 'attached', frames: [] }),
    'debugger.open': () => ({ opened: true }),
    'debugger.stack': () => stateOf('debuggerHalted').frames,
    'debugger.breakpoint': () => stateOf('debuggerHalted')
  })
  assert.ok(target.find({ type: 'Badge', text: 'Halted' }))
  assert.ok(target.find({ type: 'Button', text: 'Continue' }))
  for (const label of ['Step over', 'Step in', 'Step out']) assert.ok(target.find({ role: 'button', label }), label)
  for (const thread of ['Thread 7', 'Thread 9']) assert.ok(target.find(rowOf(thread)), thread)
  assert.equal(target.find(rowOf('Thread 9'))?.props.disabled, true, 'a running thread has no stack to show')
  // Each frame: its function, then its file and line.
  assert.equal(target.find(rowOf('show()'))?.text.endsWith('Page.js:11'), true)
  assert.equal(target.find(rowOf('next()'))?.text.endsWith('route.js:83'), true)
  assert.ok(target.find({ type: 'Collapsible', label: 'Call stack (3)' }))
  // The frame shown (the top one) holds a breakpoint already.
  assert.equal(target.find({ type: 'Button', text: 'Breakpoint here' })?.props.disabled, true)
  // The top frame's scopes are read at once, without values; a scope's variables only when opened.
  assert.deepEqual(requested(target, 'debugger.variables'), [{ frameId: 70000 }])
  await target.expand({ type: 'Tree', label: 'Variables' }, 'f70000/0')
  assert.deepEqual(requested(target, 'debugger.variables').at(-1), { reference: 1 })
  assert.ok(JSON.stringify(target.tree()).includes('[object Object]'))
  // Pressing a frame picks it and opens its file; its line takes a breakpoint.
  await target.press(rowOf('next()'))
  assert.deepEqual(requested(target, 'debugger.open').at(-1), { frameId: 70001 })
  assert.deepEqual(requested(target, 'debugger.variables').at(-1), { frameId: 70001 })
  assert.equal(target.find(rowOf('next()'))?.props.current, true)
  await target.press({ type: 'Button', text: 'Add breakpoint here' })
  assert.deepEqual(requested(target, 'debugger.breakpoint').at(-1), { path: 'cartridges/modules/server/route.js', line: 83, on: true })
  await target.type({ type: 'Input', label: 'Expression' }, 'req.httpMethod', { submit: true })
  assert.deepEqual(requested(target, 'debugger.evaluate').at(-1), { expression: 'req.httpMethod', frameId: 70001 })
  assert.ok(target.find({ text: 'GET' }))
  await target.press({ role: 'button', label: 'Step over' })
  assert.deepEqual(requested(target, 'debugger.step').at(-1), { kind: 'over' })
  assert.ok(target.find({ type: 'Badge', text: 'Attached' }), 'the answer redraws the view')
})

test('failed: the reason in a compact notice with Retry; the adapter’s own words folded under Details', async () => {
  const target = await open(scenarios.debuggerFailed.requests)
  assert.ok(target.find({ type: 'Badge', text: 'Failed' }))
  assert.match(target.summary().join('\n'), /Session failed/)
  assert.ok(target.find({ text: 'The sandbox refused the debugger.' }))
  assert.ok(target.find({ type: 'Collapsible', label: 'Details' }))
  assert.ok(JSON.stringify(target.tree()).includes('Script debugger is not enabled'))
  await target.press({ type: 'Button', text: 'Retry' })
  assert.equal(requested(target, 'debugger.start').length, 1)
})

test('a sandbox that is not ready says so in one line that leads to the setup, and the start is disabled', async () => {
  const target = await open(scenarios.debuggerSandboxNotReady.requests)
  assert.ok(target.find({ text: 'Sandbox not set up' }))
  assert.equal(target.find({ type: 'Callout' }), null, 'the status line says it already: no callout')
  assert.equal(target.find({ type: 'Button', text: 'Start' })?.props.disabled, true)
  await target.press({ type: 'Button', text: 'Open setup' })
  assert.equal(target.persisted.plugin.view, 'setup')
})

test('an ended session says when the sandbox did not confirm the disconnect', async () => {
  const target = await open({ ...scenarios.debugger.requests, 'debugger.state': (): DebuggerState => ({ ...stateOf('debugger'), status: 'ended', reason: 'disconnect_unconfirmed' }) })
  assert.ok(target.find({ text: 'Leaving was not confirmed: the next start cleans up.' }))
  // A clean end says only that it ended.
  panel?.unmount()
  const clean = await open({ ...scenarios.debugger.requests, 'debugger.state': (): DebuggerState => ({ ...stateOf('debugger'), status: 'ended' }) })
  assert.ok(clean.find({ type: 'Badge', text: 'Ended' }))
  assert.equal(clean.find({ text: /not confirmed/ }), null)
})

test('the worker’s posts redraw the view', async () => {
  const target = await open(scenarios.debugger.requests)
  target.post('debugger.state', stateOf('debuggerHalted'))
  await target.settled()
  assert.ok(target.find({ type: 'Badge', text: 'Halted' }))
})

test('in Spanish', async () => {
  const target = await open(scenarios.debuggerHalted.requests, 'es-ES')
  assert.ok(target.find({ type: 'Button', text: 'Continuar' }))
  assert.ok(target.find({ type: 'Button', text: 'Detener' }))
  for (const label of ['Saltar', 'Entrar', 'Salir']) assert.ok(target.find({ role: 'button', label }), label)
  assert.ok(target.find({ type: 'Button', text: 'Hay un punto aquí' }))
  assert.ok(target.find({ type: 'Badge', text: 'Detenido' }))
  assert.ok(target.find({ type: 'Collapsible', label: 'Pila de llamadas (3)' }))
  assert.equal(wordReason('es', 'launch_failed'), 'El sandbox ha rechazado el depurador.')
  assert.equal(wordReason('es', 'credentials_missing'), 'dw.json no tiene client id y secret para ese entorno.')
  // The sandbox dropping the debugger client is said in the plugin's words, in both languages,
  // true whether the debugger was turned off or another session took the client over.
  assert.equal(wordReason('en', 'debugger_disabled'), 'The sandbox dropped this debugger: turned off, or taken over. Start again.')
  assert.equal(wordReason('es', 'debugger_disabled'), 'El sandbox cortó el depurador: apagado o tomado por otro. Vuelve a iniciar.')
})

test('short names keep a file’s own name and add only what tells two apart', () => {
  assert.deepEqual(shortNames(['a/b/c/Page.js', 'x/b/c/Page.js', 'a/b/helper.js', 'a/c/Page2.js']), {
    'a/b/c/Page.js': 'a/…/Page.js',
    'x/b/c/Page.js': 'x/…/Page.js',
    'a/b/helper.js': 'helper.js',
    'a/c/Page2.js': 'Page2.js'
  })
  assert.deepEqual(shortNames(['one/Page.js', 'two/Page.js']), { 'one/Page.js': 'one/Page.js', 'two/Page.js': 'two/Page.js' })
})

test('every scenario of the piece draws its view without an error', async () => {
  for (const [name, scenario] of Object.entries(scenarios)) {
    panel = await mount(panelModule, {
      host: orcaHost({ capabilities: CAPABILITIES, ...scenario, requests: { 'core.status': () => READY_STATUS, ...scenario.requests } }),
      persisted: { plugin: { view: 'debugger', ...scenario.persisted?.plugin } }
    })
    assert.deepEqual(panel.errors, [], name)
    assert.deepEqual(panel.warnings, [], name)
    panel.unmount()
    panel = undefined
  }
})

test('every text the view draws fits two lines of a 300 px sidebar, in both languages', () => {
  // Notifications, status bar items and command replies are not drawn in the panel.
  const notDrawn = /^(reply|notify|notice|bar|cmd)|^statusTooltip$|^notReadyBody$/
  for (const language of ['en', 'es'] as const) {
    for (const [key, value] of Object.entries(pieceMessages[language])) {
      if (!notDrawn.test(key)) assert.ok(value.length <= NOTICE_MAX_CHARS, `${language} ${key}: ${value.length} characters`)
    }
  }
})

/** 300 breakpoints over 30 files of a cartridge. */
function crowded() {
  const breakpoints = Array.from({ length: 30 }, (_, f) => ({
    path: `cartridges/app_big/cartridge/scripts/file${String(f).padStart(3, '0')}.js`,
    lines: Array.from({ length: 10 }, (_, l) => ({ line: l * 10 + 1, verified: true }))
  }))
  const state: DebuggerState = { ...stateOf('debuggerAttached'), breakpoints }
  return { state, requests: { ...scenarios.debuggerAttached.requests, 'debugger.state': () => state } }
}

test('300 breakpoints: a page of rows, then Show more up to the cap; a reset draws one page again and lets the pressed one go', async () => {
  const { requests } = crowded()
  const target = await open(requests, 'en', { debuggerBreakpoint: 'cartridges/app_big/cartridge/scripts/file000.js:1' })
  assert.deepEqual(target.errors, [])
  const rows = () => target.findAll({ type: 'ListItem' }).length
  assert.equal(rows(), PAGE_SIZE)
  assert.ok(target.find({ type: 'Collapsible', label: 'Breakpoints (300)' }))
  for (let page = 1; page < 4; page += 1) await target.press({ type: 'Button', text: `Show ${300 - page * PAGE_SIZE} more` })
  assert.equal(rows(), 4 * PAGE_SIZE)
  // At the cap, one line says how many are not drawn.
  assert.ok(target.find({ text: '200 more not shown' }))
  assert.ok(target.find({ type: 'Button', text: 'Open in editor' }))
  // The reset closes what is open, kept or not; the breakpoints stay.
  resetView()
  await target.settled()
  assert.equal(rows(), PAGE_SIZE)
  assert.equal(target.persisted.plugin.debuggerBreakpoint, null)
  assert.ok(target.find({ type: 'Button', text: `Show ${300 - PAGE_SIZE} more` }))
})

test('variables whose values are control characters: the guard stops the view before Orca would, and the reset folds them', async () => {
  // 300 variables, each 400 characters that JSON writes as 6 each: one scope open is past the budget.
  const values: Variable[] = Array.from({ length: 300 }, (_, i) => ({ name: `v${i}`, value: '\u0001'.repeat(400), reference: 100 + i, expensive: false }))
  const target = await open({
    ...scenarios.debuggerHalted.requests,
    'debugger.variables': (input: { frameId?: number; reference?: number }) => (typeof input.frameId === 'number' ? (scenarios.debuggerHalted.requests?.['debugger.variables'] as () => Variable[])() : values)
  })
  await target.expand({ type: 'Tree', label: 'Variables' }, 'f70000/0')
  assert.deepEqual(target.errors, [], 'Orca refused nothing')
  assert.match(target.summary().join('\n'), /Debugger is too large to draw/)
  assert.ok(treeCost(target.tree()).bytes < ORCA_LIMITS.bytes)
  await target.press({ role: 'button', text: 'Reset view' })
  assert.equal(target.find({ text: /too large/ }), null)
  assert.ok(target.find({ type: 'Tree', label: 'Variables' }), 'the scopes are read again, folded')
})

test('review round 4: a start the worker refuses reaches the view across Orca with its code, in its own words', async () => {
  const target = await open({ ...scenarios.debugger.requests, 'debugger.start': (() => refusedAnswer('sandbox_not_ready')) as never })
  await target.press({ type: 'Button', text: 'Start' })
  assert.ok(target.find({ text: 'The sandbox is not set up in dw.json.' }), target.summary().join(' | '))
  assert.equal(target.find({ text: /could not be completed/ }), null, 'not a generic failure')
})
