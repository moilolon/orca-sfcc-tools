// What is known of b2c's version, for the setup view and the status line. `b2c --version` is a
// process that a loaded machine can take half a minute to answer, so it is read once per b2c and
// shared: by every `core.status` that comes while it runs, and by every one after it.
//
// - The b2c is the executable found for the `b2cPath` setting (on PATH when it is empty, through
//   PATHEXT on Windows): finding it starts no process and is done on every status, so a b2c that
//   is removed, or a path set to another one, is told by the next status. A version read for one
//   executable is never answered for another.
// - A version read is answered with no process until `VERSION_TTL_MS` passed since it was read;
//   then it is still answered at once, and read again behind it. So a b2c upgraded in place is told
//   by the setup view's refresh (`fresh`) at once, else by the first status that comes
//   `VERSION_TTL_MS` after the last read, the panel told (`onChange`) when the version changed.
// - A read that did not answer in time (`b2c_timeout`) keeps a version known for the same b2c, and
//   with none known is said as itself, never as b2c missing.
// - A status waits for a read at most `VERSION_WAIT_MS`; past it, the status answers what is known
//   (with nothing known: `checking`) and `onChange` tells the panel once the read ends with
//   something else than what was said.
// - After `dispose()` nothing more is started or told, and the read running is stopped.
import { B2cError } from './b2c'

/** How long a status waits for a read of the version before it answers what is known. */
export const VERSION_WAIT_MS = 3_000
/** How long a version read is answered with no process before it is read again, behind it. */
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
  /** A read ended after a status had answered without it, with something else than it said. */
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

/** What a read gave: a version, or why there is none. */
type Outcome = { version: string } | { reason: string }

type Known = { key: string; outcome: Outcome; at: number }

/** One read running, or ended: what it gave (`result`), and what a status said while it ran (`told`). */
type Flight = { key: string; controller: AbortController; done: Promise<void>; result: B2cVersionState | null; settled: boolean; told: B2cVersionState | null }

/**
 * The failures that are about b2c itself and so are kept like a version: it did not answer in time,
 * or failed. Any other (a refusal before a start: the settings or the folder could not be read) is
 * answered once and read again by the next status.
 */
const KEPT_FAILURES = new Set(['b2c_timeout', 'b2c_failed'])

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

  /** Starts one read for `key`, or joins the one running; a read for another b2c is stopped. */
  function readFor(key: string): Flight | null {
    if (disposed) return null
    if (flight?.key === key) return flight
    flight?.controller.abort()
    const controller = new AbortController()
    const current: Flight = { key, controller, done: Promise.resolve(), result: null, settled: false, told: null }
    current.done = deps
      .read(controller.signal)
      .then(
        (version): Outcome | null => (version ? { version } : { reason: 'no_version' }),
        (error: unknown): Outcome | null => {
          const code = error instanceof B2cError ? error.code : 'b2c_failed'
          // Stopped here (a newer read, dispose): it says nothing of b2c.
          if (code === 'aborted') return null
          // Not answering in time says nothing new of a b2c whose version is known.
          if (code === 'b2c_timeout' && known?.key === key && 'version' in known.outcome) return known.outcome
          return { reason: code }
        }
      )
      .then(async (outcome) => {
        // The b2c to run changed while it read: what it gave is not that one's.
        const still = !disposed && outcome !== null && !controller.signal.aborted && (await executable()) === key
        current.settled = true
        if (flight === current) flight = null
        // The status that waited for it is answered with it whatever happens to it here.
        current.result = outcome === null ? null : answerOf(outcome)
        if (!still || outcome === null || current.result === null) return
        const kept = 'version' in outcome || KEPT_FAILURES.has(outcome.reason)
        if (kept) known = { key, outcome, at: now() }
        else if (known?.key === key) known = null
        if (current.told !== null && !sameAnswer(current.told, current.result)) deps.onChange()
      })
    flight = current
    return current
  }

  /** Waits for `done` at most `ms`. */
  async function within(done: Promise<void>, ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([done, new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))])
    clearTimeout(timer)
  }

  return {
    async state({ fresh = false } = {}) {
      const key = await executable()
      if (key === null) {
        // Nothing to run: no process, and nothing read before is answered for it.
        flight?.controller.abort()
        known = null
        return { found: false, version: null, reason: 'b2c_not_found' }
      }
      const own = known?.key === key ? known : null
      const due = own === null || fresh || now() - own.at >= ttlMs
      const running = due ? readFor(key) : flight?.key === key ? flight : null
      // A version known is answered at once; anything else waits a little for the read.
      if (running && (own === null || fresh || !('version' in own.outcome))) await within(running.done, waitMs)
      const after = known?.key === key ? known : null
      if (running && !running.settled) {
        const answer = after && 'version' in after.outcome ? answerOf(after.outcome) : CHECKING
        running.told = answer
        return answer
      }
      if (after) return answerOf(after.outcome)
      // A read that ended with a failure that is not kept; or none could start (after dispose).
      return running?.result ?? { found: false, version: null, reason: disposed ? 'aborted' : 'b2c_failed' }
    },
    dispose() {
      disposed = true
      flight?.controller.abort()
      flight = null
    }
  }
}
