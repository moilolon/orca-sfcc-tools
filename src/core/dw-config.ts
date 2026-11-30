// The only module that reads dw.json. It turns each role's keys into the environment b2c reads,
// and that answer goes to src/core/b2c.ts and nowhere else: the rest of the plugin only learns
// the state of the file and of each role, and the names of the sandboxes the file lists under
// `configs` (the one value of the file a view may show). Nothing else read here is stored, logged
// or put in an error message.
//
// A file may hold other sandboxes under `configs`, as b2c reads them: an array of objects, each
// with a `name`, a `hostname` and credentials of its own under the plain keys. The sandbox role
// reads the entry chosen (by name), else the plain keys; never one for the other: a name chosen
// that the file no longer lists leaves the role `incomplete` (`sandbox_not_found`). Every entry's
// values, chosen or not, are handed back too, so they are masked and refused in arguments.
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { ROLES, suffixFor, type ConfigState, type Role, type RoleState, type Suffixes } from './instances.ts'

/** The keys of dw.json the plugin reads (each with the role's suffix) and the variable b2c gets. */
export const DW_KEYS = {
  hostname: 'SFCC_SERVER',
  username: 'SFCC_USERNAME',
  password: 'SFCC_PASSWORD',
  'client-id': 'SFCC_CLIENT_ID',
  'client-secret': 'SFCC_CLIENT_SECRET',
  'short-code': 'SFCC_SHORTCODE',
  'tenant-id': 'SFCC_TENANT_ID'
} as const

export type B2cEnvironment = Partial<Record<(typeof DW_KEYS)[keyof typeof DW_KEYS], string>>

/**
 * How b2c sends the client id and secret to Account Manager, as its own schema names the key and
 * its values (`client-auth-method`: `basic`, the default, `basic-unencoded` or `body`), and the
 * variable b2c reads it from. Read under each role's suffix like the other keys, it is not a
 * secret and its values are ordinary words: it is kept apart from `vars`, so it is neither masked
 * nor refused in an argument, and it is never shown, logged or put in an error either.
 */
export const AUTH_METHOD_KEY = 'client-auth-method'
/**
 * The other spelling b2c's schema accepts for it. b2c keeps whichever of the two comes first in
 * the file (`normalizeConfigKeys`); the plugin reads both, each with the same rule, and refuses a
 * role whose two spellings disagree rather than choosing.
 */
export const AUTH_METHOD_ALIAS = 'clientAuthMethod'
export const AUTH_METHOD_VARIABLE = 'SFCC_CLIENT_AUTH_METHOD'
export const CLIENT_AUTH_METHODS = ['basic', 'basic-unencoded', 'body'] as const
export type ClientAuthMethod = (typeof CLIENT_AUTH_METHODS)[number]

/**
 * Why a role with a host cannot run: it has no credentials one of its sign-in methods can use,
 * one of its values holds a control character (a NUL cannot go in an environment at all), or it
 * names a way of sending the client's secret b2c does not know (never taken as the default, which
 * would send the secret another way than the file asks).
 */
export type IncompleteReason = 'credentials_missing' | 'value_invalid' | 'auth_method_invalid' | 'sandbox_not_found'

/**
 * One role as dw.json has it. `vars` holds every value found under the role's keys, whatever the
 * state, so all of them can be masked; only a `ready` role's are ever handed to b2c, with its
 * `clientAuthMethod` when the file gives one (the one value of a role neither masked nor shown).
 */
export type RoleConfig = {
  readonly state: RoleState
  readonly reason?: IncompleteReason
  readonly vars: B2cEnvironment
  readonly clientAuthMethod?: ClientAuthMethod
}

export type LoadedConfig = {
  readonly state: ConfigState
  readonly roles: Readonly<Record<Role, RoleConfig>>
  /** The names of the entries of `configs` that can be chosen, in the file's order, each once. */
  readonly sandboxes: readonly string[]
  /** The name the sandbox role was read from; null for the plain keys. */
  readonly chosen: string | null
  /**
   * The name the file gives its plain keys' sandbox (a top-level `name`, as b2c writes a file
   * with several instances), by the rules of a name of `configs`; null without a usable one. For
   * display only: the plain keys stay the choice null, and nothing else changes with it.
   */
  readonly plainName: string | null
  /**
   * The values of every other sandbox the file holds (the plain keys' when an entry is chosen,
   * and every entry of `configs`, listed or not): never handed to b2c, only masked and refused in
   * arguments like the rest of the file.
   */
  readonly others: readonly B2cEnvironment[]
  /**
   * The folder the choice is kept for: the one `configFolderOf` names (the workspace, or its main
   * checkout when only that one holds the file). Null when no file was found.
   */
  readonly folder: string | null
}

