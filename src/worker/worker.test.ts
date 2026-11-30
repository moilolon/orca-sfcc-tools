// The worker over a mock host, a fake b2c and an invented dw.json: core.status, what reaches the
// panel, storage and the log, and deactivation over pieces written here.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertNoSecrets, fakeSpawner, INVENTED_DW, INVENTED_DW_WITH_CONFIGS, makeWorkspace, type SpawnCall } from '../core/test-support'
import type { WorkerPiece } from '../core/piece'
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

function hostFor(root: string | null, settings: Record<string, string> = {}, hostId: string | null = 'local') {
  return mockHost({
    capabilities: CAPABILITIES,
    settings,
    results: {
      'workspace.list': {
        workspaces: root ? [{ id: 'w1', kind: 'folder', name: 'shop', path: root, branch: null, hostId }] : [],
        truncated: false
      },
      'workspace.readContext': root ? { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] } : null
    }
  })
}

async function mount(root: string | null, script: (call: SpawnCall) => void, settings: Record<string, string> = {}, hostId: string | null = 'local') {
  const spawn = fakeSpawner(script)
  const worker = await mountWorker({ default: createActivate({ ...MACHINE, spawn: spawn.spawn, killTree: (child) => child.kill() }), deactivate }, { host: hostFor(root, settings, hostId) })
  return { worker, calls: spawn.calls }
}

const VERSION = '@salesforce/b2c-cli/9.8.7 linux-x64 node-v24.0.0\n'

/** The host's own error codes: the only ones Orca passes from a request's handler to a panel. */
const HOST_CODES = new Set(['invalid_request', 'invalid_params', 'unknown_method', 'capability_denied', 'consent_required', 'not_permitted', 'rate_limited', 'unavailable', 'action_failed', 'cancelled', 'timeout', 'conflict', 'too_large'])

/**
 * A request as a panel receives it in real Orca: a thrown code that is not one of the host's
 * arrives as `action_failed` (the mock host passes any code through).
 */
async function asOrca<T>(request: Promise<T>): Promise<T> {
  try {
    return await request
  } catch (error) {
    const code = (error as { code?: unknown }).code
    throw Object.assign(new Error('request failed'), { code: typeof code === 'string' && HOST_CODES.has(code) ? code : 'action_failed' })
  }
}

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
      sandbox: { names: [], chosen: null, file: status.sandbox?.file ?? null }
    })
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
  const cases: [string, (call: SpawnCall) => void, Record<string, string>, string][] = [
    ['wrong path', () => {}, { b2cPath: '/nowhere/b2c' }, 'b2c_not_found'],
    ['cannot start', (call) => call.child.emit('error', Object.assign(new Error('spawn failed'), { code: 'EACCES' })), {}, 'b2c_failed'],
    ['exits with an error', (call) => call.child.finish(126, '', 'ERROR: broken\n'), {}, 'b2c_failed'],
    ['prints no version', (call) => call.child.finish(0, 'hello\n'), {}, 'no_version']
  ]
  for (const [name, script, settings, reason] of cases) {
    const { worker } = await mount(null, script, settings)
    const status = await worker.request('core.status', {})
    assert.deepEqual(status.b2c, { found: false, version: null, reason }, name)
    assert.equal(status.config, 'missing', name)
    assert.deepEqual(status.instances, ABSENT, name)
    await worker.deactivate()
  }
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
    assert.deepEqual(chosen.sandbox, { names: ['alpha', 'beta'], chosen: 'beta', file })
    assert.equal(chosen.instances.sandbox, 'ready')
    // Kept in core's storage, with the salt of the ids once one is asked; never a host or a secret.
    const storage = worker.host.data().storage
    assert.deepEqual(Object.values(storage['core.sandboxChoices'] as Record<string, string>), ['beta'])
    assertNoSecrets(JSON.stringify(storage), 'storage')
    const code = (expected: string) => (error: unknown) => (error as { code?: string }).code === expected
    // A name the file does not list: answered with the setup as it is, and why; nothing chosen.
    const refusedName = await asOrca(worker.request('core.chooseSandbox', { name: 'gamma', file }))
    assert.deepEqual([refusedName.refused, refusedName.sandbox?.chosen], ['sandbox_not_found', 'beta'])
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
    const worker = await mountWorker({ default: createActivate({ ...machine, spawn: spawn.spawn, pieces: [] }), deactivate }, { host })
    const onShop = await worker.request('core.status', {})
    // The focus moves to the fix, whose file lists the same names, before the choice comes.
    host.respond('workspace.readContext', focus('w-fix'))
    await worker.emit('workspace.changed', { context: focus('w-fix') })
    const told = () => worker.posts.some((post) => post.event === 'core.changed' && (post.payload as { key?: string }).key === 'workspace')
    // The focus change is taken in after the event: it is waited for, within a bound.
    for (let i = 0; i < 400 && !told(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(told(), 'the panel is told to read the setup again')
    // Refused, and answered with the fix's setup: the view shows the file it now works on.
    const refused = await asOrca(worker.request('core.chooseSandbox', { name: 'alpha', file: onShop.sandbox?.file ?? '' }))
    assert.equal(refused.refused, 'sandbox_file_changed')
    assert.equal(worker.host.data().storage['core.sandboxChoices'], undefined, 'nothing was chosen in either file')
    // That setup gives the fix's own token, with which the choice is made there.
    const onFix = await worker.request('core.status', {})
    assert.equal(refused.sandbox?.file, onFix.sandbox?.file)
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

test('review round 3: a refused choice reaches the panel as Orca passes it, with why and the setup as it is', async () => {
  const root = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  try {
    const { worker } = await mount(root, (call) => call.child.finish(0, VERSION))
    const shown = await worker.request('core.status', {})
    const file = shown.sandbox?.file ?? ''
    await asOrca(worker.request('core.chooseSandbox', { name: 'alpha', file }))
    // A stale token and a name not listed: neither is lost as `action_failed` on the way.
    const stale = await asOrca(worker.request('core.chooseSandbox', { name: 'beta', file: 'a-token-of-another-file' }))
    assert.deepEqual([stale.refused, stale.sandbox?.chosen, stale.sandbox?.file], ['sandbox_file_changed', 'alpha', file])
    const unlisted = await asOrca(worker.request('core.chooseSandbox', { name: 'gamma', file }))
    assert.deepEqual([unlisted.refused, unlisted.sandbox?.chosen], ['sandbox_not_found', 'alpha'])
    // A good choice carries no refusal; a malformed one is still the host's own code.
    assert.equal((await asOrca(worker.request('core.chooseSandbox', { name: null, file }))).refused, undefined)
    await assert.rejects(asOrca(worker.request('core.chooseSandbox', { name: 42 as never, file })), (error: unknown) => (error as { code?: string }).code === 'invalid_params')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
