// The sandbox view over stubbed requests: what each state draws; only the workspaces of projects
// with a dw.json listed, the owner first; picking one by hand (its upload action, then the
// confirming button); a refused action as a compact notice with the one button that helps; a role
// that is not ready in one line; the versions left behind deleted, and those that cannot be
// deleted forgotten, by the action at their row's end and then the confirming button; and the
// changes the worker posts.
import { messages as pieceMessages } from './i18n'
import { NOTICE_MAX_CHARS, PLAIN_ROW_NODES } from '../../panel/ui'
import { treeCost } from '../../panel/panel'
import { afterEach, assert, mount, test, type TestPanel } from 'orca/testing'
import { refusedAnswer } from '../../core/refusal'
import type { SandboxStatus } from './protocol'
import { DEPLOYING, FAILED, IDLE, scenarios, UPLOADING, WATCHING } from './scenarios'
import { section } from './section'
import { orcaHost } from '../../core/test-support'
import { row as rowOf } from '../../panel/testing'
import { readSetupWith } from '../../panel/navigation'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']

let panel: TestPanel | undefined
afterEach(() => {
  panel?.unmount()
  panel = undefined
})

function view(locale = 'en') {
  return { setup: section.setup, default: () => section.render(locale) }
}

async function show(status: SandboxStatus, requests: Record<string, unknown> = {}, locale = 'en') {
  const picks: unknown[] = []
  panel = await mount(view(locale), {
    locale,
    host: orcaHost({
      capabilities: CAPABILITIES,
      requests: {
        'sandbox.status': () => status,
        'sandbox.pick': (input: { workspaceId: string }) => {
          picks.push(input)
          return DEPLOYING
        },
        ...requests
      }
    })
  })
  return { panel, picks }
}

const button = (target: TestPanel, text: string) => target.find({ type: 'Button', text })
const icon = (target: TestPanel, label: string | RegExp) => target.find({ type: 'IconButton', label })
const icons = (target: TestPanel, label: string | RegExp) => target.findAll({ type: 'IconButton', label })

/** The names of the workspace rows drawn, in order. */
function names(target: TestPanel): string[] {
  const wanted = ['checkout-fix', 'storefront', 'search-filters', 'storefront on build-01', 'handbook', 'release-tools']
  return target.findAll({ type: 'Text' }).map((item) => item.text).filter((text) => wanted.includes(text))
}

test('nothing uploads: one line says so, then the workspaces of the project with a dw.json, with their branches', async () => {
  const { panel } = await show(IDLE)
  assert.deepEqual(panel.errors, [])
  assert.ok(panel.find({ text: 'Nothing uploads: pick a workspace' }))
  assert.ok(panel.find({ type: 'Badge', text: 'Started' }))
  // Local ones by name, then the one on another machine; branches under each name.
  assert.deepEqual(names(panel), ['checkout-fix', 'search-filters', 'storefront', 'storefront on build-01'])
  assert.ok(panel.find({ text: 'bugfix/checkout-total' }))
  assert.ok(panel.find({ type: 'Badge', text: 'Other machine' }))
  // Each local workspace has its own upload action; the remote one has none; a row is not a link.
  assert.equal(icons(panel, /^Upload from /).length, 3)
  // A project with no dw.json is not listed at all, folded or not.
  assert.equal(panel.find({ type: 'Collapsible', label: /Other projects/ }), null)
  assert.ok(panel.find({ type: 'Collapsible', label: 'Workspaces (4)' }))
  assert.equal(panel.find(rowOf('storefront'))?.props.onPress, undefined)
  assert.equal(button(panel, 'Deploy and upload'), null, 'nothing is uploaded on one press')
})

test('no project has a dw.json: the empty state says only those are listed', async () => {
  const { panel } = await show({ ...IDLE, workspaces: IDLE.workspaces.map((workspace) => ({ ...workspace, configured: false })) })
  assert.equal(panel.find({ type: 'EmptyState', label: 'No workspaces' })?.props.description, 'Only projects with a dw.json are listed.')
  assert.equal(panel.find({ text: 'Nothing uploads: pick a workspace' }), null)
  assert.deepEqual(names(panel), [])
})

