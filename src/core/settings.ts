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
  'codeVersionPrefix'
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
  codeVersionPrefix: 'ws-'
}

/** The longest prefix: a code version is a folder name on WebDAV (the sandbox piece's `MAX_PREFIX`). */
export const MAX_PREFIX = 16
export const MAX_SUFFIX = 16
export const MAX_REF = 200
export const MAX_B2C_PATH = 1024

/** Letters, digits, `-` and `_`: what a code version name holds, nothing a shell or a URL reads. */
const PREFIX = /^[A-Za-z0-9_-]+$/
/** What a key of dw.json is written with (`hostname-dev`, `client-id_stg`); empty turns a role off. */
const SUFFIX = /^[A-Za-z0-9._-]*$/
/** The git ref rule of the engine's `git.ts` (`validRef`), which a test of the engine keeps equal. */
const REF = /^[A-Za-z0-9/._-]{1,200}$/
const CONTROL = /[\u0000-\u001f\u007f]/

/** Whether a ref may be handed to git, by the rule of the engine's `git.ts`. */
export function validRef(ref: string): boolean {
  return REF.test(ref) && !ref.startsWith('-') && !ref.includes('..') && !ref.includes('@{') && !ref.startsWith('/') && !ref.endsWith('/')
}

/** A value a setting takes, as it is kept, or the code of its refusal. */
export type SettingCheck = { ok: true; value: JsonValue } | { ok: false; code: string }

const refused = (code: string): SettingCheck => ({ ok: false, code })

/**
 * Whether `value` is one `key` takes, and the value as it is kept (a text without the spaces around
 * it; the log files in `LOG_FILES` order, each once). A refusal has a code of its own:
 * `setting_unknown`, `suffix_invalid`, `ref_invalid`, `prefix_invalid`, `interval_invalid`,
 * `log_files_invalid`, `b2c_path_invalid` or `setting_invalid`.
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

/** What a piece reads (`PieceContext.settings`). */
export type Settings = {
  /** The values of the project the plugin works on, and the machine's b2c path. */
  read(): Promise<SettingsValues>
  suffixes(): Promise<Suffixes>
  /** The b2c to run: `b2c`, or the path set for this machine. */
  b2cPath(): Promise<string>
  /**
   * A value changed: set in the setup view, or another project's taken when the plugin moved to
   * it. Called once per key whose value is now another.
   */
  onDidChange(listener: (key: SettingKey) => void): { dispose(): void }
}

/**
 * Where the values of the workspace worked on are kept: `project:<id>`, `folder:<folder>`, or
 * null when there is nowhere (no workspace, or one with neither a project nor a configuration file):
 * then the defaults are read and nothing can be set.
 */
export type SettingsScope = () => Promise<string | null>

export type SettingsState = {
  /** Where the values are kept; null: nowhere, they are the defaults. */
  scope: string | null
  values: SettingsValues
  /** The b2c path set for this machine, as it was set; empty when none is. */
  b2cPathSet: string
}

/** What core holds besides what a piece reads: the state the setup view shows, and the writes. */
export type CoreSettings = Settings & {
  state(): Promise<SettingsState>
  /**
   * Sets one value, of the project worked on (the b2c path: of the machine). Refused, with nothing
   * kept, by a thrown error whose code says why: `checkSetting`'s codes, or `settings_no_project`
   * when there is nowhere to keep a project's value. Answers whether it changed.
   */
  set(key: string, value: unknown): Promise<boolean>
  /** Reads again which project is worked on, and tells the listeners of each value now another. */
  refresh(): Promise<void>
}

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

/**
 * The scope of a workspace with no project, by the folder of its configuration file, compared as the
 * sandbox choice compares it: one kind of slash, no trailing one, one letter case on Windows.
 */
export function folderScope(folder: string, platform: string): string {
  const plain = folder.replace(/\\/g, '/').replace(/\/+$/, '')
  return `folder:${platform === 'win32' ? plain.toLowerCase() : plain}`
}

