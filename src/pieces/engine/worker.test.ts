// The engine piece's worker over a mock host and the invented checkout in memory: which
// workspace it indexes, that `engine.index.status` never waits for a build, the watcher's changes
// taken in, the settings, and a workspace on another host.
import { assert, mockHost, mountWorker, test, type MockHost } from 'orca/testing'
import { EventEmitter } from 'node:events'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { translator } from '../../core/i18n'
import type { PieceContext } from '../../core/piece'
import type { CoreSettings, ProjectValues, ScopeTarget } from '../../core/settings'
import { createStore } from '../../core/store'
import { createWorkspaces } from '../../core/workspaces'
import type { B2c } from '../../core/b2c'
import { GitError, type RefReader } from './checkout/checkout'
import { diskFiles, watchCheckout } from './checkout/disk'
import { createGitReader, type GitChild } from './checkout/git'
import type { CheckoutFiles } from './checkout/files'
import { MemoryFiles } from './checkout/memory'
import { fixtureFiles, FakeRef } from './checkout/testing'
import { createDescriber, type Describer } from './dw/describe'
import type { EngineCompletion, EngineDefinition, EngineHover, EngineIndexStatus, EngineReferences, EngineSignature } from './protocol'
import { MAX_COMPLETION_ITEMS } from './query/complete'
import { committedDw } from './query/testing'
import { createEnginePiece, DEBOUNCE_MS, DESCRIBE_WAIT_MS, FOLDER_RETRIES, FOLDER_RETRY_MS, loadDw, MAX_WAIT_MS, REF_CHECK_MS, settingsOf, START_DELAY_MS, type EngineDeps } from './worker'
import { bridgedOrca } from '../../core/bridge'
import { seededSettings, storedSettings, throughOrca } from '../../core/test-support'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']
const SHOP = { id: 'w-shop', kind: 'worktree', name: 'Shop', path: 'C:/work/shop', branch: 'main', hostId: 'local' }
const FIX = { id: 'w-fix', kind: 'worktree', name: 'Fix', path: 'C:/work/fix', branch: 'fix', hostId: 'local' }
const REMOTE = { id: 'w-remote', kind: 'folder', name: 'Remote', path: '/srv/shop', branch: null, hostId: 'ssh:build-01' }

/** `values`: the settings of the project worked on; `orcaSettings`: what Orca's own settings hold, never read. */
function hostFor(focused: string | null, values: Partial<ProjectValues> = {}, storage: Record<string, string> = {}, orcaSettings: Record<string, string> = {}) {
  return mockHost({
    capabilities: CAPABILITIES,
    settings: orcaSettings,
    storage: { ...seededSettings(values), ...storage },
    results: {
      'workspace.list': { workspaces: [SHOP, FIX, REMOTE], truncated: false },
      'workspace.readContext': focused ? { workspaceId: focused, branch: 'main', displayName: focused, terminals: [] } : null
    }
  })
}

type Timer = { run: () => void; ms: number; cleared: boolean }

