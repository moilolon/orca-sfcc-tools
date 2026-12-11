// The sandbox piece's worker half over a stand-in Orca and a faked runner: its commands and
// requests, the removal event, the status bar items, a role that is not ready, and that the focus
// never decides who uploads.
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { bridgedOrca } from '../../core/bridge'
import { translator } from '../../core/i18n'
import { acrossOrca, answered } from '../../core/refusal'
import type { PieceContext } from '../../core/piece'
import { memorySettings, type Settings, type SettingsValues } from '../../core/settings'
import { memoryStorage as coreStorage, plainSettings, storedSettings } from '../../core/test-support'
import type { SandboxStatus } from './protocol'
import { STATUS_ITEM, UPLOAD_ITEM } from './status-bar'
import { coded, FakeB2c, FakeTimers, FIX, fakeWorkspaces, memoryStorage, pieceStore, REMOTE, SANDBOX_HOST, settle, SHOP, type Listed } from './testing'
import { FOLLOW_INTERVAL_MS } from './status'
import { HOST_TIMEOUT_MS } from './ownership'
import { ANSWER_WITHIN_MS, COMMANDS, startSandbox } from './worker'

type Handler = (input: unknown) => Promise<unknown>

function fakeOrca() {
  const handlers = new Map<string, Handler>()
  const commands = new Map<string, () => Promise<unknown>>()
  const events = new Map<string, ((payload: unknown) => unknown)[]>()
  const calls: { method: string; params: Record<string, unknown> }[] = []
  const posts: { event: string; payload: unknown }[] = []
  const orca = {
    panels: {
      handle: (name: string, fn: Handler) => {
        handlers.set(name, fn)
        return { dispose: () => handlers.delete(name) }
      },
      post: async (event: string, payload: unknown) => void posts.push({ event, payload })
    },
    commands: {
      register: (id: string, fn: () => Promise<unknown>) => {
        commands.set(id, fn)
        return { dispose: () => commands.delete(id) }
      }
    },
    events: {
      on: (event: string, fn: (payload: unknown) => unknown) => {
        events.set(event, [...(events.get(event) ?? []), fn])
        return { dispose() {} }
      }
    },
    host: {
      call: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params })
        return { ok: true }
      }
    },
    // Orca's own settings are never read: the plugin's are kept in its storage (src/core/settings.ts).
    settings: {
      get: async () => {
        throw new Error('Orca’s settings were read')
      }
    },
    log: () => {}
  } as unknown as OrcaWorkerApi
  return {
    orca,
    calls,
    posts,
    // As a panel receives it across Orca: a thrown code not the host's is `action_failed`, and a
    // refusal the bridge answered is thrown again with its code.
    request: (name: string, input: unknown = {}) =>
      answered(
        Promise.resolve()
          .then(() => handlers.get(name)!(input))
          .catch((error: unknown) => {
            throw acrossOrca(error)
          })
      ) as Promise<SandboxStatus>,
    command: (id: string) => commands.get(id)!() as Promise<string>,
    async emit(event: string, payload: unknown) {
      for (const fn of events.get(event) ?? []) await fn(payload)
    },
    bar: (id: string) => calls.filter((call) => call.method === 'statusBar.update' && call.params.id === id).at(-1)?.params
  }
}

/**
 * `listed` replaces the workspace list, `focused` is focused before the worker starts, and `files`
 * gives each folder's dw.json (its sandbox host): b2c then reads the one `configRoot()` names.
 */
async function start(
  options: { b2c?: FakeB2c; settings?: Partial<SettingsValues>; projects?: Settings; locale?: string; listed?: Listed[]; focused?: string; files?: Record<string, string> } = {}
) {
  const b2c = options.b2c ?? new FakeB2c()
  const storage = memoryStorage()
  const host = fakeWorkspaces(options.listed, storage)
  host.state.focused = options.focused ?? null
  if (options.files) b2c.files = { configRoot: () => host.workspaces.configRoot(), hosts: options.files }
  const fake = fakeOrca()
  const settings = options.projects ?? plainSettings(options.settings)
  const timers = new FakeTimers()
  const ctx: PieceContext = {
    // The `orca` core gives every piece: its handlers cross the bridge.
    orca: bridgedOrca(fake.orca),
    b2c,
    settings,
    store: pieceStore(storage),
    workspaces: host.workspaces,
    t: translator(() => options.locale ?? 'en'),
    log: () => {}
  }
  const sandbox = startSandbox(ctx, timers, host.listing)
  await sandbox.ready
  await settle()
  return { b2c, host, fake, timers, sandbox, settings: settings as ReturnType<typeof memorySettings> }
}

