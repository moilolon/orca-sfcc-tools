// The plugin's own settings, chosen in the setup view (src/panel/panel.tsx), typed, and their
// changes: the one place a piece reads a value from. The manifest declares none and Orca's settings
// are never read: the values live in core's storage. Each value but the b2c path is kept per
// project, under the id Orca gives the project of the workspace the plugin works on (one for all its
// worktrees), or, for a workspace with no project, under the folder of its configuration file, as
// the sandbox choice is (src/core/sandbox-choice.ts); the b2c path is kept for the machine. A
// project with nothing kept reads the defaults; so does one removed from Orca and added again, which
// gets a new id. No imports but types: the panel loads it for the values each control offers.
import type { JsonValue } from 'orca'
import type { Suffixes } from './instances.ts'
import type { Store } from './store.ts'
import { validRef } from './git-ref.ts'

export type SettingsValues = {
  /** The b2c executable: `b2c` on PATH, or the path set for this machine in the setup view. */
  b2cPath: string
  developmentSuffix: string
  stagingSuffix: string
  productionSuffix: string
  /** Whether the engine reads the `metadataRef` ref at all. */
  readMetadataRef: boolean
  /** The git ref whose site archives and metadata the engine reads when the checkout has none. */
  metadataRef: string
  /** Minutes between reads of the sandbox's log: one of `ERRORS_INTERVALS`, 0 for none. */
  errorsInterval: number
  /** The log files the errors piece reads, by prefix: some of `LOG_FILES`, in its order. */
  errorsFilter: readonly string[]
  /** Put before a workspace's name to make the code version it uploads to. */
  codeVersionPrefix: string
  /**
   * The keys of the project's tickets (`ABC` for `ABC-1234`), upper case: a workspace whose name or
   * branch holds a ticket of one of them uploads to a code version named after that ticket, with no
   * prefix. None: every version is `<prefix><slug>`.
   */
  ticketKeys: readonly string[]
}

export type SettingKey = keyof SettingsValues
/** Every value but the b2c path, which is the machine's: kept per project. */
export type ProjectSettingKey = Exclude<SettingKey, 'b2cPath'>
export type ProjectValues = Omit<SettingsValues, 'b2cPath'>

export const PROJECT_SETTING_KEYS: readonly ProjectSettingKey[] = [
  'developmentSuffix',
  'stagingSuffix',
  'productionSuffix',
  'readMetadataRef',
  'metadataRef',
  'errorsInterval',
  'errorsFilter',
  'codeVersionPrefix',
  'ticketKeys'
]

/**
 * How often the sandbox's log may be read on its own, in minutes; 0 is never. The engine's
 * `DEFAULT_METADATA_REF`, the errors piece's `intervalOf` and `filtersOf` and the sandbox piece's
 * `prefixOf` take every value offered here as it is: each piece's tests hold it.
 */
export const ERRORS_INTERVALS: readonly number[] = [0, 5, 15, 30, 60]

/**
 * The log files the errors piece can read, by the prefix `b2c logs get --filter` takes: those the
 * platform writes ERROR and FATAL entries to (the system's and the custom loggers' error and fatal
 * files), and every named custom logger's file (`custom-`, which holds all levels). A read keeps
 * only ERROR and FATAL entries, so a file of another level (`warn`, `info`, `debug`) would bring
 * nothing and is not offered.
 */
export const LOG_FILES: readonly string[] = ['error', 'customerror', 'fatal', 'customfatal', 'custom-']

/** The defaults, the values the manifest declared before the settings moved here. */
export const DEFAULT_SETTINGS: Readonly<SettingsValues> = {
  b2cPath: 'b2c',
  developmentSuffix: '-dev',
  stagingSuffix: '-stg',
  productionSuffix: '-prd',
  readMetadataRef: true,
  metadataRef: 'origin/data/metadata',
  errorsInterval: 0,
  errorsFilter: ['error', 'customerror'],
  codeVersionPrefix: 'ws-',
  ticketKeys: []
}

/** The longest prefix: a code version is a folder name on WebDAV (the sandbox piece's `MAX_PREFIX`). */
export const MAX_PREFIX = 16
export const MAX_SUFFIX = 16
export const MAX_REF = 200
export const MAX_B2C_PATH = 1024
/**
 * The longest ticket key and the most keys a project keeps (the sandbox piece's `MAX_TICKET_KEY` and
 * `MAX_TICKET_KEYS`): a ticket names a code version, a folder name on WebDAV.
 */