async function settle(): Promise<void> {
  for (let i = 0; i < 30; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** `scope`: where each target's settings are kept (a project switch); by default, all in the test's project. */
async function mount(host: MockHost, roots: Record<string, CheckoutFiles>, extra: Partial<EngineDeps> = {}, scope?: (target: ScopeTarget) => string | null | undefined) {
  const timers: Timer[] = []
  const watched: { root: string; onChange: (path: string) => void; onError: () => void; disposed: boolean }[] = []
  const piece = createEnginePiece({
    files: (root) => roots[root] ?? new MemoryFiles(),
    watch: (root, onChange, onError) => {
      const watcher = { root, onChange, onError, disposed: false }
      watched.push(watcher)
      return { dispose: () => void (watcher.disposed = true) }
    },
    git: () => new FakeRef({}, {}),
    exists: async () => true,
    dw: async () => (module) => (module.startsWith('dw/') ? module.replace(/\//g, '.') : null),
    setTimer: (run, ms) => {
      const timer = { run, ms, cleared: false }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => void ((timer as Timer).cleared = true),
    ...extra
  })
  let api: OrcaWorkerApi | null = null
  let settingsOf: CoreSettings | null = null
  let disposable: { dispose(): void | Promise<void> } | void = undefined
  const worker = throughOrca(await mountWorker(
    {
      default: async (orca: OrcaWorkerApi) => {
        api = orca
        const settings = scope ? storedSettings(orca.storage, scope) : storedSettings(orca.storage)
        settingsOf = settings
        const workspaces = createWorkspaces(orca.host, createStore(orca.storage, 'core'))
        const ctx: PieceContext = { orca: bridgedOrca(orca), b2c: { mask: async (text: string) => text } as unknown as B2c, settings, store: createStore(orca.storage, 'engine'), workspaces, t: translator(() => 'en'), log: (message) => orca.log(message) }
        disposable = await piece.activate(ctx)
      },
      deactivate: () => disposable?.dispose()
    },
    { host }
  ))
  const status = () => worker.request('engine.index.status', {}) as Promise<EngineIndexStatus>
  /** Asks until the build ended. */
  const ready = async (): Promise<EngineIndexStatus> => {
    for (let i = 0; i < 2000; i++) {
      const answer = await status()
      if (answer.state !== 'building') return answer
      await settle()
    }
    throw new Error('the build never ended')
  }
  const fire = (ms: number) => {
    for (const timer of timers.filter((t) => t.ms === ms && !t.cleared)) {
      timer.cleared = true
      timer.run()
    }
  }
  return { worker, status, ready, watched, timers, fire, orca: () => api as unknown as OrcaWorkerApi, settings: () => settingsOf as CoreSettings, dispose: () => disposable?.dispose() }
}

test('engine.index.status answers at once while the first build runs, then with the index of the focused workspace', async () => {
  const files = fixtureFiles()
  const host = hostFor('w-shop')
  const { status, ready, watched, timers } = await mount(host, { 'C:/work/shop': files })
  // The worker waits before its first build, so it never slows the start.
  assert.ok(timers.some((timer) => timer.ms === START_DELAY_MS))
  const first = await status()
  assert.equal(first.workspaceId, 'w-shop')
  assert.equal(first.state, 'building')
  assert.equal(first.index, null)
  const answer = await ready()
  assert.equal(answer.state, 'ready')
  assert.equal(answer.watching, true)
  assert.deepEqual(watched.map((w) => w.root), ['C:/work/shop'])
  assert.ok(answer.index)
  assert.deepEqual(
    answer.index.storefronts.map((s) => [s.id, s.source]),
    [
      ['GardenOutlet', 'site-archive'],
      ['GardenShop', 'site-archive']
    ]
  )
  assert.equal(answer.index.counts.requiresUnresolved, 1)
  assert.ok(answer.index.builtAt !== null && answer.index.buildMs !== null)
  assert.deepEqual(
    answer.index.cartridges.map((c) => c.name),
    ['app_garden_base', 'app_garden_core', 'app_garden_outlet', 'modules']
  )
})

test('the uploading workspace is indexed over the focused one; switching keeps the old index for later', async () => {
  const shop = fixtureFiles()
  const fix = fixtureFiles()
  fix.delete('cartridges/app_garden_outlet')
  const host = hostFor('w-shop', {}, { 'core.uploading': 'w-fix' })
  const { ready, watched, orca } = await mount(host, { 'C:/work/shop': shop, 'C:/work/fix': fix })
  const answer = await ready()
  assert.equal(answer.workspaceId, 'w-fix')
  assert.equal(answer.index?.cartridges.length, 3)
  assert.deepEqual(watched.map((w) => w.root), ['C:/work/fix'])
  // Nothing uploads any more: the focused workspace is indexed, and the other one's watcher stops.
  await orca().storage.delete('core.uploading')
  const focused = await ready()
  assert.equal(focused.workspaceId, 'w-shop')
  assert.equal(focused.index?.cartridges.length, 4)
  assert.ok(watched[0].disposed)
  // Back to the first: its index was kept, and walking it again reads no file whose time is the same.
  const reads = new Map(fix.reads)
  await orca().storage.set('core.uploading', 'w-fix')
  const back = await ready()
  assert.equal(back.workspaceId, 'w-fix')
  assert.deepEqual(fix.reads, reads)
  assert.deepEqual(watched.map((w) => w.root), ['C:/work/fix', 'C:/work/shop', 'C:/work/fix'])
})

test('a changed file reported by the watcher is taken in after the debounce; a ref change reads the ref again', async () => {
  const files = fixtureFiles()
  const { ready, watched, fire, timers } = await mount(hostFor('w-shop'), { 'C:/work/shop': files })
  const before = await ready()
  assert.equal(before.index?.updatedAt, null)
  const watcher = watched[0]
  files.set('cartridges/app_garden_outlet/cartridge/scripts/helpers/cartHelper.js', 'module.exports = {};', 5)
  watcher.onChange('cartridges/app_garden_outlet/cartridge/scripts/helpers/cartHelper.js')
  watcher.onChange('node_modules/x/y.js')
  assert.ok(timers.some((timer) => timer.ms === DEBOUNCE_MS && !timer.cleared))
  fire(DEBOUNCE_MS)
  await settle()
  const after = await ready()
  assert.equal(after.index?.counts.requiresUnresolved, 0)
  assert.ok(after.index?.updatedAt !== null)
  watcher.onChange('.git/refs/heads/main')
  fire(DEBOUNCE_MS)
  await settle()
  assert.equal((await ready()).state, 'ready')
})

test('Orca’s own settings are never read: a value an earlier version stored there changes nothing, and changing it rebuilds nothing', async () => {
  // A rebuild of the paths asks git about the ref: no call to it means no rebuild.
  const ref = new FakeRef({}, {})
  const stored = { cartridgePath: 'app_garden_core:app_garden_base', metadataRef: 'origin/stale' }
  const { ready, orca } = await mount(hostFor('w-shop', {}, {}, stored), { 'C:/work/shop': fixtureFiles() }, { git: () => ref })
  const first = await ready()
  assert.equal(first.index?.pathSource, 'site-archive')
  assert.deepEqual(first.index?.storefronts.map((s) => s.id), ['GardenOutlet', 'GardenShop'])
  const before = ref.calls.length
  await orca().settings.set('cartridgePath', 'app_garden_outlet')
  await orca().settings.set('metadataRef', 'origin/other')
  await settle()
  const answer = await ready()
  assert.deepEqual(ref.calls.slice(before), [], 'nothing was rebuilt')
  assert.equal(answer.index?.pathSource, 'site-archive')
  assert.deepEqual(answer.index?.storefronts.map((s) => s.id), ['GardenOutlet', 'GardenShop'])
})

test('the git ref setting is read when the checkout has no site archive, and its failure is a code', async () => {
  const files = fixtureFiles()
  files.delete('sites')
  const failing: RefReader = new FakeRef({}, {}, new GitError('git_not_found'))
  const { ready } = await mount(hostFor('w-shop', { metadataRef: 'origin/main' }), { 'C:/work/shop': files }, { git: () => failing })
  const answer = await ready()
  assert.equal(answer.index?.pathSource, 'none')
  assert.equal(answer.index?.gitError, 'git_not_found')
})

test('no workspace, or one on another host, is not indexed', async () => {
  const none = await mount(hostFor(null), {})
  assert.deepEqual(await none.status(), { workspaceId: null, state: 'none', error: null, watching: false, index: null })
  const remote = await mount(hostFor('w-remote'), {})
  assert.equal((await remote.status()).state, 'none')
  assert.deepEqual(remote.watched, [])
})

test('a watcher that stops on its own is replaced at once, and dispose stops everything', async () => {
  const { ready, watched, dispose } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() })
  await ready()
  watched[0].onError()
  await settle()
  assert.equal(watched.length, 2)
  assert.equal((await ready()).watching, true)
  await dispose()
  assert.ok(watched[1].disposed)
})

test('dispose kills the git the engine started and resolves once it exited: none is left in the workspace’s folder', async () => {
  // A git that answers nothing until it is killed, as one held by a busy repository.
  const children: (EventEmitter & GitChild & { killed: boolean; exited: boolean; cwd: string })[] = []
  const reader = (root: string) =>
    createGitReader(root, {
      platform: 'linux',
      env: { PATH: '/usr/bin' },
      isFile: async (path) => path === '/usr/bin/git',
      spawn: (_file, _args, options) => {
        const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), killed: false, exited: false, cwd: options.cwd }) as unknown as EventEmitter & GitChild & { killed: boolean; exited: boolean; cwd: string }
        child.kill = () => {
          child.killed = true
          // The process exits a moment after it is killed.
          setTimeout(() => {
            child.exited = true
            child.emit('close', null)
          }, 20)
          return true
        }
        children.push(child)
        return child
      }
    })
  // A checkout with no site archive reads its paths from the ref: git is asked whether it names a commit.
  const files = fixtureFiles()
  files.delete('sites')
  const { status, dispose } = await mount(hostFor('w-shop', { metadataRef: 'origin/main' }), { 'C:/work/shop': files }, { git: reader })
  for (let i = 0; i < 2000 && children.length === 0; i++) {
    await status()
    await settle()
  }
  assert.equal(children.length, 1, 'a git runs in the workspace')
  assert.equal(children[0].cwd, 'C:/work/shop')
  await dispose()
  assert.ok(children[0].killed, 'killed on dispose')
  assert.ok(children[0].exited, 'and its exit waited for: no git is left running in the folder')
})