test('on start it reads the sandbox list once and shows the state in the status bar', async () => {
  const { b2c, fake, sandbox } = await start()
  assert.deepEqual(b2c.commands(), ['sandbox list'])
  await sandbox.flush()
  assert.deepEqual(fake.bar(STATUS_ITEM), { id: STATUS_ITEM, text: 'Sandbox started', tone: 'success', icon: 'cloud', tooltip: 'No workspace uploads. Press to refresh.', visible: true })
  assert.deepEqual(fake.bar(UPLOAD_ITEM), { id: UPLOAD_ITEM, visible: false })
  sandbox.dispose()
})

test('the requests answer with the state; a refused one rejects with its code', async () => {
  const { fake, sandbox } = await start()
  const before = await fake.request('sandbox.status')
  assert.equal(before.upload.state, 'none')
  assert.deepEqual(
    before.workspaces.map((w) => [w.id, w.local]),
    [
      [SHOP.id, true],
      [FIX.id, true],
      [REMOTE.id, false]
    ]
  )
  const picked = await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  assert.equal(picked.upload.workspaceId, SHOP.id)
  assert.equal(picked.upload.codeVersion, 'ws-shop')
  await settle()
  assert.equal((await fake.request('sandbox.status')).upload.state, 'watching')
  await assert.rejects(fake.request('sandbox.pick', { workspaceId: REMOTE.id }), coded('workspace_remote'))
  const released = await fake.request('sandbox.release')
  assert.equal(released.upload.state, 'none')
  await assert.rejects(fake.request('sandbox.reload'), coded('no_owner'))
  sandbox.dispose()
})

test('the project in use: the owner’s; else that of the workspace the plugin is on when it has dw.json; else every project with one', async () => {
  const { b2c, fake, host, sandbox, timers } = await start()
  const DOCS = { id: 'w-docs', kind: 'worktree' as const, name: 'Docs', path: 'C:/work/docs', branch: 'main', hostId: 'local', projectId: 'p-docs' }
  host.state.listed = [{ ...SHOP, projectId: 'p-shop' }, { ...FIX, projectId: 'p-shop' }, { ...REMOTE, projectId: 'p-shop' }, DOCS]
  const grouping = async () => (await fake.request('sandbox.status')).workspaces.map((w) => [w.id, w.inProject])
  /** Whether a folder has a file is asked again only after a while: the test lets it pass. */
  const configure = async (paths: string[]) => {
    b2c.configured = new Set(paths)
    await timers.advance(31_000)
  }
  // No project has a dw.json: every workspace is listed as one, with its branch.
  assert.deepEqual(
    (await fake.request('sandbox.status')).workspaces.map((w) => [w.id, w.branch, w.inProject]),
    [
      [SHOP.id, 'main', true],
      [FIX.id, 'fix', true],
      [REMOTE.id, null, true],
      [DOCS.id, 'main', true]
    ]
  )
  // The shop has one: its workspaces come first, the other project folds away.
  await configure([SHOP.path, FIX.path])
  const shopFirst = [
    [SHOP.id, true],
    [FIX.id, true],
    [REMOTE.id, true],
    [DOCS.id, false]
  ]
  assert.deepEqual(await grouping(), shopFirst)
  // Focusing a workspace of a project with no dw.json changes nothing: the shop stays first.
  host.state.focused = DOCS.id
  assert.deepEqual(await grouping(), shopFirst)
  // Focusing a workspace with one keeps its project first.
  host.state.focused = SHOP.id
  assert.deepEqual(await grouping(), shopFirst)
  // Two projects with one, the focus on neither (a remote workspace is never looked at): the
  // workspace the plugin works on is the last one focused with a file, kept, so its project first.
  await configure([SHOP.path, FIX.path, DOCS.path])
  host.state.focused = REMOTE.id
  assert.deepEqual(await grouping(), shopFirst)
  // The focus on a workspace with one: only its project.
  host.state.focused = DOCS.id
  assert.deepEqual(await grouping(), [
    [SHOP.id, false],
    [FIX.id, false],
    [REMOTE.id, false],
    [DOCS.id, true]
  ])
  assert.equal((await fake.request('sandbox.status')).upload.workspaceId, null, 'the focus never picks what uploads')
  // Once one uploads, its project wins over the focus.
  await fake.request('sandbox.pick', { workspaceId: FIX.id })
  assert.deepEqual(await grouping(), shopFirst)
  // A workspace Orca names no project for is not taken as the project's.
  host.state.listed = [{ ...SHOP, projectId: null }, { ...FIX, projectId: 'p-shop' }, REMOTE, DOCS]
  assert.deepEqual(await grouping(), [
    [SHOP.id, false],
    [FIX.id, true],
    [REMOTE.id, false],
    [DOCS.id, false]
  ])
  // Only whether the file exists was asked: b2c ran nothing to learn it.
  assert.ok(!b2c.commands().some((command) => /dw|config/i.test(command)))
  sandbox.dispose()
})

