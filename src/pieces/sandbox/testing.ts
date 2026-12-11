// Fakes the sandbox piece's tests share: a b2c runner that records every command and lets a test
// hold a deploy or end a watcher, timers a test moves by hand, and storage and a workspace host
// over plain values. Only tests import this file. Every value is invented; hosts are under
// example.com.
import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import { B2cError, type B2c, type B2cEvent, type ConfigChoice, type Exit, type InstancesState, type RunOptions, type RunResult, type Running, type StartOptions } from '../../core/b2c'
import { createStore, type Store } from '../../core/store'
import { createWorkspaces, listWorkspaces } from '../../core/workspaces'
import type { Workspaces } from '../../core/piece'
import type { Listing } from './ownership'
import type { Timers } from './status'

export const SANDBOX_HOST = 'sandbox-01.example.com'

export const READY: InstancesState = { config: 'ok', instances: { sandbox: 'ready', development: 'absent', staging: 'absent', production: 'absent' } }
export const MISSING: InstancesState = { config: 'missing', instances: { sandbox: 'absent', development: 'absent', staging: 'absent', production: 'absent' } }

/**
 * The dw.json of each folder, as `configRoot()` names one: only its sandbox host. With it, a
 * FakeB2c reads its state, its host and its credentials from the folder a call names
 * (`configRoot` option), else from the one `configRoot()` answers at that call, as the real
 * runner does; a folder with none has no dw.json. `mains` gives a worktree's main checkout, whose
 * dw.json it reads when it has none of its own. With `known`, a named folder that is neither one
 * of those nor the main checkout of one is refused (`config_root_refused`), as the runner refuses
 * a folder that is not a listed local workspace.
 */
export type ConfigFiles = {
  configRoot: () => Promise<string | null>
  hosts: Record<string, string>
  mains?: Record<string, string>
  known?: () => Promise<string[]>
}

/** For `assert.rejects`: the error carries this code. */
export function coded(code: string): (error: unknown) => boolean {
  return (error) => !!error && typeof error === 'object' && (error as { code?: unknown }).code === code
}

/** Lets pending promise callbacks run. */
export async function settle(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve))
}

type Deferred = { promise: Promise<RunResult>; resolve(json?: unknown): void; reject(code: string): void; args: string[]; options: RunOptions; host: string }

export class FakeRunning implements Running {
  stopped = false
  private finish!: (exit: Exit) => void
  readonly exited = new Promise<Exit>((resolve) => (this.finish = resolve))
  constructor(
    readonly args: readonly string[],
    readonly options: StartOptions
  ) {}
  /** b2c prints a JSON line on stderr. */
  emit(json: unknown): void {
    if (!this.stopped) this.options.onEvent?.({ json } as B2cEvent)
  }
  /** The process ends by itself. */
  exit(exitCode = 1, reason?: Exit['reason']): void {
    this.finish({ exitCode, stopped: false, ...(reason ? { reason } : {}) })
  }
  write(): boolean {
    return false
  }
  end(): void {}
  stop(): void {
    this.stopped = true
    this.finish({ exitCode: null, stopped: true })
  }
}

/**
 * b2c 2.11.0's message, as the runner hands it on (`detail`), when `code deploy --activate` finds
 * the version active (seen on a real sandbox): its own words, then Salesforce's.
 */
export function activeRefusal(version: string): string {
  return `Deployment failed: Cartridges were deployed, but code version "${version}" could not be activated: The code version '${version}' is active and can't be changed.`
}

/** A code version as `code list` gives it: its time only when a test gives one. */
export type FakeVersion = { id: string; active: boolean; lastModificationTime?: string }

