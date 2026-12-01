// The workspace list over a stand-in host: what is kept of each workspace, and where dw.json is
// looked for.
import { assert, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { createStore } from './store'
import { activeWorkspace, createWorkspaces, FOLDERS_TTL_MS, hiddenProjects, isLocal, KEPT_KEY, listWorkspaces, type WorkspacesOptions } from './workspaces'

type Listed = { id: string; kind: 'worktree' | 'folder'; name: string; path: string; branch: string | null; hostId: string | null }

function workspacesOver(listed: Listed[], focusedId: string | null, uploadingId: string | null = null, options: WorkspacesOptions = {}, data = new Map<string, unknown>()) {
  if (uploadingId) data.set('core.uploading', uploadingId)
  const host = {
    call: async (method: string) => {
      if (method === 'workspace.list') return { workspaces: listed, truncated: false }
      if (method === 'workspace.readContext') return focusedId ? { workspaceId: focusedId, branch: '', displayName: '', terminals: [] } : null
      throw new Error(`unexpected host call: ${method}`)
    }
  } as unknown as OrcaWorkerApi['host']
  const store = createStore(
    {
      get: async (key) => (data.get(key) ?? null) as string | null,
      set: async (key, value) => void data.set(key, value),
      delete: async (key) => void data.delete(key),
      keys: async () => [...data.keys()]
    },
    'core'
  )
  return createWorkspaces(host, store, options)
}

const LOCAL: Listed = { id: 'w1', kind: 'worktree', name: 'shop', path: '/work/shop', branch: 'main', hostId: 'local' }
const REMOTE: Listed = { id: 'w2', kind: 'folder', name: 'shop on a server', path: '/srv/shop', branch: null, hostId: 'ssh:build-01' }

test('keeps the host of each workspace, so a remote path is never taken for a local one', async () => {
  const workspaces = workspacesOver([LOCAL, REMOTE, { ...LOCAL, id: 'w3', hostId: null }], 'w2')
  assert.deepEqual(await workspaces.list(), [LOCAL, REMOTE, { ...LOCAL, id: 'w3', hostId: null }])
  assert.deepEqual(await workspaces.focused(), REMOTE)
  assert.ok(isLocal(LOCAL))
  assert.ok(isLocal({ hostId: null }))
  assert.ok(!isLocal(REMOTE))
  assert.ok(!isLocal({ hostId: 'runtime:remote' }))
})

test('the uploading workspace comes with its code version, and both clear together', async () => {
  const workspaces = workspacesOver([LOCAL, REMOTE], 'w2')
  assert.equal(await workspaces.upload(), null)
  await workspaces.setUploading('w1', 'ws-shop')
  assert.deepEqual(await workspaces.upload(), { workspace: LOCAL, codeVersion: 'ws-shop' })
  assert.deepEqual(await workspaces.uploading(), LOCAL)
  await workspaces.setUploading('w1')
  assert.equal(await workspaces.upload(), null, 'no version named: none is reported')
  assert.deepEqual(await workspaces.uploading(), LOCAL)
  await workspaces.setUploading('w1', 'ws-shop')
  await workspaces.setUploading(null, 'ws-shop')
  assert.equal(await workspaces.upload(), null)
  assert.equal(await workspaces.uploading(), null)
  await workspaces.setUploading('gone', 'ws-gone')
  assert.equal(await workspaces.upload(), null, 'a workspace no longer listed uploads nothing')
})

test('dw.json is looked for in the uploading workspace, else the focused one when every folder has a file, and only on this machine', async () => {
  assert.equal(await workspacesOver([LOCAL, REMOTE], 'w1').configRoot(), '/work/shop')
  assert.equal(await workspacesOver([LOCAL, REMOTE], 'w2').configRoot(), null, 'the focused workspace is remote')
  assert.equal(await workspacesOver([LOCAL, REMOTE], 'w2', 'w1').configRoot(), '/work/shop', 'the uploading one wins')
  assert.equal(await workspacesOver([LOCAL, REMOTE], 'w1', 'w2').configRoot(), null, 'the uploading one is remote: never the focused one instead')
  assert.equal(await workspacesOver([LOCAL], null).configRoot(), null)
})

test('the list says whether it is whole, and each workspace’s project; a truncated one is never complete', async () => {
  const answering = (truncated: boolean | undefined) =>
    ({ call: async () => ({ workspaces: [{ ...LOCAL, projectId: 'p1' }], ...(truncated === undefined ? {} : { truncated }) }) }) as unknown as OrcaWorkerApi['host']
  assert.deepEqual(await listWorkspaces(answering(false)), { workspaces: [{ ...LOCAL, projectId: 'p1' }], complete: true })
  assert.deepEqual(await listWorkspaces(answering(true)), { workspaces: [{ ...LOCAL, projectId: 'p1' }], complete: false })
  assert.equal((await listWorkspaces(answering(undefined))).complete, true)
})

test('the list passes its signal on, so a caller can bound it', async () => {
  let seen: unknown
  const host = { call: async (_method: string, _params: unknown, options: unknown) => ((seen = options), { workspaces: [], truncated: false }) } as unknown as OrcaWorkerApi['host']
  const signal = AbortSignal.timeout(1000)
  await listWorkspaces(host, { signal })
  assert.deepEqual(seen, { signal })
})

test('hidden projects: their ids, or null when Orca cannot say', async () => {
  const projects = (answer: unknown, has = true) =>
    ({
      has: () => has,
      call: async () => {
        if (answer instanceof Error) throw answer
        return answer
      }
    }) as unknown as OrcaWorkerApi['host']
  const listed = { projects: [{ id: 'p1', hidden: true }, { id: 'p2' }, { id: 'p3', hidden: false }], truncated: false }
  assert.deepEqual(await hiddenProjects(projects(listed)), ['p1'])
  assert.equal(await hiddenProjects(projects({ ...listed, truncated: true })), null)
  assert.equal(await hiddenProjects(projects(new Error('down'))), null)
  assert.equal(await hiddenProjects(projects(listed, false)), null)
})

/**
 * A machine whose focus moves: `focus` moves it, `state.listed` is what Orca lists, `restart`
 * builds the workspaces again over the same storage (a worker restart). Only the folders in
 * `withFile` have a configuration file; `asked` is every folder asked about.
 */
function moving(listed: Listed[], withFile: string[] | Set<string>) {
  const files = withFile instanceof Set ? withFile : new Set(withFile)
  const state = { listed, focused: null as string | null, truncated: false }
  const data = new Map<string, unknown>()
  const asked: string[] = []
  const host = {
    call: async (method: string) => {
      if (method === 'workspace.list') return { workspaces: state.listed, truncated: state.truncated }
      if (method === 'workspace.readContext') return state.focused ? { workspaceId: state.focused, branch: '', displayName: '', terminals: [] } : null
      throw new Error(`unexpected host call: ${method}`)
    }
  } as unknown as OrcaWorkerApi['host']
  const storage = {
    get: async (key: string) => (data.get(key) ?? null) as string | null,
    set: async (key: string, value: unknown) => void data.set(key, value),
    delete: async (key: string) => void data.delete(key),
    keys: async () => [...data.keys()]
  }
  const hasConfig = async (root: string) => (asked.push(root), files.has(root))
  const build = () => createWorkspaces(host, createStore(storage, 'core'), { hasConfig })
  let workspaces = build()
  return {
    state,
    data,
    asked,
    get workspaces() {
      return workspaces
    },
    focus(id: string | null) {
      state.focused = id
    },
    /** The focus moves and Orca says so (`workspace.changed`), with nothing asking `active()`. */
    async move(id: string | null) {
      state.focused = id
      await workspaces.focusMoved(id)
    },
    restart() {
      workspaces = build()
    },
    /** Where dw.json is looked for, and which workspace the plugin is on and why. */
    async where() {
      const active = await activeWorkspace(workspaces)
      return { root: await workspaces.configRoot(), id: active?.workspace.id ?? null, reason: active?.reason ?? null }
    }
  }
}

const SHOP: Listed = { id: 'w-shop', kind: 'worktree', name: 'shop', path: '/work/shop', branch: 'main', hostId: 'local' }
const FIX: Listed = { id: 'w-fix', kind: 'worktree', name: 'shop fix', path: '/work/shop-fix', branch: 'fix', hostId: 'local' }
const NOTES: Listed = { id: 'w-notes', kind: 'folder', name: 'notes', path: '/home/notes', branch: null, hostId: 'local' }
const SERVER: Listed = { id: 'w-server', kind: 'folder', name: 'on a server', path: '/srv/shop', branch: null, hostId: 'ssh:build-01' }
const KEPT = `core.${KEPT_KEY}`

test('focus moves: a workspace with a file is used and kept; one without keeps the last that had one', async () => {
  const machine = moving([SHOP, FIX, NOTES, SERVER], ['/work/shop', '/work/shop-fix'])
  assert.deepEqual(await machine.where(), { root: null, id: null, reason: null }, 'nothing focused, nothing kept')
  machine.focus('w-notes')
  assert.deepEqual(await machine.where(), { root: '/home/notes', id: 'w-notes', reason: 'focused' }, 'nothing kept yet: the focused one, with no file')
  machine.focus('w-shop')
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'focused' })
  assert.equal(machine.data.get(KEPT), 'w-shop', 'kept by id in core’s storage')
  machine.focus('w-notes')
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'kept' }, 'a workspace with no file keeps the last SFCC one')
  machine.focus(null)
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'kept' }, 'no focus at all keeps it too')
  machine.focus('w-fix')
  assert.deepEqual(await machine.where(), { root: '/work/shop-fix', id: 'w-fix', reason: 'focused' }, 'another workspace with a file replaces it')
  machine.focus('w-notes')
  assert.deepEqual(await machine.where(), { root: '/work/shop-fix', id: 'w-fix', reason: 'kept' })
})