test('each workspace says whether its project has a configuration file: the view lists only those', async () => {
  const { b2c, fake, host, sandbox, timers } = await start()
  const DOCS = { id: 'w-docs', kind: 'worktree' as const, name: 'Docs', path: 'C:/work/docs', branch: 'main', hostId: 'local', projectId: 'p-docs' }
  host.state.listed = [{ ...SHOP, projectId: 'p-shop' }, { ...FIX, projectId: 'p-shop' }, { ...REMOTE, projectId: 'p-shop' }, DOCS]
  const configured = async () => (await fake.request('sandbox.status')).workspaces.map((w) => [w.id, w.configured])
  // No project has a dw.json: none is.
  assert.deepEqual(await configured(), [
    [SHOP.id, false],
    [FIX.id, false],
    [REMOTE.id, false],
    [DOCS.id, false]
  ])
  // One workspace of the shop has one: every workspace of the shop is, the one on another machine
  // included (never asked itself); the docs project is not.
  b2c.configured = new Set([FIX.path])
  await timers.advance(31_000)
  const shop = [
    [SHOP.id, true],
    [FIX.id, true],
    [REMOTE.id, true],
    [DOCS.id, false]
  ]
  assert.deepEqual(await configured(), shop)
  // The focus on the docs changes nothing: it is a fact of each project, not of the focus.
  host.state.focused = DOCS.id
  assert.deepEqual(await configured(), shop)
  // A workspace Orca names no project for counts only by its own folder.
  host.state.listed = [{ ...SHOP, projectId: null }, { ...FIX, projectId: 'p-shop' }, REMOTE, DOCS]
  assert.deepEqual(await configured(), [
    [SHOP.id, false],
    [FIX.id, true],
    [REMOTE.id, false],
    [DOCS.id, false]
  ])
  // The uploading workspace always is, whatever its file does after.
  b2c.configured = new Set([SHOP.path, FIX.path])
  await timers.advance(31_000)
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  b2c.configured = new Set()
  await timers.advance(31_000)
  assert.equal((await fake.request('sandbox.status')).workspaces.find((w) => w.id === SHOP.id)?.configured, true)
  sandbox.dispose()
})

