// The errors piece's worker over a mock host, a fake b2c and an invented dw.json: what a read asks
// b2c, what it keeps, what it tells the person, and the sandbox's timer.
import { afterEach, assert, mockHost, mountWorker, test, type MockHost, type TestWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createB2c, type B2c } from '../../core/b2c'
import { bridgedOrca } from '../../core/bridge'
import type { Role } from '../../core/instances'
import type { OpenFileRequest } from '../../core/open-file'
import { translator } from '../../core/i18n'
import type { PieceContext } from '../../core/piece'
import { DEFAULT_SETTINGS, ERRORS_INTERVALS, LOG_FILES, type CoreSettings, type ProjectValues, type ScopeTarget } from '../../core/settings'
import { createStore } from '../../core/store'
import { assertNoSecrets, fakeSpawner, INVENTED_CONFIGS, INVENTED_DW, INVENTED_DW_WITH_CONFIGS, makeWorkspace, seededSettings, storedSettings, TEST_SCOPE, throughOrca, type SpawnCall } from '../../core/test-support'
import { createWorkspaces, isLocal } from '../../core/workspaces'
import { createActivate, deactivate } from '../../worker/worker'
import { DATA_FOLDER_ENV, SEEN_FILE } from './data-folder'
import { cartError, LOGS_GET, nullError, paymentError } from './fixtures/logs'
import { BODIES, bodyNamesLogger, contextShaped, headInCustomError, MARKER, mentionsService, ODD_SERVICE, oddComm, repeatNotice, serviceComm, serviceHead, serviceLog, SERVICE_FILE, unknownShape } from './fixtures/service'
import { parseMessage } from './reader'
import { identityOf, signatureOfIdentity } from './signature'
import type { RoleErrors } from './protocol'
import { createErrorsPiece, FIRST_READ_MS, FULL_WINDOW_BYTES, intervalOf, MAX_ENTRIES, OVERLAP_MS, READ_TIMEOUT_MS, readArguments, readCalls, RESUME_MS, START_DELAY_MS, STATUS_ITEM, type ErrorsDeps } from './worker'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']
const MACHINE = {
  platform: 'linux',
  env: { PATH: '/fake/bin' },
  homedir: '/home/someone',
  isFile: async (path: string) => path === '/fake/bin/b2c',
  isDirectory: async () => true
}
const NOW = Date.UTC(2026, 10, 26, 12, 0, 0)

// Nothing here may reach the person's own data folder: every worker of this file gets a folder of
// its host's (the same machine across a restart), and the default points at a throwaway one.
process.env[DATA_FOLDER_ENV] = mkdtempSync(join(tmpdir(), 'sfcc-tools-data-'))
const dataFolders = new WeakMap<MockHost, string>()
function dataFolderOf(host: MockHost): string {
  let folder = dataFolders.get(host)
  if (!folder) dataFolders.set(host, (folder = mkdtempSync(join(tmpdir(), 'sfcc-tools-data-'))))
  return folder
}

/** `seen.json` of a host's data folder, parsed; null when it does not exist. */
function seenFileOf(host: MockHost): { version: number; roles: Record<string, Record<string, { sample: { message: string } }>> } | null {
  try {
    return JSON.parse(readFileSync(join(dataFolderOf(host), SEEN_FILE), 'utf8'))
  } catch {
    return null
  }
}

/**
 * The settings of a test that answers b2c's calls by hand, one held call at a time: one log file
 * chosen, so a read is one call (a read makes one per file chosen).
 */
const ONE_FILE = { errorsFilter: ['error'] }

/** A read with the default log files, `error` and `customerror`, is two calls. */
const DEFAULT_CALLS = 2

/** `settings`: the settings of the workspace's project, `test`, as the setup view keeps them. */
function hostFor(root: string, settings: Partial<Record<keyof ProjectValues, unknown>> = {}, storage: Record<string, never> = {}) {
  return mockHost({
    capabilities: CAPABILITIES,
    storage: { ...seededSettings(settings as Partial<ProjectValues>), ...storage },
    results: {
      'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'shop', path: root, branch: null, hostId: 'local', projectId: 'test' }], truncated: false },
      'workspace.readContext': { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] }
    }
  })
}

/**
 * What b2c answers a `logs get` of: the entries of `answer` whose file one of its `--filter`s
 * starts, as b2c reads only the files they match. An answer with no entries list is given as is.
 */
function ofFilters(answer: unknown, args: readonly string[]): unknown {
  const filters = args.filter((arg) => arg.startsWith('--filter=')).map((arg) => arg.slice('--filter='.length))
  const entries = (answer as { entries?: unknown })?.entries
  if (!Array.isArray(entries) || filters.length === 0) return answer
  const kept = entries.filter((entry) => filters.some((filter) => typeof entry?.file === 'string' && entry.file.startsWith(filter)))
  return { ...(answer as object), count: kept.length, entries: kept }
}

/**
 * b2c answering `logs get` with `answer` (the invented fixtures by default), `logs list` with
 * `files` (none by default) and its version.
 */
function b2cAnswering(answer: () => unknown = () => LOGS_GET, files: () => unknown = () => ({ count: 0, files: [] })) {
  return (call: SpawnCall) => {
    if (call.args[0] === '--version') call.child.finish(0, '@salesforce/b2c-cli/9.8.7 linux-x64 node-v24.0.0\n')
    else if (call.args[0] === 'logs' && call.args[1] === 'list') call.child.finish(0, JSON.stringify(files()))
    else if (call.args[0] === 'logs') call.child.finish(0, JSON.stringify(ofFilters(answer(), call.args)))
    else call.child.finish(1, '', 'ERROR: unexpected\n')
  }
}

/**
 * Every worker a test started and has not stopped. Each is stopped after its test, passed or
 * failed: a test that fails halfway would otherwise leave it running, and its timers would hold
 * the test process open for good.
 */
const running = new Set<TestWorker>()

function tracked(worker: TestWorker): TestWorker {
  running.add(worker)
  const stop = worker.deactivate.bind(worker)
  worker.deactivate = async () => {
    running.delete(worker)
    await stop()
  }
  return worker
}

afterEach(async () => {
  for (const worker of [...running]) await worker.deactivate().catch(() => undefined)
})

/** The whole worker, as Orca starts it, over `host`. */
async function mountPlugin(host: MockHost, script: (call: SpawnCall) => void = b2cAnswering()) {
  const spawn = fakeSpawner(script)
  process.env[DATA_FOLDER_ENV] = dataFolderOf(host)
  const worker = tracked(throughOrca(await mountWorker({ default: createActivate({ ...MACHINE, spawn: spawn.spawn, killTree: (child) => child.kill() }), deactivate }, { host })))
  return { worker, calls: spawn.calls }
}

/** The errors piece alone, with its clock and timers in the test's hands. */
/** `scope`: where each target's settings are kept (a project switch); by default, all in the test's project. */
async function mountPiece(host: MockHost, script: (call: SpawnCall) => void, deps: ErrorsDeps = {}, wrap: (b2c: B2c) => B2c = (b2c) => b2c, scope?: (target: ScopeTarget) => string | null | undefined) {
  const spawn = fakeSpawner(script)
  const timers: { run: () => void; ms: number; cleared: boolean; fired: boolean }[] = []
  const piece = createErrorsPiece({
    now: () => NOW,
    setTimer: (run, ms) => {
      const timer = {
        run: () => {
          timer.fired = true
          run()
        },
        ms,
        cleared: false,
        fired: false
      }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => void ((timer as { cleared: boolean }).cleared = true),
    dataFolder: dataFolderOf(host),
    ...deps
  })
  let disposable: { dispose(): void } | void = undefined
  let api: OrcaWorkerApi | null = null
  let kept: CoreSettings | null = null
  const worker = tracked(throughOrca(await mountWorker(
    {
      default: async (orca: OrcaWorkerApi) => {
        api = orca
        const settings = scope ? storedSettings(orca.storage, scope) : storedSettings(orca.storage)
        kept = settings
        const workspaces = createWorkspaces(orca.host, createStore(orca.storage, 'core'))
        // As the worker builds it: only a listed local workspace's folder may be named.
        const knownRoots = async () => (await workspaces.list()).filter(isLocal).map((workspace) => workspace.path)
        const b2c = createB2c({ ...MACHINE, spawn: spawn.spawn, killTree: (child) => child.kill(), settings, configRoot: () => workspaces.configRoot(), knownRoots })
        const ctx: PieceContext = { orca: bridgedOrca(orca), b2c: wrap(b2c), settings, store: createStore(orca.storage, 'errors'), workspaces, t: translator(() => 'en'), log: (message) => orca.log(message) }
        disposable = await piece.activate(ctx)
      },
      deactivate: () => disposable?.dispose()
    },
    { host }
  )))
  const logsCalls = () => spawn.calls.filter((call) => call.args[0] === 'logs' && call.args[1] === 'get')
  const listCalls = () => spawn.calls.filter((call) => call.args[0] === 'logs' && call.args[1] === 'list')
  const orca = (): OrcaWorkerApi => {
    if (!api) throw new Error('the worker did not start')
    return api
  }
  return { worker, orca, settings: () => kept as CoreSettings, calls: spawn.calls, logsCalls, listCalls, timers, live: () => timers.filter((timer) => !timer.cleared && !timer.fired) }
}


/**
 * Two local workspaces, both with a dw.json; `focus` moves Orca's focus between them, as a person
 * would while a read runs.
 */
function hostOfTwo(first: string, second: string) {
  const host = mockHost({
    capabilities: CAPABILITIES,
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'w1', kind: 'folder', name: 'shop', path: first, branch: null, hostId: 'local' },
          { id: 'w2', kind: 'folder', name: 'other', path: second, branch: null, hostId: 'local' }
        ],
        truncated: false
      },
      'workspace.readContext': { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] }
    }
  })
  const focus = (id: string) => host.respond('workspace.readContext', { workspaceId: id, branch: '', displayName: id, terminals: [] })
  return { host, focus }
}

/** The params of every call of `method` that reached the host. */
function paramsOf(host: MockHost, method: string): unknown[] {
  return host.calls.filter((call) => call.method === method).map((call) => call.params)
}

/** Lets the worker run until nothing is left to do but wait: a timer, a process, a request. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** The role's list once no read of it is running. */
async function readEnded(worker: TestWorker, role: Role): Promise<RoleErrors> {
  for (let i = 0; i < 5_000; i++) {
    const list = await worker.request('errors.list', { role })
    if (!list.reading) return list
    await new Promise((resolve) => setImmediate(resolve))
  }
  throw new Error(`the ${role} read never ended`)
}

/** What *Read now* does: starts a read, which answers at once, then waits for it to end. */
async function readNow(worker: TestWorker, { role }: { role: Role }): Promise<RoleErrors> {
  await worker.request('errors.refresh', { role })
  return readEnded(worker, role)
}

/**
 * Lets the worker run until `done` holds; fails after 2,000 turns of the event loop and at least
 * five seconds, since the seen list waits on the disk too.
 */
async function until(done: () => boolean, what: string): Promise<void> {
  const end = Date.now() + 5_000
  for (let i = 0; (i < 2_000 || Date.now() < end) && !done(); i++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(done(), what)
  await settle()
}

/**
 * Waits until `done` holds, for up to `ms` of real time: what goes through the data folder waits on
 * the disk and its lock, not only on the event loop.
 */
async function waitFor(done: () => boolean, what: string, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!done() && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5))
  assert.ok(done(), what)
  await settle()
}

