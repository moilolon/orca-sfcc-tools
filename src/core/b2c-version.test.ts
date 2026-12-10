// What is known of b2c's version: one read shared, every outcome kept per executable so that no
// outcome starts another read by itself, a timeout that is not "not found", and nothing started,
// kept or told after dispose. Reads are answered by hand and the clock is the test's: nothing here
// waits on a machine's speed.
import { assert, test } from 'orca/testing'
import { B2cError, type B2cErrorCode } from './b2c'
import { createVersionProbe, VERSION_TTL_MS, type B2cVersionState } from './b2c-version'

type Read = { signal: AbortSignal; resolve: (version: string | null) => void; reject: (error: unknown) => void }

/**
 * A probe whose reads wait for the test, on a clock the test moves. A status waits for a read as
 * long as the test needs to answer it by hand; with `quick`, it answers at once what is known.
 * With `panel`, every change told makes a status at once, as the panel does on `core.changed`.
 */
function probe(options: { quick?: boolean; panel?: boolean; onChange?: () => void } = {}) {
  const reads: Read[] = []
  const answers: B2cVersionState[] = []
  let changes = 0
  let clock = 0
  let executable: () => string | null | Promise<string | null> = () => '/fake/bin/b2c'
  const versions = createVersionProbe({
    executable: async () => executable(),
    read: (signal) =>
      new Promise<string | null>((resolve, reject) => {
        reads.push({ signal, resolve, reject })
      }),
    onChange: () => {
      changes++
      if (options.panel) void versions.state().then((answer) => answers.push(answer))
      options.onChange?.()
    },
    now: () => clock,
    // Never reached by a test that answers the read by hand: nothing here is timed.
    waitMs: options.quick ? 0 : 60_000
  })
  return {
    versions,
    reads,
    answers,
    changes: () => changes,
    advance: (ms: number) => void (clock += ms),
    use: (next: () => string | null | Promise<string | null>) => void (executable = next)
  }
}

/**
 * Lets every promise chained on an answered read settle, and a status's wait of 0 ms end: a timer
 * set after it for longer fires after it, whatever the machine's speed.
 */