test('a folder whose check does not answer in time counts as it last answered, and as having a file when it never did', async () => {
  const { b2c, fake, host, sandbox, timers } = await start()
  const DOCS = { id: 'w-docs', kind: 'worktree' as const, name: 'Docs', path: 'C:/work/docs', branch: 'main', hostId: 'local', projectId: 'p-docs' }
  const NEW = { id: 'w-new', kind: 'worktree' as const, name: 'New', path: 'C:/work/new', branch: 'main', hostId: 'local', projectId: 'p-new' }
  host.state.listed = [{ ...SHOP, projectId: 'p-shop' }, { ...FIX, projectId: 'p-shop' }, DOCS]
  /** The status while some checks hang: it answers once their bound passes, never later. */
  const configured = async () => {
    let answer: SandboxStatus | undefined
    void fake.request('sandbox.status').then((value) => (answer = value))
    // Each bound is set once the step before it ended: the clock moves until the status answers.
    for (let step = 0; step < 20 && !answer; step++) await timers.advance(HOST_TIMEOUT_MS)
    assert.ok(answer, 'the status answers within its bounds')
    return answer.workspaces.map((w) => [w.id, w.configured])
  }
  b2c.configured = new Set([FIX.path])
  assert.deepEqual(await configured(), [
    [SHOP.id, true],
    [FIX.id, true],
    [DOCS.id, false]
  ])
  // Every folder stops answering: each keeps what it last said, the shop's workspaces listed still.
  b2c.unanswered = new Set([SHOP.path, FIX.path, DOCS.path, NEW.path])
  await timers.advance(31_000)
  host.state.listed = [{ ...SHOP, projectId: 'p-shop' }, { ...FIX, projectId: 'p-shop' }, DOCS, NEW]
  assert.deepEqual(await configured(), [
    [SHOP.id, true],
    [FIX.id, true],
    [DOCS.id, false],
    // Never answered: listed, rather than dropped for a slow drive.
    [NEW.id, true]
  ])
  sandbox.dispose()
})

test('a code version is named by its workspace’s branch or name, and nothing else: no setting is read', async () => {
  // As an earlier version left a prefix and ticket keys in storage, for the project of both.
  const projects = storedSettings(coreStorage({ 'core.settings': { 'project:shop': { codeVersionPrefix: 'shop_', ticketKeys: ['ABC'] } } }), () => 'project:shop')
  const ticketed: Listed = { ...SHOP, branch: 'feature/SHOP-77-cart' }
  const lower: Listed = { ...FIX, branch: 'feature/abc-1234-fix' }
  const { fake, sandbox } = await start({ projects, listed: [ticketed, lower] })
  assert.equal((await fake.request('sandbox.pick', { workspaceId: SHOP.id })).upload.codeVersion, 'SHOP-77', 'the ticket of its branch, with no prefix')
  assert.equal((await fake.request('sandbox.pick', { workspaceId: FIX.id })).upload.codeVersion, 'ws-checkout-fix', 'lower case is no ticket: ws- and its slug')
  sandbox.dispose()
})

test('"Upload from this workspace" picks the workspace it is run in, by hand', async () => {
  const { b2c, fake, host, sandbox } = await start()
  assert.equal(await fake.command(COMMANDS.pick), 'No workspace is focused.')
  host.state.focused = FIX.id
  assert.equal(await fake.command(COMMANDS.pick), 'Deploying Checkout Fix to ws-checkout-fix. Its changes upload once the deploy ends.')
  await settle()
  assert.ok(b2c.commands().includes('code deploy --code-version ws-checkout-fix --activate'))
  host.state.focused = REMOTE.id
  assert.equal(await fake.command(COMMANDS.pick), 'That workspace is on another machine: only local workspaces upload.')
  assert.equal(await fake.command(COMMANDS.release), 'Stopped uploading. ws-checkout-fix stays active on the sandbox.')
  assert.equal(await fake.command(COMMANDS.release), 'No workspace was uploading.')
  sandbox.dispose()
})

test('a focus change never changes the owner, and uploads nothing', async () => {
  const { b2c, fake, host, sandbox } = await start()
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  await settle()
  const commands = b2c.commands().length
  for (const focused of [FIX.id, REMOTE.id, null]) {
    host.state.focused = focused
    await fake.emit('workspace.changed', { context: focused ? { workspaceId: focused, branch: '', displayName: '', terminals: [] } : null })
    await settle()
  }
  const status = await fake.request('sandbox.status')
  assert.equal(status.upload.workspaceId, SHOP.id)
  assert.equal(status.upload.state, 'watching')
  assert.equal((await host.workspaces.upload())?.workspace.id, SHOP.id)
  assert.equal(b2c.commands().length, commands, 'no deploy, no watcher for the focused workspace')
  assert.equal(b2c.watchers.filter((w) => !w.stopped).length, 1)
  assert.equal(b2c.watchers[0].options.cwd, SHOP.path)
  sandbox.dispose()
})