test('a folder that is gone says so, is looked for on each request and every FOLDER_RETRY_MS, and is indexed again once back', async () => {
  let there = true
  const files = fixtureFiles()
  const { ready, status, watched, timers, fire, dispose } = await mount(hostFor('w-shop'), { 'C:/work/shop': files }, { exists: async () => there })
  assert.equal((await ready()).index?.cartridges.length, 4)
  const looks = () => timers.filter((timer) => timer.ms === FOLDER_RETRY_MS && !timer.cleared).length

  // Removed while watched: the watcher stops, and a status request finds the folder gone.
  there = false
  watched[0].onError()
  await settle()
  const gone = await status()
  assert.deepEqual([gone.state, gone.error, gone.watching], ['failed', 'folder_missing', false])
  assert.equal(looks(), 1, 'looked for again later')
  // A request while it is still gone changes nothing, and builds nothing over the empty folder.
  assert.deepEqual([(await status()).state, (await status()).error], ['failed', 'folder_missing'])
  assert.equal(watched.length, 1)

  // Back, with a cartridge less: the next request watches and indexes it again.
  files.delete('cartridges/app_garden_outlet')
  there = true
  const back = await ready()
  assert.deepEqual([back.state, back.error, back.watching], ['ready', null, true])
  assert.deepEqual(back.index?.cartridges.map((c) => c.name), ['app_garden_base', 'app_garden_core', 'modules'])
  assert.equal(looks(), 0, 'no more looking once it is back')

  // Gone again, then back with no request at all: the timer finds it.
  there = false
  watched.at(-1)?.onError()
  await settle()
  assert.equal((await status()).error, 'folder_missing')
  there = true
  fire(FOLDER_RETRY_MS)
  await settle()
  const found = await ready()
  assert.deepEqual([found.state, found.error, found.watching], ['ready', null, true])

  // A folder that never comes back is looked for FOLDER_RETRIES times on the timer, then only on a request.
  there = false
  watched.at(-1)?.onError()
  await settle()
  for (let i = 0; i < FOLDER_RETRIES + 5; i++) {
    fire(FOLDER_RETRY_MS)
    await settle()
  }
  assert.equal(looks(), 0, 'the timer stops')
  assert.equal(timers.filter((timer) => timer.ms === FOLDER_RETRY_MS).length, 2 + FOLDER_RETRIES)
  there = true
  assert.equal((await ready()).state, 'ready', 'a request still finds it')
  await dispose()
})

test('a folder gone before its first build is never built over, not even when the problems are asked again', async () => {
  let there = false
  const { worker, status, ready, watched, dispose } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { exists: async () => there })
  const gone = await status()
  assert.deepEqual([gone.state, gone.error, gone.watching, gone.index], ['failed', 'folder_missing', false, null])
  await worker.request('engine.problems.refresh', {} as never)
  await settle()
  const still = await status()
  assert.deepEqual([still.state, still.error, still.index], ['failed', 'folder_missing', null], 'no build ran')
  assert.equal(watched.length, 0)
  there = true
  assert.equal((await ready()).index?.cartridges.length, 4)
  await dispose()
})