test('a remote workspace is never asked for a file nor kept: the last local one stays', async () => {
  const machine = moving([SHOP, SERVER], ['/work/shop', '/srv/shop'])
  machine.focus('w-server')
  assert.deepEqual(await machine.where(), { root: null, id: 'w-server', reason: 'focused' }, 'nothing kept: the remote one, whose folder is never read')
  machine.focus('w-shop')
  await machine.where()
  machine.focus('w-server')
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'kept' })
  assert.ok(!machine.asked.includes('/srv/shop'), 'a remote path is never looked at as a local folder')
  // The kept workspace now lives on another host: it is let go, never read as a local folder.
  machine.state.listed = [{ ...SHOP, hostId: 'ssh:build-01' }, SERVER]
  assert.deepEqual(await machine.where(), { root: null, id: 'w-server', reason: 'focused' })
  assert.equal(machine.data.has(KEPT), false)
})

test('a kept workspace removed is let go, but never on a list Orca cut short', async () => {
  const machine = moving([SHOP, NOTES], ['/work/shop'])
  machine.focus('w-shop')
  await machine.where()
  machine.focus('w-notes')
  machine.state.listed = [NOTES]
  machine.state.truncated = true
  assert.deepEqual(await machine.where(), { root: '/home/notes', id: 'w-notes', reason: 'focused' }, 'missing from a cut list: not used')
  assert.equal(machine.data.get(KEPT), 'w-shop', 'nor forgotten')
  machine.state.listed = [SHOP, NOTES]
  machine.state.truncated = false
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'kept' })
  machine.state.listed = [NOTES]
  assert.deepEqual(await machine.where(), { root: '/home/notes', id: 'w-notes', reason: 'focused' })
  assert.equal(machine.data.has(KEPT), false, 'removed: let go')
  machine.state.listed = [SHOP, NOTES]
  assert.deepEqual(await machine.where(), { root: '/home/notes', id: 'w-notes', reason: 'focused' }, 'and not taken back on its own')
})

