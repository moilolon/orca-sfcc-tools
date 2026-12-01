// The workspace list, the workspace that uploads with its code version, and the workspace the
// plugin works on. The uploading workspace is picked by hand in the sandbox piece and stored; it
// never follows the focused workspace. Other pieces read it with `uploading()` or `upload()`.
//
// The workspace worked on (`active()`, whose folder `configRoot()` names) is the uploading one;
// else the focused one when it has a configuration file; else the last local workspace that had
// one, kept by id in core's storage (a worker restart keeps it), let go once it is removed or no
// longer on this machine, and replaced as soon as another one with a file is focused or the
// uploading one is released; else the focused one. Moving to a project that is not an SFCC one
// keeps the environments, the errors and the engine's index on the last SFCC one.
import type { OrcaWorkerApi } from 'orca/worker'
import type { ActiveReason, ActiveWorkspace, Workspace, Workspaces } from './piece'
import { folderKey, type Located, type ScopeTarget } from './settings'
import type { Store } from './store'

export type { ActiveReason, ActiveWorkspace, Workspace, Workspaces }

const UPLOADING_KEY = 'uploading'
/** The code version the uploading workspace uploads to, set with it by the sandbox piece. */
const UPLOADING_VERSION_KEY = 'uploadingVersion'
/** The id of the last local workspace focused (or released) with a configuration file. */
export const KEPT_KEY = 'keptWorkspace'

/** Whether the workspace's folder is on this machine, so its `path` can be read here. */
export function isLocal(workspace: Pick<Workspace, 'hostId'>): boolean {
  return workspace.hostId === null || workspace.hostId === 'local'
}

/** A workspace as `listWorkspaces` gives it: with the id of its project, when Orca names one. */
export type ListedWorkspace = Workspace & { projectId: string | null }

/**
 * Every workspace Orca lists, and whether the list is whole. A list Orca cut short
 * (`truncated`) says nothing about a workspace missing from it: never read that as removed.
 * `signal` cancels the call (a caller passes `AbortSignal.timeout(…)` so a host that does not
 * answer never holds it).
 */
export async function listWorkspaces(host: OrcaWorkerApi['host'], options: { signal?: AbortSignal } = {}): Promise<{ workspaces: ListedWorkspace[]; complete: boolean }> {
  const answer = await host.call('workspace.list', undefined, options)
  return {
    workspaces: answer.workspaces.map(({ id, name, path, branch, kind, hostId, projectId }) => ({ id, name, path, branch, kind, hostId: hostId ?? null, projectId: projectId ?? null })),
    complete: answer.truncated !== true
  }
}

/**
 * The ids of the projects hidden from Orca's sidebar, whose workspaces `workspace.list` may leave
 * out even when it is not truncated. Null when this Orca cannot say (no `project.list`, a list
 * cut short, or a failure): then no project can be taken as fully listed.
 */
export async function hiddenProjects(host: OrcaWorkerApi['host'], options: { signal?: AbortSignal } = {}): Promise<string[] | null> {
  if (!host.has('project.list')) return null
  try {
    const answer = await host.call('project.list', undefined, options)
    if (answer.truncated) return null
    return answer.projects.filter((project) => project.hidden === true).map((project) => project.id)
  } catch {
    return null
  }
}

/**
 * The workspace the plugin works on, by `active()` when the workspaces have it, else by the rule
 * it replaced (the uploading one, else the focused one): the one place a piece asks.
 */
export async function activeWorkspace(workspaces: Workspaces): Promise<ActiveWorkspace | null> {
  if (workspaces.active) return workspaces.active()
  const uploading = await workspaces.uploading()
  if (uploading) return { workspace: uploading, reason: 'uploading' }
  const focused = await workspaces.focused()
  return focused ? { workspace: focused, reason: 'focused' } : null
}

/** How long whether a folder has a configuration file is waited for: a folder that does not answer has none. */
export const HAS_CONFIG_BOUND_MS = 3_000

export type WorkspacesOptions = {
  /**
   * Whether a local folder has a configuration file, without reading it (`b2c.hasConfig`). Left
   * out, every local folder counts as having one, so the focused workspace always wins.
   */
  hasConfig?: (root: string) => Promise<boolean>
  /**
   * Called once the uploading workspace was set or released (`setUploading`): the workspace the
   * plugin works on may be another one now.
   */
  onUploadingChanged?: () => void
  /**
   * The folder whose configuration file a call naming `root` reads (`b2c.configFolder`): what
   * `locate` matches a named folder against when no workspace has that path (a main checkout).
   */
  configFolder?: (root: string) => Promise<string | null>
  /** The platform, for comparing folders (one letter case on Windows). Default: this machine's. */
  platform?: string
  /** The clock of how long the folders of a list's workspaces are kept (`FOLDERS_TTL_MS`). */
  now?: () => number
}