export const MAX_TICKET_KEY = 10
export const MAX_TICKET_KEYS = 10
/** The longest text the ticket keys' field takes: every key, each with a comma and a space. */
export const MAX_TICKET_KEYS_TEXT = MAX_TICKET_KEYS * (MAX_TICKET_KEY + 2)

/** Letters, digits, `-` and `_`: what a code version name holds, nothing a shell or a URL reads. */
const PREFIX = /^[A-Za-z0-9_-]+$/
/** What a key of dw.json is written with (`hostname-dev`, `client-id_stg`); empty turns a role off. */
const SUFFIX = /^[A-Za-z0-9._-]*$/
const CONTROL = /[\u0000-\u001f\u007f]/
/** A ticket key as typed: an ASCII letter, then ASCII letters or digits (kept in upper case). */
const TICKET_KEY = /^[A-Za-z][A-Za-z0-9]*$/
/** What separates the keys typed in the field. */
const KEY_SEPARATORS = /[\s,]+/

/** The ref rule is the one the engine's `git.ts` hands git by (src/core/git-ref.ts): never a copy. */
export { validRef }

/** A value a setting takes, as it is kept, or the code of its refusal. */
export type SettingCheck = { ok: true; value: JsonValue } | { ok: false; code: string }

const refused = (code: string): SettingCheck => ({ ok: false, code })

/**
 * The ticket keys a value gives, in upper case, each once, in the order given: a text of keys
 * separated by commas or white space (as the setup view's field sends it), or a list of keys (as
 * they are kept). Null when it is neither, or a key is not an ASCII letter followed by ASCII letters
 * or digits, is longer than `MAX_TICKET_KEY`, or there are more than `MAX_TICKET_KEYS` (a text longer
 * than `MAX_TICKET_KEYS_TEXT` is not read). Nothing typed is ever compiled as a pattern: a key is
 * only compared.
 */
function ticketKeysOf(value: unknown): string[] | null {
  if (typeof value === 'string' && value.length > MAX_TICKET_KEYS_TEXT) return null
  const typed = typeof value === 'string' ? value.split(KEY_SEPARATORS).filter(Boolean) : Array.isArray(value) ? value : null
  if (!typed || typed.length > MAX_TICKET_KEYS_TEXT) return null
  const keys: string[] = []
  for (const key of typed) {
    if (typeof key !== 'string' || key.length > MAX_TICKET_KEY || !TICKET_KEY.test(key)) return null
    const upper = key.toUpperCase()
    if (!keys.includes(upper)) keys.push(upper)
  }
  return keys.length <= MAX_TICKET_KEYS ? keys : null
}

/**
 * Whether `value` is one `key` takes, and the value as it is kept (a text without the spaces around
 * it; the log files in `LOG_FILES` order, each once). A refusal has a code of its own:
 * `setting_unknown`, `suffix_invalid`, `ref_invalid`, `prefix_invalid`, `interval_invalid`,
 * `log_files_invalid`, `ticket_keys_invalid`, `b2c_path_invalid` or `setting_invalid`.
 */
export function checkSetting(key: string, value: unknown): SettingCheck {
  const text = typeof value === 'string' ? value.trim() : null
  switch (key) {
    case 'developmentSuffix':
    case 'stagingSuffix':
    case 'productionSuffix':
      return text !== null && text.length <= MAX_SUFFIX && SUFFIX.test(text) ? { ok: true, value: text } : refused('suffix_invalid')
    case 'readMetadataRef':
      return typeof value === 'boolean' ? { ok: true, value } : refused('setting_invalid')
    case 'metadataRef':
      // Off is the switch's: the field always holds a ref.
      return text !== null && validRef(text) ? { ok: true, value: text } : refused('ref_invalid')
    case 'errorsInterval':
      return typeof value === 'number' && ERRORS_INTERVALS.includes(value) ? { ok: true, value } : refused('interval_invalid')
    case 'errorsFilter': {
      if (!Array.isArray(value) || value.length === 0 || value.some((file) => typeof file !== 'string' || !LOG_FILES.includes(file))) return refused('log_files_invalid')
      return { ok: true, value: LOG_FILES.filter((file) => value.includes(file)) }
    }
    case 'codeVersionPrefix':
      return text !== null && text.length <= MAX_PREFIX && PREFIX.test(text) ? { ok: true, value: text } : refused('prefix_invalid')
    case 'ticketKeys': {
      // Empty: no ticket names a version, as before the setting.
      const keys = ticketKeysOf(value)
      return keys ? { ok: true, value: keys } : refused('ticket_keys_invalid')
    }
    case 'b2cPath':
      // Empty: none set, so `b2c` is looked for on PATH.
      return text !== null && text.length <= MAX_B2C_PATH && !CONTROL.test(text) ? { ok: true, value: text } : refused('b2c_path_invalid')
    default:
      return refused('setting_unknown')
  }
}

