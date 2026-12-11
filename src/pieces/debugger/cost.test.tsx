// What drawing the debugger view costs at its fullest: halted with every list filled past its cap
// (threads, frames, breakpoints shown up to MAX_ROWS, a scope opened to MAX_CHILDREN of the longest
// values), measured by Orca's rule within the view's budget; and a post that changes nothing draws
// nothing.
import { afterEach, assert, mount, test, type TestPanel } from 'orca/testing'
import type { DebuggerState, Variable } from './protocol'
import { MAX_CHILDREN, section } from './section'
import * as panelModule from '../../panel/panel'
import { treeCost, VIEW_BUDGET } from '../../panel/panel'
import { READY_STATUS } from '../../panel/scenarios'
import { MAX_ROWS, PAGE_SIZE } from '../../panel/ui'
import { orcaHost } from '../../core/test-support'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']
const PATH = 'cartridges/app_example/cartridge/scripts/long.js'

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

const STATE: DebuggerState = { status: 'attached', reason: null, message: null, sandbox: 'ready', workspace: 'ok', workspaceId: 'w-example', breakpoints: [{ path: PATH, lines: [{ line: 10, verified: true }] }], threads: [], threadId: null, frames: [] }

/** A long invented path of a cartridge's script, `n` telling it apart. */
const longPath = (n: number) => `cartridges/app_example_storefront_with_a_long_name/cartridge/scripts/helpers/deeply/nested/folder/helperNumber${n}.js`

/** Halted, every list past its cap: 150 threads, 150 frames, 300 breakpoints in 30 files. */
const FULLEST: DebuggerState = {
  ...STATE,
  status: 'halted',
  threads: Array.from({ length: 150 }, (_, i) => ({ id: i + 1, name: `Thread ${i + 1} of a request with a long name`, halted: i % 2 === 0 })),
  threadId: 1,
  frames: Array.from({ length: 150 }, (_, i) => ({ id: 70_000 + i, name: `aFunctionWithAVeryLongNameIndeed${i}()`, file: `helperNumber${i}.js`, line: 1000 + i, path: longPath(i) })),
  breakpoints: Array.from({ length: 30 }, (_, f) => ({ path: longPath(f), lines: Array.from({ length: 10 }, (_, l) => ({ line: 1000 + l, verified: l % 3 === 0 ? true : l % 3 === 1 ? false : null })) }))
}
const SCOPES: Variable[] = [{ name: 'Local', value: '', reference: 1, expensive: false }]
/** More variables than are drawn, each value past what is drawn of one. */
const MANY: Variable[] = Array.from({ length: MAX_CHILDREN + 50 }, (_, i) => ({ name: `variableWithALongName${i}`, value: `${'v'.repeat(600)}`, reference: 10 + i, expensive: false }))

test('the fullest view: halted, every list at its cap and a scope open, within the view’s budget by Orca’s measure', async () => {
  panel = await mount(panelModule, {
    host: orcaHost({
      capabilities: CAPABILITIES,
      requests: {
        'core.status': () => READY_STATUS,
        'debugger.state': () => FULLEST,
        'debugger.variables': (input: { frameId?: number; reference?: number }) => (typeof input.frameId === 'number' ? SCOPES : MANY),
        'debugger.evaluate': () => ({ result: 'r'.repeat(2000), reference: 0 })
      }
    }),
    persisted: { plugin: { view: 'debugger', debuggerBreakpoint: `${longPath(0)}:1000` } }
  })
  assert.deepEqual(panel.errors, [])
  await panel.expand({ type: 'Tree', label: 'Variables' }, 'f70000/0')
  for (let shown = PAGE_SIZE; shown < MAX_ROWS; shown += PAGE_SIZE) await panel.press({ type: 'Button', text: `Show ${300 - shown} more` })
  await panel.type({ type: 'Input', label: 'Expression' }, 'basket', { submit: true })
  assert.equal(panel.find({ text: /too large/ }), null, 'the view draws')
  // Threads, frames and breakpoints, each at its cap.
  assert.equal(panel.findAll({ type: 'ListItem' }).length, 3 * MAX_ROWS)
  const tree = JSON.stringify(panel.find({ type: 'Tree', label: 'Variables' })?.props.items)
  assert.ok(tree.includes(`variableWithALongName${MAX_CHILDREN - 1}`))
  assert.ok(tree.includes('50 more not shown'))
  assert.ok(panel.find({ type: 'Button', text: 'Open in editor' }))
  const cost = treeCost(panel.tree())
  console.log(`debugger fullest view: ${Math.round(cost.bytes / 1024)} KiB and ${cost.nodes} nodes of ${VIEW_BUDGET.bytes / 1024} KiB and ${VIEW_BUDGET.nodes}`)
  assert.ok(cost.bytes < VIEW_BUDGET.bytes, `${cost.bytes} bytes`)
  assert.ok(cost.nodes < VIEW_BUDGET.nodes, `${cost.nodes} nodes`)
})

test('a post that changes nothing draws nothing; one that changes the session draws once', async () => {
  let state = STATE
  let draws = 0
  panel = await mount(
    {
      setup: section.setup,
      default: () => {
        draws++
        return section.render('en')
      }
    },
    { host: orcaHost({ capabilities: CAPABILITIES, requests: { 'debugger.state': () => state } }) }
  )
  assert.deepEqual(panel.errors, [])
  let before = draws
  await panel.post('debugger.state', state)
  assert.equal(draws - before, 0)
  before = draws
  state = { ...state, status: 'connecting' }
  await panel.post('debugger.state', state)
  assert.equal(draws - before, 1)
})