test('while the folder is gone, git is never asked about the ref; a setting changed meanwhile is applied once it is back', async () => {
  let there = true
  const files = fixtureFiles()
  files.delete('sites')
  const commit = 'a'.repeat(40)
  const other = 'b'.repeat(40)
  const ref = new FakeRef(
    { 'origin/main': commit, 'origin/other': other },
    {
      [commit]: { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_base</custom-cartridges></site>' },
      [other]: { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_core:app_garden_base</custom-cartridges></site>' }
    }
  )
  const { ready, status, watched, fire, settings, dispose } = await mount(hostFor('w-shop', { metadataRef: 'origin/main' }), { 'C:/work/shop': files }, { git: () => ref, exists: async () => there })
  assert.equal((await ready()).index?.pathSource, 'git-ref')
  there = false
  watched[0].onError()
  await settle()
  assert.equal((await status()).error, 'folder_missing')
  const before = ref.calls.length
  fire(REF_CHECK_MS)
  await settings().set('metadataRef', 'origin/other')
  await settle()
  assert.deepEqual(ref.calls.slice(before), [], 'neither the ref timer nor the setting asked git')
  assert.equal((await status()).error, 'folder_missing')
  there = true
  const back = await ready()
  assert.deepEqual([back.state, back.index?.pathSource, back.index?.storefronts.map((s) => s.cartridges)], ['ready', 'git-ref', [['app_garden_core', 'app_garden_base']]])
  await dispose()
})

test('on the real disk: a folder removed and put back while status is asked is watched and indexed again', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'sfcc-tools-engine-'))
  const root = join(parent, 'shop')
  const fixture = new URL('./fixtures/checkout/', import.meta.url)
  cpSync(fixture, root, { recursive: true })
  const workspace = { id: 'w-disk', kind: 'folder', name: 'Disk', path: root, branch: null, hostId: 'local' }
  const host = mockHost({
    capabilities: CAPABILITIES,
    results: {
      'workspace.list': { workspaces: [workspace], truncated: false },
      'workspace.readContext': { workspaceId: 'w-disk', branch: '', displayName: 'Disk', terminals: [] }
    }
  })
  const { ready, status, dispose } = await mount(host, {}, { files: diskFiles, watch: watchCheckout, exists: undefined })
  try {
    assert.equal((await ready()).index?.cartridges.length, 4)
    rmSync(root, { recursive: true, force: true })
    // Asked while it is gone: said so, never built over the empty folder.
    const gone = await status()
    assert.deepEqual([gone.state, gone.error, gone.watching], ['failed', 'folder_missing', false])
    cpSync(fixture, root, { recursive: true })
    rmSync(join(root, 'cartridges', 'app_garden_outlet'), { recursive: true, force: true })
    const back = await ready()
    assert.deepEqual([back.state, back.error, back.watching], ['ready', null, true])
    assert.deepEqual(back.index?.cartridges.map((c) => c.name), ['app_garden_base', 'app_garden_core', 'modules'])
  } finally {
    await dispose()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('the committed dw.* index answers a class and a package, as require(“dw/…”) may name either', async () => {
  const lookup = await loadDw()
  assert.ok(lookup)
  assert.equal(lookup('dw/catalog/ProductMgr'), 'dw.catalog.ProductMgr')
  assert.equal(lookup('dw/system'), 'dw.system')
  assert.equal(lookup('dw/nothing/Here'), null)
})

test('the watcher’s changes are debounced: each change restarts the wait, and MAX_WAIT_MS bounds it', async () => {
  let clock = 0
  const files = fixtureFiles()
  const { ready, watched, timers } = await mount(hostFor('w-shop'), { 'C:/work/shop': files }, { now: () => clock })
  await ready()
  const live = () => timers.filter((timer) => !timer.cleared && timer.ms !== REF_CHECK_MS && timer.ms !== START_DELAY_MS)
  const watcher = watched[0]
  watcher.onChange('cartridges/app_garden_base/cartridge/scripts/a.js')
  assert.deepEqual(live().map((timer) => timer.ms), [DEBOUNCE_MS])
  clock = 200
  watcher.onChange('cartridges/app_garden_base/cartridge/scripts/b.js')
  // The first wait was cancelled, a new full one started.
  assert.deepEqual(live().map((timer) => timer.ms), [DEBOUNCE_MS])
  // Changes keep coming: the wait shrinks so the batch is taken in MAX_WAIT_MS after its first change.
  clock = MAX_WAIT_MS - 100
  watcher.onChange('cartridges/app_garden_base/cartridge/scripts/c.js')
  assert.deepEqual(live().map((timer) => timer.ms), [100])
  clock = MAX_WAIT_MS + 50
  watcher.onChange('cartridges/app_garden_base/cartridge/scripts/d.js')
  assert.deepEqual(live().map((timer) => timer.ms), [0])
})

test('a timer asks every REF_CHECK_MS whether the ref moved: a worktree’s refs are not in the folder watched', async () => {
  const files = fixtureFiles()
  files.delete('sites')
  const commit = 'a'.repeat(40)
  const ref = new FakeRef({ 'origin/main': commit }, { [commit]: { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_base</custom-cartridges></site>' } })
  const { ready, fire } = await mount(hostFor('w-shop', { metadataRef: 'origin/main' }), { 'C:/work/shop': files }, { git: () => ref })
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.cartridges), [['app_garden_base']])
  const before = ref.calls.length
  fire(REF_CHECK_MS)
  await settle()
  assert.deepEqual(ref.calls.slice(before), ['commit origin/main'])
  const moved = 'b'.repeat(40)
  ref.commits['origin/main'] = moved
  ref.trees[moved] = { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_core:app_garden_base</custom-cartridges></site>' }
  fire(REF_CHECK_MS)
  await settle()
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.cartridges), [['app_garden_core', 'app_garden_base']])
})

// ---------------------------------------------------------------------------------------------
// The queries (phase 6.4)

const SCRIPT = 'cartridges/app_garden_base/cartridge/scripts/helpers/garden.js'
const MEMBERS = "var collections = require('*/cartridge/scripts/util/collections');\ncollections."

/** A docs page of b2c for an invented class, with a host the fake masker hides. */
function docsPage(id: string): unknown {
  const content = ['# Class ProductMgr', '', 'Reads the products of example-host.example.com.', '', '## Method Details', '', '### getProduct(String)', '', 'Returns the product of example-host.example.com.'].join('\n')
  return { entry: { id }, content }
}

function fakeDocs(answer: (id: string) => unknown = docsPage) {
  const calls: string[][] = []
  const b2c = {
    async run(args: readonly string[]) {
      calls.push([...args])
      const json = answer(args[2])
      if (json instanceof Error) throw json
      return { stdout: '', stderr: '', json }
    },
    async mask(text: string) {
      return text.replace(/example-host\.example\.com/g, '***')
    }
  }
  return { calls, describer: () => createDescriber(b2c as unknown as B2c) }
}

test('engine.complete and engine.hover answer on the editor’s text with the index of the workspace named, in positions of that text', async () => {
  const docs = fakeDocs()
  const { worker, ready } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw(), describer: docs.describer })
  await ready()
  const complete = (input: Record<string, unknown>) => worker.request('engine.complete', input as never) as Promise<EngineCompletion>
  const hover = (input: Record<string, unknown>) => worker.request('engine.hover', input as never) as Promise<EngineHover>
  // A text the disk does not have yet: the editor's.
  const members = await complete({ workspaceId: 'w-shop', path: SCRIPT, text: MEMBERS, offset: MEMBERS.length })
  assert.deepEqual([members.index, members.error], ['ready', null])
  assert.deepEqual(members.completion.items.map((item) => item.label), ['first', 'map'])
  assert.deepEqual(members.completion.range, { start: MEMBERS.length, end: MEMBERS.length })
  // A completion item's id, then a place, hovered.
  const item = await hover({ workspaceId: 'w-shop', path: SCRIPT, text: MEMBERS, offset: MEMBERS.length, id: members.completion.items[0].id })
  assert.equal(item.hover?.kind, 'module-member')
  assert.equal(item.hover?.range, null)
  const text = MEMBERS + 'first(list);'
  const at = await hover({ workspaceId: 'w-shop', path: SCRIPT, text, offset: text.indexOf('first') + 2 })
  assert.deepEqual(at.hover?.range, { start: text.indexOf('first'), end: text.indexOf('first') + 5 })
  assert.deepEqual([at.hover?.description, at.hover?.descriptionError], [null, null])
  // Backslashes and `./` are read as the same path.
  const windows = await complete({ workspaceId: 'w-shop', path: `./${SCRIPT.replace(/\//g, '\\')}`, text: MEMBERS, offset: MEMBERS.length })
  assert.deepEqual(windows.completion.items.map((each) => each.label), ['first', 'map'])
  // Another workspace is not the one indexed: what needs no checkout still answers.
  const other = await complete({ workspaceId: 'w-fix', path: SCRIPT, text: MEMBERS, offset: MEMBERS.length })
  assert.deepEqual([other.index, other.completion.items], ['none', []])
  const tags = await complete({ workspaceId: 'w-fix', path: 'c/x.isml', text: '<isif', offset: 5 })
  assert.deepEqual(tags.completion.items.map((each) => each.label), ['isif'])
  assert.equal(docs.calls.length, 0)
})