test('a workspace is picked by hand: its upload action, then the confirming button; Cancel steps back', async () => {
  const { panel, picks } = await show(IDLE)
  await panel.press(icon(panel, 'Upload from checkout-fix')!)
  assert.deepEqual(picks, [], 'the first press only asks')
  assert.ok(button(panel, 'Deploy and upload'))
  await panel.press({ type: 'Button', text: 'Cancel' })
  assert.equal(button(panel, 'Deploy and upload'), null)
  await panel.press(icon(panel, 'Upload from checkout-fix')!)
  await panel.press({ type: 'Button', text: 'Deploy and upload' })
  assert.deepEqual(picks, [{ workspaceId: 'w-checkout' }])
  assert.ok(panel.find({ type: 'Badge', text: 'Deploying' }), 'the answer is drawn')
  assert.equal(button(panel, 'Deploy and upload'), null)
})

test('the owner comes first, set apart: its name, code version and upload state, then its actions', async () => {
  const { panel } = await show(WATCHING)
  assert.equal(names(panel)[0], 'checkout-fix')
  const owner = panel.find({ type: 'Text', text: 'checkout-fix' })
  assert.equal(owner?.props.weight, 'semibold')
  assert.ok(panel.find({ type: 'Code', text: 'ws-checkout-fix' }))
  assert.ok(panel.find({ type: 'Badge', text: 'Watching' }))
  assert.ok(panel.find({ text: /Last upload/ }))
  assert.ok(panel.find({ text: /7 files/ }))
  for (const name of ['Deploy all', 'Reload', 'Stop uploading']) assert.equal(icon(panel, name)?.props.disabled, false, name)
  // The owner has no upload action of its own; the other local workspaces of its project do.
  assert.equal(icons(panel, /^Upload from /).length, 2)
  assert.ok(button(panel, 'Stop'), 'a started sandbox can be stopped beside its state')
})

test('an upload in each state: what it shows and which actions it offers', async () => {
  let shown = await show(DEPLOYING)
  assert.ok(shown.panel.find({ type: 'Badge', text: 'Deploying' }))
  assert.equal(icon(shown.panel, 'Deploy all')?.props.disabled, true)
  shown.panel.unmount()

  shown = await show(FAILED)
  assert.match(shown.panel.summary().join(' | '), /Upload stopped/)
  assert.ok(shown.panel.find({ text: 'b2c ended with an error.' }))
  // One way to fix it, in the notice: deploy again.
  assert.equal(shown.panel.findAll({ type: 'Button', text: 'Deploy all' }).length, 1)
  assert.equal(icon(shown.panel, 'Deploy all'), null)
  panel = shown.panel
})

test('an action refused by the worker is a compact notice: what, why, and Retry', async () => {
  let reloads = 0
  const { panel } = await show(WATCHING, {
    'sandbox.reload': () => {
      reloads++
      // As the bridged worker answers a refusal.
      return refusedAnswer('sandbox_busy')
    }
  })
  await panel.press(icon(panel, 'Reload')!)
  assert.match(panel.summary().join(' | '), /Reload failed/)
  assert.ok(panel.find({ text: 'The sandbox is busy with another operation.' }))
  await panel.press({ type: 'Button', text: 'Retry' })
  assert.equal(reloads, 2)
})

test('a refusal whose fix is in the setup leads there; one that cannot change is only dismissed', async () => {
  let shown = await show(WATCHING, {
    'sandbox.reload': () => {
      // As the bridged worker answers a refusal.
      return refusedAnswer('sandbox_not_ready')
    }
  })
  await shown.panel.press(icon(shown.panel, 'Reload')!)
  await shown.panel.press({ type: 'Button', text: 'Open setup' })
  assert.equal(shown.panel.persisted.plugin.view, 'setup')
  shown.panel.unmount()
  shown = await show(WATCHING, {
    'sandbox.stop': () => {
      // As the bridged worker answers a refusal.
      return refusedAnswer('sandbox_already_stopped')
    }
  })
  await shown.panel.press({ type: 'Button', text: 'Stop' })
  assert.equal(button(shown.panel, 'Retry'), null)
  await shown.panel.press({ type: 'Button', text: 'Dismiss' })
  assert.ok(!/Stop failed/.test(shown.panel.summary().join(' | ')))
  panel = shown.panel
})