test('a worker restart keeps the workspace kept', async () => {
  const machine = moving([SHOP, NOTES], ['/work/shop'])
  machine.focus('w-shop')
  await machine.where()
  machine.focus('w-notes')
  machine.restart()
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'kept' })
})

test('the uploading workspace comes first; once released, it is the one kept', async () => {
  const machine = moving([SHOP, FIX, NOTES], ['/work/shop', '/work/shop-fix'])
  machine.focus('w-shop')
  await machine.where()
  await machine.workspaces.setUploading('w-fix', 'ws-fix')
  machine.focus('w-notes')
  assert.deepEqual(await machine.where(), { root: '/work/shop-fix', id: 'w-fix', reason: 'uploading' })
  machine.focus('w-shop')
  assert.deepEqual(await machine.where(), { root: '/work/shop-fix', id: 'w-fix', reason: 'uploading' }, 'never the focused one while one uploads')
  machine.focus('w-notes')
  await machine.workspaces.setUploading(null)
  assert.deepEqual(await machine.where(), { root: '/work/shop-fix', id: 'w-fix', reason: 'kept' }, 'the released one stays while the focus has no file')
  machine.focus('w-shop')
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'focused' })
})

test('a folder that cannot say whether it has a file counts as having none', async () => {
  const data = new Map<string, unknown>([[KEPT, 'w-shop']])
  const failing = workspacesOver([SHOP, NOTES], 'w-notes', null, { hasConfig: async () => Promise.reject(new Error('gone')) }, data)
  assert.equal(await failing.configRoot(), '/home/notes', 'the kept one cannot say either: let go, the focused one instead')
  assert.equal((await failing.active?.())?.reason, 'focused')
  assert.equal(data.has(KEPT), false)
})

test('with nothing uploading, focused or kept, Orca is not asked for the list', async () => {
  const methods: string[] = []
  const host = {
    call: async (method: string) => {
      methods.push(method)
      if (method === 'workspace.readContext') return null
      throw new Error(`not answered here: ${method}`)
    }
  } as unknown as OrcaWorkerApi['host']
  const data = new Map<string, unknown>()
  const storage = { get: async (key: string) => (data.get(key) ?? null) as string | null, set: async () => {}, delete: async () => {}, keys: async () => [] }
  const workspaces = createWorkspaces(host, createStore(storage, 'core'), { hasConfig: async () => true })
  assert.equal(await workspaces.configRoot(), null)
  assert.equal(await workspaces.active?.(), null)
  assert.deepEqual([...new Set(methods)], ['workspace.readContext'])
})

test('activeWorkspace: a stand-in without active() is read by the rule it replaced', async () => {
  const stand = { list: async () => [], focused: async () => SHOP, uploading: async () => null, upload: async () => null, setUploading: async () => {}, configRoot: async () => null }
  assert.deepEqual(await activeWorkspace(stand), { workspace: SHOP, reason: 'focused' })
  assert.deepEqual(await activeWorkspace({ ...stand, uploading: async () => FIX }), { workspace: FIX, reason: 'uploading' })
  assert.equal(await activeWorkspace({ ...stand, focused: async () => null }), null)
})

test('the focus moving is enough: A (with a file), then B (with one), then notes keeps B, with nothing asked between', async () => {
  const machine = moving([SHOP, FIX, NOTES], ['/work/shop', '/work/shop-fix'])
  machine.focus('w-shop')
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'focused' })
  await machine.move('w-fix')
  await machine.move('w-notes')
  assert.deepEqual(await machine.where(), { root: '/work/shop-fix', id: 'w-fix', reason: 'kept' })
  // A workspace with no file, a remote one, one Orca does not list, or none: nothing changes.
  for (const id of ['w-notes', 'w-gone', null]) await machine.move(id)
  assert.equal(machine.data.get(KEPT), 'w-fix')
})

test('focus changes are taken in order: a slow check never keeps an older workspace over a newer one', async () => {
  const machine = moving([SHOP, FIX, NOTES], ['/work/shop', '/work/shop-fix'])
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const slow = createWorkspaces(
    { call: async (method: string) => (method === 'workspace.list' ? { workspaces: [SHOP, FIX, NOTES], truncated: false } : null) } as unknown as OrcaWorkerApi['host'],
    createStore({ get: async (key) => (machine.data.get(key) ?? null) as string | null, set: async (key, value) => void machine.data.set(key, value), delete: async (key) => void machine.data.delete(key), keys: async () => [] }, 'core'),
    { hasConfig: async (root) => (root === '/work/shop' ? (await held, true) : root === '/work/shop-fix') }
  )
  const first = slow.focusMoved('w-shop')
  const second = slow.focusMoved('w-fix')
  release()
  await Promise.all([first, second])
  assert.equal(machine.data.get(KEPT), 'w-fix')
})

test('a burst of 60 focus changes over a slow host lists the workspaces at most twice and keeps the last focused with a file', async () => {
  const data = new Map<string, unknown>()
  const order = [SHOP, FIX, NOTES]
  let focused: string | null = null
  let lists = 0
  const host = {
    call: async (method: string) => {
      if (method === 'workspace.readContext') return focused ? { workspaceId: focused, branch: '', displayName: '', terminals: [] } : null
      if (method !== 'workspace.list') throw new Error(`unexpected host call: ${method}`)
      lists++
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { workspaces: order, truncated: false }
    }
  } as unknown as OrcaWorkerApi['host']
  const storage = {
    get: async (key: string) => (data.get(key) ?? null) as string | null,
    set: async (key: string, value: unknown) => void data.set(key, value),
    delete: async (key: string) => void data.delete(key),
    keys: async () => [...data.keys()]
  }
  const workspaces = createWorkspaces(host, createStore(storage, 'core'), { hasConfig: async (root) => root !== '/home/notes' })
  // shop, fix, notes, shop, fix, notes…: the last one with a file is fix, though shop comes first in Orca's list.
  const moves: Promise<void>[] = []
  for (let i = 0; i < 60; i++) {
    focused = order[i % 3].id
    moves.push(workspaces.focusMoved(focused))
  }
  const started = Date.now()
  // `active()` waits for the newest focus to be taken in, not for one step per event.
  assert.deepEqual(await workspaces.active?.(), { workspace: FIX, reason: 'kept' })
  assert.ok(Date.now() - started < 1_000, 'two lists of 50 ms and its own, never sixty')
  assert.equal(lists, 3, 'one list for the first change, one for the 59 that came while it ran, one for active()')
  await Promise.all(moves)
  assert.equal(data.get(KEPT), 'w-fix')
})