export class FakeB2c implements B2c {
  readonly runs: { args: string[]; options: RunOptions; root?: string | null; host?: string }[] = []
  /** Reads dw.json per folder instead of `state` (see `ConfigFiles`). */
  files: ConfigFiles | null = null
  readonly watchers: FakeRunning[] = []
  readonly held: Deferred[] = []
  state: InstancesState = READY
  /** What `sandbox list` answers, or the code it fails with. */
  sandboxList: unknown | { fail: string } = { data: [{ id: 'aaaaaaaa-1111-2222-3333-444444444444', state: 'started', hostName: SANDBOX_HOST, createdAt: '2024-01-02T03:04:05Z' }] }
  /** The code versions on each sandbox, by host in lower case: a call reads those of its own sandbox. */
  readonly onSandbox = new Map<string, FakeVersion[]>()
  /** The code versions of the sandbox `sandboxHost` names, as `code list` answers on it. */
  get codeVersions(): FakeVersion[] {
    return this.versionsOn(this.sandboxHost)
  }
  set codeVersions(list: FakeVersion[]) {
    this.onSandbox.set(this.sandboxHost.toLowerCase(), list)
  }
  versionsOn(host: string): FakeVersion[] {
    const key = host.toLowerCase()
    let list = this.onSandbox.get(key)
    if (!list) this.onSandbox.set(key, (list = []))
    return list
  }
  /** What happens right after a command of these first words answered well: a test changes the world between two calls. */
  after = new Map<string, () => void>()
  /** Commands whose first words are here wait for the test; others answer at once. */
  hold = new Set<string>()
  /**
   * Commands the runner refuses before starting a process, by their first words, with a code
   * (`spawned` false, as the runner says it).
   */
  refuse = new Map<string, string>()
  /** Commands that fail, by their first words, with a code, after their process ran. */
  fail = new Map<string, string>()
  /** What a command does on the sandbox before it fails (`fail`): a delete that times out goes on. */
  sideEffects = new Map<string, (args: readonly string[]) => void>()
  /** Whether `code deploy --activate` of the version already active fails as b2c's SCAPI backend does. */
  refuseActiveActivation = false
  /** The workspace folders that have a configuration file. */
  configured = new Set<string>()
  /** The workspace folders whose check for a configuration file never answers (a drive gone). */
  unanswered = new Set<string>()
  /** The sandbox host when no `files` are given: changed by `changeSandbox`. */
  sandboxHost = SANDBOX_HOST
  /** The names `configs` lists and the one chosen, as `instances()` gives them. */
  sandboxChoice: { names: string[]; chosen: string | null } = { names: [], chosen: null }
  private readonly sandboxListeners = new Set<() => void>()

  /** As the runner: the id of the sandbox host the call's dw.json names; here the host, marked. */
  async sandboxId(options: ConfigChoice = {}): Promise<string | null> {
    const host = this.files ? (await this.fileHost(options).catch(() => ({ host: undefined }))).host : this.sandboxHost
    return host ? `id:${host.toLowerCase()}` : null
  }

  async chooseSandbox(name: string | null): Promise<void> {
    if (name !== null && !this.sandboxChoice.names.includes(name)) throw new B2cError('sandbox_not_found')
    if (this.sandboxChoice.chosen === name) return
    this.sandboxChoice = { ...this.sandboxChoice, chosen: name }
    this.tellSandboxChanged()
  }

  onSandboxChanged(listener: () => void): { dispose(): void } {
    this.sandboxListeners.add(listener)
    return { dispose: () => void this.sandboxListeners.delete(listener) }
  }

  /**
   * Another sandbox is chosen: its host from now on (in `files` mode, the host of the folder
   * `root`), and every listener told, as the runner tells them.
   */
  changeSandbox(host: string, root?: string): void {
    if (this.files && root !== undefined) this.files.hosts[root] = host
    else this.sandboxHost = host
    this.tellSandboxChanged()
  }

  private tellSandboxChanged(): void {
    for (const listener of [...this.sandboxListeners]) listener()
  }

  async hasConfig(root: string): Promise<boolean> {
    if (this.unanswered.has(root)) return new Promise<boolean>(() => undefined)
    return this.configured.has(root)
  }

  private matches(args: readonly string[], key: string): boolean {
    return args.slice(0, key.split(' ').length).join(' ') === key
  }

  commands(): string[] {
    return this.runs.map((run) => run.args.join(' '))
  }

  /** The sandbox host of the dw.json a call reads, in `files` mode; undefined when there is none. */
  private async fileHost(choice: ConfigChoice = {}): Promise<{ root: string | null; host: string | undefined }> {
    if (typeof choice.configRoot === 'string') await this.checkRoot(choice.configRoot)
    const root = choice.configRoot !== undefined ? choice.configRoot : this.files ? await this.files.configRoot() : null
    if (root === null || !this.files) return { root, host: undefined }
    const main = this.files.mains?.[root]
    return { root, host: this.files.hosts[root] ?? (main !== undefined ? this.files.hosts[main] : undefined) }
  }

  /** As the runner: a named folder must be a known one or the main checkout of one. */
  private async checkRoot(root: string): Promise<void> {
    if (!this.files?.known) return
    const known = await this.files.known()
    if (known.includes(root) || known.some((folder) => this.files?.mains?.[folder] === root)) return
    throw new B2cError('config_root_refused')
  }

  async configFolder(root: string): Promise<string | null> {
    if (!this.files) return root
    await this.checkRoot(root)
    if (this.files.hosts[root] !== undefined) return root
    const main = this.files.mains?.[root]
    return main !== undefined && this.files.hosts[main] !== undefined ? main : null
  }

