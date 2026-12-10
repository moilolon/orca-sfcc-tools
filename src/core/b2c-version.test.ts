// What is known of b2c's version: one read shared, kept per executable, a timeout that is not
// "not found", and nothing started or told after dispose. Reads are answered by hand and the clock
// is the test's: nothing here waits on a machine's speed.
import { assert, test } from 'orca/testing'
import { B2cError } from './b2c'
import { createVersionProbe, VERSION_TTL_MS, type B2cVersionState } from './b2c-version'

type Read = { signal: AbortSignal; resolve: (version: string | null) => void; reject: (error: unknown) => void }

/**
 * A probe whose reads wait for the test, on a clock the test moves. A status waits for a read as
 * long as the test needs to answer it by hand; with `quick`, it answers at once what is known.
 */
function probe(options: { executable?: () => string | null; quick?: boolean } = {}) {
  const reads: Read[] = []
  let changes = 0
  let clock = 0
  let executable: () => string | null = options.executable ?? (() => '/fake/bin/b2c')
  const versions = createVersionProbe({
    executable: async () => executable(),
    read: (signal) =>
      new Promise<string | null>((resolve, reject) => {
        reads.push({ signal, resolve, reject })
      }),
    onChange: () => void changes++,
    now: () => clock,
    // Never reached by a test that answers the read by hand: nothing here is timed.
    waitMs: options.quick ? 0 : 60_000
  })
  return {
    versions,
    reads,
    changes: () => changes,
    advance: (ms: number) => void (clock += ms),
    use: (next: () => string | null) => void (executable = next)
  }
}

