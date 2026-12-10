// The worker over a mock host, a fake b2c and an invented dw.json: core.status, what reaches the
// panel, storage and the log, and deactivation over pieces written here.
import type { JsonValue } from 'orca'
import { assert, mockHost, mountWorker, test, type TestWorker } from 'orca/testing'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertNoSecrets, fakeSpawner, INVENTED_DW, INVENTED_DW_WITH_CONFIGS, makeWorkspace, throughOrca, type SpawnCall } from '../core/test-support'
import type { WorkerPiece } from '../core/piece'
import { DEFAULT_SETTINGS, type SettingKey } from '../core/settings'
import { createActivate, deactivate } from './worker'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']
const MACHINE = {
  platform: 'linux',
  env: { PATH: '/fake/bin' },
  homedir: '/home/someone',
  isFile: async (path: string) => path === '/fake/bin/b2c',
  isDirectory: async () => true
}
const ABSENT = { sandbox: 'absent', development: 'absent', staging: 'absent', production: 'absent' }
const { b2cPath: _machine, ...DEFAULT_VALUES } = DEFAULT_SETTINGS

function hostFor(root: string | null, storage: Record<string, JsonValue> = {}, hostId: string | null = 'local') {
  return mockHost({
    capabilities: CAPABILITIES,
    storage,
    results: {
      'workspace.list': {
        workspaces: root ? [{ id: 'w1', kind: 'folder', name: 'shop', path: root, branch: null, hostId }] : [],
        truncated: false
      },
      'workspace.readContext': root ? { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] } : null
    }
  })
}

async function mount(root: string | null, script: (call: SpawnCall) => void, storage: Record<string, JsonValue> = {}, hostId: string | null = 'local') {
  const spawn = fakeSpawner(script)
  // As a panel receives each answer across Orca (src/core/test-support.ts).
  const worker = throughOrca(await mountWorker({ default: createActivate({ ...MACHINE, spawn: spawn.spawn, killTree: (child) => child.kill() }), deactivate }, { host: hostFor(root, storage, hostId) }))
  return { worker, calls: spawn.calls }
}

const VERSION = '@salesforce/b2c-cli/9.8.7 linux-x64 node-v24.0.0\n'

