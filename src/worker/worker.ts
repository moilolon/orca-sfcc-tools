// The plugin's worker: builds what src/core offers, answers `core.status`, then starts every piece
// listed in src/worker/pieces.ts with its own context. On deactivation it waits for every piece to
// stop, each within its own bound, then stops its own handlers.
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import type { OrcaWorkerApi } from 'orca/worker'
import { createB2c, type B2cDeps } from '../core/b2c'
import { createVersionProbe } from '../core/b2c-version'
import { translator } from '../core/i18n'
import { PIECE_IDS, type Disposable, type PieceContext, type PieceId, type WorkerPiece } from '../core/piece'
import { bridgedOrca } from '../core/bridge'
import { createSandboxChoices } from '../core/sandbox-choice'
import { createSettings, createSettingsScope, fromHome, SETTINGS_RETRY_MAX_MS, SETTINGS_RETRY_MS, toHome } from '../core/settings'
import { createStore } from '../core/store'
import { createWorkspaces, isLocal } from '../core/workspaces'
import type { CoreStatus } from '../protocol'
import { WORKER_PIECES } from './pieces'

/**
 * What tests replace: how processes start and what the machine looks like; the pieces started
 * (default: src/worker/pieces.ts); and how long deactivation waits for each one to stop.
 */
export type WorkerOverrides = Pick<B2cDeps, 'spawn' | 'platform' | 'env' | 'isFile' | 'isDirectory' | 'killTree' | 'homedir'> & {
  pieces?: readonly WorkerPiece[]
  disposeBoundMs?: number
  /** How long a status waits for b2c's version (`VERSION_WAIT_MS`). */
  versionWaitMs?: number
}

/** How long deactivation waits for one piece to stop before it goes on without it. */
export const DISPOSE_BOUND_MS = 5_000

/** What to stop on deactivation, by who started it: core's own handlers, or a piece. */
type Owned = { owner: PieceId | 'core'; disposable: Disposable }

let owned: Owned[] = []
let disposeBoundMs = DISPOSE_BOUND_MS
let logLine: (message: string) => void = () => {}

/** An error's code when it has a plain one, else `error`: never its message, which may hold anything. */
function codeOf(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? (error as { code: unknown }).code : undefined
  return typeof code === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? code : 'error'
}