test('a removed workspace’s version is deleted; the owner’s waits for the next activation', async () => {
  const { b2c, fake, sandbox } = await start()
  await fake.request('sandbox.pick', { workspaceId: FIX.id })
  await settle()
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  await settle()
  await fake.emit('workspace.removed', { workspaceId: 'orca-internal-id', workspaceListId: FIX.id, kind: 'worktree', path: FIX.path })
  await settle()
  assert.ok(b2c.commands().includes('code delete ws-checkout-fix --force'))

  await fake.emit('workspace.removed', { workspaceId: SHOP.id, kind: 'worktree', path: SHOP.path })
  await settle()
  const status = await fake.request('sandbox.status')
  assert.equal(status.upload.state, 'none')
  assert.equal(status.pendingDeletes, 1)
  assert.ok(!b2c.commands().includes('code delete ws-shop --force'))
  sandbox.dispose()
})

test('a sandbox role that is not ready shows as such, and every command answers why without running', async () => {
  const b2c = new FakeB2c()
  b2c.state = { config: 'ok', instances: { sandbox: 'incomplete', development: 'ready', staging: 'absent', production: 'absent' } }
  const { fake, host, sandbox } = await start({ b2c })
  host.state.focused = SHOP.id
  const reason = 'The sandbox is not set up in dw.json.'
  for (const id of [COMMANDS.pick, COMMANDS.deploy, COMMANDS.reload, COMMANDS.refresh, COMMANDS.start, COMMANDS.stop]) {
    assert.equal(await fake.command(id), reason, id)
  }
  assert.equal(await fake.command(COMMANDS.release), 'No workspace was uploading.')
  await assert.rejects(fake.request('sandbox.start'), coded('sandbox_not_ready'))
  await assert.rejects(fake.request('sandbox.pick', { workspaceId: SHOP.id }), coded('sandbox_not_ready'))
  assert.deepEqual(b2c.commands(), [], 'b2c never ran')
  const status = await fake.request('sandbox.status')
  assert.equal(status.role, 'incomplete')
  assert.equal(status.sandbox.state, 'unknown')
  assert.equal(status.sandbox.reason, 'sandbox_not_ready')
  await sandbox.flush()
  assert.equal(fake.bar(STATUS_ITEM)?.text, 'Sandbox not ready')
  assert.equal(fake.bar(STATUS_ITEM)?.tone, 'warning')

  b2c.state = { config: 'missing', instances: { sandbox: 'absent', development: 'absent', staging: 'absent', production: 'absent' } }
  assert.equal(await fake.command(COMMANDS.start), 'No dw.json was found for that workspace.')
  sandbox.dispose()
})

test('start and stop are fired from a command and followed on the list', async () => {
  const b2c = new FakeB2c()
  b2c.sandboxList = { data: [{ id: 'aaaaaaaa-1111-2222-3333-444444444444', state: 'stopped', hostName: 'sandbox-01.example.com' }] }
  const { fake, sandbox } = await start({ b2c })
  assert.equal(await fake.command(COMMANDS.start), 'Starting the sandbox. The status bar follows it until it is started.')
  assert.deepEqual(b2c.runs.at(-1)?.args, ['sandbox', 'start', 'aaaaaaaa-1111-2222-3333-444444444444'])
  await sandbox.flush()
  assert.equal(fake.bar(STATUS_ITEM)?.text, 'Sandbox starting')
  assert.equal(await fake.command(COMMANDS.stop), 'The sandbox is busy with another operation.')
  sandbox.dispose()
})

