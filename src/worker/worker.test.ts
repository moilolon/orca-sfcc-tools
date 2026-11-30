// The worker over a mock host, a fake b2c and an invented dw.json: core.status, what reaches the
// panel, storage and the log, and deactivation over pieces written here.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertNoSecrets, fakeSpawner, INVENTED_DW, INVENTED_DW_WITH_CONFIGS, makeWorkspace, throughOrca, type SpawnCall } from '../core/test-support'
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
  // As a panel receives each answer across Orca (src/core/test-support.ts).
  const worker = throughOrca(await mountWorker({ default: createActivate({ ...MACHINE, spawn: spawn.spawn, killTree: (child) => child.kill() }), deactivate }, { host: hostFor(root, settings, hostId) }))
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
      sandbox: { names: [], chosen: null, file: status.sandbox?.file ?? null, plain: null }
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

/** The source without its comments, where a request may be named without being made. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/**
 * What would let a refusal be lost on its way, in one module's source: a `plugin.request` that is
 * not called right inside `answered(` (an alias of it, `const r = plugin.request`, a `.bind`, a
 * `{ request } = plugin`), and a `panels.handle` that is not called on the `orca` core gives (an
 * alias, a `{ panels } = orca`, the host's own before it is bridged).
 */
function bridgeViolations(source: string): string[] {
  const code = withoutComments(source)
  const found: string[] = []
  for (const match of code.matchAll(/(?<![\w$])(?:api\.)?plugin\s*\.\s*request\b/g)) {
    const at = match.index ?? 0
    const before = code.slice(Math.max(0, at - 9), at)
    const after = code.slice(at + match[0].length).match(/^\s*\(/)
    if (before !== 'answered(' || !after) found.push(`a request outside answered(): ${code.slice(at, at + 40).split('\n')[0]}`)
  }
  for (const match of code.matchAll(/\{[^{}]*\brequest\b[^{}]*\}\s*=\s*(?:api\.)?plugin\b/g)) found.push(`plugin.request taken apart: ${match[0]}`)
  for (const match of code.matchAll(/(?<![\w$])([\w$.]*)\bpanels\s*\.\s*handle\b/g)) {
    const at = match.index ?? 0
    const called = code.slice(at + match[0].length).match(/^\s*\(/)
    if (!/^(?:ctx\.)?orca\.$/.test(match[1]) || !called) found.push(`a handler outside the bridged orca: ${code.slice(at, at + 40).split('\n')[0]}`)
  }
  for (const match of code.matchAll(/\{[^{}]*\bpanels\b[^{}]*\}\s*=\s*(?:ctx\.)?orca\b|=\s*(?:ctx\.)?orca\.panels\b(?!\s*\.)/g)) found.push(`orca.panels taken apart: ${match[0]}`)
  return found
}

test('review round 5: the walk refuses a request or a handler that could slip by the bridge, an alias included', () => {
  // Scratch modules: each would lose a refusal, and each is found.
  const scratch = [
    `const ask = plugin.request\nask('sandbox.status', {})`,
    `const ask = api.plugin.request.bind(api.plugin)\nawait ask('debugger.file', input)`,
    `const { request } = plugin\nawait request('errors.list', { role })`,
    `await plugin.request('engine.hover', query)`,
    `const handle = ctx.orca.panels.handle\nhandle('sandbox.pick', pick)`,
    `const { panels } = ctx.orca\npanels.handle('sandbox.pick', pick)`,
    `const panels = orca.panels\npanels.handle('core.status', status)`,
    `host.panels.handle('core.status', status)`
  ]
  for (const source of scratch) assert.ok(bridgeViolations(source).length > 0, source)
  // What the plugin writes passes, comments that name them included.
  for (const source of [
    `await answered(plugin.request('sandbox.status', {}))`,
    `file: (input) => answered(api.plugin.request('debugger.file', input)),`,
    `ctx.orca.panels.handle('sandbox.pick', (input) => pick(input))`,
    `orca.panels.handle('core.status', async () => status())`,
    `// every plugin.request goes through answered(); orca.panels.handle is bridged\nconst x = 1`
  ]) assert.deepEqual(bridgeViolations(source), [], source)
})

test('review round 4: every request a panel or a frame makes takes its answer through answered()', () => {
  const root = join(import.meta.dirname, '..')
  const files: string[] = []
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|testing\.ts$|test-support\.ts$/.test(entry.name)) files.push(path)
    }
  }
  walk(root)
  // The bridge is the one module that takes Orca's own panels apart, to wrap them.
  files.splice(files.indexOf(join(root, 'core', 'bridge.ts')), 1)
  const found = files.flatMap((file) => bridgeViolations(readFileSync(file, 'utf8')).map((violation) => `${file.slice(root.length)}: ${violation}`))
  assert.deepEqual(found, [])
})