/** Lets every promise chained on an answered read settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
}

const FOUND: B2cVersionState = { found: true, version: '9.8.7' }
const CHECKING: B2cVersionState = { found: false, version: null, checking: true }
const timeout = () => new B2cError('b2c_timeout', { spawned: true })

test('several statuses at once start one read, and a version read is answered with none after it', async () => {
  const { versions, reads } = probe()
  const asked = [versions.state(), versions.state(), versions.state()]
  await settle()
  assert.equal(reads.length, 1, 'one process for every status that came meanwhile')
  reads[0].resolve('9.8.7')
  assert.deepEqual(await Promise.all(asked), [FOUND, FOUND, FOUND])
  assert.deepEqual(await versions.state(), FOUND)
  assert.equal(reads.length, 1, 'a version known starts no process')
})

test('a read that times out after one that answered keeps the version; nothing is told', async () => {
  const { versions, reads, changes, advance } = probe()
  const first = versions.state()
  await settle()
  reads[0].resolve('9.8.7')
  assert.deepEqual(await first, FOUND)
  // The setup's refresh reads it again, and does not answer in time: the version known is kept.
  const again = versions.state({ fresh: true })
  await settle()
  assert.equal(reads.length, 2)
  reads[1].reject(timeout())
  assert.deepEqual(await again, FOUND, 'not answering in time says nothing new of a b2c known')
  assert.deepEqual(await versions.state(), FOUND)
  assert.equal(reads.length, 2)
  // Past its age, it is answered at once and read again behind it; a timeout there keeps it too.
  advance(VERSION_TTL_MS)
  assert.deepEqual(await versions.state(), FOUND)
  assert.equal(reads.length, 3)
  reads[2].reject(timeout())
  await settle()
  assert.deepEqual(await versions.state(), FOUND)
  assert.equal(reads.length, 3, 'the timeout counts as a read: no new process until it ages again')
  assert.equal(changes(), 0)
})

test('a b2c upgraded in place is told once read again, and the panel hears of it', async () => {
  const { versions, reads, changes, advance } = probe()
  const first = versions.state()
  await settle()
  reads[0].resolve('9.8.7')
  await first
  advance(VERSION_TTL_MS)
  assert.deepEqual(await versions.state(), FOUND)
  reads[1].resolve('9.9.0')
  await settle()
  assert.equal(changes(), 1)
  assert.deepEqual(await versions.state(), { found: true, version: '9.9.0' })
})

test('a read that never answered, with no version known, is checking, then slow: never not found', async () => {
  const { versions, reads, changes } = probe({ quick: true })
  assert.deepEqual(await versions.state(), CHECKING)
  assert.deepEqual(await versions.state(), CHECKING)
  assert.equal(reads.length, 1)
  reads[0].reject(timeout())
  await settle()
  assert.equal(changes(), 1, 'the panel is told once the read ends')
  const slow = { found: false, version: null, reason: 'b2c_timeout' }
  assert.deepEqual(await versions.state(), slow)
  assert.equal(reads.length, 1, 'kept: a status does not start another half-minute process')
  // Checking again reads it again: checking until it answers, then told.
  assert.deepEqual(await versions.state({ fresh: true }), CHECKING)
  assert.equal(reads.length, 2)
  reads[1].resolve('9.8.7')
  await settle()
  assert.equal(changes(), 2)
  assert.deepEqual(await versions.state(), FOUND)
})

test('a b2c path changed reads the new b2c; a version is never answered for another executable', async () => {
  const { versions, reads, use } = probe({ quick: true })
  assert.deepEqual(await versions.state(), CHECKING)
  reads[0].resolve('9.8.7')
  await settle()
  assert.deepEqual(await versions.state(), FOUND)
  use(() => '/home/someone/tools/b2c')
  assert.deepEqual(await versions.state(), CHECKING)
  assert.equal(reads.length, 2)
  // Changed again while it reads: that read is stopped, and what it gave would not count.
  use(() => '/opt/b2c')
  assert.deepEqual(await versions.state(), CHECKING)
  assert.equal(reads.length, 3)
  assert.equal(reads[1].signal.aborted, true)
  reads[1].resolve('1.0.0')
  reads[2].resolve('2.0.0')
  await settle()
  assert.deepEqual(await versions.state(), { found: true, version: '2.0.0' })
  // Back on the first: read again, not taken from before.
  use(() => '/fake/bin/b2c')
  assert.deepEqual(await versions.state(), CHECKING)
  assert.equal(reads.length, 4)
})

test('no executable is not found at once, with no process, and forgets the version known', async () => {
  const { versions, reads, use } = probe({ quick: true })
  await versions.state()
  reads[0].resolve('9.8.7')
  await settle()
  assert.deepEqual(await versions.state(), FOUND)
  use(() => null)
  assert.deepEqual(await versions.state(), { found: false, version: null, reason: 'b2c_not_found' })
  assert.equal(reads.length, 1)
  use(() => '/fake/bin/b2c')
  assert.deepEqual(await versions.state(), CHECKING, 'installed again: read again')
})

test('no version printed and b2c failing are said as before; a refusal before a start is not kept', async () => {
  for (const [answer, reason, kept] of [
    [(read: Read) => read.resolve(null), 'no_version', false],
    [(read: Read) => read.reject(new B2cError('b2c_failed', { exitCode: 126, spawned: true })), 'b2c_failed', true],
    [(read: Read) => read.reject(new B2cError('settings_unavailable', { spawned: false })), 'settings_unavailable', false]
  ] as const) {
    const { versions, reads } = probe()
    const asked = versions.state()
    await settle()
    answer(reads[0])
    assert.deepEqual(await asked, { found: false, version: null, reason }, reason)
    const next = versions.state()
    await settle()
    assert.equal(reads.length, kept ? 1 : 2, reason)
    reads[1]?.resolve('9.8.7')
    await next
  }
})

test('after dispose the read running is stopped, nothing is told and nothing starts', async () => {
  const { versions, reads, changes } = probe({ quick: true })
  assert.deepEqual(await versions.state(), CHECKING)
  versions.dispose()
  assert.equal(reads[0].signal.aborted, true)
  reads[0].reject(new B2cError('aborted', { spawned: true }))
  await settle()
  assert.equal(changes(), 0)
  await versions.state({ fresh: true })
  assert.equal(reads.length, 1)
})