test('engine.hover reads a dw description through b2c docs read, masked, once per page, and waits at most DESCRIBE_WAIT_MS', async () => {
  const docs = fakeDocs()
  const { worker, ready } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw(), describer: docs.describer })
  await ready()
  const text = "var ProductMgr = require('dw/catalog/ProductMgr');\nProductMgr.getProduct(pid);"
  const query = { workspaceId: 'w-shop', path: SCRIPT, text, offset: text.indexOf('getProduct') + 1 }
  const member = (await worker.request('engine.hover', query)) as EngineHover
  assert.equal(member.hover?.kind, 'dw-member')
  assert.equal(member.hover?.description, 'Returns the product of ***.')
  assert.equal(member.hover?.descriptionError, null)
  const cls = (await worker.request('engine.hover', { ...query, offset: text.indexOf('ProductMgr.') + 1 })) as EngineHover
  assert.deepEqual([cls.hover?.kind, cls.hover?.description], ['dw-class', 'Reads the products of ***.'])
  // One page read for both: kept in memory, never stored.
  assert.deepEqual(docs.calls, [['docs', 'read', 'dw.catalog.ProductMgr', '--workspace', 'all']])
  // A failure is a code; the hover is there without its description.
  const failing = fakeDocs(() => Object.assign(new Error('no b2c'), { code: 'b2c_not_found' }))
  const second = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw(), describer: failing.describer })
  await second.ready()
  const failed = (await second.worker.request('engine.hover', query)) as EngineHover
  assert.deepEqual([failed.hover?.kind, failed.hover?.description, failed.hover?.descriptionError], ['dw-member', null, 'b2c_not_found'])
  // A page that does not come in time: answered without it after DESCRIBE_WAIT_MS.
  const slow: Describer = { describe: () => new Promise<string | null>(() => undefined) }
  const third = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw(), describer: () => slow })
  await third.ready()
  const pending = third.worker.request('engine.hover', query) as Promise<EngineHover>
  await settle()
  third.fire(DESCRIBE_WAIT_MS)
  const late = await pending
  assert.deepEqual([late.hover?.kind, late.hover?.description, late.hover?.descriptionError], ['dw-member', null, 'timeout'])
})