test('a start or stop keeps the dw.json it began with until it settles, whatever the focus does', async () => {
  const NOTES: Listed = { id: 'w-notes', kind: 'folder', name: 'Notes', path: 'C:/work/notes', branch: null, hostId: 'local' }
  const ID = 'aaaaaaaa-1111-2222-3333-444444444444'
  const b2c = new FakeB2c()
  b2c.sandboxList = { data: [{ id: ID, state: 'stopped', hostName: SANDBOX_HOST }] }
  // Shop's dw.json names the sandbox; the fix's names another one; the notes have none.
  const files = { [SHOP.path]: SANDBOX_HOST, [FIX.path]: 'sandbox-02.example.com' }
  const { fake, host, timers, sandbox } = await start({ b2c, listed: [SHOP, FIX, NOTES], focused: SHOP.id, files })
  assert.equal((await sandbox.status()).sandbox.state, 'stopped')

  assert.equal(await fake.command(COMMANDS.start), 'Starting the sandbox. The status bar follows it until it is started.')
  assert.deepEqual(b2c.runs.at(-1)?.args, ['sandbox', 'start', ID])
  const followed = b2c.runs.length

  // The focus moves to a workspace with no dw.json: the follow, and a refresh by hand, keep Shop's.
  host.state.focused = NOTES.id
  await timers.advance(FOLLOW_INTERVAL_MS)
  let current = await fake.request('sandbox.refresh')
  // Nothing global changes: the environments the view shows are the focused workspace's.
  assert.equal(current.config, 'missing')
  assert.equal(current.sandbox.following, 'start')
  assert.equal(current.sandbox.reason, null)
  assert.equal(current.sandbox.state, 'busy')

  // Then to one whose dw.json names another sandbox: the same.
  host.state.focused = FIX.id
  await timers.advance(FOLLOW_INTERVAL_MS)
  current = await fake.request('sandbox.refresh')
  assert.equal(current.sandbox.following, 'start')
  assert.equal(current.sandbox.reason, null)
  const during = b2c.runs.slice(followed)
  assert.ok(during.length >= 4)
  assert.ok(during.every((run) => run.root === SHOP.path), 'every read while followed used the dw.json it began with')

  b2c.sandboxList = { data: [{ id: ID, state: 'started', hostName: SANDBOX_HOST }] }
  await timers.advance(FOLLOW_INTERVAL_MS)
  current = await sandbox.status()
  assert.equal(current.sandbox.state, 'started')
  assert.equal(current.sandbox.following, null)

  // Settled: the hold is gone, and the focus decides again while nothing uploads.
  current = await fake.request('sandbox.refresh')
  assert.equal(b2c.runs.at(-1)?.root, FIX.path)
  assert.equal(current.sandbox.reason, 'sandbox_not_listed')

  // A stop keeps its dw.json the same way.
  host.state.focused = SHOP.id
  await fake.request('sandbox.refresh')
  assert.equal(await fake.command(COMMANDS.stop), 'Stopping the sandbox. The status bar follows it until it is stopped.')
  const stopped = b2c.runs.length
  host.state.focused = NOTES.id
  b2c.sandboxList = { data: [{ id: ID, state: 'stopped', hostName: SANDBOX_HOST }] }
  await timers.advance(FOLLOW_INTERVAL_MS)
  current = await sandbox.status()
  assert.equal(current.sandbox.state, 'stopped')
  assert.ok(b2c.runs.slice(stopped).every((run) => run.root === SHOP.path))
  current = await fake.request('sandbox.refresh')
  assert.equal(current.config, 'missing', 'released once it settled')
  sandbox.dispose()
})

test('the status bar shows the owner and its version, and the upload only while it deploys, uploads or failed', async () => {
  const b2c = new FakeB2c()
  b2c.hold.add('code deploy')
  const { fake, sandbox } = await start({ b2c })
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  await sandbox.flush()
  assert.equal(fake.bar(STATUS_ITEM)?.text, 'Sandbox started · ws-shop')
  assert.equal(fake.bar(STATUS_ITEM)?.tooltip, 'Shop uploads to ws-shop. Press to refresh.')
  assert.deepEqual(fake.bar(UPLOAD_ITEM), { id: UPLOAD_ITEM, text: 'Deploying ws-shop', tone: 'accent', icon: 'upload', tooltip: 'Shop uploads to ws-shop.', visible: true })
  b2c.release()
  await settle()
  await sandbox.flush()
  assert.deepEqual(fake.bar(UPLOAD_ITEM), { id: UPLOAD_ITEM, visible: false })
  b2c.watchers[0].emit({ level: 'info', event: 'change', path: 'x' })
  await sandbox.flush()
  assert.equal(fake.bar(UPLOAD_ITEM)?.text, 'Uploading to ws-shop')
  b2c.watchers[0].exit(1)
  await settle()
  await sandbox.flush()
  assert.deepEqual(fake.bar(UPLOAD_ITEM), { id: UPLOAD_ITEM, text: 'Upload failed', tone: 'danger', icon: 'error', tooltip: 'b2c stopped watching the workspace.', visible: true })
  assert.ok(fake.posts.some((post) => post.event === 'sandbox.changed'), 'the view hears every change')
  sandbox.dispose()
})

