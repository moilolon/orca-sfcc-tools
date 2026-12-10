// What is known of b2c's version, for the setup view and the status line. `b2c --version` is a
// process that a loaded machine can take half a minute to answer, so it is read once per b2c and
// shared: by every `core.status` that comes while it runs, and by every one after it.
//
// - The b2c is the executable found for the `b2cPath` setting (on PATH when it is empty, through
//   PATHEXT on Windows): finding it starts no process and is done on every status, so a b2c that
//   is removed, or a path set to another one, is told by the next status. What was read for one
//   executable is never answered for another.
// - **No outcome of a read starts another read.** Whatever a read ends with (a version, no version,
//   a timeout, a failure, a refusal before its process started) is kept as the answer for that
//   executable. A read starts only when something asks on purpose: no answer kept for the
//   executable found now (the first status, or a b2c path changed), the setup's refresh (`fresh`),
//   or an answer older than `VERSION_TTL_MS`, which is still answered at once and read again behind
//   it. So a b2c upgraded in place is told by the refresh at once, else by the first status
//   `VERSION_TTL_MS` after the last read, the panel told (`onChange`) when the version changed.
// - A read that did not answer in time (`b2c_timeout`) keeps a version known for the same b2c, and
//   with none known is said as itself, never as b2c missing.
// - A read stopped (the b2c path changed, b2c gone) or whose executable changed while it ran keeps
//   nothing: a status waiting for it asks again for the b2c found now, and a status that had said
//   `checking` for it is told to read again, so the panel never stays on it.
// - A status waits for a read at most `VERSION_WAIT_MS`; past it, the status answers what is known
//   (with nothing known: `checking`) and `onChange` tells the panel once the read ends with
//   something else than what was said.
// - After `dispose()` nothing more is started, kept or told, and the read running is stopped.
import { B2cError } from './b2c'

/** How long a status waits for a read of the version before it answers what is known. */
export const VERSION_WAIT_MS = 3_000
/** How long an answer read is given with no process before it is read again, behind it. */
export const VERSION_TTL_MS = 15 * 60_000

/**
 * What the panel is told of b2c: `found` once `--version` printed a version (kept while the same
 * b2c does not answer in time); else `reason` says why, or `checking` that a first read runs.
 */
export type B2cVersionState = { found: boolean; version: string | null; reason?: string; checking?: boolean }

export type VersionDeps = {
  /** The executable the b2c to run is, found without starting it; null when there is none. */
  executable: () => Promise<string | null>
  /** One `b2c --version`, stopped when `signal` aborts: its version, null when it printed none. */
  read: (signal: AbortSignal) => Promise<string | null>
  /** The panel should read the setup again: a read ended with something else than a status said. */
  onChange: () => void
  now?: () => number
  waitMs?: number
  ttlMs?: number
}

export type VersionProbe = {
  /** What is known now, read when it has to be; `fresh` reads it again (the setup's refresh). Never throws. */
  state(options?: { fresh?: boolean }): Promise<B2cVersionState>
  dispose(): void
}

/** What a read gave: a version, or why there is none (the code of its failure). */
type Outcome = { version: string } | { reason: string }

type Known = { key: string; outcome: Outcome; at: number }

/** One read, running or ended: whether what it gave was kept, and what a status said while it ran. */
type Flight = { key: string; controller: AbortController; done: Promise<void>; settled: boolean; kept: boolean; told: B2cVersionState | null }

function answerOf(outcome: Outcome): B2cVersionState {
  return 'version' in outcome ? { found: true, version: outcome.version } : { found: false, version: null, reason: outcome.reason }
}

function sameAnswer(a: B2cVersionState, b: B2cVersionState): boolean {
  return a.found === b.found && a.version === b.version && (a.reason ?? null) === (b.reason ?? null) && !!a.checking === !!b.checking
}

const CHECKING: B2cVersionState = { found: false, version: null, checking: true }