/** Four workspaces, x, a and c with a file and n without, over a host whose lists listed in `failing` fail. */
function failingLists(failing: number[]) {
  const data = new Map<string, unknown>()
  const rows = ['x', 'n', 'a', 'c'].map((id) => ({ id: `w-${id}`, kind: 'folder' as const, name: id, path: `/work/${id}`, branch: null, hostId: 'local' }))
  let lists = 0
  const host = {
    call: async (method: string) => {
      if (method !== 'workspace.list') throw new Error(`unexpected host call: ${method}`)
      const number = ++lists
      await new Promise((resolve) => setTimeout(resolve, 10))
      if (failing.includes(number)) throw Object.assign(new Error('busy'), { code: 'busy' })
      return { workspaces: rows, truncated: false }
    }
  } as unknown as OrcaWorkerApi['host']
  const storage = {
    get: async (key: string) => (data.get(key) ?? null) as string | null,
    set: async (key: string, value: unknown) => void data.set(key, value),
    delete: async (key: string) => void data.delete(key),
    keys: async () => [...data.keys()]
  }
  const workspaces = createWorkspaces(host, createStore(storage, 'core'), { hasConfig: async (root) => root !== '/work/n' })
  /** x, then n, with a and c coming while n's list runs: steps [x], [n], [a, c]. */
  async function burst(): Promise<void> {
    await workspaces.focusMoved('w-x')
    const moves = [workspaces.focusMoved('w-n'), workspaces.focusMoved('w-a'), workspaces.focusMoved('w-c')]
    await Promise.all(moves)
  }
  return { workspaces, data, burst, lists: () => lists }
}

test('a failed list drops none of the changes its step gathered: asked once more at once, then left to the next step', async () => {
  // The list of [a, c] fails once: asked again at once, c is kept, as one list per change would.
  const once = failingLists([3])
  await once.burst()
  assert.equal(once.data.get(KEPT), 'w-c')
  assert.equal(once.lists(), 4)
  // It fails twice: x stays for now (one list per change would have lost a's and c's lists too)…
  const twice = failingLists([3, 4])
  await twice.burst()
  assert.equal(twice.data.get(KEPT), 'w-x')
  // …and the next change, even one to no workspace, takes them in: c, never the older x.
  await twice.workspaces.focusMoved(null)
  assert.equal(twice.data.get(KEPT), 'w-c')
  assert.equal(twice.lists(), 5)
})

/**
 * Workspaces over a host whose `workspace.list` calls numbered in `failing` fail (or, with
 * `random`, each with probability `failRate`), after a delay of up to `delayMs`. x, a, c and u have
 * a file, n1 and n2 none, r is remote, and g is not listed. x starts focused and kept.
 */
function flaky(options: { failing?: number[]; random?: () => number; failRate?: number; delayMs?: number; delays?: Record<number, number>; turns?: number; storeMs?: number; storeTurns?: number; kept?: string } = {}) {
  const ids = ['x', 'a', 'c', 'u', 'n1', 'n2', 'r']
  const rows: Listed[] = ids.map((id) => ({ id: `w-${id}`, kind: 'folder', name: id, path: `/work/${id}`, branch: null, hostId: id === 'r' ? 'ssh:build-01' : 'local' }))
  const files = new Set(['/work/x', '/work/a', '/work/c', '/work/u', '/work/r'])
  const random = options.random ?? Math.random
  const data = new Map<string, unknown>([[KEPT, options.kept ?? 'w-x']])
  const state = { focused: 'w-x' as string | null, lists: 0 }
  // With `turns`, a list or a check waits up to that many turns of the event loop, not a timer.
  const pause = () => (options.turns !== undefined ? turns(Math.floor(random() * (options.turns + 1))) : new Promise((resolve) => setTimeout(resolve, Math.floor(random() * ((options.delayMs ?? 10) + 1)))))
  const host = {
    call: async (method: string) => {
      if (method === 'workspace.readContext') return state.focused ? { workspaceId: state.focused, branch: '', displayName: '', terminals: [] } : null
      if (method !== 'workspace.list') throw new Error(`unexpected host call: ${method}`)
      const number = ++state.lists
      const fails = options.failing ? options.failing.includes(number) : random() < (options.failRate ?? 0)
      if (options.delays?.[number] !== undefined) await new Promise((resolve) => setTimeout(resolve, options.delays![number]))
      else await pause()
      if (fails) throw Object.assign(new Error('busy'), { code: 'busy' })
      return { workspaces: rows, truncated: false }
    }
  } as unknown as OrcaWorkerApi['host']
  // With `storeMs`, storage is a round trip to the host, as in Orca: its calls are answered one
  // after the other in the order made, each up to `storeMs` later, with the value as it is then.
  // With `storeTurns` instead, each waits up to that many turns of the event loop (no timer).
  let storing: Promise<unknown> = Promise.resolve()
  const stored = <T,>(call: () => T): Promise<T> => {
    if (options.storeMs === undefined && options.storeTurns === undefined) return Promise.resolve(call())
    const turn = storing.then(async () => {
      if (options.storeTurns !== undefined) await turns(Math.floor(random() * (options.storeTurns + 1)))
      else await new Promise((resolve) => setTimeout(resolve, Math.floor(random() * (options.storeMs! + 1))))
      return call()
    })
    storing = turn.catch(() => undefined)
    return turn
  }
  const storage = {
    get: (key: string) => stored(() => (data.get(key) ?? null) as string | null),
    set: (key: string, value: unknown) => stored(() => void data.set(key, value)),
    delete: (key: string) => stored(() => void data.delete(key)),
    keys: () => stored(() => [...data.keys()])
  }
  const workspaces = createWorkspaces(host, createStore(storage, 'core'), { hasConfig: async (root) => (await pause(), files.has(root)) })
  return {
    workspaces,
    data,
    state,
    /** The focus moves and Orca says so, without waiting for it to be taken in. */
    move(id: string | null) {
      state.focused = id
      return workspaces.focusMoved(id)
    },
    /** `active()` asked until Orca answers its list. */
    async settled() {
      for (let attempt = 0; attempt < 200; attempt++) {
        try {
          return await workspaces.active?.()
        } catch {
          // Orca could not list: asked again, as the worker's next read would.
        }
      }
      throw new Error('Orca never answered')
    }
  }
}

