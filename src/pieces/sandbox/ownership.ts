// Which workspace uploads, and how far it got. Exactly one workspace uploads, the one picked by
// hand; it never follows the focused workspace (nothing here reads or listens to focus).
//
//   none ──pick──▶ deploying ──deployed──▶ watching ⇄ uploading
//                     │                       │
//                     └──failed──▶ failed ◀───┘ (the watcher ended by itself)
//
// Picking deploys the whole workspace to its own code version and activates it, then keeps
// uploading its changes with `code watch`. Picking another workspace stops the first one's
// watcher and abandons its deploy. Releasing stops the watcher and leaves the version active.
//
// Every change of ownership (restore, pick, redeploy, release, removal, a deploy ending) runs
// through one queue, so none interleaves with another and there is never more than one watcher.
// Every wait inside a queued step is bounded (a host call by `HOST_TIMEOUT_MS`, a b2c call by its
// own timeout), so a step that hangs fails with a worded reason and the queue moves on. Release
// never waits: it stops the watcher at once and cancels the picks, redeploys and restore queued
// or running before it; only the storage it clears waits its turn. After `dispose()` no queued
// step starts, and a running one stops at its next wait: nothing is deployed or activated.
//
// A code version is deleted only when its workspace's `workspace.removed` event arrives, or when
// a person deletes a version left behind by hand: a workspace missing from a list is never taken
// as removed. The active version cannot be deleted, so it waits until another one is active.
// A version is deleted only with the dw.json of its own workspace: the folder that file was read
// from when the workspace was picked (its root, or its main checkout's), kept with its version.
// Every call of its deletion names that folder. When there is none, or it no longer holds a ready
// sandbox role (a removed worktree whose file went with it), nothing is deleted: the version stays
// queued, shown as not deletable, until a person forgets it. Never with the focused workspace's
// file: that may name another sandbox, which may hold a version of the same name.
//
// Whether each workspace's last full deploy ended is stored, always before the owner: a version
// whose deploy failed or was cut short by a restart is never reloaded, and after a restart it
// shows as needing a deploy instead of being watched.
//
// Each deploy is kept with the id of the sandbox it went to (`b2c.sandboxId`: a salted hash of
// its host, never the host), and a queued version with it. A version is deleted only while the
// sandbox role of its folder's dw.json still has that id; otherwise (another sandbox chosen, the
// file's host changed, or a version an older worker kept with no id, which nothing proves is on
// that sandbox) it stays queued, shown as not deletable, like one whose file is gone. Choosing
// another sandbox while a workspace uploads stops its watcher and deploy: the workspace shows that
// a deploy is needed (`sandbox_changed`), and a restart never watches a version deployed elsewhere.
//
// A version may have a copy on several sandboxes: a queued version keeps the ids of every sandbox
// a copy of it is left on (`pendingSandboxes`, a list per version; one id as an older worker kept
// it is read as a list of one). When a workspace deploys (or starts deploying) on a sandbox, the
// copies of its version shown its own on other sandboxes are queued there; one queued on the
// sandbox it now deploys to is taken out of the queue, since it is about to be deployed over.
//
// A deletion pass runs outside the queue, so a delete and a deploy of one version on one sandbox
// are kept apart by copy: the pass looks at the queue as it is right before each `code delete` and
// marks the copy unsettled at once (`unsettledCopies`, stored, so it holds across a restart),
// before the delete starts. It stays unsettled until the delete ends cleanly, or a fresh `code
// list` of that sandbox shows it gone or renamed `.deleted_…` (Salesforce can answer a timeout and
// go on deleting). A pick or redeploy never deploys over an unsettled copy and never waits for
// one: it looks at that sandbox's list once, and while the copy is still there it takes a new name,
// as for a name taken there; the unsettled copy stays queued on its own sandbox. It then takes the
// copy off the queue with no wait in between. The pass takes off the queue only what it deleted.
// Release still stops the watcher without waiting its turn.
//
// A copy on a sandbox is deployed over, activated or deleted only when it is shown to be the
// workspace's own there: a deploy of that name by the workspace on that sandbox, begun right after
// that sandbox's list showed the name free (or over a copy shown its own), whose copy is known to
// be there. A deploy that ended well made it; one that failed did only when a list of that sandbox
// taken after it shows the name (the name was free when it began, so the upload created it); one
// whose list shows nothing uploaded nothing and leaves no proof, and one no list can tell about is
// not taken as its own either, until a later list of that sandbox tells: each deploy is marked
// before it starts (`begunDeploys`, the name and the sandbox, stored so the mark holds across a
// restart, with the time it began), and while the mark stands, a list of that sandbox that shows
// the name, modified while that deploy could have run (`lastModificationTime` of `code list`, from
// the deploy's start to its timeout, with `MARK_CLOCK_SLACK_MS` either side for the two clocks),
// tells that the deploy made it; one modified at any other time, or with no time, is a person's. A
// list that shows the name absent clears the mark. A mark is for its sandbox only, and it goes when
// its deploy lands; a deploy that provably started no process (the runner's error says so,
// `neverStarted`, or the deploy was never called) lands as having uploaded nothing. What remains
// open is a name a person makes by hand while that deploy could have run.
// The sandboxes a workspace's name is its own on are kept (`ownedCopies`); a deploy still running in
// this worker counts on its sandbox until it ends. A name with no such proof on a sandbox is listed
// there again before each use, and there it is taken: a new name, the copy there neither deployed
// over nor queued. Only copies shown its own are queued for deletion.
//
// Names are compared by one rule, `sameVersion` of code-version.ts (in any letter case), and a
// command about a copy a list shows names it as that list spells it.
import type { JsonValue } from 'orca'
import { neverStarted, type B2c, type ConfigChoice, type Running, type RunOptions } from '../../core/b2c'
import type { Logger, Workspace, Workspaces } from '../../core/piece'
import type { Store } from '../../core/store'
import { isLocal, type ListedWorkspace } from '../../core/workspaces'
import { listedEntry, sameVersion, versionFor, versionKey, type Naming, type VersionNames } from './code-version'
import type { SandboxAction, SandboxStatus, UploadState } from './protocol'
import { codeOf, SandboxError, type Timers } from './status'
import { readWatchEvent } from './uploader'

/** A full deploy of a large checkout takes minutes. */
export const DEPLOY_TIMEOUT_MS = 30 * 60_000
/** The longest a host call (the workspace list, storage, settings) may hold a queued step. */
export const HOST_TIMEOUT_MS = 5_000
/** The longest `code list` may hold a queued step; also the runner's timeout for it. */
export const LIST_TIMEOUT_MS = 60_000
const RELOAD_TIMEOUT_MS = 5 * 60_000
/**
 * How far the sandbox's clock and this machine's may differ when a listed copy's modification time
 * is set against the start of a marked deploy: a copy is that deploy's only when it was modified
 * from its start, less this, to its timeout, plus this.
 */
export const MARK_CLOCK_SLACK_MS = 15 * 60_000
const DELETE_TIMEOUT_MS = 2 * 60_000

/** What is kept in the piece's storage. */
const KEYS = {
  owner: 'owner',
  versions: 'versions',
  pending: 'pending',
  deploys: 'deploys',
  projects: 'projects',
  roots: 'roots',
  pendingRoots: 'pendingRoots',
  pendingSandboxes: 'pendingSandboxes',
  unsettled: 'unsettledCopies',
  owned: 'ownedCopies',
  begun: 'begunDeploys',
  pendingMarks: 'pendingMarks'
} as const

/** A deploy marked begun: its name, and when it began (this machine's clock). */
type Mark = { name: string; at: number }

/**
 * Whether a listed copy was modified while a deploy begun at `at` could have run: its
 * `lastModificationTime` (which every backend of b2c 2.11 may give) from `at` to the deploy's
 * timeout, `MARK_CLOCK_SLACK_MS` either side. None, or another time: not that deploy's.
 */
function madeWhileRunning(entry: Record<string, unknown>, at: number): boolean {
  const time = typeof entry.lastModificationTime === 'string' ? Date.parse(entry.lastModificationTime) : Number.NaN
  return Number.isFinite(time) && time >= at - MARK_CLOCK_SLACK_MS && time <= at + DEPLOY_TIMEOUT_MS + MARK_CLOCK_SLACK_MS
}

/**
 * A deploy started by this worker: whose, of which name, on which sandbox, with the folder its
 * dw.json is read from, and whether it still runs.
 */
type Flight = { workspaceId: string; name: string; sandbox: string; root: string | undefined; token: number; running: boolean; at: number }

function flightKey(workspaceId: string, sandbox: string): string {
  return `${workspaceId}\n${sandbox}`
}

/** The key under which a map keyed by version names holds `version` (`sameVersion`), else `version`. */
function keyIn(map: Readonly<Record<string, unknown>>, version: string): string {
  if (version in map) return version
  return Object.keys(map).find((key) => sameVersion(key, version)) ?? version
}

function withoutKey<V>(map: Readonly<Record<string, V>>, key: string): Record<string, V> {
  const { [key]: _gone, ...rest } = map
  return rest
}

/** `map` with `key` set to `value`, or without it when `value` is empty. */
function setOrDrop<V>(map: Readonly<Record<string, Record<string, V>>>, key: string, value: Record<string, V>): Record<string, Record<string, V>> {
  return Object.keys(value).length > 0 ? { ...map, [key]: value } : withoutKey(map, key)
}

/** Whether a list of version names holds `version` (`sameVersion`). */
function holds(list: readonly string[], version: string): boolean {
  return list.some((item) => sameVersion(item, version))
}

/** The option that names a folder to b2c. */
function choiceOf(root: string): ConfigChoice {
  return { configRoot: root }
}