/** The values kept for one project, each one it takes, else its default. */
export function coerceValues(raw: unknown): ProjectValues {
  const kept = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const { b2cPath: _machine, ...values } = DEFAULT_SETTINGS
  const out = { ...values } as Record<ProjectSettingKey, unknown>
  for (const key of PROJECT_SETTING_KEYS) {
    if (!(key in kept)) continue
    const check = checkSetting(key, kept[key])
    if (check.ok) out[key] = check.value
  }
  return out as ProjectValues
}

/** The b2c path kept for the machine; `b2c` (looked for on PATH) when none is. */
export function b2cPathOf(raw: unknown): string {
  const check = checkSetting('b2cPath', raw)
  return check.ok && check.value ? (check.value as string) : DEFAULT_SETTINGS.b2cPath
}

/**
 * Whose settings a read is for: the project of the folder a call names (`configRoot`, the folder
 * whose dw.json it reads), of a workspace by its id (`workspaceId`), or, with neither, of the
 * workspace the plugin works on. An operation over several calls names the same folder in each, so
 * it reads one project's values throughout, whatever the focus does meanwhile.
 */
export type ScopeTarget = { configRoot?: string | null; workspaceId?: string }

/**
 * What the workspace list says of a target (`CoreWorkspaces.locate`):
 * - `none`: there is no workspace (none worked on, or no folder named);
 * - `project`: a row of the list names its project;
 * - `folder`: a whole list shows it with no project, a folder of this machine whose configuration
 *   file's folder keeps its values (`root`);
 * - `nowhere`: a whole list shows it with no project and not on this machine;
 * - `unknown`: the list failed, was cut short, or does not show it: nothing can be told from it
 *   (a workspace missing from a list is never taken as removed, nor as having no project).
 * `workspaceId` and `root` say which workspace the target turned out to be, when that is known.
 */
export type Located =
  | { kind: 'none' }
  | { kind: 'project'; projectId: string; workspaceId?: string; root?: string | null }
  | { kind: 'folder'; root: string; workspaceId?: string }
  | { kind: 'nowhere'; workspaceId?: string }
  | { kind: 'unknown' }

/** What a piece reads (`PieceContext.settings`). */
export type Settings = {
  /**
   * The values of the target's project (by default, of the project the plugin works on), and the
   * machine's b2c path. Refused (`settings_unavailable`) when the project cannot be told now and
   * was never told before: never another project's values in its place.
   */
  read(target?: ScopeTarget): Promise<SettingsValues>
  suffixes(target?: ScopeTarget): Promise<Suffixes>
  /** The b2c to run: `b2c`, or the path set for this machine. */
  b2cPath(): Promise<string>
  /**
   * A value of the project the plugin works on changed: set in the setup view, or another project's
   * taken when the plugin moved to it. Called once per key whose value is now another; never for
   * what a failed or partial list would make of it.
   */
  onDidChange(listener: (key: SettingKey) => void): { dispose(): void }
}

/**
 * Where a target's values are kept, as `createSettingsScope` tells it: `scope` (null: nowhere, the
 * defaults) and whether it was told now (`sure`) or is the last one told for that target while the
 * list cannot say. Null when it cannot be told at all.
 */
export type ScopeAnswer = { scope: string | null; sure: boolean } | null
export type SettingsScope = (target?: ScopeTarget) => Promise<ScopeAnswer>

export type SettingsState = {
  /** Where the values are kept; null: nowhere, they are the defaults. */
  scope: string | null
  /** False while the project cannot be told now (`unknown`, or the last one told): nothing can be set. */
  sure: boolean
  /** True when the project could not be told and none was before: the values are the defaults, unread. */
  unknown: boolean
  /** The opaque token of `scope`, which a write must carry back; null when nothing can be set. */
  token: string | null
  values: SettingsValues
  /** The b2c path set for this machine, as it was set; empty when none is. */
  b2cPathSet: string
}

