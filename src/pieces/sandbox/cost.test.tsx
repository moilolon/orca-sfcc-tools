// What drawing the sandbox view costs with many workspaces: a long list is drawn a page at a time,
// a post that changes nothing draws nothing, and one that changes the state draws the view once;
// and its fullest state, every list drawn to its cap, stays within a view's budget.
import { afterEach, assert, mount, test, type TestPanel } from 'orca/testing'
import { MAX_ROWS, PAGE_SIZE } from '../../panel/ui'
import { treeCost, VIEW_BUDGET } from '../../panel/panel'
import type { SandboxStatus } from './protocol'
import { WATCHING } from './scenarios'
import { section } from './section'
import { orcaHost } from '../../core/test-support'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']

let panel: TestPanel | undefined
afterEach(() => panel?.unmount())

/** 200 workspaces: 150 of projects with a dw.json, 50 of others; the owner among the first. */
function many(): SandboxStatus {
  const workspaces = Array.from({ length: 200 }, (_, i) => ({
    id: `w-${i}`,
    name: `workspace-${String(i).padStart(3, '0')}`,
    branch: `feature/change-${i}`,
    local: i % 10 !== 9,
    inProject: i < 100,
    configured: i < 150,
    codeVersion: null,
    owner: false
  }))
  return { ...WATCHING, upload: { ...WATCHING.upload, workspaceId: 'w-0', workspaceName: 'workspace-000' }, workspaces: workspaces.map((w) => (w.id === 'w-0' ? { ...w, owner: true } : w)) }
}

test('200 workspaces: a page drawn, few nodes, one draw per changed post and none for an unchanged one', async () => {
  const status = many()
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
    { host: orcaHost({ capabilities: CAPABILITIES, requests: { 'sandbox.status': () => status } }) }
  )
  const firstMs = performance.now() - started
  assert.deepEqual(panel.errors, [])
  // A page of the listed workspaces is drawn, the rest behind *Show more*; those of projects with no
  // dw.json are not listed.
  assert.equal(panel.findAll({ type: 'IconButton', label: /^Upload from / }).length, PAGE_SIZE - panel.findAll({ type: 'Badge', text: 'Other machine' }).length)
  assert.ok(panel.find({ type: 'Button', text: `Show ${149 - PAGE_SIZE} more` }))
  const nodes = JSON.stringify(panel.tree()).split('"type"').length - 1

  // A post that changes nothing draws nothing.
  let before = draws
  await panel.post('sandbox.changed', many())
  const unchanged = draws - before

  // A post that changes the state draws once.
  before = draws
  const postStarted = performance.now()
  await panel.post('sandbox.changed', { ...many(), upload: { ...many().upload, files: 8 } })
  const postMs = performance.now() - postStarted
  const changed = draws - before

  console.log(`sandbox cost: first draw ${firstMs.toFixed(1)} ms, ${nodes} nodes; changed post ${postMs.toFixed(1)} ms, ${changed} draw(s); unchanged post ${unchanged} draw(s)`)
  assert.equal(unchanged, 0)
  assert.equal(changed, 1)
  assert.ok(nodes < 1500, `${nodes} nodes`)
})

test('the fullest view: every list drawn to its cap, the longest names, a failed upload and a problem, within the budget', async () => {
  const long = (i: number) => `workspace-with-a-long-name-${String(i).padStart(3, '0')}-${'x'.repeat(30)}`
  const base = many()
  const status: SandboxStatus = {
    ...base,
    upload: { ...base.upload, state: 'failed', reason: 'b2c_failed', workspaceName: long(0), codeVersion: `ws-${long(0)}`.slice(0, 50), restored: false },
    workspaces: Array.from({ length: 300 }, (_, i) => ({
      id: `w-${i}`,
      name: long(i),
      branch: `feature/ABC-${1000 + i}-${'a-long-branch-name-'.repeat(3)}`,
      local: i % 10 !== 9,
      inProject: true,
      configured: true,
      codeVersion: null,
      owner: i === 0
    })),
    pendingDeletes: 3,
    leftovers: Array.from({ length: 150 }, (_, i) => ({ workspaceId: `gone-${i}`, codeVersion: `ws-${long(i)}`.slice(0, 50), checkable: i % 3 !== 0 })),
    stuckDeletes: Array.from({ length: 150 }, (_, i) => `ws-${long(i)}`.slice(0, 50)),
    problem: { action: 'delete', code: 'b2c_failed' }
  }
  panel = await mount({ setup: section.setup, default: () => section.render('en') }, { host: orcaHost({ capabilities: CAPABILITIES, requests: { 'sandbox.status': () => status } }) })
  for (;;) {
    const more = panel.findAll({ type: 'Button' }).find((button) => /^Show \d+ more$/.test(button.text))
    if (!more) break
    await panel.press(more)
  }
  assert.equal(panel.findAll({ type: 'IconButton', label: /^Upload from / }).length + panel.findAll({ type: 'Badge', text: 'Other machine' }).length, MAX_ROWS)
  // The owner's row, the other workspaces' and the two lists of versions, each row a list item.
  assert.equal(panel.findAll({ type: 'ListItem' }).length, 1 + 3 * MAX_ROWS)
  // A choice waiting to be confirmed in each list.
  await panel.press({ type: 'IconButton', label: `Upload from ${long(1)}` })
  await panel.press({ type: 'IconButton', label: `Delete ${status.leftovers[1].codeVersion}` })
  await panel.press({ type: 'IconButton', label: `Forget ${status.stuckDeletes[2]}` })
  assert.deepEqual(panel.errors, [])
  assert.ok(panel.find({ type: 'Button', text: 'Deploy and upload' }) && panel.find({ type: 'Button', text: 'Delete version' }) && panel.find({ type: 'Button', text: 'Forget version' }))
  const cost = treeCost(panel.tree())
  console.log(`sandbox at the cap: ${Math.round(cost.bytes / 1024)} KiB and ${cost.nodes} nodes by Orca's measure`)
  assert.ok(cost.bytes < VIEW_BUDGET.bytes && cost.nodes < VIEW_BUDGET.nodes, JSON.stringify(cost))
})