/**
 * How long the configuration folder of each workspace of one list is kept, for matching a folder
 * named to its workspaces (a main checkout): while the list is the same, at most this long, so a
 * `dw.json` added or removed counts again soon.
 */
export const FOLDERS_TTL_MS = 30_000

/** How long a focus change waits for Orca's list before it lets that change go. */
export const FOCUS_LIST_BOUND_MS = 5_000

/** The workspaces as core builds them: with `focusMoved`, which only core's worker calls. */
export type CoreWorkspaces = Workspaces & {
  /**
   * The focus moved to `workspaceId` (Orca's `workspace.changed`): when it is a local workspace
   * with a configuration file, it is the one kept from now on, whether or not anything asks
   * `active()` before the focus moves again. One step runs at a time, with one list; the changes
   * that come while it runs are taken in together by the next one, newest first, so a burst costs
   * `focusMoved` at most two lists and a slow check never keeps an older workspace over a newer one.
   * A step whose list fails asks once more at once, then leaves its changes to the next step, or to
   * the next `active()` (which takes them in with its own list before it reads the focus), whichever
   * comes first; a release of the uploading workspace drops them, being newer. Every
   * change one drain takes in gets the same promise, which resolves once none is pending: a caller
   * that reacts once per drain (the worker's `workspaceMoved`) reacts once per burst. Never throws.
   */
  focusMoved(workspaceId: string | null | undefined): Promise<void>
  /**
   * What the list says of a target's project (src/core/settings.ts, `Located`): from the very list
   * `active()` decides the workspace worked on by, a row of the workspace named, or the rows of the
   * folder named (its workspaces, else those whose configuration file is in it). A row naming its
   * project is enough; no project is told only by a whole list that shows the workspace; a failed,
   * cut or silent list tells nothing (`unknown`). Never throws.
   */
  locate(target: ScopeTarget): Promise<Located>
}

