// The errors piece's worker half, listed in src/worker/pieces.ts: reads each environment's log
// with `b2c logs get`, keeps a seen list per environment (seen.ts) keyed by signature
// (signature.ts), and tells the person what is new: a notification with how many, the sandbox's
// count on the status bar, and the section's view.
//
// The sandbox is read on a timer (Settings, in minutes; 0, the default, is off), the other three
// only when a person asks. Two reads of one environment never overlap: asking during a read joins
// it, and the next read after it ends runs on its own. A read stays marked as asked
// (`asked.<role>`) until it ends, so one a worker restart cut short runs again when the worker
// starts, within `RESUME_MS` of being asked. Each read asks for the ERROR and FATAL entries
// (`--level`) of the files a setting names (`--filter`), since a few minutes before the newest
// entry already read (`cursor.<role>`), at most `MAX_ENTRIES`; an entry counts once, by the
// newest time read from its own file. What is kept: per signature its counters and one bounded
// sample, masked, never a raw entry, in `seen.json` of the plugin's data folder (data-folder.ts),
// which every copy of the plugin shares; the cursors and the
// state of each read stay in the plugin's own storage. On its first start the piece copies the
// seen lists an older version kept in storage into `seen.json`, once, when that file does not
// exist yet, and leaves storage as it is.
//
// A list is kept per environment and, for the sandbox, per sandbox: `sandbox` for the plain keys
// of dw.json, `sandbox:<name>` for an entry of its `configs` chosen in the setup view
// (`sandboxListKey`). The cursor, the state of a read and its `asked` mark are per list too. A
// read takes its list when it is asked, from the dw.json of its workspace; one that another choice
// of sandbox overtook records nothing, so no entry of one sandbox lands in another's list.
//
// b2c's `logs get` reads only the last 64 KB of each log file (not a flag) and keeps at most
// `--count` entries, so a busy log can hold entries no read ever sees. That cannot be fixed here;
// it is detected, and the environment is marked "some entries may have been missed since <time>"
// in the view, when:
//   - a read got `MAX_ENTRIES` entries;
//   - the error entries of one file add up to nearly a whole window (`FULL_WINDOW_BYTES`);
//   - a file grew by more than its window since the last read, by `logs list`, which runs before
//     each read for the same files: whatever the level of its lines, so a window that warnings
//     or info lines filled counts too. A file not seen before counts when it is already larger
//     than its window and was written since the read's start.
import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { B2cError, sandboxListKey, sandboxMissing, type InstancesState } from '../../core/b2c'
import { isRole, ROLES, type Role } from '../../core/instances'
import { createOpenFile, type OpenFile } from '../../core/open-file'
import type { Disposable, PieceContext, WorkerPiece } from '../../core/piece'
import { activeWorkspace, isLocal } from '../../core/workspaces'
import { createSeenFileStore, DataFileError, dataFiles, dataFolder, DATA_VERSION, updateDataFile } from './data-folder'
import { FILE_WINDOW_BYTES, listArguments, maskedSamples, mergeEntries, occurrencesOf, readCalls, windowFull } from './digest'
import { createFrameResolver, type FrameResolver } from './frames'
import { messages, ROLE_KEYS } from './i18n'
import type { ErrorRow, OpenFrameResult, RoleErrors } from './protocol'
import { filtersOf } from './reader'
import { createSeenList, listKey, type Occurrence, type Sample, type SeenJson, type SeenStore } from './seen'

export { FILE_WINDOW_BYTES, FULL_WINDOW_BYTES, listArguments, MAX_ENTRIES, readArguments, readCalls } from './digest'
/** How far before the cursor a read starts, so an entry another server wrote late is still read. */
export const OVERLAP_MS = 5 * 60 * 1000
/** How long a file's own cursor is kept. */
const FILE_CURSOR_MS = 2 * 24 * 60 * 60 * 1000
/** How far back the first read of an environment looks. */
export const FIRST_READ_MS = 24 * 60 * 60 * 1000
/** How long after the worker starts the timer's first read runs, and a read cut short is run again. */
export const START_DELAY_MS = 5_000
/**
 * How long after it was asked a read cut short by a worker restart is run again when the worker
 * starts. Orca restarts a development plugin's worker whenever a file of its folder is saved, so a
 * read that was running then never ended and moved nothing.
 */