async function settle(): Promise<void> {
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

const FOUND: B2cVersionState = { found: true, version: '9.8.7' }
const CHECKING: B2cVersionState = { found: false, version: null, checking: true }
const failed = (code: B2cErrorCode, spawned: boolean) => new B2cError(code, { spawned })
const reason = (code: string): B2cVersionState => ({ found: false, version: null, reason: code })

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

test('review: a b2c that prints no version after the wait runs once, not back to back', async () => {
  // The panel reads the setup again on every change told, as it does on `core.changed`.
  const { versions, reads, answers, changes } = probe({ quick: true, panel: true })
  assert.deepEqual(await versions.state(), CHECKING)
  reads[0].resolve(null)
  await settle()
  assert.equal(changes(), 1, 'told once')
  assert.deepEqual(answers, [reason('no_version')], 'the panel reads the answer kept')
  for (let i = 0; i < 5; i++) assert.deepEqual(await versions.state(), reason('no_version'))
  await settle()
  assert.equal(reads.length, 1, 'no outcome starts another read')
  assert.equal(changes(), 1)
})

test('every outcome of a read is kept for its b2c: one read and at most one change over many statuses', async () => {
  // What the read ends with, and what a status answers after it.
  const outcomes: [string, (read: Read) => void, B2cVersionState][] = [
    ['a version', (read) => read.resolve('9.8.7'), FOUND],
    ['no version', (read) => read.resolve(null), reason('no_version')],
    ['a timeout, none known', (read) => read.reject(failed('b2c_timeout', true)), reason('b2c_timeout')],
    ['an exit that fails', (read) => read.reject(new B2cError('b2c_failed', { exitCode: 126, spawned: true })), reason('b2c_failed')],
    ['a process that could not start', (read) => read.reject(failed('b2c_failed', false)), reason('b2c_failed')],
    ['b2c gone between finding and starting it', (read) => read.reject(failed('b2c_not_found', false)), reason('b2c_not_found')],
    ['a refusal before the spawn: settings', (read) => read.reject(failed('settings_unavailable', false)), reason('settings_unavailable')],
    ['a refusal before the spawn: folder', (read) => read.reject(failed('config_root_refused', false)), reason('config_root_refused')],
    ['no folder to run in', (read) => read.reject(failed('cwd_not_found', false)), reason('cwd_not_found')],
    ['aborted, though not stopped here', (read) => read.reject(failed('aborted', true)), reason('aborted')],
    ['a throw that is no B2cError', (read) => read.reject(new Error('unexpected')), reason('b2c_failed')]
  ]
  for (const [name, end, after] of outcomes) {
    // Answered after the status: it said `checking`, so the panel is told once.
    const late = probe({ quick: true, panel: true })
    assert.deepEqual(await late.versions.state(), CHECKING, name)
    end(late.reads[0])
    await settle()
    for (let i = 0; i < 5; i++) assert.deepEqual(await late.versions.state(), after, name)
    await settle()
    assert.deepEqual([late.reads.length, late.changes()], [1, 1], `${name}: one read, one change`)
    assert.deepEqual(late.answers, [after], name)
    // Answered within the wait: said by the status itself, nothing told.
    const early = probe()
    const asked = early.versions.state()
    await settle()
    end(early.reads[0])
    assert.deepEqual(await asked, after, name)
    for (let i = 0; i < 5; i++) await early.versions.state()
    assert.deepEqual([early.reads.length, early.changes()], [1, 0], `${name}: one read, nothing told`)
    // What starts the next read: the setup's refresh, or the answer's age.
    const refreshed = early.versions.state({ fresh: true })
    await settle()
    assert.equal(early.reads.length, 2, `${name}: read again on a refresh`)
    early.reads[1].resolve('9.8.7')
    assert.deepEqual(await refreshed, FOUND, name)
    early.advance(VERSION_TTL_MS)
    assert.deepEqual(await early.versions.state(), FOUND, name)
    assert.equal(early.reads.length, 3, `${name}: read again once old`)
  }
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
  reads[1].reject(failed('b2c_timeout', true))
  assert.deepEqual(await again, FOUND, 'not answering in time says nothing new of a b2c known')
  assert.deepEqual(await versions.state(), FOUND)
  assert.equal(reads.length, 2)
  // Past its age, it is answered at once and read again behind it; a timeout there keeps it too.
  advance(VERSION_TTL_MS)
  assert.deepEqual(await versions.state(), FOUND)
  assert.equal(reads.length, 3)
  reads[2].reject(failed('b2c_timeout', true))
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
  reads[0].reject(failed('b2c_timeout', true))
  await settle()
  assert.equal(changes(), 1, 'the panel is told once the read ends')
  assert.deepEqual(await versions.state(), reason('b2c_timeout'))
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

test('a read whose b2c changed while it ran keeps nothing and tells the panel, which reads the new one once', async () => {
  const { versions, reads, answers, changes, use } = probe({ quick: true, panel: true })
  assert.deepEqual(await versions.state(), CHECKING)
  // The path changes and no status sees it before the read ends.
  use(() => '/opt/b2c')
  reads[0].resolve('9.8.7')
  await settle()
  assert.equal(changes(), 1, 'the panel does not stay on checking')
  assert.deepEqual(answers, [CHECKING], 'it reads the new b2c')
  assert.equal(reads.length, 2)
  reads[1].resolve('2.0.0')
  await settle()
  assert.equal(changes(), 2)
  assert.deepEqual(await versions.state(), { found: true, version: '2.0.0' })
  assert.equal(reads.length, 2)
})

test('a status waiting for a read stopped by a change of path answers the new b2c, never a failure', async () => {
  const { versions, reads, use } = probe()
  const waiting = versions.state()
  await settle()
  use(() => '/opt/b2c')
  const other = versions.state()
  await settle()
  assert.equal(reads[0].signal.aborted, true)
  reads[0].reject(failed('aborted', true))
  await settle()
  reads[1].resolve('2.0.0')
  assert.deepEqual(await waiting, { found: true, version: '2.0.0' })
  assert.deepEqual(await other, { found: true, version: '2.0.0' })
  assert.equal(reads.length, 2)
})

test('b2c gone, then back before the read stopped has settled: a new read, never the stopped one joined', async () => {
  const { versions, reads, changes, use } = probe({ quick: true })
  assert.deepEqual(await versions.state(), CHECKING)
  use(() => null)
  assert.deepEqual(await versions.state(), reason('b2c_not_found'))
  assert.equal(reads[0].signal.aborted, true)
  use(() => '/fake/bin/b2c')
  assert.deepEqual(await versions.state(), CHECKING)
  assert.equal(reads.length, 2, 'the stopped read is not joined')
  reads[0].reject(failed('aborted', true))
  reads[1].resolve('9.8.7')
  await settle()
  assert.deepEqual(await versions.state(), FOUND)
  assert.ok(changes() >= 1, 'the panel is told')
})

test('no executable is not found at once, with no process, and forgets the version known', async () => {
  const { versions, reads, use } = probe({ quick: true })
  await versions.state()
  reads[0].resolve('9.8.7')
  await settle()
  assert.deepEqual(await versions.state(), FOUND)
  use(() => null)
  assert.deepEqual(await versions.state(), reason('b2c_not_found'))
  assert.equal(reads.length, 1)
  use(() => '/fake/bin/b2c')
  assert.deepEqual(await versions.state(), CHECKING, 'installed again: read again')
})

test('after dispose the read running is stopped, nothing is told and nothing starts', async () => {
  const { versions, reads, changes } = probe({ quick: true })
  assert.deepEqual(await versions.state(), CHECKING)
  versions.dispose()
  assert.equal(reads[0].signal.aborted, true)
  reads[0].reject(failed('aborted', true))
  await settle()
  assert.equal(changes(), 0)
  await versions.state({ fresh: true })
  assert.equal(reads.length, 1)
})

test('a dispose that lands while a read is checked keeps nothing and tells nothing; a post that throws is caught', async () => {
  let release: (key: string) => void = () => {}
  const { versions, reads, changes, use } = probe({ quick: true })
  assert.deepEqual(await versions.state(), CHECKING)
  // The read ends; the check of its executable waits until the worker is gone.
  use(() => new Promise<string>((resolve) => (release = resolve)))
  reads[0].resolve('9.8.7')
  await settle()
  versions.dispose()
  release('/fake/bin/b2c')
  await settle()
  assert.equal(changes(), 0, 'nothing told to a host that is gone')
  // A host whose post throws: the read still ends, and no status throws.
  const throwing = probe({
    quick: true,
    onChange: () => {
      throw new Error('host gone')
    }
  })
  assert.deepEqual(await throwing.versions.state(), CHECKING)
  throwing.reads[0].resolve('9.8.7')
  await settle()
  assert.equal(throwing.changes(), 1)
  assert.deepEqual(await throwing.versions.state(), FOUND)
})