test('a sandbox role that is not ready says so in one line, and nothing can be started or picked', async () => {
  const { panel } = await show({ ...IDLE, role: 'incomplete', sandbox: { state: 'unknown', following: null, reason: 'sandbox_not_ready', checkedAt: null } })
  assert.ok(panel.find({ text: 'Sandbox not set up' }))
  assert.equal(panel.find({ type: 'Callout' }), null, 'the status line says it already: no callout')
  assert.equal(button(panel, 'Start'), null)
  const uses = icons(panel, /^Upload from /)
  assert.ok(uses.length > 0 && uses.every((use) => use.props.disabled === true))
  await panel.press({ type: 'Button', text: 'Open setup' })
  assert.equal(panel.persisted.plugin.view, 'setup')
})

test('what the worker posts is drawn', async () => {
  const { panel } = await show(IDLE)
  await panel.post('sandbox.changed', WATCHING)
  assert.ok(panel.find({ type: 'Badge', text: 'Watching' }))
  await panel.post('sandbox.changed', { ...WATCHING, sandbox: { ...WATCHING.sandbox, state: 'stopped' } })
  assert.ok(button(panel, 'Start'))
})

test('in Spanish', async () => {
  const { panel } = await show(WATCHING, {}, 'es')
  assert.ok(panel.find({ type: 'Badge', text: 'Vigilando' }))
  for (const name of ['Desplegar todo', 'Recargar', 'Dejar de subir', 'Subir desde storefront']) assert.ok(icon(panel, name), name)
  assert.ok(panel.find({ type: 'Collapsible', label: 'Workspaces (4)' }))
  assert.ok(panel.find({ type: 'Collapsible', label: 'Instancia' }))
})

test('a full deploy is never a one-press main action', async () => {
  for (const status of [WATCHING, FAILED, { ...FAILED, upload: { ...FAILED.upload, reason: 'deploy_needed' } }]) {
    const shown = await show(status)
    const deploys = shown.panel.findAll({ type: 'Button', text: 'Deploy all' })
    const quiet = icons(shown.panel, 'Deploy all')
    assert.ok(deploys.length + quiet.length > 0)
    assert.ok(deploys.every((deploy) => deploy.props.variant === 'outline'), status.upload.state)
    assert.ok(quiet.every((deploy) => deploy.props.variant === 'ghost'), status.upload.state)
    shown.panel.unmount()
  }
})

test('the owner’s row says in a pill what its upload is doing, a failure included', async () => {
  const pills = async (status: SandboxStatus) => {
    const shown = await show(status)
    const found = ['Watching', 'Deploying', 'Uploading', 'Failed'].filter((pill) => shown.panel.find({ type: 'Badge', text: pill }))
    shown.panel.unmount()
    return found
  }
  assert.deepEqual(await pills(WATCHING), ['Watching'])
  assert.deepEqual(await pills(DEPLOYING), ['Deploying'])
  assert.deepEqual(await pills(UPLOADING), ['Uploading'])
  assert.deepEqual(await pills(FAILED), ['Failed'])
})

test('the restart hint shows, in one line, only for a watcher restored without a deploy', async () => {
  const hint = 'Changes while stopped wait for a deploy'
  let shown = await show(WATCHING)
  assert.equal(shown.panel.find({ text: hint }), null, 'not after a fresh deploy')
  shown.panel.unmount()
  shown = await show({ ...WATCHING, upload: { ...WATCHING.upload, restored: true } })
  assert.ok(shown.panel.find({ text: hint }))
  panel = shown.panel
})

test('reload is offered only for a version whose last deploy ended, while it is watched', async () => {
  let shown = await show(WATCHING)
  assert.equal(icon(shown.panel, 'Reload')?.props.disabled, false)
  shown.panel.unmount()
  for (const status of [FAILED, DEPLOYING, { ...WATCHING, upload: { ...WATCHING.upload, deployed: false } }]) {
    shown = await show(status)
    assert.equal(icon(shown.panel, 'Reload'), null, status.upload.state)
    shown.panel.unmount()
  }
  shown = await show({ ...FAILED, upload: { ...FAILED.upload, reason: 'deploy_needed' } })
  assert.match(shown.panel.summary().join(' | '), /Deploy needed/)
  assert.ok(shown.panel.find({ text: 'The last full deploy did not finish.' }))
  panel = shown.panel
})