export function createVersionProbe(deps: VersionDeps): VersionProbe {
  const now = deps.now ?? Date.now
  const waitMs = deps.waitMs ?? VERSION_WAIT_MS
  const ttlMs = deps.ttlMs ?? VERSION_TTL_MS
  let known: Known | null = null
  let flight: Flight | null = null
  let disposed = false

  async function executable(): Promise<string | null> {
    try {
      return await deps.executable()
    } catch {
      return null
    }
  }

  /** Tells the panel to read the setup again; never after dispose, and a post that throws is dropped. */
  function tell(): void {
    if (disposed) return
    try {
      deps.onChange()
    } catch {
      // The panel reads the setup again on its next open.
    }
  }

  /** Stops the read running, if any. */
  function stop(): void {
    flight?.controller.abort()
    flight = null
  }

  /** What one read ended with; null when it was stopped here, which says nothing of b2c. */
  async function outcomeOf(key: string, signal: AbortSignal): Promise<Outcome | null> {
    try {
      const version = await deps.read(signal)
      return version ? { version } : { reason: 'no_version' }
    } catch (error) {
      const code = error instanceof B2cError ? error.code : 'b2c_failed'
      if (signal.aborted) return null
      // Not answering in time says nothing new of a b2c whose version is known.
      if (code === 'b2c_timeout' && known?.key === key && 'version' in known.outcome) return known.outcome
      return { reason: code }
    }
  }

  /** Starts one read for `key`, or joins the one running for it; a read for another b2c is stopped. */
  function readFor(key: string): Flight | null {
    if (disposed) return null
    if (flight && flight.key === key && !flight.controller.signal.aborted) return flight
    stop()
    const controller = new AbortController()
    const current: Flight = { key, controller, done: Promise.resolve(), settled: false, kept: false, told: null }
    current.done = (async () => {
      const outcome = await outcomeOf(key, controller.signal)
      // Kept only for the executable it ran, while it still is the one to run.
      const same = outcome !== null && !disposed && !controller.signal.aborted && (await executable()) === key
      current.settled = true
      if (flight === current) flight = null
      if (disposed) return
      if (!same || outcome === null || controller.signal.aborted) {
        // Stopped, or the b2c changed meanwhile: nothing kept. A status that said `checking` for
        // it is told, so the panel asks for the b2c found now and does not stay on it.
        if (current.told !== null) tell()
        return
      }
      known = { key, outcome, at: now() }
      current.kept = true
      if (current.told !== null && !sameAnswer(current.told, answerOf(outcome))) tell()
    })()
    flight = current
    return current
  }

  /** Waits for `done` at most `ms`. */
  async function within(done: Promise<void>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([done, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))])
    clearTimeout(timer)
  }

  /** What is kept for `key`, if anything. */
  function keptFor(key: string): Known | null {
    return known?.key === key ? known : null
  }

  async function answer(fresh: boolean, again: boolean): Promise<B2cVersionState> {
    if (disposed) return CHECKING
    const key = await executable()
    if (disposed) return CHECKING
    if (key === null) {
      // Nothing to run: no process, and nothing read before is answered for it.
      stop()
      known = null
      return { found: false, version: null, reason: 'b2c_not_found' }
    }
    const own = keptFor(key)
    const due = own === null || fresh || now() - own.at >= ttlMs
    const running = due ? readFor(key) : flight?.key === key && !flight.controller.signal.aborted ? flight : null
    // A version known is answered at once; anything else waits a little for the read.
    if (running && (own === null || fresh || !('version' in own.outcome))) await within(running.done, waitMs)
    if (disposed) return CHECKING
    const after = keptFor(key)
    if (running && !running.settled) {
      const said = after && 'version' in after.outcome ? answerOf(after.outcome) : CHECKING
      running.told = said
      return said
    }
    if (after && (running === null || running.kept)) return answerOf(after.outcome)
    // The read was stopped or the b2c changed while it ran: asked once more for the b2c found now;
    // past that, `checking`, and the panel told to ask again.
    if (!again) return answer(false, true)
    tell()
    return CHECKING
  }

  return {
    async state({ fresh = false } = {}) {
      try {
        return await answer(fresh, false)
      } catch {
        return CHECKING
      }
    },
    dispose() {
      disposed = true
      stop()
    }
  }
}
