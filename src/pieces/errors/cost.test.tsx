// What drawing the errors view costs with many errors: each list is drawn a page at a time, an
// answer that changes nothing draws nothing, and the worker's event draws the view once.
import { afterEach, assert, mount, test, type TestPanel } from 'orca/testing'
import type { Role } from '../../core/instances'
import { MAX_ROWS, PAGE_SIZE } from '../../panel/ui'
import { treeCost, VIEW_BUDGET } from '../../panel/panel'
import type { ErrorRow, RoleErrors } from './protocol'
import { section } from './section'
import { orcaHost } from '../../core/test-support'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']
const NOW = Date.now()

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

/** 500 invented errors: 300 new, 200 seen, each with a few frames. */
function rows(extra = 0): ErrorRow[] {
  return Array.from({ length: 500 }, (_, i) => ({
    signature: `s${i}`,
    firstSeen: NOW - 3_600_000,
    lastSeen: NOW - i * 1000,
    count: i + 1 + (i === 0 ? extra : 0),
    markedAt: i < 300 ? null : NOW - 1000,
    message: `TypeError: value ${i} is undefined in <code> for order #`,
    logger: 'custom.Cart',
    pipeline: 'Cart-Show',
    level: 'ERROR',
    frames: [{ file: `app_example/cartridge/scripts/s${i}.js`, function: 'run', line: 12, openable: true, path: `cartridges/app_example/cartridge/scripts/s${i}.js` }]
  }))
}

test('500 errors: a page of each list drawn, few nodes, one draw per change and none for an unchanged answer', async () => {
  let extra = 0
  const answer = (role: Role): RoleErrors => ({ role, state: 'ready', reading: false, lastRead: NOW, error: null, missedSince: null, intervalMinutes: 5, rows: rows(extra) })
  let draws = 0
  const started = performance.now()
  panel = await mount(
    {
      setup: section.setup,
      default: () => {
        draws++
        return section.render('en')
      }
    },
    { host: orcaHost({ capabilities: CAPABILITIES, requests: { 'errors.list': ({ role }: { role: Role }) => answer(role) } }) }
  )
  const firstMs = performance.now() - started
  assert.deepEqual(panel.errors, [])
  // A page of the new errors, each a rich row in a list item; the seen ones are folded away.
  assert.equal(panel.findAll({ type: 'ListItem' }).length, PAGE_SIZE)
  assert.ok(panel.find({ type: 'Button', text: `Show ${300 - PAGE_SIZE} more` }))
  const nodes = JSON.stringify(panel.tree()).split('"type"').length - 1

  // The worker says something changed, but the answer is the same: nothing is drawn.
  let before = draws
  await panel.post('errors.changed', { role: 'sandbox', newCount: 300 })
  const unchanged = draws - before

  // A changed answer draws once.
  extra = 1
  before = draws
  const postStarted = performance.now()
  await panel.post('errors.changed', { role: 'sandbox', newCount: 300 })
  const postMs = performance.now() - postStarted
  const changed = draws - before

  console.log(`errors cost: first draw ${firstMs.toFixed(1)} ms, ${nodes} nodes; changed event ${postMs.toFixed(1)} ms, ${changed} draw(s); unchanged event ${unchanged} draw(s)`)
  assert.equal(unchanged, 0)
  assert.equal(changed, 1)
  assert.ok(nodes < 1500, `${nodes} nodes`)
})

test('the fullest view: 500 errors with both lists shown to their cap, a failed read and missed entries, under the budget by Orca’s measure', async () => {
  const long = (role: Role): RoleErrors => ({
    role,
    state: 'ready',
    reading: false,
    lastRead: NOW,
    error: 'b2c_timeout',
    missedSince: NOW - 3_600_000,
    intervalMinutes: 5,
    rows: rows().map((row) => ({ ...row, message: `${row.message} ${'word '.repeat(52)}`.slice(0, 290) }))
  })
  panel = await mount({ setup: section.setup, default: () => section.render('en') }, { host: orcaHost({ capabilities: CAPABILITIES, requests: { 'errors.list': ({ role }: { role: Role }) => long(role) } }) })
  for (;;) {
    const more = panel.findAll({ type: 'Button' }).find((button) => /^Show \d+ more$/.test(button.text))
    if (!more) break
    await panel.press(more)
  }
  await panel.toggle({ type: 'Collapsible', label: 'Seen (200)' })
  for (;;) {
    const more = panel.findAll({ type: 'Button' }).find((button) => /^Show \d+ more$/.test(button.text))
    if (!more) break
    await panel.press(more)
  }
  // Both lists to their cap: the new errors and the seen ones, each row a list item.
  assert.equal(panel.findAll({ type: 'ListItem' }).length, 2 * MAX_ROWS)
  const cost = treeCost(panel.tree())
  console.log(`errors at the cap: ${2 * MAX_ROWS} rows, ${Math.round(cost.bytes / 1024)} KiB and ${cost.nodes} nodes by Orca's measure`)
  assert.ok(cost.bytes < VIEW_BUDGET.bytes && cost.nodes < VIEW_BUDGET.nodes)
})