test('review round 2: a burst a, n1, c, n2 whose two lists fail keeps c, as one list per change would, once active() is asked', async () => {
  // x's list answers; a, n1, c and n2 come while it runs, and their step's list and its retry fail.
  const machine = flaky({ failing: [2, 3] })
  const moves = [machine.move('w-x'), machine.move('w-a'), machine.move('w-n1'), machine.move('w-c'), machine.move('w-n2')]
  await Promise.all(moves)
  assert.equal(machine.data.get(KEPT), 'w-x', 'nothing could be listed for them yet')
  assert.equal(machine.state.lists, 3)
  // The worker's own read after the drain: its list takes the changes in before the focus is read.
  assert.deepEqual(await machine.workspaces.active?.(), { workspace: { id: 'w-c', kind: 'folder', name: 'c', path: '/work/c', branch: null, hostId: 'local' }, reason: 'kept' })
  assert.equal(machine.data.get(KEPT), 'w-c')
  assert.equal(machine.state.lists, 4, 'with the one list active() asks anyway')
  // Taken in once: the next change does not bring them back.
  await machine.move(null)
  assert.equal(machine.data.get(KEPT), 'w-c')
})

test('a release keeps the workspace released over the changes a failed burst left behind, which are older', async () => {
  const machine = flaky({ failing: [2, 3] })
  await Promise.all([machine.move('w-x'), machine.move('w-a'), machine.move('w-c'), machine.move('w-n2')])
  await machine.workspaces.setUploading('w-u', 'ws-u')
  await machine.workspaces.setUploading(null)
  assert.equal((await machine.workspaces.active?.())?.workspace.id, 'w-u')
  await machine.move(null)
  assert.equal(machine.data.get(KEPT), 'w-u', 'the next change does not bring c back either')
})

test('review of #58, 1: an active() whose own list answers while a drain fails twice still takes in what that drain carried', async () => {
  // a's lists 1 and 2 fail; active()'s list 3 answers after 50 ms; n1 comes 10 ms after the call,
  // and its drain's lists 4 (100 ms) and 5 fail while list 3 is waited for.
  const machine = flaky({ failing: [1, 2, 4, 5], delays: { 1: 0, 2: 0, 3: 50, 4: 100, 5: 0 } })
  await machine.move('w-a')
  assert.equal(machine.data.get(KEPT), 'w-x', 'nothing could be listed for a yet')
  const asked = machine.workspaces.active?.()
  await new Promise((resolve) => setTimeout(resolve, 10))
  const moved = machine.move('w-n1')
  const active = await asked
  await moved
  assert.equal(active?.workspace.id, 'w-a', 'a, the last focused with a file: never the older x')
  assert.equal(machine.data.get(KEPT), 'w-a')
  assert.equal(machine.state.lists, 5, 'no list more than before: list 3 took both batches in')
})

test('review of #58, 2: a focus change made while a release reads storage is newer than the release and is kept', async () => {
  const machine = flaky()
  await machine.workspaces.setUploading('w-u', 'ws-u')
  // In the same tick: the release is asked, then the focus moves to c, which has a file.
  const released = machine.workspaces.setUploading(null)
  const moved = machine.move('w-c')
  await Promise.all([released, moved])
  await machine.move('w-n1')
  assert.equal((await machine.workspaces.active?.())?.workspace.id, 'w-c')
  assert.equal(machine.data.get(KEPT), 'w-c')
  // A change made before the release asked is older: the release is kept over it.
  const before = flaky({ delays: { 1: 30 } })
  await before.workspaces.setUploading('w-u', 'ws-u')
  const old = before.move('w-c')
  await before.workspaces.setUploading(null)
  await old
  await before.move('w-n1')
  assert.equal((await before.workspaces.active?.())?.workspace.id, 'w-u')
})

test('review of #58, round 2: over a store that answers later, a release newer than a focus change keeps its workspace, whatever the gap', async () => {
  for (let gap = 0; gap <= 12; gap++) {
    // u was released before and is uploading again, so storage already holds it; lists answer at once.
    const machine = flaky({ kept: 'w-u', delayMs: 0, storeMs: 4, random: seeded(gap + 1) })
    await machine.workspaces.setUploading('w-u', 'ws-u')
    const moved = machine.move('w-c')
    await new Promise((resolve) => setTimeout(resolve, gap))
    await machine.workspaces.setUploading(null)
    await moved
    await machine.move('w-n1')
    assert.equal((await machine.workspaces.active?.())?.workspace.id, 'w-u', `the release came ${gap} ms after the focus moved to c`)
    assert.equal(machine.data.get(KEPT), 'w-u')
  }
})