/** The workspace that uploads, as stored: its id, its version and its name when it was picked. */
export type Owner = { workspaceId: string; codeVersion: string; name: string }

/**
 * A workspace's last full deploy: when one last ended well, whether the last one did, and the id
 * of the sandbox it went to (`b2c.sandboxId`); null for one an older worker kept with no id.
 */
export type DeployRecord = { at: number | null; complete: boolean; sandbox: string | null; version?: string | null }

/**
 * The workspace list; whether it is whole (`truncated` was not set); and the projects hidden from
 * the sidebar, whose workspaces it may leave out (null when Orca cannot say).
 */
export type Listing = { workspaces: (Workspace & { projectId?: string | null })[]; complete: boolean; hidden: string[] | null }

export type Notice = { kind: 'deployed'; workspace: string; codeVersion: string } | { kind: 'deployFailed'; workspace: string; code: string }

export type OwnershipDeps = {
  b2c: B2c
  store: Store
  /** Only `setUploading` is used: ownership never asks which workspace is focused. */
  workspaces: Pick<Workspaces, 'setUploading' | 'configRoot'>
  /** The list; `signal` is aborted when the step stops waiting for it. */
  listing(signal?: AbortSignal): Promise<Listing>
  timers: Timers
  /**
   * How new code versions are named (the prefix and the ticket keys): the settings of the project
   * `workspace` belongs to.
   */
  naming(workspace: Workspace): Promise<Naming>
  onChange(): void
  onProblem(action: SandboxAction, code: string | null): void
  onNotice?(notice: Notice): void
  log: Logger
}

/** What a queued step awaits through: the wait is bounded, and the step stops if cancelled. */
type Live = <V>(work: Promise<V> | ((signal: AbortSignal) => Promise<V>), limit?: { ms: number; code: string }) => Promise<V>

const HOST_LIMIT = { ms: HOST_TIMEOUT_MS, code: 'host_timeout' }
const LIST_LIMIT = { ms: HOST_TIMEOUT_MS, code: 'workspace_list_unavailable' }
const CODE_LIST_LIMIT = { ms: LIST_TIMEOUT_MS, code: 'b2c_timeout' }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function readOwner(value: unknown): Owner | null {
  if (!isRecord(value) || typeof value.workspaceId !== 'string' || typeof value.codeVersion !== 'string') return null
  return { workspaceId: value.workspaceId, codeVersion: value.codeVersion, name: typeof value.name === 'string' ? value.name : value.codeVersion }
}

function readDeploys(value: unknown): Record<string, DeployRecord> {
  if (!isRecord(value)) return {}
  const deploys: Record<string, DeployRecord> = {}
  for (const [id, record] of Object.entries(value)) {
    if (!isRecord(record)) continue
    const sandbox = typeof record.sandbox === 'string' && record.sandbox ? record.sandbox : null
    const version = typeof record.version === 'string' && record.version ? record.version : null
    deploys[id] = { at: typeof record.at === 'number' ? record.at : null, complete: record.complete === true, sandbox, version }
  }
  return deploys
}

/** The sandboxes of each queued version: a list, or one id as the previous shape kept it. */
function readSandboxLists(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {}
  const lists: Record<string, string[]> = {}
  for (const [version, ids] of Object.entries(value)) {
    const list = typeof ids === 'string' ? [ids] : Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id !== '') : []
    if (list.length > 0) lists[version] = [...new Set(list)]
  }
  return lists
}

/** The marks of deploys begun: by workspace, by sandbox id, the name and when it began. */
function readBegun(value: unknown): Record<string, Record<string, Mark>> {
  if (!isRecord(value)) return {}
  const marks: Record<string, Record<string, Mark>> = {}
  for (const [id, bySandbox] of Object.entries(value)) {
    if (!isRecord(bySandbox)) continue
    const own: Record<string, Mark> = {}
    for (const [sandbox, mark] of Object.entries(bySandbox)) {
      if (isRecord(mark) && typeof mark.name === 'string' && typeof mark.at === 'number') own[sandbox] = { name: mark.name, at: mark.at }
    }
    if (Object.keys(own).length > 0) marks[id] = own
  }
  return marks
}

/** The start times of queued copies queued on a mark alone: by version, by sandbox id. */
function readTimes(value: unknown): Record<string, Record<string, number>> {
  if (!isRecord(value)) return {}
  const times: Record<string, Record<string, number>> = {}
  for (const [version, bySandbox] of Object.entries(value)) {
    if (!isRecord(bySandbox)) continue
    const own = Object.fromEntries(Object.entries(bySandbox).filter(([, at]) => typeof at === 'number')) as Record<string, number>
    if (Object.keys(own).length > 0) times[version] = own
  }
  return times
}

function readLists(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {}
  const lists: Record<string, string[]> = {}
  for (const [id, list] of Object.entries(value)) if (Array.isArray(list)) lists[id] = list.filter((item): item is string => typeof item === 'string')
  return lists
}