export const RESUME_MS = 15 * 60_000
// How long each b2c call of a read may take. A read runs on its own, never inside a panel's
// request (`errors.refresh` starts it and answers at once), so its calls together (the listing,
// then one per log file chosen: at most `LOG_FILES.length + 1`, seven, about ten and a half
// minutes) may take longer than a request may wait. `RESUME_MS` stays longer than that, so a
// read cut late in its run is still run again (a test holds it).
export const READ_TIMEOUT_MS = 90_000
/** Set in the piece's storage once its seen lists were copied to the data folder. */
export const MIGRATED_KEY = 'seenMoved'
/** The status bar item, declared in this piece's manifest. */
export const STATUS_ITEM = 'errors-new'

/** The piece's settings (src/core/settings.ts). */
export const SETTING_INTERVAL = 'errorsInterval'
export const SETTING_FILTER = 'errorsFilter'

export type ErrorsDeps = {
  now?: () => number
  setTimer?: (run: () => void, ms: number) => unknown
  clearTimer?: (handle: unknown) => void
  openFile?: OpenFile
  frames?: FrameResolver
  /** The data folder that holds `seen.json`; default `dataFolder()`, read when the piece starts. */
  dataFolder?: string
}

type ReadStatus = { lastRead: number | null; error: string | null; missedSince: number | null }

/**
 * Where reading stopped: the newest entry read, overall (null before any) and per file, and each
 * file's size as `logs list` gave it at the last read.
 */
type Cursor = { at: number | null; files: Record<string, number>; sizes: Record<string, number> }

function numbersOf(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) if (typeof item === 'number') out[key] = item
  return out
}

function cursorOf(value: unknown): Cursor | null {
  // An older worker kept one number.
  if (typeof value === 'number') return { at: value, files: {}, sizes: {} }
  if (!value || typeof value !== 'object') return null
  const at = (value as { at?: unknown }).at
  if (typeof at !== 'number' && at !== null) return null
  return { at, files: numbersOf((value as { files?: unknown }).files), sizes: numbersOf((value as { sizes?: unknown }).sizes) }
}

/** Each log file's size and last change, from a `logs list --json` answer. */
export function fileSizesOf(json: unknown): Map<string, { size: number; modified: number | null }> {
  const files = json && typeof json === 'object' ? (json as { files?: unknown }).files : undefined
  const out = new Map<string, { size: number; modified: number | null }>()
  if (!Array.isArray(files)) return out
  for (const file of files) {
    if (!file || typeof file !== 'object') continue
    const { name, size, lastModified } = file as Record<string, unknown>
    if (typeof name !== 'string' || typeof size !== 'number') continue
    const modified = typeof lastModified === 'string' ? Date.parse(lastModified) : Number.NaN
    out.set(name, { size, modified: Number.isNaN(modified) ? null : modified })
  }
  return out
}

/**
 * Whether a file outgrew b2c's window since the last read: it grew by more than the window, or,
 * not seen before (or shorter than before, so a new file under the same name), it is larger than
 * the window and was written since `since`.
 */
export function outgrewWindow(previous: Record<string, number>, current: Map<string, { size: number; modified: number | null }>, since: number): boolean {
  for (const [name, { size, modified }] of current) {
    const before = previous[name]
    if (before !== undefined && size >= before) {
      if (size - before > FILE_WINDOW_BYTES) return true
    } else if (size > FILE_WINDOW_BYTES && (modified === null || modified >= since)) {
      return true
    }
  }
  return false
}

/**
 * What one read is for: its environment, the list it keeps (`sandboxListKey`), the workspace whose
 * dw.json every b2c call of it names, that file's state when the read was asked, and the number of
 * sandbox choices seen then (a read overtaken by another choice records nothing).
 */
type Target = { role: Role; list: string; configRoot: string | null; state: InstancesState; choice: number }