test('engine.hover with describe cached answers at once: pending with the read started, then the description read; wait is the default', async () => {
  // A page read once and kept, as the real describer does, answered when the test releases it.
  let release: (text: string) => void = () => {}
  const reads: string[] = []
  const pages = new Map<string, Promise<string | null>>()
  const gated: Describer = {
    describe: (classId, member) => {
      const key = `${classId}#${member ?? ''}`
      reads.push(key)
      let page = pages.get(key)
      if (!page) {
        page = new Promise<string | null>((resolve) => (release = resolve))
        pages.set(key, page)
      }
      return page
    }
  }
  const { worker, ready, timers } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw(), describer: () => gated })
  await ready()
  const text = "var ProductMgr = require('dw/catalog/ProductMgr');\nProductMgr.getProduct(pid);"
  const query = { workspaceId: 'w-shop', path: SCRIPT, text, offset: text.indexOf('getProduct') + 1 }
  // Nothing read yet: answered at once, with no timer waited on, and the read started.
  const waiting = timers.filter((timer) => timer.ms === DESCRIBE_WAIT_MS).length
  const first = (await worker.request('engine.hover', { ...query, describe: 'cached' })) as EngineHover
  assert.deepEqual([first.hover?.kind, first.hover?.description, first.hover?.descriptionError], ['dw-member', null, 'pending'])
  assert.equal(timers.filter((timer) => timer.ms === DESCRIBE_WAIT_MS).length, waiting)
  assert.deepEqual(reads, ['dw.catalog.ProductMgr#getProduct(String)'])
  release('Returns the product.')
  await settle()
  const second = (await worker.request('engine.hover', { ...query, describe: 'cached' })) as EngineHover
  assert.deepEqual([second.hover?.description, second.hover?.descriptionError], ['Returns the product.', null])
  // The default, and `wait`, answer as before: the description waited for.
  const plain = (await worker.request('engine.hover', query)) as EngineHover
  const waited = (await worker.request('engine.hover', { ...query, describe: 'wait' })) as EngineHover
  assert.deepEqual([plain.hover?.description, waited.hover?.description], ['Returns the product.', 'Returns the product.'])
  assert.equal(reads.length, 3, 'a cached answer read nothing more; each wait asked the describer, which keeps the page')
  // Not a dw.* hover: nothing to describe, whatever is asked.
  const local = "function price() {}\nprice();"
  const other = (await worker.request('engine.hover', { workspaceId: 'w-shop', path: SCRIPT, text: local, offset: local.lastIndexOf('price') + 1, describe: 'cached' })) as EngineHover
  assert.equal(other.hover?.descriptionError ?? null, null)
})

test('a dw description that fails is read once per editor hover: the cached answer and its wait share the failure; the panel’s hover alone reads as before', async () => {
  const failing = fakeDocs(() => Object.assign(new Error('no b2c'), { code: 'b2c_not_found' }))
  let clock = 1_000
  const { worker, ready } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw(), describer: failing.describer, now: () => clock })
  await ready()
  const text = "var ProductMgr = require('dw/catalog/ProductMgr');\nProductMgr.getProduct(pid);"
  const query = { workspaceId: 'w-shop', path: SCRIPT, text, offset: text.indexOf('getProduct') + 1 }
  // The editor: cached (the read starts and fails), then wait.
  const first = (await worker.request('engine.hover', { ...query, describe: 'cached' })) as EngineHover
  assert.equal(first.hover?.descriptionError, 'pending')
  await settle()
  const then = (await worker.request('engine.hover', { ...query, describe: 'wait' })) as EngineHover
  assert.deepEqual([then.hover?.description, then.hover?.descriptionError], [null, 'b2c_not_found'])
  assert.equal(failing.calls.length, 1, 'one b2c read for the hover')
  // The next cached hover soon after says the failure at once, with no new read.
  const again = (await worker.request('engine.hover', { ...query, describe: 'cached' })) as EngineHover
  assert.equal(again.hover?.descriptionError, 'b2c_not_found')
  assert.equal(failing.calls.length, 1)
  // Later the failure is forgotten: b2c may have been installed meanwhile.
  clock += 60_000
  const later = (await worker.request('engine.hover', { ...query, describe: 'cached' })) as EngineHover
  assert.equal(later.hover?.descriptionError, 'pending')
  await settle()
  assert.equal(failing.calls.length, 2)
  // The panel's hover, with no editor asking: every hover reads, as before.
  const panelDocs = fakeDocs(() => Object.assign(new Error('no b2c'), { code: 'b2c_not_found' }))
  const panel = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw(), describer: panelDocs.describer })
  await panel.ready()
  for (let i = 0; i < 2; i++) {
    const answer = (await panel.worker.request('engine.hover', query)) as EngineHover
    assert.equal(answer.hover?.descriptionError, 'b2c_not_found')
  }
  assert.equal(panelDocs.calls.length, 2)
})

test('a query is bounded and checked: at most 200 items; a path that leaves the workspace or an offset outside the text answers nothing', async () => {
  const { worker, ready } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw() })
  await ready()
  const complete = (input: Record<string, unknown>) => worker.request('engine.complete', input as never) as Promise<EngineCompletion>
  const many = "require('dw/')"
  const bounded = await complete({ workspaceId: 'w-shop', path: SCRIPT, text: many, offset: many.length - 2 })
  assert.equal(bounded.completion.items.length, MAX_COMPLETION_ITEMS)
  assert.equal(bounded.completion.truncated, true)
  const cases: [Record<string, unknown>, string][] = [
    [{ workspaceId: 'w-shop', path: '../outside.js', text: 'a.', offset: 2 }, 'file_invalid'],
    [{ workspaceId: 'w-shop', path: 'C:/work/shop/a.js', text: 'a.', offset: 2 }, 'file_invalid'],
    [{ workspaceId: 'w-shop', path: '', text: 'a.', offset: 2 }, 'file_invalid'],
    [{ path: SCRIPT, text: 'a.', offset: 2 }, 'file_invalid'],
    [{ workspaceId: 'w-shop', path: SCRIPT, text: 'a.', offset: 3 }, 'offset_invalid'],
    [{ workspaceId: 'w-shop', path: SCRIPT, text: 'a.', offset: -1 }, 'offset_invalid'],
    [{ workspaceId: 'w-shop', path: SCRIPT, text: 'a.', offset: 1.5 }, 'offset_invalid'],
    [{ workspaceId: 'w-shop', path: SCRIPT, text: 'x'.repeat(2_000_001), offset: 0 }, 'text_too_large']
  ]
  for (const [input, error] of cases) {
    const answer = await complete(input)
    assert.equal(answer.error, error, JSON.stringify(input).slice(0, 80))
    assert.deepEqual(answer.completion.items, [])
    const hovered = (await worker.request('engine.hover', input as never)) as EngineHover
    assert.deepEqual([hovered.error, hovered.hover], [error, null])
  }
  // A file the engine does not read: nothing, and no error.
  const other = await complete({ workspaceId: 'w-shop', path: 'README.md', text: 'a.b', offset: 2 })
  assert.deepEqual([other.error, other.completion.items], [null, []])
})