  async run(args: readonly string[], options: RunOptions = {}): Promise<RunResult> {
    // Recorded at once, in the order called; the folder its dw.json came from once it is read.
    const record: (typeof this.runs)[number] = { args: [...args], options }
    this.runs.push(record)
    // A named folder is recorded at once, so a call not awaited still shows which it named.
    if (this.files && options.configRoot !== undefined) record.root = options.configRoot
    await this.expect(record, options)
    if (this.files) {
      const { root, host } = await this.fileHost(options)
      record.root = root
      // The runner refuses a role that dw.json does not configure, before starting anything.
      if (options.role === 'sandbox' && host === undefined) throw new B2cError('role_not_configured', { spawned: false })
    }
    const host = this.files ? ((await this.fileHost(options).catch(() => ({ host: undefined }))).host ?? this.sandboxHost) : this.sandboxHost
    record.host = host
    for (const [key, code] of this.refuse) if (this.matches(args, key)) throw new B2cError(code as never, { spawned: false })
    for (const [key, code] of this.fail) {
      if (!this.matches(args, key)) continue
      for (const [effectKey, effect] of this.sideEffects) if (this.matches(args, effectKey)) effect(args)
      throw new B2cError(code as never, { spawned: true })
    }
    if ([...this.hold].some((key) => this.matches(args, key))) {
      let resolve!: (json?: unknown) => void
      let reject!: (code: string) => void
      const promise = new Promise<RunResult>((ok, ko) => {
        resolve = (json) => ok({ stdout: '', stderr: '', json })
        reject = (code) => ko(new B2cError(code as never, { spawned: true }))
      })
      options.signal?.addEventListener('abort', () => reject('aborted'))
      this.held.push({ promise, resolve, reject, args: [...args], options, host })
      return promise
    }
    let json: unknown
    if (this.matches(args, 'sandbox list')) {
      const list = this.sandboxList
      if (list && typeof list === 'object' && 'fail' in list) throw new B2cError((list as { fail: string }).fail as never)
      json = list
    }
    if (this.matches(args, 'code list')) json = { data: this.versionsOn(host).map((v) => ({ ...v })) }
    if (this.matches(args, 'code deploy') && args.includes('--activate')) {
      const version = args[args.indexOf('--code-version') + 1]
      // As b2c's SCAPI backend: the cartridges go up, then the activation of an active version is refused.
      if (this.refuseActiveActivation && this.versionsOn(host).some((v) => v.id === version && v.active)) {
        throw new B2cError('b2c_failed', { exitCode: 2, detail: activeRefusal(version) })
      }
      this.activateOn(host, version)
    }
    if (this.matches(args, 'code activate')) this.activateOn(host, args[2])
    if (this.matches(args, 'code delete')) this.onSandbox.set(host.toLowerCase(), this.versionsOn(host).filter((v) => v.id !== args[2]))
    for (const [key, effect] of this.after) if (this.matches(args, key)) effect()
    return { stdout: '', stderr: '', json }
  }

  /**
   * As the runner: an expected sandbox is checked on the configuration of this very call, and a
   * call refused so never starts: its record is taken out of the runs.
   */
  private async expect(record: (typeof this.runs)[number], options: RunOptions): Promise<void> {
    if (options.sandboxId === undefined || options.sandboxId === (await this.sandboxId(options))) return
    this.runs.splice(this.runs.indexOf(record), 1)
    throw new B2cError('sandbox_changed', { spawned: false })
  }

  /** What a successful activation does on the sandbox of `sandboxHost`. */
  activate(version: string): void {
    this.activateOn(this.sandboxHost, version)
  }

  /** What a successful activation does on the sandbox of `host`. */
  activateOn(host: string, version: string): void {
    const list = this.versionsOn(host)
    if (!list.some((v) => v.id === version)) list.push({ id: version, active: false })
    this.onSandbox.set(
      host.toLowerCase(),
      list.map((v) => ({ ...v, active: v.id === version }))
    )
  }

  /** Ends the oldest held command well (activating a held deploy's version) or with a code. */
  release(index = 0, code?: string): void {
    const held = this.held[index]
    if (!held) throw new Error('nothing held')
    if (code) held.reject(code)
    else {
      if (held.args[0] === 'code' && held.args[1] === 'deploy') this.activateOn(held.host, held.args[held.args.indexOf('--code-version') + 1])
      held.resolve(undefined)
    }
  }

  async start(args: readonly string[], options: StartOptions = {}): Promise<Running> {
    const record: (typeof this.runs)[number] = { args: [...args], options }
    this.runs.push(record)
    await this.expect(record, options)
    const running = new FakeRunning(args, options)
    this.watchers.push(running)
    return running
  }