/** What core holds besides what a piece reads: the state the setup view shows, and the writes. */
export type CoreSettings = Settings & {
  state(): Promise<SettingsState>
  /**
   * Sets one value, of the project the plugin works on (the b2c path: of the machine). Refused,
   * with nothing kept, by a thrown error whose code says why: `checkSetting`'s codes;
   * `settings_no_project` when there is nowhere to keep it; `settings_unavailable` when the
   * project cannot be told now; `settings_scope_changed` when `token` is not the token of the
   * scope it would be kept under (the view showed another project's values). Answers whether it
   * changed.
   */
  set(key: string, value: unknown, options?: { token?: string }): Promise<boolean>
  /** Reads again which project is worked on, and tells the listeners of each value now another. */
  refresh(): Promise<void>
  /** Stops asking again for a project not told yet (`retry`). */
  dispose(): void
}

/** How often the project worked on is asked again while a read was refused and none was ever told. */
export const SETTINGS_RETRY_MS = 5_000

/** The storage keys, in core's namespace: the values per scope, and the machine's b2c path. */
export const PROJECTS_KEY = 'settings'
export const B2C_PATH_KEY = 'b2cPath'

export class SettingRefusedError extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.name = 'SettingRefusedError'
    this.code = code
  }
}

function scopesOf(value: unknown): Record<string, Record<string, JsonValue>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, Record<string, JsonValue>> = {}
  for (const [scope, values] of Object.entries(value)) if (values && typeof values === 'object' && !Array.isArray(values)) out[scope] = values as Record<string, JsonValue>
  return out
}

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/** The scope of a project, by the id Orca gives it. */
export function projectScope(projectId: string): string {
  return `project:${projectId}`
}

/** A folder as compared: one kind of slash, no trailing one, one letter case on Windows. */
export function folderKey(folder: string, platform: string): string {
  const plain = folder.replace(/\\/g, '/').replace(/\/+$/, '')
  return platform === 'win32' ? plain.toLowerCase() : plain
}

/**
 * The scope of a workspace with no project, by the folder of its configuration file, compared as the
 * sandbox choice compares it.
 */
export function folderScope(folder: string, platform: string): string {
  return `folder:${folderKey(folder, platform)}`
}

/**
 * Where a target's values are kept. A row of the list that names the project gives its scope; a
 * whole list that shows the workspace with no project gives its configuration file's folder (none
 * without a file, or off this machine). A failed, cut or silent list tells nothing: the last scope
 * told for that target (`sure: false`), else null (unknown). The last one told is kept per
 * workspace, per folder and for the workspace worked on, in memory.
 */
export function createSettingsScope(deps: { locate: (target: ScopeTarget) => Promise<Located>; configFolder: (root: string) => Promise<string | null>; platform: string }): SettingsScope {
  const told = new Map<string, string | null>()
  const keysOf = (target: ScopeTarget): string[] => {
    if (typeof target.configRoot === 'string') return [`root:${folderKey(target.configRoot, deps.platform)}`]
    if (target.workspaceId) return [`ws:${target.workspaceId}`]
    return ['active']
  }
  return async (target = {}) => {
    if (target.configRoot === null) return { scope: null, sure: true }
    const keys = keysOf(target)
    const last = (): ScopeAnswer => {
      for (const key of keys) if (told.has(key)) return { scope: told.get(key) ?? null, sure: false }
      return null
    }
    let located: Located
    try {
      located = await deps.locate(target)
    } catch {
      return last()
    }
    let scope: string | null
    if (located.kind === 'none') return { scope: null, sure: true }
    if (located.kind === 'unknown') return last()
    if (located.kind === 'project') scope = projectScope(located.projectId)
    else if (located.kind === 'nowhere') scope = null
    else {
      let folder: string | null
      try {
        folder = await deps.configFolder(located.root)
      } catch {
        return last()
      }
      scope = folder ? folderScope(folder, deps.platform) : null
    }
    // Told for this target, and for the workspace and folder it turned out to be.
    for (const key of keys) told.set(key, scope)
    if ('workspaceId' in located && located.workspaceId) told.set(`ws:${located.workspaceId}`, scope)
    const root = 'root' in located ? located.root : null
    if (typeof root === 'string') told.set(`root:${folderKey(root, deps.platform)}`, scope)
    return { scope, sure: true }
  }
}