test('an active() that reads while a newer change is still being taken in waits for it, and answers with it', async () => {
  // x kept, the focus on n1. active() is asked; right after, the focus moves to a (with a file),
  // whose list takes 30 ms, then to n2 (none): active() reads the focus on n2 while a is not kept yet.
  const machine = flaky({ delays: { 1: 30 } })
  machine.state.focused = 'w-n1'
  const asked = machine.workspaces.active?.()
  const moves = [machine.move('w-a'), machine.move('w-n2')]
  assert.deepEqual(await asked, { workspace: { id: 'w-a', kind: 'folder', name: 'a', path: '/work/a', branch: null, hostId: 'local' }, reason: 'kept' }, 'a, never the older x')
  await Promise.all(moves)
  assert.equal(machine.data.get(KEPT), 'w-a')
})

/** Waits `count` turns of the event loop. */
async function turns(count: number): Promise<void> {
  for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** A seeded generator of numbers in [0, 1) (mulberry32), so a failing run can be replayed. */
function seeded(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('fuzz: whatever lists fail, active() answers no older than the model, and once answered the workspace kept is the last focused (or released) with a file', async () => {
  const WITH_FILE = new Set(['w-x', 'w-a', 'w-c'])
  const FOCUSABLE = ['w-x', 'w-a', 'w-c', 'w-n1', 'w-n2', 'w-r', 'w-g', null]
  // Every wait (a list, a check, the gap between two steps, a call to storage) is a number of turns
  // of the event loop, never a timer: the same seed interleaves the same way, fast. Seeds 1 to 300
  // over storage that answers at once; 301 to 600 over storage that answers later, one call after
  // the other (a round trip to the host, as in Orca).
  for (let seed = 1; seed <= 600; seed++) {
    const random = seeded(seed)
    const machine = flaky({ random, failRate: 0.4, turns: 12, storeTurns: seed > 300 ? 12 : undefined })
    // The reference, by call order: one change at a time, each taken in, none ever lost. A read of
    // the focus by active() that finds a workspace with a file keeps it too, as it always did.
    let kept = 'w-x'
    /** The workspace of each event that kept one, in order. */
    const keptLog: string[] = []
    const keepModel = (id: string) => {
      kept = id
      keptLog.push(id)
    }
    /** The active() calls not answered yet: a pick or release waits for them, so each read is placed among focus changes only. */
    const asking = new Set<Promise<unknown>>()
    let focused: string | null = 'w-x'
    let uploading = false
    const answer = () => (uploading ? 'w-u' : focused && WITH_FILE.has(focused) ? focused : kept)
    /** The model's answer after each step: an `active()` may answer any of those between its call and its answer. */
    const history = [answer()]
    const steps: string[] = []
    const moves: Promise<unknown>[] = []
    const wrong: string[] = []
    let releasing: Promise<void> | null = null
    const length = 2 + Math.floor(random() * 10)
    for (let i = 0; i < length; i++) {
      const roll = random()
      if (roll < 0.1) {
        // Pick u, then release it, the release awaited or not (a focus change may come while it reads storage).
        if (releasing) await releasing
        await Promise.all(asking)
        await machine.workspaces.setUploading('w-u', 'ws-u')
        uploading = true
        history.push(answer())
        const release = machine.workspaces.setUploading(null)
        uploading = false
        keepModel('w-u')
        history.push(answer())
        if (random() < 0.5) {
          steps.push('release u')
          await release
        } else {
          steps.push('release u (not awaited)')
          releasing = release.then(() => void (releasing = null))
          moves.push(releasing)
        }
      } else if (roll < 0.3 && !releasing) {
        // The worker's own reads, during the burst: answered no older than the model when asked.
        const step = steps.push('active()')
        const from = history.length - 1
        const keptBefore = keptLog.length
        const asked = machine.workspaces.active!().then(
          (active) => {
            const id = active?.workspace.id ?? ''
            const allowed = history.slice(from)
            if (!allowed.includes(id)) wrong.push(`step ${step}: ${id} not in ${allowed.join('|')}`)
            // Its read found the focus on a workspace with a file and kept it, unless a newer event kept another.
            const since = keptLog.slice(keptBefore)
            if (active?.reason === 'focused' && (since.length === 0 || since.at(-1) === id) && kept !== id) {
              keepModel(id)
              history.push(answer())
            }
          },
          () => undefined // Orca could not list: nothing answered.
        )
        asking.add(asked)
        moves.push(asked.finally(() => asking.delete(asked)))
      } else {
        const id = FOCUSABLE[Math.floor(random() * FOCUSABLE.length)]
        steps.push(String(id))
        moves.push(machine.move(id))
        focused = id
        if (id && WITH_FILE.has(id)) keepModel(id)
        history.push(answer())
      }
      if (random() < 0.5) await turns(Math.floor(random() * 20))
    }
    await Promise.all(moves)
    const label = `seed ${seed}: ${steps.join(', ')}`
    assert.deepEqual(wrong, [], label)
    const expected = focused && WITH_FILE.has(focused) ? { id: focused, reason: 'focused' } : { id: kept, reason: 'kept' }
    const active = await machine.settled()
    assert.deepEqual({ id: active?.workspace.id, reason: active?.reason }, expected, label)
    assert.equal(machine.data.get(KEPT), focused && WITH_FILE.has(focused) ? focused : kept, label)
  }
})

/**
 * Workspaces over a host that holds every `workspace.list` until the test answers it (`answer`),
 * with the rows or as busy, so a seeded driver chooses the order of every list, change and read.
 * x, a and c have a file, n1 and n2 none, r is remote, g is not listed; x starts focused and kept.
 */
function scheduled() {
  const ids = ['x', 'a', 'c', 'n1', 'n2', 'r']
  const rows: Listed[] = ids.map((id) => ({ id: `w-${id}`, kind: 'folder', name: id, path: `/work/${id}`, branch: null, hostId: id === 'r' ? 'ssh:build-01' : 'local' }))
  const files = new Set(['/work/x', '/work/a', '/work/c', '/work/r'])
  const data = new Map<string, unknown>([[KEPT, 'w-x']])
  const state = { focused: 'w-x' as string | null, answering: false }
  const held: { settle: (busy: boolean) => void }[] = []
  const host = {
    call: async (method: string) => {
      if (method === 'workspace.readContext') return state.focused ? { workspaceId: state.focused, branch: '', displayName: '', terminals: [] } : null
      if (method !== 'workspace.list') throw new Error(`unexpected host call: ${method}`)
      if (state.answering) return { workspaces: rows, truncated: false }
      return new Promise((resolve, reject) => held.push({ settle: (busy) => (busy ? reject(Object.assign(new Error('busy'), { code: 'busy' })) : resolve({ workspaces: rows, truncated: false })) }))
    }
  } as unknown as OrcaWorkerApi['host']
  const storage = {
    get: async (key: string) => (data.get(key) ?? null) as string | null,
    set: async (key: string, value: unknown) => void data.set(key, value),
    delete: async (key: string) => void data.delete(key),
    keys: async () => [...data.keys()]
  }
  const workspaces = createWorkspaces(host, createStore(storage, 'core'), { hasConfig: async (root) => files.has(root) })
  return {
    workspaces,
    data,
    state,
    held,
    /** Answers the list held at `index`, with the rows or as busy. */
    answer(index: number, busy: boolean) {
      held.splice(index, 1)[0].settle(busy)
    }
  }
}

/** Lets every continuation run until each waits on a list held or on nothing. */
async function quiet(): Promise<void> {
  for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve))
}

