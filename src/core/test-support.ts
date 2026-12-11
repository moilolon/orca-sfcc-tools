// Shared by the tests: a fake process, an invented dw.json and settings over plain values. Every
// host and credential here is invented; hosts are under example.com.
import { EventEmitter } from 'node:events'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { constants, getPriority, setPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import type { JsonValue } from 'orca'
import { mockHost, type MockHost, type MockHostOptions, type TestWorker } from 'orca/testing'
import type { ChildLike, SpawnOptions, Spawner } from './b2c'
import { acrossOrca, answered } from './refusal'
import { createSettings, memorySettings, PROJECTS_KEY, type CoreSettings, type ProjectValues, type ScopeTarget, type Settings, type SettingsValues } from './settings'
import { createStore, type StorageSource } from './store'

/**
 * Every test process that loads this module gets a throwaway data folder of the plugin: no test
 * may read or write the person's own seen list. The name is the errors piece's override
 * (`ORCA_SFCC_TOOLS_DATA`); its data folder refuses the real folder under a test runner without it.
 */
if (!process.env.ORCA_SFCC_TOOLS_DATA) process.env.ORCA_SFCC_TOOLS_DATA = mkdtempSync(join(tmpdir(), 'sfcc-tools-data-'))

/** An invented dw.json: a sandbox, a development and a staging instance; production has no host. */
export const INVENTED_DW = {
  hostname: 'sandbox-01.example.com',
  username: 'sandbox.user@example.com',
  password: 'Invented-Sandbox-Password-1',
  'client-id': 'invented-sandbox-client-id',
  'client-secret': 'invented-sandbox-client-secret',
  'short-code': 'inventedshort',
  'tenant-id': 'invented_tenant_001',
  'hostname-dev': 'development-01.example.com',
  'client-id-dev': 'invented-dev-client-id',
  'client-secret-dev': 'invented-dev-client-secret',
  'hostname-stg': 'staging-01.example.com',
  'client-id-stg': 'invented-stg-client-id',
  'client-secret-stg': '',
  'client-id-prd': 'invented-prd-client-id',
  'client-secret-prd': 'invented-prd-client-secret',
  'code-version': 'invented_version',
  realm: 'invented-realm'
}

/** Every value of the invented file that must never leave the child's environment. */
export const SECRET_VALUES = Object.values(INVENTED_DW).filter((value) => value.length > 0)

/** Two other sandboxes of an invented file, under `configs`, as b2c reads them: each its name, host and credentials. */
export const INVENTED_CONFIGS = [
  {
    name: 'alpha',
    hostname: 'alpha-02.example.com',
    username: 'alpha.user@example.com',
    password: 'Invented-Alpha-Password-2',
    'client-id': 'invented-alpha-client-id',
    'client-secret': 'invented-alpha-client-secret'
  },
  {
    name: 'beta',
    hostname: 'beta-03.example.com',
    'client-id': 'invented-beta-client-id',
    'client-secret': 'invented-beta-client-secret'
  }
]

/** The invented file with its two other sandboxes. */
export const INVENTED_DW_WITH_CONFIGS = { ...INVENTED_DW, configs: INVENTED_CONFIGS }

/** A temporary workspace folder holding the invented dw.json. */
export function makeWorkspace(dw: Record<string, string> | string = INVENTED_DW): string {
  const root = mkdtempSync(join(tmpdir(), 'sfcc-tools-'))
  writeFileSync(join(root, 'dw.json'), typeof dw === 'string' ? dw : JSON.stringify(dw, null, 2))
  return root
}

/** The settings of one project, in memory: the defaults but for `values`. */
export function plainSettings(values: Partial<SettingsValues> = {}): Settings {
  return memorySettings(values)
}

/** The project a piece's test works on: its settings are kept under it. */
export const TEST_SCOPE = 'project:test'

/** What a mock host's storage holds for `values` to be the settings of the test's project. */
export function seededSettings(values: Partial<ProjectValues> = {}): Record<string, JsonValue> {
  return { [`core.${PROJECTS_KEY}`]: { [TEST_SCOPE]: values as Record<string, JsonValue> } }
}

/**
 * The settings as core builds them, over a worker's own storage: every target's in the test's
 * project, or in the scope `scope` gives for it (a project switch: one scope per workspace or folder).
 */
export function storedSettings(storage: StorageSource, scope: string | ((target: ScopeTarget) => string | null | undefined) = TEST_SCOPE): CoreSettings {
  // `undefined`: the project cannot be told (a failed list).
  return createSettings({
    store: createStore(storage, 'core'),
    scope: async (target = {}) => {
      const found = typeof scope === 'function' ? scope(target) : scope
      return found === undefined ? null : { scope: found, sure: true }
    }
  })
}

/** A fake stdin that keeps what it was given. */
export class FakeStdin extends EventEmitter {
  readonly written: (string | Uint8Array)[] = []
  ended = false
  write(data: string | Uint8Array): boolean {
    this.written.push(data)
    return true
  }
  end(): void {
    this.ended = true
  }
}

export class FakeChild extends EventEmitter implements ChildLike {
  /** As Node's: none for a process that never started (a script sets it so to fake one). */
  pid: number | undefined = 4242
  readonly stdin = new FakeStdin()
  readonly stdout = new EventEmitter()
  readonly stderr = new EventEmitter()
  killed = false
  kill(): boolean {
    this.killed = true
    return true
  }
  /** Writes output, then exits with `code` and closes its pipes. */
  finish(code: number, stdout = '', stderr = ''): void {
    if (stdout) this.stdout.emit('data', Buffer.from(stdout))
    if (stderr) this.stderr.emit('data', Buffer.from(stderr))
    this.emit('exit', code)
    this.emit('close', code)
  }
}

export type SpawnCall = { file: string; args: readonly string[]; options: SpawnOptions; child: FakeChild }

/** A spawner that records each call and lets `script` drive the fake process. */
export function fakeSpawner(script: (call: SpawnCall) => void = (call) => call.child.finish(0, '{}')) {
  const calls: SpawnCall[] = []
  const spawn: Spawner = (file, args, options) => {
    const call = { file, args, options, child: new FakeChild() }
    calls.push(call)
    queueMicrotask(() => script(call))
    return call.child
  }
  return { spawn, calls }
}

/**
 * A test's worker as its caller sees it across Orca: a code a handler throws that is not one of
 * the host's arrives as `action_failed` (`.orca/types/orca-worker/index.d.ts`), where the test host
 * passes any code; and a refusal the bridge answered is thrown again with its code, as `answered`
 * does for a panel. A test that expects a refusal's code passes only through the bridge.
 */
export function throughOrca<W extends Pick<TestWorker, 'request'>>(worker: W): W {
  const request = worker.request.bind(worker) as (...args: unknown[]) => Promise<unknown>
  ;(worker as { request: unknown }).request = (...args: unknown[]) =>
    answered(
      request(...args).catch((error: unknown) => {
        throw acrossOrca(error)
      })
    )
  return worker
}

/**
 * A panel test's host whose stand-ins of the worker's requests behave as Orca's bridge does: a
 * code one throws that is not the host's arrives as `action_failed`. A refusal is answered as the
 * bridged worker answers it (`refusedAnswer` of src/core/refusal.ts).
 */
export function orcaHost(options: MockHostOptions = {}): MockHost {
  const requests: Record<string, unknown> = {}
  for (const [name, answer] of Object.entries(options.requests ?? {})) {
    requests[name] =
      typeof answer === 'function'
        ? async (input: unknown) => {
            try {
              return await (answer as (input: unknown) => unknown)(input)
            } catch (error) {
              throw acrossOrca(error)
            }
          }
        : answer
  }
  return mockHost({ ...options, requests: requests as MockHostOptions['requests'] })
}

/** Fails when any invented value appears in `text`. */
export function assertNoSecrets(text: string, where: string): void {
  for (const value of SECRET_VALUES) {
    if (text.includes(value)) throw new Error(`${where} holds a value read from dw.json`)
  }
}

/** A plugin's storage in memory, holding `initial` (`core.settings`, …), as `StorageSource` reads it. */
export function memoryStorage(initial: Record<string, JsonValue> = {}): StorageSource {
  const data = new Map<string, JsonValue>(Object.entries(initial))
  return {
    get: async (key) => (data.has(key) ? (data.get(key) as JsonValue) : null),
    set: async (key, value) => void data.set(key, value),
    delete: async (key) => void data.delete(key),
    keys: async () => [...data.keys()]
  }
}

/**
 * This thread's processor time, in milliseconds; the wall clock where the runtime cannot say
 * (`process.threadCpuUsage` came with Node 23.9). The wall clock counts the time other processes
 * run; this counts only what the thread itself did, which a busy machine still slows (shared cores
 * and caches: about three times under sixteen busy processes on eight cores) but never stops.
 * Windows counts it in ticks of about 16 ms, so a bound read with it is many ticks wide.
 */
export const threadTime: () => number = (() => {
  const usage = (process as { threadCpuUsage?: () => { user: number; system: number } }).threadCpuUsage
  if (typeof usage !== 'function') return () => performance.now()
  return () => {
    const used = usage.call(process)
    return (used.user + used.system) / 1000
  }
})()

/**
 * Runs `work` with this process at high priority, then puts its priority back. While it runs, the
 * processes of a busy machine at normal priority wait for it rather than pause it, so the wall
 * clock counts this process's own time, and it never reads low: thread time does on Windows, where
 * it moves in steps of 15 to 16 ms and is sampled. Where the system refuses the priority (a user
 * may not raise it on Linux or macOS), `work` runs at the priority it has, as before. Only for a
 * short synchronous measure: a process at high priority holds a core for as long as it runs.
 */
export function atHighPriority<T>(work: () => T): T {
  let before: number | null = null
  try {
    const current = getPriority(0)
    setPriority(0, constants.priority.PRIORITY_HIGH)
    before = current
  } catch {
    // Refused: measured at the priority it has.
  }
  try {
    return work()
  } finally {
    if (before !== null) setPriority(0, before)
  }
}

/** How many rounds a time bound may take: the best counts, so one loaded moment of a busy machine fails nothing. */
export const TIMED_ROUNDS = 3
/** The pause before another round, so a loaded moment can pass. */
export const ROUND_PAUSE_MS = 500

/** What `timedRounds` found: each time's best round, how many rounds ran, and every time still over its bound. */
export type TimedRounds<K extends string> = { best: Record<K, number>; rounds: number; over: string[] }

/**
 * Holds times to their bounds by the best of up to `TIMED_ROUNDS` rounds, as the editor's latency
 * test does: `round` measures each time once (and may assert what does not depend on time); a
 * further round runs only while a time is over its bound, after `ROUND_PAUSE_MS`; each time's
 * lowest counts. Other work only ever slows a round, so a best still over its bound after them is
 * the code's. The bounds are the test's own, never raised for a busy machine: assert that `over`
 * is empty.
 */
export async function timedRounds<K extends string>(bounds: Readonly<Record<K, number>>, round: (n: number) => Promise<Record<K, number>> | Record<K, number>): Promise<TimedRounds<K>> {
  const keys = Object.keys(bounds) as K[]
  let best: Record<K, number> | null = null
  const overOf = (times: Record<K, number>) => keys.filter((key) => !(times[key] < bounds[key])).map((key) => `${key}: ${times[key].toFixed(1)} ms, over ${bounds[key]} ms`)
  let rounds = 0
  while (rounds < TIMED_ROUNDS && (best === null || overOf(best).length > 0)) {
    if (rounds > 0) await new Promise((resolve) => setTimeout(resolve, ROUND_PAUSE_MS))
    rounds++
    const times = await round(rounds)
    best = best === null ? { ...times } : (Object.fromEntries(keys.map((key) => [key, Math.min(best![key], times[key])])) as Record<K, number>)
  }
  return { best: best!, rounds, over: overOf(best!) }
}

/**
 * How long a test waits for something that comes at once on an idle machine (a state, a post, a
 * process started): the wait ends as soon as it comes, so only something that never comes waits
 * it out. Room for a loaded machine, where a test process can stand still for seconds; never a
 * measure of speed (a timed bound is `timedRounds`').
 */
export const EVENT_WAIT_MS = 20_000

/**
 * How long a test lets a real process run (a `.cmd` shim, the installed b2c), passed as its
 * `timeoutMs`: under a loaded machine one start of b2c through its shim was seen taking some 40 s.
 * The tests that pass it are about what reaches the process, not how fast it starts; a process
 * that hangs still fails them.
 */
export const PROCESS_WAIT_MS = 300_000