/**
 * Over core's storage. Writes are taken one at a time, so two values set together never lose one.
 * A change is told once per key, from the newest state of the workspace worked on told for sure: an
 * older read that ends after a newer one, a read of another target, or a guess while the list cannot
 * say, tells nothing.
 *
 * A read refused before any state was told (the worker started while Orca could not say which
 * project is worked on) leaves its reader on what it had: the first state told for sure is then told
 * as a change of every key, once, so every reader reads it, whichever came first, the reader's start
 * or the first good list. Until it is told, the project worked on is asked again on each good answer
 * for another target, and every `retry.ms` when `retry` is given.
 */
export function createSettings(deps: {
  store: Pick<Store, 'get' | 'set' | 'delete'>
  scope: SettingsScope
  token?: (scope: string) => Promise<string>
  retry?: { ms: number; setTimer: (run: () => void, ms: number) => unknown; clearTimer: (handle: unknown) => void }
}): CoreSettings {
  const { store } = deps
  const tokenOf = deps.token ?? (async (scope: string) => scope)
  const listeners = new Set<(key: SettingKey) => void>()
  let writes: Promise<unknown> = Promise.resolve()
  /** The last state told, and the number of the read it came from. */
  let told: { values: SettingsValues; ticket: number } | null = null
  let tickets = 0
  /** A read was refused before any state was told: the first one told goes to every listener. */
  let missed = false
  let retryTimer: unknown = null
  let disposed = false

  function stopRetry(): void {
    if (retryTimer !== null) deps.retry?.clearTimer(retryTimer)
    retryTimer = null
  }

  /** A read could not tell its project: when none was ever told, it is told once it can be. */
  function refused(): void {
    if (told || disposed) return
    missed = true
    if (deps.retry && retryTimer === null) {
      retryTimer = deps.retry.setTimer(() => {
        retryTimer = null
        void compute().catch(() => undefined)
      }, deps.retry.ms)
    }
  }

  async function b2cPathSet(): Promise<string> {
    const check = checkSetting('b2cPath', await store.get<JsonValue>(B2C_PATH_KEY, ''))
    return check.ok ? (check.value as string) : ''
  }

  async function valuesOf(scope: string | null): Promise<SettingsValues> {
    const projects = scopesOf(await store.get<JsonValue>(PROJECTS_KEY, {}))
    return { ...coerceValues(scope ? projects[scope] : undefined), b2cPath: (await b2cPathSet()) || DEFAULT_SETTINGS.b2cPath }
  }

  /** The target's scope and values; null when its project cannot be told. Only the one worked on, told for sure, is observed. */
  async function compute(target: ScopeTarget = {}): Promise<{ answer: NonNullable<ScopeAnswer>; values: SettingsValues } | null> {
    const ticket = ++tickets
    await writes.catch(() => undefined)
    const answer = await deps.scope(target)
    const worked = target.configRoot === undefined && target.workspaceId === undefined
    if (!answer || (worked && !answer.sure)) refused()
    if (!answer) return null
    const values = await valuesOf(answer.scope)
    if (worked && answer.sure) observe(values, ticket)
    // Orca answers again: the project worked on, never told yet, is read now.
    else if (answer.sure && missed && !told) void compute().catch(() => undefined)
    return { answer, values }
  }

  /** Tells each listener of every key whose value differs from the last state told. */
  function observe(values: SettingsValues, ticket: number): void {
    if (told && ticket < told.ticket) return
    const before = told?.values
    told = { values, ticket }
    // The first state told: a change of every key when a read was refused before it, else none.
    const all = !before && missed
    if (all) {
      missed = false
      stopRetry()
    }
    if (!before && !all) return
    for (const key of Object.keys(values) as SettingKey[]) {
      if (before && same(before[key], values[key])) continue
      for (const listener of [...listeners]) {
        try {
          listener(key)
        } catch {
          // A listener's failure is its own: the others still hear the change.
        }
      }
    }
  }

  async function read(target?: ScopeTarget): Promise<SettingsValues> {
    const found = await compute(target)
    if (!found) throw new SettingRefusedError('settings_unavailable')
    return found.values
  }

  return {
    read,
    async suffixes(target) {
      const values = await read(target)
      return { development: values.developmentSuffix, staging: values.stagingSuffix, production: values.productionSuffix }
    },
    async b2cPath() {
      await writes.catch(() => undefined)
      return (await b2cPathSet()) || DEFAULT_SETTINGS.b2cPath
    },
    onDidChange(listener) {
      listeners.add(listener)
      return { dispose: () => void listeners.delete(listener) }
    },
    async state() {
      const found = await compute()
      const set = await b2cPathSet()
      if (!found) return { scope: null, sure: false, unknown: true, token: null, values: await valuesOf(null), b2cPathSet: set }
      const { scope, sure } = found.answer
      return { scope, sure, unknown: false, token: sure && scope ? await tokenOf(scope) : null, values: found.values, b2cPathSet: set }
    },
    async refresh() {
      await compute()
    },
    dispose() {
      disposed = true
      stopRetry()
    },
    async set(key, value, options = {}) {
      const check = checkSetting(key, value)
      if (!check.ok) throw new SettingRefusedError(check.code)
      // The values as they are before it: what the change is told against.
      await compute()
      let scope: string | null = null
      if (key !== 'b2cPath') {
        const answer = await deps.scope()
        // Never kept under a scope the list could not confirm now: it may be another project's.
        if (!answer || !answer.sure) throw new SettingRefusedError('settings_unavailable')
        if (answer.scope === null) throw new SettingRefusedError('settings_no_project')
        if (options.token !== undefined && options.token !== (await tokenOf(answer.scope))) throw new SettingRefusedError('settings_scope_changed')
        scope = answer.scope
      }
      const step = writes
        .catch(() => undefined)
        .then(async () => {
          if (key === 'b2cPath') {
            if ((await b2cPathSet()) === check.value) return false
            if (check.value === '') await store.delete(B2C_PATH_KEY)
            else await store.set(B2C_PATH_KEY, check.value)
            return true
          }
          const projects = scopesOf(await store.get<JsonValue>(PROJECTS_KEY, {}))
          const own = { ...(projects[scope as string] ?? {}) }
          if (same(own[key], check.value)) return false
          const before = coerceValues(own)[key as ProjectSettingKey]
          own[key] = check.value
          projects[scope as string] = own
          await store.set(PROJECTS_KEY, projects)
          return !same(before, check.value)
        })
      writes = step
      const changed = await step
      await compute()
      return changed
    }
  }
}