/** The environment a stored list belongs to (`sandbox:<name>` is the sandbox's), or null. */
export function roleOfList(list: string): Role | null {
  const role = list.startsWith('sandbox:') ? 'sandbox' : list
  return isRole(role) ? role : null
}

function invalid(): Error {
  return Object.assign(new Error('invalid_params'), { code: 'invalid_params' })
}

function roleOf(input: unknown): Role {
  const role = input && typeof input === 'object' ? (input as { role?: unknown }).role : undefined
  if (!isRole(role)) throw invalid()
  return role
}

/** Minutes between reads of the sandbox: a whole number from 0 (off) to a day. */
export function intervalOf(value: unknown): number {
  const minutes = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : 0
  return Number.isFinite(minutes) && minutes > 0 ? Math.min(Math.round(minutes), 1440) : 0
}

export function createErrorsPiece(deps: ErrorsDeps = {}): WorkerPiece {
  return {
    id: 'errors',
    activate(ctx) {
      return start(ctx, deps)
    }
  }
}

function start(ctx: PieceContext, deps: ErrorsDeps): Disposable {
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((run: () => void, ms: number) => setTimeout(run, ms))
  const clearTimer = deps.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const openFile = deps.openFile ?? createOpenFile({ log: ctx.log })
  const frames = deps.frames ?? createFrameResolver()
  const seenPath = dataFiles(deps.dataFolder ?? dataFolder()).seen

  /** The seen lists an older version kept in storage, while they are not moved yet; null once they are. */
  async function storedLists(): Promise<Record<string, SeenJson> | null> {
    if ((await ctx.store.get<SeenJson>(MIGRATED_KEY, false)) === true) return null
    const found: Record<string, SeenJson> = {}
    for (const role of ROLES) {
      const value = await ctx.store.get<SeenJson>(listKey(role), null)
      if (value && typeof value === 'object' && !Array.isArray(value)) found[role] = value
    }
    return found
  }

  /**
   * Copies the seen lists an older version kept in the plugin's storage into `seen.json`, once:
   * only while that file does not exist, under its lock, and storage is left as it is. Marked done
   * in storage (`seenMoved`), so a later start never copies them again, even once the file is gone.
   */
  async function migrate(): Promise<boolean> {
    const found = await storedLists()
    if (found === null) return false
    // Nothing to copy, or already copied by another copy of the plugin: the file is not touched.
    let copied = false
    if (Object.keys(found).length > 0) {
      await updateDataFile<SeenJson>(seenPath, (current) => {
        if (current !== null) return undefined
        copied = true
        return { version: DATA_VERSION, roles: found }
      })
      if (copied) ctx.log('the seen lists were copied to the data folder')
    }
    await ctx.store.set(MIGRATED_KEY, true)
    return copied
  }

  // The copy runs first: every read and write of the seen list waits for it. Should it fail, a
  // write that finds no seen.json still starts from the lists in storage (`seed`), so the first
  // mark or read after an upgrade never leaves the old marks behind.
  const migration = migrate().catch((error) => {
    ctx.log(`the seen lists were not copied: ${error instanceof Error ? error.message : 'error'}`)
    return false
  })
  const file = createSeenFileStore(seenPath, { seed: { roles: storedLists, seeded: () => ctx.store.set(MIGRATED_KEY, true) } })
  const store: SeenStore = {
    get: async (key, fallback) => (await migration, file.get(key, fallback)),
    set: async (key, value) => (await migration, file.set(key, value)),
    update: async (key, change) => (await migration, file.update(key, change))
  }
  const seen = createSeenList(store)
  /** The reads running, by list: two reads of one list never overlap. */
  const reads = new Map<string, Promise<void>>()
  let stopped = false
  /** Raised on every choice of sandbox (`b2c.onSandboxChanged`). */
  let choices = 0
  // Each answer says which state it shows: this worker, and a number raised on every change of a
  // role, so the panel can drop an answer that arrives after a newer one.
  const worker = randomUUID()
  const versions = new Map<Role, number>()
  const bump = (role: Role) => void versions.set(role, (versions.get(role) ?? 0) + 1)

  /** The interval last read for the sandbox's timer: kept while the project cannot be told; null before it ever was. */
  let lastInterval: number | null = null
  /**
   * The interval of the project the plugin works on (the sandbox's timer and the view), the one
   * read last while its project cannot be told; null while it never was (unknown, which is not off).
   */
  async function readInterval(): Promise<number | null> {
    try {
      lastInterval = intervalOf((await ctx.settings.read()).errorsInterval)
    } catch {
      // A list that failed or was cut short tells nothing: the timer goes on as it was.
    }
    return lastInterval
  }

  /**
   * The workspace a read's b2c calls name as their `configRoot`, and whose cartridges a frame is
   * looked for in: the one the plugin works on
   * (`activeWorkspace`: the uploading one, else the focused one with a configuration file, else
   * the last one that had one), whose dw.json the logs were read with. Only a workspace on this
   * machine. The one place that decides.
   */
  async function frameRoot(): Promise<string | null> {
    try {
      const workspace = (await activeWorkspace(ctx.workspaces))?.workspace
      return workspace && isLocal(workspace) ? workspace.path : null
    } catch {
      return null
    }
  }

  const statusKey = (list: string) => `status.${list}`
  const cursorKey = (list: string) => `cursor.${list}`
  /** When the read running now was asked; kept until it ends, so a restarted worker runs it again. */
  const askedKey = (list: string) => `asked.${list}`
  const ASKED_PREFIX = 'asked.'

  /** The environment's list in the dw.json of `configRoot` (default: the workspace worked on), and that file's state. */
  async function targetOf(role: Role, configRoot?: string | null): Promise<Target> {
    const root = configRoot !== undefined ? configRoot : await frameRoot()
    // Taken before the file is read: a choice made meanwhile is seen.
    const choice = choices
    const state = await ctx.b2c.instances({ configRoot: root })
    return { role, list: sandboxListKey(role, state), configRoot: root, state, choice }
  }

  /** The list of `role` the view shows now: the one of the workspace worked on. */
  async function currentList(role: Role): Promise<string> {
    if (role !== 'sandbox') return role
    try {
      return (await targetOf(role)).list
    } catch {
      return role
    }
  }

  async function readStatus(list: string): Promise<ReadStatus> {
    const value = await ctx.store.get<SeenJson>(statusKey(list), null)
    const stored = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    return {
      lastRead: typeof stored.lastRead === 'number' ? stored.lastRead : null,
      error: typeof stored.error === 'string' ? stored.error : null,
      missedSince: typeof stored.missedSince === 'number' ? stored.missedSince : null
    }
  }

  async function updateStatusBar(): Promise<void> {
    // A seen list that cannot be read shows nothing: the view says why.
    const count = await seen.newCount(await currentList('sandbox')).catch(() => 0)
    try {
      await ctx.orca.host.call('statusBar.update', {
        id: STATUS_ITEM,
        text: String(count),
        tooltip: ctx.t(messages, 'statusTooltip', { count }),
        visible: count > 0
      })
    } catch {
      // Desktop only; a host without a status bar has nothing to show it on.
    }
  }

  async function changed(role: Role): Promise<void> {
    bump(role)
    if (stopped) return
    const newCount = await seen.newCount(await currentList(role))
    ctx.orca.panels.post('errors.changed', { role, newCount })
    if (role === 'sandbox') await updateStatusBar()
  }

  /**
   * Why a role's log cannot be read with the dw.json read now, as a code the panel words; null
   * when it can. Never a value of the file.
   */
  function refusalOf(state: InstancesState, role: Role): string | null {
    const { config, instances } = state
    if (config === 'invalid') return 'config_invalid'
    if (instances[role] === 'ready') return null
    if (role === 'sandbox' && sandboxMissing(state)) return 'sandbox_not_found'
    return instances[role] === 'incomplete' ? 'credentials_missing' : 'role_not_configured'
  }

  /** A read that could not run: why, kept with the last read's time untouched. */
  async function refused(target: Pick<Target, 'role' | 'list'>, code: string): Promise<void> {
    ctx.log(`the ${target.role} log was not read: ${code}`)
    await ctx.store.set(statusKey(target.list), { ...(await readStatus(target.list)), error: code })
  }

  async function read(target: Target, askedAt: number | undefined): Promise<void> {
    // The workspace and the list are chosen once, when the read is asked: every b2c call of this
    // read names its folder (`configRoot`), so a focus change meanwhile never reads one call with
    // another workspace's dw.json, and what it finds goes to that list or nowhere.
    const { role, list, configRoot } = target
    const state = await ctx.b2c.instances({ configRoot })
    const refusal = refusalOf(state, role)
    if (refusal) return refused(target, refusal)
    if (sandboxListKey(role, state) !== list || target.choice !== choices) {
      ctx.log(`the ${role} read was dropped: another sandbox was chosen`)
      return
    }
    // The log files of the project whose folder this read names, never of the one worked on now:
    // the whole read reads one project's files. A project that cannot be told reads nothing.
    let filters: string[]
    try {
      filters = filtersOf((await ctx.settings.read({ configRoot })).errorsFilter)
    } catch {
      return refused(target, 'settings_unavailable')
    }
    // Kept until the read ends: a worker restarted meanwhile runs it again.
    await ctx.store.set(askedKey(list), askedAt ?? now())
    const cursor = cursorOf(await ctx.store.get<SeenJson>(cursorKey(list), null))
    const since = cursor?.at != null ? cursor.at - OVERLAP_MS : now() - FIRST_READ_MS
    // Every call of the read reaches the sandbox it began on: one whose dw.json names another by
    // the time a call starts is refused (`sandbox_changed`), and the read with it.
    const sandboxId = role === 'sandbox' ? ((await ctx.b2c.sandboxId({ configRoot })) ?? undefined) : undefined
    const options = { role, configRoot, timeoutMs: READ_TIMEOUT_MS, ...(sandboxId ? { sandboxId } : {}) }
    // Before each call and after the last: a read whose piece was disposed, or whose sandbox was
    // chosen again (what b2c read may be either one's), starts no further call and records
    // nothing. Dropped, it writes nothing to the list's state either: the reason goes to the log.
    const dropped = (): boolean => {
      if (stopped) {
        ctx.log(`the ${role} read was dropped: the piece stopped`)
        return true
      }
      if (target.choice !== choices) {
        ctx.log(`the ${role} read was dropped: another sandbox was chosen`)
        return true
      }
      return false
    }
    if (dropped()) return
    // The files' sizes first: growth during the read then counts at the next one, never lost.
    let sizes: Map<string, { size: number; modified: number | null }> | null = null
    try {
      sizes = fileSizesOf((await ctx.b2c.run(listArguments(filters), options)).json)
    } catch (error) {
      ctx.log(`listing the ${role} log files failed: ${error instanceof B2cError ? error.code : 'error'}`)
    }
    // One call per log file chosen, one after the other (see digest.ts): whole or nothing, so a
    // call that fails records nothing of the others and leaves the cursor where it was.
    const answers: unknown[] = []
    for (const args of readCalls(filters, since)) {
      if (dropped()) return
      try {
        answers.push((await ctx.b2c.run(args, options)).json)
      } catch (error) {
        const code = error instanceof B2cError ? error.code : 'b2c_failed'
        // The runner found another sandbox in the dw.json than the read began on: dropped, as a
        // choice made meanwhile is, never said as the old list's problem.
        if (code === 'sandbox_changed' || dropped()) {
          ctx.log(`the ${role} read was dropped: ${code}`)
          return
        }
        ctx.log(`reading the ${role} log failed: ${code}`)
        await ctx.store.set(statusKey(list), { ...(await readStatus(list)), error: code })
        return
      }
    }
    if (dropped()) return
    const { all, perCall } = mergeEntries(answers)
    // An entry at or before the newest one read from its own file was counted by an earlier read;
    // a file not read before has nothing counted since the read's start.
    const entries = all.filter((entry) => !cursor || entry.timestamp > (cursor.files[entry.file] ?? since))
    const { occurrences, newest } = occurrencesOf(entries)
    const samples = await maskedSamples(newest, (text) => ctx.b2c.mask(text))
    const recorded: Occurrence[] = occurrences.map(({ signature, at }) => ({ signature, at, sample: samples.get(signature) as Sample }))
    const { added } = await seen.record(list, recorded)

    if (all.length > 0 || sizes !== null) {
      const newestAt = all.length > 0 ? Math.max(cursor?.at ?? 0, ...all.map((entry) => entry.timestamp)) : (cursor?.at ?? null)
      const files: Record<string, number> = {}
      const keepAfter = (newestAt ?? now()) - FILE_CURSOR_MS
      for (const [file, at] of Object.entries(cursor?.files ?? {})) if (at >= keepAfter) files[file] = at
      for (const entry of all) files[entry.file] = Math.max(files[entry.file] ?? 0, entry.timestamp)
      // The sizes of the files listed now; a failed listing keeps the last ones.
      const fileSizes = sizes ? Object.fromEntries([...sizes].map(([name, { size }]) => [name, size])) : (cursor?.sizes ?? {})
      await ctx.store.set(cursorKey(list), { at: newestAt, files, sizes: fileSizes })
    }
    // b2c kept at most MAX_ENTRIES in a call, and read only the end of each file: any cut, in any
    // call, means entries since the last read may never be seen. It is said in the view, never notified.
    const cut = answers.some((json, index) => windowFull(json, perCall[index])) || (sizes !== null && outgrewWindow(cursor?.sizes ?? {}, sizes, since))
    await ctx.store.set(statusKey(list), { lastRead: now(), error: null, missedSince: cut ? (cursor?.at ?? since) : null })
    if (cut) ctx.log(`the ${role} read may have missed entries`)
    if (added.length > 0 && !stopped) {
      const name = ctx.t(messages, ROLE_KEYS[role])
      try {
        await ctx.orca.host.call('notifications.show', {
          title: ctx.t(messages, 'notifyTitle', { role: name }),
          body: added.length === 1 ? ctx.t(messages, 'notifyBodyOne') : ctx.t(messages, 'notifyBody', { count: added.length })
        })
      } catch {
        // A notification that cannot be shown changes nothing: the view and the counter say it.
      }
    }
  }

  /**
   * Reads a list's log now, or joins the read of that list already running. `askedAt` is when a
   * read cut short by a restart was first asked: it is kept, so such a read is run again only
   * within `RESUME_MS`.
   */
  function refresh(target: Target, askedAt?: number): Promise<void> {
    const { role, list } = target
    const running = reads.get(list)
    if (running) return running
    const reading = (async () => {
      try {
        await read(target, askedAt)
      } catch (error) {
        // A seen list that cannot be read or locked fails the read: the view says why.
        const code = error instanceof B2cError || error instanceof DataFileError ? error.code : 'error'
        ctx.log(`reading the ${role} log failed: ${code}`)
        await ctx.store.set(statusKey(list), { ...(await readStatus(list)), error: code }).catch(() => undefined)
      } finally {
        reads.delete(list)
        // A read the worker's stop may have cut short stays asked, for the next worker.
        if (!stopped) await ctx.store.delete(askedKey(list)).catch(() => undefined)
        await changed(role).catch(() => undefined)
      }
    })()
    reads.set(list, reading)
    void changed(role).catch(() => undefined)
    return reading
  }

  /** Reads the list of `role` in the workspace worked on now. */
  async function refreshRole(role: Role): Promise<void> {
    return refresh(await targetOf(role))
  }

  async function list(role: Role): Promise<RoleErrors> {
    // One workspace for the whole answer: the environment's state, its list and the frames' files.
    const root = await frameRoot()
    const state = await ctx.b2c.instances({ configRoot: root })
    const { instances } = state
    const shown = sandboxListKey(role, state)
    // Taken before the rows: an answer that says it is not reading holds nothing older than the
    // last read, and nothing older than its version.
    const reading = reads.has(shown)
    const version = { worker, seq: versions.get(role) ?? 0 }
    const [rows, status, settings] = await Promise.all([seen.list(shown), readStatus(shown), readInterval()])
    const out: ErrorRow[] = []
    for (const row of rows) {
      const rowFrames = await Promise.all(
        row.sample.frames.map(async (frame) => {
          const local = root === null ? null : await frames.resolve(root, frame.file).catch(() => null)
          // Its path in the workspace, `/` between its parts, for a breakpoint; never the folder.
          const path = root !== null && local !== null ? relative(root, local).split('\\').join('/') : null
          return { ...frame, openable: local !== null, path: path && !path.startsWith('..') ? path : null }
        })
      )
      out.push({
        signature: row.signature,
        firstSeen: row.firstSeen,
        lastSeen: row.lastSeen,
        count: row.count,
        markedAt: row.markedAt ?? null,
        message: row.sample.message,
        logger: row.sample.logger,
        pipeline: row.sample.pipeline ?? null,
        level: row.sample.level ?? null,
        frames: rowFrames
      })
    }
    return {
      role,
      state: instances[role],
      reading,
      lastRead: status.lastRead,
      error: status.error,
      missedSince: status.missedSince,
      intervalMinutes: role === 'sandbox' ? (settings ?? 0) : 0,
      rows: out,
      version
    }
  }

  async function open(role: Role, signature: unknown, index: unknown): Promise<OpenFrameResult> {
    if (typeof signature !== 'string' || typeof index !== 'number' || !Number.isInteger(index) || index < 0) throw invalid()
    const row = (await seen.list(await currentList(role))).find((candidate) => candidate.signature === signature)
    const frame = row?.sample.frames[index]
    if (!frame) return { opened: false, reason: 'not_found' }
    const root = await frameRoot()
    if (root === null) return { opened: false, reason: 'no_workspace' }
    const path = await frames.resolve(root, frame.file)
    if (path === null) return { opened: false, reason: 'not_in_workspace' }
    // The person pressed the link to see the file: it is brought forward.
    // A file of a type the plugin's editor takes opens there, at the frame's line.
    const result = await openFile({ root, path, line: frame.line ?? undefined, focus: true, inEditor: true })
    return result.opened ? { opened: true } : { opened: false, reason: result.reason }
  }

  // The sandbox's timer. A tick reads, then schedules the next one, so two never overlap; a
  // change of the setting starts a new generation and the old one stops at its next step.
  //
  // The start's first read comes `START_DELAY_MS` after the interval is first known, whenever that
  // is: at the start, or, when the worker started while the project could not be told, once it is
  // (its every key told as changed). Before this, an unknown interval was read as off, so the start
  // set no timer, and the change told later scheduled a whole interval ahead (15 minutes for 15);
  // a change told while the start's own read was running dropped the start's delay the same way.
  // It stays owed until it runs: an interval changed while it waits keeps it at its time, and the
  // new interval follows it; turned off, it is let go.
  let timer: unknown = null
  let generation = 0
  /** The start's first read, owed until it runs, or until the interval is known to be off. */
  let firstOwed = true
  /** When the first read is due, set once the interval is first known. */
  let firstDue: number | null = null
  async function schedule(): Promise<void> {
    const mine = ++generation
    if (timer !== null) {
      clearTimer(timer)
      timer = null
    }
    const minutes = await readInterval()
    // Unknown: the first read waits for the project to be told (`onDidChange`), never at a default.
    if (stopped || mine !== generation || minutes === null) return
    if (minutes === 0) {
      firstOwed = false
      return
    }
    if (firstOwed) firstDue ??= now() + START_DELAY_MS
    const delay = firstOwed && firstDue !== null ? Math.max(0, firstDue - now()) : minutes * 60_000
    timer = setTimer(() => void tick(mine), delay)
  }
  async function tick(mine: number): Promise<void> {
    timer = null
    if (stopped || mine !== generation) return
    firstOwed = false
    await refreshRole('sandbox').catch(() => undefined)
    if (!stopped && mine === generation) await schedule()
  }

  const disposables: Disposable[] = [
    ctx.orca.panels.handle('errors.list', (input) => list(roleOf(input))),
    ctx.orca.panels.handle('errors.refresh', async (input) => {
      const role = roleOf(input)
      // A read that cannot run says why at once, and starts nothing.
      // The workspace and the list the read is for, chosen once: the check below and the read name its folder.
      const target = await targetOf(role)
      const refusal = reads.has(target.list) ? null : refusalOf(target.state, role)
      if (refusal) {
        await refused(target, refusal)
        await changed(role)
        return list(role)
      }
      // Started, not awaited: the answer says it is reading, and `errors.changed` brings the rest.
      void refresh(target)
      return list(role)
    }),
    ctx.orca.panels.handle('errors.mark', async (input) => {
      const role = roleOf(input)
      const signatures = (input as { signatures?: unknown }).signatures
      if (!Array.isArray(signatures) || !signatures.every((signature) => typeof signature === 'string')) throw invalid()
      await seen.mark(await currentList(role), signatures, now())
      await changed(role)
      return list(role)
    }),
    ctx.orca.panels.handle('errors.forget', async (input) => {
      const role = roleOf(input)
      const signature = (input as { signature?: unknown }).signature
      if (typeof signature !== 'string') throw invalid()
      await seen.forget(await currentList(role), signature)
      await changed(role)
      return list(role)
    }),
    ctx.orca.panels.handle('errors.open', (input) => {
      const role = roleOf(input)
      const { signature, frame } = input as { signature?: unknown; frame?: unknown }
      return open(role, signature, frame)
    }),
    ctx.settings.onDidChange((key) => {
      if (key === SETTING_INTERVAL) void schedule()
    }),
    // Another sandbox chosen: a read running for the last one records nothing, and the view and
    // the status bar count the new one's list.
    ctx.b2c.onSandboxChanged(() => {
      choices++
      void changed('sandbox').catch(() => undefined)
    })
  ]

  /**
   * Runs again, shortly after the start, each read a restart cut short not long ago, when its list
   * is still the one its environment reads; any other is let go.
   */
  async function resumeCutReads(): Promise<void> {
    const asked = (await ctx.store.keys()).filter((key) => key.startsWith(ASKED_PREFIX)).map((key) => key.slice(ASKED_PREFIX.length))
    for (const list of asked) {
      const role = roleOfList(list)
      const askedAt = await ctx.store.get<SeenJson>(askedKey(list), null)
      const age = typeof askedAt === 'number' ? now() - askedAt : -1
      if (role === null || typeof askedAt !== 'number' || age < 0 || age >= RESUME_MS) {
        await ctx.store.delete(askedKey(list))
        continue
      }
      ctx.log(`the ${role} read was cut short by a restart: it runs again`)
      resumed.push(setTimer(() => resume(role, list, askedAt), START_DELAY_MS))
    }
  }

  /**
   * Runs a cut read again when its list is still the one its environment reads; else lets it go:
   * the sandbox chosen since is another one, whose file must not fill that list. Counted as
   * reading from the moment it is asked.
   */
  function resume(role: Role, list: string, askedAt: number): void {
    if (stopped || reads.has(list)) return
    const waiting = { promise: Promise.resolve() }
    waiting.promise = (async () => {
      const target = await targetOf(role).catch(() => null)
      if (reads.get(list) === waiting.promise) reads.delete(list)
      if (target?.list === list && !stopped) return refresh(target, askedAt)
      await ctx.store.delete(askedKey(list)).catch(() => undefined)
      await changed(role).catch(() => undefined)
    })()
    reads.set(list, waiting.promise)
  }
  const resumed: unknown[] = []

  void updateStatusBar()
  void migration.then((copied) => (copied ? Promise.all(ROLES.map((role) => changed(role))) : undefined)).catch(() => undefined)
  void schedule()
  void resumeCutReads().catch(() => undefined)

  return {
    dispose() {
      stopped = true
      generation++
      if (timer !== null) clearTimer(timer)
      timer = null
      for (const handle of resumed) clearTimer(handle)
      for (const disposable of disposables) disposable.dispose()
    }
  }
}

export const piece: WorkerPiece = createErrorsPiece()