test('fuzz, scheduled: with every list answered or failed in a seeded order, active() answers no older than the model, and the end is the model', async () => {
  const WITH_FILE = new Set(['w-x', 'w-a', 'w-c'])
  const FOCUSABLE = ['w-x', 'w-a', 'w-c', 'w-n1', 'w-n2', 'w-r', 'w-g', null]
  for (let seed = 1; seed <= 400; seed++) {
    const random = seeded(seed)
    const machine = scheduled()
    // The same reference as the timed fuzz, with no release: by call order, a read by active()
    // that finds the focus on a workspace with a file counting as keeping it.
    let kept = 'w-x'
    let focused: string | null = 'w-x'
    const keptLog: string[] = []
    const answerNow = () => (focused && WITH_FILE.has(focused) ? focused : kept)
    const history = [answerNow()]
    const steps: string[] = []
    const wrong: string[] = []
    const settled: Promise<unknown>[] = []
    const length = 4 + Math.floor(random() * 20)
    for (let i = 0; i < length; i++) {
      const roll = random()
      if (roll < 0.45 && machine.held.length > 0) {
        const index = Math.floor(random() * machine.held.length)
        const busy = random() < 0.5
        steps.push(busy ? `list ${index} busy` : `list ${index}`)
        machine.answer(index, busy)
      } else if (roll < 0.65) {
        const step = steps.push('active()')
        const from = history.length - 1
        const before = keptLog.length
        settled.push(
          machine.workspaces.active!().then(
            (active) => {
              const id = active?.workspace.id ?? ''
              const allowed = history.slice(from)
              if (!allowed.includes(id)) wrong.push(`step ${step}: ${id} not in ${allowed.join('|')}`)
              const since = keptLog.slice(before)
              if (active?.reason === 'focused' && (since.length === 0 || since.at(-1) === id) && kept !== id) {
                kept = id
                keptLog.push(id)
                history.push(answerNow())
              }
            },
            () => undefined // Its list failed: nothing answered.
          )
        )
      } else {
        const id = FOCUSABLE[Math.floor(random() * FOCUSABLE.length)]
        steps.push(String(id))
        machine.state.focused = id
        settled.push(machine.workspaces.focusMoved(id))
        focused = id
        if (id && WITH_FILE.has(id)) {
          kept = id
          keptLog.push(id)
        }
        history.push(answerNow())
      }
      await quiet()
    }
    // Orca answers from now on: what is held is answered, and every list after it.
    machine.state.answering = true
    while (machine.held.length > 0) {
      machine.answer(0, false)
      await quiet()
    }
    await Promise.all(settled)
    const label = `seed ${seed}: ${steps.join(', ')}`
    assert.deepEqual(wrong, [], label)
    const expected = focused && WITH_FILE.has(focused) ? { id: focused, reason: 'focused' } : { id: kept, reason: 'kept' }
    const active = await machine.workspaces.active!()
    assert.deepEqual({ id: active?.workspace.id, reason: active?.reason }, expected, label)
  }
})

test('a kept workspace whose file is gone is let go: the focused one, labelled as such, instead', async () => {
  const files = new Set(['/work/shop'])
  const machine = moving([SHOP, NOTES], files)
  machine.focus('w-shop')
  await machine.where()
  machine.focus('w-notes')
  assert.deepEqual(await machine.where(), { root: '/work/shop', id: 'w-shop', reason: 'kept' })
  files.delete('/work/shop')
  assert.deepEqual(await machine.where(), { root: '/home/notes', id: 'w-notes', reason: 'focused' })
  assert.equal(machine.data.has(KEPT), false, 'let go')
  files.add('/work/shop')
  assert.deepEqual(await machine.where(), { root: '/home/notes', id: 'w-notes', reason: 'focused' }, 'not taken back until focused again')
})