test('a deploy notifies when it ends, well or not', async () => {
  const b2c = new FakeB2c()
  const { fake, sandbox } = await start({ b2c })
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  await settle()
  b2c.fail.set('code deploy', 'b2c_failed')
  await fake.request('sandbox.deploy')
  await settle()
  const notices = fake.calls.filter((call) => call.method === 'notifications.show').map((call) => call.params)
  assert.deepEqual(notices, [
    { title: 'Deployed ws-shop', body: 'The changes of Shop are uploaded as they are saved.' },
    { title: 'The deploy failed', body: 'Shop: b2c ended with an error.' }
  ])
  sandbox.dispose()
})

test('a stored version whose workspace a whole list no longer holds is offered for deletion, by hand only', async () => {
  const { b2c, fake, host, sandbox } = await start()
  await fake.request('sandbox.pick', { workspaceId: FIX.id })
  await settle()
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  await settle()
  host.state.listed = [SHOP, REMOTE]
  host.state.truncated = true
  assert.deepEqual((await fake.request('sandbox.status')).leftovers, [], 'a short list offers nothing')
  host.state.truncated = false
  const status = await fake.request('sandbox.status')
  assert.deepEqual(status.leftovers, [{ workspaceId: FIX.id, codeVersion: 'ws-checkout-fix', checkable: true }])
  assert.ok(!b2c.commands().some((c) => c.startsWith('code delete')), 'listing it deletes nothing')
  await fake.request('sandbox.forget', { workspaceId: FIX.id })
  await settle()
  assert.ok(b2c.commands().includes('code delete ws-checkout-fix --force'))
  assert.deepEqual((await fake.request('sandbox.status')).leftovers, [])
  sandbox.dispose()
})

test('a leftover in a hidden project, or one Orca cannot vouch for, is shown but cannot be deleted', async () => {
  const { b2c, fake, host, sandbox } = await start()
  host.state.listed = [{ ...SHOP, projectId: 'p-shop' }, { ...FIX, projectId: 'p-hidden' }, REMOTE]
  await fake.request('sandbox.pick', { workspaceId: FIX.id })
  await settle()
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  await settle()
  host.state.listed = [{ ...SHOP, projectId: 'p-shop' }, REMOTE]
  host.state.hidden = ['p-hidden']
  assert.deepEqual((await fake.request('sandbox.status')).leftovers, [{ workspaceId: FIX.id, codeVersion: 'ws-checkout-fix', checkable: false }])
  await assert.rejects(fake.request('sandbox.forget', { workspaceId: FIX.id }), coded('workspace_hidden'))
  host.state.hidden = null
  assert.equal((await fake.request('sandbox.status')).leftovers[0].checkable, false, 'Orca cannot say which projects are hidden')
  await assert.rejects(fake.request('sandbox.forget', { workspaceId: FIX.id }), coded('workspace_hidden'))
  assert.ok(!b2c.commands().some((c) => c.startsWith('code delete')))
  host.state.hidden = []
  assert.equal((await fake.request('sandbox.status')).leftovers[0].checkable, true)
  sandbox.dispose()
})

test('the view’s state is answered even when the workspace list never comes', async () => {
  const { fake, host, timers, sandbox } = await start()
  host.state.listHangs = true
  const answer = fake.request('sandbox.status')
  await timers.advance(HOST_TIMEOUT_MS)
  const status = await answer
  assert.deepEqual(status.workspaces, [])
  assert.deepEqual(status.leftovers, [])
  sandbox.dispose()
})