/**
 * Kept in memory only: for a runner or a piece built without storage (tests). `scope` is where
 * every target's values are kept, or a function of the target; null: nowhere.
 */
export function memorySettings(values: Partial<SettingsValues> = {}, scope: string | null | ((target: ScopeTarget) => string | null) = 'project:test'): CoreSettings {
  const data = new Map<string, JsonValue>()
  const { b2cPath, ...project } = values
  if (b2cPath !== undefined) data.set(B2C_PATH_KEY, b2cPath)
  if (typeof scope === 'string') data.set(PROJECTS_KEY, { [scope]: project as Record<string, JsonValue> })
  return createSettings({
    store: {
      get: async <T extends JsonValue>(key: string, fallback: T) => (data.has(key) ? (data.get(key) as T) : fallback),
      set: async (key, value) => void data.set(key, value),
      delete: async (key) => void data.delete(key)
    },
    scope: async (target = {}) => ({ scope: typeof scope === 'function' ? scope(target) : scope, sure: true })
  })
}

/** The trailing slashes of a folder, and whether a text goes on after the home folder at a separator. */
const TRAILING = /[\\/]+$/
const HOME_TAIL = /^(?:$|[\\/])/

/** A path with the home folder written `~`, as the setup view shows the b2c path: never the home folder itself. */
export function toHome(path: string, home: string, platform: string): string {
  const base = home.replace(TRAILING, '')
  if (!path || !base) return path
  const head = path.slice(0, base.length)
  const same = platform === 'win32' ? head.toLowerCase() === base.toLowerCase() : head === base
  const rest = path.slice(base.length)
  return same && HOME_TAIL.test(rest) ? `~${rest}` : path
}

/** A path as typed in the setup view: a leading `~`, alone or before a slash, is the home folder. */
export function fromHome(path: string, home: string): string {
  const base = home.replace(TRAILING, '')
  if (!base || !path.startsWith('~') || !HOME_TAIL.test(path.slice(1))) return path
  return base + path.slice(1)
}