/** Workspaces over a list that can fail, come back cut short, or change, as Orca's can. */
function locating(rows: (Listed & { projectId?: string | null })[], focusedId: string | null, options: WorkspacesOptions = {}) {
  const state = { rows, focusedId, truncated: false, fails: false }
  const host = {
    call: async (method: string) => {
      if (method === 'workspace.list') {
        if (state.fails) throw new Error('unavailable')
        return { workspaces: state.rows, truncated: state.truncated }
      }
      if (method === 'workspace.readContext') return state.focusedId ? { workspaceId: state.focusedId, branch: '', displayName: '', terminals: [] } : null
      throw new Error(`unexpected host call: ${method}`)
    }
  } as unknown as OrcaWorkerApi['host']
  const data = new Map<string, unknown>()
  const store = createStore(
    {
      get: async (key) => (data.get(key) ?? null) as string | null,
      set: async (key, value) => void data.set(key, value),
      delete: async (key) => void data.delete(key),
      keys: async () => [...data.keys()]
    },
    'core'
  )
  return { state, workspaces: createWorkspaces(host, store, { platform: 'linux', ...options }) }
}

test('review fault 1: the project of the workspace worked on comes from the very list that decided it; no project only from a whole list', async () => {
  const { state, workspaces } = locating([{ ...LOCAL, projectId: 'p-shop' }, { ...REMOTE, projectId: null }], 'w1')
  assert.deepEqual(await workspaces.locate({}), { kind: 'project', projectId: 'p-shop', workspaceId: 'w1', root: '/work/shop' })
  // A row naming its project is enough, even in a list cut short.
  state.truncated = true
  assert.deepEqual(await workspaces.locate({}), { kind: 'project', projectId: 'p-shop', workspaceId: 'w1', root: '/work/shop' })
  // A list that fails tells nothing; it never throws.
  state.fails = true
  assert.deepEqual(await workspaces.locate({}), { kind: 'unknown' })
  assert.deepEqual(await workspaces.locate({ workspaceId: 'w1' }), { kind: 'unknown' })
  assert.deepEqual(await workspaces.locate({ configRoot: '/work/shop' }), { kind: 'unknown' })
  state.fails = false
  // A workspace with no project: only a whole list that shows it says so.
  state.rows = [{ ...LOCAL, projectId: null }]
  assert.deepEqual(await workspaces.locate({}), { kind: 'unknown' }, 'cut short: unknown')
  state.truncated = false
  assert.deepEqual(await workspaces.locate({}), { kind: 'folder', root: '/work/shop', workspaceId: 'w1' })
  // Missing from a whole list (a hidden project) is not "no project" either.
  assert.deepEqual(await workspaces.locate({ workspaceId: 'gone' }), { kind: 'unknown' })
  // A remote workspace with no project keeps nothing; none worked on is none.
  state.rows = [{ ...REMOTE, projectId: null }]
  assert.deepEqual(await workspaces.locate({ workspaceId: 'w2' }), { kind: 'nowhere', workspaceId: 'w2' })
  state.focusedId = null
  assert.deepEqual(await workspaces.locate({}), { kind: 'none' })
  assert.deepEqual(await workspaces.locate({ configRoot: null }), { kind: 'none' })
})

test('review fault 2: a folder named is located by its own workspaces, or by those whose file is in it (a main checkout)', async () => {
  const worktree = { ...LOCAL, id: 'w-fix', path: '/work/shop-fix', projectId: 'p-shop' }
  const { workspaces } = locating([worktree, { ...REMOTE, projectId: 'p-remote' }], null, { configFolder: async (root) => (root === '/work/shop-fix' ? '/work/shop' : root) })
  assert.deepEqual(await workspaces.locate({ configRoot: '/work/shop-fix/' }), { kind: 'project', projectId: 'p-shop', workspaceId: 'w-fix', root: '/work/shop-fix' })
  assert.deepEqual(await workspaces.locate({ configRoot: '/work/shop' }), { kind: 'project', projectId: 'p-shop', workspaceId: 'w-fix', root: '/work/shop-fix' }, 'the main checkout its worktree reads')
  assert.deepEqual(await workspaces.locate({ configRoot: '/srv/shop' }), { kind: 'unknown' }, 'a remote path is never a folder of this machine')
  // The project is never part of a workspace as the pieces see it.
  assert.ok((await workspaces.list()).every((workspace) => !('projectId' in workspace)))
})

test('picking or releasing the uploading workspace is told, so the settings of its project are read', async () => {
  let told = 0
  const workspaces = workspacesOver([LOCAL, REMOTE], 'w2', null, { onUploadingChanged: () => void told++ })
  await workspaces.setUploading('w1', 'ws-shop')
  await workspaces.setUploading(null)
  assert.equal(told, 2)
  // A listener that throws never undoes the change.
  const throwing = workspacesOver([LOCAL], null, null, {
    onUploadingChanged: () => {
      throw new Error('listener')
    }
  })
  await throwing.setUploading('w1', 'ws-shop')
  assert.deepEqual(await throwing.uploading(), LOCAL)
})

test('review round 2: matching a main checkout asks each workspace’s folder once per list, not on every call', async () => {
  let clock = 0
  const asked: string[] = []
  const worktree = { ...LOCAL, id: 'w-fix', path: '/work/shop-fix', projectId: 'p-shop' }
  const other = { ...LOCAL, id: 'w-notes', path: '/home/notes', projectId: 'p-notes' }
  const { state, workspaces } = locating([worktree, other], null, {
    now: () => clock,
    configFolder: async (root) => {
      asked.push(root)
      return root === '/work/shop-fix' ? '/work/shop' : root
    }
  })
  for (let i = 0; i < 5; i++) assert.deepEqual(await workspaces.locate({ configRoot: '/work/shop' }), { kind: 'project', projectId: 'p-shop', workspaceId: 'w-fix', root: '/work/shop-fix' })
  assert.deepEqual(asked, ['/work/shop-fix', '/home/notes'], 'once per workspace for five calls')
  // Another list asks again; so does the same list after FOLDERS_TTL_MS.
  state.rows = [worktree]
  await workspaces.locate({ configRoot: '/work/shop' })
  assert.equal(asked.length, 3)
  clock += FOLDERS_TTL_MS
  await workspaces.locate({ configRoot: '/work/shop' })
  assert.equal(asked.length, 4)
})