export function createWorkspaces(host: OrcaWorkerApi['host'], store: Store, options: WorkspacesOptions = {}): CoreWorkspaces {
  const strip = ({ projectId: _project, ...workspace }: ListedWorkspace): Workspace => workspace
  async function list(): Promise<Workspace[]> {
    return (await listWorkspaces(host)).workspaces.map(strip)
  }
  async function byId(id: string | null | undefined): Promise<Workspace | null> {
    if (!id) return null
    return (await list()).find((workspace) => workspace.id === id) ?? null
  }
  async function focusedId(): Promise<string | null> {
    const context = await host.call('workspace.readContext')
    return typeof context?.workspaceId === 'string' ? context.workspaceId : null
  }
  async function focused(): Promise<Workspace | null> {
    return byId(await focusedId())
  }
  async function uploading(): Promise<Workspace | null> {
    return byId(await store.get<string | null>(UPLOADING_KEY, null))
  }
  /** Whether a workspace is on this machine and has a configuration file; a folder that does not answer has none. */
  async function hasConfig(workspace: Workspace): Promise<boolean> {
    if (!isLocal(workspace)) return false
    if (!options.hasConfig) return true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        options.hasConfig(workspace.path).catch(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), HAS_CONFIG_BOUND_MS)
        })
      ])
    } finally {
      clearTimeout(timer)
    }
  }
  /** The focus changes being taken in, one after the other. */
  let moves: Promise<void> = Promise.resolve()
  /** Keeps `workspaceId`; with `gathered`, only while no release came since its change was gathered. */
  async function keep(workspaceId: string, gathered?: number): Promise<void> {
    const kept = await store.get<string | null>(KEPT_KEY, null)
    if (gathered !== undefined && gathered !== releases) return
    if (kept !== workspaceId) await store.set(KEPT_KEY, workspaceId)
  }
  /** The workspace worked on, with the list it was decided by (none asked when nothing could be one). */
  async function resolveActive(): Promise<{ active: ActiveWorkspace | null; listed: ListedWorkspace[]; complete: boolean }> {
    // A focus change still being taken in is seen first (each is bounded).
    await moves
    // Changes a burst left behind when both its lists failed are taken in with this list, before
    // the focus is read: the kept workspace is never older than one list per change would keep.
    let fresh: { workspaces: ListedWorkspace[]; complete: boolean } | null = null
    if (carried.length > 0) {
      fresh = await listWorkspaces(host)
      if (!draining) {
        draining = true
        moves = drain(fresh.workspaces)
      }
      await moves
    }
    const uploadId = await store.get<string | null>(UPLOADING_KEY, null)
    const focusId = uploadId ? null : await focusedId()
    const keptId = await store.get<string | null>(KEPT_KEY, null)
    // Nothing uploads, is focused or is kept: no workspace, and nothing to ask Orca.
    if (!uploadId && !focusId && !keptId) return { active: null, listed: [], complete: true }
    const { workspaces: listed, complete } = fresh ?? (await listWorkspaces(host))
    const done = (active: ActiveWorkspace | null) => ({ active, listed, complete })
    const find = (id: string | null | undefined) => {
      const found = id ? listed.find((workspace) => workspace.id === id) : undefined
      return found ? strip(found) : null
    }
    const upload = find(uploadId)
    if (upload) return done({ workspace: upload, reason: 'uploading' })
    const focus = find(uploadId ? await focusedId() : focusId)
    if (focus && (await hasConfig(focus))) {
      await keep(focus.id)
      return done({ workspace: focus, reason: 'focused' })
    }
    if (keptId) {
      const kept = find(keptId)
      // Still listed, local and with a file (the focused one was just found to have none).
      if (kept && kept.id !== focus?.id && (await hasConfig(kept))) return done({ workspace: kept, reason: 'kept' })
      // Removed (only a whole list can say so), no longer on this machine, or its file gone: let go.
      if (kept || complete) await store.delete(KEPT_KEY)
    }
    return done(focus ? { workspace: focus, reason: 'focused' } : null)
  }
  async function active(): Promise<ActiveWorkspace | null> {
    return (await resolveActive()).active
  }
  const platform = options.platform ?? process.platform
  const sameFolder = (a: string, b: string) => folderKey(a, platform) === folderKey(b, platform)
  /** What `rows` (the rows of one workspace, or of one folder) say of its project, by a list that is whole or not. */
  function verdict(rows: ListedWorkspace[], complete: boolean, root: string | null): Located {
    const named = rows.find((row) => row.projectId)
    const workspaceId = rows.length === 1 ? rows[0].id : undefined
    if (named?.projectId) return { kind: 'project', projectId: named.projectId, workspaceId: named.id, root: isLocal(named) ? named.path : root }
    // No project is a fact only of a whole list that shows it.
    if (rows.length === 0 || !complete) return { kind: 'unknown' }
    const local = root ?? rows.find(isLocal)?.path ?? null
    return local ? { kind: 'folder', root: local, workspaceId } : { kind: 'nowhere', workspaceId }
  }
  /** The configuration folder of each local workspace of the last list it was asked for, by path. */
  let folders: { list: string; at: number; byPath: Map<string, string | null> } | null = null
  const now = options.now ?? Date.now
  /**
   * The folders of `rows`' files, each asked once per list (`b2c.configFolder` reads whether up to
   * two `dw.json` exist): kept while the list is the same, at most `FOLDERS_TTL_MS`.
   */
  async function foldersOf(rows: ListedWorkspace[], configFolder: (root: string) => Promise<string | null>): Promise<Map<string, string | null>> {
    const list = JSON.stringify(rows.map((row) => [row.id, row.path]))
    if (folders && folders.list === list && now() - folders.at < FOLDERS_TTL_MS) return folders.byPath
    const byPath = new Map<string, string | null>()
    for (const row of rows) byPath.set(row.path, await configFolder(row.path).catch(() => null))
    folders = { list, at: now(), byPath }
    return byPath
  }
  async function locate(target: ScopeTarget): Promise<Located> {
    try {
      if (target.configRoot === null) return { kind: 'none' }
      if (typeof target.configRoot === 'string') {
        const root = target.configRoot
        const { workspaces: listed, complete } = await listWorkspaces(host)
        const local = listed.filter(isLocal)
        let rows = local.filter((row) => sameFolder(row.path, root))
        if (rows.length === 0 && options.configFolder) {
          // A main checkout whose file its worktrees read.
          const byPath = await foldersOf(local, options.configFolder)
          rows = local.filter((row) => {
            const folder = byPath.get(row.path)
            return !!folder && sameFolder(folder, root)
          })
        }
        return verdict(rows, complete, root)
      }
      if (target.workspaceId) {
        const { workspaces: listed, complete } = await listWorkspaces(host)
        const row = listed.find((workspace) => workspace.id === target.workspaceId)
        return verdict(row ? [row] : [], complete, row && isLocal(row) ? row.path : null)
      }
      const { active, listed, complete } = await resolveActive()
      if (!active) return complete ? { kind: 'none' } : { kind: 'unknown' }
      const row = listed.find((workspace) => workspace.id === active.workspace.id)
      return verdict(row ? [row] : [], complete, row && isLocal(row) ? row.path : null)
    } catch {
      return { kind: 'unknown' }
    }
  }
  /**
   * The workspaces focused since the step running began, oldest first, each once (a burst between
   * a few workspaces holds a few). The next step takes them all in with one list.
   */
  let pending: string[] = []
  /**
   * The changes of a step whose list failed twice, oldest first: taken in by the next step, before
   * the changes that came since, so a failed list never drops them.
   */
  let carried: string[] = []
  /** Whether a step is running: `moves` ends only once no change is pending. */
  let draining = false
  /**
   * Raised by each release of the uploading workspace, which keeps it: a change gathered before it
   * is older, and a step that gathered one keeps nothing once it moved.
   */
  let releases = 0
  /** `later` after `earlier`, each workspace once, at its newest place. */
  const merged = (earlier: string[], later: string[]) => [...earlier.filter((id) => !later.includes(id)), ...later]
  /**
   * Takes in every focus change of `ids` with one list: the newest of them with a configuration file
   * is kept, so the kept workspace is the last focused with one, however many changes one step
   * gathered. A step that finds none keeps what was kept. False when Orca could not list.
   */
  async function takeIn(ids: string[], gathered: number, given?: ListedWorkspace[]): Promise<boolean> {
    let listed: ListedWorkspace[]
    if (given) listed = given
    else {
      try {
        listed = (await listWorkspaces(host, { signal: AbortSignal.timeout(FOCUS_LIST_BOUND_MS) })).workspaces
      } catch {
        return false
      }
    }
    try {
      for (const id of [...ids].reverse()) {
        const found = listed.find((workspace) => workspace.id === id)
        if (found && (await hasConfig(strip(found)))) {
          // A release since these changes came keeps a newer workspace: theirs is older.
          await keep(id, gathered)
          break
        }
      }
    } catch {
      // Storage could not keep it: `active()` looks again when it is asked.
    }
    return true
  }
  /** Every pending (and carried) change, step by step; the first step with `given`, a list just read, when there is one. */
  async function drain(given?: ListedWorkspace[]): Promise<void> {
    try {
      // A change brings back the ones a failed list carried, whatever its own workspace.
      for (let first = true; pending.length > 0 || (first && carried.length > 0); first = false) {
        const ids = merged(carried, pending)
        pending = []
        carried = []
        const gathered = releases
        if (await takeIn(ids, gathered, first ? given : undefined)) continue
        // Orca could not list (busy): once more at once, with the changes that came meanwhile, as
        // the list of the next change would have been asked one at a time. A release meanwhile
        // dropped what was pending then, and makes these changes older than what it kept.
        const again = merged(releases === gathered ? ids : [], pending)
        pending = []
        if (again.length === 0) continue
        const regathered = releases
        if (!(await takeIn(again, regathered)) && releases === regathered) carried = again
      }
    } finally {
      draining = false
    }
  }
  function focusMoved(workspaceId: string | null | undefined): Promise<void> {
    const id = typeof workspaceId === 'string' && workspaceId ? workspaceId : null
    // A burst is coalesced: while a step runs, a change only records its workspace, and one more
    // step takes in every one recorded meanwhile, so `active()` waits for at most two lists (four
    // when Orca fails a list). A change while none runs starts a drain of its own, even with no
    // workspace (the focus left every one), so each drain's promise stands for its changes.
    if (id) pending = merged(pending, [id])
    if (!draining) {
      draining = true
      moves = drain()
    }
    return moves
  }
  return {
    list,
    focused,
    uploading,
    active,
    focusMoved,
    locate,
    async upload() {
      const workspace = await uploading()
      const codeVersion = await store.get<string | null>(UPLOADING_VERSION_KEY, null)
      return workspace && typeof codeVersion === 'string' && codeVersion ? { workspace, codeVersion } : null
    },
    async setUploading(workspaceId, codeVersion = null) {
      // The workspace released stays the one worked on while the focus is on one with no file: it
      // uploaded, so it had one. Read from storage alone, so a release never waits on the host;
      // `active()` checks it is still listed and local before it is used.
      const released = workspaceId === null ? await store.get<string | null>(UPLOADING_KEY, null) : null
      if (typeof released === 'string' && released) {
        // The focus changes not yet taken in are older than the release: none replaces it.
        releases++
        pending = []
        carried = []
        await keep(released)
      }
      if (workspaceId === null) await store.delete(UPLOADING_KEY)
      else await store.set(UPLOADING_KEY, workspaceId)
      if (workspaceId === null || !codeVersion) await store.delete(UPLOADING_VERSION_KEY)
      else await store.set(UPLOADING_VERSION_KEY, codeVersion)
      try {
        options.onUploadingChanged?.()
      } catch {
        // The listener's failure is its own: the workspace was set.
      }
    },
    async configRoot() {
      const workspace = (await active())?.workspace
      return workspace && isLocal(workspace) ? workspace.path : null
    }
  }
}