  async version(): Promise<string | null> {
    return '2.11.0'
  }
  async instances(options: ConfigChoice = {}): Promise<InstancesState> {
    if (this.files) return { ...((await this.fileHost(options)).host === undefined ? MISSING : READY), sandbox: { ...this.sandboxChoice } }
    return { ...this.state, sandbox: { ...this.sandboxChoice } }
  }
  async mask(text: string): Promise<string> {
    return text
  }
  async isHost(role: string, value: unknown, options: ConfigChoice = {}): Promise<boolean> {
    const host = this.files ? (await this.fileHost(options).catch(() => ({ host: undefined }))).host : this.sandboxHost
    return role === 'sandbox' && typeof value === 'string' && host !== undefined && value.toLowerCase() === host
  }
}

export class FakeTimers implements Timers {
  time = 1_000_000
  private next = 1
  private readonly pending = new Map<number, { at: number; fn: () => void }>()
  now(): number {
    return this.time
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++
    this.pending.set(id, { at: this.time + ms, fn })
    return id
  }
  clearTimeout(handle: unknown): void {
    this.pending.delete(handle as number)
  }
  /** Moves the clock and runs every timer that falls due, in order. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms
    for (;;) {
      const due = [...this.pending.entries()].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      this.pending.delete(due[0])
      this.time = Math.max(this.time, due[1].at)
      due[1].fn()
      await settle()
    }
    this.time = end
    await settle()
  }
}

export function memoryStorage(initial: Record<string, JsonValue> = {}) {
  const data = new Map<string, JsonValue>(Object.entries(initial))
  return {
    data,
    source: {
      get: async (key: string) => data.get(key) ?? null,
      set: async (key: string, value: JsonValue) => void data.set(key, value),
      delete: async (key: string) => void data.delete(key),
      keys: async () => [...data.keys()]
    }
  }
}

export type Listed = { id: string; kind: 'worktree' | 'folder'; name: string; path: string; branch: string | null; hostId: string | null; projectId?: string | null }

export const SHOP: Listed = { id: 'w-shop', kind: 'worktree', name: 'Shop', path: 'C:/work/shop', branch: 'main', hostId: 'local' }
export const FIX: Listed = { id: 'w-fix', kind: 'worktree', name: 'Checkout Fix', path: 'C:/work/checkout-fix', branch: 'fix', hostId: 'local' }
export const REMOTE: Listed = { id: 'w-remote', kind: 'folder', name: 'Shop on a server', path: '/srv/shop', branch: null, hostId: 'ssh:build-01' }

/**
 * A workspace host whose list and focus a test changes, the real core workspaces over it, and the
 * list with its completeness as the worker reads it. `truncated` cuts the list short, `listFails`
 * makes it fail, `listHangs` makes it never answer, `hidden` names the hidden projects, and
 * `holdList()` keeps the next list (only that one) waiting until the test lets
 * it go.
 * `focusReads` counts every time anything asked which workspace is focused.
 */
export function fakeWorkspaces(listed: Listed[] = [SHOP, FIX, REMOTE], storage = memoryStorage()) {
  const state = { listed, focused: null as string | null, truncated: false, listFails: false, listHangs: false, hidden: [] as string[] | null, focusReads: 0 }
  let held: Promise<void> | null = null
  const host = {
    call: async (method: string) => {
      if (method === 'workspace.list') {
        if (held) {
          // Only the next list waits; the ones after it answer at once.
          const wait = held
          held = null
          await wait
        }
        if (state.listHangs) await new Promise<never>(() => {})
        if (state.listFails) throw new Error('unavailable')
        return { workspaces: state.listed, truncated: state.truncated }
      }
      if (method === 'workspace.readContext') {
        state.focusReads++
        return state.focused ? { workspaceId: state.focused, branch: '', displayName: '', terminals: [] } : null
      }
      throw new Error(`unexpected host call: ${method}`)
    }
  } as unknown as OrcaWorkerApi['host']
  const workspaces: Workspaces = createWorkspaces(host, createStore(storage.source, 'core'))
  return {
    state,
    workspaces,
    storage,
    /** The list as the worker reads it, with the hidden projects of `state.hidden`. */
    listing: async (signal?: AbortSignal): Promise<Listing> => ({ ...(await listWorkspaces(host, { signal })), hidden: state.hidden }),
    /** Holds the next list until the returned function is called. */
    holdList(): () => void {
      let release!: () => void
      held = new Promise<void>((resolve) => (release = resolve))
      return () => release()
    }
  }
}

export function pieceStore(storage = memoryStorage()): Store {
  return createStore(storage.source, 'sandbox')
}