test('an owner Orca no longer lists is shown as not found, kept, and can be released', async () => {
  let released = 0
  const { panel } = await show(
    { ...FAILED, upload: { ...FAILED.upload, reason: 'workspace_not_found' }, workspaces: IDLE.workspaces.filter((w) => w.id !== 'w-checkout') },
    {
      'sandbox.release': () => {
        released++
        return IDLE
      }
    }
  )
  assert.match(panel.summary().join(' | '), /Not in Orca/)
  assert.ok(panel.find({ type: 'Text', text: 'checkout-fix' }), 'its name is kept from the upload')
  assert.equal(button(panel, 'Deploy all'), null)
  assert.equal(icon(panel, 'Deploy all'), null)
  assert.equal(icon(panel, 'Stop uploading'), null, 'the notice holds the release')
  assert.equal(panel.findAll({ type: 'Button', text: 'Stop uploading' }).length, 1)
  await panel.press({ type: 'Button', text: 'Stop uploading' })
  assert.equal(released, 1)
})

test('a version left behind is deleted only after a press on its row’s delete and then the confirming button', async () => {
  const forgets: unknown[] = []
  const { panel } = await show({ ...WATCHING, leftovers: [{ workspaceId: 'w-old', codeVersion: 'ws-old-promo', checkable: true }] }, {
    'sandbox.forget': (input: { workspaceId: string }) => {
      forgets.push(input)
      return WATCHING
    }
  })
  assert.ok(panel.find({ type: 'Collapsible', label: 'Left behind (1)' }))
  assert.equal(button(panel, 'Delete version'), null)
  // The row itself is not pressed: its delete is an action of its own.
  assert.equal(panel.find(rowOf('ws-old-promo'))?.props.onPress, undefined)
  await panel.press({ type: 'IconButton', label: 'Delete ws-old-promo' })
  assert.deepEqual(forgets, [])
  assert.equal(panel.find(rowOf('ws-old-promo'))?.props.current, true, 'the row chosen reads as chosen')
  await panel.press({ type: 'Button', text: 'Cancel' })
  assert.equal(button(panel, 'Delete version'), null)
  await panel.press({ type: 'IconButton', label: 'Delete ws-old-promo' })
  await panel.press({ type: 'Button', text: 'Delete version' })
  assert.deepEqual(forgets, [{ workspaceId: 'w-old' }])
})