test('engine.definition, engine.references and engine.signature answer on the editor’s text, checked like the others', async () => {
  const { worker, ready } = await mount(hostFor('w-shop'), { 'C:/work/shop': fixtureFiles() }, { api: async () => committedDw() })
  await ready()
  const text = "var priceHelper = require('*/cartridge/scripts/helpers/priceHelper');\npriceHelper.price(product);"
  const query = { workspaceId: 'w-shop', path: SCRIPT, text, offset: text.indexOf('price(') + 2 }
  const found = (await worker.request('engine.definition', query)) as EngineDefinition
  assert.deepEqual([found.index, found.error, found.definition?.kind], ['ready', null, 'member'])
  assert.deepEqual(found.definition?.range, { start: text.indexOf('price('), end: text.indexOf('price(') + 5 })
  assert.deepEqual(found.definition?.targets.map((each) => [each.path, each.line, each.storefronts]), [['cartridges/app_garden_core/cartridge/scripts/helpers/priceHelper.js', 11, ['GardenOutlet', 'GardenShop']]])
  const used = (await worker.request('engine.references', query)) as EngineReferences
  assert.deepEqual(used.references?.references.filter((each) => each.kind === 'use').map((each) => each.path), [SCRIPT, 'cartridges/app_garden_base/cartridge/controllers/Product.js'])
  const help = (await worker.request('engine.signature', { ...query, offset: text.indexOf('product);') })) as EngineSignature
  assert.deepEqual([help.signature?.signatures.map((each) => each.label), help.signature?.activeParameter], [['price(product)'], 0])
  // Another workspace: an empty index, nothing of the checkout.
  const other = (await worker.request('engine.definition', { ...query, workspaceId: 'w-fix' })) as EngineDefinition
  assert.deepEqual([other.index, other.definition], ['none', null])
  // Checked like the others.
  for (const name of ['engine.definition', 'engine.references', 'engine.signature'] as const) {
    const bad = (await worker.request(name, { ...query, path: '../outside.js' } as never)) as { error: string | null }
    assert.equal(bad.error, 'file_invalid', name)
    const far = (await worker.request(name, { ...query, offset: text.length + 1 } as never)) as { error: string | null }
    assert.equal(far.error, 'offset_invalid', name)
  }
})

test('on the real disk: a folder removed and made again at once, before the watcher could see it gone, is indexed again', async () => {
  // Only Windows reports the removed folder itself; elsewhere a status request finds it changed.
  if (process.platform !== 'win32') return
  const parent = mkdtempSync(join(tmpdir(), 'sfcc-tools-engine-'))
  const root = join(parent, 'shop')
  const fixture = new URL('./fixtures/checkout/', import.meta.url)
  cpSync(fixture, root, { recursive: true })
  const workspace = { id: 'w-disk', kind: 'folder', name: 'Disk', path: root, branch: null, hostId: 'local' }
  const host = mockHost({
    capabilities: CAPABILITIES,
    results: {
      'workspace.list': { workspaces: [workspace], truncated: false },
      'workspace.readContext': { workspaceId: 'w-disk', branch: '', displayName: 'Disk', terminals: [] }
    }
  })
  const { ready, dispose } = await mount(host, {}, { files: diskFiles, watch: watchCheckout, exists: undefined })
  try {
    assert.equal((await ready()).index?.cartridges.length, 4)
    // Within one turn of the event loop: removed, and made again with a cartridge less.
    rmSync(root, { recursive: true, force: true })
    cpSync(fixture, root, { recursive: true })
    rmSync(join(root, 'cartridges', 'app_garden_outlet'), { recursive: true, force: true })
    const end = Date.now() + 10_000
    let answer = await ready()
    while (answer.index?.cartridges.length !== 3 && Date.now() < end) {
      await new Promise((resolve) => setTimeout(resolve, 50))
      answer = await ready()
    }
    assert.deepEqual([answer.state, answer.error, answer.watching, answer.index?.cartridges.length], ['ready', null, true, 3])
  } finally {
    await dispose()
    rmSync(parent, { recursive: true, force: true })
  }
})

test('metadataRef: the ref set while it is read, none while the switch is off', () => {
  assert.equal(settingsOf({ readMetadataRef: true, metadataRef: 'origin/data/metadata' }).metadataRef, 'origin/data/metadata', 'the default')
  assert.equal(settingsOf({ readMetadataRef: true, metadataRef: 'origin/main' }).metadataRef, 'origin/main', 'a value set wins')
  assert.equal(settingsOf({ readMetadataRef: false, metadataRef: 'origin/main' }).metadataRef, '', 'off: none, the ref kept for when it is on again')
})