/** The longest name of a `configs` entry that can be chosen. */
export const MAX_SANDBOX_NAME = 64

/**
 * A name of `configs` that can be chosen: a text of 1 to `MAX_SANDBOX_NAME` characters, not only
 * spaces, with no control character. Any other entry is never listed, though its values are masked.
 */
export function sandboxName(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > MAX_SANDBOX_NAME || CONTROL_CHARACTER.test(value)) return null
  return value
}

/** The entries of `configs` that are objects; anything else there is left out. */
function entriesOf(config: Record<string, unknown>): Record<string, unknown>[] {
  const list = config.configs
  return Array.isArray(list) ? list.filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object' && !Array.isArray(entry)) : []
}

function present(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/

/**
 * Whether the role's variables hold credentials one of its sign-in methods can use: a client id
 * and secret, or on the sandbox also a user and password.
 */
export function hasCredentials(role: Role, vars: B2cEnvironment): boolean {
  if (vars.SFCC_CLIENT_ID && vars.SFCC_CLIENT_SECRET) return true
  return role === 'sandbox' && !!vars.SFCC_USERNAME && !!vars.SFCC_PASSWORD
}

/**
 * One role from the parsed file. `absent` without a `hostname` under its suffix; `incomplete`
 * with a host but no usable credentials, or with a value b2c cannot be given; `ready` otherwise.
 * No fallback: a missing suffixed key stays missing, it never takes the plain key's value, so a
 * role never gets another role's credentials.
 */
export function mapRole(config: unknown, role: Role, suffixes: Suffixes): RoleConfig {
  const suffix = suffixFor(role, suffixes)
  if (suffix === null || !config || typeof config !== 'object' || Array.isArray(config)) return { state: 'absent', vars: {} }
  const source = config as Record<string, unknown>
  const vars: B2cEnvironment = {}
  for (const [key, variable] of Object.entries(DW_KEYS)) {
    const value = source[`${key}${suffix}`]
    if (present(value)) vars[variable] = value
  }
  if (!vars.SFCC_SERVER) return { state: 'absent', vars }
  if (Object.values(vars).some((value) => CONTROL_CHARACTER.test(value))) return { state: 'incomplete', reason: 'value_invalid', vars }
  const method = authMethodIn(source, suffix)
  if (method === 'invalid') return { state: 'incomplete', reason: 'auth_method_invalid', vars }
  if (!hasCredentials(role, vars)) return { state: 'incomplete', reason: 'credentials_missing', vars }
  return method ? { state: 'ready', vars, clientAuthMethod: method } : { state: 'ready', vars }
}

/**
 * The way of sending the client's secret a value names: one of b2c's own, exactly as its schema
 * writes it; none for a key left out, null or blank (as every key, b2c's default then); anything
 * else is `invalid`.
 */
function authMethodOf(value: unknown): ClientAuthMethod | null | 'invalid' {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null
  return (CLIENT_AUTH_METHODS as readonly unknown[]).includes(value) ? (value as ClientAuthMethod) : 'invalid'
}

/** The method a role's keys name under either spelling: `invalid` when one is, or the two differ. */
function authMethodIn(source: Record<string, unknown>, suffix: string): ClientAuthMethod | null | 'invalid' {
  const kebab = authMethodOf(source[`${AUTH_METHOD_KEY}${suffix}`])
  const camel = authMethodOf(source[`${AUTH_METHOD_ALIAS}${suffix}`])
  if (kebab === 'invalid' || camel === 'invalid') return 'invalid'
  if (kebab && camel && kebab !== camel) return 'invalid'
  return kebab ?? camel
}

export type FileSystem = { readText(path: string): Promise<string | null> }

const nodeFiles: FileSystem = {
  async readText(path) {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return null
    }
  }
}

/**
 * The main checkout of a Git worktree, from its `.git` file (`gitdir: <main>/.git/worktrees/<n>`)
 * and that folder's `commondir`; null when `root` is not a linked worktree.
 */
export async function mainCheckoutOf(root: string, fs: FileSystem = nodeFiles): Promise<string | null> {
  const dotGit = await fs.readText(join(root, '.git'))
  const match = dotGit?.match(/^gitdir:\s*(.+?)\s*$/m)
  if (!match) return null
  const gitDir = resolve(root, match[1])
  const common = (await fs.readText(join(gitDir, 'commondir')))?.trim()
  const commonDir = common ? resolve(gitDir, common) : null
  return commonDir ? dirname(commonDir) : null
}

/**
 * The file to read for a workspace: the `configFile` setting when given (relative to the
 * workspace), else `dw.json` at the workspace root, else at the main checkout's root.
 */