test('every row left behind starts at one place: nothing leads it, its delete at the end of its title’s line, none on a row that cannot be deleted', async () => {
  const { panel } = await show({
    ...WATCHING,
    leftovers: [
      { workspaceId: 'w-old', codeVersion: 'ws-old-promo', checkable: true },
      { workspaceId: 'w-hidden', codeVersion: 'ws-archived-site', checkable: false }
    ]
  })
  const lead = (title: string) => {
    const item = panel.find(rowOf(title))
    const text = panel.find({ type: 'Text', text: title })
    assert.ok(item && text, title)
    // What leads the row (an icon of the list item), and where its title stands in it.
    return { icon: item.props.icon, title: text.path.slice(item.path.length) }
  }
  assert.deepEqual(lead('ws-old-promo'), lead('ws-archived-site'), 'both kinds of row lead alike')
  assert.equal(lead('ws-old-promo').icon, undefined, 'nothing leads a row')
  const deletable = panel.find(rowOf('ws-old-promo'))
  const remove = icon(panel, 'Delete ws-old-promo')
  assert.ok(deletable && remove)
  const titleLine = panel.find({ type: 'Text', text: 'ws-old-promo' })!.path.split('/').slice(0, -2).join('/')
  assert.ok(remove.path.startsWith(`${titleLine}/`), 'the delete is on the title’s line')
  const held = remove.path.slice(0, remove.path.lastIndexOf('/'))
  const badge = panel.find({ type: 'Badge', text: 'Not listed' })
  assert.ok(badge && badge.path.slice(0, badge.path.lastIndexOf('/')) === held, 'held with the pill')
  // A step of a path is `#<index>` and the element's key, if any.
  const place = (path: string) => Number(/^#(\d+)/.exec(path.split('/').at(-1) ?? '')?.[1])
  assert.ok(place(remove.path) > place(badge.path), 'after the pill, at the row’s end')
  assert.equal(icons(panel, /^Delete /).length, 1, 'the row that cannot be deleted has no action')
  assert.ok(panel.find({ type: 'Badge', text: 'Hidden project' }), 'its pill says why')
})

test('a version whose dw.json is gone, or names another sandbox, is listed as not deletable, and only forgotten by its row’s forget and then the confirming button', async () => {
  const drops: unknown[] = []
  const { panel } = await show({ ...WATCHING, stuckDeletes: ['ws-old-checkout'] }, {
    'sandbox.dropDelete': (input: { codeVersion: string }) => {
      drops.push(input)
      return WATCHING
    }
  })
  assert.ok(panel.find({ type: 'Collapsible', label: 'Cannot delete (1)' }))
  assert.ok(panel.find(rowOf('ws-old-checkout')))
  assert.ok(panel.find({ type: 'Badge', text: 'Not deletable' }))
  assert.equal(button(panel, 'Forget version'), null, 'nothing on one press')
  // The row itself is not pressed: it has no press handler, so the test panel refuses a press on
  // it, and its forget is an action of its own.
  const row = panel.find(rowOf('ws-old-checkout'))
  assert.ok(row)
  assert.equal(row.props.onPress, undefined)
  await assert.rejects(panel.press(rowOf('ws-old-checkout')), (error) => error instanceof Error && error.message === 'press: the ListItem has no onPress')
  assert.equal(button(panel, 'Forget version'), null, 'a press on the row chooses nothing')
  assert.deepEqual(drops, [])
  const forget = icon(panel, 'Forget ws-old-checkout')
  assert.ok(forget)
  assert.equal(forget.props.icon, 'remove', 'a minus takes it off the list: never the bin of a delete')
  await panel.press(forget)
  assert.deepEqual(drops, [])
  assert.equal(panel.find(rowOf('ws-old-checkout'))?.props.current, true, 'the row chosen reads as chosen')
  assert.equal(button(panel, 'Forget version')?.props.icon, 'remove')
  await panel.press({ type: 'Button', text: 'Cancel' })
  assert.equal(button(panel, 'Forget version'), null)
  await panel.press(icon(panel, 'Forget ws-old-checkout')!)
  await panel.press({ type: 'Button', text: 'Forget version' })
  // The same request as before the forget was an action.
  assert.deepEqual(drops, [{ codeVersion: 'ws-old-checkout' }])
  assert.equal(panel.find({ type: 'Collapsible', label: 'Cannot delete (1)' }), null, 'the answer is drawn')
  assert.deepEqual(panel.errors, [])
})

test('a version that cannot be deleted is forgotten in Spanish too, by its named forget', async () => {
  const drops: unknown[] = []
  const { panel } = await show({ ...WATCHING, stuckDeletes: ['ws-old-checkout'] }, {
    'sandbox.dropDelete': (input: { codeVersion: string }) => {
      drops.push(input)
      return WATCHING
    }
  }, 'es')
  assert.ok(panel.find({ type: 'Collapsible', label: 'No se pueden borrar (1)' }))
  assert.equal(icon(panel, 'Forget ws-old-checkout'), null)
  await panel.press(icon(panel, 'Olvidar ws-old-checkout')!)
  await panel.press({ type: 'Button', text: 'Olvidar versión' })
  assert.deepEqual(drops, [{ codeVersion: 'ws-old-checkout' }])
})

test('the forget is disabled while an action runs, as the delete is', async () => {
  let answer: (value: SandboxStatus) => void = () => undefined
  const stuck: SandboxStatus = { ...WATCHING, stuckDeletes: ['ws-old-checkout'], leftovers: [{ workspaceId: 'w-old', codeVersion: 'ws-old-promo', checkable: true }] }
  const { panel } = await show(stuck, { 'sandbox.refresh': () => new Promise<SandboxStatus>((resolve) => (answer = resolve)) })
  assert.equal(icon(panel, 'Forget ws-old-checkout')?.props.disabled, false)
  const pressed = panel.press({ type: 'IconButton', label: 'Refresh' })
  // The view draws the request's wait on its own time: wait for it, bounded, rather than a tick.
  await drawn(() => icon(panel, 'Forget ws-old-checkout')?.props.disabled === true, 'the forget waits')
  assert.equal(icon(panel, 'Delete ws-old-promo')?.props.disabled, true)
  answer(stuck)
  await pressed
  await drawn(() => icon(panel, 'Forget ws-old-checkout')?.props.disabled === false, 'the forget is back')
})

/** Waits until `check` holds, at most two seconds, then asserts it: a draw may take more than a tick. */
async function drawn(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  assert.ok(check(), what)
}

test('the rows of both lists of versions lead alike: nothing leads them, their action at the end of the title’s line', async () => {
  const { panel } = await show({
    ...WATCHING,
    leftovers: [{ workspaceId: 'w-old', codeVersion: 'ws-old-promo', checkable: true }],
    stuckDeletes: ['ws-old-checkout']
  })
  const lead = (title: string) => {
    const item = panel.find(rowOf(title))
    const text = panel.find({ type: 'Text', text: title })
    assert.ok(item && text, title)
    return { icon: item.props.icon, pressed: item.props.onPress, title: text.path.slice(item.path.length) }
  }
  assert.deepEqual(lead('ws-old-checkout'), lead('ws-old-promo'))
  assert.equal(lead('ws-old-checkout').icon, undefined, 'nothing leads a row')
  const actionPlace = (label: string, title: string) => {
    const action = icon(panel, label)!
    const titleLine = panel.find({ type: 'Text', text: title })!.path.split('/').slice(0, -2).join('/')
    assert.ok(action.path.startsWith(`${titleLine}/`), `${label} is on the title’s line`)
    return action.path.slice(titleLine.length).replace(/#\d+/g, '#').split('/').length
  }
  assert.equal(actionPlace('Forget ws-old-checkout', 'ws-old-checkout'), actionPlace('Delete ws-old-promo', 'ws-old-promo'), 'both actions stand alike')
  // Each row, by Orca's measure, costs as the other and within a plain row's nodes.
  const costOf = (title: string) => treeCost(listItemOf(panel.tree(), title)).nodes
  assert.equal(costOf('ws-old-checkout'), costOf('ws-old-promo'))
  assert.ok(costOf('ws-old-checkout') <= PLAIN_ROW_NODES, `${costOf('ws-old-checkout')} nodes`)
})

/** The list item of the drawn tree whose texts hold `title`. */
function listItemOf(tree: unknown, title: string): unknown {
  const holds = (node: unknown): boolean =>
    node === title || (Array.isArray(node) ? node.some(holds) : typeof node === 'object' && node !== null ? Object.values(node).some(holds) : false)
  const stack: unknown[] = [tree]
  while (stack.length > 0) {
    const node = stack.pop()
    if (Array.isArray(node)) stack.push(...node)
    else if (typeof node === 'object' && node !== null) {
      if ((node as { type?: unknown }).type === 'ListItem' && holds(node)) return node
      stack.push(...Object.values(node))
    }
  }
  assert.fail(`no list item holds ${title}`)
}

test('the scenario of a version that cannot be deleted still draws its row and its forget', async () => {
  const scenario = scenarios.sandboxDeleteConfigGone
  const { panel } = await show((scenario.requests!['sandbox.status'] as () => SandboxStatus)())
  assert.deepEqual(panel.errors, [])
  assert.ok(panel.find(rowOf('ws-old-checkout')))
  assert.ok(icon(panel, 'Forget ws-old-checkout'))
  assert.ok(panel.find({ text: pieceMessages.en.stuckGuidance }))
})

test('a version left behind in a hidden project is shown, and cannot be chosen', async () => {
  const { panel } = await show({ ...WATCHING, leftovers: [{ workspaceId: 'w-hidden', codeVersion: 'ws-archived-site', checkable: false }] })
  const row = panel.find(rowOf('ws-archived-site'))
  assert.equal(row?.props.onPress, undefined)
  assert.equal(icon(panel, /^Delete /), null)
  assert.ok(panel.find({ type: 'Badge', text: 'Hidden project' }))
  assert.equal(button(panel, 'Delete version'), null)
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

test('review round 4: a start refused because another sandbox is chosen reaches the view across Orca, in its own words', async () => {
  const stopped: SandboxStatus = { ...IDLE, sandbox: { ...IDLE.sandbox, state: 'stopped' } }
  const { panel } = await show(stopped, { 'sandbox.start': () => refusedAnswer('sandbox_switched') })
  await panel.press({ type: 'Button', text: 'Start' })
  assert.ok(panel.find({ text: 'Another sandbox is chosen now: refresh to see its state.' }), panel.summary().join(' | '))
  assert.equal(panel.find({ text: /could not be completed/ }), null, 'not a generic failure')
})

test('the header’s refresh is the view’s one: it reads the sandbox’s state and the setup with it', async () => {
  let setupReads = 0
  const release = readSetupWith(() => setupReads++)
  try {
    let refreshes = 0
    const { panel } = await show(IDLE, {
      'sandbox.refresh': () => {
        refreshes++
        return IDLE
      }
    })
    assert.equal(section.refreshes, true, 'the status line leaves its own refresh out')
    await panel.press({ type: 'IconButton', label: 'Refresh' })
    assert.deepEqual([refreshes, setupReads], [1, 1])
  } finally {
    release()
  }
})