test('choosing another sandbox stops the upload and the start being followed, and reads the new sandbox’s list', async () => {
  const { b2c, fake, sandbox } = await start()
  await fake.request('sandbox.pick', { workspaceId: SHOP.id })
  await settle()
  b2c.sandboxList = { data: [{ id: 'aaaaaaaa-1111-2222-3333-444444444444', state: 'stopped', hostName: SANDBOX_HOST, createdAt: '2024-01-02T03:04:05Z' }] }
  await fake.request('sandbox.refresh')
  await fake.request('sandbox.start')
  assert.equal((await fake.request('sandbox.status')).sandbox.following, 'start')
  const lists = b2c.commands().filter((command) => command === 'sandbox list').length

  b2c.sandboxList = { data: [{ id: 'bbbbbbbb-1111-2222-3333-444444444444', state: 'started', hostName: 'sandbox-02.example.com', createdAt: '2024-03-01T00:00:00Z' }] }
  b2c.changeSandbox('sandbox-02.example.com')
  await settle()
  const status = await fake.request('sandbox.status')
  assert.equal(status.sandbox.following, null, 'the start is no longer followed')
  assert.equal(status.sandbox.state, 'started', 'the new sandbox’s list was read')
  assert.equal(b2c.commands().filter((command) => command === 'sandbox list').length, lists + 1)
  assert.deepEqual([status.upload.state, status.upload.reason, status.upload.deployed], ['failed', 'sandbox_changed', false])
  assert.equal(b2c.watchers.filter((watcher) => !watcher.stopped).length, 0, 'no watcher uploads to the new sandbox')
  sandbox.dispose()
})

test('review round 5: a pick answers within its own bound with the state as it is, and goes on behind it', async () => {
  const { b2c, fake, timers, sandbox } = await start()
  // The new name's check on the sandbox takes its time.
  b2c.hold.add('code list')
  let answered: SandboxStatus | null = null
  void fake.request('sandbox.pick', { workspaceId: SHOP.id }).then((status) => (answered = status))
  await settle()
  await timers.advance(ANSWER_WITHIN_MS)
  await settle()
  assert.ok(answered, 'answered before the view’s own bound')
  assert.equal((answered as unknown as SandboxStatus).upload.state, 'none', 'with the state as it is')
  // The pick goes on: the list comes, the deploy runs, the workspace uploads.
  b2c.hold.clear()
  b2c.release(b2c.held.findIndex((held) => held.args.join(' ') === 'code list'))
  await settle()
  assert.equal((await fake.request('sandbox.status')).upload.state, 'watching')

  // One that fails after it was answered says so as the problem of the pick.
  await fake.request('sandbox.release')
  b2c.hold.add('code list')
  b2c.codeVersions = []
  const late = fake.request('sandbox.pick', { workspaceId: FIX.id })
  await settle()
  await timers.advance(ANSWER_WITHIN_MS)
  await late
  b2c.hold.clear()
  b2c.release(b2c.held.map((held) => held.args.join(' ')).lastIndexOf('code list'), 'b2c_failed')
  await settle()
  assert.deepEqual((await fake.request('sandbox.status')).problem, { action: 'pick', code: 'b2c_failed' })
  sandbox.dispose()
})

test('a workspace whose project cannot be told is named all the same: naming reads no setting', async () => {
  const projects = storedSettings(coreStorage(), (target) => (target.workspaceId === FIX.id ? undefined : 'project:shop'))
  const { fake, sandbox } = await start({ projects })
  assert.equal((await fake.request('sandbox.pick', { workspaceId: FIX.id })).upload.codeVersion, 'ws-checkout-fix')
  sandbox.dispose()
})

test('review round 2: started while the project could not be told, the view hears once it is', async () => {
  let known = false
  const projects = storedSettings(coreStorage({ 'core.settings': { 'project:shop': { stagingSuffix: '_qa' } } }), () => (known ? 'project:shop' : undefined))
  const { fake, sandbox } = await start({ projects })
  const before = fake.posts.length
  known = true
  await (projects as ReturnType<typeof memorySettings>).refresh()
  await sandbox.flush()
  assert.ok(fake.posts.slice(before).some((post) => post.event === 'sandbox.changed'), 'the view is told the state again')
  assert.equal((await fake.request('sandbox.pick', { workspaceId: FIX.id })).upload.codeVersion, 'ws-checkout-fix')
  sandbox.dispose()
})