export function createActivate(overrides: WorkerOverrides = {}) {
  return async function activate(host: OrcaWorkerApi): Promise<void> {
    // The `orca` of core and of every piece: a refusal a handler throws crosses to its caller with
    // its code (src/core/refusal.ts), where Orca would pass on only a host error code.
    const orca = bridgedOrca(host)
    disposeBoundMs = overrides.disposeBoundMs ?? DISPOSE_BOUND_MS
    const coreStore = createStore(orca.storage, 'core')
    // `b2c` is made below and asked only once a call runs: whether a folder has a file reads none.
    const platform = overrides.platform ?? process.platform
    const home = overrides.homedir ?? homedir()
    const workspaces = createWorkspaces(orca.host, coreStore, {
      hasConfig: (root) => b2c.hasConfig(root),
      // Picking or releasing a workspace may move the plugin to another one, and another project.
      onUploadingChanged: () => void workspaceMoved(),
      configFolder: (root) => b2c.configFolder(root),
      platform
    })
    // The plugin's own settings, kept per project in core's storage (src/core/settings.ts): those of
    // the project of the folder a call names, else of the workspace worked on; a workspace with no
    // project keeps them by its configuration file's folder. A write carries the token of the scope
    // the view showed: a salted hash, never the scope (it may hold a path).
    const settings = createSettings({
      store: coreStore,
      scope: createSettingsScope({ locate: (target) => workspaces.locate(target), configFolder: (root) => b2c.configFolder(root), platform }),
      token: async (scope) => createHash('sha256').update(`${await choices.salt()}\nsettings\n${scope}`).digest('hex'),
      // Started while Orca could not say which project is worked on: asked again until it can, 5 s
      // after, then twice as long each time, up to every 5 minutes (a focus change asks at once).
      retry: { ms: SETTINGS_RETRY_MS, maxMs: SETTINGS_RETRY_MAX_MS, setTimer: (run, ms) => setTimeout(run, ms), clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) }
    })
    let locale = await coreStore.get<string>('locale', 'en')
    const log = (message: string) => orca.log(message)
    logLine = log
    // The bound was read above; the rest of the overrides describe the machine b2c runs on.
    const { pieces = WORKER_PIECES, disposeBoundMs: _bound, versionWaitMs, ...machine } = overrides
    // A call may name only the folder of a local workspace Orca lists (or its main checkout).
    const knownRoots = async () => (await workspaces.list()).filter(isLocal).map((workspace) => workspace.path)
    // The sandbox chosen per configuration file, and the salt of the sandbox ids, in core's storage.
    const choices = createSandboxChoices(coreStore)
    const b2c = createB2c({ ...machine, settings, configRoot: () => workspaces.configRoot(), knownRoots, choices, log: (message) => log(`[core] ${message}`) })
    const t = translator(() => locale)
    // b2c's version, read once per b2c and shared by every status (src/core/b2c-version.ts): a
    // status waits for a read a few seconds at most, and the panel reads the setup again when the
    // read ends with something else than what it was told.
    const versions = createVersionProbe({
      executable: () => b2c.executable(),
      read: (signal) => b2c.version({ signal }),
      onChange: () => orca.panels.post('core.changed', { key: 'b2c' }),
      ...(versionWaitMs === undefined ? {} : { waitMs: versionWaitMs })
    })
    /** Whether a `core.changed` for a change of the settings is already on its way. */
    let changePosted = false
    /** The drain of focus changes the last `workspaceMoved` waits for (`focusMoved`'s promise). */
    let lastMoves: Promise<void> | null = null

    const handlers: Disposable[] = [
      // Its retry, while no project was told yet.
      settings,
      // The read of the version running, stopped; none started after.
      versions,
      orca.panels.handle('core.status', async (input) => {
        if (typeof input?.locale === 'string' && input.locale && input.locale !== locale) {
          locale = input.locale
          await coreStore.set('locale', locale)
        }
        return status({ recheck: input?.recheck === true })
      }),
      // The sandbox the sandbox role reads, in the file of the workspace the plugin works on.
      // Only for the file whose names the view showed: `file` is that file's token (`core.status`).
      orca.panels.handle('core.chooseSandbox', async (input) => {
        const name = input?.name
        const file = input?.file
        if ((name !== null && typeof name !== 'string') || typeof file !== 'string') throw Object.assign(new Error('invalid_params'), { code: 'invalid_params' })
        // Refused (`sandbox_file_changed`, `sandbox_not_found`) as every refusal is: thrown, and
        // carried to the panel by the bridge.
        await b2c.chooseSandbox(name || null, { file })
        return status()
      }),
      // One value of the settings, of the project worked on (the b2c path: of this machine).
      // Refused (`suffix_invalid`, `ref_invalid`, …, `settings_no_project`) with nothing kept, as
      // every refusal is: thrown, and carried to the panel by the bridge.
      orca.panels.handle('core.setSetting', async (input) => {
        const key = input?.key
        const token = input?.token
        if (typeof key !== 'string' || (key !== 'b2cPath' && typeof token !== 'string')) throw Object.assign(new Error('invalid_params'), { code: 'invalid_params' })
        const value = key === 'b2cPath' && typeof input?.value === 'string' ? fromHome(input.value.trim(), home) : input?.value
        // Refused (`settings_scope_changed`) when the view showed another project's values.
        await settings.set(key, value, key === 'b2cPath' ? {} : { token: token as string })
        return status()
      }),
      // The keys a write, or a move to another project, changed together are one post: the panel
      // reads the setup once for them.
      settings.onDidChange((key) => {
        if (changePosted) return
        changePosted = true
        queueMicrotask(() => {
          changePosted = false
          orca.panels.post('core.changed', { key })
        })
      }),
      // Each focus change, as it happens: a workspace with a file focused is the one kept, even
      // when nothing asks which workspace the plugin is on before the focus moves again. Every
      // change a drain takes in gets the same promise, which ends once none is pending: the
      // settings and the panel are read again once per drain, never once per change of a burst.
      orca.events.on('workspace.changed', (event) => {
        const moves = workspaces.focusMoved(event?.context?.workspaceId)
        if (moves === lastMoves) return
        lastMoves = moves
        void moves.then(workspaceMoved)
      })
    ]

    /** The workspace the plugin works on, as the panel was last told it; undefined before it was. */
    let shownWorkspace: string | null | undefined
    /**
     * After a focus change: when the workspace the plugin works on is another one, the panel reads
     * the setup again (`core.changed`), so the sandboxes it lists are always those of that file.
     */
    async function workspaceMoved(): Promise<void> {
      // Another project's values are told to the pieces that read them.
      await settings.refresh().catch(() => undefined)
      const now = (await workspaces.active?.().catch(() => null))?.workspace.id ?? null
      if (shownWorkspace === undefined || now === shownWorkspace) return
      shownWorkspace = now
      orca.panels.post('core.changed', { key: 'workspace' })
    }
    for (const disposable of handlers) owned.push({ owner: 'core', disposable })

    /**
     * The setup. b2c counts as found once `--version` printed a version; `recheck` (the setup's
     * refresh) reads it again. The version and the rest are asked side by side.
     */
    async function status({ recheck = false }: { recheck?: boolean } = {}): Promise<CoreStatus> {
      const [found, { config, instances, sandbox }] = await Promise.all([versions.state({ fresh: recheck }), b2c.instances()])
      const active = await workspaces.active?.().catch(() => null)
      const workspace = active ? { name: active.workspace.name, reason: active.reason } : null
      shownWorkspace = active?.workspace.id ?? null
      const { scope, sure, values, b2cPathSet, token, unknown } = await settings.state()
      const { b2cPath: _machine, ...own } = values
      return {
        b2c: found,
        config,
        instances,
        pieces: [...PIECE_IDS],
        workspace,
        sandbox: sandbox ?? { names: [], chosen: null, file: null, plain: null },
        // `unknown`: never told, the defaults unread; `stale`: the last ones told, while Orca cannot say.
        settings: { values: own, kept: scope !== null, token, ...(unknown ? { unknown: true } : sure ? {} : { stale: true }), b2cPath: toHome(b2cPathSet, home, platform) }
      }
    }

    // The values in force now, so the first change after it is told.
    void settings.refresh().catch(() => undefined)

    for (const piece of pieces) {
      const ctx: PieceContext = {
        orca,
        b2c,
        settings,
        store: createStore(orca.storage, piece.id),
        workspaces,
        t,
        log: (message) => log(`[${piece.id}] ${message}`)
      }
      try {
        const disposable = await piece.activate(ctx)
        if (disposable) owned.push({ owner: piece.id, disposable })
      } catch (error) {
        log(`[${piece.id}] failed to start: ${codeOf(error)}`)
      }
    }
  }
}

export default createActivate()

/**
 * Stops one thing within `ms`. A dispose that throws, rejects or never settles is logged by its
 * owner and its error code only, and never keeps the caller waiting past the bound.
 */
async function stopWithin({ owner, disposable }: Owned, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const outcome = await Promise.race([
      Promise.resolve()
        .then(() => disposable.dispose())
        .then(() => 'stopped' as const),
      new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), ms)
      })
    ])
    if (outcome === 'late') logLine(`[${owner}] did not stop within ${ms} ms`)
  } catch (error) {
    logLine(`[${owner}] failed to stop: ${codeOf(error)}`)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Orca awaits this before the worker stops. Every piece stops at once, side by side, each within
 * its own bound, newest first; then core's own handlers, so a piece can still be answered while it
 * stops. A piece that hangs or fails keeps none of the others from stopping.
 */
export async function deactivate(): Promise<void> {
  const current = owned
  owned = []
  const pieces = current.filter((each) => each.owner !== 'core').reverse()
  await Promise.all(pieces.map((each) => stopWithin(each, disposeBoundMs)))
  for (const each of current.filter((item) => item.owner === 'core').reverse()) await stopWithin(each, disposeBoundMs)
}