function readStrings(value: unknown): Record<string, string> {
  return isRecord(value) ? (Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string')) as Record<string, string>) : {}
}

/**
 * Whether a code version is one Salesforce is deleting: it renames a version it deletes
 * `.deleted_<n>_<name>` and may keep it so for a while. Such a version is never a workspace's and
 * is never deleted again by the plugin.
 */
export function isBeingDeleted(version: string): boolean {
  return versionKey(version).startsWith('.deleted_')
}

/** The ids of a `code list` answer. */
/**
 * Whether a failed `code deploy --activate` is b2c saying the version is active already, after
 * the cartridges went up. b2c gives no code for it (its JSON error holds only a message), so it is
 * read from the sentence Salesforce itself answers, naming that version, inside b2c's message:
 * "The code version '<v>' is active and can't be changed." (b2c 2.11.0, SCAPI backend). b2c's own
 * words around it ("Cartridges were deployed, but …") can be translated (`LANGUAGE`): not relied on.
 */
export function isActiveRefusal(error: unknown, version: string): boolean {
  if (!error || typeof error !== 'object') return false
  const { code, detail } = error as { code?: unknown; detail?: unknown }
  if (code !== 'b2c_failed' || typeof detail !== 'string') return false
  const named = /code version ['"‘’]([^'"‘’]+)['"‘’] is active and can(?:not|['’]t) be changed/i.exec(detail)
  return !!named && sameVersion(named[1], version)
}

function listedVersions(json: unknown): Record<string, unknown>[] {
  const data = isRecord(json) && Array.isArray(json.data) ? json.data : Array.isArray(json) ? json : []
  return data.filter(isRecord)
}

/**
 * Whether a whole list shows that a workspace is gone, so a person may delete its version: never
 * when the list is cut short, and never for a workspace whose project is hidden or may be (its
 * workspaces may be left out of the list).
 */
export function checkable(listing: Listing, projectId: string | null): boolean {
  if (!listing.complete || listing.hidden === null) return false
  if (projectId === null) return listing.hidden.length === 0
  return !listing.hidden.includes(projectId)
}

export class Ownership {
  private state: UploadState = 'none'
  private owner: Owner | null = null
  private reason: string | null = null
  private lastUploadAt: number | null = null
  private files = 0
  private reloading = false
  /** The watcher was started by a restore, with no deploy in this run. */
  private restored = false
  private versions: VersionNames = {}
  /** The project of each workspace with a version, when Orca named one. */
  private projects: Record<string, string> = {}
  private deploys: Record<string, DeployRecord> = {}
  /**
   * The folder each workspace's dw.json was read from when it was picked (its root, or its main
   * checkout's): that file names the sandbox its version is on.
   */
  private roots: Record<string, string> = {}
  private pending: string[] = []
  /** The folder whose dw.json each queued version is deleted with, its workspace's, kept when queued. */
  private pendingRoots: Record<string, string> = {}
  /**
   * The ids of the sandboxes each queued version has a copy on, kept when queued; none for an
   * older worker's version, which is never deleted.
   */
  private pendingSandboxes: Record<string, string[]> = {}
  /**
   * The sandboxes on which each workspace's version is shown to be its own (a deploy of it there,
   * begun after a list showed the name free, whose copy is known to be there), by their ids.
   */
  private owned: Record<string, string[]> = {}
  /**
   * The deploys begun after a list showed their name free (or over a copy shown its own) whose end
   * is not known: by workspace, by sandbox id, the name. Marked before each deploy starts, stored so
   * it holds across a restart; cleared when the deploy lands, or when a list of that sandbox shows
   * the name absent.
   */
  private begun: Record<string, Record<string, Mark>> = {}
  /** The writes of `begun` to storage, in order. */
  private begunWrites: Promise<void> = Promise.resolve()
  /**
   * The queued copies queued on a deploy's mark alone (by version, by sandbox id, when that deploy
   * began): deleted only if the list shows one modified while it could have run.
   */
  private pendingMarks: Record<string, Record<string, number>> = {}
  /** The deploys this worker started and has not settled, by workspace and sandbox (`flightKey`). */
  private readonly flights = new Map<string, Flight>()
  private flightTokens = 0
  /** Raised by every change of sandbox and every deploy taking a copy off the queue: a deletion pass drops the lists it read before it. */
  private changes = 0
  /**
   * The copies whose delete was started and has not ended cleanly, by version, the ids of their
   * sandboxes: Salesforce may still be deleting them. Never deployed over (`movingTo`).
   */
  private unsettled: Record<string, string[]> = {}
  /** The `code delete` runs this worker issued that have not returned, per sandbox id. */
  private readonly deletesInFlight = new Map<string, Set<string>>()
  /** The writes of `unsettled` to storage, in order. */
  private unsettledWrites: Promise<void> = Promise.resolve()
  /**
   * Queued versions the last pass could not delete: no folder, one without a ready sandbox role, or
   * one whose sandbox is no longer the one its version was deployed to.
   */
  private stuck: string[] = []
  /** Raised by every pick, release and removal: work started before it is stale. */
  private generation = 0
  /** Raised by every release: a pick, redeploy or restore queued or running before it stops. */
  private epoch = 0
  private deploying: AbortController | null = null
  private watcher: Running | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private deleting: Promise<void> = Promise.resolve()
  private disposed = false

  constructor(private readonly deps: OwnershipDeps) {}

  /** Throws when a step must not go on: the piece was disposed, or a release cancelled it. */
  private ensureLive(epoch: number, cancelable: boolean): void {
    if (this.disposed) throw new SandboxError('disposed')
    if (cancelable && epoch !== this.epoch) throw new SandboxError('superseded')
  }

  /** `work` or `code` after `ms`, whichever comes first; the signal handed to `work` aborts then. */
  private bounded<V>(work: Promise<V> | ((signal: AbortSignal) => Promise<V>), limit: { ms: number; code: string }): Promise<V> {
    const controller = new AbortController()
    const promise = typeof work === 'function' ? work(controller.signal) : work
    return new Promise<V>((resolve, reject) => {
      const timer = this.deps.timers.setTimeout(() => {
        controller.abort()
        reject(new SandboxError(limit.code))
      }, limit.ms)
      promise.then(
        (value) => {
          this.deps.timers.clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          this.deps.timers.clearTimeout(timer)
          reject(error)
        }
      )
    })
  }

  /**
   * Runs `step` once every step queued before it has ended, unless the piece was disposed (or,
   * for a cancelable step, a release came) since it was queued. Every wait of the step goes
   * through `live`, which bounds it and stops the step at once if it may not go on.
   */
  private serial<T>(step: (live: Live) => Promise<T>, cancelable = false): Promise<T> {
    const epoch = this.epoch
    const live: Live = async (work, limit = HOST_LIMIT) => {
      const value = await this.bounded(work, limit)
      this.ensureLive(epoch, cancelable)
      return value
    }
    const run = this.queue.then(() => {
      this.ensureLive(epoch, cancelable)
      return step(live)
    })
    this.queue = run.catch(() => undefined)
    return run
  }

  snapshot(): SandboxStatus['upload'] {
    const record = this.owner ? this.deploys[this.owner.workspaceId] : undefined
    return {
      state: this.state,
      workspaceId: this.owner?.workspaceId ?? null,
      workspaceName: this.owner?.name ?? null,
      codeVersion: this.owner?.codeVersion ?? null,
      reason: this.reason,
      lastDeployAt: record?.at ?? null,
      // Not while another sandbox is chosen: the record speaks of the one the version went to.
      deployed: record?.complete === true && !(this.state === 'failed' && this.reason === 'sandbox_changed'),
      restored: this.restored,
      lastUploadAt: this.lastUploadAt,
      files: this.files,
      reloading: this.reloading
    }
  }

  current(): Owner | null {
    return this.owner
  }

  versionOf(workspaceId: string): string | null {
    const version = this.versions[workspaceId]
    return version && !isBeingDeleted(version) ? version : null
  }

  /** Every stored code version, by workspace id; never one Salesforce is deleting. */
  storedVersions(): VersionNames {
    return Object.fromEntries(Object.entries(this.versions).filter(([, version]) => !isBeingDeleted(version)))
  }

  /** The project a workspace with a version belonged to, when Orca named one. */
  projectOf(workspaceId: string): string | null {
    return this.projects[workspaceId] ?? null
  }

  /** Queued versions still to be deleted, but the ones that cannot be (`stuckVersions`). */
  pendingCount(): number {
    return this.pending.filter((version) => !holds(this.stuck, version)).length
  }

  /** Queued versions that cannot be deleted: their workspace's dw.json is gone, or names another sandbox. */
  stuckVersions(): string[] {
    return this.pending.filter((version) => holds(this.stuck, version))
  }

  /**
   * Drops, by a person's hand, a queued version that cannot be deleted, without deleting it: it
   * may stay on its sandbox. Refused for any other version.
   */
  dropStuck(asked: string): Promise<void> {
    return this.serial(async (live) => {
      // As the queue spells it.
      const version = this.stuckVersions().find((item) => sameVersion(item, asked))
      if (version === undefined) throw new SandboxError('version_not_stuck')
      this.pending = this.pending.filter((item) => item !== version)
      this.stuck = this.stuck.filter((item) => item !== version)
      const { [version]: _gone, ...rest } = this.pendingRoots
      this.pendingRoots = rest
      const { [version]: _id, ...others } = this.pendingSandboxes
      this.pendingSandboxes = others
      // Its marks go with it: a version forgotten leaves nothing that keeps its name from use.
      const { [version]: _marks, ...unsettled } = this.unsettled
      this.unsettled = unsettled
      const { [version]: _times, ...times } = this.pendingMarks
      this.pendingMarks = times
      await live(this.deps.store.set(KEYS.pendingMarks, { ...this.pendingMarks }))
      await live(this.deps.store.set(KEYS.pending, [...this.pending]))
      await live(this.deps.store.set(KEYS.pendingRoots, { ...this.pendingRoots }))
      await live(this.deps.store.set(KEYS.pendingSandboxes, { ...this.pendingSandboxes }))
      await live(this.writeUnsettled())
      this.deps.log(`forgot the code version ${version}, which could not be deleted`)
      this.deps.onChange()
    })
  }

  /**
   * Reads what storage holds and starts the owner's watcher again, with no redeploy. An owner
   * that cannot be found in the list stays stored and shows why; one whose last deploy did not
   * end shows that it needs one.
   */
  restore(): Promise<void> {
    return this.serial(async (live) => {
      const store = this.deps.store
      this.versions = readStrings(await live(store.get<JsonValue>(KEYS.versions, {})))
      this.projects = readStrings(await live(store.get<JsonValue>(KEYS.projects, {})))
      const pending = await live(store.get<JsonValue>(KEYS.pending, []))
      this.pending = Array.isArray(pending) ? pending.filter((v): v is string => typeof v === 'string') : []
      this.roots = readStrings(await live(store.get<JsonValue>(KEYS.roots, {})))
      this.pendingRoots = readStrings(await live(store.get<JsonValue>(KEYS.pendingRoots, {})))
      this.pendingSandboxes = readSandboxLists(await live(store.get<JsonValue>(KEYS.pendingSandboxes, {})))
      this.pendingMarks = readTimes(await live(store.get<JsonValue>(KEYS.pendingMarks, {})))
      const owned = await live(store.get<JsonValue>(KEYS.owned, null))
      // An older worker kept no proof but a whole deploy's record (its `checkedSandboxes` only said
      // a name was once free, which proves nothing later): a deploy that ended there is the copy's.
      this.deploys = readDeploys(await live(store.get<JsonValue>(KEYS.deploys, {})))
      if (owned === null) {
        this.owned = Object.fromEntries(Object.entries(this.deploys).flatMap(([id, record]) => (record.complete && record.sandbox ? [[id, [record.sandbox]]] : [])))
        await live(store.set(KEYS.owned, { ...this.owned }))
      } else this.owned = readLists(owned)
      this.begun = readBegun(await live(store.get<JsonValue>(KEYS.begun, {})))
      this.unsettled = readSandboxLists(await live(store.get<JsonValue>(KEYS.unsettled, {})))
      const owner = readOwner(await live(store.get<JsonValue>(KEYS.owner, null)))
      if (owner) {
        this.owner = owner
        await live(this.deps.workspaces.setUploading(owner.workspaceId, owner.codeVersion))
        let listing: Listing | null = null
        try {
          listing = await live((signal) => this.deps.listing(signal), LIST_LIMIT)
        } catch (error) {
          if (codeOf(error) === 'disposed' || codeOf(error) === 'superseded') throw error
          listing = null
        }
        const workspace = listing?.workspaces.find((w) => w.id === owner.workspaceId)
        if (!workspace) this.fail(listing?.complete ? 'workspace_not_found' : 'workspace_list_unavailable')
        else if (!isLocal(workspace)) this.fail('workspace_remote')
        else {
          const record = this.deploys[owner.workspaceId]
          // Watched again only on the sandbox its version was deployed to: one an older worker
          // kept with no id, or deployed to another sandbox, needs a deploy here first.
          const sandbox = record?.complete && record.sandbox ? await live(this.deps.b2c.sandboxId()) : null
          if (!record?.complete || !record.sandbox) this.fail('deploy_needed')
          else if (sandbox !== record.sandbox) this.fail('sandbox_changed')
          else await this.watch(this.generation, workspace, this.spelled(owner.workspaceId, owner.codeVersion), true, record.sandbox)
        }
      }
      this.deps.onChange()
      void this.deletePending()
    }, true)
  }

  /**
   * Makes `workspaceId` the workspace that uploads. Throws, with nothing changed, when it is not
   * listed, not on this machine, or its sandbox role cannot run b2c. Otherwise the previous
   * owner's watcher and deploy stop, and the deploy runs in the background.
   */
  pick(workspaceId: string): Promise<void> {
    return this.serial(async (live) => {
      const listing = await live((signal) => this.deps.listing(signal), LIST_LIMIT)
      const workspace = listing.workspaces.find((w) => w.id === workspaceId)
      if (!workspace) throw new SandboxError('workspace_unknown')
      if (!isLocal(workspace)) throw new SandboxError('workspace_remote')
      // dw.json is read from the uploading workspace: name it first, so the check reads its file,
      // and put the previous owner back if it cannot upload.
      const previous = this.owner
      const restorePrevious = () => this.deps.workspaces.setUploading(previous?.workspaceId ?? null, previous?.codeVersion ?? null)
      await live(this.deps.workspaces.setUploading(workspace.id, this.versions[workspace.id] ?? null))
      try {
        const { config, instances } = await live(this.deps.b2c.instances())
        if (config !== 'ok' || instances.sandbox !== 'ready') throw new SandboxError(config === 'ok' ? 'sandbox_not_ready' : `config_${config}`)
        // The sandbox the version goes to, kept with its deploy: it is deleted only from that one.
        const sandbox = await live(this.deps.b2c.sandboxId())
        if (!sandbox) throw new SandboxError('sandbox_not_ready')
        const kept = this.versions[workspace.id]
        const named = await this.nameOn(live, workspace, sandbox)
        // The folder its dw.json was read from (its root, or its main checkout's), kept with its
        // version: its deletion uses that file and no other.
        const folder = await live(this.deps.b2c.configFolder(workspace.path))
        if (folder && this.roots[workspace.id] !== folder) {
          this.roots = { ...this.roots, [workspace.id]: folder }
          await live(this.deps.store.set(KEYS.roots, { ...this.roots }))
        }
        const projectId = workspace.projectId ?? null
        if (projectId && this.projects[workspace.id] !== projectId) {
          this.projects = { ...this.projects, [workspace.id]: projectId }
          await live(this.deps.store.set(KEYS.projects, { ...this.projects }))
        }
        const name = await this.movingTo(live, workspace, kept, named, sandbox)
        // The record first: a crash before the owner is written never leaves an owner whose
        // version looks deployed.
        await this.setDeploy(live, workspace.id, { at: this.deploys[workspace.id]?.at ?? null, complete: false, sandbox })
        const generation = this.abandon()
        this.owner = { workspaceId: workspace.id, codeVersion: name, name: workspace.name }
        await live(this.deps.store.set(KEYS.owner, { ...this.owner }))
        await live(this.deps.workspaces.setUploading(workspace.id, name))
        this.deps.log(`picked a workspace; deploying to ${name}`)
        this.deploy(generation, workspace, name, sandbox)
      } catch (error) {
        // Not picked: the uploading workspace is the previous owner again, unless a release or
        // a dispose took over.
        const code = codeOf(error)
        if (code !== 'disposed' && code !== 'superseded') {
          if (this.owner === previous) void restorePrevious().catch(() => undefined)
          // Past the takeover the old watcher is stopped: the new owner shows why it did not deploy.
          else this.fail(code)
        }
        throw error
      }
    }, true)
  }

  /** Deploys the owner again, whole, and activates its version. */
  redeploy(): Promise<void> {
    return this.serial(async (live) => {
      const owner = this.owner
      if (!owner) throw new SandboxError('no_owner')
      const listing = await live((signal) => this.deps.listing(signal), LIST_LIMIT)
      const workspace = listing.workspaces.find((w) => w.id === owner.workspaceId)
      if (!workspace) throw new SandboxError(listing.complete ? 'workspace_not_found' : 'workspace_list_unavailable')
      if (!isLocal(workspace)) throw new SandboxError('workspace_remote')
      // The sandbox the role names now, which may be another one than the last deploy's.
      const sandbox = await live(this.deps.b2c.sandboxId())
      if (!sandbox) throw new SandboxError('sandbox_not_ready')
      // Its name is checked on that sandbox first: there, a version of that name may not be ours.
      const kept = this.versions[owner.workspaceId] ?? owner.codeVersion
      const name = await this.movingTo(live, workspace, kept, await this.nameOn(live, workspace, sandbox), sandbox)
      await this.setDeploy(live, owner.workspaceId, { at: this.deploys[owner.workspaceId]?.at ?? null, complete: false, sandbox })
      const generation = this.abandon()
      this.owner = { ...owner, codeVersion: name, name: workspace.name }
      await live(this.deps.store.set(KEYS.owner, { ...this.owner }))
      if (name !== owner.codeVersion) await live(this.deps.workspaces.setUploading(owner.workspaceId, name))
      this.deploy(generation, workspace, name, sandbox)
    }, true)
  }

  /**
   * The code version `workspace` deploys under on the sandbox `sandbox`. Its kept name, when its
   * copy there is shown to be its own (`ownCopy`), with no list; else once that sandbox's
   * `code list` (asked with that sandbox's id expected) shows it free, asked again before each use:
   * a name merely free once proves nothing later. A name listed there is taken, whoever made it: a
   * new name, derived as for a new workspace, and the copy there is neither deployed over nor queued.
   */
  private async nameOn(live: Live, workspace: Workspace, sandbox: string): Promise<string> {
    const kept = this.versions[workspace.id]
    if (kept && this.ownCopy(workspace.id, kept, sandbox)) return kept
    const { json } = await live(this.deps.b2c.run(['code', 'list'], { role: 'sandbox', timeoutMs: LIST_TIMEOUT_MS, sandboxId: sandbox }), CODE_LIST_LIMIT)
    const listed = listedVersions(json)
    const existing = listed.flatMap((item) => (typeof item.id === 'string' ? [item.id] : []))
    const mark = kept ? this.begunOn(workspace.id, kept, sandbox) : undefined
    if (kept && !holds(existing, kept)) {
      // Absent: a deploy of it marked there made nothing.
      if (mark) await this.setBegun(live, workspace.id, sandbox, null)
      return kept
    }
    if (kept && mark) {
      await this.setBegun(live, workspace.id, sandbox, null)
      const entry = listedEntry(listed, kept)
      // Listed where a deploy of it began after a list showed it free, its end unknown (cut by a
      // restart, or no list could tell after it failed), and modified while that deploy could run:
      // that deploy made it, as `uploadedBy` reads a list after a failure. Its own: the name is
      // kept, and the deploy goes over it. Modified at another time, or with no time: a person's.
      if (entry && madeWhileRunning(entry, mark.at)) {
        this.deps.log(`the code version ${kept} is listed where its own deploy began: kept`)
        await this.setOwned(live, workspace.id, [...(this.owned[workspace.id] ?? []), sandbox])
        return kept
      }
    }
    return this.renameOn(live, workspace, sandbox, existing)
  }

  /** The mark of a deploy of `name` by the workspace on `sandbox` (`begunDeploys`), if any. */
  private begunOn(workspaceId: string, name: string, sandbox: string): Mark | undefined {
    const mark = this.begun[workspaceId]?.[sandbox]
    return mark !== undefined && sameVersion(mark.name, name) ? mark : undefined
  }

  /** Marks a deploy begun on `sandbox` (null clears it), in memory at once; answers its write. */
  private markBegun(workspaceId: string, sandbox: string, mark: Mark | null): Promise<void> {
    const { [sandbox]: _old, ...others } = this.begun[workspaceId] ?? {}
    const marks = mark === null ? others : { ...others, [sandbox]: mark }
    const { [workspaceId]: _was, ...rest } = this.begun
    this.begun = Object.keys(marks).length > 0 ? { ...rest, [workspaceId]: marks } : rest
    return this.writeBegun()
  }

  /**
   * Writes the marks to storage, one write after the other, each the marks as they are when it
   * runs: two writes never land out of order with an older state last (as `writeUnsettled`).
   */
  private writeBegun(): Promise<void> {
    const write = this.begunWrites.catch(() => undefined).then(() => this.deps.store.set(KEYS.begun, { ...this.begun }))
    this.begunWrites = write
    return write
  }

  private async setBegun(live: Live | null, workspaceId: string, sandbox: string, mark: Mark | null): Promise<void> {
    const write = this.markBegun(workspaceId, sandbox, mark)
    await (live ? live(write) : this.bounded(write, HOST_LIMIT).catch(() => undefined))
  }

  /** The name the sandbox spelled the workspace's version with at its last whole deploy (`sameVersion`), else `name`. */
  private spelled(workspaceId: string, name: string): string {
    const listed = this.deploys[workspaceId]?.version
    return listed && sameVersion(listed, name) ? listed : name
  }

  /**
   * Whether the copy of `name` on `sandbox` is shown to be the workspace's own: a deploy of it there
   * made it (`ownedCopies`), a deploy of it there still runs in this worker, or it is the copy it
   * left there when it moved to another sandbox, queued for deletion and not yet deleted (a queued
   * name is never given to another workspace).
   */
  private ownCopy(workspaceId: string, name: string, sandbox: string): boolean {
    if (this.owned[workspaceId]?.includes(sandbox)) return true
    const flight = this.flights.get(flightKey(workspaceId, sandbox))
    if (flight?.running && sameVersion(flight.name, name)) return true
    const queued = keyIn(this.pendingSandboxes, name)
    // One queued on a deploy's mark alone proves nothing until a list tells.
    return (this.pendingSandboxes[queued]?.includes(sandbox) ?? false) && this.pendingMarks[queued]?.[sandbox] === undefined
  }

  /** Keeps the sandboxes a workspace's version is its own on. */
  private async setOwned(live: Live | null, workspaceId: string, sandboxes: readonly string[]): Promise<void> {
    const { [workspaceId]: _old, ...others } = this.owned
    this.owned = sandboxes.length > 0 ? { ...others, [workspaceId]: [...new Set(sandboxes)] } : others
    const write = this.deps.store.set(KEYS.owned, { ...this.owned })
    await (live ? live(write) : this.bounded(write, HOST_LIMIT).catch(() => undefined))
  }

  /**
   * A new name for `workspace` on `sandbox`, derived as for a new workspace by its project's settings
   * now, never one of `existing` (that sandbox's list), queued or kept. The old name's copies shown
   * its own are queued for deletion, each on its sandbox.
   */
  private async renameOn(live: Live, workspace: Workspace, sandbox: string, existing: string[]): Promise<string> {
    const kept = this.versions[workspace.id]
    const { [workspace.id]: _old, ...others } = this.versions
    const derived = versionFor(others, workspace, await live(this.deps.naming(workspace)), [...this.pending, ...existing, ...(kept ? [kept] : [])])
    if (kept) {
      this.deps.log(`the code version ${kept} cannot be used on this sandbox: ${derived.name} instead`)
      await this.queueOwnCopies(live, workspace.id, kept)
    }
    this.versions = derived.names
    await live(this.deps.store.set(KEYS.versions, { ...this.versions }))
    return derived.name
  }

  /**
   * Queues for deletion every copy of a workspace's `version` shown to be its own, each on its
   * sandbox, with the folder whose dw.json it is deleted with; none is its own any more. A version an
   * older worker deployed with no sandbox id, which nothing proves is anywhere, is queued with no
   * sandbox: listed as not deletable, for a person to forget. A deploy still settling queues its own
   * copy when it ends (`landed`).
   */
  private async queueOwnCopies(live: Live, workspaceId: string, version: string): Promise<void> {
    const copies = this.owned[workspaceId] ?? []
    for (const sandbox of copies) await this.queueCopy(live, this.roots[workspaceId], version, sandbox)
    // A deploy of it marked begun, its end unknown: queued there too, and deleted only if that
    // sandbox's list shows the name, which tells the deploy made it.
    // With its start, so the pass deletes only a copy modified while that deploy could run.
    const marked = Object.entries(this.begun[workspaceId] ?? {}).filter(([sandbox, mark]) => sameVersion(mark.name, version) && !copies.includes(sandbox))
    for (const [sandbox, mark] of marked) await this.queueCopy(live, this.roots[workspaceId], version, sandbox, mark.at)
    const record = this.deploys[workspaceId]
    if (copies.length === 0 && marked.length === 0 && record && record.sandbox === null) await this.queueCopy(live, this.roots[workspaceId], version, null)
    await this.setOwned(live, workspaceId, [])
    if (this.begun[workspaceId]) {
      const { [workspaceId]: _gone, ...rest } = this.begun
      this.begun = rest
      await live(this.writeBegun())
    }
  }

  /**
   * Queues the copy of `version` on the sandbox `sandbox` (null: one no id proves where it is) for
   * deletion there, with the folder whose dw.json it is deleted with (`root`, its workspace's);
   * first, so a step stopped halfway never forgets a version undeleted. A version queued already
   * gains that sandbox. Only a copy shown to be the workspace's own is ever queued, or one of a
   * deploy marked begun at `markedAt`: deleted only if a list shows it modified while that deploy
   * could run. A copy shown its own overrides a mark.
   */
  private async queueCopy(live: Live | null, root: string | undefined, asked: string, sandbox: string | null, markedAt: number | null = null): Promise<void> {
    const wait = <V>(work: Promise<V>) => (live ? live(work) : this.bounded(work, HOST_LIMIT))
    // As the queue spells it, when queued already.
    const version = this.pending.find((item) => sameVersion(item, asked)) ?? asked
    if (sandbox) {
      const proven = (this.pendingSandboxes[version]?.includes(sandbox) ?? false) && this.pendingMarks[version]?.[sandbox] === undefined
      const times = this.pendingMarks[version] ?? {}
      const next = markedAt === null || proven ? withoutKey(times, sandbox) : { ...times, [sandbox]: markedAt }
      if (JSON.stringify(next) !== JSON.stringify(times)) {
        this.pendingMarks = setOrDrop(this.pendingMarks, version, next)
        await wait(this.deps.store.set(KEYS.pendingMarks, { ...this.pendingMarks }))
      }
    }
    if (root !== undefined && this.pendingRoots[version] !== root) {
      this.pendingRoots = { ...this.pendingRoots, [version]: root }
      await wait(this.deps.store.set(KEYS.pendingRoots, { ...this.pendingRoots }))
    }
    const ids = this.pendingSandboxes[version] ?? []
    if (sandbox && !ids.includes(sandbox)) {
      this.pendingSandboxes = { ...this.pendingSandboxes, [version]: [...ids, sandbox] }
      await wait(this.deps.store.set(KEYS.pendingSandboxes, { ...this.pendingSandboxes }))
    }
    if (!this.pending.includes(version)) {
      this.pending = [...this.pending, version]
      await wait(this.deps.store.set(KEYS.pending, [...this.pending]))
    }
  }

  /**
   * A workspace starts deploying `name` on `sandbox`. When its record names another sandbox and
   * the name is the one deployed there (`kept`), the copy left there is queued for deletion there.
   * A copy of `name` queued on `sandbox` itself is taken out of the queue: it is about to be
   * deployed over, never deleted. (A name replaced by `nameOn` was queued already.)
   */
  private async movingTo(live: Live, workspace: Workspace, kept: string | undefined, name: string, sandbox: string): Promise<string> {
    // Never over a copy whose delete may still run: one look at that sandbox's list (bounded like
    // every b2c call); gone or renamed `.deleted_…`, it is settled; still there, a new name, as for
    // a name taken there. No wait for the delete itself. Each look is followed by another, since a
    // pass may have marked the copy again meanwhile.
    // A copy our own delete is still running on takes a new name whatever the list says: gone from
    // it, the delete may still land on what is deployed under that name.
    let deploying = name
    for (let looks = 0; this.isUnsettled(deploying, sandbox) || this.isDeleting(deploying, sandbox); looks++) {
      const { json } = await live(this.deps.b2c.run(['code', 'list'], { role: 'sandbox', timeoutMs: LIST_TIMEOUT_MS, sandboxId: sandbox }), CODE_LIST_LIMIT)
      const existing = listedVersions(json).flatMap((item) => (typeof item.id === 'string' ? [item.id] : []))
      const there = holds(existing, deploying)
      if (looks === 0 && !there && !this.isDeleting(deploying, sandbox)) await this.settleCopy(live, deploying, sandbox)
      else deploying = await this.renameOn(live, workspace, sandbox, existing)
    }
    // From the last look on, with no wait in between: the copy is off the queue before anything
    // else runs, so no pass can start deleting it (a pass looks at the queue right before each
    // delete), and the lists a pass read before are dropped.
    this.changes++
    const removed = this.unqueueCopy(deploying, sandbox)
    if (removed) await this.storeQueue(live)
    const owned = kept !== undefined && sameVersion(kept, deploying) ? (this.owned[workspace.id] ?? []) : []
    // Its own copy taken off the queue is its own again; those it leaves on other sandboxes are
    // queued there.
    const elsewhere = owned.filter((id) => id !== sandbox)
    for (const other of elsewhere) await this.queueCopy(live, this.roots[workspace.id], deploying, other)
    if (removed || elsewhere.length > 0) await this.setOwned(live, workspace.id, [...owned.filter((id) => id === sandbox), ...(removed ? [sandbox] : [])])
    return deploying
  }

  /** Whether the copy of `version` on `sandbox` had a delete started that did not end cleanly. */
  private isUnsettled(version: string, sandbox: string): boolean {
    return this.unsettled[keyIn(this.unsettled, version)]?.includes(sandbox) ?? false
  }

  /**
   * Whether a `code delete` of `version` this worker issued on `sandbox` has not returned yet (a
   * name in any letter case, as Salesforce compares them). Kept in memory only: after a restart
   * no delete of this worker is running, and the stored mark covers the one cut short.
   */
  private isDeleting(version: string, sandbox: string): boolean {
    return this.deletesInFlight.get(sandbox)?.has(versionKey(version)) ?? false
  }

  /** Records a delete issued on `sandbox` until the b2c call itself returns, however it ends. */
  private whileDeleting<T>(version: string, sandbox: string, call: Promise<T>): Promise<T> {
    const key = versionKey(version)
    const running = this.deletesInFlight.get(sandbox) ?? new Set<string>()
    running.add(key)
    this.deletesInFlight.set(sandbox, running)
    const done = () => {
      running.delete(key)
      if (running.size === 0 && this.deletesInFlight.get(sandbox) === running) this.deletesInFlight.delete(sandbox)
    }
    call.then(done, done)
    return call
  }

  /** Marks the copy unsettled, in memory at once; answers the write of it to storage. */
  private markUnsettled(asked: string, sandbox: string): Promise<void> {
    const version = keyIn(this.unsettled, asked)
    const ids = this.unsettled[version] ?? []
    if (!ids.includes(sandbox)) this.unsettled = { ...this.unsettled, [version]: [...ids, sandbox] }
    return this.writeUnsettled()
  }

  /**
   * Writes the marks to storage, one write after the other, each the marks as they are when it
   * runs: two writes never land out of order with an older state last.
   */
  private writeUnsettled(): Promise<void> {
    const write = this.unsettledWrites.catch(() => undefined).then(() => this.deps.store.set(KEYS.unsettled, { ...this.unsettled }))
    this.unsettledWrites = write
    return write
  }

  /** The copy is settled (its delete ended, or it is gone or renamed): no longer unsettled. */
  private settleCopy(live: Live | null, asked: string, sandbox: string): Promise<void> {
    const version = keyIn(this.unsettled, asked)
    const left = (this.unsettled[version] ?? []).filter((id) => id !== sandbox)
    const { [version]: _gone, ...others } = this.unsettled
    this.unsettled = left.length > 0 ? { ...others, [version]: left } : others
    const write = this.writeUnsettled()
    return live ? live(write) : this.bounded(write, HOST_LIMIT).catch(() => undefined)
  }

  /**
   * Takes the copy of `version` on `sandbox` off the queue, in memory and at once; the version
   * leaves the queue once it has no copy left. Answers whether it was queued.
   */
  private unqueueCopy(asked: string, sandbox: string): boolean {
    const version = keyIn(this.pendingSandboxes, asked)
    const ids = this.pendingSandboxes[version]
    if (!ids?.includes(sandbox)) return false
    const left = ids.filter((id) => id !== sandbox)
    const { [version]: _here, ...others } = this.pendingSandboxes
    this.pendingSandboxes = left.length > 0 ? { ...others, [version]: left } : others
    this.pendingMarks = setOrDrop(this.pendingMarks, version, withoutKey(this.pendingMarks[version] ?? {}, sandbox))
    if (left.length === 0) {
      this.pending = this.pending.filter((item) => item !== version)
      this.stuck = this.stuck.filter((item) => item !== version)
      const { [version]: _root, ...roots } = this.pendingRoots
      this.pendingRoots = roots
    }
    return true
  }

  /** Writes the queue as it is in memory. */
  private async storeQueue(live: Live): Promise<void> {
    await live(this.deps.store.set(KEYS.pendingMarks, { ...this.pendingMarks }))
    await live(this.deps.store.set(KEYS.pending, [...this.pending]))
    await live(this.deps.store.set(KEYS.pendingRoots, { ...this.pendingRoots }))
    await live(this.deps.store.set(KEYS.pendingSandboxes, { ...this.pendingSandboxes }))
  }

  /** Whether the owner deploys or uploads `version` on `sandbox`: never a copy to delete. */
  private ownedOn(version: string, sandbox: string): boolean {
    const owner = this.owner
    return !!owner && sameVersion(owner.codeVersion, version) && this.deploys[owner.workspaceId]?.sandbox === sandbox
  }

  /**
   * Stops uploading at once: the watcher and any deploy stop, and every pick, redeploy or restore
   * queued or running before it is cancelled. The version stays active on the sandbox. Only
   * clearing the stored owner waits its turn in the queue.
   */
  release(): Promise<void> {
    this.epoch++
    this.abandon()
    this.owner = null
    this.state = 'none'
    this.reason = null
    this.restored = false
    this.deps.onChange()
    return this.serial(async (live) => {
      await live(this.deps.store.delete(KEYS.owner))
      await live(this.deps.workspaces.setUploading(null))
    })
  }

  /**
   * Reloads the owner's code version, in the background. Refused unless its last full deploy
   * ended: reloading activates the version.
   */
  reload(): Promise<void> {
    return this.serial(async () => {
      const owner = this.owner
      if (!owner) throw new SandboxError('no_owner')
      if (this.reloading) throw new SandboxError('sandbox_busy')
      if (this.state === 'deploying') throw new SandboxError('upload_deploying')
      // Another sandbox is chosen than the one the version went to: nothing to reload there.
      if (this.state === 'failed' && this.reason === 'sandbox_changed') throw new SandboxError('sandbox_changed')
      const record = this.deploys[owner.workspaceId]
      if (!record?.complete || !record.sandbox) throw new SandboxError('deploy_needed')
      this.reloading = true
      this.deps.onChange()
      // Only on the sandbox the version was deployed to: refused by the runner on any other.
      // As the sandbox spelled it at the last whole deploy (`sameVersion`).
      void this.deps.b2c.run(['code', 'activate', this.spelled(owner.workspaceId, owner.codeVersion), '--reload'], { role: 'sandbox', timeoutMs: RELOAD_TIMEOUT_MS, sandboxId: record.sandbox }).then(
        () => {
          this.reloading = false
          this.deps.onProblem('reload', null)
          this.deps.onChange()
          void this.deletePending()
        },
        (error) => {
          this.reloading = false
          this.deps.onProblem('reload', codeOf(error))
          this.deps.onChange()
          void this.afterFailedReload(owner, record.sandbox as string)
        }
      )
    })
  }

  /**
   * b2c's reload activates another version of the sandbox, then this one again: when it fails, the
   * sandbox may be left on that other one. Its list (its id expected) says what is active now. When
   * the owner's version is no longer the active one, the upload stops and says so (`not_active`)
   * rather than showing a watcher and a whole deploy; nothing is activated to repair it, which only
   * a person's deploy does. A list that cannot say leaves the reload's problem as it is.
   */
  private async afterFailedReload(owner: { workspaceId: string; codeVersion: string }, sandbox: string): Promise<void> {
    const generation = this.generation
    const { active } = await this.activeOn(owner.codeVersion, sandbox, new AbortController().signal)
    if (active !== false) return
    await this.serial(async (live) => {
      const now = this.owner
      if (this.disposed || generation !== this.generation || now?.workspaceId !== owner.workspaceId || now.codeVersion !== owner.codeVersion) return
      if (this.state === 'deploying') return
      this.deps.log(`after a failed reload, the code version ${owner.codeVersion} is not the active one`)
      this.abandon()
      const record = this.deploys[owner.workspaceId]
      // No longer a whole deploy there: a restart shows a deploy needed, never a watcher.
      if (record) await this.setDeploy(live, owner.workspaceId, { ...record, complete: false })
      this.fail('not_active')
    }).catch(() => undefined)
  }

  /**
   * Another sandbox was chosen (`b2c.onSandboxChanged`). When the sandbox role of the uploading
   * workspace no longer has the id its version was deployed to, its watcher and any deploy stop
   * and the workspace shows that a deploy is needed (`sandbox_changed`); it stays the uploading
   * one, and its record is left as it is: it speaks of the sandbox the version went to. When that
   * sandbox is chosen again and its last deploy there ended, the version is whole there: it is
   * watched again, as after a restart, with no deploy. Versions queued for deletion are looked at
   * again, and a deletion pass under way drops the lists it read.
   */
  sandboxChanged(): Promise<void> {
    this.changes++
    return this.serial(async (live) => {
      const owner = this.owner
      if (owner) {
        const record = this.deploys[owner.workspaceId]
        let sandbox: string | null = null
        try {
          sandbox = await live(this.deps.b2c.sandboxId())
        } catch (error) {
          if (codeOf(error) === 'disposed') throw error
          // Not known in time: taken as changed, so nothing keeps uploading to another sandbox.
        }
        if (sandbox === null || sandbox !== record?.sandbox) {
          this.abandon()
          this.deps.log('the sandbox changed: the upload stopped until the next deploy')
          // A workspace lost from Orca or on another host keeps saying so: that is fixed first.
          if (!(this.state === 'failed' && this.reason?.startsWith('workspace_'))) this.fail('sandbox_changed')
          else this.deps.onChange()
        } else if (this.state === 'failed' && this.reason === 'sandbox_changed' && record.complete) {
          let listing: Listing | null = null
          try {
            listing = await live((signal) => this.deps.listing(signal), LIST_LIMIT)
          } catch (error) {
            if (codeOf(error) === 'disposed') throw error
          }
          const workspace = listing?.workspaces.find((w) => w.id === owner.workspaceId)
          if (workspace && isLocal(workspace)) {
            this.deps.log('the sandbox of the upload is chosen again: watching it again')
            await this.watch(this.generation, workspace, this.spelled(owner.workspaceId, owner.codeVersion), true, sandbox)
          }
        }
      }
      void this.deletePending()
    })
  }

  /**
   * The `workspace.removed` event: the workspace's code version is deleted. The owner's version
   * is the active one, so ownership clears and the version waits until another one is active.
   */
  removed(workspaceId: string): Promise<void> {
    return this.serial((live) => this.forgetNow(live, workspaceId))
  }

  /**
   * Deletes, by a person's hand, the version of a workspace that a complete list no longer holds
   * (removed while the plugin was not listening). Refused for a workspace still listed, for the
   * owner, when the list is not whole, and when its project is hidden or may be.
   */
  forget(workspaceId: string): Promise<void> {
    return this.serial(async (live) => {
      if (!(workspaceId in this.versions)) throw new SandboxError('workspace_unknown')
      if (this.owner?.workspaceId === workspaceId) throw new SandboxError('workspace_uploads')
      const listing = await live((signal) => this.deps.listing(signal), LIST_LIMIT)
      if (!listing.complete) throw new SandboxError('workspace_list_unavailable')
      if (listing.workspaces.some((w) => w.id === workspaceId)) throw new SandboxError('workspace_listed')
      if (!checkable(listing, this.projectOf(workspaceId))) throw new SandboxError('workspace_hidden')
      await this.forgetNow(live, workspaceId)
    })
  }

  private async forgetNow(live: Live, workspaceId: string): Promise<void> {
    const version = this.versions[workspaceId] ?? (this.owner?.workspaceId === workspaceId ? this.owner.codeVersion : null)
    if (this.owner?.workspaceId === workspaceId) {
      this.abandon()
      this.owner = null
      this.state = 'none'
      this.reason = null
      this.restored = false
      await live(this.deps.store.delete(KEYS.owner))
      await live(this.deps.workspaces.setUploading(null))
    }
    // Its copies shown its own are queued first, so a step stopped halfway never forgets a version
    // undeleted, with the folder whose dw.json it is deleted with. A deploy of it that is settling
    // queues its own copy once it ends, if a list shows it there (`landed`).
    if (version) await this.queueOwnCopies(live, workspaceId, version)
    for (const key of ['versions', 'deploys', 'projects', 'roots', 'owned', 'begun'] as const) {
      const map = this[key] as Record<string, unknown>
      if (!(workspaceId in map)) continue
      const { [workspaceId]: _gone, ...rest } = map
      ;(this as unknown as Record<string, unknown>)[key] = rest
      await live(this.deps.store.set(KEYS[key], { ...rest } as JsonValue))
    }
    this.deps.onChange()
    void this.deletePending()
  }

  /**
   * Deletes every queued version that is not active; one that is no longer listed is forgotten.
   * One pass at a time. A delete that fails is looked for in `code list` again: Salesforce can
   * answer a timeout and still go on deleting, renaming the version `.deleted_<n>_<name>`, so one
   * gone or renamed counts as deleted; one still there stays queued for the next activation. A
   * version with no folder, whose folder no longer holds a ready sandbox role, or whose sandbox role
   * no longer has the id of the sandbox it was deployed to (or that has no id kept), is not touched:
   * it stays queued, listed as not deletable (`stuckVersions`).
   */
  deletePending(): Promise<void> {
    this.deleting = this.deleting.then(() => this.deleteNow()).catch(() => undefined)
    return this.deleting
  }

  private async deleteNow(): Promise<void> {
    if (this.pending.length === 0 || this.disposed) return
    // One check and one list per folder in a pass: versions queued with the same dw.json share them.
    const usable = new Map<string, Promise<boolean>>()
    const usableRoot = (root: string) => {
      let answer = usable.get(root)
      if (!answer) {
        answer = this.bounded(this.deps.b2c.instances(choiceOf(root)), HOST_LIMIT).then(
          ({ instances }) => instances.sandbox === 'ready',
          () => false
        )
        usable.set(root, answer)
      }
      return answer
    }
    // One list per folder and sandbox in a pass, each asked with that sandbox's id expected; a
    // change of sandbox drops them all.
    const lists = new Map<string, Promise<Record<string, unknown>[]>>()
    let changes = this.changes
    const listWith = (root: string, sandbox: string) => {
      if (changes !== this.changes) {
        lists.clear()
        changes = this.changes
      }
      const key = `${root}\n${sandbox}`
      let listed = lists.get(key)
      if (!listed) {
        listed = this.listVersions(root, sandbox)
        lists.set(key, listed)
      }
      return listed
    }
    let failure: string | null = null
    const stuck: string[] = []
    /**
     * Deletes the copy of `version` on `sandbox`: `done` once it is gone (or being deleted),
     * `waiting` while it is the active one there, `skipped` when it left the queue meanwhile (a
     * deploy over it), `blocked` while another sandbox is chosen, else a failure's code. Every call
     * carries that sandbox's id, which the runner checks on the very read of the file the call uses,
     * so a choice made during the pass sends nothing elsewhere.
     */
    const deleteCopy = async (version: string, root: string, sandbox: string): Promise<'done' | 'waiting' | 'skipped' | 'blocked' | { failure: string }> => {
      let listed: Record<string, unknown>[]
      try {
        listed = await listWith(root, sandbox)
      } catch (error) {
        return codeOf(error) === 'sandbox_changed' ? 'blocked' : { failure: codeOf(error) }
      }
      // The copy as the sandbox spells it (`sameVersion`): the delete names it so.
      const entry = isBeingDeleted(version) ? undefined : listedEntry(listed, version)
      // Queued on a deploy's mark alone: the copy listed is that deploy's only when modified while it
      // could run; any other is a person's, never deleted, and leaves the queue.
      const since = this.pendingMarks[version]?.[sandbox]
      if (entry && since !== undefined && !madeWhileRunning(entry, since)) {
        this.deps.log(`the code version ${version} listed there was not made by its workspace's deploy: not deleted`)
        return 'done'
      }
      if (entry?.active === true) return 'waiting'
      // Right before the delete, from the queue as it is now and not as the pass began: still
      // queued for this sandbox, and not what the owner deploys or uploads there. From this look to
      // marking the copy unsettled nothing awaits, so a deploy of it (`movingTo`, which never
      // deploys over an unsettled copy) can never begin in between.
      if (!this.pendingSandboxes[version]?.includes(sandbox) || this.ownedOn(version, sandbox)) return 'skipped'
      if (!entry) {
        // Gone, or renamed `.deleted_…` by a delete Salesforce went on with: settled.
        if (this.isUnsettled(version, sandbox)) await this.settleCopy(null, version, sandbox)
        return 'done'
      }
      // A mark kept from before (a restart, an earlier timeout) is not this pass's to clear.
      const already = this.isUnsettled(version, sandbox)
      const marked = this.markUnsettled(version, sandbox)
      try {
        // Stored before the delete starts: a worker restarted meanwhile still sees it unsettled.
        await this.bounded(marked, HOST_LIMIT)
      } catch (error) {
        if (!already) await this.settleCopy(null, version, sandbox)
        return { failure: codeOf(error) }
      }
      // Looked at again after that wait, with no other wait before the delete is issued: a deploy
      // may have settled the copy and taken it off the queue meanwhile, or the owner may now be
      // deploying it here. Then nothing is deleted, and no mark of this pass is left on it.
      if (!this.isUnsettled(version, sandbox) || !this.pendingSandboxes[version]?.includes(sandbox) || this.ownedOn(version, sandbox)) {
        if (!already && this.isUnsettled(version, sandbox)) await this.settleCopy(null, version, sandbox)
        return 'skipped'
      }
      try {
        // Recorded as issued at once, and until b2c returns (not until the bound below gives up on it).
        const deleting = this.whileDeleting(version, sandbox, this.deps.b2c.run(['code', 'delete', entry.id, '--force'], { role: 'sandbox', timeoutMs: DELETE_TIMEOUT_MS, sandboxId: sandbox, ...choiceOf(root) }))
        await this.bounded(deleting, {
          ms: DELETE_TIMEOUT_MS,
          code: 'b2c_timeout'
        })
        this.deps.log(`deleted the code version ${version}`)
      } catch (error) {
        if (codeOf(error) === 'sandbox_changed') {
          // Refused before it started: nothing is being deleted.
          await this.settleCopy(null, version, sandbox)
          return 'blocked'
        }
        // Still listed under its own name: Salesforce may still be deleting it. Unsettled.
        if (await this.stillListed(version, root, sandbox)) return { failure: codeOf(error) }
        this.deps.log(`the code version ${version} is being deleted (${codeOf(error)})`)
      }
      await this.settleCopy(null, version, sandbox)
      return 'done'
    }
    for (const version of [...this.pending]) {
      if (this.disposed) return
      const root = this.pendingRoots[version]
      // Its workspace's dw.json is gone, or no id says which sandbox a copy is on: nothing is
      // deleted, with no other file and on no other sandbox.
      const ids = [...(this.pendingSandboxes[version] ?? [])]
      if (root === undefined || ids.length === 0 || !(await usableRoot(root))) {
        stuck.push(version)
        continue
      }
      // Each copy on its own sandbox, only there. Only a copy really deleted leaves the queue, and
      // only it: the queue is never rewritten from what the pass read, so a copy queued meanwhile
      // stays, and one a deploy took off is not put back.
      let blocked = 0
      for (const sandbox of ids) {
        if (!this.pendingSandboxes[version]?.includes(sandbox)) continue
        const outcome = await deleteCopy(version, root, sandbox)
        if (this.disposed) return
        if (outcome === 'done') this.unqueueCopy(version, sandbox)
        else if (outcome === 'blocked') blocked++
        else if (typeof outcome === 'object') failure = outcome.failure
      }
      // Not deletable while every copy left is on a sandbox not chosen now.
      const left = this.pendingSandboxes[version] ?? []
      if (left.length > 0 && blocked >= left.length) stuck.push(version)
    }
    this.stuck = stuck
    if (stuck.length > 0) this.deps.log(`${stuck.length} code version(s) cannot be deleted: their dw.json is gone or names another sandbox`)
    await this.bounded(this.deps.store.set(KEYS.pending, [...this.pending]), HOST_LIMIT).catch(() => undefined)
    await this.bounded(this.deps.store.set(KEYS.pendingRoots, { ...this.pendingRoots }), HOST_LIMIT).catch(() => undefined)
    await this.bounded(this.deps.store.set(KEYS.pendingSandboxes, { ...this.pendingSandboxes }), HOST_LIMIT).catch(() => undefined)
    await this.bounded(this.deps.store.set(KEYS.pendingMarks, { ...this.pendingMarks }), HOST_LIMIT).catch(() => undefined)
    this.deps.onProblem('delete', failure)
    this.deps.onChange()
  }

  /**
   * The versions on the sandbox the dw.json of `root` names (none named: the one `configRoot()`
   * names), refused when it is not `sandbox`.
   */
  private async listVersions(root: string | undefined, sandbox: string): Promise<Record<string, unknown>[]> {
    const { json } = await this.bounded(this.deps.b2c.run(['code', 'list'], { role: 'sandbox', timeoutMs: LIST_TIMEOUT_MS, sandboxId: sandbox, ...(root !== undefined ? choiceOf(root) : {}) }), CODE_LIST_LIMIT)
    return listedVersions(json)
  }

  /**
   * Whether `version` is still on the sandbox under its own name (`sameVersion`), after a delete
   * that failed, with the same dw.json as the delete. A list that cannot be read says it may be:
   * the version stays queued.
   */
  private async stillListed(version: string, root: string, sandbox: string): Promise<boolean> {
    try {
      return listedEntry(await this.listVersions(root, sandbox), version) !== undefined
    } catch {
      return true
    }
  }

  /**
   * Whether the deploy of `flight` began uploading: a list of its sandbox, taken after it failed,
   * shows its name (free when it began: the upload made it). False when it does not; null when no
   * list can say.
   */
  private async uploadedBy(flight: Flight): Promise<boolean | null> {
    try {
      return listedEntry(await this.listVersions(flight.root, flight.sandbox), flight.name) !== undefined
    } catch {
      return null
    }
  }

  /**
   * A deploy this worker started has ended, its copy on its sandbox there (`there`: it ended well,
   * or a list after its failure shows the name), not there (a list shows none: it uploaded
   * nothing), or unknown (null: no list could say). When the workspace still has that name and
   * deploys on that sandbox, the copy is its own there or not; when it has another name now, was
   * removed or moved to another sandbox, a copy it left there is queued for deletion there. Unknown
   * changes nothing: never taken as its own on no proof, so at worst a copy of its own is left on
   * the sandbox, never a person's deleted. A later deploy of the same name there settles it instead.
   */
  private async landed(live: Live, flight: Flight, there: boolean | null): Promise<void> {
    const key = flightKey(flight.workspaceId, flight.sandbox)
    const current = this.flights.get(key)
    if (current?.token === flight.token) this.flights.delete(key)
    else if (current && sameVersion(current.name, flight.name)) return
    if (there === null) {
      // Its mark stays: the next list of that sandbox tells (`nameOn`, the deletion pass).
      this.deps.log(`whether a deploy began uploading to ${flight.name} cannot be told yet: its mark stays`)
      return
    }
    const id = flight.workspaceId
    if (this.begunOn(id, flight.name, flight.sandbox)?.at === flight.at) await this.setBegun(live, id, flight.sandbox, null)
    const name = this.versions[id]
    const owned = this.owned[id] ?? []
    if (name !== undefined && sameVersion(name, flight.name) && this.deploys[id]?.sandbox === flight.sandbox) {
      if (there && !owned.includes(flight.sandbox)) await this.setOwned(live, id, [...owned, flight.sandbox])
      else if (!there && owned.includes(flight.sandbox)) await this.setOwned(live, id, owned.filter((sandbox) => sandbox !== flight.sandbox))
      return
    }
    if (there) {
      await this.queueCopy(live, flight.root, flight.name, flight.sandbox)
      void this.deletePending()
    }
  }

  /** Stops the watcher and abandons a running deploy; returns the new generation. */
  private abandon(): number {
    this.generation++
    this.deploying?.abort()
    this.deploying = null
    const watcher = this.watcher
    this.watcher = null
    watcher?.stop()
    return this.generation
  }

  private fail(code: string): void {
    this.state = 'failed'
    this.reason = code
    this.deps.onChange()
  }

  private async setDeploy(live: Live, workspaceId: string, record: DeployRecord): Promise<void> {
    this.deploys = { ...this.deploys, [workspaceId]: record }
    await live(this.deps.store.set(KEYS.deploys, { ...this.deploys }))
  }

  /**
   * Starts the deploy; it runs outside the queue, and what follows its end is queued. The record
   * already says the version is not deployed, so a restart meanwhile never watches it. Called only
   * by a step that is live, with no wait in between: nothing is deployed after a dispose.
   */
  private deploy(generation: number, workspace: Workspace | ListedWorkspace, codeVersion: string, sandbox: string): void {
    if (this.disposed) return
    // Begun after its sandbox's list showed the name free, or over a copy shown its own: until it
    // ends, its copy there counts as the workspace's (`ownCopy`).
    const flight: Flight = { workspaceId: workspace.id, name: codeVersion, sandbox, root: this.roots[workspace.id], token: ++this.flightTokens, running: true, at: this.deps.timers.now() }
    this.flights.set(flightKey(workspace.id, sandbox), flight)
    // Marked begun in memory now; stored before anything goes up (below).
    const marking = this.markBegun(workspace.id, sandbox, { name: codeVersion, at: flight.at })
    // Whether the deploy itself was ever called: until then nothing can have gone up.
    let called = false
    const controller = new AbortController()
    this.deploying = controller
    this.state = 'deploying'
    this.reason = null
    this.restored = false
    this.deps.onChange()
    const signal = controller.signal
    const run = async (): Promise<string> => {
      // The mark holds across a restart: a later list of this sandbox showing the name tells the
      // deploy made it. Nothing goes up without it.
      await this.bounded(marking, HOST_LIMIT)
      // A version already active cannot be activated again (b2c's SCAPI backend refuses it after
      // the upload): its cartridges go up without `--activate`, into the version that runs, as the
      // watcher's own uploads do. Nothing is activated or reloaded by itself: b2c's reload passes
      // through another version of the sandbox, which only a person's Reload may do.
      const { active, id } = await this.activeOn(codeVersion, sandbox, signal)
      if (signal.aborted) throw new SandboxError('aborted')
      // Its copy as the sandbox spells it, when the list shows one; else its own name.
      const target = id ?? codeVersion
      const options: RunOptions = {
        role: 'sandbox',
        // The sandbox the pick or redeploy began on, checked on the read this deploy uses.
        sandboxId: sandbox,
        cwd: workspace.path,
        signal,
        timeoutMs: DEPLOY_TIMEOUT_MS
      }
      called = true
      if (active) {
        await this.deps.b2c.run(['code', 'deploy', '--code-version', target], options)
        return target
      }
      try {
        await this.deps.b2c.run(['code', 'deploy', '--code-version', target, '--activate'], options)
      } catch (error) {
        // The list could not say, or the version became active meanwhile: the cartridges went up.
        if (!isActiveRefusal(error, target)) throw error
        this.deps.log(`the code version ${target} was already active: deployed into it`)
      }
      return target
    }
    void run()
      .then(
        (target) => {
          flight.running = false
          return this.serial(async (live) => {
            // A whole deploy: its copy is there, whatever came since.
            await this.landed(live, flight, true)
            if (generation !== this.generation) return
            this.deploying = null
            // With the name as the sandbox spelled it, for the reload and a restored watcher.
            await this.setDeploy(live, workspace.id, { at: this.deps.timers.now(), complete: true, sandbox, version: target })
            this.deps.onNotice?.({ kind: 'deployed', workspace: workspace.name, codeVersion })
            // Another version is active now: a queued one may be deleted.
            void this.deletePending()
            if (generation === this.generation) await this.watch(generation, workspace, target, false, sandbox)
          })
        },
        (error) => {
          flight.running = false
          // A deploy never called, or one the runner says started no process (refused before a spawn,
          // or a process that could not start), uploaded nothing: settled as such, its mark cleared,
          // whatever a list could say. Else whether it began uploading, by a list of its sandbox now;
          // then, in turn, whose the copy is. Nothing runs after `dispose()`: its mark stays.
          if (!called || neverStarted(error)) {
            void this.serial((live) => this.landed(live, flight, false)).catch(() => undefined)
          } else if (!this.disposed) {
            void this.uploadedBy(flight)
              .then((there) => this.serial((live) => this.landed(live, flight, there)))
              .catch(() => undefined)
          }
          return this.serial(async () => {
            if (generation !== this.generation) return
            this.deploying = null
            const code = codeOf(error)
            this.deps.log(`deploy failed: ${code}`)
            this.deps.onNotice?.({ kind: 'deployFailed', workspace: workspace.name, code })
            this.fail(code)
          })
        }
      )
      .catch(() => undefined)
  }

  /**
   * Whether `version` is the active one on `sandbox`, by one `code list` of it (its id expected,
   * bounded like every list), and the name the list spells it with (`sameVersion`), null when not
   * listed; `active` null when the list cannot say, and then nothing is guessed.
   */
  private async activeOn(version: string, sandbox: string, signal: AbortSignal): Promise<{ active: boolean | null; id: string | null }> {
    try {
      const { json } = await this.bounded(this.deps.b2c.run(['code', 'list'], { role: 'sandbox', timeoutMs: LIST_TIMEOUT_MS, sandboxId: sandbox, signal }), CODE_LIST_LIMIT)
      const entry = listedEntry(listedVersions(json), version)
      return { active: entry?.active === true, id: entry?.id ?? null }
    } catch {
      return { active: null, id: null }
    }
  }

  private async watch(generation: number, workspace: Workspace, codeVersion: string, restored: boolean, sandbox: string): Promise<void> {
    let running: Running
    // Bounded like every wait; a watcher that starts after the bound is stopped at once.
    let starting: Promise<Running> | null = null
    try {
      running = await this.bounded(
        (starting = this.deps.b2c.start(['code', 'watch', '--code-version', codeVersion], {
          role: 'sandbox',
          // Only on the sandbox the version was deployed to.
          sandboxId: sandbox,
          cwd: workspace.path,
          jsonl: true,
          onEvent: (event) => {
            if (this.watcher !== running) return
            const signal = readWatchEvent(event)
            if (!signal) return
            if (signal.kind === 'changed') {
              if (this.state === 'watching') {
                this.state = 'uploading'
                this.deps.onChange()
              }
            } else if (signal.kind === 'uploaded') {
              this.files += signal.files
              this.lastUploadAt = this.deps.timers.now()
              this.state = 'watching'
              this.deps.onProblem('upload', null)
              this.deps.onChange()
            } else {
              this.state = 'watching'
              this.deps.onProblem('upload', 'upload_failed')
              this.deps.onChange()
            }
          }
        })),
        HOST_LIMIT
      )
    } catch (error) {
      void starting?.then(
        (late) => late.stop(),
        () => undefined
      )
      if (generation === this.generation) this.fail(codeOf(error))
      return
    }
    if (generation !== this.generation || this.disposed) {
      running.stop()
      return
    }
    this.watcher = running
    this.files = 0
    this.state = 'watching'
    this.reason = null
    this.restored = restored
    this.deps.onChange()
    void running.exited.then((exit) => {
      if (this.watcher !== running) return
      this.watcher = null
      if (exit.stopped) return
      this.fail(exit.reason ?? 'watch_ended')
    })
  }

  /** How many watchers this holds: never more than one. For tests. */
  watching(): number {
    return this.watcher ? 1 : 0
  }

  dispose(): void {
    this.disposed = true
    this.abandon()
  }
}