export async function locateConfig(root: string, configFile: string, fs: FileSystem = nodeFiles): Promise<{ path: string; text: string } | null> {
  const candidates: string[] = []
  if (configFile.trim()) {
    candidates.push(isAbsolute(configFile) ? configFile : resolve(root, configFile))
  } else {
    candidates.push(join(root, 'dw.json'))
    const main = await mainCheckoutOf(root, fs)
    if (main) candidates.push(join(main, 'dw.json'))
  }
  for (const path of candidates) {
    const text = await fs.readText(path)
    if (text !== null) return { path, text }
  }
  return null
}

/**
 * The folder whose dw.json `locateConfig` reads for `root`: `root` itself (always, when the
 * `configFile` setting names a file), else its main checkout when only that one holds a
 * `dw.json`; null when neither does.
 */
export async function configFolderOf(root: string, configFile: string, fs: FileSystem = nodeFiles): Promise<string | null> {
  if (configFile.trim()) return root
  if ((await fs.readText(join(root, 'dw.json'))) !== null) return root
  const main = await mainCheckoutOf(root, fs)
  if (main && (await fs.readText(join(main, 'dw.json'))) !== null) return main
  return null
}

/**
 * Whether a workspace has a file to read, by the rule of `locateConfig`, without reading it: only
 * whether each place holds a file (a worktree's `.git` file is read to find its main checkout).
 */
export async function hasConfigFile(root: string, configFile: string, isFile: (path: string) => Promise<boolean>, fs: FileSystem = nodeFiles): Promise<boolean> {
  if (configFile.trim()) return isFile(isAbsolute(configFile) ? configFile : resolve(root, configFile))
  if (await isFile(join(root, 'dw.json'))) return true
  const main = await mainCheckoutOf(root, fs)
  return main !== null && (await isFile(join(main, 'dw.json')))
}

export type DwConfigOptions = {
  root: string | null
  configFile: string
  suffixes: Suffixes
  /**
   * The name chosen for the sandbox role in the file kept for `folder` (null or empty: the plain
   * keys). Left out, the plain keys.
   */
  sandbox?: (folder: string) => Promise<string | null>
}

function everyRole(map: (role: Role) => RoleConfig): Record<Role, RoleConfig> {
  const roles = {} as Record<Role, RoleConfig>
  for (const role of ROLES) roles[role] = map(role)
  return roles
}

/**
 * The file's state and every role's. Only src/core/b2c.ts calls it. It never throws: no
 * workspace or no file is `missing`, and a file that is not a JSON object is `invalid`, with
 * every role absent (JSON.parse's own message quotes the text, so it is never passed on).
 */
export async function loadConfig(options: DwConfigOptions, fs: FileSystem = nodeFiles): Promise<LoadedConfig> {
  const none = (state: ConfigState, folder: string | null = null): LoadedConfig => ({
    state,
    roles: everyRole(() => ({ state: 'absent', vars: {} })),
    sandboxes: [],
    chosen: null,
    plainName: null,
    others: [],
    folder
  })
  if (!options.root) return none('missing')
  const found = await locateConfig(options.root, options.configFile, fs)
  if (!found) return none('missing')
  // As `configFolderOf` names it, without reading the file again: the setting's file is kept for
  // the workspace; else the folder the file was found in, the workspace's or its main checkout's.
  const folder = options.configFile.trim() ? options.root : dirname(found.path)
  let parsed: unknown
  try {
    parsed = JSON.parse(found.text.replace(/^﻿/, ''))
  } catch {
    return none('invalid', folder)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return none('invalid', folder)
  const source = parsed as Record<string, unknown>
  const entries = entriesOf(source)
  const sandboxes = [...new Set(entries.map((entry) => sandboxName(entry.name)).filter((name): name is string => name !== null))]
  const wanted = options.sandbox ? await options.sandbox(folder) : null
  const chosen = typeof wanted === 'string' && wanted ? wanted : null
  const plain = mapRole(parsed, 'sandbox', options.suffixes)
  const roles = everyRole((role) => (role === 'sandbox' ? plain : mapRole(parsed, role, options.suffixes)))
  if (chosen !== null) {
    // The first entry of that name, never the plain keys in its place.
    const entry = entries.find((candidate) => sandboxName(candidate.name) === chosen)
    roles.sandbox = entry ? mapRole(entry, 'sandbox', options.suffixes) : { state: 'incomplete', reason: 'sandbox_not_found', vars: {} }
  }
  const others = [...(chosen !== null ? [plain.vars] : []), ...entries.map((entry) => mapRole(entry, 'sandbox', options.suffixes).vars)]
  return { state: 'ok', roles, sandboxes, chosen, plainName: sandboxName(source.name), others, folder }
}