test('the metadata ref switched off empties the storefronts the ref gave; on again, they come back', async () => {
  const files = fixtureFiles()
  files.delete('sites')
  const commit = 'c'.repeat(40)
  const ref = new FakeRef(
    { 'origin/data/metadata': commit },
    { [commit]: { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_base</custom-cartridges></site>' } }
  )
  const { ready, settings, dispose } = await mount(hostFor('w-shop'), { 'C:/work/shop': files }, { git: () => ref })
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.id), ['Shop'])
  await settings().set('readMetadataRef', false)
  await settle()
  const off = await ready()
  assert.deepEqual([off.index?.pathSource, off.index?.storefronts.length], ['none', 0])
  await settings().set('readMetadataRef', true)
  await settle()
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.id), ['Shop'])
  await dispose()
})

test('review fault 4: moving to a project with another ref leaves the outgoing index as it is; each index keeps its own project’s ref', async () => {
  const commit = 'a'.repeat(40)
  const other = 'b'.repeat(40)
  const ref = new FakeRef(
    { 'origin/main': commit, 'origin/other': other },
    {
      [commit]: { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_base</custom-cartridges></site>' },
      [other]: { 'sites/x/sites/Fix/site.xml': '<site site-id="Fix"><custom-cartridges>app_garden_core:app_garden_base</custom-cartridges></site>' }
    }
  )
  const shopFiles = fixtureFiles()
  shopFiles.delete('sites')
  const fixFiles = fixtureFiles()
  fixFiles.delete('sites')
  // The shop's project reads `origin/main`, the fix's `origin/other`.
  const projectOf: Record<string, string> = { 'w-shop': 'project:shop', 'w-fix': 'project:fix' }
  let worked = 'w-shop'
  const scope = (target: ScopeTarget) => projectOf[target.workspaceId ?? worked] ?? null
  const host = hostFor('w-shop', {}, { 'core.settings': { 'project:shop': { metadataRef: 'origin/main' }, 'project:fix': { metadataRef: 'origin/other' } } as never })
  const { ready, settings, dispose } = await mount(host, { 'C:/work/shop': shopFiles, 'C:/work/fix': fixFiles }, { git: () => ref }, scope)
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.id), ['Shop'])
  await settings().refresh()
  // The plugin moves to the fix's project: its values are told before the engine changes its target.
  const before = ref.calls.length
  worked = 'w-fix'
  host.respond('workspace.readContext', { workspaceId: 'w-fix', branch: 'fix', displayName: 'w-fix', terminals: [] })
  await settings().refresh()
  await settle()
  assert.deepEqual(ref.calls.slice(before), [], 'the outgoing index was not built again with the fix’s ref')
  const fix = await ready()
  assert.deepEqual([fix.workspaceId, fix.index?.storefronts.map((s) => s.id)], ['w-fix', ['Fix']], 'the fix’s index, with its own ref')
  // Back to the shop: its kept index, with its own ref, configured with nothing new.
  worked = 'w-shop'
  host.respond('workspace.readContext', { workspaceId: 'w-shop', branch: 'main', displayName: 'w-shop', terminals: [] })
  await settings().refresh()
  const back = await ready()
  assert.deepEqual([back.workspaceId, back.index?.storefronts.map((s) => s.id)], ['w-shop', ['Shop']])
  assert.ok(!ref.calls.slice(before).some((call) => call.includes('origin/other') && call.startsWith('commit') && ref.calls.indexOf(call) < before), 'nothing of the fix’s ref asked for the shop')
  await dispose()
})

test('a project switch: the engine reads the ref of the project it indexes, switched off in one and on in the other', async () => {
  const commit = 'a'.repeat(40)
  const ref = new FakeRef({ 'origin/data/metadata': commit }, { [commit]: { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_base</custom-cartridges></site>' } })
  const files = () => {
    const checkout = fixtureFiles()
    checkout.delete('sites')
    return checkout
  }
  const projectOf: Record<string, string> = { 'w-shop': 'project:shop', 'w-fix': 'project:fix' }
  let worked = 'w-shop'
  const host = hostFor('w-shop', {}, { 'core.settings': { 'project:fix': { readMetadataRef: false } } as never })
  const { ready, settings, dispose } = await mount(host, { 'C:/work/shop': files(), 'C:/work/fix': files() }, { git: () => ref }, (target) => projectOf[target.workspaceId ?? worked] ?? null)
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.id), ['Shop'], 'the shop reads the ref')
  worked = 'w-fix'
  host.respond('workspace.readContext', { workspaceId: 'w-fix', branch: 'fix', displayName: 'w-fix', terminals: [] })
  await settings().refresh()
  const fix = await ready()
  assert.deepEqual([fix.workspaceId, fix.index?.pathSource, fix.index?.storefronts.length], ['w-fix', 'none', 0], 'the fix has it switched off')
  // The fix switches it on: only the fix's index is configured again.
  await settings().set('readMetadataRef', true)
  await settle()
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.id), ['Shop'])
  await dispose()
})

test('review round 2: an index built while the project could not be told takes its project’s ref once it is told', async () => {
  const commit = 'a'.repeat(40)
  const ref = new FakeRef({ 'origin/data/metadata': commit }, { [commit]: { 'sites/x/sites/Shop/site.xml': '<site site-id="Shop"><custom-cartridges>app_garden_base</custom-cartridges></site>' } })
  const files = fixtureFiles()
  files.delete('sites')
  // The shop's project has the ref switched off; the worker starts before Orca can say so.
  let known = false
  const host = hostFor('w-shop', {}, { 'core.settings': { 'project:shop': { readMetadataRef: false } } as never })
  const { ready, settings, dispose } = await mount(host, { 'C:/work/shop': files }, { git: () => ref }, () => (known ? 'project:shop' : undefined))
  assert.deepEqual((await ready()).index?.storefronts.map((s) => s.id), ['Shop'], 'built with the default ref meanwhile')
  known = true
  await settings().refresh()
  await settle()
  const told = await ready()
  assert.deepEqual([told.index?.pathSource, told.index?.storefronts.length], ['none', 0], 'its project’s: switched off')
  await dispose()
})