test('core.status: b2c found, the state of dw.json and of each role, every piece', async () => {
  const root = makeWorkspace()
  try {
    const { worker, calls } = await mount(root, (call) => call.child.finish(0, VERSION))
    const status = await worker.request('core.status', { locale: 'es-ES' })
    assert.deepEqual(status, {
      b2c: { found: true, version: '9.8.7' },
      config: 'ok',
      // Staging has a host and a client id but no secret; production has no host.
      instances: { sandbox: 'ready', development: 'ready', staging: 'incomplete', production: 'absent' },
      pieces: ['isml', 'sandbox', 'errors', 'debugger', 'engine', 'editor'],
      // The workspace the plugin is on, by name, and why: never its path.
      workspace: { name: 'shop', reason: 'focused' },
      // The file lists no other sandbox: its plain keys are the sandbox; the file has its token.
      sandbox: { names: [], chosen: null, file: status.sandbox?.file ?? null, plain: null },
      // The plugin's own settings: the defaults, kept for the folder of its dw.json (no project).
      settings: { values: DEFAULT_VALUES, kept: true, token: status.settings?.token, b2cPath: '' }
    })
    assert.match(status.settings?.token ?? '', /^[0-9a-f]{64}$/, 'an opaque token of the scope, never the scope')
    assert.match(status.sandbox?.file ?? '', /^[0-9a-f]{64}$/)
    // The status asks b2c for its version, once. A piece may have asked for something of its
    // own when it started: that is its business, and its own tests'.
    const version = calls.filter((call) => call.args[0] === '--version')
    assert.equal(version.length, 1, 'b2c --version ran once')
    assert.deepEqual(version[0].args, ['--version'])
    assert.equal(version[0].options.cwd, '/home/someone')
    // The panel's language is kept for notifications, under core's namespace.
    assert.equal(worker.host.data().storage['core.locale'], 'es-ES')
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('core.status never throws: a missing or failing b2c is not found, with a reason', async () => {
  const cases: [string, (call: SpawnCall) => void, Record<string, JsonValue>, string][] = [
    ['wrong path', () => {}, { 'core.b2cPath': '/nowhere/b2c' }, 'b2c_not_found'],
    ['cannot start', (call) => call.child.emit('error', Object.assign(new Error('spawn failed'), { code: 'EACCES' })), {}, 'b2c_failed'],
    ['exits with an error', (call) => call.child.finish(126, '', 'ERROR: broken\n'), {}, 'b2c_failed'],
    ['prints no version', (call) => call.child.finish(0, 'hello\n'), {}, 'no_version']
  ]
  for (const [name, script, storage, reason] of cases) {
    const { worker } = await mount(null, script, storage)
    const status = await worker.request('core.status', {})
    assert.deepEqual(status.b2c, { found: false, version: null, reason }, name)
    assert.equal(status.config, 'missing', name)
    assert.deepEqual(status.instances, ABSENT, name)
    await worker.deactivate()
  }
})

/** A worker whose `b2c --version` answers only when the test says, and whose status waits for it briefly. */
async function mountSlowVersion() {
  const held: SpawnCall[] = []
  const spawn = fakeSpawner((call) => {
    if (call.args[0] === '--version') held.push(call)
    else call.child.finish(0, '{}')
  })
  const worker = throughOrca(
    await mountWorker({ default: createActivate({ ...MACHINE, spawn: spawn.spawn, killTree: (child) => child.kill(), pieces: [], versionWaitMs: 5 }), deactivate }, { host: hostFor(null) })
  )
  const told = () => worker.posts.filter((post) => post.event === 'core.changed' && (post.payload as { key?: string }).key === 'b2c').length
  return { worker, held, told }
}

/** Lets what an answered process sets off settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

test('core.status: several at once start one b2c --version, and none waits for a slow one; the panel is told when it answers', async () => {
  const { worker, held, told } = await mountSlowVersion()
  const answers = await Promise.all([worker.request('core.status', {}), worker.request('core.status', {}), worker.request('core.status', {})])
  // Answered without the version: a first read still runs, which is no b2c missing.
  for (const status of answers) assert.deepEqual(status.b2c, { found: false, version: null, checking: true })
  assert.equal(held.length, 1, 'one process for every status')
  held[0].child.finish(0, VERSION)
  await settle()
  assert.equal(told(), 1, 'core.changed once the version is read')
  assert.deepEqual((await worker.request('core.status', {})).b2c, { found: true, version: '9.8.7' })
  assert.equal(held.length, 1, 'a version read is reused: no process')
  // The setup's refresh reads it again; a timeout then keeps the version known.
  assert.deepEqual((await worker.request('core.status', { recheck: true })).b2c, { found: true, version: '9.8.7' })
  assert.equal(held.length, 2)
  await worker.deactivate()
})

test('deactivation stops a b2c --version still running, and tells the panel nothing after', async () => {
  const { worker, held, told } = await mountSlowVersion()
  assert.equal((await worker.request('core.status', {})).b2c.checking, true)
  await worker.deactivate()
  assert.equal(held[0].child.killed, true, 'no process left')
  held[0].child.finish(0, VERSION)
  await settle()
  assert.equal(told(), 0)
})

test('core.status says a dw.json that is not JSON is invalid, not that four roles are absent', async () => {
  const root = makeWorkspace(`{ "hostname": "${INVENTED_DW.hostname}", "password": "${INVENTED_DW.password}" broken`)
  try {
    const { worker } = await mount(root, (call) => call.child.finish(0, VERSION))
    const status = await worker.request('core.status', {})
    assert.equal(status.config, 'invalid')
    assert.deepEqual(status.instances, ABSENT)
    assertNoSecrets(JSON.stringify(status), 'the answer')
    assertNoSecrets(worker.logs.join('\n'), 'the log')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('values read from dw.json reach only the child’s environment: not the panel, storage, log or posts', async () => {
  const root = makeWorkspace()
  try {
    const leaky = (call: SpawnCall) => call.child.finish(0, VERSION, `INFO: ${JSON.stringify(call.options.env)}\n`)
    const { worker } = await mount(root, leaky)
    const answers = [await worker.request('core.status', { locale: 'en' }), await worker.request('core.status', {})]
    assertNoSecrets(JSON.stringify(answers), 'an answer to the panel')
    assertNoSecrets(JSON.stringify(worker.host.data()), 'storage or settings')
    assertNoSecrets(worker.logs.join('\n'), 'the log')
    assertNoSecrets(JSON.stringify(worker.posts), 'a post to the panel')
    assertNoSecrets(JSON.stringify(worker.host.calls), 'a host call')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the uploading workspace, not the focused one, decides which dw.json is read', async () => {
  const focused = makeWorkspace({ hostname: 'focused-01.example.com' })
  const uploading = makeWorkspace({ hostname: 'uploading-01.example.com', 'hostname-dev': 'dev-01.example.com' })
  try {
    const host = mockHost({
      capabilities: CAPABILITIES,
      storage: { 'core.uploading': 'w2' },
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'w1', kind: 'folder', name: 'a', path: focused, branch: null, hostId: 'local' },
            { id: 'w2', kind: 'folder', name: 'b', path: uploading, branch: null, hostId: 'local' }
          ],
          truncated: false
        },
        'workspace.readContext': { workspaceId: 'w1', branch: '', displayName: 'a', terminals: [] }
      }
    })
    const spawn = fakeSpawner((call) => call.child.finish(0, VERSION))
    const worker = await mountWorker({ default: createActivate({ ...MACHINE, spawn: spawn.spawn }), deactivate }, { host })
    const status = await worker.request('core.status', {})
    // Only the uploading workspace's file has a development host; neither has credentials.
    assert.equal(status.instances.development, 'incomplete')
    await worker.deactivate()
  } finally {
    rmSync(focused, { recursive: true, force: true })
    rmSync(uploading, { recursive: true, force: true })
  }
})

test('a workspace on another host is never read as a folder of this machine', async () => {
  // The same path exists here and holds a dw.json, but the workspace lives elsewhere.
  const root = makeWorkspace()
  try {
    for (const hostId of ['ssh:build-01', 'runtime:remote']) {
      const { worker } = await mount(root, (call) => call.child.finish(0, VERSION), {}, hostId)
      const status = await worker.request('core.status', {})
      assert.equal(status.config, 'missing', hostId)
      assert.deepEqual(status.instances, ABSENT, hostId)
      await worker.deactivate()
    }
    for (const hostId of ['local', null]) {
      const { worker } = await mount(root, (call) => call.child.finish(0, VERSION), {}, hostId)
      assert.equal((await worker.request('core.status', {})).config, 'ok', String(hostId))
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('focus on a workspace with no dw.json keeps the last one that had one, and core.status says so', async () => {
  const shop = makeWorkspace()
  const notes = mkdtempSync(join(tmpdir(), 'sfcc-tools-notes-'))
  try {
    const focus = (id: string) => ({ workspaceId: id, branch: '', displayName: id, terminals: [] })
    const host = mockHost({
      capabilities: CAPABILITIES,
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'w-shop', kind: 'folder', name: 'shop', path: shop, branch: null, hostId: 'local' },
            { id: 'w-notes', kind: 'folder', name: 'notes', path: notes, branch: null, hostId: 'local' }
          ],
          truncated: false
        },
        'workspace.readContext': focus('w-notes')
      }
    })
    const spawn = fakeSpawner((call) => call.child.finish(0, VERSION))
    // Whether a folder has a dw.json is asked of the disk, as the real worker asks it.
    const machine = { ...MACHINE, isFile: async (path: string) => path === '/fake/bin/b2c' || existsSync(path) }
    const worker = await mountWorker({ default: createActivate({ ...machine, spawn: spawn.spawn }), deactivate }, { host })
    const first = await worker.request('core.status', {})
    assert.equal(first.config, 'missing', 'nothing kept yet: the focused folder, which has none')
    assert.deepEqual(first.workspace, { name: 'notes', reason: 'focused' })
    host.respond('workspace.readContext', focus('w-shop'))
    const onShop = await worker.request('core.status', {})
    assert.equal(onShop.config, 'ok')
    assert.deepEqual(onShop.workspace, { name: 'shop', reason: 'focused' })
    host.respond('workspace.readContext', focus('w-notes'))
    const kept = await worker.request('core.status', {})
    assert.equal(kept.config, 'ok', 'the environments stay')
    assert.equal(kept.instances.sandbox, 'ready')
    assert.deepEqual(kept.workspace, { name: 'shop', reason: 'kept' })
    assert.equal(worker.host.data().storage['core.keptWorkspace'], 'w-shop', 'kept by id, never by path')
    assertNoSecrets(JSON.stringify(kept), 'the answer')
    await worker.deactivate()
  } finally {
    rmSync(shop, { recursive: true, force: true })
    rmSync(notes, { recursive: true, force: true })
  }
})

test('the focus moving is heard: A, then B (each with a dw.json), then notes keeps B with nothing asked between', async () => {
  const shop = makeWorkspace()
  const fix = makeWorkspace()
  const notes = mkdtempSync(join(tmpdir(), 'sfcc-tools-notes-'))
  try {
    const focus = (id: string) => ({ workspaceId: id, branch: '', displayName: id, terminals: [] })
    const host = mockHost({
      capabilities: CAPABILITIES,
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'w-shop', kind: 'folder', name: 'shop', path: shop, branch: null, hostId: 'local' },
            { id: 'w-fix', kind: 'folder', name: 'fix', path: fix, branch: null, hostId: 'local' },
            { id: 'w-notes', kind: 'folder', name: 'notes', path: notes, branch: null, hostId: 'local' }
          ],
          truncated: false
        },
        'workspace.readContext': focus('w-shop')
      }
    })
    const spawn = fakeSpawner((call) => call.child.finish(0, VERSION))
    const machine = { ...MACHINE, isFile: async (path: string) => path === '/fake/bin/b2c' || existsSync(path) }
    const worker = await mountWorker({ default: createActivate({ ...machine, spawn: spawn.spawn, pieces: [] }), deactivate }, { host })
    assert.deepEqual((await worker.request('core.status', {})).workspace, { name: 'shop', reason: 'focused' })
    // Orca says the focus moved; nothing asks which workspace the plugin is on meanwhile.
    for (const id of ['w-fix', 'w-notes']) {
      host.respond('workspace.readContext', focus(id))
      await worker.emit('workspace.changed', { context: focus(id) })
    }
    assert.deepEqual((await worker.request('core.status', {})).workspace, { name: 'fix', reason: 'kept' })
    await worker.deactivate()
  } finally {
    for (const folder of [shop, fix, notes]) rmSync(folder, { recursive: true, force: true })
  }
})

test('review: a burst of 60 focus changes costs the whole worker a few lists, never one or three per change', async () => {
  const shop = makeWorkspace()
  const fix = makeWorkspace()
  const notes = mkdtempSync(join(tmpdir(), 'sfcc-tools-notes-'))
  try {
    const focus = (id: string) => ({ workspaceId: id, branch: '', displayName: id, terminals: [] })
    const rows = [
      { id: 'w-shop', kind: 'folder', name: 'shop', path: shop, branch: null, hostId: 'local' },
      { id: 'w-fix', kind: 'folder', name: 'fix', path: fix, branch: null, hostId: 'local' },
      { id: 'w-notes', kind: 'folder', name: 'notes', path: notes, branch: null, hostId: 'local' }
    ]
    // Every list of the whole path, the worker's own handler included, over a host that takes 20 ms.
    let lists = 0
    let inFlight = 0
    let most = 0
    let focused = 'w-shop'
    const host = mockHost({
      capabilities: CAPABILITIES,
      results: {
        'workspace.list': async () => {
          lists++
          most = Math.max(most, ++inFlight)
          await new Promise((resolve) => setTimeout(resolve, 20))
          inFlight--
          return { workspaces: rows, truncated: false }
        },
        'workspace.readContext': () => focus(focused)
      }
    })
    const spawn = fakeSpawner((call) => call.child.finish(0, VERSION))
    const machine = { ...MACHINE, isFile: async (path: string) => path === '/fake/bin/b2c' || existsSync(path) }
    const worker = await mountWorker({ default: createActivate({ ...machine, spawn: spawn.spawn, pieces: [] }), deactivate }, { host })
    assert.deepEqual((await worker.request('core.status', {})).workspace, { name: 'shop', reason: 'focused' })
    /** Waits until no list was asked for 300 ms: the burst and everything it set off are done. */
    const quiet = async () => {
      for (let seen = -1; seen !== lists; ) {
        seen = lists
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
    }
    await quiet()
    lists = 0
    most = 0
    // shop, fix, notes, shop…: the last one with a file is fix; the focus ends on notes.
    const order = ['w-shop', 'w-fix', 'w-notes']
    const events: Promise<unknown>[] = []
    for (let i = 0; i < 60; i++) {
      focused = order[i % 3]
      events.push(worker.emit('workspace.changed', { context: focus(focused) }))
    }
    await Promise.all(events)
    await quiet()
    assert.ok(lists <= 6, `a few lists for the whole burst, ${lists} here`)
    assert.ok(most <= 2, `never many at once, ${most} here`)
    assert.deepEqual((await worker.request('core.status', {})).workspace, { name: 'fix', reason: 'kept' })
    await worker.deactivate()
  } finally {
    for (const folder of [shop, fix, notes]) rmSync(folder, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// Deactivation: every piece stops, each within its own bound

/** Pieces written here, so the test expects nothing of what the plugin's pieces are. */
function stopping(id: WorkerPiece['id'], dispose: () => void | Promise<void>): WorkerPiece {
  return { id, activate: () => ({ dispose }) }
}

async function mountPieces(pieces: WorkerPiece[], disposeBoundMs = 100) {
  const spawn = fakeSpawner((call) => call.child.finish(0, VERSION))
  return mountWorker({ default: createActivate({ ...MACHINE, spawn: spawn.spawn, pieces, disposeBoundMs }), deactivate }, { host: hostFor(null) })
}

test('deactivation waits for a piece that stops asynchronously', async () => {
  let stopped = false
  const worker = await mountPieces([
    stopping('sandbox', async () => {
      await new Promise((resolve) => setTimeout(resolve, 40))
      stopped = true
    })
  ])
  await worker.deactivate()
  assert.ok(stopped, 'resolved only once the piece had stopped')
  assert.ok(!worker.logs.some((line) => /stop/.test(line)), worker.logs.join(' | '))
})

test('a piece that hangs past its bound is let go: the others stop, and the log names only the piece', async () => {
  const stopped: string[] = []
  const worker = await mountPieces(
    [
      stopping('sandbox', () => {
        stopped.push('sandbox')
      }),
      stopping('errors', () => new Promise<void>(() => {})),
      stopping('engine', async () => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        stopped.push('engine')
      })
    ],
    150
  )
  const started = Date.now()
  await worker.deactivate()
  const took = Date.now() - started
  assert.ok(took >= 140 && took < 1500, `waited about the bound, not for ever (${took} ms)`)
  assert.deepEqual(stopped.sort(), ['engine', 'sandbox'])
  assert.deepEqual(
    worker.logs.filter((line) => /stop/.test(line)),
    ['[errors] did not stop within 150 ms']
  )
})

test('a piece that throws or rejects while stopping keeps none of the others from stopping, and only its code is logged', async () => {
  const stopped: string[] = []
  const secret = INVENTED_DW.password
  const worker = await mountPieces([
    stopping('sandbox', () => {
      throw Object.assign(new Error(`cannot stop ${secret}`), { code: 'EBUSY' })
    }),
    stopping('errors', () => {
      stopped.push('errors')
    }),
    stopping('engine', async () => {
      throw new Error(`rejected with ${secret}`)
    }),
    stopping('editor', () => {
      stopped.push('editor')
    })
  ])
  await worker.deactivate()
  assert.deepEqual(stopped.sort(), ['editor', 'errors'])
  assert.deepEqual(
    worker.logs.filter((line) => /stop/.test(line)).sort(),
    ['[engine] failed to stop: error', '[sandbox] failed to stop: EBUSY']
  )
  assertNoSecrets(worker.logs.join('\n'), 'the log')
})

test('core.chooseSandbox chooses among the names the file lists, keeps the choice in core’s storage, and answers the setup', async () => {
  const root = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  try {
    const { worker } = await mount(root, (call) => call.child.finish(0, VERSION))
    const shown = (await worker.request('core.status', {})).sandbox
    assert.deepEqual([shown?.names, shown?.chosen], [['alpha', 'beta'], null])
    const file = shown?.file ?? ''
    assert.match(file, /^[0-9a-f]{64}$/, 'the file is named by a token, never by its path')
    assert.ok(!file.includes(root))
    const chosen = await worker.request('core.chooseSandbox', { name: 'beta', file })
    assert.deepEqual(chosen.sandbox, { names: ['alpha', 'beta'], chosen: 'beta', file, plain: null })
    assert.equal(chosen.instances.sandbox, 'ready')
    // Kept in core's storage, with the salt of the ids once one is asked; never a host or a secret.
    const storage = worker.host.data().storage
    assert.deepEqual(Object.values(storage['core.sandboxChoices'] as Record<string, string>), ['beta'])
    assertNoSecrets(JSON.stringify(storage), 'storage')
    const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected
    // A name the file does not list: refused with its code, nothing chosen.
    await assert.rejects(worker.request('core.chooseSandbox', { name: 'gamma', file }), code('sandbox_not_found'))
    assert.equal((await worker.request('core.status', {})).sandbox?.chosen, 'beta')
    await assert.rejects(worker.request('core.chooseSandbox', { name: 42 as never, file }), code('invalid_params'))
    await assert.rejects(worker.request('core.chooseSandbox', { name: null } as never), code('invalid_params'))
    assert.deepEqual((await worker.request('core.chooseSandbox', { name: null, file })).sandbox?.chosen, null)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('review fault 4: a choice made for one file never lands in another, and the panel is told when the workspace changes', async () => {
  const shop = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  const fix = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  try {
    const focus = (id: string) => ({ workspaceId: id, branch: '', displayName: id, terminals: [] })
    const host = mockHost({
      capabilities: CAPABILITIES,
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'w-shop', kind: 'folder', name: 'shop', path: shop, branch: null, hostId: 'local' },
            { id: 'w-fix', kind: 'folder', name: 'fix', path: fix, branch: null, hostId: 'local' }
          ],
          truncated: false
        },
        'workspace.readContext': focus('w-shop')
      }
    })
    const spawn = fakeSpawner((call) => call.child.finish(0, VERSION))
    const machine = { ...MACHINE, isFile: async (path: string) => path === '/fake/bin/b2c' || existsSync(path) }
    const worker = throughOrca(await mountWorker({ default: createActivate({ ...machine, spawn: spawn.spawn, pieces: [] }), deactivate }, { host }))
    const onShop = await worker.request('core.status', {})
    // The focus moves to the fix, whose file lists the same names, before the choice comes.
    host.respond('workspace.readContext', focus('w-fix'))
    await worker.emit('workspace.changed', { context: focus('w-fix') })
    const told = () => worker.posts.some((post) => post.event === 'core.changed' && (post.payload as { key?: string }).key === 'workspace')
    // The focus change is taken in after the event: it is waited for, within a bound.
    for (let i = 0; i < 400 && !told(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(told(), 'the panel is told to read the setup again')
    // Refused with its own code, across Orca: the view then reads the fix's setup.
    await assert.rejects(worker.request('core.chooseSandbox', { name: 'alpha', file: onShop.sandbox?.file ?? '' }), (error: unknown) => (error as { code?: string }).code === 'sandbox_file_changed')
    assert.equal(worker.host.data().storage['core.sandboxChoices'], undefined, 'nothing was chosen in either file')
    // That setup gives the fix's own token, with which the choice is made there.
    const onFix = await worker.request('core.status', {})
    assert.notEqual(onFix.sandbox?.file, onShop.sandbox?.file)
    assert.equal((await worker.request('core.chooseSandbox', { name: 'alpha', file: onFix.sandbox?.file ?? '' })).sandbox?.chosen, 'alpha')
    host.respond('workspace.readContext', focus('w-shop'))
    assert.equal((await worker.request('core.status', {})).sandbox?.chosen, null, 'the shop’s file kept its own choice')
    await worker.deactivate()
  } finally {
    rmSync(shop, { recursive: true, force: true })
    rmSync(fix, { recursive: true, force: true })
  }
})

test('review round 3: a refused choice reaches the panel as Orca passes it, with its own code, and nothing is chosen', async () => {
  const root = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  try {
    const { worker } = await mount(root, (call) => call.child.finish(0, VERSION))
    const shown = await worker.request('core.status', {})
    const file = shown.sandbox?.file ?? ''
    await worker.request('core.chooseSandbox', { name: 'alpha', file })
    const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected
    // A stale token and a name not listed: neither is lost as `action_failed` on the way.
    await assert.rejects(worker.request('core.chooseSandbox', { name: 'beta', file: 'a-token-of-another-file' }), code('sandbox_file_changed'))
    await assert.rejects(worker.request('core.chooseSandbox', { name: 'gamma', file }), code('sandbox_not_found'))
    assert.equal((await worker.request('core.status', {})).sandbox?.chosen, 'alpha', 'nothing chosen by either')
    // A malformed one is still the host's own code, as Orca passes it.
    await assert.rejects(worker.request('core.chooseSandbox', { name: 42 as never, file }), code('invalid_params'))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('review round 4: a refusal any piece throws crosses Orca to its caller with its code and what it carries; other errors as before', async () => {
  // A piece written here: its handlers throw what a refusal, a host error and a system error look like.
  const piece: WorkerPiece = {
    id: 'isml',
    activate(ctx) {
      const handlers = [
        ctx.orca.panels.handle('probe.refuse' as never, (() => {
          throw Object.assign(new Error('nothing of the file here'), { code: 'made_up_refusal', detail: 'masked ***', argument: 2, exitCode: 1, secret: 'not carried' })
        }) as never),
        ctx.orca.panels.handle('probe.host' as never, (() => {
          throw Object.assign(new Error('busy'), { code: 'conflict' })
        }) as never),
        ctx.orca.panels.handle('probe.system' as never, (() => {
          throw Object.assign(new Error('no such file C:/somewhere'), { code: 'ENOENT' })
        }) as never)
      ]
      return { dispose: () => handlers.forEach((handler) => handler.dispose()) }
    }
  }
  const worker = throughOrca(await mountWorker({ default: createActivate({ ...MACHINE, spawn: fakeSpawner().spawn, pieces: [piece] }), deactivate }, { host: hostFor(null) }))
  const failure = async (name: string) => {
    try {
      await (worker.request as (name: string, input: unknown) => Promise<unknown>)(name, {})
    } catch (error) {
      return error as Record<string, unknown>
    }
    return null
  }
  const refused = await failure('probe.refuse')
  assert.deepEqual([refused?.code, refused?.detail, refused?.argument, refused?.exitCode], ['made_up_refusal', 'masked ***', 2, 1])
  assert.equal(refused?.secret, undefined, 'only what a refusal carries crosses')
  assert.ok(!String(refused?.message).includes('nothing of the file'), 'never its message')
  assert.equal((await failure('probe.host'))?.code, 'conflict', 'a host error crosses as it always did')
  assert.equal((await failure('probe.system'))?.code, 'action_failed', 'a system error is no refusal: a generic failure, as before')
  await worker.deactivate()
})


// ---------------------------------------------------------------------------------------------
// The plugin's own settings, kept per project

/** A project's setting, set as the view sets it: with the token of the scope `core.status` showed. */
async function setting(worker: Pick<TestWorker, 'request'>, input: { key: string; value: string | number | boolean | string[] }) {
  const token = (await worker.request('core.status', {})).settings?.token ?? ''
  return worker.request('core.setSetting', { ...input, token })
}

const focusOn = (id: string) => ({ workspaceId: id, branch: '', displayName: id, terminals: [] })
const refusedWith = (expected: string) => (error: unknown) => {
  assert.equal((error as { code?: string }).code, expected)
  return true
}

/** Two projects, `shop` and `outlet`, each a workspace with a dw.json; and a piece that records the changes it hears. */
async function twoProjects(check: (setup: { worker: TestWorker; host: ReturnType<typeof mockHost>; heard: SettingKey[]; read: () => Promise<Record<string, unknown>> }) => Promise<void>) {
  const shop = makeWorkspace()
  const outlet = makeWorkspace()
  try {
    const host = mockHost({
      capabilities: CAPABILITIES,
      results: {
        'workspace.list': {
          workspaces: [
            { id: 'w-shop', kind: 'worktree', name: 'shop', path: shop, branch: 'main', hostId: 'local', projectId: 'p-shop' },
            { id: 'w-outlet', kind: 'worktree', name: 'outlet', path: outlet, branch: 'main', hostId: 'local', projectId: 'p-outlet' }
          ],
          truncated: false
        },
        'workspace.readContext': focusOn('w-shop')
      }
    })
    const heard: SettingKey[] = []
    let read: () => Promise<Record<string, unknown>> = async () => ({})
    // A piece written here: it reads the values as every piece does, and hears their changes.
    const piece: WorkerPiece = {
      id: 'isml',
      activate(ctx) {
        read = () => ctx.settings.read()
        return ctx.settings.onDidChange((key) => heard.push(key))
      }
    }
    const machine = { ...MACHINE, isFile: async (path: string) => path === '/fake/bin/b2c' || existsSync(path) }
    const worker = throughOrca(await mountWorker({ default: createActivate({ ...machine, spawn: fakeSpawner((call) => call.child.finish(0, VERSION)).spawn, pieces: [piece] }), deactivate }, { host }))
    await check({ worker, host, heard, read: () => read() })
    await worker.deactivate()
  } finally {
    rmSync(shop, { recursive: true, force: true })
    rmSync(outlet, { recursive: true, force: true })
  }
}

/** Waits a little for what a focus change starts, which is taken in after its event. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
}

test('core.setSetting keeps a value for the project worked on, and the pieces that read it hear it', () =>
  twoProjects(async ({ worker, heard, read }) => {
    const set = await setting(worker, { key: 'stagingSuffix', value: 'shop_' })
    assert.equal(set.settings?.values.stagingSuffix, 'shop_')
    assert.equal(set.settings?.kept, true)
    assert.equal((await read()).stagingSuffix, 'shop_', 'a piece reads it through its settings')
    assert.ok(heard.includes('stagingSuffix'), 'and hears that it changed')
    assert.deepEqual(worker.host.data().storage['core.settings'], { 'project:p-shop': { stagingSuffix: 'shop_' } })
    // Orca's own settings are neither read nor written.
    assert.deepEqual(worker.host.data().settings, {})
    assert.ok(worker.posts.some((post) => post.event === 'core.changed'), 'the panel reads the setup again')
  }))

test('two projects keep their own values: moving to the other tells the pieces what differs', () =>
  twoProjects(async ({ worker, host, heard, read }) => {
    await setting(worker, { key: 'errorsInterval', value: 15 })
    await setting(worker, { key: 'readMetadataRef', value: false })
    heard.length = 0
    host.respond('workspace.readContext', focusOn('w-outlet'))
    await worker.emit('workspace.changed', { context: focusOn('w-outlet') })
    await until(() => heard.length >= 2)
    assert.deepEqual(heard.slice().sort(), ['errorsInterval', 'readMetadataRef'])
    assert.deepEqual((await worker.request('core.status', {})).settings?.values, DEFAULT_VALUES, 'the outlet reads its defaults')
    await setting(worker, { key: 'errorsInterval', value: 60 })
    host.respond('workspace.readContext', focusOn('w-shop'))
    await worker.emit('workspace.changed', { context: focusOn('w-shop') })
    const shop = await read()
    assert.deepEqual([shop.errorsInterval, shop.readMetadataRef], [15, false], 'the shop kept its own')
  }))

test('a value a setting does not take is refused across Orca with its own code, and nothing is kept', () =>
  twoProjects(async ({ worker }) => {
    await assert.rejects(setting(worker, { key: 'metadataRef', value: 'origin/a..b' }), refusedWith('ref_invalid'))
    await assert.rejects(setting(worker, { key: 'stagingSuffix', value: '-stg"' }), refusedWith('suffix_invalid'))
    await assert.rejects(setting(worker, { key: 'errorsInterval', value: 7 }), refusedWith('interval_invalid'))
    await assert.rejects(setting(worker, { key: 'errorsFilter', value: ['warn'] }), refusedWith('log_files_invalid'))
    // A code version's prefix and ticket keys are settings no more.
    await assert.rejects(setting(worker, { key: 'codeVersionPrefix', value: 'dev_' }), refusedWith('setting_unknown'))
    await assert.rejects(setting(worker, { key: 'ticketKeys', value: 'ABC' }), refusedWith('setting_unknown'))
    await assert.rejects(setting(worker, { key: 'configFile', value: 'other.json' }), refusedWith('setting_unknown'))
    await assert.rejects(worker.request('core.setSetting', { key: 42 as never, value: 'x' }), refusedWith('invalid_params'))
    // A project's value with no token.
    await assert.rejects(worker.request('core.setSetting', { key: 'stagingSuffix', value: 'dev_' }), refusedWith('invalid_params'))
    assert.equal(worker.host.data().storage['core.settings'], undefined)
    assert.deepEqual((await worker.request('core.status', {})).settings?.values, DEFAULT_VALUES)
  }))

test('a workspace with no project keeps its values by its dw.json folder; one with neither keeps none', async () => {
  const root = makeWorkspace()
  try {
    const { worker } = await mount(root, (call) => call.child.finish(0, VERSION))
    await setting(worker, { key: 'developmentSuffix', value: '.dev' })
    const kept = worker.host.data().storage['core.settings'] as Record<string, unknown>
    assert.deepEqual(Object.values(kept), [{ developmentSuffix: '.dev' }])
    assert.match(Object.keys(kept)[0], /^folder:/)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  const { worker } = await mount(null, (call) => call.child.finish(0, VERSION))
  const status = await worker.request('core.status', {})
  assert.deepEqual([status.settings?.kept, status.settings?.values], [false, DEFAULT_VALUES])
  await assert.rejects(setting(worker, { key: 'stagingSuffix', value: 'dev_' }), refusedWith('settings_no_project'))
  await worker.deactivate()
})

test('b2c not found: a path set for the machine is used, shown with the home folder as ~; emptied, b2c is looked for on PATH again', async () => {
  const spawn = fakeSpawner((call) => call.child.finish(0, VERSION))
  const machine = { ...MACHINE, env: { PATH: '/empty' }, isFile: async (path: string) => path === '/home/someone/tools/b2c' }
  const worker = throughOrca(await mountWorker({ default: createActivate({ ...machine, spawn: spawn.spawn, pieces: [] }), deactivate }, { host: hostFor(null) }))
  const before = await worker.request('core.status', {})
  assert.deepEqual([before.b2c.found, before.b2c.reason, before.settings?.b2cPath], [false, 'b2c_not_found', ''])
  const after = await worker.request('core.setSetting', { key: 'b2cPath', value: '~/tools/b2c' })
  assert.deepEqual(after.b2c, { found: true, version: '9.8.7' })
  assert.equal(after.settings?.b2cPath, '~/tools/b2c', 'the path typed, with the home folder as ~')
  assert.equal(spawn.calls.at(-1)?.file, '/home/someone/tools/b2c', 'the path set is the b2c run')
  assert.equal(worker.host.data().storage['core.b2cPath'], '/home/someone/tools/b2c')
  // The home folder itself is never sent, posted or logged.
  for (const sent of [JSON.stringify(after), JSON.stringify(worker.posts), worker.logs.join('\n')]) assert.ok(!sent.includes('/home/someone'), sent.slice(0, 200))
  // A refusal says why by its code, never with the value.
  const typed = '/tools/b2c-secret-folder\u0007'
  try {
    await worker.request('core.setSetting', { key: 'b2cPath', value: typed })
    assert.fail('refused')
  } catch (error) {
    assert.equal((error as { code?: string }).code, 'b2c_path_invalid')
    assert.ok(!JSON.stringify({ ...(error as object), message: (error as Error).message }).includes('secret-folder'))
  }
  // Removed: back to `b2c` on PATH, not found here.
  const removed = await worker.request('core.setSetting', { key: 'b2cPath', value: '' })
  assert.deepEqual([removed.settings?.b2cPath, removed.b2c.found], ['', false])
  assert.equal(worker.host.data().storage['core.b2cPath'], undefined)
  await worker.deactivate()
})

test('review fault 3: a value set for the project the view showed is refused once another is worked on, and lands nowhere', () =>
  twoProjects(async ({ worker, host }) => {
    const shown = await worker.request('core.status', {})
    host.respond('workspace.readContext', focusOn('w-outlet'))
    await worker.emit('workspace.changed', { context: focusOn('w-outlet') })
    // Enter pressed before the view read the outlet's setup: the shop's token comes with it.
    await assert.rejects(worker.request('core.setSetting', { key: 'stagingSuffix', value: 'shop_', token: shown.settings?.token ?? '' }), refusedWith('settings_scope_changed'))
    assert.equal(worker.host.data().storage['core.settings'], undefined, 'kept for neither project')
    const outlet = await worker.request('core.status', {})
    assert.notEqual(outlet.settings?.token, shown.settings?.token)
    await worker.request('core.setSetting', { key: 'stagingSuffix', value: 'outlet_', token: outlet.settings?.token ?? '' })
    assert.deepEqual(worker.host.data().storage['core.settings'], { 'project:p-outlet': { stagingSuffix: 'outlet_' } })
  }))

test('review fault 1: a list cut short keeps the project’s values: no defaults, no change told, no write under another key', () =>
  twoProjects(async ({ worker, host, heard, read }) => {
    await setting(worker, { key: 'stagingSuffix', value: 'shop_' })
    assert.equal((await read()).stagingSuffix, 'shop_')
    heard.length = 0
    // Orca's list comes back cut short, without the shop: it says nothing of its project.
    host.respond('workspace.list', { workspaces: [], truncated: true })
    assert.equal((await read()).stagingSuffix, 'shop_', 'the last project told, not the defaults')
    await assert.rejects(worker.request('core.setSetting', { key: 'stagingSuffix', value: 'typed_', token: 'any' }), refusedWith('settings_unavailable'))
    assert.deepEqual(heard, [], 'no change was told')
    assert.deepEqual(worker.host.data().storage['core.settings'], { 'project:p-shop': { stagingSuffix: 'shop_' } }, 'nothing kept under another key')
  }))

test('review round 2: a list cut short after the project was told says so: the last values, stale, nothing to set', () =>
  twoProjects(async ({ worker, host }) => {
    await setting(worker, { key: 'stagingSuffix', value: 'shop_' })
    host.respond('workspace.list', { workspaces: [], truncated: true })
    const status = await worker.request('core.status', {})
    assert.deepEqual([status.settings?.values.stagingSuffix, status.settings?.stale, status.settings?.token, status.settings?.unknown], ['shop_', true, null, undefined])
  }))
