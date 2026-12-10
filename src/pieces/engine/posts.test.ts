// What the engine sends the panel while it indexes and analyses a checkout of the real one's size:
// an invented checkout of about 10,000 files. A components panel answers Orca's ping on the same
// thread that handles every post, so the engine posts once per pass, never once per file, and
// the worker never holds its own thread long enough to delay the answers the panel waits for. A
// hold is read in the thread's processor time (`blocks`), where time other processes run is not
// counted, and held to its bound by the best of up to three rounds (`timedRounds` of
// src/core/test-support.ts).
// The files are read as from the disk: each answer comes on a later turn of the event loop.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import { translator } from '../../core/i18n'
import type { B2c } from '../../core/b2c'
import type { PieceContext } from '../../core/piece'
import { createStore } from '../../core/store'
import { createWorkspaces } from '../../core/workspaces'
import { FakeRef, generatedCheckout } from './checkout/testing'
import type { CheckoutFiles } from './checkout/files'
import type { ProblemsList } from './protocol'
import { committedDw } from './query/testing'
import { createEnginePiece } from './worker'
import { bridgedOrca } from '../../core/bridge'
import { storedSettings, threadTime, throughOrca, timedRounds } from '../../core/test-support'

const CAPABILITIES = ['storage:own', 'settings:own', 'workspace:read', 'workspace:write', 'notifications:show']
const SHOP = { id: 'w-shop', kind: 'worktree', name: 'Shop', path: 'C:/work/shop', branch: 'main', hostId: 'local' }
const b2c = { mask: async (text: string) => text } as unknown as B2c

/**
 * Watches this thread's turns: a timer every millisecond, and the processor time the thread spent
 * between two of its runs. Every task the event loop runs between them is in that stretch, so the
 * longest one is at least the longest hold of the thread; time other processes took is not in it.
 * Unlike `monitorEventLoopDelay`, whose first sample is dropped, it counts a hold that starts at
 * once (a build begun by the first request, which that monitor never saw).
 */
function blocks(): { stop(): number } {
  let last = threadTime()
  let longest = 0
  let timer = setTimeout(function tick() {
    const now = threadTime()
    longest = Math.max(longest, now - last)
    last = now
    timer = setTimeout(tick, 1)
  }, 1)
  return {
    stop() {
      clearTimeout(timer)
      return Math.max(longest, threadTime() - last)
    }
  }
}

/**
 * The files answered as the disk answers them: each on a later turn of the event loop (`disk.ts`
 * reads through Node's file system, whose answers come in the loop's poll phase). Read from memory,
 * every answer is a settled promise and a whole build runs without a turn: one hold of the thread
 * that only the stand-in makes, some 400 ms here, where the disk's gives the loop a turn per read.
 */
function diskLike(files: CheckoutFiles): CheckoutFiles {
  const turn = () => new Promise<void>((resolve) => setImmediate(resolve))
  return {
    list: async (dir) => (await turn(), files.list(dir)),
    read: async (path) => (await turn(), files.read(path)),
    time: async (path) => (await turn(), files.time(path))
  }
}

/** One full index and analysis of 10,000 files, asked as the view does: its posts, and the longest hold of the worker's thread. */
async function indexAndAnalyse(): Promise<{ ms: number; posts: number; slowest: number; longest: number }> {
  const host = mockHost({
    capabilities: CAPABILITIES,
    results: {
      'workspace.list': { workspaces: [SHOP], truncated: false },
      'workspace.readContext': { workspaceId: 'w-shop', branch: 'main', displayName: 'Shop', terminals: [] }
    }
  })
  const checkout = diskLike(generatedCheckout(10_000))
  const piece = createEnginePiece({
    files: () => checkout,
    watch: () => ({ dispose: () => undefined }),
    git: () => new FakeRef({}, {}),
    api: async () => committedDw(),
    setTimer: () => ({}),
    clearTimer: () => undefined,
    exists: async () => true
  })
  const kept: { dispose(): void | Promise<void> }[] = []
  const worker = throughOrca(await mountWorker(
    {
      default: async (orca: OrcaWorkerApi) => {
        const ctx: PieceContext = {
          orca: bridgedOrca(orca),
          b2c,
          settings: storedSettings(orca.storage),
          store: createStore(orca.storage, 'engine'),
          workspaces: createWorkspaces(orca.host, createStore(orca.storage, 'core')),
          t: translator(() => 'en'),
          log: (message) => orca.log(message)
        }
        const disposable = await piece.activate(ctx)
        if (disposable) kept.push(disposable)
      },
      deactivate: () => Promise.all(kept.map((each) => each.dispose()))
    },
    { host }
  ))
  const watch = blocks()
  const started = performance.now()
  let answer: ProblemsList | null = null
  let slowest = 0
  // Asked as the view does, while it works.
  for (let i = 0; i < 2000; i++) {
    const asked = performance.now()
    answer = (await worker.request('engine.problems.list', {})) as ProblemsList
    slowest = Math.max(slowest, performance.now() - asked)
    if (answer.state === 'ready' && !answer.busy) break
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  const ms = performance.now() - started
  const longest = watch.stop()
  try {
    assert.equal(answer?.state, 'ready')
    const posts = worker.posts.filter((post) => post.event === 'engine.problems.changed')
    // One when indexing starts, one when the analysis ends; never one per file or per slice.
    assert.ok(posts.length >= 1 && posts.length <= 3, `${posts.length} posts`)
    assert.equal(worker.posts.length, posts.length)
    return { ms, posts: posts.length, slowest, longest }
  } finally {
    await worker.deactivate()
  }
}

test('a full index and analysis of 10,000 files posts a handful of times, and no step holds the worker for long', async () => {
  // Generous: the analysis works in slices of 25 ms. The thread's own time, the best of up to
  // three rounds, a round more only while the bound is missed.
  const { best, rounds, over } = await timedRounds({ longest: 250 }, async () => {
    const each = await indexAndAnalyse()
    console.log(`engine over 10,000 files: ready in ${each.ms.toFixed(0)} ms, ${each.posts} posts, slowest list ${each.slowest.toFixed(0)} ms, longest hold of the worker's thread ${each.longest.toFixed(0)} ms of its own time`)
    return { longest: each.longest }
  })
  console.log(`engine over 10,000 files: longest hold ${best.longest.toFixed(0)} ms (best round of ${rounds})`)
  assert.deepEqual(over, [])
})