function newCount(list: RoleErrors): number {
  return list.rows.filter((row) => row.markedAt === null).length
}

test('a read asks b2c for error-level entries since the last read, bounded, and keeps one row per signature', async () => {
  const root = makeWorkspace()
  try {
    const { worker, logsCalls } = await mountPiece(hostFor(root), b2cAnswering())
    const list = await readNow(worker, { role: 'sandbox' })
    // One call per log file chosen, in their order, the rest of their arguments alike.
    assert.deepEqual(
      logsCalls().map((call) => call.args),
      ['error', 'customerror'].map((filter) => [
        'logs',
        'get',
        '--no-normalize',
        `--filter=${filter}`,
        '--level=ERROR',
        '--level=FATAL',
        `--count=${MAX_ENTRIES}`,
        `--since=${new Date(NOW - FIRST_READ_MS).toISOString()}`,
        '--json'
      ])
    )
    // Seven entries: the cart error twice, the payment error twice, a job error, two near misses.
    assert.equal(list.rows.length, 5)
    assert.deepEqual(list.rows.map((row) => row.count).sort(), [1, 1, 1, 2, 2])
    assert.equal(newCount(list), 5)
    assert.equal(list.lastRead, NOW)
    assert.equal(list.error, null)
    assert.equal(list.state, 'ready')

    // The next read starts a few minutes before the newest entry read, and counts nothing twice.
    const again = await readNow(worker, { role: 'sandbox' })
    const newest = Math.max(...LOGS_GET.entries.map((entry) => Date.parse(entry.timestamp.replace(' GMT', 'Z').replace(' ', 'T'))))
    // The second read's own calls, one per file, each from there.
    assert.equal(logsCalls().length, 2 * DEFAULT_CALLS)
    for (let i = DEFAULT_CALLS; i < 2 * DEFAULT_CALLS; i++) assert.ok(logsCalls()[i].args.includes(`--since=${new Date(newest - OVERLAP_MS).toISOString()}`), `call ${i}`)
    assert.equal(again.missedSince, null)
    assert.deepEqual(again.rows.map((row) => row.count), list.rows.map((row) => row.count))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a new error appears once however many times it repeats, and stays seen once marked', async () => {
  const root = makeWorkspace()
  try {
    let batch = 0
    const at = (minute: number) => `2026-11-26 11:${String(minute).padStart(2, '0')}:00.000 GMT`
    const { worker } = await mountPiece(
      hostFor(root),
      b2cAnswering(() => {
        batch++
        return { entries: Array.from({ length: 4 }, (_, i) => cartError({ at: at(batch * 10 + i), pid: String(1000 + batch * 10 + i) })) }
      })
    )
    let list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.rows.length, 1)
    assert.equal(list.rows[0].count, 4)
    assert.equal(newCount(list), 1)
    list = await worker.request('errors.mark', { role: 'sandbox', signatures: [list.rows[0].signature] })
    assert.equal(newCount(list), 0)
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.rows.length, 1)
    assert.equal(list.rows[0].count, 8)
    assert.equal(newCount(list), 0, 'it repeated, and stays seen')
    list = await worker.request('errors.forget', { role: 'sandbox', signature: list.rows[0].signature })
    assert.equal(list.rows.length, 0)
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(newCount(list), 1, 'forgotten, it comes back as new')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('marking persists across a worker restart', async () => {
  const root = makeWorkspace()
  try {
    const host = hostFor(root)
    const first = await mountPlugin(host)
    const list = await readNow(first.worker, { role: 'sandbox' })
    const marked = list.rows[0].signature
    await first.worker.request('errors.mark', { role: 'sandbox', signatures: [marked] })
    await first.worker.deactivate()

    // A new worker over the same storage: Orca restarted it.
    const second = await mountPlugin(host)
    const after = await second.worker.request('errors.list', { role: 'sandbox' })
    assert.equal(after.rows.length, list.rows.length)
    assert.notEqual(after.rows.find((row) => row.signature === marked)?.markedAt, null)
    assert.equal(newCount(after), list.rows.length - 1)
    await second.worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the lists of two environments are independent', async () => {
  const root = makeWorkspace()
  try {
    const { worker } = await mountPiece(hostFor(root), b2cAnswering())
    const sandbox = await readNow(worker, { role: 'sandbox' })
    const development = await readNow(worker, { role: 'development' })
    assert.equal(development.rows.length, sandbox.rows.length)
    await worker.request('errors.mark', { role: 'sandbox', signatures: sandbox.rows.map((row) => row.signature) })
    assert.equal(newCount(await worker.request('errors.list', { role: 'sandbox' })), 0)
    assert.equal(newCount(await worker.request('errors.list', { role: 'development' })), development.rows.length)
    assert.equal((await worker.request('errors.list', { role: 'staging' })).rows.length, 0)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a role that is not ready is not read, and says so', async () => {
  const root = makeWorkspace()
  try {
    const { worker, logsCalls } = await mountPiece(hostFor(root), b2cAnswering())
    // Staging has no secret, production no host.
    for (const role of ['staging', 'production'] as const) {
      const list = await readNow(worker, { role })
      assert.notEqual(list.state, 'ready', role)
      assert.equal(list.rows.length, 0)
      assert.equal(list.lastRead, null)
    }
    assert.equal(logsCalls().length, 0)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read that fails keeps its code, and the rows read before', async () => {
  const root = makeWorkspace()
  try {
    let fail = false
    const { worker } = await mountPiece(hostFor(root), (call) => {
      if (call.args[0] === 'logs' && fail) call.child.finish(126, '', `ERROR: Cannot read logs from ${INVENTED_DW.hostname}\n`)
      else b2cAnswering()(call)
    })
    const before = await readNow(worker, { role: 'sandbox' })
    fail = true
    const after = await readNow(worker, { role: 'sandbox' })
    assert.equal(after.error, 'b2c_failed')
    assert.equal(after.lastRead, before.lastRead)
    assert.equal(after.rows.length, before.rows.length)
    assertNoSecrets(JSON.stringify(after), 'the list')
    assertNoSecrets(worker.logs.join('\n'), 'the log')
    fail = false
    assert.equal((await readNow(worker, { role: 'sandbox' })).error, null, 'a good read clears it')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('two reads in a row both complete and both move the time of the last read, a mark between them', async () => {
  const root = makeWorkspace()
  try {
    let clock = NOW
    const { worker, logsCalls } = await mountPiece(hostFor(root), b2cAnswering(), { now: () => clock })
    const first = await readNow(worker, { role: 'sandbox' })
    assert.equal(first.lastRead, NOW)
    await worker.request('errors.mark', { role: 'sandbox', signatures: [first.rows[0].signature] })
    clock += 60_000
    const second = await readNow(worker, { role: 'sandbox' })
    assert.equal(logsCalls().length, 2 * DEFAULT_CALLS, 'the second read ran')
    assert.equal(second.lastRead, NOW + 60_000)
    clock += 60_000
    const third = await readNow(worker, { role: 'sandbox' })
    assert.equal(logsCalls().length, 3 * DEFAULT_CALLS, 'the third read ran')
    assert.equal(third.lastRead, NOW + 120_000)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read that cannot run with the dw.json read now says why at once, and leaves the last read and no mark behind', async () => {
  const root = makeWorkspace()
  try {
    let clock = NOW
    // The focus moves to a workspace with no dw.json: the runner reads none.
    let focusHasNoFile = false
    const { worker, logsCalls, orca } = await mountPiece(hostFor(root), b2cAnswering(), { now: () => clock }, (b2c) => ({
      ...b2c,
      instances: async (options) => (focusHasNoFile ? { config: 'missing', instances: { sandbox: 'absent', development: 'absent', staging: 'absent', production: 'absent' } } : b2c.instances(options))
    }))
    const first = await readNow(worker, { role: 'sandbox' })
    assert.equal(first.lastRead, NOW)

    focusHasNoFile = true
    clock += 60_000
    const refused = await worker.request('errors.refresh', { role: 'sandbox' })
    assert.equal(refused.reading, false, 'answered at once, with nothing running')
    assert.equal(refused.error, 'role_not_configured')
    assert.equal(refused.lastRead, NOW, 'the time of the last read is not touched')
    assert.notEqual(refused.state, 'ready')
    await settle()
    assert.equal(logsCalls().length, DEFAULT_CALLS, 'nothing was read')
    assert.equal(await orca().storage.get('errors.asked.sandbox'), null, 'nothing is left marked as asked')
    assert.equal((await worker.request('errors.list', { role: 'sandbox' })).error, 'role_not_configured')

    // Back on the workspace: the next read runs, and clears why.
    focusHasNoFile = false
    clock += 60_000
    const again = await readNow(worker, { role: 'sandbox' })
    assert.equal(again.error, null)
    assert.equal(again.lastRead, NOW + 120_000)
    assert.equal(logsCalls().length, 2 * DEFAULT_CALLS)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('every answer is numbered: the one Read now gives while reading is older than the one after the read', async () => {
  const root = makeWorkspace()
  try {
    const pending: SpawnCall[] = []
    const { worker } = await mountPiece(hostFor(root, ONE_FILE), (call) => {
      if (call.args[0] === 'logs' && call.args[1] === 'get') pending.push(call)
      else b2cAnswering()(call)
    })
    const before = await worker.request('errors.list', { role: 'sandbox' })
    const started = await worker.request('errors.refresh', { role: 'sandbox' })
    await until(() => pending.length === 1, 'the read started')
    pending.shift()?.child.finish(0, JSON.stringify(LOGS_GET))
    const ended = await readEnded(worker, 'sandbox')
    assert.ok(before.version && started.version && ended.version)
    assert.equal(started.version.worker, ended.version.worker)
    assert.ok(before.version.seq < started.version.seq, 'the read starting is a change')
    assert.ok(started.version.seq < ended.version.seq, 'and so is its end')
    const marked = await worker.request('errors.mark', { role: 'sandbox', signatures: [ended.rows[0].signature] })
    assert.ok(marked.version && marked.version.seq > ended.version.seq, 'a mark too')
    // Each role counts on its own.
    const other = await worker.request('errors.list', { role: 'development' })
    assert.equal(other.version?.seq, 0)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read a worker restart cut short runs again when the worker starts, and only within its window', async () => {
  const root = makeWorkspace()
  try {
    const host = hostFor(root)
    let clock = NOW
    const pending: SpawnCall[] = []
    const holding = (call: SpawnCall) => {
      if (call.args[0] === 'logs' && call.args[1] === 'get') pending.push(call)
      else b2cAnswering()(call)
    }
    /** Starts a read that never ends, then stops the worker as Orca restarts it. */
    async function cutShort(role: Role): Promise<void> {
      const doomed = await mountPiece(host, holding, { now: () => clock })
      assert.equal((await doomed.worker.request('errors.refresh', { role })).reading, true)
      await until(() => pending.length === 1, `the ${role} read started`)
      await doomed.worker.deactivate()
      // The old process goes away; its read ends, unfinished.
      pending.shift()?.child.finish(1, '', 'ERROR: stopped\n')
      await settle()
    }

    await cutShort('sandbox')
    clock += 60_000
    const second = await mountPiece(host, b2cAnswering(), { now: () => clock })
    await settle()
    assert.equal(second.logsCalls().length, 0, 'not while the worker starts')
    assert.deepEqual(second.live().map((timer) => timer.ms), [START_DELAY_MS], 'a read is scheduled shortly after the start')
    for (const timer of second.live()) timer.run()
    const list = await readEnded(second.worker, 'sandbox')
    assert.equal(second.logsCalls().length, DEFAULT_CALLS, 'the cut read ran again')
    assert.equal(list.lastRead, clock)
    assert.equal(list.error, null)
    assert.equal(list.rows.length, 5)
    await second.worker.deactivate()

    // A read that ended is not run again.
    const third = await mountPiece(host, b2cAnswering(), { now: () => clock })
    await settle()
    assert.equal(third.live().length, 0)
    await third.worker.deactivate()

    // One asked too long ago neither.
    await cutShort('development')
    clock += RESUME_MS
    const late = await mountPiece(host, b2cAnswering(), { now: () => clock })
    await settle()
    assert.equal(late.live().length, 0, 'too old to run again')
    assert.equal(late.logsCalls().length, 0)
    await late.worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('what is stored is the counters and a masked, bounded sample: never a raw entry', async () => {
  const root = makeWorkspace()
  try {
    const secretEntry = paymentError('2026-11-26 11:00:00.000 GMT', '00012345', 'jane.doe@example.com', '59.90')
    secretEntry.message = secretEntry.message.replace('Payment authorization failed', `Payment authorization failed at ${INVENTED_DW.hostname} for ${INVENTED_DW['client-id']}`) + 'x'.repeat(5000)
    secretEntry.raw = `[${secretEntry.timestamp}] ERROR ${secretEntry.message}`
    const host = hostFor(root)
    const { worker } = await mountPiece(host, b2cAnswering(() => ({ entries: [...LOGS_GET.entries, secretEntry] })))
    await readNow(worker, { role: 'sandbox' })
    const storage = worker.host.data().storage
    const seenFile = seenFileOf(host)
    assert.ok(seenFile, 'the seen list is in the data folder')
    // What the plugin's storage and its data folder hold, together.
    const stored = JSON.stringify(storage) + JSON.stringify(seenFile)
    assertNoSecrets(stored, 'storage')
    assert.ok(stored.includes('Payment authorization failed at *** for ***'), 'the host and the client id are masked')
    for (const entry of LOGS_GET.entries) {
      assert.ok(!stored.includes(entry.raw.slice(0, 80)), 'no raw entry')
      assert.ok(!stored.includes(entry.message.split('\n')[0]), 'no first line as written')
    }
    // No host of any kind: the storefront's is not in dw.json, so only the URL rule keeps it out.
    for (const volatile of ['www.example.com', 'example.org', 'https:', 'en_US', 'jane.doe@example.com', 'k3Jd8sLq0aZx2Vb7Nn4Mc1Pq', '3f6c2a9e-1b7d-4c5e-9a0f-2d8e6b4c1a37', 'Sites-Example-Site', 'pid=100234', 'System Information']) {
      assert.ok(!stored.includes(volatile), volatile)
    }
    const keys = Object.keys(storage).filter((key) => key.startsWith('errors.'))
    // The seen list is no longer in storage: only the cursor, the state of the read and the mark of the move.
    assert.deepEqual(keys.sort(), ['errors.cursor.sandbox', 'errors.seenMoved', 'errors.status.sandbox'])
    assert.deepEqual(Object.keys(seenFile.roles), ['sandbox'])
    assert.equal(seenFile.version, 1)
    for (const record of Object.values(seenFile.roles.sandbox)) {
      assert.ok(record.sample.message.length <= 300)
      assert.deepEqual(Object.keys(record).sort(), ['count', 'firstSeen', 'lastSeen', 'sample'])
    }
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the sample is masked before it is normalised and again after', async () => {
  const root = makeWorkspace()
  try {
    const masked: string[] = []
    const { worker } = await mountPiece(hostFor(root), b2cAnswering(() => ({ entries: [cartError({ at: '2026-11-26 11:00:00.000 GMT' })] })), {}, (b2c) => ({
      ...b2c,
      mask: async (text) => {
        masked.push(text)
        return b2c.mask(text)
      }
    }))
    const list = await readNow(worker, { role: 'sandbox' })
    assert.equal(masked.length, 2)
    assert.match(masked[0], /https:\/\/www\.example\.com/, 'first the text as written')
    assert.ok(masked[1].includes(list.rows[0].message), 'then the normalised sample, as stored')
    assert.ok(!masked[1].includes('www.example.com'))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read that finds new signatures notifies how many, never what', async () => {
  const root = makeWorkspace()
  try {
    const { worker } = await mountPiece(hostFor(root), b2cAnswering())
    await readNow(worker, { role: 'sandbox' })
    const notifications = paramsOf(worker.host, 'notifications.show')
    assert.equal(notifications.length, 1)
    assert.deepEqual(notifications[0], { title: 'New errors on Sandbox', body: '5 new errors in the log. Open the Errors view of the SFCC panel to see them.' })
    const said = JSON.stringify(notifications)
    for (const piece of ['Cannot read', 'cartHelper', 'Payment', 'custom.', 'system.', 'example', 'TypeError', '<q>']) assert.ok(!said.includes(piece), piece)

    // Nothing new: no notification.
    await readNow(worker, { role: 'sandbox' })
    assert.equal(paramsOf(worker.host, 'notifications.show').length, 1)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the status bar counts the sandbox’s new errors, hidden at zero', async () => {
  const root = makeWorkspace()
  try {
    const { worker } = await mountPiece(hostFor(root), b2cAnswering())
    const updates = () => paramsOf(worker.host, 'statusBar.update') as { id: string; text: string; visible: boolean }[]
    // The first count waits for the seen list's one-time copy.
    await waitFor(() => updates().length > 0, 'the first count')
    assert.deepEqual(updates().at(-1), { id: STATUS_ITEM, text: '0', tooltip: 'New errors on the sandbox: 0', visible: false })
    const list = await readNow(worker, { role: 'sandbox' })
    // The read tells two changes, when it starts and when it ends, each posted and then counted
    // on the status bar from the data folder, a moment after the read itself ended. The one told
    // at its start may already count the read's five (the seen list is written before it counts),
    // so a '5' alone does not say the end's count has landed: wait for both.
    const sandboxPosts = () => worker.posts.filter((post) => post.event === 'errors.changed' && (post.payload as { role?: string }).role === 'sandbox')
    await waitFor(() => sandboxPosts().length === 2 && updates().length === 3, 'the count follows the read')
    assert.deepEqual(updates().at(-1), { id: STATUS_ITEM, text: '5', tooltip: 'New errors on the sandbox: 5', visible: true })
    const before = updates().length
    await readNow(worker, { role: 'development' })
    assert.equal(updates().length, before, 'another environment leaves it alone')
    await worker.request('errors.mark', { role: 'sandbox', signatures: list.rows.map((row) => row.signature) })
    await waitFor(() => updates().at(-1)?.visible === false, 'hidden once every error is marked')
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('each change is posted to the panel with the environment and its new count', async () => {
  const root = makeWorkspace()
  try {
    const { worker } = await mountPiece(hostFor(root), b2cAnswering())
    await readNow(worker, { role: 'development' })
    const posts = worker.posts.filter((post) => post.event === 'errors.changed')
    assert.deepEqual(posts.at(-1)?.payload, { role: 'development', newCount: 5 })
    assertNoSecrets(JSON.stringify(worker.posts), 'the posts')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Read now answers at once while a slow read goes on, and the end of the read is posted', async () => {
  const root = makeWorkspace()
  try {
    const pending: SpawnCall[] = []
    const { worker, logsCalls } = await mountPiece(hostFor(root, ONE_FILE), (call) => {
      if (call.args[0] === 'logs' && call.args[1] === 'get') pending.push(call)
      else b2cAnswering()(call)
    })
    // b2c has not answered: the request does not wait for it, so it cannot time out.
    const started = await worker.request('errors.refresh', { role: 'sandbox' })
    assert.equal(started.reading, true)
    assert.equal(started.rows.length, 0)
    await until(() => logsCalls().length === 1, 'the read started')
    assert.deepEqual(worker.posts.filter((post) => post.event === 'errors.changed').at(-1)?.payload, { role: 'sandbox', newCount: 0 })

    // Asked again meanwhile: the same read, not a second one.
    const again = await worker.request('errors.refresh', { role: 'sandbox' })
    assert.equal(again.reading, true)
    await settle()
    assert.equal(logsCalls().length, 1)

    // Another environment reads alongside, on its own.
    await worker.request('errors.refresh', { role: 'development' })
    await until(() => logsCalls().length === 2, 'development reads too')

    pending.shift()?.child.finish(0, JSON.stringify(LOGS_GET))
    const done = await readEnded(worker, 'sandbox')
    assert.equal(done.rows.length, 5)
    assert.deepEqual(worker.posts.filter((post) => post.event === 'errors.changed').at(-1)?.payload, { role: 'sandbox', newCount: 5 })
    pending.shift()?.child.finish(0, JSON.stringify({ entries: [] }))
    await readEnded(worker, 'development')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the timer is off at 0: nothing is scheduled and nothing is read', async () => {
  const root = makeWorkspace()
  try {
    for (const interval of [0, '0', '', -5, 'soon']) {
      const { worker, timers, logsCalls } = await mountPiece(hostFor(root, { errorsInterval: interval as number }), b2cAnswering())
      await settle()
      assert.equal(timers.length, 0, String(interval))
      assert.equal(logsCalls().length, 0)
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the timer reads the sandbox every interval and never overlaps two reads', async () => {
  const root = makeWorkspace()
  try {
    const pending: SpawnCall[] = []
    const { worker, live, logsCalls } = await mountPiece(hostFor(root, { ...ONE_FILE, errorsInterval: 5 }), (call) => {
      if (call.args[0] === 'logs' && call.args[1] === 'get') pending.push(call)
      else b2cAnswering()(call)
    })
    await settle()
    assert.equal(live().length, 1)
    assert.equal(live()[0].ms, START_DELAY_MS)
    live()[0].run()
    await until(() => logsCalls().length === 1, 'the first tick reads')
    // Only the sandbox: its host in the child's environment, and its sign-in methods.
    assert.equal(logsCalls()[0].options.env.SFCC_SERVER, INVENTED_DW.hostname)
    assert.equal(logsCalls()[0].args.includes('--filter=error'), true)
    assert.equal(live().length, 0, 'no next tick while the read runs')

    // A person asks meanwhile: the request joins the running read.
    const asked = await worker.request('errors.refresh', { role: 'sandbox' })
    assert.equal(asked.reading, true)
    await settle()
    assert.equal(logsCalls().length, 1)
    pending.shift()?.child.finish(0, JSON.stringify(LOGS_GET))
    const list = await readEnded(worker, 'sandbox')
    assert.equal(list.rows.length, 5)
    await waitFor(() => live().length === 1, 'the next tick is scheduled once the read ended')
    assert.equal(live()[0].ms, 5 * 60_000)

    live()[0].run()
    await until(() => logsCalls().length === 2, 'the second tick reads')
    assert.deepEqual(logsCalls().map((call) => call.options.env.SFCC_SERVER), [INVENTED_DW.hostname, INVENTED_DW.hostname])
    pending.shift()?.child.finish(0, JSON.stringify({ entries: [] }))
    await waitFor(() => live().length === 1, 'and schedules the third')
    await worker.deactivate()
    assert.equal(live().length, 0, 'disposing clears the timer')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the timer follows its setting', async () => {
  const root = makeWorkspace()
  try {
    const { worker, live, settings } = await mountPiece(hostFor(root, { errorsInterval: 0 }), b2cAnswering())
    await settle()
    await settings().refresh()
    assert.equal(live().length, 0)
    await settings().set('errorsInterval', 15)
    await until(() => live().length === 1, 'a timer once the interval is set')
    assert.deepEqual(live().map((timer) => timer.ms), [15 * 60_000])
    await settings().set('errorsInterval', 0)
    await until(() => live().length === 0, 'set back to 0, the timer stops')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a frame opens its file when its script is in a cartridge of the workspace', async () => {
  const root = makeWorkspace()
  try {
    const script = join(root, 'cartridges', 'app_example', 'cartridge', 'scripts', 'helpers')
    mkdirSync(script, { recursive: true })
    writeFileSync(join(root, 'cartridges', 'app_example', '.project'), '<projectDescription/>')
    writeFileSync(join(script, 'cartHelper.js'), '// invented\n')
    const opened: OpenFileRequest[] = []
    const { worker } = await mountPiece(hostFor(root), b2cAnswering(), {
      openFile: async (request) => {
        opened.push(request)
        return { opened: true }
      }
    })
    const list = await readNow(worker, { role: 'sandbox' })
    const cart = list.rows.find((row) => row.frames[0]?.file === 'app_example/cartridge/scripts/helpers/cartHelper.js')
    assert.ok(cart)
    // Two frames are in the workspace; the controller is not, nor are Java frames.
    assert.deepEqual(cart.frames.map((frame) => frame.openable), [true, true, false])
    const job = list.rows.find((row) => row.logger === 'system.job')
    assert.ok(job?.frames.every((frame) => !frame.openable))

    assert.deepEqual(await worker.request('errors.open', { role: 'sandbox', signature: cart.signature, frame: 0 }), { opened: true })
    assert.deepEqual(opened, [{ root, path: join(script, 'cartHelper.js'), line: cart.frames[0].line ?? undefined, focus: true, inEditor: true }])
    assert.deepEqual(await worker.request('errors.open', { role: 'sandbox', signature: cart.signature, frame: 2 }), { opened: false, reason: 'not_in_workspace' })
    assert.deepEqual(await worker.request('errors.open', { role: 'sandbox', signature: cart.signature, frame: 9 }), { opened: false, reason: 'not_found' })
    assert.deepEqual(await worker.request('errors.open', { role: 'sandbox', signature: 'nope', frame: 0 }), { opened: false, reason: 'not_found' })
    assert.equal(opened.length, 1)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('requests refuse an environment or a payload they do not know', async () => {
  const root = makeWorkspace()
  try {
    const { worker } = await mountPiece(hostFor(root), b2cAnswering())
    const bad: [string, unknown][] = [
      ['errors.list', { role: 'sandbox-01.example.com' }],
      ['errors.list', {}],
      ['errors.refresh', { role: 'none' }],
      ['errors.mark', { role: 'sandbox', signatures: 'a' }],
      ['errors.mark', { role: 'sandbox', signatures: [1] }],
      ['errors.forget', { role: 'sandbox' }],
      ['errors.open', { role: 'sandbox', signature: 'a', frame: -1 }]
    ]
    for (const [name, input] of bad) {
      let code: unknown = null
      await worker.request(name as 'errors.list', input as { role: 'sandbox' }).catch((error: { code?: unknown }) => void (code = error.code))
      assert.equal(code, 'invalid_params', name)
    }
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('entries of any other level than ERROR and FATAL are never read as errors', async () => {
  const root = makeWorkspace()
  try {
    const at = '2026-11-26 11:00:00.000 GMT'
    const warning = { ...paymentError(at, '1', 'a@example.com', '1'), level: 'WARN', file: 'custom-payment-blade0.log' }
    const info = { ...paymentError(at, '2', 'b@example.com', '2'), level: 'INFO', file: 'custom-payment-blade0.log' }
    const { worker, logsCalls } = await mountPiece(hostFor(root, { errorsFilter: ['custom-'] }), b2cAnswering(() => ({ entries: [warning, info] })))
    const list = await readNow(worker, { role: 'sandbox' })
    assert.ok(logsCalls()[0].args.includes('--filter=custom-') && logsCalls()[0].args.includes('--level=ERROR') && logsCalls()[0].args.includes('--level=FATAL'))
    assert.equal(list.rows.length, 0)
    assert.equal(JSON.stringify(worker.host.data().storage).includes('Payment'), false, 'nothing of them is stored')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read that may have skipped entries says so in the view, and never notifies it', async () => {
  const root = makeWorkspace()
  try {
    const at = (i: number) => `2026-11-26 11:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000 GMT`
    let answer: () => unknown = () => ({ entries: Array.from({ length: MAX_ENTRIES }, (_, i) => cartError({ at: at(i) })) })
    const { worker } = await mountPiece(hostFor(root), b2cAnswering(() => answer()))
    // As many entries as b2c keeps.
    let list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.missedSince, NOW - FIRST_READ_MS, 'since the start of the read')
    assert.equal(list.rows.length, 1)
    const notifications = paramsOf(worker.host, 'notifications.show')
    assert.deepEqual(notifications, [{ title: 'New errors on Sandbox', body: '1 new error in the log. Open the Errors view of the SFCC panel to see it.' }])

    // A read that got everything clears it.
    answer = () => ({ entries: [] })
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.missedSince, null)

    // Nearly a whole 64 KB window of one file, in few entries: since the newest entry read before.
    const before = Date.UTC(2026, 10, 26, 11, 3, 19)
    const big = (i: number) => {
      const entry = paymentError(`2026-11-26 11:50:${String(i).padStart(2, '0')}.000 GMT`, String(i), 'c@example.com', '1')
      return { ...entry, raw: entry.raw + ' '.repeat(Math.ceil(FULL_WINDOW_BYTES / 10)) }
    }
    answer = () => ({ entries: Array.from({ length: 10 }, (_, i) => big(i)) })
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.missedSince, before)
    assert.equal(paramsOf(worker.host, 'notifications.show').length, 2, 'one more for the new payment error, none for the gap')
    assert.ok(!JSON.stringify(paramsOf(worker.host, 'notifications.show')).match(/miss/i))
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a file that grew past its 64 KB window is flagged, even when warnings filled it', async () => {
  const root = makeWorkspace()
  try {
    const file = 'error-blade0-1-appserver-20261126.log'
    // One small ERROR entry is all b2c returns: warnings fill the rest of the file's window.
    const oneError = (at: string) => ({ entries: [{ ...paymentError(at, '1', 'e@example.com', '1'), file }] })
    let answer = oneError('2026-11-26 11:00:00.000 GMT')
    let listed = { count: 1, files: [{ name: file, prefix: 'error', size: 20_000, lastModified: '2026-11-26T11:00:00.000Z', path: `logs/${file}` }] }
    const { worker, listCalls } = await mountPiece(hostFor(root), b2cAnswering(() => answer, () => listed))
    let list = await readNow(worker, { role: 'sandbox' })
    assert.deepEqual(listCalls()[0].args, ['logs', 'list', '--filter=error', '--filter=customerror', '--json'])
    assert.equal(list.missedSince, null, 'a small file, read whole')

    // 200 KB of warnings since: the error entries are tiny, the file grew past its window.
    answer = oneError('2026-11-26 11:30:00.000 GMT')
    listed = { ...listed, files: [{ ...listed.files[0], size: 220_000 }] }
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.missedSince, Date.UTC(2026, 10, 26, 11), 'since the newest entry read before')
    assert.ok(!JSON.stringify(paramsOf(worker.host, 'notifications.show')).match(/miss/i), 'never notified')

    // Grown by less than a window: nothing missed.
    answer = { entries: [] } as unknown as typeof answer
    listed = { ...listed, files: [{ ...listed.files[0], size: 250_000 }] }
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.missedSince, null)

    // A file not seen before, already past its window and written since the last read: flagged.
    // One past its window but untouched since long before: not.
    listed = {
      count: 3,
      files: [
        { ...listed.files[0], size: 250_000 },
        { name: 'error-blade1-1-appserver-20261126.log', prefix: 'error', size: 90_000, lastModified: '2026-11-26T11:45:00.000Z', path: 'logs/x' },
        { name: 'error-blade0-1-appserver-20261120.log', prefix: 'error', size: 900_000, lastModified: '2026-11-20T23:59:00.000Z', path: 'logs/y' }
      ]
    }
    list = await readNow(worker, { role: 'sandbox' })
    assert.notEqual(list.missedSince, null)
    listed = { ...listed, files: [listed.files[0], listed.files[2]] }
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.missedSince, null, 'the old file alone flags nothing')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a listing that fails changes nothing: the read goes on and the last sizes are kept', async () => {
  const root = makeWorkspace()
  try {
    const file = 'error-blade0-1-appserver-20261126.log'
    let listFails = false
    let size = 10_000
    const { worker } = await mountPiece(hostFor(root), (call) => {
      if (call.args[1] === 'list' && listFails) call.child.finish(126, '', 'ERROR: listing refused\n')
      else b2cAnswering(() => LOGS_GET, () => ({ files: [{ name: file, size, lastModified: '2026-11-26T11:00:00.000Z' }] }))(call)
    })
    await readNow(worker, { role: 'sandbox' })
    listFails = true
    size = 500_000
    let list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.error, null)
    assert.equal(list.missedSince, null)
    // The next listing that works compares with the last sizes known.
    listFails = false
    list = await readNow(worker, { role: 'sandbox' })
    assert.notEqual(list.missedSince, null)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an entry another server wrote late is read; one read before from its own file is not counted twice', async () => {
  const root = makeWorkspace()
  try {
    const entry = (file: string, at: string, order: string) => ({ ...paymentError(at, order, 'd@example.com', '1'), file })
    let answer: unknown = { entries: [entry('customerror-blade0-1.log', '2026-11-26 11:00:00.000 GMT', '1')] }
    const { worker, logsCalls } = await mountPiece(hostFor(root), b2cAnswering(() => answer))
    let list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.rows[0].count, 1)
    // The next read starts five minutes before: blade0's entry comes back and is not counted again;
    // blade1 wrote one a minute earlier than blade0's, but later.
    answer = {
      entries: [entry('customerror-blade0-1.log', '2026-11-26 11:00:00.000 GMT', '1'), entry('customerror-blade1-1.log', '2026-11-26 10:59:00.000 GMT', '2')]
    }
    list = await readNow(worker, { role: 'sandbox' })
    assert.ok(logsCalls()[DEFAULT_CALLS].args.includes(`--since=${new Date(Date.UTC(2026, 10, 26, 11) - OVERLAP_MS).toISOString()}`))
    assert.equal(list.rows[0].count, 2)
    // Read again: neither is counted again.
    list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.rows[0].count, 2)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('every interval the setup view offers is the interval read', () => {
  for (const minutes of ERRORS_INTERVALS) assert.equal(intervalOf(minutes), minutes)
  assert.equal(intervalOf(DEFAULT_SETTINGS.errorsInterval), 0)
})

test('intervalOf and readArguments', () => {
  assert.equal(intervalOf(5), 5)
  assert.equal(intervalOf('15'), 15)
  assert.equal(intervalOf(2.4), 2)
  assert.equal(intervalOf(99999), 1440)
  for (const off of [0, -1, '', 'x', null, undefined, Number.NaN]) assert.equal(intervalOf(off), 0, String(off))
  assert.deepEqual(readArguments(['error'], 0), ['logs', 'get', '--no-normalize', '--filter=error', '--level=ERROR', '--level=FATAL', `--count=${MAX_ENTRIES}`, '--since=1970-01-01T00:00:00.000Z'])
})

test('the seen lists an older version kept in storage are copied to seen.json once, and storage is left as it is', async () => {
  const root = makeWorkspace()
  try {
    const marked = { firstSeen: 1, lastSeen: 2, count: 3, markedAt: 2, sample: { message: 'Old error', logger: null, frames: [] } }
    const fresh = { firstSeen: 5, lastSeen: 6, count: 1, sample: { message: 'Old new error', logger: null, frames: [] } }
    const storage = { 'errors.seen.sandbox': { aaaa: marked, bbbb: fresh }, 'errors.seen.staging': { cccc: fresh }, 'errors.cursor.sandbox': { at: 6, files: {}, sizes: {} } }
    const host = hostFor(root, {}, storage as unknown as Record<string, never>)
    const { worker } = await mountPiece(host, b2cAnswering())
    await waitFor(() => worker.host.data().storage['errors.seenMoved'] === true, 'the move is marked')
    assert.deepEqual(seenFileOf(host), { version: 1, roles: { sandbox: { aaaa: marked, bbbb: fresh }, staging: { cccc: fresh } } })
    // Storage is left alone: an older copy of the plugin still reads it.
    assert.deepEqual(worker.host.data().storage['errors.seen.sandbox'], storage['errors.seen.sandbox'])
    const list = await worker.request('errors.list', { role: 'sandbox' })
    assert.deepEqual(list.rows.map((row) => [row.signature, row.markedAt]), [['bbbb', null], ['aaaa', 2]])
    await waitFor(() => (paramsOf(worker.host, 'statusBar.update').at(-1) as { text?: string } | undefined)?.text === '1', 'the counter shows what was copied')
    await worker.request('errors.mark', { role: 'sandbox', signatures: ['bbbb'] })
    await worker.deactivate()

    // Restarted: nothing is copied again, even once the file is gone.
    const second = await mountPiece(host, b2cAnswering())
    await settle()
    assert.notEqual(seenFileOf(host)?.roles.sandbox.bbbb, undefined)
    assert.equal((await second.worker.request('errors.list', { role: 'sandbox' })).rows.filter((row) => row.markedAt === null).length, 0, 'the mark in seen.json stands')
    await second.worker.deactivate()
    rmSync(join(dataFolderOf(host), SEEN_FILE))
    const third = await mountPiece(host, b2cAnswering())
    await settle()
    assert.equal(seenFileOf(host), null, 'the copy ran once')
    assert.equal((await third.worker.request('errors.list', { role: 'sandbox' })).rows.length, 0)
    await third.worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a seen.json another copy of the plugin already wrote is never overwritten by the copy', async () => {
  const root = makeWorkspace()
  try {
    const record = { firstSeen: 1, lastSeen: 2, count: 1, sample: { message: 'Stored error', logger: null, frames: [] } }
    const host = hostFor(root, {}, { 'errors.seen.sandbox': { aaaa: record } } as unknown as Record<string, never>)
    const written = { version: 1, roles: { sandbox: { zzzz: { ...record, markedAt: 2 } } } }
    writeFileSync(join(dataFolderOf(host), SEEN_FILE), JSON.stringify(written))
    const { worker } = await mountPiece(host, b2cAnswering())
    await waitFor(() => worker.host.data().storage['errors.seenMoved'] === true, 'the move is marked')
    assert.deepEqual(seenFileOf(host), written)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('with nothing in storage to copy, starting writes nothing to the data folder', async () => {
  const root = makeWorkspace()
  try {
    const host = hostFor(root)
    const { worker } = await mountPiece(host, b2cAnswering())
    await waitFor(() => worker.host.data().storage['errors.seenMoved'] === true, 'the move is marked')
    assert.deepEqual(readdirSync(dataFolderOf(host)), [])
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a mark right after the start waits for the copy: the old marks are never lost to it', async () => {
  const root = makeWorkspace()
  try {
    const old = { firstSeen: 1, lastSeen: 2, count: 3, markedAt: 2, sample: { message: 'Old error', logger: null, frames: [] } }
    const fresh = { firstSeen: 5, lastSeen: 6, count: 1, sample: { message: 'Old new error', logger: null, frames: [] } }
    const host = hostFor(root, {}, { 'errors.seen.sandbox': { aaaa: old, bbbb: fresh } } as unknown as Record<string, never>)
    const { worker } = await mountPiece(host, b2cAnswering())
    // At once, before the copy could have ended: the view was open while the worker restarted.
    const [marked, unknown] = await Promise.all([
      worker.request('errors.mark', { role: 'sandbox', signatures: ['bbbb'] }),
      worker.request('errors.mark', { role: 'staging', signatures: ['nothing'] })
    ])
    assert.deepEqual(marked.rows.map((row) => [row.signature, row.markedAt === null]), [['bbbb', false], ['aaaa', false]], 'both marked, newest first')
    assert.equal(unknown.rows.length, 0)
    const file = seenFileOf(host)
    assert.equal(file?.roles.sandbox.aaaa !== undefined, true, 'the old mark is in seen.json')
    assert.deepEqual(Object.keys(file?.roles ?? {}), ['sandbox'], 'marking nothing wrote nothing')
    await waitFor(() => worker.host.data().storage['errors.seenMoved'] === true, 'the move is marked')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read names its workspace’s folder in every b2c call: a focus moved meanwhile never mixes two dw.json files', async () => {
  const shop = makeWorkspace()
  const other = makeWorkspace({ ...INVENTED_DW, hostname: 'other-01.example.com' })
  try {
    const { host, focus } = hostOfTwo(shop, other)
    /** The folder each call named, in order, with what it was. */
    const named: [string, unknown][] = []
    const { worker } = await mountPiece(host, b2cAnswering(), {}, (b2c) => ({
      ...b2c,
      instances: async (options = {}) => {
        named.push(['instances', options.configRoot])
        // The person moves to the other workspace as soon as the read has checked its environment.
        focus('w2')
        return b2c.instances(options)
      },
      run: async (args, options = {}) => (named.push([args.slice(0, 2).join(' '), options.configRoot]), b2c.run(args, options))
    }))
    named.length = 0
    focus('w1')
    await worker.request('errors.refresh', { role: 'sandbox' })
    await readEnded(worker, 'sandbox')
    const read = named.filter(([what]) => what.startsWith('logs'))
    assert.deepEqual(read.map(([what]) => what), ['logs list', 'logs get', 'logs get'])
    // The read's own calls: the check of the request that asked, the read's check, then its
    // `logs` calls (a get per log file). The view's answers made after the move name the workspace it moved to.
    const own = [...named.slice(0, 2), ...read]
    assert.deepEqual(own.map(([what]) => what), ['instances', 'instances', 'logs list', 'logs get', 'logs get'])
    for (const [what, root] of own) assert.equal(root, shop, `${what} names the folder chosen when the read was asked`)
    assert.ok(named.slice(2).some(([what, root]) => what === 'instances' && root === other), 'the focus did move meanwhile')
  } finally {
    rmSync(shop, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  }
})

test('one seen list per sandbox: the plain keys’ under sandbox, an entry’s under sandbox:<name>, each with its own cursor and state', async () => {
  const root = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  try {
    const host = hostFor(root)
    let runner: B2c | null = null
    const { worker, logsCalls, orca } = await mountPiece(host, b2cAnswering(), {}, (b2c) => (runner = b2c))
    const chosen = () => runner as unknown as B2c
    const first = await readNow(worker, { role: 'sandbox' })
    assert.equal(first.rows.length, 5)
    assert.equal(logsCalls()[0].options.env.SFCC_SERVER, INVENTED_DW.hostname)
    await worker.request('errors.mark', { role: 'sandbox', signatures: first.rows.map((row) => row.signature) })

    // alpha chosen: its log goes to a list of its own, from its own first read, all new.
    await chosen().chooseSandbox('alpha')
    await settle()
    const empty = await worker.request('errors.list', { role: 'sandbox' })
    assert.deepEqual([empty.rows.length, empty.lastRead], [0, null], 'alpha’s list is empty and never read')
    const alpha = await readNow(worker, { role: 'sandbox' })
    assert.equal(logsCalls()[DEFAULT_CALLS].options.env.SFCC_SERVER, 'alpha-02.example.com')
    assert.ok(logsCalls()[DEFAULT_CALLS].args.includes(`--since=${new Date(NOW - FIRST_READ_MS).toISOString()}`), 'its own cursor: a first read')
    assert.equal(newCount(alpha), 5, 'nothing marked in the plain keys’ list counts here')

    const file = seenFileOf(host)
    assert.deepEqual(Object.keys(file?.roles ?? {}).sort(), ['sandbox', 'sandbox:alpha'])
    const storage = orca().storage
    assert.ok((await storage.get('errors.cursor.sandbox')) !== null)
    assert.ok((await storage.get('errors.cursor.sandbox:alpha')) !== null)
    assert.equal((await storage.get('errors.status.sandbox:alpha') as { lastRead: number }).lastRead, NOW)

    // The plain keys again: their list as it was left, all marked.
    await chosen().chooseSandbox(null)
    const back = await worker.request('errors.list', { role: 'sandbox' })
    assert.equal(back.rows.length, 5)
    assert.equal(newCount(back), 0)
    // The other environments keep their one list.
    await readNow(worker, { role: 'development' })
    assert.deepEqual(Object.keys(seenFileOf(host)?.roles ?? {}).sort(), ['development', 'sandbox', 'sandbox:alpha'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read overtaken by another choice of sandbox records nothing; a name no longer listed is said, and nothing is read', async () => {
  const root = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  try {
    const host = hostFor(root)
    let runner: B2c | null = null
    const held: SpawnCall[] = []
    const script = (call: SpawnCall) => {
      if (call.args[0] === 'logs' && call.args[1] === 'get' && held.length === 0) held.push(call)
      else b2cAnswering()(call)
    }
    const { worker, logsCalls } = await mountPiece(host, script, {}, (b2c) => (runner = b2c))
    const chosen = () => runner as unknown as B2c
    await worker.request('errors.refresh', { role: 'sandbox' })
    await until(() => held.length === 1, 'the read asked b2c')
    await chosen().chooseSandbox('beta')
    held[0].child.finish(0, JSON.stringify(LOGS_GET))
    await settle()
    const plain = await readEnded(worker, 'sandbox')
    assert.equal(plain.rows.length, 0, 'beta’s list holds nothing of the plain keys’ log')
    await chosen().chooseSandbox(null)
    const before = await readEnded(worker, 'sandbox')
    assert.deepEqual([before.rows.length, before.lastRead], [0, null], 'nor does the plain keys’ list: the read was dropped')

    // beta is chosen, then the file no longer lists it.
    await chosen().chooseSandbox('beta')
    writeFileSync(join(root, 'dw.json'), JSON.stringify({ ...INVENTED_DW, configs: [] }))
    const calls = logsCalls().length
    const refused = await worker.request('errors.refresh', { role: 'sandbox' })
    assert.equal(refused.error, 'sandbox_not_found')
    assert.equal(logsCalls().length, calls)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a project switch: the timer follows the interval of the project worked on, and a read reads the log files of its own folder’s project', async () => {
  const root = makeWorkspace()
  try {
    // The shop (whose folder is read) reads `custom-` every 5 minutes; the outlet, never, the default files.
    let worked = 'project:shop'
    const scope = (target: ScopeTarget) => (target.configRoot === root ? 'project:shop' : target.configRoot === undefined && target.workspaceId === undefined ? worked : null)
    const host = mockHost({
      capabilities: CAPABILITIES,
      storage: { 'core.settings': { 'project:shop': { errorsInterval: 5, errorsFilter: ['custom-'] } } },
      results: {
        'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'shop', path: root, branch: null, hostId: 'local' }], truncated: false },
        'workspace.readContext': { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] }
      }
    })
    const { worker, live, settings, logsCalls } = await mountPiece(host, b2cAnswering(), {}, (b2c) => b2c, scope)
    await until(() => live().length === 1, 'the shop’s timer')
    await settings().refresh()
    // The plugin moves to the outlet's project: its interval, off, stops the timer.
    worked = 'project:outlet'
    await settings().refresh()
    await until(() => live().length === 0, 'the outlet reads only when asked')
    // A read names the shop's folder (the one worked on by this test's workspaces): the shop's files,
    // never the outlet's, which is the project worked on now.
    await readNow(worker, { role: 'sandbox' })
    assert.ok(logsCalls().at(-1)?.args.includes('--filter=custom-'), 'the folder’s own project’s files')
    assert.ok(!logsCalls().at(-1)?.args.includes('--filter=error'))
    // Back to the shop: its timer again.
    worked = 'project:shop'
    await settings().refresh()
    await until(() => live().length === 1, 'the shop’s timer again')
    assert.deepEqual(live().map((timer) => timer.ms), [5 * 60_000], 'every 5 minutes, the shop’s interval')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('review fault 1: a read whose folder’s project cannot be told reads nothing, and says why', async () => {
  const root = makeWorkspace()
  try {
    // The project worked on is told; the folder the read names is not (Orca's list failed for it).
    const { worker, logsCalls } = await mountPiece(hostFor(root), b2cAnswering(), {}, (b2c) => b2c, (target) => (target.configRoot === undefined ? TEST_SCOPE : undefined))
    await assert.rejects(worker.request('errors.refresh', { role: 'sandbox' }), (error: unknown) => (error as { code?: string }).code === 'settings_unavailable')
    await settle()
    assert.equal(logsCalls().length, 0, 'no log read with another project’s files')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('review round 2 probe: a project first told after an unknown start gets its timer', async () => {
  const root = makeWorkspace()
  try {
    let known = false
    const scope = (target: ScopeTarget) => (target.configRoot === root || known ? 'project:shop' : undefined)
    const host = mockHost({
      capabilities: CAPABILITIES,
      storage: { 'core.settings': { 'project:shop': { errorsInterval: 5 } } },
      results: {
        'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'shop', path: root, branch: null, hostId: 'local' }], truncated: false },
        'workspace.readContext': { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] }
      }
    })
    const { worker, live, settings } = await mountPiece(host, b2cAnswering(), {}, (b2c) => b2c, scope)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.equal(live().length, 0, 'no timer while the project cannot be told')
    // Orca answers again; core reads the setup (as on a focus change, or the panel's status).
    known = true
    await settings().refresh()
    await settings().state()
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal((await settings().read()).errorsInterval, 5, 'the project reads every 5 minutes')
    assert.equal(live().length, 1, 'and its timer runs')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('after a start whose project cannot be told, the first read comes once it is, as at a start: shortly, then every interval; off, never', async () => {
  const root = makeWorkspace()
  try {
    for (const interval of [15, 0]) {
      let known = false
      // The folder a read names is told; the project worked on is not, until Orca answers.
      const scope = (target: ScopeTarget) => (target.configRoot === root || known ? 'project:shop' : undefined)
      const host = mockHost({
        capabilities: CAPABILITIES,
        storage: { 'core.settings': { 'project:shop': { errorsInterval: interval } } },
        results: {
          'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'shop', path: root, branch: null, hostId: 'local' }], truncated: false },
          'workspace.readContext': { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] }
        }
      })
      const { worker, timers, live, settings, logsCalls } = await mountPiece(host, b2cAnswering(), {}, (b2c) => b2c, scope)
      await settle()
      assert.equal(timers.length, 0, 'no timer while the interval is unknown: neither a default nor off')
      // Orca answers: every key is told as changed, the interval with them.
      known = true
      await settings().refresh()
      await settle()
      if (interval === 0) {
        assert.equal(timers.length, 0, 'off: no read on its own')
      } else {
        assert.deepEqual(live().map((timer) => timer.ms), [START_DELAY_MS], 'the start’s first read, owed until the interval was known')
        live()[0].run()
        await until(() => logsCalls().length === DEFAULT_CALLS && live().length === 1, 'the first read, then the next one')
        assert.deepEqual(live().map((timer) => timer.ms), [interval * 60_000], 'then every interval of the project')
      }
      await worker.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a change of every key told while the start’s own read of the interval runs keeps the start’s first read', async () => {
  const root = makeWorkspace()
  try {
    // The first read of the project worked on cannot tell it; the next one can, and tells every key.
    let asked = 0
    const scope = (target: ScopeTarget) => {
      if (target.configRoot !== undefined || target.workspaceId !== undefined) return 'project:shop'
      return ++asked === 1 ? undefined : 'project:shop'
    }
    const host = mockHost({
      capabilities: CAPABILITIES,
      storage: { 'core.settings': { 'project:shop': { errorsInterval: 15 } } },
      results: {
        'workspace.list': { workspaces: [{ id: 'w1', kind: 'folder', name: 'shop', path: root, branch: null, hostId: 'local' }], truncated: false },
        'workspace.readContext': { workspaceId: 'w1', branch: '', displayName: 'shop', terminals: [] }
      }
    })
    const { worker, live } = await mountPiece(host, b2cAnswering(), {}, (b2c) => b2c, scope)
    await until(() => live().length === 1, 'one timer')
    assert.deepEqual(live().map((timer) => timer.ms), [START_DELAY_MS], 'shortly after the start, not a whole interval later')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('review: an interval changed while the start’s first read waits keeps that read, then follows the new interval; off lets it go', async () => {
  const root = makeWorkspace()
  try {
    // Changed to 30: the first read still comes at its time, then every 30 minutes.
    const { worker, live, settings, logsCalls } = await mountPiece(hostFor(root, { errorsInterval: 15 }), b2cAnswering())
    await until(() => live().length === 1, 'the start’s first read')
    assert.deepEqual(live().map((timer) => timer.ms), [START_DELAY_MS])
    await settings().set('errorsInterval', 30)
    await settle()
    assert.deepEqual(live().map((timer) => timer.ms), [START_DELAY_MS], 'still owed, at its time (the clock did not move)')
    live()[0].run()
    await until(() => logsCalls().length === DEFAULT_CALLS && live().length === 1, 'the first read, then the next one')
    assert.deepEqual(live().map((timer) => timer.ms), [30 * 60_000], 'then the new interval')
    await worker.deactivate()

    // Turned off while it waits: no read on its own; on again, a whole interval, as after any start.
    const off = await mountPiece(hostFor(root, { errorsInterval: 15 }), b2cAnswering())
    await until(() => off.live().length === 1, 'the start’s first read')
    await off.settings().set('errorsInterval', 0)
    await until(() => off.live().length === 0, 'off: none')
    await off.settings().set('errorsInterval', 5)
    await until(() => off.live().length === 1, 'on again')
    assert.deepEqual(off.live().map((timer) => timer.ms), [5 * 60_000])
    assert.equal(off.logsCalls().length, 0)
    await off.worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------------------------
// The service logs (phase 13): a read over every shape spike S14 found, and a few it did not see.

/** A minute of the read's window: every entry of the service tests at its own time. */
function serviceAt(i: number): string {
  return `2026-11-26 11:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000 GMT`
}

/** Reads `entries` once with the service calls' logs chosen: the view's rows and the text of `seen.json`. */
async function readServices(entries: unknown[]): Promise<{ list: RoleErrors; seenText: string; calls: (readonly string[])[] }> {
  const root = makeWorkspace()
  try {
    const host = hostFor(root, { errorsFilter: ['error', 'customerror', 'service-'] })
    const { worker, logsCalls } = await mountPiece(host, b2cAnswering(() => ({ count: entries.length, entries })))
    const list = await readNow(worker, { role: 'sandbox' })
    const seenText = readFileSync(join(dataFolderOf(host), SEEN_FILE), 'utf8')
    const calls = logsCalls().map((call) => call.args)
    await worker.deactivate()
    return { list, seenText, calls }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('a read of the service calls’ logs keeps one row per service error, made of tokens only, and no payload anywhere', async () => {
  let i = 0
  const at = () => serviceAt(i++)
  const entries = [
    // One failing service, from several controllers, threads and bodies: one error.
    ...Object.values(BODIES).map((body) => serviceHead({ at: at(), body })),
    serviceHead({ at: at(), controller: 'Cart-Show' }),
    serviceHead({ at: at(), controller: 'Account-Show' }),
    serviceHead({ at: at(), thread: 'plain' }),
    serviceHead({ at: at(), thread: 'job' }),
    repeatNotice(at(), 'service'),
    headInCustomError(at()),
    // Another error code of the same service: another error.
    serviceHead({ at: at(), errorCode: '503', unavailableReason: 'TIMEOUT' }),
    // The OK line (at INFO, no error) and the payload, at INFO and at ERROR: in no count.
    serviceHead({ at: at(), status: 'OK', level: 'INFO' }),
    serviceComm(at()),
    serviceComm(at(), { level: 'ERROR' }),
    serviceComm(at(), { level: 'ERROR', thread: 'plain' }),
    // The project's own LOG lines at ERROR, on a request's thread and a plain one: one row of the service.
    serviceLog(at()),
    serviceLog(at(), { thread: 'plain', text: `Lookup for ${MARKER} at shop.example.com failed` }),
    // A service log's entries with no service logger: the notice under a system logger, a shape the
    // reader does not know, and one with no pair at all.
    repeatNotice(at(), 'system'),
    unknownShape(at()),
    { file: SERVICE_FILE, timestamp: at(), level: 'ERROR', message: `[worker 7] nothing but ${MARKER}`, raw: '' },
    // An error of the log, read as before.
    cartError({ at: at() })
  ]
  const { list, seenText, calls } = await readServices(entries)
  // One call per log file chosen, each for errors only.
  assert.deepEqual(calls.map((args) => args.filter((arg) => arg.startsWith('--filter='))), [['--filter=error'], ['--filter=customerror'], ['--filter=service-']])
  for (const args of calls) assert.ok(args.includes('--level=ERROR') && args.includes('--level=FATAL'))

  // Nothing of a payload, a body or a LOG line's text: not in the view, not in seen.json.
  for (const text of [seenText, JSON.stringify(list)]) {
    assert.ok(!text.includes(MARKER), 'no marker')
    assert.ok(!text.includes('errorMessage='), 'nothing of errorMessage=')
    assert.ok(!/card_declined|Bad Gateway|faultstring|example\.com\/v1|4111/.test(text), 'no body')
  }
  const byMessage = (message: string, logger: string | null) => list.rows.find((row) => row.message === message && row.logger === logger)
  const head = byMessage('status=ERROR errorCode=500', 'custom.service.example.payment.HEAD')
  assert.ok(head, 'the service error')
  assert.equal(head.count, 12, 'six bodies, two controllers, two threads, the notice and the custom error file')
  assert.equal(head.pipeline, null, 'no controller kept')
  assert.deepEqual(head.frames, [])
  assert.equal(head.level, 'ERROR')
  assert.equal(byMessage('status=ERROR errorCode=503 unavailableReason=TIMEOUT', 'custom.service.example.payment.HEAD')?.count, 1)
  assert.equal(byMessage('', 'custom.service.example.payment.LOG')?.count, 2, 'every LOG line of a service is one row')
  assert.equal(byMessage('status=ERROR errorCode=500', null)?.count, 1, 'the system logger’s notice: its pairs alone')
  assert.equal(byMessage('status=ERROR errorCode=503', null)?.count, 1, 'a shape the reader does not know: its pairs alone')
  assert.equal(byMessage('', null)?.count, 1, 'no logger and no pair: a row with no text')
  // The cart error keeps its signature of the baseline.
  const baseline = JSON.parse(readFileSync(new URL('./fixtures/signatures.json', import.meta.url), 'utf8')) as Record<string, { signature: string }>
  assert.equal(list.rows.find((row) => row.logger === 'system.core')?.signature, baseline.cartError.signature)
  assert.equal(list.rows.length, 7, 'and no row of a payload')
  assert.equal(list.rows.reduce((sum, row) => sum + row.count, 0), 19, 'the payload and the OK line in no count')

  // seen.json: a service logger's sample holds no text but its pairs.
  const seen = JSON.parse(seenText) as { roles: Record<string, Record<string, { sample: { message: string; logger: string | null; pipeline?: string | null; frames: unknown[] } }>> }
  const samples = Object.values(seen.roles.sandbox).map((record) => record.sample)
  for (const sample of samples.filter((each) => each.logger === null || each.logger.startsWith('custom.service.'))) {
    assert.match(sample.message, /^(?:(?:status|errorCode|unavailableReason)=[A-Za-z0-9._-]+(?: |$))*$/, sample.message)
    assert.equal(sample.pipeline ?? null, null)
    assert.deepEqual(sample.frames, [])
  }
})

test('a service id holding token, ending in a country code, with dots or no token keeps its pairs whole and a row of its own', async () => {
  const ids = ['example.token.issue', 'example.tax.de', 'example.a.b.c', 'example.zahlung-ü:v2']
  const entries = [
    ...ids.flatMap((service, i) => [serviceHead({ at: serviceAt(2 * i), service, controller: 'Cart-Show' }), serviceHead({ at: serviceAt(2 * i + 1), service, controller: 'Checkout-Begin', body: BODIES.html })]),
    // A logger with no category is read.
    serviceHead({ at: serviceAt(20), logger: 'custom.service.example.lookup' })
  ]
  const { list, seenText } = await readServices(entries)
  assert.ok(!seenText.includes(MARKER))
  for (const service of ids) {
    const row = list.rows.find((each) => each.logger === `custom.service.${service}.HEAD`)
    assert.ok(row, service)
    assert.equal(row.message, 'status=ERROR errorCode=500', service)
    assert.equal(row.count, 2, `${service}: one row from two controllers`)
  }
  assert.equal(list.rows.find((row) => row.logger === 'custom.service.example.lookup')?.message, 'status=ERROR errorCode=500')
  assert.equal(new Set(list.rows.map((row) => row.signature)).size, ids.length + 1)
})

test('a body or a LOG line’s text shaped like a logger, or naming a service’s logger, reaches no row and nothing of seen.json', async () => {
  const custom = 'customerror-blade0-1-appserver-20261126.log'
  let i = 0
  const at = () => serviceAt(i++)
  const mention = mentionsService(serviceAt(50))
  const entries = [
    // A service whose id is no token, its body shaped like a logger's context: in a custom error
    // file and in a service log, two bodies that differ only after errorMessage=.
    ...[custom, SERVICE_FILE].flatMap((file) => [
      serviceHead({ at: at(), service: ODD_SERVICE, body: contextShaped(), file }),
      serviceHead({ at: at(), service: ODD_SERVICE, body: contextShaped(' status=FAKE errorCode=999'), file })
    ]),
    // Its LOG lines, their text shaped the same way, on a request's thread and a plain one; its payload.
    serviceLog(at(), { service: ODD_SERVICE, text: contextShaped() }),
    serviceLog(at(), { service: ODD_SERVICE, thread: 'plain', text: contextShaped() }),
    oddComm(at(), custom),
    oddComm(at()),
    // A thread the reader does not know, the body naming a service's HEAD and COMM loggers.
    bodyNamesLogger(at(), 'HEAD', '502'),
    bodyNamesLogger(at(), 'COMM', '504'),
    // An error file's entry with no logger that mentions one: an error of the log, as it was.
    mention
  ]
  const { list, seenText } = await readServices(entries)
  for (const text of [seenText, JSON.stringify(list)]) {
    assert.ok(!text.includes(MARKER), 'no marker')
    assert.ok(!text.includes('errorMessage=') && !text.includes('com.example.Gw') && !text.includes('FAKE'), 'nothing of a body')
  }
  const head = list.rows.find((row) => row.logger === `custom.service.${ODD_SERVICE}.HEAD`)
  assert.equal(head?.message, 'status=ERROR errorCode=500')
  assert.equal(head?.count, 4, 'one error in both files, whatever its body')
  const log = list.rows.find((row) => row.logger === `custom.service.${ODD_SERVICE}.LOG`)
  assert.equal(log?.message, '')
  assert.equal(log?.count, 2)
  assert.equal(list.rows.find((row) => row.logger === null && row.message === 'status=ERROR errorCode=502')?.count, 1, 'a HEAD named in a body is no logger')
  assert.equal(list.rows.find((row) => row.logger === null && row.message === 'status=ERROR errorCode=504')?.count, 1, 'a COMM named in a body drops nothing')
  // The mention keeps the signature it always had.
  assert.ok(list.rows.some((row) => row.signature === signatureOfIdentity(identityOf(parseMessage(mention.message)))))
  assert.equal(list.rows.length, 5, 'no row of a payload')
})

test('a service’s HEAD error and its payload on a thread whose name holds a space, in a custom error file, keep nothing of the body', async () => {
  const custom = 'customerror-blade0-1-appserver-20261126.log'
  const entries = [
    ...Object.values(BODIES).map((body, i) => serviceHead({ at: serviceAt(i), thread: 'spaced', body, file: custom })),
    serviceComm(serviceAt(10), { level: 'ERROR', thread: 'spaced', file: custom })
  ]
  const { list, seenText } = await readServices(entries)
  for (const text of [seenText, JSON.stringify(list)]) {
    assert.ok(!text.includes(MARKER), 'no marker')
    assert.ok(!text.includes('errorMessage=') && !text.includes('4111'), 'no body and no payload')
  }
  assert.equal(list.rows.length, 1, 'the payload is in no row')
  assert.equal(list.rows[0].logger, 'custom.service.example.payment.HEAD')
  assert.equal(list.rows[0].message, 'status=ERROR errorCode=500')
  assert.equal(list.rows[0].count, Object.values(BODIES).length)
})

// ---------------------------------------------------------------------------------------------
// One call per log file chosen (phase 13's contract): b2c fetches at most five times --count
// entries of any level, newest file first, before it filters by level and date.

type StandInFile = { name: string; modified: number; entries: { timestamp: string; level: string; message: string }[] }

/** When an entry's `timestamp` was, in milliseconds. */
function msOf(timestamp: string): number {
  return Date.parse(`${timestamp.replace(' GMT', '').replace(' ', 'T')}Z`)
}

/**
 * What b2c 2.11.0's `logs get` answers for `args` over `files`, as its own code reads them: the
 * files its filters match, newest first, each file's tail oldest first, until it holds
 * max(5 × count, 500) entries of any level; then the whole list reversed, and only then the levels
 * and `--since` filter it and the first `--count` are kept.
 */
function b2cFetch(files: readonly StandInFile[], args: readonly string[]): { count: number; entries: unknown[] } {
  const value = (flag: string) => args.filter((arg) => arg.startsWith(`--${flag}=`)).map((arg) => arg.slice(flag.length + 3))
  const filters = value('filter')
  const levels = value('level')
  const count = Number(value('count')[0])
  const since = Date.parse(value('since')[0])
  const limit = Math.max(5 * count, 500)
  const fetched: (StandInFile['entries'][number] & { file: string })[] = []
  for (const file of [...files].filter((each) => filters.some((filter) => each.name.startsWith(filter))).sort((a, b) => b.modified - a.modified)) {
    for (const entry of file.entries) {
      if (fetched.length >= limit) break
      fetched.push({ ...entry, file: file.name })
    }
  }
  const kept = fetched
    .reverse()
    .filter((entry) => levels.includes(entry.level) && msOf(entry.timestamp) >= since)
    .slice(0, count)
    .map((entry) => ({ ...entry, raw: `[${entry.timestamp}] ${entry.level} ${entry.message}` }))
  return { count: kept.length, entries: kept }
}

/** A b2c whose `logs get` answers as `b2cFetch` does over `files`. */
function b2cOver(files: readonly StandInFile[]) {
  return (call: SpawnCall) => {
    if (call.args[0] === 'logs' && call.args[1] === 'get') call.child.finish(0, JSON.stringify(b2cFetch(files, call.args)))
    else b2cAnswering()(call)
  }
}

/** An error file with one cart error, and a service log, written since, with 1,200 INFO lines and no error. */
function busyServiceLog(): StandInFile[] {
  const cart = cartError({ at: '2026-11-26 10:00:00.000 GMT' })
  const info = Array.from({ length: 1_200 }, (_, i) => serviceComm(serviceAt(i)))
  return [
    { name: cart.file, modified: msOf('2026-11-26 10:00:00.000 GMT'), entries: [cart] },
    { name: SERVICE_FILE, modified: msOf('2026-11-26 11:59:59.000 GMT'), entries: info }
  ]
}

test('a read of three log files makes three calls, one after the other, each with one file and the same arguments, folder and sandbox', async () => {
  const root = makeWorkspace()
  try {
    const options: { configRoot?: string | null; sandboxId?: string; role?: string }[] = []
    let running = 0
    let overlapped = false
    const { worker, logsCalls } = await mountPiece(hostFor(root, { errorsFilter: ['error', 'custom-', 'service-'] }), b2cAnswering(), {}, (b2c) => ({
      ...b2c,
      run: async (args, runOptions = {}) => {
        if (args[1] !== 'get') return b2c.run(args, runOptions)
        options.push(runOptions)
        overlapped ||= running > 0
        running++
        try {
          return await b2c.run(args, runOptions)
        } finally {
          running--
        }
      }
    }))
    await readNow(worker, { role: 'sandbox' })
    const since = `--since=${new Date(NOW - FIRST_READ_MS).toISOString()}`
    assert.deepEqual(
      logsCalls().map((call) => call.args),
      ['error', 'custom-', 'service-'].map((filter) => ['logs', 'get', '--no-normalize', `--filter=${filter}`, '--level=ERROR', '--level=FATAL', `--count=${MAX_ENTRIES}`, since, '--json'])
    )
    assert.deepEqual(readCalls(['error', 'custom-', 'service-'], NOW - FIRST_READ_MS), logsCalls().map((call) => call.args.slice(0, -1)))
    assert.equal(overlapped, false, 'never side by side')
    assert.equal(options.length, 3)
    for (const each of options) {
      assert.equal(each.configRoot, root)
      assert.equal(each.role, 'sandbox')
      assert.match(each.sandboxId ?? '', /^[0-9a-f]{64}$/, 'the sandbox the read began on')
    }
    assert.equal(new Set(options.map((each) => each.sandboxId)).size, 1)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a service log full of INFO lines hides an error of the error file in one call for every file, and not in one call per file', async () => {
  const files = busyServiceLog()
  const since = NOW - FIRST_READ_MS
  // The fault: one call for both files fetches the service log's 1,000 newest lines, all INFO.
  assert.equal(b2cFetch(files, [...readArguments(['error', 'service-'], since), '--json']).entries.length, 0, 'the cart error is never fetched')
  // The fix: the error file's own call reads it.
  assert.equal(b2cFetch(files, [...readArguments(['error'], since), '--json']).entries.length, 1)

  const root = makeWorkspace()
  try {
    const { worker } = await mountPiece(hostFor(root, { errorsFilter: ['error', 'service-'] }), b2cOver(files))
    const list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.rows.length, 1, 'the cart error is read')
    assert.equal(list.rows[0].logger, 'system.core')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read whose second call fails records nothing of the first, keeps the cursor and says why', async () => {
  const root = makeWorkspace()
  try {
    let failCustom = false
    const { worker, orca } = await mountPiece(hostFor(root), (call) => {
      if (failCustom && call.args.includes('--filter=customerror')) call.child.finish(1, '', 'ERROR: unavailable\n')
      else b2cAnswering()(call)
    })
    const first = await readNow(worker, { role: 'sandbox' })
    const cursor = await orca().storage.get('errors.cursor.sandbox')
    const counts = first.rows.map((row) => row.count)
    failCustom = true
    const failed = await readNow(worker, { role: 'sandbox' })
    assert.equal(failed.error, 'b2c_failed')
    assert.equal(failed.lastRead, first.lastRead, 'no read is recorded')
    assert.deepEqual(failed.rows.map((row) => row.count), counts, 'nothing of the error file’s call is counted')
    assert.deepEqual(await orca().storage.get('errors.cursor.sandbox'), cursor, 'the cursor stays')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('each call is looked at for missed entries on its own: one call cut shows the line, two calls under the count do not', async () => {
  const root = makeWorkspace()
  try {
    const at = (i: number) => serviceAt(i)
    let perFile = 150
    const { worker } = await mountPiece(
      hostFor(root),
      b2cAnswering(() => ({
        entries: [
          // Small entries, so no file's window is near full: only the count can say a call was cut.
          ...Array.from({ length: perFile }, (_, i) => ({ ...nullError(at(i)), file: 'error-blade0-1-appserver-20261126.log' })),
          ...Array.from({ length: 150 }, (_, i) => nullError(at(i), { property: 'total' }))
        ]
      }))
    )
    // 300 entries in all, 150 per call: no call was cut.
    let list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.missedSince, null)
    // The error file's call returns as many as a call keeps: that call may have missed some.
    perFile = MAX_ENTRIES
    list = await readNow(worker, { role: 'sandbox' })
    assert.notEqual(list.missedSince, null)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an entry two calls return is counted once', async () => {
  const root = makeWorkspace()
  try {
    // A b2c that answers every call with the same entry, whatever its filter.
    const same = { entries: [paymentError('2026-11-26 11:00:00.000 GMT', '1', 'a@example.com', '1')] }
    const { worker, logsCalls } = await mountPiece(hostFor(root), (call) => {
      if (call.args[0] === 'logs' && call.args[1] === 'get') call.child.finish(0, JSON.stringify(same))
      else b2cAnswering()(call)
    })
    const list = await readNow(worker, { role: 'sandbox' })
    assert.equal(logsCalls().length, DEFAULT_CALLS)
    assert.equal(list.rows.length, 1)
    assert.equal(list.rows[0].count, 1)
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a sandbox chosen between two calls of a read records nothing and makes no further call', async () => {
  const root = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
  try {
    const pending: SpawnCall[] = []
    let runner: B2c | null = null
    const { worker, logsCalls, orca } = await mountPiece(
      hostFor(root),
      (call) => {
        if (call.args[0] === 'logs' && call.args[1] === 'get') pending.push(call)
        else b2cAnswering()(call)
      },
      {},
      (b2c) => (runner = b2c)
    )
    await worker.request('errors.refresh', { role: 'sandbox' })
    await until(() => pending.length === 1, 'the first call started')
    await (runner as unknown as B2c).chooseSandbox('alpha')
    await settle()
    pending.shift()?.child.finish(0, JSON.stringify(ofFilters(LOGS_GET, ['--filter=error'])))
    await waitFor(() => !worker.host.data().storage['errors.asked.sandbox'], 'the read ended')
    assert.equal(logsCalls().length, 1, 'no call after the change')
    assert.equal(await orca().storage.get('errors.cursor.sandbox'), null, 'no cursor')
    assert.equal(seenFileOf(worker.host)?.roles?.sandbox, undefined, 'nothing recorded for the plain keys’ sandbox')
    assert.equal(seenFileOf(worker.host)?.roles?.['sandbox:alpha'], undefined, 'nor for the one chosen')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('two alike entries one call returns count twice, as they did; only across calls is an entry counted once', async () => {
  const root = makeWorkspace()
  try {
    // The same error logged twice by one thread within a millisecond, in the error file.
    const twice = { ...nullError('2026-11-26 11:00:00.000 GMT'), file: 'error-blade0-1-appserver-20261126.log' }
    const { worker } = await mountPiece(hostFor(root), b2cAnswering(() => ({ entries: [twice, twice] })))
    const list = await readNow(worker, { role: 'sandbox' })
    assert.equal(list.rows.length, 1)
    assert.equal(list.rows[0].count, 2, 'one call, two entries')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A b2c that holds every `logs get` and `logs list` until the test answers it. */
function holdingLogs(pending: SpawnCall[]) {
  return (call: SpawnCall) => {
    if (call.args[0] === 'logs') pending.push(call)
    else b2cAnswering()(call)
  }
}

/** Answers the oldest held call as b2c would, with `LOGS_GET`'s entries of its files. */
function answerHeld(pending: SpawnCall[]): void {
  const call = pending.shift()
  if (!call) throw new Error('no call held')
  call.child.finish(0, JSON.stringify(call.args[1] === 'list' ? { count: 0, files: [] } : ofFilters(LOGS_GET, call.args)))
}

/** The dw.json of a sandbox whose entry of `configs` names the plain keys' own host: choosing it changes no host. */
const ONE_HOST_DW = { ...INVENTED_DW, configs: [{ ...INVENTED_CONFIGS[0], name: 'alpha', hostname: INVENTED_DW.hostname }] }

test('a sandbox chosen between two calls on the same host is dropped by the read itself: no further call, nothing recorded', async () => {
  const root = makeWorkspace(JSON.stringify(ONE_HOST_DW))
  try {
    const pending: SpawnCall[] = []
    let runner: B2c | null = null
    const { worker, logsCalls, orca } = await mountPiece(hostFor(root), holdingLogs(pending), {}, (b2c) => (runner = b2c))
    const before = await (runner as unknown as B2c).sandboxId({ configRoot: root })
    await worker.request('errors.refresh', { role: 'sandbox' })
    await until(() => pending.length === 1, 'the listing started')
    answerHeld(pending)
    await until(() => pending.length === 1, 'the first call started')
    await (runner as unknown as B2c).chooseSandbox('alpha')
    await settle()
    assert.equal(await (runner as unknown as B2c).sandboxId({ configRoot: root }), before, 'the same host: the runner would not refuse')
    answerHeld(pending)
    await waitFor(() => !worker.host.data().storage['errors.asked.sandbox'], 'the read ended')
    assert.equal(logsCalls().length, 1, 'no call after the change')
    assert.equal(await orca().storage.get('errors.cursor.sandbox'), null)
    assert.equal(seenFileOf(worker.host)?.roles?.sandbox, undefined, 'nothing recorded')
    await worker.deactivate()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a sandbox chosen, or another host in dw.json, while the files are listed drops the read with nothing said in the old list', async () => {
  for (const change of ['choice', 'file'] as const) {
    const root = makeWorkspace(JSON.stringify(INVENTED_DW_WITH_CONFIGS))
    try {
      const pending: SpawnCall[] = []
      let runner: B2c | null = null
      const { worker, logsCalls, orca } = await mountPiece(hostFor(root), holdingLogs(pending), {}, (b2c) => (runner = b2c))
      await worker.request('errors.refresh', { role: 'sandbox' })
      await until(() => pending.length === 1, 'the listing started')
      if (change === 'choice') await (runner as unknown as B2c).chooseSandbox('alpha')
      else writeFileSync(join(root, 'dw.json'), JSON.stringify({ ...INVENTED_DW_WITH_CONFIGS, hostname: 'moved-01.example.com' }))
      await settle()
      answerHeld(pending)
      // A read with another host in its file reaches the runner, which refuses it.
      for (let i = 0; i < 50 && pending.length > 0; i++) {
        answerHeld(pending)
        await settle()
      }
      await waitFor(() => !worker.host.data().storage['errors.asked.sandbox'], `${change}: the read ended`)
      if (change === 'choice') assert.equal(logsCalls().length, 0, 'no call after the choice')
      const status = (await orca().storage.get('errors.status.sandbox')) as { error?: string | null } | null
      assert.equal(status?.error ?? null, null, `${change}: no problem said in the old sandbox’s list`)
      assert.equal(await orca().storage.get('errors.cursor.sandbox'), null)
      assert.equal(seenFileOf(worker.host)?.roles?.sandbox, undefined)
      await worker.deactivate()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
})

test('a read whose piece is disposed between two calls starts no further call and records nothing', async () => {
  const root = makeWorkspace()
  try {
    const pending: SpawnCall[] = []
    const { worker, logsCalls, orca } = await mountPiece(hostFor(root), holdingLogs(pending))
    const storage = orca().storage
    await worker.request('errors.refresh', { role: 'sandbox' })
    await until(() => pending.length === 1, 'the listing started')
    answerHeld(pending)
    await until(() => pending.length === 1, 'the first call started')
    await worker.deactivate()
    answerHeld(pending)
    await settle()
    await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(logsCalls().length, 1, 'no call after the dispose')
    assert.equal(await storage.get('errors.cursor.sandbox'), null)
    assert.equal(seenFileOf(worker.host), null, 'nothing recorded')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a read cut by a restart late in its longest run is still run again: RESUME_MS outlasts every call of a read', () => {
  assert.ok(RESUME_MS > (LOG_FILES.length + 1) * READ_TIMEOUT_MS, 'the listing and one call per log file, each at its timeout')
})