/**
 * The scope of the workspace the plugin works on: its project's, else (on this machine) its
 * configuration file's folder's, else none. Never throws: what cannot be read is none.
 */
export function createSettingsScope(deps: {
  active: () => Promise<{ id: string; path: string; local: boolean } | null>
  projectOf: (workspaceId: string) => Promise<string | null>
  configFolder: (root: string) => Promise<string | null>
  platform: string
}): SettingsScope {
  return async () => {
    try {
      const workspace = await deps.active()
      if (!workspace) return null
      const project = await deps.projectOf(workspace.id).catch(() => null)
      if (project) return projectScope(project)
      if (!workspace.local) return null
      const folder = await deps.configFolder(workspace.path).catch(() => null)
      return folder ? folderScope(folder, deps.platform) : null
    } catch {
      return null
    }
  }
}

/**
 * Over core's storage. Writes are taken one at a time, so two values set together never lose one.
 * A change is told once per key, from the newest state read: an older read that ends after a newer
 * one tells nothing.
 */
export function createSettings(deps: { store: Pick<Store, 'get' | 'set' | 'delete'>; scope: SettingsScope }): CoreSettings {
  const { store } = deps
  const listeners = new Set<(key: SettingKey) => void>()
  let writes: Promise<unknown> = Promise.resolve()
  /** The last state told, and the number of the read it came from. */
  let told: { values: SettingsValues; ticket: number } | null = null
  let tickets = 0

  async function b2cPathSet(): Promise<string> {
    const check = checkSetting('b2cPath', await store.get<JsonValue>(B2C_PATH_KEY, ''))
    return check.ok ? (check.value as string) : ''
  }

  async function compute(): Promise<SettingsState> {
    const ticket = ++tickets
    await writes.catch(() => undefined)
    const scope = await deps.scope()
    const projects = scopesOf(await store.get<JsonValue>(PROJECTS_KEY, {}))
    const set = await b2cPathSet()
    const values: SettingsValues = { ...coerceValues(scope ? projects[scope] : undefined), b2cPath: set || DEFAULT_SETTINGS.b2cPath }
    observe(values, ticket)
    return { scope, values, b2cPathSet: set }
  }

  /** Tells each listener of every key whose value differs from the last state told. */
  function observe(values: SettingsValues, ticket: number): void {
    if (told && ticket < told.ticket) return
    const before = told?.values
    told = { values, ticket }
    if (!before) return
    for (const key of Object.keys(values) as SettingKey[]) {
      if (same(before[key], values[key])) continue
      for (const listener of [...listeners]) {
        try {
          listener(key)
        } catch {
          // A listener's failure is its own: the others still hear the change.
        }
      }
    }
  }

  const read = async () => (await compute()).values
  return {
    read,
    async suffixes() {
      const values = await read()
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
    state: compute,
    async refresh() {
      await compute()
    },
    async set(key, value) {
      const check = checkSetting(key, value)
      if (!check.ok) throw new SettingRefusedError(check.code)
      const scope = key === 'b2cPath' ? null : await deps.scope()
      if (key !== 'b2cPath' && scope === null) throw new SettingRefusedError('settings_no_project')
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

/** Kept in memory only, over one scope: for a runner or a piece built without storage (tests). */
export function memorySettings(values: Partial<SettingsValues> = {}, scope: string | null = 'project:test'): CoreSettings {
  const data = new Map<string, JsonValue>()
  const { b2cPath, ...project } = values
  if (b2cPath !== undefined) data.set(B2C_PATH_KEY, b2cPath)
  if (scope) data.set(PROJECTS_KEY, { [scope]: project as Record<string, JsonValue> })
  return createSettings({
    store: {
      get: async <T extends JsonValue>(key: string, fallback: T) => (data.has(key) ? (data.get(key) as T) : fallback),
      set: async (key, value) => void data.set(key, value),
      delete: async (key) => void data.delete(key)
    },
    scope: async () => scope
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
